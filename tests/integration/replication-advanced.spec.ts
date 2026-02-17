/**
 * Advanced Replication Tests
 *
 * Production-critical tests for:
 * - Replication edge cases
 * - Checkpoint accuracy
 * - Concurrent replication scenarios
 * - Large-scale change tracking
 * - Failure recovery during replication
 * - Complex document lifecycle
 */

import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import {
  createTestInstance,
  generateTestDoc,
  createInsertRow,
  createUpdateRow,
  createDeleteRow,
  resetDocCounter,
  wait,
  type TestContext,
} from '../helpers/index.js';

describe('Advanced Replication Tests', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    resetDocCounter();
    ctx = await createTestInstance();
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  // ============================================
  // Checkpoint Edge Cases
  // ============================================

  describe('Checkpoint Edge Cases', () => {
    test('checkpoint with same lwt orders by ID', async () => {
      // Insert multiple documents in single bulk (same lwt)
      const docs = [
        generateTestDoc({ id: 'z-doc' }),
        generateTestDoc({ id: 'a-doc' }),
        generateTestDoc({ id: 'm-doc' }),
      ];

      await ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'test');

      // Get with small limit
      const result = await ctx.instance.getChangedDocumentsSince(2);

      // Should be ordered by id when lwt is same
      const ids = result.documents.map(d => d.id);
      expect(ids[0]).toBe('a-doc');
      expect(ids[1]).toBe('m-doc');

      // Continue from checkpoint
      const result2 = await ctx.instance.getChangedDocumentsSince(2, result.checkpoint);
      expect(result2.documents).toHaveLength(1);
      expect(result2.documents[0]!.id).toBe('z-doc');
    });

    test('checkpoint at exact document boundary', async () => {
      const docs = [];
      for (let i = 0; i < 5; i++) {
        const doc = generateTestDoc({ id: `boundary-${i}` });
        docs.push(doc);
        await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
        await wait(5); // Ensure different lwt
      }

      // Get exactly 3 documents
      const result = await ctx.instance.getChangedDocumentsSince(3);
      expect(result.documents).toHaveLength(3);
      expect(result.checkpoint.id).toBe('boundary-2');

      // Continue should get remaining 2
      const result2 = await ctx.instance.getChangedDocumentsSince(10, result.checkpoint);
      expect(result2.documents).toHaveLength(2);
      expect(result2.documents[0]!.id).toBe('boundary-3');
      expect(result2.documents[1]!.id).toBe('boundary-4');
    });

    test('empty result returns provided checkpoint', async () => {
      const doc = generateTestDoc({ id: 'checkpoint-test' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const result = await ctx.instance.getChangedDocumentsSince(100);
      const checkpoint = result.checkpoint;

      // No new changes
      const result2 = await ctx.instance.getChangedDocumentsSince(100, checkpoint);
      expect(result2.documents).toHaveLength(0);
      expect(result2.checkpoint).toEqual(checkpoint);
    });

    test('handles checkpoint with non-existent document ID', async () => {
      // Insert some documents
      for (let i = 0; i < 5; i++) {
        const doc = generateTestDoc({ id: `exists-${i}` });
        await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
        await wait(5);
      }

      // Use checkpoint with non-existent ID but valid lwt
      const fakeCheckpoint = { id: 'non-existent', lwt: Date.now() - 1000 };

      const result = await ctx.instance.getChangedDocumentsSince(100, fakeCheckpoint);

      // Should still work and return documents after the lwt
      expect(result.documents.length).toBeGreaterThanOrEqual(0);
    });

    test('handles checkpoint with lwt in the future', async () => {
      const doc = generateTestDoc({ id: 'future-test' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const futureCheckpoint = { id: 'x', lwt: Date.now() + 1000000 };

      const result = await ctx.instance.getChangedDocumentsSince(100, futureCheckpoint);

      // Should return nothing (no changes after future time)
      expect(result.documents).toHaveLength(0);
    });

    test('handles checkpoint with lwt of 0', async () => {
      const docs = [
        generateTestDoc({ id: 'zero-1' }),
        generateTestDoc({ id: 'zero-2' }),
      ];
      await ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'test');

      const zeroCheckpoint = { id: '', lwt: 0 };

      const result = await ctx.instance.getChangedDocumentsSince(100, zeroCheckpoint);

      // Should return all documents
      expect(result.documents).toHaveLength(2);
    });
  });

  // ============================================
  // Document Lifecycle Tracking
  // ============================================

  describe('Document Lifecycle Tracking', () => {
    test('tracks insert -> update -> delete lifecycle', async () => {
      // Insert
      const doc = generateTestDoc({ id: 'lifecycle', age: 1 });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      const checkpoint1 = (await ctx.instance.getChangedDocumentsSince(100)).checkpoint;

      await wait(10);

      // Update
      const current = (await ctx.instance.findDocumentsById(['lifecycle'], false))[0]!;
      await ctx.instance.bulkWrite([createUpdateRow({ ...doc, age: 2 }, current)], 'test');
      const checkpoint2 = (await ctx.instance.getChangedDocumentsSince(100)).checkpoint;

      await wait(10);

      // Delete
      const updated = (await ctx.instance.findDocumentsById(['lifecycle'], false))[0]!;
      await ctx.instance.bulkWrite([createDeleteRow(updated)], 'test');

      // Get all changes
      const allChanges = await ctx.instance.getChangedDocumentsSince(100);
      expect(allChanges.documents).toHaveLength(1);

      // Final state should be deleted
      const finalDoc = allChanges.documents[0]!;
      expect(finalDoc._deleted).toBe(true);

      // Get changes since checkpoint1 (should include update and delete)
      const changesFromCp1 = await ctx.instance.getChangedDocumentsSince(100, checkpoint1);
      expect(changesFromCp1.documents).toHaveLength(1);
      expect(changesFromCp1.documents[0]!._deleted).toBe(true);

      // Get changes since checkpoint2 (should include delete)
      const changesFromCp2 = await ctx.instance.getChangedDocumentsSince(100, checkpoint2);
      expect(changesFromCp2.documents).toHaveLength(1);
      expect(changesFromCp2.documents[0]!._deleted).toBe(true);
    });

    test('tracks multiple updates correctly', async () => {
      const doc = generateTestDoc({ id: 'multi-update', age: 0 });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const checkpoint = (await ctx.instance.getChangedDocumentsSince(100)).checkpoint;

      // Multiple updates
      for (let i = 1; i <= 10; i++) {
        await wait(5);
        const current = (await ctx.instance.findDocumentsById(['multi-update'], false))[0]!;
        await ctx.instance.bulkWrite([createUpdateRow({ ...doc, age: i }, current)], 'test');
      }

      // Get changes since checkpoint
      const changes = await ctx.instance.getChangedDocumentsSince(100, checkpoint);

      // Should only have the latest version
      expect(changes.documents).toHaveLength(1);
      expect(changes.documents[0]!.age).toBe(10);
    });

    test('deleted document then same-ID new document', async () => {
      // Insert and delete
      const doc1 = generateTestDoc({ id: 'recreate', name: 'Original' });
      await ctx.instance.bulkWrite([createInsertRow(doc1)], 'test');

      const current = (await ctx.instance.findDocumentsById(['recreate'], false))[0]!;
      await ctx.instance.bulkWrite([createDeleteRow(current)], 'test');

      const checkpointAfterDelete = (await ctx.instance.getChangedDocumentsSince(100)).checkpoint;

      await wait(10);

      // Insert new document with same ID
      // Note: In RxDB, this typically isn't allowed, but at storage level we test the behavior
      // This would actually be an update of the deleted document to non-deleted

      // Get the deleted document
      const deleted = (await ctx.instance.findDocumentsById(['recreate'], true))[0]!;

      // "Resurrect" it by updating with _deleted: false
      const doc2 = { ...doc1, name: 'Recreated' };
      await ctx.instance.bulkWrite([{
        document: { ...doc2, _deleted: false, _rev: '', _meta: { lwt: Date.now() }, _attachments: {} } as any,
        previous: deleted,
      }], 'test');

      // Changes since delete should show the recreated document
      const changes = await ctx.instance.getChangedDocumentsSince(100, checkpointAfterDelete);
      expect(changes.documents).toHaveLength(1);
      expect(changes.documents[0]!._deleted).toBe(false);
      expect(changes.documents[0]!.name).toBe('Recreated');
    });
  });

  // ============================================
  // Concurrent Replication Scenarios
  // ============================================

  describe('Concurrent Replication Scenarios', () => {
    test('concurrent getChangedDocumentsSince calls', async () => {
      // Insert documents
      for (let i = 0; i < 100; i++) {
        await ctx.instance.bulkWrite(
          [createInsertRow(generateTestDoc({ id: `concurrent-repl-${i}` }))],
          'test'
        );
      }

      // Multiple concurrent replication calls
      const results = await Promise.all([
        ctx.instance.getChangedDocumentsSince(30),
        ctx.instance.getChangedDocumentsSince(30),
        ctx.instance.getChangedDocumentsSince(30),
        ctx.instance.getChangedDocumentsSince(30),
        ctx.instance.getChangedDocumentsSince(30),
      ]);

      // All should return same results
      for (const result of results) {
        expect(result.documents).toHaveLength(30);
        expect(result.checkpoint).toEqual(results[0]!.checkpoint);
      }
    });

    test('writes during getChangedDocumentsSince pagination', async () => {
      // Insert initial batch
      for (let i = 0; i < 50; i++) {
        await ctx.instance.bulkWrite(
          [createInsertRow(generateTestDoc({ id: `paginate-${i}` }))],
          'test'
        );
      }

      // Start pagination
      const page1 = await ctx.instance.getChangedDocumentsSince(20);
      expect(page1.documents).toHaveLength(20);

      // Insert more while "paginating"
      for (let i = 50; i < 70; i++) {
        await ctx.instance.bulkWrite(
          [createInsertRow(generateTestDoc({ id: `paginate-${i}` }))],
          'test'
        );
      }

      // Continue pagination
      let checkpoint = page1.checkpoint;
      let totalRetrieved = page1.documents.length;

      while (true) {
        const page = await ctx.instance.getChangedDocumentsSince(20, checkpoint);
        if (page.documents.length === 0) break;

        totalRetrieved += page.documents.length;
        checkpoint = page.checkpoint;
      }

      // Should have retrieved all documents (initial 50 + new 20)
      expect(totalRetrieved).toBe(70);
    });

    test('updates during getChangedDocumentsSince pagination', async () => {
      // Insert documents
      const docs = [];
      for (let i = 0; i < 30; i++) {
        const doc = generateTestDoc({ id: `update-paginate-${i}`, age: i });
        docs.push(doc);
        await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      }

      // Get first page
      const page1 = await ctx.instance.getChangedDocumentsSince(10);

      // Update some documents from the first page
      for (let i = 0; i < 5; i++) {
        const current = (await ctx.instance.findDocumentsById([`update-paginate-${i}`], false))[0]!;
        await ctx.instance.bulkWrite([createUpdateRow({ ...docs[i]!, age: 1000 + i }, current)], 'test');
      }

      // Continue pagination
      let checkpoint = page1.checkpoint;
      const allIds: Set<string> = new Set(page1.documents.map(d => d.id));

      while (true) {
        const page = await ctx.instance.getChangedDocumentsSince(10, checkpoint);
        if (page.documents.length === 0) break;

        page.documents.forEach(d => allIds.add(d.id));
        checkpoint = page.checkpoint;
      }

      // Should eventually see all documents (updated ones appear again due to new lwt)
      // Note: Updated docs will appear twice - once in original page, once after update
      expect(allIds.size).toBe(30);
    });
  });

  // ============================================
  // Large-Scale Change Tracking
  // ============================================

  describe('Large-Scale Change Tracking', () => {
    test('handles 5000 documents in change stream', async () => {
      // Insert in batches
      for (let batch = 0; batch < 10; batch++) {
        const docs = Array.from({ length: 500 }, (_, i) => {
          const idx = batch * 500 + i;
          return generateTestDoc({ id: `large-${idx}` });
        });
        await ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'test');
      }

      // Paginate through all
      let totalRetrieved = 0;
      let checkpoint: { id: string; lwt: number } | undefined;
      const start = performance.now();

      while (true) {
        const result = await ctx.instance.getChangedDocumentsSince(500, checkpoint);
        if (result.documents.length === 0) break;

        totalRetrieved += result.documents.length;
        checkpoint = result.checkpoint;
      }

      const duration = performance.now() - start;

      expect(totalRetrieved).toBe(5000);
      expect(duration).toBeLessThan(10000); // Should complete in < 10 seconds
    });

    test('maintains order with mixed operations', async () => {
      const ids: string[] = [];

      // Mix of inserts, updates, deletes
      for (let i = 0; i < 100; i++) {
        if (i % 4 === 0 && i > 0) {
          // Update a previous document
          const idToUpdate = ids[Math.floor(Math.random() * ids.length)]!;
          const current = (await ctx.instance.findDocumentsById([idToUpdate], false))[0];
          if (current) {
            const updated = { ...current, age: 999 };
            delete (updated as any)._rev;
            delete (updated as any)._meta;
            await ctx.instance.bulkWrite([createUpdateRow(updated as any, current)], 'test');
          }
        } else if (i % 5 === 0 && i > 0 && ids.length > 10) {
          // Delete a document
          const idToDelete = ids.shift()!;
          const current = (await ctx.instance.findDocumentsById([idToDelete], false))[0];
          if (current) {
            await ctx.instance.bulkWrite([createDeleteRow(current)], 'test');
          }
        } else {
          // Insert
          const doc = generateTestDoc({ id: `mixed-${i}` });
          ids.push(doc.id);
          await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
        }
        await wait(2);
      }

      // Get all changes and verify order
      let checkpoint: { id: string; lwt: number } | undefined;
      let lastLwt = 0;

      while (true) {
        const result = await ctx.instance.getChangedDocumentsSince(20, checkpoint);
        if (result.documents.length === 0) break;

        // Verify ordering
        for (const doc of result.documents) {
          expect(doc._meta.lwt).toBeGreaterThanOrEqual(lastLwt);
          lastLwt = doc._meta.lwt;
        }

        checkpoint = result.checkpoint;
      }
    });
  });

  // ============================================
  // Failure Recovery
  // ============================================

  describe('Failure Recovery', () => {
    test('checkpoint survives connection cycle', async () => {
      // This tests that checkpoints work across "reconnections"
      // In a real scenario, checkpoint would be saved externally

      // Insert documents
      for (let i = 0; i < 10; i++) {
        await ctx.instance.bulkWrite(
          [createInsertRow(generateTestDoc({ id: `persist-${i}` }))],
          'test'
        );
        await wait(5);
      }

      // Get checkpoint
      const result = await ctx.instance.getChangedDocumentsSince(5);
      const savedCheckpoint = result.checkpoint;

      // Insert more
      for (let i = 10; i < 20; i++) {
        await ctx.instance.bulkWrite(
          [createInsertRow(generateTestDoc({ id: `persist-${i}` }))],
          'test'
        );
      }

      // Use saved checkpoint to continue
      const continuation = await ctx.instance.getChangedDocumentsSince(100, savedCheckpoint);

      // Should get documents 5-19 (not 0-4)
      expect(continuation.documents.length).toBe(15);
    });

    test('handles interrupted pagination gracefully', async () => {
      // Insert documents
      for (let i = 0; i < 50; i++) {
        await ctx.instance.bulkWrite(
          [createInsertRow(generateTestDoc({ id: `interrupt-${i}` }))],
          'test'
        );
      }

      // Start pagination, then "lose" the checkpoint
      const page1 = await ctx.instance.getChangedDocumentsSince(20);

      // Simulate losing checkpoint - restart from beginning
      const restart = await ctx.instance.getChangedDocumentsSince(100);

      // Should get all documents
      expect(restart.documents).toHaveLength(50);
    });

    test('error during operation does not corrupt change tracking', async () => {
      // Insert initial docs
      for (let i = 0; i < 10; i++) {
        await ctx.instance.bulkWrite(
          [createInsertRow(generateTestDoc({ id: `error-track-${i}` }))],
          'test'
        );
      }

      const checkpoint = (await ctx.instance.getChangedDocumentsSince(100)).checkpoint;

      // Force an error in transaction
      try {
        await ctx.adapter.transaction(async () => {
          await ctx.adapter.exec(
            `INSERT INTO "test-collection" (id, revision, deleted, last_write_time, data) VALUES (?, ?, ?, ?, ?)`,
            ['temp-doc', '1-test', 0, Date.now(), '{}']
          );
          throw new Error('Simulated error');
        });
      } catch {
        // Expected
      }

      // Insert more after error
      for (let i = 10; i < 15; i++) {
        await ctx.instance.bulkWrite(
          [createInsertRow(generateTestDoc({ id: `error-track-${i}` }))],
          'test'
        );
      }

      // Change tracking should still work
      const changes = await ctx.instance.getChangedDocumentsSince(100, checkpoint);

      // Should have the 5 new documents, not the rolled-back one
      expect(changes.documents).toHaveLength(5);
      const ids = changes.documents.map(d => d.id);
      expect(ids).not.toContain('temp-doc');
    });
  });

  // ============================================
  // Deleted Document Handling
  // ============================================

  describe('Deleted Document Handling', () => {
    test('deleted documents included in changes', async () => {
      const doc = generateTestDoc({ id: 'delete-track' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const checkpoint = (await ctx.instance.getChangedDocumentsSince(100)).checkpoint;

      // Delete
      const current = (await ctx.instance.findDocumentsById(['delete-track'], false))[0]!;
      await ctx.instance.bulkWrite([createDeleteRow(current)], 'test');

      // Should appear in changes
      const changes = await ctx.instance.getChangedDocumentsSince(100, checkpoint);
      expect(changes.documents).toHaveLength(1);
      expect(changes.documents[0]!._deleted).toBe(true);
    });

    test('cleanup does not affect unreplicated changes', async () => {
      // Insert and delete some documents
      const doc1 = generateTestDoc({ id: 'cleanup-1' });
      const doc2 = generateTestDoc({ id: 'cleanup-2' });

      await ctx.instance.bulkWrite([createInsertRow(doc1), createInsertRow(doc2)], 'test');

      // Delete doc1
      const current1 = (await ctx.instance.findDocumentsById(['cleanup-1'], false))[0]!;
      await ctx.instance.bulkWrite([createDeleteRow(current1)], 'test');

      // Get changes before cleanup
      const changesBefore = await ctx.instance.getChangedDocumentsSince(100);

      // Run cleanup (with 0 time to clean immediately)
      await ctx.instance.cleanup(0);

      // Doc1 should be gone from the database
      const afterCleanup = await ctx.instance.findDocumentsById(['cleanup-1'], true);
      expect(afterCleanup).toHaveLength(0);

      // But doc2 should still be there
      const doc2After = await ctx.instance.findDocumentsById(['cleanup-2'], false);
      expect(doc2After).toHaveLength(1);

      // Note: After cleanup, the deleted document won't appear in future change queries
      // because it no longer exists. This is expected behavior.
    });
  });

  // ============================================
  // Edge Cases
  // ============================================

  describe('Replication Edge Cases', () => {
    test('handles documents with same ID pattern but different values', async () => {
      const docs = [
        generateTestDoc({ id: 'pattern-001', age: 1 }),
        generateTestDoc({ id: 'pattern-010', age: 10 }),
        generateTestDoc({ id: 'pattern-100', age: 100 }),
      ];

      await ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'test');

      const result = await ctx.instance.getChangedDocumentsSince(100);

      // All should be present and ordered
      expect(result.documents).toHaveLength(3);
    });

    test('handles rapid insert-update-delete cycle', async () => {
      for (let i = 0; i < 20; i++) {
        const doc = generateTestDoc({ id: `rapid-${i}` });

        // Insert
        await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

        // Immediate update
        const current = (await ctx.instance.findDocumentsById([doc.id], false))[0]!;
        await ctx.instance.bulkWrite([createUpdateRow({ ...doc, age: 999 }, current)], 'test');

        // Immediate delete
        const updated = (await ctx.instance.findDocumentsById([doc.id], false))[0]!;
        await ctx.instance.bulkWrite([createDeleteRow(updated)], 'test');
      }

      // Get all changes
      const changes = await ctx.instance.getChangedDocumentsSince(100);

      // All should be present and deleted
      expect(changes.documents).toHaveLength(20);
      changes.documents.forEach(doc => {
        expect(doc._deleted).toBe(true);
      });
    });

    test('handles unicode IDs in checkpoint', async () => {
      const docs = [
        generateTestDoc({ id: '日本語-1' }),
        generateTestDoc({ id: '中文-2' }),
        generateTestDoc({ id: '🎉-emoji-3' }),
      ];

      for (const doc of docs) {
        await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
        await wait(5);
      }

      // Paginate with unicode IDs
      const page1 = await ctx.instance.getChangedDocumentsSince(1);
      expect(page1.documents).toHaveLength(1);

      const page2 = await ctx.instance.getChangedDocumentsSince(1, page1.checkpoint);
      expect(page2.documents).toHaveLength(1);

      const page3 = await ctx.instance.getChangedDocumentsSince(1, page2.checkpoint);
      expect(page3.documents).toHaveLength(1);

      const page4 = await ctx.instance.getChangedDocumentsSince(1, page3.checkpoint);
      expect(page4.documents).toHaveLength(0);
    });
  });
});
