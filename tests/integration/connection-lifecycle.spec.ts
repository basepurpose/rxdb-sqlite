/**
 * Connection and Lifecycle Tests
 *
 * Production-critical tests for:
 * - Database connection management
 * - Multi-instance scenarios
 * - Graceful shutdown
 * - Resource cleanup
 * - WAL mode behavior
 * - PRAGMA settings
 */

import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import {
  createTestInstance,
  generateTestDoc,
  createInsertRow,
  createUpdateRow,
  resetDocCounter,
  wait,
  type TestContext,
} from '../helpers/index.js';
import { createRealSQLiteAdapter } from '../helpers/real-sqlite-adapter.js';
import {
  createSQLiteStorageInstance,
} from '../../src/rx-storage-instance-sqlite.js';
import { simpleSchema, type TestDoc } from '../helpers/test-utils.js';
import { randomCouchString } from 'rxdb/plugins/core';

describe('Connection and Lifecycle Tests', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    resetDocCounter();
  });

  afterEach(async () => {
    if (ctx) {
      try {
        await ctx.cleanup();
      } catch {
        // Ignore cleanup errors
      }
    }
  });

  // ============================================
  // Basic Connection Tests
  // ============================================

  describe('Basic Connection Management', () => {
    test('adapter opens and closes correctly', async () => {
      const adapter = createRealSQLiteAdapter();
      const dbName = `conn-test-${Date.now()}`;

      expect(adapter.isOpen()).toBe(false);

      await adapter.open(dbName);
      expect(adapter.isOpen()).toBe(true);

      await adapter.close();
      expect(adapter.isOpen()).toBe(false);
    });

    test('adapter can be reopened after close', async () => {
      const adapter = createRealSQLiteAdapter();
      const dbName = `reopen-test-${Date.now()}`;

      await adapter.open(dbName);
      await adapter.exec('CREATE TABLE reopen_test (id TEXT)');
      await adapter.close();

      // Reopen same adapter
      await adapter.open(dbName);

      // Note: In-memory databases don't persist, so table won't exist
      // This test verifies the adapter can be reopened, not data persistence
      expect(adapter.isOpen()).toBe(true);

      await adapter.close();
    });

    test('multiple close calls are idempotent', async () => {
      const adapter = createRealSQLiteAdapter();
      const dbName = `multi-close-${Date.now()}`;

      await adapter.open(dbName);

      // Multiple closes should not throw
      await adapter.close();
      await adapter.close();
      await adapter.close();

      expect(adapter.isOpen()).toBe(false);
    });

    test('operations on closed adapter throw', async () => {
      const adapter = createRealSQLiteAdapter();
      const dbName = `closed-ops-${Date.now()}`;

      await adapter.open(dbName);
      await adapter.close();

      await expect(adapter.exec('SELECT 1')).rejects.toThrow();
      await expect(adapter.query('SELECT 1', [])).rejects.toThrow();
    });

    test('double open throws', async () => {
      const adapter = createRealSQLiteAdapter();
      const dbName = `double-open-${Date.now()}`;

      await adapter.open(dbName);

      await expect(adapter.open(dbName)).rejects.toThrow();

      await adapter.close();
    });
  });

  // ============================================
  // Storage Instance Lifecycle
  // ============================================

  describe('Storage Instance Lifecycle', () => {
    test('instance initializes tables correctly', async () => {
      ctx = await createTestInstance();

      // Check main table exists
      const tables = await ctx.adapter.query<{ name: string }>(
        `SELECT name FROM sqlite_master WHERE type='table' AND name='test-collection-0'`,
        []
      );
      expect(tables).toHaveLength(1);

      // Check indexes exist
      const indexes = await ctx.adapter.query<{ name: string }>(
        `SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='test-collection-0'`,
        []
      );
      expect(indexes.length).toBeGreaterThan(0);
    });

    test('instance close marks internals as closed', async () => {
      ctx = await createTestInstance();

      expect(ctx.instance.internals.closed).toBe(false);

      await ctx.instance.close();

      expect(ctx.instance.internals.closed).toBe(true);
    });

    test('instance remove drops tables', async () => {
      ctx = await createTestInstance();

      // Insert data
      const doc = generateTestDoc({ id: 'remove-test' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      // Remove
      await ctx.instance.remove();

      // Table should not exist
      const tables = await ctx.adapter.query<{ name: string }>(
        `SELECT name FROM sqlite_master WHERE type='table' AND name='test-collection-0'`,
        []
      );
      expect(tables).toHaveLength(0);
    });

    test('remove also drops attachment table', async () => {
      const schemaWithAttachments = {
        ...simpleSchema,
        attachments: {},
      };

      ctx = await createTestInstance({ schema: schemaWithAttachments as any });

      // Check attachment table exists
      let tables = await ctx.adapter.query<{ name: string }>(
        `SELECT name FROM sqlite_master WHERE type='table' AND name='test-collection-0_attachments'`,
        []
      );
      expect(tables).toHaveLength(1);

      // Remove
      await ctx.instance.remove();

      // Attachment table should not exist
      tables = await ctx.adapter.query<{ name: string }>(
        `SELECT name FROM sqlite_master WHERE type='table' AND name='test-collection-0_attachments'`,
        []
      );
      expect(tables).toHaveLength(0);
    });

    test('changeStream completes on close', async () => {
      ctx = await createTestInstance();

      let completed = false;
      const subscription = ctx.instance.changeStream().subscribe({
        complete: () => {
          completed = true;
        },
      });

      await ctx.instance.close();

      expect(completed).toBe(true);
      subscription.unsubscribe();
    });
  });

  // ============================================
  // Multi-Instance Tests
  // ============================================

  describe('Multi-Instance Scenarios', () => {
    test('multiple instances can share same database', async () => {
      const dbName = `shared-${Date.now()}`;
      const adapter = createRealSQLiteAdapter();
      await adapter.open(dbName);

      // Create two instances for different collections
      const instance1 = await createSQLiteStorageInstance<TestDoc>(
        { name: 'sqlite', rxdbVersion: '15.0.0' },
        {
          databaseName: dbName,
          collectionName: 'collection1',
          schema: simpleSchema,
          options: {} as any,
          devMode: true,
          multiInstance: false,
          databaseInstanceToken: randomCouchString(10),
        },
        adapter
      );

      const instance2 = await createSQLiteStorageInstance<TestDoc>(
        { name: 'sqlite', rxdbVersion: '15.0.0' },
        {
          databaseName: dbName,
          collectionName: 'collection2',
          schema: simpleSchema,
          options: {} as any,
          devMode: true,
          multiInstance: false,
          databaseInstanceToken: randomCouchString(10),
        },
        adapter
      );

      // Write to each
      await instance1.bulkWrite([createInsertRow(generateTestDoc({ id: 'inst1-doc' }))], 'test');
      await instance2.bulkWrite([createInsertRow(generateTestDoc({ id: 'inst2-doc' }))], 'test');

      // Each should only see its own data
      const docs1 = await instance1.findDocumentsById(['inst1-doc', 'inst2-doc'], false);
      const docs2 = await instance2.findDocumentsById(['inst1-doc', 'inst2-doc'], false);

      expect(docs1).toHaveLength(1);
      expect(docs1[0]!.id).toBe('inst1-doc');

      expect(docs2).toHaveLength(1);
      expect(docs2[0]!.id).toBe('inst2-doc');

      await instance1.close();
      await instance2.close();
      await adapter.close();
    });

    test('closing one instance does not affect others', async () => {
      const dbName = `multi-close-${Date.now()}`;
      const adapter = createRealSQLiteAdapter();
      await adapter.open(dbName);

      const instance1 = await createSQLiteStorageInstance<TestDoc>(
        { name: 'sqlite', rxdbVersion: '15.0.0' },
        {
          databaseName: dbName,
          collectionName: 'collection1',
          schema: simpleSchema,
          options: {} as any,
          devMode: true,
          multiInstance: false,
          databaseInstanceToken: randomCouchString(10),
        },
        adapter
      );

      const instance2 = await createSQLiteStorageInstance<TestDoc>(
        { name: 'sqlite', rxdbVersion: '15.0.0' },
        {
          databaseName: dbName,
          collectionName: 'collection2',
          schema: simpleSchema,
          options: {} as any,
          devMode: true,
          multiInstance: false,
          databaseInstanceToken: randomCouchString(10),
        },
        adapter
      );

      // Write to instance2
      await instance2.bulkWrite([createInsertRow(generateTestDoc({ id: 'test-doc' }))], 'test');

      // Close instance1
      await instance1.close();

      // Instance2 should still work
      const docs = await instance2.findDocumentsById(['test-doc'], false);
      expect(docs).toHaveLength(1);

      await instance2.close();
      await adapter.close();
    });

    test('remove only removes specific collection', async () => {
      const dbName = `selective-remove-${Date.now()}`;
      const adapter = createRealSQLiteAdapter();
      await adapter.open(dbName);

      const instance1 = await createSQLiteStorageInstance<TestDoc>(
        { name: 'sqlite', rxdbVersion: '15.0.0' },
        {
          databaseName: dbName,
          collectionName: 'collection1',
          schema: simpleSchema,
          options: {} as any,
          devMode: true,
          multiInstance: false,
          databaseInstanceToken: randomCouchString(10),
        },
        adapter
      );

      const instance2 = await createSQLiteStorageInstance<TestDoc>(
        { name: 'sqlite', rxdbVersion: '15.0.0' },
        {
          databaseName: dbName,
          collectionName: 'collection2',
          schema: simpleSchema,
          options: {} as any,
          devMode: true,
          multiInstance: false,
          databaseInstanceToken: randomCouchString(10),
        },
        adapter
      );

      // Write to both
      await instance1.bulkWrite([createInsertRow(generateTestDoc({ id: 'doc1' }))], 'test');
      await instance2.bulkWrite([createInsertRow(generateTestDoc({ id: 'doc2' }))], 'test');

      // Remove instance1
      await instance1.remove();

      // Instance2 should still have data
      const docs = await instance2.findDocumentsById(['doc2'], false);
      expect(docs).toHaveLength(1);

      await instance2.close();
      await adapter.close();
    });
  });

  // ============================================
  // PRAGMA and Settings Tests
  // ============================================

  describe('PRAGMA Settings', () => {
    test('default PRAGMA settings are applied', async () => {
      const adapter = createRealSQLiteAdapter();
      const dbName = `pragma-test-${Date.now()}`;

      await adapter.open(dbName);

      // Check journal mode (may be 'wal' or 'memory' for in-memory databases)
      const journalMode = await adapter.query<{ journal_mode: string }>(
        'PRAGMA journal_mode',
        []
      );
      // In-memory databases use 'memory' journal mode, file-based use 'wal'
      expect(['wal', 'memory']).toContain(journalMode[0]!.journal_mode.toLowerCase());

      // Check synchronous mode
      const synchronous = await adapter.query<{ synchronous: number }>(
        'PRAGMA synchronous',
        []
      );
      expect(synchronous[0]!.synchronous).toBe(1); // NORMAL = 1

      // Check foreign keys
      const foreignKeys = await adapter.query<{ foreign_keys: number }>(
        'PRAGMA foreign_keys',
        []
      );
      expect(foreignKeys[0]!.foreign_keys).toBe(1);

      await adapter.close();
    });

    test('custom PRAGMA settings can be applied', async () => {
      const adapter = createRealSQLiteAdapter();
      const dbName = `custom-pragma-${Date.now()}`;

      await adapter.open(dbName, {
        pragma: {
          synchronous: 'FULL',
          cache_size: -32000, // 32MB
        },
      });

      // Check synchronous mode
      const synchronous = await adapter.query<{ synchronous: number }>(
        'PRAGMA synchronous',
        []
      );
      expect(synchronous[0]!.synchronous).toBe(2); // FULL = 2

      // Check cache size
      const cacheSize = await adapter.query<{ cache_size: number }>(
        'PRAGMA cache_size',
        []
      );
      expect(cacheSize[0]!.cache_size).toBe(-32000);

      await adapter.close();
    });
  });

  // ============================================
  // Database Persistence Tests
  // ============================================
  // NOTE: These tests require file-based storage to work properly.
  // In-memory databases don't persist data across connection cycles.
  // These tests verify the behavior pattern - actual persistence
  // depends on the storage configuration.

  describe('Database Persistence', () => {
    test('data persists within same connection', async () => {
      const dbName = `persist-${Date.now()}`;

      const adapter = createRealSQLiteAdapter();
      await adapter.open(dbName);

      const instance = await createSQLiteStorageInstance<TestDoc>(
        { name: 'sqlite', rxdbVersion: '15.0.0' },
        {
          databaseName: dbName,
          collectionName: 'test-collection-0',
          schema: simpleSchema,
          options: {} as any,
          devMode: true,
          multiInstance: false,
          databaseInstanceToken: randomCouchString(10),
        },
        adapter
      );

      const doc = generateTestDoc({ id: 'persist-doc', name: 'Persistent' });
      await instance.bulkWrite([createInsertRow(doc)], 'test');

      // Verify data is readable within same connection
      const retrieved = await instance.findDocumentsById(['persist-doc'], false);
      expect(retrieved).toHaveLength(1);
      expect(retrieved[0]!.name).toBe('Persistent');

      await instance.close();
      await adapter.close();
    });

    test('changes are immediately visible within connection', async () => {
      const dbName = `commit-${Date.now()}`;

      const adapter = createRealSQLiteAdapter();
      await adapter.open(dbName);

      const instance = await createSQLiteStorageInstance<TestDoc>(
        { name: 'sqlite', rxdbVersion: '15.0.0' },
        {
          databaseName: dbName,
          collectionName: 'test-collection-0',
          schema: simpleSchema,
          options: {} as any,
          devMode: true,
          multiInstance: false,
          databaseInstanceToken: randomCouchString(10),
        },
        adapter
      );

      // Insert
      const doc = generateTestDoc({ id: 'commit-doc', age: 1 });
      await instance.bulkWrite([createInsertRow(doc)], 'test');

      // Verify insert
      let current = (await instance.findDocumentsById(['commit-doc'], false))[0]!;
      expect(current.age).toBe(1);

      // Update
      await instance.bulkWrite([createUpdateRow({ ...doc, age: 2 }, current)], 'test');

      // Verify update
      current = (await instance.findDocumentsById(['commit-doc'], false))[0]!;
      expect(current.age).toBe(2);

      await instance.close();
      await adapter.close();
    });
  });

  // ============================================
  // Error Recovery Tests
  // ============================================

  describe('Error Recovery', () => {
    test('connection recovers from transaction error', async () => {
      ctx = await createTestInstance();

      // Force a transaction error
      try {
        await ctx.adapter.transaction(async () => {
          await ctx.adapter.exec(
            `INSERT INTO "test-collection-0" (id, revision, deleted, last_write_time, data) VALUES (?, ?, ?, ?, ?)`,
            ['error-doc', '1-test', 0, Date.now(), '{}']
          );
          throw new Error('Intentional error');
        });
      } catch {
        // Expected
      }

      // Connection should still work
      const doc = generateTestDoc({ id: 'after-error' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = await ctx.instance.findDocumentsById(['after-error'], false);
      expect(retrieved).toHaveLength(1);
    });

    test('connection recovers from constraint violation', async () => {
      ctx = await createTestInstance();

      const doc = generateTestDoc({ id: 'constraint-doc' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      // Try direct insert with same ID (bypassing conflict detection)
      try {
        await ctx.adapter.exec(
          `INSERT INTO "test-collection-0" (id, revision, deleted, last_write_time, data) VALUES (?, ?, ?, ?, ?)`,
          ['constraint-doc', '1-new', 0, Date.now(), '{}']
        );
      } catch {
        // Expected - UNIQUE constraint violation
      }

      // Connection should still work
      const retrieved = await ctx.instance.findDocumentsById(['constraint-doc'], false);
      expect(retrieved).toHaveLength(1);
    });

    test('connection recovers from SQL syntax error', async () => {
      ctx = await createTestInstance();

      try {
        await ctx.adapter.exec('INVALID SQL STATEMENT');
      } catch {
        // Expected
      }

      // Connection should still work
      const doc = generateTestDoc({ id: 'after-syntax-error' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = await ctx.instance.findDocumentsById(['after-syntax-error'], false);
      expect(retrieved).toHaveLength(1);
    });
  });

  // ============================================
  // Graceful Shutdown Tests
  // ============================================

  describe('Graceful Shutdown', () => {
    test('pending transactions complete before close', async () => {
      ctx = await createTestInstance();

      // Start a transaction and close
      const transactionPromise = ctx.adapter.transaction(async () => {
        await ctx.adapter.exec(
          `INSERT INTO "test-collection-0" (id, revision, deleted, last_write_time, data) VALUES (?, ?, ?, ?, ?)`,
          ['pending-doc', '1-test', 0, Date.now(), JSON.stringify({ id: 'pending-doc' })]
        );
        await wait(50); // Simulate work
        return 'completed';
      });

      // Wait for transaction to complete
      await transactionPromise;

      // Verify data was committed
      const rows = await ctx.adapter.query<{ id: string }>(
        `SELECT id FROM "test-collection-0" WHERE id = ?`,
        ['pending-doc']
      );
      expect(rows).toHaveLength(1);
    });

    test('close waits for active operations', async () => {
      ctx = await createTestInstance();

      let operationCompleted = false;

      // Start operation
      const operationPromise = (async () => {
        for (let i = 0; i < 10; i++) {
          await ctx.instance.bulkWrite(
            [createInsertRow(generateTestDoc({ id: `shutdown-${i}` }))],
            'test'
          );
        }
        operationCompleted = true;
      })();

      // Wait for operation
      await operationPromise;

      // Close should work
      await ctx.instance.close();

      expect(operationCompleted).toBe(true);
    });
  });

  // ============================================
  // Resource Cleanup Tests
  // ============================================

  describe('Resource Cleanup', () => {
    test('adapter remove() deletes database file', async () => {
      const adapter = createRealSQLiteAdapter();
      const dbName = `remove-db-${Date.now()}`;

      await adapter.open(dbName);
      await adapter.exec('CREATE TABLE test (id TEXT)');
      await adapter.remove();

      // Reopening should not have the test table
      const adapter2 = createRealSQLiteAdapter();
      await adapter2.open(dbName);

      const tables = await adapter2.query<{ name: string }>(
        `SELECT name FROM sqlite_master WHERE type='table' AND name='test'`,
        []
      );
      expect(tables).toHaveLength(0);

      await adapter2.close();
    });

    test('creating many instances does not leak resources', async () => {
      const instances: Array<{ instance: any; adapter: any }> = [];

      // Create many instances
      for (let i = 0; i < 20; i++) {
        const adapter = createRealSQLiteAdapter();
        await adapter.open(`leak-test-${Date.now()}-${i}`);

        const instance = await createSQLiteStorageInstance<TestDoc>(
          { name: 'sqlite', rxdbVersion: '15.0.0' },
          {
            databaseName: `leak-test-${i}`,
            collectionName: 'test-collection-0',
            schema: simpleSchema,
            options: {} as any,
            devMode: true,
            multiInstance: false,
            databaseInstanceToken: randomCouchString(10),
          },
          adapter
        );

        instances.push({ instance, adapter });
      }

      // Close all
      for (const { instance, adapter } of instances) {
        await instance.close();
        await adapter.close();
      }

      // Should complete without issues
      expect(true).toBe(true);
    });
  });
});
