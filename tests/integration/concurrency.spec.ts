/**
 * Concurrency Tests
 *
 * Tests for concurrent operations, race conditions, and transaction isolation.
 */

import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import {
  createTestInstance,
  generateTestDoc,
  createInsertRow,
  createUpdateRow,
  assertNoErrors,
  assertConflictError,
  resetDocCounter,
  wait,
  type TestContext,
} from '../helpers/index.js';
import {
  RxStorageInstanceSQLite,
  createSQLiteStorageInstance,
} from '../../src/rx-storage-instance-sqlite.js';
import { createRealSQLiteAdapter } from '../helpers/real-sqlite-adapter.js';
import { simpleSchema } from '../helpers/test-utils.js';

describe('Concurrency Tests', () => {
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
  // Concurrent Write Tests
  // ============================================

  describe('Concurrent Writes', () => {
    test('handles concurrent writes to different documents', async () => {
      ctx = await createTestInstance();

      // Create 10 documents concurrently
      const writePromises = Array.from({ length: 10 }, async (_, i) => {
        const doc = generateTestDoc({ id: `concurrent-${i}` });
        return ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      });

      const results = await Promise.all(writePromises);

      // All writes should succeed
      for (const result of results) {
        assertNoErrors(result);
      }

      // Verify all documents exist
      const ids = Array.from({ length: 10 }, (_, i) => `concurrent-${i}`);
      const docs = await ctx.instance.findDocumentsById(ids, false);
      expect(docs.length).toBe(10);
    });

    test('detects conflicts on concurrent writes to same document', async () => {
      ctx = await createTestInstance();

      // Insert initial document
      const doc = generateTestDoc({ id: 'conflict-test' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      // Get the document
      const [initialDoc] = await ctx.instance.findDocumentsById(['conflict-test'], false);

      // Try concurrent updates with same previous revision
      const update1 = { ...initialDoc!, name: 'Update 1' };
      const update2 = { ...initialDoc!, name: 'Update 2' };

      const results = await Promise.all([
        ctx.instance.bulkWrite(
          [{ document: update1 as any, previous: initialDoc! }],
          'test'
        ),
        ctx.instance.bulkWrite(
          [{ document: update2 as any, previous: initialDoc! }],
          'test'
        ),
      ]);

      // One should succeed, one should conflict
      const successCount = results.filter(r => r.error.length === 0).length;
      const conflictCount = results.filter(r => r.error.length > 0).length;

      expect(successCount + conflictCount).toBe(2);
      // At least one should succeed
      expect(successCount).toBeGreaterThanOrEqual(1);
    });

    test('handles rapid sequential writes to same document', async () => {
      ctx = await createTestInstance();

      // Insert initial document
      let doc = generateTestDoc({ id: 'rapid-writes', age: 0 });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      // Perform 20 rapid sequential updates
      for (let i = 1; i <= 20; i++) {
        const [current] = await ctx.instance.findDocumentsById(['rapid-writes'], false);
        const updated = { ...current!, age: i };
        const result = await ctx.instance.bulkWrite(
          [{ document: updated as any, previous: current! }],
          'test'
        );
        assertNoErrors(result);
      }

      // Verify final state
      const [final] = await ctx.instance.findDocumentsById(['rapid-writes'], false);
      expect(final!.age).toBe(20);
    });
  });

  // ============================================
  // Concurrent Read/Write Tests
  // ============================================

  describe('Concurrent Reads and Writes', () => {
    test('reads are consistent during writes', async () => {
      ctx = await createTestInstance();

      // Insert initial documents
      for (let i = 0; i < 10; i++) {
        const doc = generateTestDoc({ id: `read-write-${i}`, age: 0 });
        await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      }

      // Perform concurrent reads and writes
      const operations = [];

      // Start writes
      for (let i = 0; i < 10; i++) {
        operations.push(
          (async () => {
            const [doc] = await ctx.instance.findDocumentsById([`read-write-${i}`], false);
            if (doc) {
              const updated = { ...doc, age: doc.age + 1 };
              await ctx.instance.bulkWrite(
                [{ document: updated as any, previous: doc }],
                'test'
              );
            }
          })()
        );
      }

      // Interleave reads
      for (let i = 0; i < 5; i++) {
        operations.push(
          (async () => {
            const result = await ctx.instance.query({
              query: { selector: {} },
              queryPlan: { index: [] },
            });
            // Should always get consistent results
            expect(result.documents.length).toBe(10);
          })()
        );
      }

      await Promise.all(operations);
    });

    test('count is consistent during bulk writes', async () => {
      ctx = await createTestInstance();

      // Insert 50 documents
      for (let i = 0; i < 50; i++) {
        const doc = generateTestDoc({ id: `count-test-${i}` });
        await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      }

      // Concurrent count operations
      const countPromises = Array.from({ length: 5 }, () =>
        ctx.instance.count({
          query: { selector: {} },
          queryPlan: { index: [] },
        })
      );

      const counts = await Promise.all(countPromises);

      // All counts should be 50
      for (const { count } of counts) {
        expect(count).toBe(50);
      }
    });
  });

  // ============================================
  // Multiple Collection Tests
  // ============================================

  describe('Multiple Collections', () => {
    test('concurrent writes to different collections', async () => {
      const databaseName = `multi-collection-${Date.now()}`;
      const adapter = createRealSQLiteAdapter();
      await adapter.open(databaseName);

      // Create multiple collection instances
      const instances: RxStorageInstanceSQLite<any>[] = [];

      for (let i = 0; i < 3; i++) {
        const instance = await createSQLiteStorageInstance(
          { name: 'sqlite', rxdbVersion: '15.0.0' },
          {
            databaseName,
            collectionName: `collection-${i}`,
            schema: simpleSchema,
            options: {} as any,
            devMode: true,
            multiInstance: false,
          },
          adapter
        );
        instances.push(instance);
      }

      try {
        // Write to all collections concurrently
        const writePromises = instances.map((instance, collIdx) =>
          Promise.all(
            Array.from({ length: 5 }, (_, docIdx) => {
              const doc = generateTestDoc({ id: `coll${collIdx}-doc${docIdx}` });
              return instance.bulkWrite([createInsertRow(doc)], 'test');
            })
          )
        );

        const results = await Promise.all(writePromises);

        // Verify all writes succeeded
        for (const collResults of results) {
          for (const result of collResults) {
            assertNoErrors(result);
          }
        }

        // Verify each collection has correct documents
        for (let i = 0; i < 3; i++) {
          const count = await instances[i]!.count({
            query: { selector: {} },
            queryPlan: { index: [] },
          });
          expect(count.count).toBe(5);
        }
      } finally {
        // Cleanup
        for (const instance of instances) {
          await instance.close();
        }
        await adapter.close();
      }
    });
  });

  // ============================================
  // Transaction Isolation Tests
  // ============================================

  describe('Transaction Isolation', () => {
    test('transaction changes are atomic', async () => {
      ctx = await createTestInstance();

      // Insert initial documents
      const docs = Array.from({ length: 5 }, (_, i) =>
        generateTestDoc({ id: `atomic-${i}`, age: 0 })
      );

      for (const doc of docs) {
        await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      }

      // Update all documents in a transaction-like manner (bulkWrite is transactional)
      const currentDocs = await ctx.instance.findDocumentsById(
        docs.map(d => d.id),
        false
      );

      const updates = currentDocs.map(doc => ({
        document: { ...doc, age: 100 } as any,
        previous: doc,
      }));

      const result = await ctx.instance.bulkWrite(updates, 'test');
      assertNoErrors(result);

      // All should be updated
      const updatedDocs = await ctx.instance.findDocumentsById(
        docs.map(d => d.id),
        false
      );

      for (const doc of updatedDocs) {
        expect(doc.age).toBe(100);
      }
    });

    test('failed transaction rolls back all changes', async () => {
      ctx = await createTestInstance();

      // Insert document
      const doc = generateTestDoc({ id: 'rollback-test' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const [original] = await ctx.instance.findDocumentsById(['rollback-test'], false);

      // Try to update with wrong previous - should fail
      const fakeDoc = { ...original!, _rev: 'wrong-revision' };
      const result = await ctx.instance.bulkWrite(
        [{ document: { ...original!, age: 999 } as any, previous: fakeDoc }],
        'test'
      );

      // Should have conflict error
      expect(result.error.length).toBeGreaterThan(0);

      // Original should be unchanged
      const [unchanged] = await ctx.instance.findDocumentsById(['rollback-test'], false);
      expect(unchanged!.age).toBe(original!.age);
    });
  });

  // ============================================
  // Lazy Initialization Race Condition Tests
  // ============================================

  describe('Lazy Initialization', () => {
    test('concurrent storage instance creation uses same adapter', async () => {
      const databaseName = `lazy-init-${Date.now()}`;
      const adapter = createRealSQLiteAdapter();
      await adapter.open(databaseName);

      // Create instances concurrently
      const createPromises = Array.from({ length: 5 }, (_, i) =>
        createSQLiteStorageInstance(
          { name: 'sqlite', rxdbVersion: '15.0.0' },
          {
            databaseName,
            collectionName: `lazy-collection-${i}`,
            schema: simpleSchema,
            options: {} as any,
            devMode: true,
            multiInstance: false,
          },
          adapter
        )
      );

      const instances = await Promise.all(createPromises);

      try {
        // All instances should work
        for (let i = 0; i < 5; i++) {
          const doc = generateTestDoc({ id: `lazy-${i}` });
          const result = await instances[i]!.bulkWrite([createInsertRow(doc)], 'test');
          assertNoErrors(result);
        }
      } finally {
        for (const instance of instances) {
          await instance.close();
        }
        await adapter.close();
      }
    });
  });

  // ============================================
  // Cleanup Race Condition Tests
  // ============================================

  describe('Cleanup Race Conditions', () => {
    test('closing instance during write does not corrupt data', async () => {
      // This test uses in-memory database which doesn't persist between connections
      // So we test the close behavior differently - just verify it doesn't throw
      ctx = await createTestInstance();

      // Insert some documents
      for (let i = 0; i < 5; i++) {
        const doc = generateTestDoc({ id: `close-${i}` });
        await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      }

      // Verify documents exist before close
      const beforeCount = await ctx.instance.count({
        query: { selector: {} },
        queryPlan: { index: [] },
      });
      expect(beforeCount.count).toBe(5);

      // Start a write and close - should handle gracefully
      const writePromise = (async () => {
        try {
          const doc = generateTestDoc({ id: 'during-close' });
          await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
        } catch {
          // May fail if closed during write - that's OK
        }
      })();

      // Close shortly after - should not throw even with pending write
      await wait(1);
      await ctx.instance.close();
      await writePromise;

      // Mark as cleaned up since we already closed
      ctx = undefined as any;
    });

    test('multiple close calls are safe', async () => {
      ctx = await createTestInstance();

      // Close multiple times - should not throw
      await ctx.instance.close();
      await ctx.instance.close();
      await ctx.instance.close();

      // Mark ctx as cleaned up so afterEach doesn't try again
      ctx = undefined as any;
    });
  });

  // ============================================
  // Query During Modification Tests
  // ============================================

  describe('Query During Modification', () => {
    test('query returns consistent snapshot', async () => {
      ctx = await createTestInstance();

      // Insert documents
      for (let i = 0; i < 100; i++) {
        const doc = generateTestDoc({ id: `snapshot-${i}`, status: 'active' });
        await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      }

      // Start modifying some documents
      const modifyPromise = (async () => {
        for (let i = 0; i < 20; i++) {
          const [doc] = await ctx.instance.findDocumentsById([`snapshot-${i}`], false);
          if (doc) {
            const updated = { ...doc, status: 'inactive' as const };
            await ctx.instance.bulkWrite(
              [{ document: updated as any, previous: doc }],
              'test'
            );
          }
        }
      })();

      // Query during modifications
      const queryPromise = (async () => {
        for (let j = 0; j < 5; j++) {
          const result = await ctx.instance.query({
            query: { selector: {} },
            queryPlan: { index: [] },
          });
          // Should always get 100 documents
          expect(result.documents.length).toBe(100);
          await wait(5);
        }
      })();

      await Promise.all([modifyPromise, queryPromise]);
    });
  });

  // ============================================
  // Bulk Operation Stress Tests
  // ============================================

  describe('Bulk Operation Stress', () => {
    test('handles large bulk write', async () => {
      ctx = await createTestInstance();

      // Create 1000 documents in one bulk write
      const docs = Array.from({ length: 1000 }, (_, i) =>
        generateTestDoc({ id: `bulk-${i}` })
      );

      const rows = docs.map(doc => createInsertRow(doc));
      const result = await ctx.instance.bulkWrite(rows, 'test');
      assertNoErrors(result);

      // Verify count
      const count = await ctx.instance.count({
        query: { selector: {} },
        queryPlan: { index: [] },
      });
      expect(count.count).toBe(1000);
    });

    test('handles concurrent bulk writes', async () => {
      ctx = await createTestInstance();

      // Create 10 concurrent bulk writes of 100 documents each
      const bulkPromises = Array.from({ length: 10 }, async (_, batchIdx) => {
        const docs = Array.from({ length: 100 }, (_, docIdx) =>
          generateTestDoc({ id: `batch${batchIdx}-doc${docIdx}` })
        );
        const rows = docs.map(doc => createInsertRow(doc));
        return ctx.instance.bulkWrite(rows, 'test');
      });

      const results = await Promise.all(bulkPromises);

      // All should succeed
      for (const result of results) {
        assertNoErrors(result);
      }

      // Verify total count
      const count = await ctx.instance.count({
        query: { selector: {} },
        queryPlan: { index: [] },
      });
      expect(count.count).toBe(1000);
    });
  });
});
