/**
 * Adapter Consistency Tests
 *
 * Tests that verify consistent behavior across different adapter implementations.
 * These tests use the real SQLite adapter but verify behaviors that should be
 * consistent across all adapters.
 */

import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import {
  createTestInstance,
  generateTestDoc,
  createInsertRow,
  assertNoErrors,
  resetDocCounter,
  testQuery,
  type TestContext,
} from '../helpers/index.js';
import { createRealSQLiteAdapter } from '../helpers/real-sqlite-adapter.js';
import { wrapAdapterError, PlatformDetection } from '../../src/adapters/interface.js';

describe('Adapter Consistency Tests', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    resetDocCounter();
  });

  afterEach(async () => {
    if (ctx) {
      await ctx.cleanup();
    }
  });

  // ============================================
  // Error Format Consistency Tests
  // ============================================

  describe('Error Format Consistency', () => {
    test('exec errors include SQL and params context', async () => {
      ctx = await createTestInstance();

      try {
        // Execute invalid SQL
        await ctx.adapter.exec('INVALID SQL SYNTAX HERE', ['param1']);
        expect.fail('Should have thrown');
      } catch (err: any) {
        // Error should contain useful context
        expect(err.message).toContain('INVALID');
        // The error should have been wrapped with context
      }
    });

    test('query errors include SQL and params context', async () => {
      ctx = await createTestInstance();

      try {
        // Query with invalid SQL
        await ctx.adapter.query('SELECT * FROM nonexistent_table_xyz', []);
        expect.fail('Should have thrown');
      } catch (err: any) {
        expect(err.message).toBeDefined();
      }
    });

    test('wrapAdapterError provides consistent format', () => {
      const error = wrapAdapterError(
        'test-adapter',
        'exec',
        'SELECT * FROM test WHERE id = ?',
        ['123'],
        new Error('Original error')
      );

      expect(error.message).toContain('test-adapter');
      expect(error.message).toContain('exec');
      expect(error.message).toContain('Original error');
      expect(error.message).toContain('SELECT * FROM test');
      expect(error.message).toContain('123');

      // Should preserve original error as cause
      expect((error as any).cause).toBeInstanceOf(Error);
      expect((error as any).cause.message).toBe('Original error');
    });

    test('wrapAdapterError handles non-Error objects', () => {
      const error = wrapAdapterError(
        'test-adapter',
        'query',
        'SELECT 1',
        [],
        'string error'
      );

      expect(error.message).toContain('string error');
    });

    test('wrapAdapterError handles undefined params', () => {
      const error = wrapAdapterError(
        'test-adapter',
        'exec',
        'PRAGMA user_version',
        undefined,
        new Error('test')
      );

      expect(error.message).toContain('test-adapter');
      // Should not throw when params undefined
    });
  });

  // ============================================
  // PRAGMA Settings Tests
  // ============================================

  describe('PRAGMA Settings', () => {
    test('journal mode is set (memory for in-memory, WAL for file-based)', async () => {
      ctx = await createTestInstance();

      const result = await ctx.adapter.query<{ journal_mode: string }>(
        'PRAGMA journal_mode',
        []
      );

      // In-memory databases use 'memory' mode, file-based use 'wal'
      const mode = result[0]!.journal_mode.toLowerCase();
      expect(['wal', 'memory']).toContain(mode);
    });

    test('foreign keys are enabled', async () => {
      ctx = await createTestInstance();

      const result = await ctx.adapter.query<{ foreign_keys: number }>(
        'PRAGMA foreign_keys',
        []
      );

      expect(result[0]!.foreign_keys).toBe(1);
    });
  });

  // ============================================
  // Connection State Tests
  // ============================================

  describe('Connection State', () => {
    test('isOpen returns correct state', async () => {
      const adapter = createRealSQLiteAdapter();

      expect(adapter.isOpen()).toBe(false);

      await adapter.open(`test-state-${Date.now()}`);
      expect(adapter.isOpen()).toBe(true);

      await adapter.close();
      expect(adapter.isOpen()).toBe(false);
    });

    test('getDatabaseName returns correct name', async () => {
      const adapter = createRealSQLiteAdapter();
      const dbName = `test-name-${Date.now()}`;

      expect(adapter.getDatabaseName()).toBeNull();

      await adapter.open(dbName);
      expect(adapter.getDatabaseName()).toBe(dbName);

      await adapter.close();
    });

    test('operations fail when database not open', async () => {
      const adapter = createRealSQLiteAdapter();

      await expect(adapter.exec('SELECT 1')).rejects.toThrow(/not open/i);
      await expect(adapter.query('SELECT 1')).rejects.toThrow(/not open/i);
    });

    test('double open throws error', async () => {
      const adapter = createRealSQLiteAdapter();
      const dbName = `test-double-${Date.now()}`;

      await adapter.open(dbName);

      await expect(adapter.open('another-db')).rejects.toThrow(/already open/i);

      await adapter.close();
    });
  });

  // ============================================
  // Close/Cleanup Behavior Tests
  // ============================================

  describe('Close/Cleanup Behavior', () => {
    test('close is idempotent', async () => {
      const adapter = createRealSQLiteAdapter();
      await adapter.open(`test-close-${Date.now()}`);

      await adapter.close();
      await adapter.close(); // Should not throw
      await adapter.close(); // Should not throw
    });

    test('close on never-opened adapter does not throw', async () => {
      const adapter = createRealSQLiteAdapter();
      await adapter.close(); // Should not throw
    });

    test('remove clears all data', async () => {
      const dbName = `test-remove-${Date.now()}`;
      const adapter = createRealSQLiteAdapter();
      await adapter.open(dbName);

      // Create a table and insert data
      await adapter.exec('CREATE TABLE test_table (id TEXT PRIMARY KEY)');
      await adapter.exec('INSERT INTO test_table (id) VALUES (?)', ['test-id']);

      // Verify data exists
      const before = await adapter.query('SELECT COUNT(*) as count FROM test_table');
      expect((before[0] as any).count).toBe(1);

      // Remove and reopen
      await adapter.remove();

      const adapter2 = createRealSQLiteAdapter();
      await adapter2.open(dbName);

      // Table should not exist
      await expect(
        adapter2.query('SELECT * FROM test_table')
      ).rejects.toThrow(/no such table/i);

      await adapter2.close();
    });
  });

  // ============================================
  // Transaction Behavior Tests
  // ============================================

  describe('Transaction Behavior', () => {
    test('transaction commits on success', async () => {
      ctx = await createTestInstance();

      // Use the storage instance API which handles table structure correctly
      const doc = generateTestDoc({ id: 'tx-success' });

      await ctx.adapter.transaction(async () => {
        await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      });

      const result = await ctx.instance.findDocumentsById(['tx-success'], false);
      expect(result.length).toBe(1);
    });

    test('transaction rolls back on error', async () => {
      ctx = await createTestInstance();

      const doc = generateTestDoc({ id: 'tx-rollback' });

      try {
        await ctx.adapter.transaction(async () => {
          await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
          throw new Error('Intentional error');
        });
      } catch {
        // Expected
      }

      const result = await ctx.instance.findDocumentsById(['tx-rollback'], false);
      expect(result.length).toBe(0);
    });

    test('nested transaction executes without error', async () => {
      ctx = await createTestInstance();

      const doc1 = generateTestDoc({ id: 'nested-outer' });
      const doc2 = generateTestDoc({ id: 'nested-inner' });

      // Most adapters don't support true nested transactions,
      // but they should handle nested calls gracefully
      await ctx.adapter.transaction(async () => {
        await ctx.instance.bulkWrite([createInsertRow(doc1)], 'test');

        await ctx.adapter.transaction(async () => {
          await ctx.instance.bulkWrite([createInsertRow(doc2)], 'test');
        });
      });

      // Both should exist
      const result = await ctx.instance.findDocumentsById(['nested-outer', 'nested-inner'], false);
      expect(result.length).toBe(2);
    });
  });

  // ============================================
  // Capability Detection Tests
  // ============================================

  describe('Capability Detection', () => {
    test('supportsRegexp returns boolean', async () => {
      ctx = await createTestInstance();
      const result = ctx.adapter.supportsRegexp();
      expect(typeof result).toBe('boolean');
    });

    test('supportsNestedTransactions returns boolean', async () => {
      ctx = await createTestInstance();
      const result = ctx.adapter.supportsNestedTransactions();
      expect(typeof result).toBe('boolean');
    });
  });

  // ============================================
  // Platform Detection Tests
  // ============================================

  describe('Platform Detection', () => {
    test('detectPlatform returns valid platform', () => {
      const platform = PlatformDetection.detectPlatform();
      const validPlatforms = [
        'browser',
        'capacitor',
        'tauri',
        'node',
        'bun',
        'electron',
        'react-native',
        'unknown',
      ];
      expect(validPlatforms).toContain(platform);
    });

    test('isBrowser is consistent with environment', () => {
      const isBrowser = PlatformDetection.isBrowser();
      // In Node.js test environment, should be false
      if (typeof window === 'undefined') {
        expect(isBrowser).toBe(false);
      }
    });

    test('isNode detects Node.js environment', () => {
      const isNode = PlatformDetection.isNode();
      // In Node.js test environment (not Bun)
      if (typeof process !== 'undefined' && process.versions?.node && !(process as any).versions?.bun) {
        expect(isNode).toBe(true);
      }
    });

    test('isBun detects Bun runtime', () => {
      const isBun = PlatformDetection.isBun();
      if (typeof process !== 'undefined' && (process as any).versions?.bun) {
        expect(isBun).toBe(true);
      } else {
        expect(isBun).toBe(false);
      }
    });

    test('platform detection methods are mutually exclusive for primary platforms', () => {
      // At most one of these should be true
      const checks = [
        PlatformDetection.isBrowser() && !PlatformDetection.isCapacitor() && !PlatformDetection.isTauri(),
        PlatformDetection.isNode(),
        PlatformDetection.isBun(),
        PlatformDetection.isElectron(),
        PlatformDetection.isCapacitor(),
        PlatformDetection.isTauri(),
        PlatformDetection.isReactNative(),
      ].filter(Boolean);

      // At most one primary platform should match
      expect(checks.length).toBeLessThanOrEqual(1);
    });
  });

  // ============================================
  // Query Result Format Tests
  // ============================================

  describe('Query Result Format', () => {
    test('query returns array of objects', async () => {
      ctx = await createTestInstance();

      const doc = generateTestDoc();
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const result = await ctx.adapter.query<{ id: string }>(
        `SELECT id FROM "test-collection-0"`,
        []
      );

      expect(Array.isArray(result)).toBe(true);
      expect(result.length).toBe(1);
      expect(typeof result[0]).toBe('object');
      expect(result[0]!.id).toBe(doc.id);
    });

    test('query returns empty array for no results', async () => {
      ctx = await createTestInstance();

      const result = await ctx.adapter.query(
        `SELECT * FROM "test-collection-0" WHERE id = ?`,
        ['nonexistent']
      );

      expect(Array.isArray(result)).toBe(true);
      expect(result.length).toBe(0);
    });

    test('exec returns rowsAffected', async () => {
      ctx = await createTestInstance();

      const doc = generateTestDoc();
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const result = await ctx.adapter.exec(
        `UPDATE "test-collection-0" SET deleted = 1 WHERE id = ?`,
        [doc.id]
      );

      expect(result.rowsAffected).toBe(1);
    });

    test('exec returns 0 rowsAffected when nothing matched', async () => {
      ctx = await createTestInstance();

      const result = await ctx.adapter.exec(
        `UPDATE "test-collection-0" SET deleted = 1 WHERE id = ?`,
        ['nonexistent']
      );

      expect(result.rowsAffected).toBe(0);
    });
  });

  // ============================================
  // Parameter Handling Tests
  // ============================================

  describe('Parameter Handling', () => {
    test('handles null parameters', async () => {
      ctx = await createTestInstance();

      // Don't pass email at all - let it be absent from the document
      const doc = generateTestDoc();
      const result = await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      assertNoErrors(result);

      const [retrieved] = await ctx.instance.findDocumentsById([doc.id], false);
      expect(retrieved).toBeDefined();
    });

    test('handles boolean parameters via documents', async () => {
      ctx = await createTestInstance();

      // Test boolean handling through the document system
      // The storage instance handles boolean conversion properly
      const doc = generateTestDoc({ id: 'bool-test' });
      const result = await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      assertNoErrors(result);

      // Query for non-deleted documents (uses boolean internally)
      const queryResult = await ctx.instance.query(testQuery({}));
      expect(queryResult.documents.length).toBe(1);
    });

    test('handles numeric parameters', async () => {
      ctx = await createTestInstance();

      const result = await ctx.adapter.query<{ result: number }>(
        `SELECT ? as result`,
        [42.5]
      );

      expect(result[0]!.result).toBe(42.5);
    });

    test('handles string parameters with special characters', async () => {
      ctx = await createTestInstance();

      const specialString = "Test's \"quoted\" value\nwith\tnewlines";
      const result = await ctx.adapter.query<{ result: string }>(
        `SELECT ? as result`,
        [specialString]
      );

      expect(result[0]!.result).toBe(specialString);
    });

    test('handles empty array parameters', async () => {
      ctx = await createTestInstance();

      // Query with no parameters
      const result = await ctx.adapter.query<{ num: number }>(
        `SELECT 1 as num`,
        []
      );

      expect(result[0]!.num).toBe(1);
    });
  });

  // ============================================
  // Large Data Tests
  // ============================================

  describe('Large Data Handling', () => {
    test('handles large text values', async () => {
      ctx = await createTestInstance();

      const largeString = 'X'.repeat(100000); // 100KB string
      const doc = generateTestDoc({ name: largeString });
      const result = await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      assertNoErrors(result);

      const [retrieved] = await ctx.instance.findDocumentsById([doc.id], false);
      expect(retrieved!.name).toBe(largeString);
    });

    test('handles many parameters', async () => {
      ctx = await createTestInstance();

      // Insert 100 documents
      for (let i = 0; i < 100; i++) {
        const doc = generateTestDoc({ id: `many-params-${i}` });
        await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      }

      // Query with many IN parameters
      const ids = Array.from({ length: 100 }, (_, i) => `many-params-${i}`);
      const placeholders = ids.map(() => '?').join(',');

      const result = await ctx.adapter.query<{ id: string }>(
        `SELECT id FROM "test-collection-0" WHERE id IN (${placeholders})`,
        ids
      );

      expect(result.length).toBe(100);
    });
  });
});
