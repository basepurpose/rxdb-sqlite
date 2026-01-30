/**
 * Conflict Detection and Revision Tests
 *
 * These tests verify that the storage correctly handles:
 * - Document revisions
 * - Conflict detection on concurrent updates
 * - Proper error responses for conflicts
 */

import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import type { RxDocumentData } from 'rxdb';
import {
  createTestInstance,
  generateTestDoc,
  createInsertRow,
  createUpdateRow,
  createDeleteRow,
  assertNoErrors,
  assertConflictError,
  resetDocCounter,
  type TestContext,
  type TestDoc,
} from '../helpers/index.js';

describe('Conflict Detection and Revision Tests', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    resetDocCounter();
    ctx = await createTestInstance();
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  // ============================================
  // Revision Generation Tests
  // ============================================

  describe('Revision Generation', () => {
    test('new document gets a revision', async () => {
      const doc = generateTestDoc({ id: 'rev-1' });
      const result = await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      assertNoErrors(result);

      const retrieved = await ctx.instance.findDocumentsById(['rev-1'], false);
      expect(retrieved[0]!._rev).toBeTruthy();
      expect(typeof retrieved[0]!._rev).toBe('string');
    });

    test('revision format is valid', async () => {
      const doc = generateTestDoc({ id: 'rev-format' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = await ctx.instance.findDocumentsById(['rev-format'], false);
      const rev = retrieved[0]!._rev;

      // RxDB revision format: height-identifier
      // Example: "1-15.39.0" or "1-abc123def456"
      expect(rev).toMatch(/^\d+-.+$/);
    });

    test('update changes revision', async () => {
      const doc = generateTestDoc({ id: 'rev-change' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const original = (await ctx.instance.findDocumentsById(['rev-change'], false))[0]!;
      const originalRev = original._rev;

      // Update
      const updated = { ...original, name: 'Updated' };
      delete (updated as any)._rev;
      delete (updated as any)._meta;
      await ctx.instance.bulkWrite([createUpdateRow(updated as TestDoc, original)], 'test');

      const afterUpdate = (await ctx.instance.findDocumentsById(['rev-change'], false))[0]!;
      expect(afterUpdate._rev).not.toBe(originalRev);
    });

    test('multiple updates increment revision height', async () => {
      const doc = generateTestDoc({ id: 'rev-height' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      let current = (await ctx.instance.findDocumentsById(['rev-height'], false))[0]!;
      const revisions: string[] = [current._rev];

      // Perform 5 updates
      for (let i = 0; i < 5; i++) {
        const updated = { ...current, name: `Update ${i}` };
        delete (updated as any)._rev;
        delete (updated as any)._meta;
        await ctx.instance.bulkWrite([createUpdateRow(updated as TestDoc, current)], 'test');
        current = (await ctx.instance.findDocumentsById(['rev-height'], false))[0]!;
        revisions.push(current._rev);
      }

      // All revisions should be unique
      const uniqueRevs = new Set(revisions);
      expect(uniqueRevs.size).toBe(6); // initial + 5 updates

      // Each revision should start with a different height
      const heights = revisions.map((rev) => parseInt(rev.split('-')[0]!, 10));
      for (let i = 1; i < heights.length; i++) {
        expect(heights[i]).toBeGreaterThan(heights[i - 1]!);
      }
    });

    test('delete changes revision', async () => {
      const doc = generateTestDoc({ id: 'rev-delete' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const original = (await ctx.instance.findDocumentsById(['rev-delete'], false))[0]!;
      const originalRev = original._rev;

      // Delete
      await ctx.instance.bulkWrite([createDeleteRow(original)], 'test');

      const afterDelete = (await ctx.instance.findDocumentsById(['rev-delete'], true))[0]!;
      expect(afterDelete._rev).not.toBe(originalRev);
    });
  });

  // ============================================
  // Conflict Detection Tests
  // ============================================

  describe('Conflict Detection', () => {
    test('insert conflict - document already exists', async () => {
      const doc = generateTestDoc({ id: 'conflict-1' });

      // First insert
      const result1 = await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      assertNoErrors(result1);

      // Second insert with same ID
      const result2 = await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      assertConflictError(result2, 'conflict-1');
    });

    test('update conflict - wrong previous revision', async () => {
      const doc = generateTestDoc({ id: 'conflict-2' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const original = (await ctx.instance.findDocumentsById(['conflict-2'], false))[0]!;

      // First update
      const update1 = { ...original, name: 'Update 1' };
      delete (update1 as any)._rev;
      delete (update1 as any)._meta;
      await ctx.instance.bulkWrite([createUpdateRow(update1 as TestDoc, original)], 'test');

      // Second update with OLD previous (stale)
      const update2 = { ...original, name: 'Update 2' };
      delete (update2 as any)._rev;
      delete (update2 as any)._meta;
      const result = await ctx.instance.bulkWrite(
        [createUpdateRow(update2 as TestDoc, original)],
        'test'
      );

      assertConflictError(result, 'conflict-2');
    });

    test('update conflict - document does not exist', async () => {
      const doc = generateTestDoc({ id: 'nonexistent' });

      // Try to update non-existent document
      const fakeOriginal: RxDocumentData<TestDoc> = {
        ...doc,
        _deleted: false,
        _rev: '1-fake',
        _meta: { lwt: Date.now() },
        _attachments: {},
      };

      const result = await ctx.instance.bulkWrite(
        [createUpdateRow(doc, fakeOriginal)],
        'test'
      );

      assertConflictError(result, 'nonexistent');
    });

    test('delete conflict - wrong previous revision', async () => {
      const doc = generateTestDoc({ id: 'conflict-delete' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const original = (await ctx.instance.findDocumentsById(['conflict-delete'], false))[0]!;

      // Update the document first
      const updated = { ...original, name: 'Updated' };
      delete (updated as any)._rev;
      delete (updated as any)._meta;
      await ctx.instance.bulkWrite([createUpdateRow(updated as TestDoc, original)], 'test');

      // Try to delete with stale revision
      const result = await ctx.instance.bulkWrite([createDeleteRow(original)], 'test');

      assertConflictError(result, 'conflict-delete');
    });

    test('conflict error includes document in database', async () => {
      const doc = generateTestDoc({ id: 'conflict-info' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const original = (await ctx.instance.findDocumentsById(['conflict-info'], false))[0]!;

      // Update
      const updated = { ...original, name: 'First Update' };
      delete (updated as any)._rev;
      delete (updated as any)._meta;
      await ctx.instance.bulkWrite([createUpdateRow(updated as TestDoc, original)], 'test');

      // Conflicting update with stale data
      const conflict = { ...original, name: 'Conflicting Update' };
      delete (conflict as any)._rev;
      delete (conflict as any)._meta;
      const result = await ctx.instance.bulkWrite(
        [createUpdateRow(conflict as TestDoc, original)],
        'test'
      );

      expect(result.error).toHaveLength(1);
      const error = result.error[0] as any;
      expect(error.status).toBe(409);
      expect(error.documentId).toBe('conflict-info');
      expect(error.documentInDb).toBeDefined();
      expect(error.documentInDb.name).toBe('First Update');
    });
  });

  // ============================================
  // Bulk Write Conflict Handling
  // ============================================

  describe('Bulk Write Conflict Handling', () => {
    test('partial success in bulk write - some conflicts', async () => {
      // Insert initial docs
      const docs = [
        generateTestDoc({ id: 'bulk-1' }),
        generateTestDoc({ id: 'bulk-2' }),
      ];
      await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'setup');

      // Try to insert: one new, one existing
      const newDoc = generateTestDoc({ id: 'bulk-3' });
      const existingDoc = generateTestDoc({ id: 'bulk-1' }); // conflict

      const result = await ctx.instance.bulkWrite(
        [createInsertRow(newDoc), createInsertRow(existingDoc)],
        'test'
      );

      // One should succeed, one should fail
      expect(result.error).toHaveLength(1);
      assertConflictError(result, 'bulk-1');

      // New doc should be inserted
      const retrieved = await ctx.instance.findDocumentsById(['bulk-3'], false);
      expect(retrieved).toHaveLength(1);
    });

    test('all fail in bulk write - all conflicts', async () => {
      // Insert initial docs
      const docs = [
        generateTestDoc({ id: 'all-fail-1' }),
        generateTestDoc({ id: 'all-fail-2' }),
      ];
      await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'setup');

      // Try to insert both again
      const result = await ctx.instance.bulkWrite(
        docs.map((d) => createInsertRow(d)),
        'test'
      );

      expect(result.error).toHaveLength(2);
      assertConflictError(result, 'all-fail-1');
      assertConflictError(result, 'all-fail-2');
    });

    test('mixed operations with partial conflicts', async () => {
      // Insert initial doc
      const doc1 = generateTestDoc({ id: 'mixed-1' });
      await ctx.instance.bulkWrite([createInsertRow(doc1)], 'setup');

      const original = (await ctx.instance.findDocumentsById(['mixed-1'], false))[0]!;

      // Update it
      const updated = { ...original, name: 'Updated' };
      delete (updated as any)._rev;
      delete (updated as any)._meta;
      await ctx.instance.bulkWrite([createUpdateRow(updated as TestDoc, original)], 'update');

      // Now try bulk write with:
      // - New insert (should succeed)
      // - Update with stale revision (should fail)
      const newDoc = generateTestDoc({ id: 'mixed-2' });
      const conflictUpdate = { ...original, name: 'Stale Update' };
      delete (conflictUpdate as any)._rev;
      delete (conflictUpdate as any)._meta;

      const result = await ctx.instance.bulkWrite(
        [createInsertRow(newDoc), createUpdateRow(conflictUpdate as TestDoc, original)],
        'test'
      );

      expect(result.error).toHaveLength(1);
      assertConflictError(result, 'mixed-1');

      // New doc should be there
      const newDocRetrieved = await ctx.instance.findDocumentsById(['mixed-2'], false);
      expect(newDocRetrieved).toHaveLength(1);
    });
  });

  // ============================================
  // Optimistic Locking Pattern Tests
  // ============================================

  describe('Optimistic Locking Pattern', () => {
    test('concurrent update simulation - first wins', async () => {
      const doc = generateTestDoc({ id: 'opt-lock' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'setup');

      const original = (await ctx.instance.findDocumentsById(['opt-lock'], false))[0]!;

      // Simulate two "concurrent" reads
      const reader1Copy = { ...original };
      const reader2Copy = { ...original };

      // Reader 1 updates first
      const update1 = { ...reader1Copy, name: 'Reader 1 Update' };
      delete (update1 as any)._rev;
      delete (update1 as any)._meta;
      const result1 = await ctx.instance.bulkWrite(
        [createUpdateRow(update1 as TestDoc, reader1Copy as RxDocumentData<TestDoc>)],
        'test'
      );
      assertNoErrors(result1);

      // Reader 2 tries to update with stale data
      const update2 = { ...reader2Copy, name: 'Reader 2 Update' };
      delete (update2 as any)._rev;
      delete (update2 as any)._meta;
      const result2 = await ctx.instance.bulkWrite(
        [createUpdateRow(update2 as TestDoc, reader2Copy as RxDocumentData<TestDoc>)],
        'test'
      );

      // Reader 2 should get conflict
      assertConflictError(result2, 'opt-lock');

      // Final state should be Reader 1's update
      const final = (await ctx.instance.findDocumentsById(['opt-lock'], false))[0]!;
      expect(final.name).toBe('Reader 1 Update');
    });

    test('retry after conflict succeeds', async () => {
      const doc = generateTestDoc({ id: 'retry-conflict' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'setup');

      const original = (await ctx.instance.findDocumentsById(['retry-conflict'], false))[0]!;

      // First update
      const update1 = { ...original, name: 'Update 1' };
      delete (update1 as any)._rev;
      delete (update1 as any)._meta;
      await ctx.instance.bulkWrite(
        [createUpdateRow(update1 as TestDoc, original)],
        'test'
      );

      // Conflicting update (should fail)
      const conflictUpdate = { ...original, name: 'Conflict' };
      delete (conflictUpdate as any)._rev;
      delete (conflictUpdate as any)._meta;
      const conflictResult = await ctx.instance.bulkWrite(
        [createUpdateRow(conflictUpdate as TestDoc, original)],
        'test'
      );
      assertConflictError(conflictResult, 'retry-conflict');

      // Get fresh version
      const fresh = (await ctx.instance.findDocumentsById(['retry-conflict'], false))[0]!;

      // Retry with fresh data
      const retryUpdate = { ...fresh, name: 'Retry Update' };
      delete (retryUpdate as any)._rev;
      delete (retryUpdate as any)._meta;
      const retryResult = await ctx.instance.bulkWrite(
        [createUpdateRow(retryUpdate as TestDoc, fresh)],
        'test'
      );
      assertNoErrors(retryResult);

      // Verify final state
      const final = (await ctx.instance.findDocumentsById(['retry-conflict'], false))[0]!;
      expect(final.name).toBe('Retry Update');
    });
  });

  // ============================================
  // Edge Cases
  // ============================================

  describe('Edge Cases', () => {
    test('very long revision chain', async () => {
      const doc = generateTestDoc({ id: 'long-chain' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'setup');

      let current = (await ctx.instance.findDocumentsById(['long-chain'], false))[0]!;

      // Perform many updates
      for (let i = 0; i < 50; i++) {
        const updated = { ...current, name: `Update ${i}`, age: i };
        delete (updated as any)._rev;
        delete (updated as any)._meta;
        const result = await ctx.instance.bulkWrite(
          [createUpdateRow(updated as TestDoc, current)],
          'test'
        );
        assertNoErrors(result);
        current = (await ctx.instance.findDocumentsById(['long-chain'], false))[0]!;
      }

      // Verify final state
      const final = (await ctx.instance.findDocumentsById(['long-chain'], false))[0]!;
      expect(final.name).toBe('Update 49');
      expect(final.age).toBe(49);

      // Verify revision height
      const height = parseInt(final._rev.split('-')[0]!, 10);
      expect(height).toBeGreaterThanOrEqual(50);
    });

    test('conflict on previously deleted document', async () => {
      const doc = generateTestDoc({ id: 'deleted-conflict' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'setup');

      const original = (await ctx.instance.findDocumentsById(['deleted-conflict'], false))[0]!;

      // Delete the document
      await ctx.instance.bulkWrite([createDeleteRow(original)], 'delete');

      // Try to update the (now deleted) document with stale data
      const updated = { ...original, name: 'Update Deleted' };
      delete (updated as any)._rev;
      delete (updated as any)._meta;
      const result = await ctx.instance.bulkWrite(
        [createUpdateRow(updated as TestDoc, original)],
        'test'
      );

      assertConflictError(result, 'deleted-conflict');
    });

    test('multiple documents with same initial content but different IDs', async () => {
      // Insert documents with different content to get unique revisions
      const docs = Array.from({ length: 5 }, (_, i) =>
        generateTestDoc({ id: `similar-${i}`, name: `Name ${i}`, age: 25 + i })
      );
      await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'setup');

      // Get all
      const retrieved = await ctx.instance.findDocumentsById(
        docs.map((d) => d.id),
        false
      );

      // All should be retrieved
      expect(retrieved).toHaveLength(5);

      // Each should have a valid revision
      retrieved.forEach((doc) => {
        expect(doc._rev).toBeTruthy();
        expect(doc._rev).toMatch(/^\d+-.+$/);
      });
    });
  });
});
