/**
 * Reliability and Recovery Tests
 *
 * Production-critical tests for:
 * - Database connection lifecycle
 * - Recovery from errors
 * - WAL mode behavior
 * - Lock handling
 * - Graceful degradation
 * - Instance cleanup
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
  RxStorageInstanceSQLite,
} from '../../src/rx-storage-instance-sqlite.js';
import { simpleSchema, type TestDoc } from '../helpers/test-utils.js';
import { randomCouchString } from 'rxdb/plugins/core';

describe('Reliability and Recovery Tests', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    resetDocCounter();
    ctx = await createTestInstance();
  });

  afterEach(async () => {
    try {
      await ctx.cleanup();
    } catch {
      // Ignore cleanup errors in reliability tests
    }
  });

  // ============================================
  // Connection Lifecycle Tests
  // ============================================

  describe('Connection Lifecycle', () => {
    test('adapter reports correct open state', async () => {
      const adapter = createRealSQLiteAdapter();

      expect(adapter.isOpen()).toBe(false);

      await adapter.open(`lifecycle-test-${Date.now()}`);
      expect(adapter.isOpen()).toBe(true);

      await adapter.close();
      expect(adapter.isOpen()).toBe(false);
    });

    test('multiple close calls are safe', async () => {
      const adapter = createRealSQLiteAdapter();
      await adapter.open(`multi-close-${Date.now()}`);

      // Multiple close calls should not throw
      await adapter.close();
      await adapter.close();
      await adapter.close();

      expect(adapter.isOpen()).toBe(false);
    });

    test('storage instance reports closed state correctly', async () => {
      expect(ctx.instance.internals.closed).toBe(false);

      await ctx.instance.close();

      expect(ctx.instance.internals.closed).toBe(true);
    });

    test('operations on closed instance throw appropriate errors', async () => {
      // Insert a document first
      const doc = generateTestDoc({ id: 'close-test' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      // Close the instance
      await ctx.instance.close();

      // All operations should throw
      await expect(ctx.instance.bulkWrite([createInsertRow(generateTestDoc())], 'test'))
        .rejects.toThrow(/closed/i);

      await expect(ctx.instance.findDocumentsById(['close-test'], false))
        .rejects.toThrow(/closed/i);

      await expect(ctx.instance.query({ query: { selector: {} }, queryPlan: { index: [] } } as any))
        .rejects.toThrow(/closed/i);

      await expect(ctx.instance.count({ query: { selector: {} }, queryPlan: { index: [] } } as any))
        .rejects.toThrow(/closed/i);

      await expect(ctx.instance.getChangedDocumentsSince(100))
        .rejects.toThrow(/closed/i);
    });

    test('reopening database after close works', async () => {
      const dbName = `reopen-test-${Date.now()}`;

      // First instance
      const adapter1 = createRealSQLiteAdapter();
      await adapter1.open(dbName);

      const instance1 = await createSQLiteStorageInstance<TestDoc>(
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
        adapter1
      );

      // Insert data
      const doc = generateTestDoc({ id: 'persist-test' });
      await instance1.bulkWrite([createInsertRow(doc)], 'test');

      // Verify data exists before close
      const beforeClose = await instance1.findDocumentsById(['persist-test'], false);
      expect(beforeClose).toHaveLength(1);

      // Close
      await instance1.close();
      await adapter1.close();

      // Reopen - NOTE: in-memory databases don't persist data
      // This test verifies the reopening works, not persistence
      const adapter2 = createRealSQLiteAdapter();
      await adapter2.open(dbName);

      const instance2 = await createSQLiteStorageInstance<TestDoc>(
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
        adapter2
      );

      // Verify instance is usable after reopen
      // (Data persistence depends on storage type - in-memory won't persist)
      expect(adapter2.isOpen()).toBe(true);

      // Can insert new data
      const newDoc = generateTestDoc({ id: 'after-reopen' });
      await instance2.bulkWrite([createInsertRow(newDoc)], 'test');

      const retrieved = await instance2.findDocumentsById(['after-reopen'], false);
      expect(retrieved).toHaveLength(1);

      await instance2.close();
      await adapter2.close();
    });
  });

  // ============================================
  // Error Recovery Tests
  // ============================================

  describe('Error Recovery', () => {
    test('recovers from failed transaction', async () => {
      // Insert initial data
      const doc = generateTestDoc({ id: 'recovery-test' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      // Force a transaction error
      try {
        await ctx.adapter.transaction(async () => {
          await ctx.adapter.exec(
            `INSERT INTO "test-collection-0" (id, revision, deleted, last_write_time, data) VALUES (?, ?, ?, ?, ?)`,
            ['temp-doc', '1-test', 0, Date.now(), JSON.stringify({ id: 'temp-doc' })]
          );
          throw new Error('Intentional failure');
        });
      } catch {
        // Expected
      }

      // Adapter should still be usable
      const result = await ctx.adapter.query<{ id: string }>(
        `SELECT id FROM "test-collection-0"`,
        []
      );
      expect(result).toHaveLength(1);
      expect(result[0]!.id).toBe('recovery-test');

      // Instance should still work
      const doc2 = generateTestDoc({ id: 'after-recovery' });
      await ctx.instance.bulkWrite([createInsertRow(doc2)], 'test');

      const docs = await ctx.instance.findDocumentsById(['recovery-test', 'after-recovery'], false);
      expect(docs).toHaveLength(2);
    });

    test('handles SQL syntax errors gracefully', async () => {
      // Bad SQL should throw but not break the connection
      await expect(
        ctx.adapter.exec('INVALID SQL SYNTAX HERE')
      ).rejects.toThrow();

      // Connection should still work
      const doc = generateTestDoc({ id: 'after-error' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = await ctx.instance.findDocumentsById(['after-error'], false);
      expect(retrieved).toHaveLength(1);
    });

    test('handles constraint violations gracefully', async () => {
      // Insert a document
      const doc = generateTestDoc({ id: 'unique-test' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      // Try to insert with same primary key via raw SQL (bypassing conflict detection)
      await expect(
        ctx.adapter.exec(
          `INSERT INTO "test-collection-0" (id, revision, deleted, last_write_time, data) VALUES (?, ?, ?, ?, ?)`,
          ['unique-test', '1-new', 0, Date.now(), JSON.stringify({ id: 'unique-test' })]
        )
      ).rejects.toThrow();

      // Original data should still be there
      const retrieved = await ctx.instance.findDocumentsById(['unique-test'], false);
      expect(retrieved).toHaveLength(1);
    });

    test('consecutive errors do not accumulate', async () => {
      // Multiple consecutive errors
      for (let i = 0; i < 10; i++) {
        try {
          await ctx.adapter.exec('INVALID SQL');
        } catch {
          // Expected
        }
      }

      // Should still work
      const doc = generateTestDoc({ id: 'after-many-errors' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = await ctx.instance.findDocumentsById(['after-many-errors'], false);
      expect(retrieved).toHaveLength(1);
    });
  });

  // ============================================
  // Transaction Isolation Tests
  // ============================================

  describe('Transaction Isolation', () => {
    test('transaction changes are atomic', async () => {
      const docs = [
        generateTestDoc({ id: 'atomic-1' }),
        generateTestDoc({ id: 'atomic-2' }),
        generateTestDoc({ id: 'atomic-3' }),
      ];

      // All inserts in single bulkWrite (which uses transaction)
      await ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'test');

      // All should be present
      const retrieved = await ctx.instance.findDocumentsById(
        docs.map(d => d.id),
        false
      );
      expect(retrieved).toHaveLength(3);
    });

    test('failed transaction does not leave partial data', async () => {
      try {
        await ctx.adapter.transaction(async () => {
          await ctx.adapter.exec(
            `INSERT INTO "test-collection-0" (id, revision, deleted, last_write_time, data) VALUES (?, ?, ?, ?, ?)`,
            ['partial-1', '1-test', 0, Date.now(), JSON.stringify({ id: 'partial-1' })]
          );
          await ctx.adapter.exec(
            `INSERT INTO "test-collection-0" (id, revision, deleted, last_write_time, data) VALUES (?, ?, ?, ?, ?)`,
            ['partial-2', '1-test', 0, Date.now(), JSON.stringify({ id: 'partial-2' })]
          );
          // Force failure
          throw new Error('Transaction failed');
        });
      } catch {
        // Expected
      }

      // Neither document should exist
      const rows = await ctx.adapter.query<{ id: string }>(
        `SELECT id FROM "test-collection-0" WHERE id IN (?, ?)`,
        ['partial-1', 'partial-2']
      );
      expect(rows).toHaveLength(0);
    });

    test('nested transaction failure rolls back outer transaction', async () => {
      try {
        await ctx.adapter.transaction(async () => {
          await ctx.adapter.exec(
            `INSERT INTO "test-collection-0" (id, revision, deleted, last_write_time, data) VALUES (?, ?, ?, ?, ?)`,
            ['outer-doc', '1-test', 0, Date.now(), JSON.stringify({ id: 'outer-doc' })]
          );

          await ctx.adapter.transaction(async () => {
            await ctx.adapter.exec(
              `INSERT INTO "test-collection-0" (id, revision, deleted, last_write_time, data) VALUES (?, ?, ?, ?, ?)`,
              ['inner-doc', '1-test', 0, Date.now(), JSON.stringify({ id: 'inner-doc' })]
            );
            throw new Error('Inner transaction failed');
          });
        });
      } catch {
        // Expected
      }

      // Both should be rolled back
      const rows = await ctx.adapter.query<{ id: string }>(
        `SELECT id FROM "test-collection-0" WHERE id IN (?, ?)`,
        ['outer-doc', 'inner-doc']
      );
      expect(rows).toHaveLength(0);
    });
  });

  // ============================================
  // Concurrent Access Tests
  // ============================================

  describe('Concurrent Access', () => {
    test('handles many concurrent reads', async () => {
      // Insert test data
      const docs = Array.from({ length: 50 }, (_, i) =>
        generateTestDoc({ id: `concurrent-read-${i}` })
      );
      await ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'test');

      // Many concurrent reads
      const readPromises = Array.from({ length: 100 }, () =>
        ctx.instance.findDocumentsById(
          docs.slice(0, 10).map(d => d.id),
          false
        )
      );

      const results = await Promise.all(readPromises);

      // All reads should succeed
      results.forEach(result => {
        expect(result).toHaveLength(10);
      });
    });

    test('handles concurrent writes to different documents', async () => {
      const writePromises = Array.from({ length: 20 }, (_, i) =>
        ctx.instance.bulkWrite(
          [createInsertRow(generateTestDoc({ id: `concurrent-write-${i}` }))],
          'test'
        )
      );

      const results = await Promise.all(writePromises);

      // All writes should succeed
      results.forEach(result => {
        expect(result.error).toHaveLength(0);
      });

      // All documents should exist
      const count = await ctx.instance.count({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);
      expect(count.count).toBe(20);
    });

    test('handles mixed concurrent reads and writes', async () => {
      // Pre-populate some data
      const initialDocs = Array.from({ length: 20 }, (_, i) =>
        generateTestDoc({ id: `mixed-initial-${i}` })
      );
      await ctx.instance.bulkWrite(initialDocs.map(d => createInsertRow(d)), 'test');

      // Mixed operations
      const operations: Promise<any>[] = [];

      for (let i = 0; i < 50; i++) {
        if (i % 3 === 0) {
          // Write
          operations.push(
            ctx.instance.bulkWrite(
              [createInsertRow(generateTestDoc({ id: `mixed-new-${i}` }))],
              'test'
            )
          );
        } else {
          // Read
          operations.push(
            ctx.instance.findDocumentsById(
              initialDocs.slice(0, 5).map(d => d.id),
              false
            )
          );
        }
      }

      await Promise.all(operations);

      // Should have initial docs + new docs
      const count = await ctx.instance.count({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);
      expect(count.count).toBeGreaterThanOrEqual(20);
    });

    test('transaction queue prevents overlapping transactions', async () => {
      const results: number[] = [];

      // Start multiple transactions that should be serialized
      const promises = Array.from({ length: 10 }, (_, i) =>
        ctx.adapter.transaction(async () => {
          // Each transaction does some work
          await ctx.adapter.exec(
            `INSERT INTO "test-collection-0" (id, revision, deleted, last_write_time, data) VALUES (?, ?, ?, ?, ?)`,
            [`queue-test-${i}`, '1-test', 0, Date.now(), JSON.stringify({ id: `queue-test-${i}` })]
          );
          results.push(i);
          return i;
        })
      );

      await Promise.all(promises);

      // All transactions should complete
      expect(results).toHaveLength(10);

      // All documents should exist
      const rows = await ctx.adapter.query<{ id: string }>(
        `SELECT id FROM "test-collection-0" WHERE id LIKE 'queue-test-%'`,
        []
      );
      expect(rows).toHaveLength(10);
    });
  });

  // ============================================
  // Data Integrity Tests
  // ============================================

  describe('Data Integrity', () => {
    test('revision is incremented on updates', async () => {
      const doc = generateTestDoc({ id: 'revision-test' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      let current = (await ctx.instance.findDocumentsById(['revision-test'], false))[0]!;
      const firstRev = current._rev;

      // Update
      const updated = { ...doc, name: 'Updated' };
      await ctx.instance.bulkWrite([createUpdateRow(updated, current)], 'test');

      current = (await ctx.instance.findDocumentsById(['revision-test'], false))[0]!;
      const secondRev = current._rev;

      expect(secondRev).not.toBe(firstRev);
    });

    test('lwt (last write time) is updated on changes', async () => {
      const doc = generateTestDoc({ id: 'lwt-test' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const first = (await ctx.instance.findDocumentsById(['lwt-test'], false))[0]!;
      const firstLwt = first._meta.lwt;

      await wait(10);

      // Update
      const updated = { ...doc, name: 'Updated' };
      await ctx.instance.bulkWrite([createUpdateRow(updated, first)], 'test');

      const second = (await ctx.instance.findDocumentsById(['lwt-test'], false))[0]!;
      const secondLwt = second._meta.lwt;

      expect(secondLwt).toBeGreaterThan(firstLwt);
    });

    test('deleted documents are marked correctly', async () => {
      const doc = generateTestDoc({ id: 'delete-integrity' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const current = (await ctx.instance.findDocumentsById(['delete-integrity'], false))[0]!;

      // Delete
      await ctx.instance.bulkWrite([{
        document: { ...current, _deleted: true, _rev: '', _meta: { lwt: Date.now() } },
        previous: current,
      }], 'test');

      // Should not appear in normal query
      const normal = await ctx.instance.findDocumentsById(['delete-integrity'], false);
      expect(normal).toHaveLength(0);

      // Should appear with withDeleted
      const withDeleted = await ctx.instance.findDocumentsById(['delete-integrity'], true);
      expect(withDeleted).toHaveLength(1);
      expect(withDeleted[0]!._deleted).toBe(true);
    });

    test('JSON data is stored and retrieved exactly', async () => {
      const complexData = {
        id: 'json-test',
        name: 'Complex',
        age: 25,
        status: 'active' as const,
        tags: ['tag1', 'tag2', 'tag3'],
        metadata: {
          createdBy: 'test-user',
          version: 42,
          nested: {
            deep: 'value',
          },
        },
      };

      await ctx.instance.bulkWrite([createInsertRow(complexData)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['json-test'], false))[0]!;

      expect(retrieved.name).toBe(complexData.name);
      expect(retrieved.age).toBe(complexData.age);
      expect(retrieved.tags).toEqual(complexData.tags);
      expect(retrieved.metadata).toEqual(complexData.metadata);
    });
  });

  // ============================================
  // Cleanup Tests
  // ============================================

  describe('Cleanup Operations', () => {
    test('cleanup removes old deleted documents', async () => {
      // Insert and delete a document
      const doc = generateTestDoc({ id: 'cleanup-test' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const current = (await ctx.instance.findDocumentsById(['cleanup-test'], false))[0]!;

      await ctx.instance.bulkWrite([{
        document: { ...current, _deleted: true, _rev: '', _meta: { lwt: Date.now() } },
        previous: current,
      }], 'test');

      // Should be there with deleted flag
      let withDeleted = await ctx.instance.findDocumentsById(['cleanup-test'], true);
      expect(withDeleted).toHaveLength(1);

      // Run cleanup (with 0 minimumDeletedTime to clean immediately)
      await ctx.instance.cleanup(0);

      // Should be gone completely
      withDeleted = await ctx.instance.findDocumentsById(['cleanup-test'], true);
      expect(withDeleted).toHaveLength(0);
    });

    test('cleanup preserves non-deleted documents', async () => {
      const docs = [
        generateTestDoc({ id: 'keep-1' }),
        generateTestDoc({ id: 'keep-2' }),
      ];
      await ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'test');

      // Run cleanup
      await ctx.instance.cleanup(0);

      // Documents should still exist
      const retrieved = await ctx.instance.findDocumentsById(['keep-1', 'keep-2'], false);
      expect(retrieved).toHaveLength(2);
    });

    test('remove() drops collection tables', async () => {
      // Insert data
      const doc = generateTestDoc({ id: 'remove-test' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      // Remove collection
      await ctx.instance.remove();

      // Table should not exist
      await expect(
        ctx.adapter.query(`SELECT * FROM "test-collection-0"`, [])
      ).rejects.toThrow();
    });
  });

  // ============================================
  // Edge Cases
  // ============================================

  describe('Edge Cases', () => {
    test('handles very rapid sequential operations', async () => {
      const doc = generateTestDoc({ id: 'rapid-test', age: 0 });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      // Very rapid updates
      for (let i = 1; i <= 50; i++) {
        const current = (await ctx.instance.findDocumentsById(['rapid-test'], false))[0]!;
        const updated = { ...doc, age: i };
        await ctx.instance.bulkWrite([createUpdateRow(updated, current)], 'test');
      }

      const final = (await ctx.instance.findDocumentsById(['rapid-test'], false))[0]!;
      expect(final.age).toBe(50);
    });

    test('handles empty bulk write', async () => {
      const result = await ctx.instance.bulkWrite([], 'test');
      expect(result.error).toHaveLength(0);
    });

    test('handles query on empty collection', async () => {
      const result = await ctx.instance.query({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);

      expect(result.documents).toHaveLength(0);
    });

    test('handles findDocumentsById with empty array', async () => {
      // Empty array may return empty results or throw depending on implementation
      const result = await ctx.instance.findDocumentsById([], false);
      expect(result).toEqual([]);
    });

    test('handles findDocumentsById with non-existent IDs', async () => {
      const result = await ctx.instance.findDocumentsById(
        ['non-existent-1', 'non-existent-2'],
        false
      );
      expect(result).toHaveLength(0);
    });

    test('handles getChangedDocumentsSince with limit 0', async () => {
      const doc = generateTestDoc({ id: 'limit-zero' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      // limit 0 should be rejected
      await expect(
        ctx.instance.getChangedDocumentsSince(0)
      ).rejects.toThrow();
    });
  });
});
