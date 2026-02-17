/**
 * Transaction and Rollback Tests
 *
 * These tests verify that:
 * - Bulk writes are executed within transactions
 * - Errors cause proper rollback
 * - Data consistency is maintained
 */

import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import {
  createTestInstance,
  generateTestDoc,
  createInsertRow,
  createUpdateRow,
  assertNoErrors,
  resetDocCounter,
  type TestContext,
} from '../helpers/index.js';

describe('Transaction and Rollback Tests', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    resetDocCounter();
    ctx = await createTestInstance();
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  // ============================================
  // Transaction Wrapping Tests
  // ============================================

  describe('Transaction Wrapping', () => {
    test('bulk write wraps multiple inserts in transaction', async () => {
      const docs = [
        generateTestDoc({ id: 'tx-1' }),
        generateTestDoc({ id: 'tx-2' }),
        generateTestDoc({ id: 'tx-3' }),
      ];

      const result = await ctx.instance.bulkWrite(
        docs.map((d) => createInsertRow(d)),
        'test'
      );
      assertNoErrors(result);

      // All should be inserted atomically
      const retrieved = await ctx.instance.findDocumentsById(
        ['tx-1', 'tx-2', 'tx-3'],
        false
      );
      expect(retrieved).toHaveLength(3);
    });

    test('adapter transaction method works correctly', async () => {
      let transactionExecuted = false;

      await ctx.adapter.transaction(async () => {
        transactionExecuted = true;

        await ctx.adapter.exec(
          `INSERT INTO "test-collection-0" (id, revision, deleted, last_write_time, data) VALUES (?, ?, ?, ?, ?)`,
          ['manual-tx-1', '1-test', 0, Date.now(), JSON.stringify({ id: 'manual-tx-1' })]
        );
      });

      expect(transactionExecuted).toBe(true);

      // Verify data was committed
      const rows = await ctx.adapter.query<{ id: string }>(
        `SELECT id FROM "test-collection-0" WHERE id = ?`,
        ['manual-tx-1']
      );
      expect(rows).toHaveLength(1);
    });
  });

  // ============================================
  // Rollback Tests
  // ============================================

  describe('Rollback on Error', () => {
    test('transaction rolls back on error', async () => {
      // Insert initial data
      const doc = generateTestDoc({ id: 'rollback-test' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'setup');

      // Verify initial state
      const initial = await ctx.instance.findDocumentsById(['rollback-test'], false);
      expect(initial).toHaveLength(1);

      // Try to execute a failing transaction
      try {
        await ctx.adapter.transaction(async () => {
          // This should succeed initially
          await ctx.adapter.exec(
            `INSERT INTO "test-collection-0" (id, revision, deleted, last_write_time, data) VALUES (?, ?, ?, ?, ?)`,
            ['rollback-new', '1-test', 0, Date.now(), JSON.stringify({ id: 'rollback-new' })]
          );

          // Force an error
          throw new Error('Simulated transaction error');
        });
      } catch (error: any) {
        expect(error.message).toBe('Simulated transaction error');
      }

      // The insert should have been rolled back
      const rows = await ctx.adapter.query<{ id: string }>(
        `SELECT id FROM "test-collection-0" WHERE id = ?`,
        ['rollback-new']
      );
      expect(rows).toHaveLength(0);

      // Original data should still be there
      const afterRollback = await ctx.instance.findDocumentsById(['rollback-test'], false);
      expect(afterRollback).toHaveLength(1);
    });

    test('partial bulk write failure does not rollback successful writes', async () => {
      // Note: bulkWrite handles conflicts individually, not as atomic transaction
      // This tests that behavior

      // Insert initial doc
      const existing = generateTestDoc({ id: 'partial-existing' });
      await ctx.instance.bulkWrite([createInsertRow(existing)], 'setup');

      // Try bulk write with one success and one conflict
      const newDoc = generateTestDoc({ id: 'partial-new' });
      const duplicateDoc = generateTestDoc({ id: 'partial-existing' }); // Will conflict

      const result = await ctx.instance.bulkWrite(
        [createInsertRow(newDoc), createInsertRow(duplicateDoc)],
        'test'
      );

      // Should have one error (conflict)
      expect(result.error).toHaveLength(1);
      expect(result.error[0]!.documentId).toBe('partial-existing');

      // New doc should still be inserted
      const retrieved = await ctx.instance.findDocumentsById(['partial-new'], false);
      expect(retrieved).toHaveLength(1);
    });
  });

  // ============================================
  // Nested Transaction Tests
  // ============================================

  describe('Nested Transactions', () => {
    test('nested transaction executes within parent', async () => {
      let outerExecuted = false;
      let innerExecuted = false;

      await ctx.adapter.transaction(async () => {
        outerExecuted = true;

        await ctx.adapter.exec(
          `INSERT INTO "test-collection-0" (id, revision, deleted, last_write_time, data) VALUES (?, ?, ?, ?, ?)`,
          ['nested-outer', '1-test', 0, Date.now(), JSON.stringify({ id: 'nested-outer' })]
        );

        // Nested transaction (should just execute, not start new transaction)
        await ctx.adapter.transaction(async () => {
          innerExecuted = true;

          await ctx.adapter.exec(
            `INSERT INTO "test-collection-0" (id, revision, deleted, last_write_time, data) VALUES (?, ?, ?, ?, ?)`,
            ['nested-inner', '1-test', 0, Date.now(), JSON.stringify({ id: 'nested-inner' })]
          );
        });
      });

      expect(outerExecuted).toBe(true);
      expect(innerExecuted).toBe(true);

      // Both should be committed
      const rows = await ctx.adapter.query<{ id: string }>(
        `SELECT id FROM "test-collection-0" WHERE id IN (?, ?)`,
        ['nested-outer', 'nested-inner']
      );
      expect(rows).toHaveLength(2);
    });

    test('nested transaction error rolls back entire parent', async () => {
      try {
        await ctx.adapter.transaction(async () => {
          await ctx.adapter.exec(
            `INSERT INTO "test-collection-0" (id, revision, deleted, last_write_time, data) VALUES (?, ?, ?, ?, ?)`,
            ['parent-insert', '1-test', 0, Date.now(), JSON.stringify({ id: 'parent-insert' })]
          );

          // Nested transaction that fails
          await ctx.adapter.transaction(async () => {
            await ctx.adapter.exec(
              `INSERT INTO "test-collection-0" (id, revision, deleted, last_write_time, data) VALUES (?, ?, ?, ?, ?)`,
              ['child-insert', '1-test', 0, Date.now(), JSON.stringify({ id: 'child-insert' })]
            );

            throw new Error('Nested transaction error');
          });
        });
      } catch (error: any) {
        expect(error.message).toBe('Nested transaction error');
      }

      // Both inserts should be rolled back
      const rows = await ctx.adapter.query<{ id: string }>(
        `SELECT id FROM "test-collection-0" WHERE id IN (?, ?)`,
        ['parent-insert', 'child-insert']
      );
      expect(rows).toHaveLength(0);
    });
  });

  // ============================================
  // Data Consistency Tests
  // ============================================

  describe('Data Consistency', () => {
    test('concurrent operations maintain consistency', async () => {
      // Insert initial docs
      const docs = Array.from({ length: 10 }, (_, i) =>
        generateTestDoc({ id: `concurrent-${i}`, age: i })
      );
      await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'setup');

      // Get all docs
      const allDocs = await ctx.instance.findDocumentsById(
        docs.map((d) => d.id),
        false
      );

      // Update all docs concurrently (simulated by bulk write)
      const updates = allDocs.map((doc) => {
        const updated = { ...doc, age: doc.age + 100 };
        delete (updated as any)._rev;
        delete (updated as any)._meta;
        return createUpdateRow(updated as any, doc);
      });

      const result = await ctx.instance.bulkWrite(updates, 'test');
      assertNoErrors(result);

      // Verify all updated correctly
      const afterUpdate = await ctx.instance.findDocumentsById(
        docs.map((d) => d.id),
        false
      );
      afterUpdate.forEach((doc) => {
        expect(doc.age).toBeGreaterThanOrEqual(100);
      });
    });

    test('read consistency during bulk write', async () => {
      // Insert initial docs
      const docs = Array.from({ length: 5 }, (_, i) =>
        generateTestDoc({ id: `consistency-${i}`, age: i * 10 })
      );
      await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'setup');

      // Count before
      const countBefore = await ctx.instance.count({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);

      // Insert more docs
      const newDocs = Array.from({ length: 5 }, (_, i) =>
        generateTestDoc({ id: `new-consistency-${i}`, age: 50 + i * 10 })
      );
      await ctx.instance.bulkWrite(newDocs.map((d) => createInsertRow(d)), 'test');

      // Count after
      const countAfter = await ctx.instance.count({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);

      expect(countAfter.count).toBe(countBefore.count + 5);
    });

    test('sequential updates preserve order', async () => {
      const doc = generateTestDoc({ id: 'order-test', age: 0 });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'setup');

      // Sequential updates
      for (let i = 1; i <= 10; i++) {
        const current = (await ctx.instance.findDocumentsById(['order-test'], false))[0]!;
        const updated = { ...current, age: i };
        delete (updated as any)._rev;
        delete (updated as any)._meta;

        await ctx.instance.bulkWrite([createUpdateRow(updated as any, current)], 'test');
      }

      // Final value should be last update
      const final = (await ctx.instance.findDocumentsById(['order-test'], false))[0]!;
      expect(final.age).toBe(10);
    });
  });

  // ============================================
  // Transaction Return Value Tests
  // ============================================

  describe('Transaction Return Values', () => {
    test('transaction returns value from callback', async () => {
      const result = await ctx.adapter.transaction(async () => {
        await ctx.adapter.exec(
          `INSERT INTO "test-collection-0" (id, revision, deleted, last_write_time, data) VALUES (?, ?, ?, ?, ?)`,
          ['return-test', '1-test', 0, Date.now(), JSON.stringify({ id: 'return-test' })]
        );

        return { inserted: true, id: 'return-test' };
      });

      expect(result).toEqual({ inserted: true, id: 'return-test' });
    });

    test('transaction returns void when callback returns nothing', async () => {
      const result = await ctx.adapter.transaction(async () => {
        await ctx.adapter.exec(
          `INSERT INTO "test-collection-0" (id, revision, deleted, last_write_time, data) VALUES (?, ?, ?, ?, ?)`,
          ['void-test', '1-test', 0, Date.now(), JSON.stringify({ id: 'void-test' })]
        );
      });

      expect(result).toBeUndefined();
    });
  });

  // ============================================
  // Large Transaction Tests
  // ============================================

  describe('Large Transactions', () => {
    test('handles 100 inserts in single transaction', async () => {
      const docs = Array.from({ length: 100 }, (_, i) =>
        generateTestDoc({ id: `large-${i}`, age: i })
      );

      const result = await ctx.instance.bulkWrite(
        docs.map((d) => createInsertRow(d)),
        'test'
      );
      assertNoErrors(result);

      // Verify all inserted
      const count = await ctx.instance.count({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);
      expect(count.count).toBe(100);
    });

    test('handles 500 inserts in single transaction', async () => {
      const docs = Array.from({ length: 500 }, (_, i) =>
        generateTestDoc({ id: `large500-${i}`, age: i % 100 })
      );

      const result = await ctx.instance.bulkWrite(
        docs.map((d) => createInsertRow(d)),
        'test'
      );
      assertNoErrors(result);

      // Verify all inserted
      const count = await ctx.instance.count({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);
      expect(count.count).toBe(500);
    });

    test('handles mixed operations in single bulk write', async () => {
      // Insert initial docs
      const initialDocs = Array.from({ length: 20 }, (_, i) =>
        generateTestDoc({ id: `mixed-${i}`, age: i })
      );
      await ctx.instance.bulkWrite(
        initialDocs.map((d) => createInsertRow(d)),
        'setup'
      );

      // Get them for updates and deletes
      const existing = await ctx.instance.findDocumentsById(
        initialDocs.map((d) => d.id),
        false
      );

      // Prepare mixed operations
      const operations = [
        // 10 new inserts
        ...Array.from({ length: 10 }, (_, i) =>
          createInsertRow(generateTestDoc({ id: `mixed-new-${i}` }))
        ),
        // 10 updates
        ...existing.slice(0, 10).map((doc) => {
          const updated = { ...doc, age: doc.age + 1000 };
          delete (updated as any)._rev;
          delete (updated as any)._meta;
          return createUpdateRow(updated as any, doc);
        }),
      ];

      const result = await ctx.instance.bulkWrite(operations, 'test');
      assertNoErrors(result);

      // Verify: 20 original + 10 new = 30 total
      const count = await ctx.instance.count({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);
      expect(count.count).toBe(30);

      // Verify updates happened
      const updated = await ctx.instance.findDocumentsById(
        initialDocs.slice(0, 10).map((d) => d.id),
        false
      );
      updated.forEach((doc) => {
        expect(doc.age).toBeGreaterThanOrEqual(1000);
      });
    });
  });

  // ============================================
  // Concurrent Transaction Tests (Migration Scenario)
  // ============================================

  describe('Concurrent Transactions (Migration Scenario)', () => {
    test('handles multiple concurrent transaction calls', async () => {
      // This simulates what happens during RxDB migrations when multiple
      // storage instances try to perform operations concurrently

      // Start multiple transactions at once
      const transactionPromises = Array.from({ length: 5 }, (_, i) =>
        ctx.adapter.transaction(async () => {
          await ctx.adapter.exec(
            `INSERT INTO "test-collection-0" (id, revision, deleted, last_write_time, data) VALUES (?, ?, ?, ?, ?)`,
            [`concurrent-tx-${i}`, '1-test', 0, Date.now(), JSON.stringify({ id: `concurrent-tx-${i}` })]
          );
          return i;
        })
      );

      // All should complete without "cannot start a transaction" errors
      const results = await Promise.all(transactionPromises);
      expect(results).toEqual([0, 1, 2, 3, 4]);

      // Verify all inserts succeeded
      const rows = await ctx.adapter.query<{ id: string }>(
        `SELECT id FROM "test-collection-0" WHERE id LIKE 'concurrent-tx-%'`,
        []
      );
      expect(rows).toHaveLength(5);
    });

    test('concurrent transactions with some failures', async () => {
      let failCount = 0;
      let successCount = 0;

      const transactionPromises = Array.from({ length: 10 }, (_, i) =>
        ctx.adapter.transaction(async () => {
          // Every third transaction fails
          if (i % 3 === 2) {
            throw new Error(`Transaction ${i} failed intentionally`);
          }

          await ctx.adapter.exec(
            `INSERT INTO "test-collection-0" (id, revision, deleted, last_write_time, data) VALUES (?, ?, ?, ?, ?)`,
            [`concurrent-fail-${i}`, '1-test', 0, Date.now(), JSON.stringify({ id: `concurrent-fail-${i}` })]
          );
          return i;
        }).then(
          () => { successCount++; },
          () => { failCount++; }
        )
      );

      await Promise.all(transactionPromises);

      // Some should succeed, some should fail, but no "cannot start transaction" errors
      expect(successCount).toBe(7); // indices 0,1,3,4,6,7,9
      expect(failCount).toBe(3);   // indices 2,5,8

      // Only successful inserts should be present
      const rows = await ctx.adapter.query<{ id: string }>(
        `SELECT id FROM "test-collection-0" WHERE id LIKE 'concurrent-fail-%'`,
        []
      );
      expect(rows).toHaveLength(7);
    });

    test('nested concurrent transactions in migration-like scenario', async () => {
      // This simulates RxDB migration where bulkWrite operations
      // (which use transactions) happen while other operations are running

      const results: number[] = [];

      // Outer "migration" transaction
      await ctx.adapter.transaction(async () => {
        // Insert some docs as part of migration
        await ctx.adapter.exec(
          `INSERT INTO "test-collection-0" (id, revision, deleted, last_write_time, data) VALUES (?, ?, ?, ?, ?)`,
          ['migration-doc-1', '1-test', 0, Date.now(), JSON.stringify({ id: 'migration-doc-1' })]
        );

        // Simulate nested bulkWrite-like operations
        const nestedOps = Array.from({ length: 3 }, async (_, i) => {
          // Each of these would be a separate bulkWrite in RxDB
          await ctx.adapter.transaction(async () => {
            await ctx.adapter.exec(
              `INSERT INTO "test-collection-0" (id, revision, deleted, last_write_time, data) VALUES (?, ?, ?, ?, ?)`,
              [`migration-nested-${i}`, '1-test', 0, Date.now(), JSON.stringify({ id: `migration-nested-${i}` })]
            );
            results.push(i);
          });
        });

        await Promise.all(nestedOps);
      });

      expect(results).toHaveLength(3);

      // All inserts should be committed
      const rows = await ctx.adapter.query<{ id: string }>(
        `SELECT id FROM "test-collection-0" WHERE id LIKE 'migration-%'`,
        []
      );
      expect(rows).toHaveLength(4);
    });

    test('rapid transaction start/complete cycles', async () => {
      // This tests the transaction queue under rapid succession
      const iterations = 20;
      const promises: Promise<void>[] = [];

      for (let i = 0; i < iterations; i++) {
        promises.push(
          ctx.adapter.transaction(async () => {
            await ctx.adapter.exec(
              `INSERT INTO "test-collection-0" (id, revision, deleted, last_write_time, data) VALUES (?, ?, ?, ?, ?)`,
              [`rapid-${i}`, '1-test', 0, Date.now(), JSON.stringify({ id: `rapid-${i}` })]
            );
          })
        );
      }

      await Promise.all(promises);

      const rows = await ctx.adapter.query<{ id: string }>(
        `SELECT id FROM "test-collection-0" WHERE id LIKE 'rapid-%'`,
        []
      );
      expect(rows).toHaveLength(iterations);
    });
  });
});
