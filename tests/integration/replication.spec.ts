/**
 * Replication Tests
 *
 * Tests for getChangedDocumentsSince() which is critical for RxDB replication.
 * This method returns documents that have changed since a given checkpoint.
 */

import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import {
  createTestInstance,
  generateTestDoc,
  createInsertRow,
  createUpdateRow,
  createDeleteRow,
  assertNoErrors,
  resetDocCounter,
  wait,
  type TestContext,
} from '../helpers/index.js';

describe('Replication Tests', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    resetDocCounter();
    ctx = await createTestInstance();
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  // ============================================
  // Basic Checkpoint Tests
  // ============================================

  describe('Basic Checkpoint Functionality', () => {
    test('returns all documents when no checkpoint provided', async () => {
      // Insert documents
      const docs = [
        generateTestDoc({ id: 'doc-1' }),
        generateTestDoc({ id: 'doc-2' }),
        generateTestDoc({ id: 'doc-3' }),
      ];

      for (const doc of docs) {
        await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      }

      const result = await ctx.instance.getChangedDocumentsSince(100);

      expect(result.documents.length).toBe(3);
      expect(result.checkpoint.id).toBeTruthy();
      expect(result.checkpoint.lwt).toBeGreaterThan(0);
    });

    test('returns empty array for empty collection', async () => {
      const result = await ctx.instance.getChangedDocumentsSince(100);

      expect(result.documents).toHaveLength(0);
      expect(result.checkpoint.id).toBe('');
      expect(result.checkpoint.lwt).toBe(0);
    });

    test('respects limit parameter', async () => {
      // Insert 10 documents
      for (let i = 0; i < 10; i++) {
        const doc = generateTestDoc({ id: `doc-${i}` });
        await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      }

      const result = await ctx.instance.getChangedDocumentsSince(3);

      expect(result.documents.length).toBe(3);
    });

    test('returns documents in order (lwt ASC, id ASC)', async () => {
      const docs = [
        generateTestDoc({ id: 'c-doc' }),
        generateTestDoc({ id: 'a-doc' }),
        generateTestDoc({ id: 'b-doc' }),
      ];

      for (const doc of docs) {
        await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
        await wait(5); // Ensure different lwt
      }

      const result = await ctx.instance.getChangedDocumentsSince(100);

      // Should be ordered by lwt, which corresponds to insertion order
      expect(result.documents[0]!.id).toBe('c-doc');
      expect(result.documents[1]!.id).toBe('a-doc');
      expect(result.documents[2]!.id).toBe('b-doc');
    });
  });

  // ============================================
  // Checkpoint Continuation Tests
  // ============================================

  describe('Checkpoint Continuation', () => {
    test('returns only documents after checkpoint', async () => {
      // Insert first batch
      for (let i = 0; i < 3; i++) {
        const doc = generateTestDoc({ id: `batch1-${i}` });
        await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      }

      // Get checkpoint after first batch
      const firstResult = await ctx.instance.getChangedDocumentsSince(100);
      const checkpoint = firstResult.checkpoint;

      await wait(10);

      // Insert second batch
      for (let i = 0; i < 3; i++) {
        const doc = generateTestDoc({ id: `batch2-${i}` });
        await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      }

      // Get changes since checkpoint
      const result = await ctx.instance.getChangedDocumentsSince(100, checkpoint);

      expect(result.documents.length).toBe(3);
      expect(result.documents.every((d) => d.id.startsWith('batch2-'))).toBe(true);
    });

    test('handles checkpoint at exact boundary', async () => {
      const doc1 = generateTestDoc({ id: 'first' });
      await ctx.instance.bulkWrite([createInsertRow(doc1)], 'test');

      const checkpoint = (await ctx.instance.getChangedDocumentsSince(1)).checkpoint;

      await wait(10);

      const doc2 = generateTestDoc({ id: 'second' });
      await ctx.instance.bulkWrite([createInsertRow(doc2)], 'test');

      const result = await ctx.instance.getChangedDocumentsSince(100, checkpoint);

      expect(result.documents.length).toBe(1);
      expect(result.documents[0]!.id).toBe('second');
    });

    test('paginated retrieval works correctly', async () => {
      // Insert 10 documents
      for (let i = 0; i < 10; i++) {
        const doc = generateTestDoc({ id: `doc-${String(i).padStart(2, '0')}` });
        await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
        await wait(2);
      }

      // Retrieve in pages of 3
      const allDocs: string[] = [];
      let checkpoint: { id: string; lwt: number } | undefined;

      while (true) {
        const result = await ctx.instance.getChangedDocumentsSince(3, checkpoint);
        if (result.documents.length === 0) break;

        allDocs.push(...result.documents.map((d) => d.id));
        checkpoint = result.checkpoint;
      }

      expect(allDocs.length).toBe(10);
      // Verify all documents were retrieved
      for (let i = 0; i < 10; i++) {
        expect(allDocs).toContain(`doc-${String(i).padStart(2, '0')}`);
      }
    });
  });

  // ============================================
  // Document Update Tracking
  // ============================================

  describe('Update Tracking', () => {
    test('updated documents appear in changes', async () => {
      const doc = generateTestDoc({ id: 'update-test' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const checkpoint = (await ctx.instance.getChangedDocumentsSince(100)).checkpoint;

      await wait(10);

      // Update the document
      const docs = await ctx.instance.findDocumentsById(['update-test'], false);
      const previous = docs[0]!;
      const updated = { ...doc, name: 'Updated Name' };
      await ctx.instance.bulkWrite([createUpdateRow(updated, previous)], 'test');

      const result = await ctx.instance.getChangedDocumentsSince(100, checkpoint);

      expect(result.documents.length).toBe(1);
      expect(result.documents[0]!.name).toBe('Updated Name');
    });

    test('multiple updates to same document only appear once', async () => {
      const doc = generateTestDoc({ id: 'multi-update' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const checkpoint = (await ctx.instance.getChangedDocumentsSince(100)).checkpoint;

      await wait(10);

      // Multiple updates
      let docs = await ctx.instance.findDocumentsById(['multi-update'], false);
      let previous = docs[0]!;
      await ctx.instance.bulkWrite(
        [createUpdateRow({ ...doc, name: 'Update 1' }, previous)],
        'test'
      );

      await wait(5);

      docs = await ctx.instance.findDocumentsById(['multi-update'], false);
      previous = docs[0]!;
      await ctx.instance.bulkWrite(
        [createUpdateRow({ ...doc, name: 'Update 2' }, previous)],
        'test'
      );

      const result = await ctx.instance.getChangedDocumentsSince(100, checkpoint);

      // Should only have the latest version
      const docVersions = result.documents.filter((d) => d.id === 'multi-update');
      expect(docVersions.length).toBe(1);
      expect(docVersions[0]!.name).toBe('Update 2');
    });
  });

  // ============================================
  // Deleted Document Tracking
  // ============================================

  describe('Deleted Document Tracking', () => {
    test('deleted documents appear in changes', async () => {
      const doc = generateTestDoc({ id: 'delete-test' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const checkpoint = (await ctx.instance.getChangedDocumentsSince(100)).checkpoint;

      await wait(10);

      // Delete the document
      const docs = await ctx.instance.findDocumentsById(['delete-test'], false);
      const previous = docs[0]!;
      await ctx.instance.bulkWrite([createDeleteRow(previous)], 'test');

      const result = await ctx.instance.getChangedDocumentsSince(100, checkpoint);

      expect(result.documents.length).toBe(1);
      expect(result.documents[0]!._deleted).toBe(true);
    });

    test('deleted documents have correct metadata', async () => {
      const doc = generateTestDoc({ id: 'delete-meta' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const docs = await ctx.instance.findDocumentsById(['delete-meta'], false);
      const previous = docs[0]!;
      await ctx.instance.bulkWrite([createDeleteRow(previous)], 'test');

      // Get with deleted
      const result = await ctx.instance.getChangedDocumentsSince(100);
      const deletedDoc = result.documents.find((d) => d.id === 'delete-meta');

      expect(deletedDoc).toBeDefined();
      expect(deletedDoc!._deleted).toBe(true);
      expect(deletedDoc!._rev).toBeTruthy();
      expect(deletedDoc!._meta.lwt).toBeGreaterThan(0);
    });
  });

  // ============================================
  // Checkpoint Accuracy Tests
  // ============================================

  describe('Checkpoint Accuracy', () => {
    test('checkpoint contains last document info', async () => {
      const docs = [
        generateTestDoc({ id: 'first' }),
        generateTestDoc({ id: 'middle' }),
        generateTestDoc({ id: 'last' }),
      ];

      for (const doc of docs) {
        await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
        await wait(5);
      }

      const result = await ctx.instance.getChangedDocumentsSince(100);

      expect(result.checkpoint.id).toBe('last');
      expect(result.checkpoint.lwt).toBe(result.documents[2]!._meta.lwt);
    });

    test('partial page returns correct checkpoint', async () => {
      for (let i = 0; i < 5; i++) {
        const doc = generateTestDoc({ id: `doc-${i}` });
        await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
        await wait(5);
      }

      // Request 3, should return 3 and checkpoint at doc-2
      const result = await ctx.instance.getChangedDocumentsSince(3);

      expect(result.documents.length).toBe(3);
      expect(result.checkpoint.id).toBe('doc-2');
    });

    test('empty result preserves previous checkpoint', async () => {
      const doc = generateTestDoc({ id: 'only-doc' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const firstResult = await ctx.instance.getChangedDocumentsSince(100);
      const checkpoint = firstResult.checkpoint;

      // No new documents - should return same checkpoint
      const result = await ctx.instance.getChangedDocumentsSince(100, checkpoint);

      expect(result.documents.length).toBe(0);
      expect(result.checkpoint).toEqual(checkpoint);
    });
  });

  // ============================================
  // High-Volume Tests
  // ============================================

  describe('High-Volume Replication', () => {
    test('handles 1000 documents efficiently', async () => {
      // Insert 1000 documents
      const batchSize = 100;
      for (let batch = 0; batch < 10; batch++) {
        const writes = [];
        for (let i = 0; i < batchSize; i++) {
          const doc = generateTestDoc({ id: `doc-${batch * batchSize + i}` });
          writes.push(createInsertRow(doc));
        }
        await ctx.instance.bulkWrite(writes, 'test');
      }

      // Retrieve all in pages
      let totalRetrieved = 0;
      let checkpoint: { id: string; lwt: number } | undefined;

      const startTime = Date.now();
      while (true) {
        const result = await ctx.instance.getChangedDocumentsSince(100, checkpoint);
        if (result.documents.length === 0) break;

        totalRetrieved += result.documents.length;
        checkpoint = result.checkpoint;
      }
      const duration = Date.now() - startTime;

      expect(totalRetrieved).toBe(1000);
      expect(duration).toBeLessThan(2000); // Should complete in under 2 seconds
    });

    test('handles rapid sequential changes', async () => {
      const doc = generateTestDoc({ id: 'rapid-changes' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const checkpoint = (await ctx.instance.getChangedDocumentsSince(100)).checkpoint;

      // Rapid updates
      for (let i = 0; i < 50; i++) {
        const docs = await ctx.instance.findDocumentsById(['rapid-changes'], false);
        const previous = docs[0]!;
        await ctx.instance.bulkWrite(
          [createUpdateRow({ ...doc, age: i }, previous)],
          'test'
        );
      }

      const result = await ctx.instance.getChangedDocumentsSince(100, checkpoint);

      // Should have the latest version
      expect(result.documents.length).toBeGreaterThanOrEqual(1);
      const latestDoc = result.documents[result.documents.length - 1]!;
      expect(latestDoc.age).toBe(49);
    });
  });
});
