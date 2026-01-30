/**
 * Change Stream Tests
 *
 * These tests verify that:
 * - Change events are emitted correctly
 * - Events contain correct operation types
 * - Checkpoints work correctly for replication
 */

import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { firstValueFrom, take, toArray, timeout } from 'rxjs';
import type { RxStorageChangeEvent, RxDocumentData } from 'rxdb';
import {
  createTestInstance,
  generateTestDoc,
  createInsertRow,
  createUpdateRow,
  createDeleteRow,
  assertNoErrors,
  resetDocCounter,
  type TestContext,
  type TestDoc,
} from '../helpers/index.js';

describe('Change Stream Tests', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    resetDocCounter();
    ctx = await createTestInstance();
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  // ============================================
  // Basic Event Emission Tests
  // ============================================

  describe('Event Emission', () => {
    test('emits INSERT event on new document', async () => {
      const events: RxStorageChangeEvent<RxDocumentData<TestDoc>>[] = [];
      const subscription = ctx.instance.changeStream().subscribe((bulk) => {
        events.push(...bulk.events);
      });

      const doc = generateTestDoc({ id: 'insert-event', name: 'Test' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      // Give time for event to be emitted
      await new Promise((r) => setTimeout(r, 10));

      subscription.unsubscribe();

      expect(events).toHaveLength(1);
      expect(events[0]!.operation).toBe('INSERT');
      expect(events[0]!.documentId).toBe('insert-event');
      expect(events[0]!.documentData.name).toBe('Test');
      expect(events[0]!.previousDocumentData).toBeUndefined();
    });

    test('emits UPDATE event on document update', async () => {
      // Insert first
      const doc = generateTestDoc({ id: 'update-event', name: 'Original' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'setup');

      const original = (await ctx.instance.findDocumentsById(['update-event'], false))[0]!;

      const events: RxStorageChangeEvent<RxDocumentData<TestDoc>>[] = [];
      const subscription = ctx.instance.changeStream().subscribe((bulk) => {
        events.push(...bulk.events);
      });

      // Update
      const updated = { ...original, name: 'Updated' };
      delete (updated as any)._rev;
      delete (updated as any)._meta;
      await ctx.instance.bulkWrite([createUpdateRow(updated as TestDoc, original)], 'test');

      await new Promise((r) => setTimeout(r, 10));

      subscription.unsubscribe();

      expect(events).toHaveLength(1);
      expect(events[0]!.operation).toBe('UPDATE');
      expect(events[0]!.documentId).toBe('update-event');
      expect(events[0]!.documentData.name).toBe('Updated');
      expect(events[0]!.previousDocumentData.name).toBe('Original');
    });

    test('emits DELETE event on document deletion', async () => {
      // Insert first
      const doc = generateTestDoc({ id: 'delete-event', name: 'ToDelete' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'setup');

      const original = (await ctx.instance.findDocumentsById(['delete-event'], false))[0]!;

      const events: RxStorageChangeEvent<RxDocumentData<TestDoc>>[] = [];
      const subscription = ctx.instance.changeStream().subscribe((bulk) => {
        events.push(...bulk.events);
      });

      // Delete
      await ctx.instance.bulkWrite([createDeleteRow(original)], 'test');

      await new Promise((r) => setTimeout(r, 10));

      subscription.unsubscribe();

      expect(events).toHaveLength(1);
      expect(events[0]!.operation).toBe('DELETE');
      expect(events[0]!.documentId).toBe('delete-event');
      expect(events[0]!.documentData._deleted).toBe(true);
      expect(events[0]!.previousDocumentData._deleted).toBe(false);
    });

    test('emits multiple events for bulk write', async () => {
      const events: RxStorageChangeEvent<RxDocumentData<TestDoc>>[] = [];
      const subscription = ctx.instance.changeStream().subscribe((bulk) => {
        events.push(...bulk.events);
      });

      const docs = [
        generateTestDoc({ id: 'bulk-1', name: 'Doc 1' }),
        generateTestDoc({ id: 'bulk-2', name: 'Doc 2' }),
        generateTestDoc({ id: 'bulk-3', name: 'Doc 3' }),
      ];

      await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'test');

      await new Promise((r) => setTimeout(r, 10));

      subscription.unsubscribe();

      expect(events).toHaveLength(3);
      events.forEach((event) => {
        expect(event.operation).toBe('INSERT');
      });

      const ids = events.map((e) => e.documentId);
      expect(ids).toContain('bulk-1');
      expect(ids).toContain('bulk-2');
      expect(ids).toContain('bulk-3');
    });
  });

  // ============================================
  // Event Bulk Structure Tests
  // ============================================

  describe('Event Bulk Structure', () => {
    test('event bulk has unique ID', async () => {
      const bulks: any[] = [];
      const subscription = ctx.instance.changeStream().subscribe((bulk) => {
        bulks.push(bulk);
      });

      await ctx.instance.bulkWrite(
        [createInsertRow(generateTestDoc({ id: 'bulk-id-1' }))],
        'test1'
      );
      await ctx.instance.bulkWrite(
        [createInsertRow(generateTestDoc({ id: 'bulk-id-2' }))],
        'test2'
      );

      await new Promise((r) => setTimeout(r, 10));

      subscription.unsubscribe();

      expect(bulks).toHaveLength(2);
      expect(bulks[0].id).toBeTruthy();
      expect(bulks[1].id).toBeTruthy();
      expect(bulks[0].id).not.toBe(bulks[1].id);
    });

    test('event bulk contains checkpoint', async () => {
      const bulks: any[] = [];
      const subscription = ctx.instance.changeStream().subscribe((bulk) => {
        bulks.push(bulk);
      });

      await ctx.instance.bulkWrite(
        [createInsertRow(generateTestDoc({ id: 'checkpoint-test' }))],
        'test'
      );

      await new Promise((r) => setTimeout(r, 10));

      subscription.unsubscribe();

      expect(bulks).toHaveLength(1);
      expect(bulks[0].checkpoint).toBeDefined();
      expect(bulks[0].checkpoint.id).toBe('checkpoint-test');
      expect(typeof bulks[0].checkpoint.lwt).toBe('number');
    });

    test('event bulk contains context', async () => {
      const bulks: any[] = [];
      const subscription = ctx.instance.changeStream().subscribe((bulk) => {
        bulks.push(bulk);
      });

      await ctx.instance.bulkWrite(
        [createInsertRow(generateTestDoc({ id: 'context-test' }))],
        'my-custom-context'
      );

      await new Promise((r) => setTimeout(r, 10));

      subscription.unsubscribe();

      expect(bulks).toHaveLength(1);
      expect(bulks[0].context).toBe('my-custom-context');
    });

    test('event bulk contains start and end time', async () => {
      const bulks: any[] = [];
      const subscription = ctx.instance.changeStream().subscribe((bulk) => {
        bulks.push(bulk);
      });

      const beforeWrite = Date.now();
      await ctx.instance.bulkWrite(
        [createInsertRow(generateTestDoc({ id: 'timing-test' }))],
        'test'
      );
      const afterWrite = Date.now();

      await new Promise((r) => setTimeout(r, 10));

      subscription.unsubscribe();

      expect(bulks).toHaveLength(1);
      expect(bulks[0].startTime).toBeGreaterThanOrEqual(beforeWrite);
      expect(bulks[0].endTime).toBeLessThanOrEqual(afterWrite + 10);
      expect(bulks[0].endTime).toBeGreaterThanOrEqual(bulks[0].startTime);
    });
  });

  // ============================================
  // Checkpoint and Replication Support Tests
  // ============================================

  describe('Checkpoints and Replication', () => {
    test('getChangedDocumentsSince returns documents after checkpoint', async () => {
      // Insert initial docs
      const docs1 = [
        generateTestDoc({ id: 'checkpoint-1', name: 'First Batch 1' }),
        generateTestDoc({ id: 'checkpoint-2', name: 'First Batch 2' }),
      ];
      await ctx.instance.bulkWrite(docs1.map((d) => createInsertRow(d)), 'batch1');

      // Get checkpoint
      const result1 = await ctx.instance.getChangedDocumentsSince(100);
      const checkpoint1 = result1.checkpoint;

      expect(result1.documents).toHaveLength(2);

      // Insert more docs
      const docs2 = [
        generateTestDoc({ id: 'checkpoint-3', name: 'Second Batch 1' }),
        generateTestDoc({ id: 'checkpoint-4', name: 'Second Batch 2' }),
      ];
      await ctx.instance.bulkWrite(docs2.map((d) => createInsertRow(d)), 'batch2');

      // Get changes since checkpoint
      const result2 = await ctx.instance.getChangedDocumentsSince(100, checkpoint1);

      // Should only return new docs
      expect(result2.documents).toHaveLength(2);
      const ids = result2.documents.map((d) => d.id);
      expect(ids).toContain('checkpoint-3');
      expect(ids).toContain('checkpoint-4');
      expect(ids).not.toContain('checkpoint-1');
      expect(ids).not.toContain('checkpoint-2');
    });

    test('getChangedDocumentsSince respects limit', async () => {
      // Insert many docs
      const docs = Array.from({ length: 10 }, (_, i) =>
        generateTestDoc({ id: `limit-${i}`, name: `Doc ${i}` })
      );
      await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'batch');

      // Get with limit
      const result = await ctx.instance.getChangedDocumentsSince(3);

      expect(result.documents).toHaveLength(3);
    });

    test('getChangedDocumentsSince returns empty for no changes', async () => {
      // Insert docs
      const docs = [generateTestDoc({ id: 'no-change-1' })];
      await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'batch');

      // Get all
      const result1 = await ctx.instance.getChangedDocumentsSince(100);
      const checkpoint = result1.checkpoint;

      // Get changes since last checkpoint (no new changes)
      const result2 = await ctx.instance.getChangedDocumentsSince(100, checkpoint);

      expect(result2.documents).toHaveLength(0);
      expect(result2.checkpoint).toEqual(checkpoint);
    });

    test('checkpoint is monotonically increasing', async () => {
      const checkpoints: Array<{ id: string; lwt: number }> = [];

      // Insert multiple batches
      for (let i = 0; i < 5; i++) {
        await ctx.instance.bulkWrite(
          [createInsertRow(generateTestDoc({ id: `mono-${i}` }))],
          'batch'
        );

        const result = await ctx.instance.getChangedDocumentsSince(100);
        checkpoints.push(result.checkpoint);

        // Small delay to ensure different timestamps
        await new Promise((r) => setTimeout(r, 5));
      }

      // LWT should be increasing
      for (let i = 1; i < checkpoints.length; i++) {
        expect(checkpoints[i]!.lwt).toBeGreaterThanOrEqual(checkpoints[i - 1]!.lwt);
      }
    });

    test('updates are included in getChangedDocumentsSince', async () => {
      // Insert initial doc
      const doc = generateTestDoc({ id: 'update-checkpoint', name: 'Original' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'insert');

      // Get checkpoint after insert
      const result1 = await ctx.instance.getChangedDocumentsSince(100);
      const checkpoint = result1.checkpoint;

      // Update the doc
      const original = (await ctx.instance.findDocumentsById(['update-checkpoint'], false))[0]!;
      const updated = { ...original, name: 'Updated' };
      delete (updated as any)._rev;
      delete (updated as any)._meta;
      await ctx.instance.bulkWrite([createUpdateRow(updated as TestDoc, original)], 'update');

      // Get changes since checkpoint
      const result2 = await ctx.instance.getChangedDocumentsSince(100, checkpoint);

      expect(result2.documents).toHaveLength(1);
      expect(result2.documents[0]!.name).toBe('Updated');
    });

    test('deletes are included in getChangedDocumentsSince', async () => {
      // Insert initial doc
      const doc = generateTestDoc({ id: 'delete-checkpoint' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'insert');

      // Get checkpoint after insert
      const result1 = await ctx.instance.getChangedDocumentsSince(100);
      const checkpoint = result1.checkpoint;

      // Delete the doc
      const original = (await ctx.instance.findDocumentsById(['delete-checkpoint'], false))[0]!;
      await ctx.instance.bulkWrite([createDeleteRow(original)], 'delete');

      // Get changes since checkpoint
      const result2 = await ctx.instance.getChangedDocumentsSince(100, checkpoint);

      expect(result2.documents).toHaveLength(1);
      expect(result2.documents[0]!._deleted).toBe(true);
    });
  });

  // ============================================
  // Stream Lifecycle Tests
  // ============================================

  describe('Stream Lifecycle', () => {
    test('no events emitted for failed writes (conflicts)', async () => {
      // Insert initial doc
      const doc = generateTestDoc({ id: 'conflict-event' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'setup');

      const events: any[] = [];
      const subscription = ctx.instance.changeStream().subscribe((bulk) => {
        events.push(...bulk.events);
      });

      // Try to insert duplicate (will conflict)
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      await new Promise((r) => setTimeout(r, 10));

      subscription.unsubscribe();

      // No events should be emitted for the failed write
      expect(events).toHaveLength(0);
    });

    test('stream completes on close', async () => {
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

    test('multiple subscribers receive same events', async () => {
      const events1: any[] = [];
      const events2: any[] = [];

      const sub1 = ctx.instance.changeStream().subscribe((bulk) => {
        events1.push(...bulk.events);
      });
      const sub2 = ctx.instance.changeStream().subscribe((bulk) => {
        events2.push(...bulk.events);
      });

      await ctx.instance.bulkWrite(
        [createInsertRow(generateTestDoc({ id: 'multi-sub' }))],
        'test'
      );

      await new Promise((r) => setTimeout(r, 10));

      sub1.unsubscribe();
      sub2.unsubscribe();

      expect(events1).toHaveLength(1);
      expect(events2).toHaveLength(1);
      expect(events1[0]!.documentId).toBe('multi-sub');
      expect(events2[0]!.documentId).toBe('multi-sub');
    });

    test('late subscriber does not receive past events', async () => {
      // Emit event before subscribing
      await ctx.instance.bulkWrite(
        [createInsertRow(generateTestDoc({ id: 'past-event' }))],
        'test'
      );

      const events: any[] = [];
      const subscription = ctx.instance.changeStream().subscribe((bulk) => {
        events.push(...bulk.events);
      });

      // Emit new event
      await ctx.instance.bulkWrite(
        [createInsertRow(generateTestDoc({ id: 'new-event' }))],
        'test'
      );

      await new Promise((r) => setTimeout(r, 10));

      subscription.unsubscribe();

      // Should only have the new event
      expect(events).toHaveLength(1);
      expect(events[0]!.documentId).toBe('new-event');
    });
  });

  // ============================================
  // Event Data Integrity Tests
  // ============================================

  describe('Event Data Integrity', () => {
    test('event documentData matches stored document', async () => {
      const events: any[] = [];
      const subscription = ctx.instance.changeStream().subscribe((bulk) => {
        events.push(...bulk.events);
      });

      const doc = generateTestDoc({
        id: 'integrity-test',
        name: 'Test Name',
        age: 42,
        status: 'active',
        tags: ['a', 'b', 'c'],
      });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      await new Promise((r) => setTimeout(r, 10));

      subscription.unsubscribe();

      const eventData = events[0]!.documentData;
      const storedDoc = (await ctx.instance.findDocumentsById(['integrity-test'], false))[0]!;

      expect(eventData.id).toBe(storedDoc.id);
      expect(eventData.name).toBe(storedDoc.name);
      expect(eventData.age).toBe(storedDoc.age);
      expect(eventData.status).toBe(storedDoc.status);
      expect(eventData.tags).toEqual(storedDoc.tags);
      expect(eventData._rev).toBe(storedDoc._rev);
    });

    test('event previousDocumentData matches pre-update state', async () => {
      // Insert original
      const doc = generateTestDoc({
        id: 'prev-data-test',
        name: 'Original',
        age: 20,
      });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'setup');

      const original = (await ctx.instance.findDocumentsById(['prev-data-test'], false))[0]!;

      const events: any[] = [];
      const subscription = ctx.instance.changeStream().subscribe((bulk) => {
        events.push(...bulk.events);
      });

      // Update
      const updated = { ...original, name: 'Updated', age: 30 };
      delete (updated as any)._rev;
      delete (updated as any)._meta;
      await ctx.instance.bulkWrite([createUpdateRow(updated as TestDoc, original)], 'test');

      await new Promise((r) => setTimeout(r, 10));

      subscription.unsubscribe();

      const prevData = events[0]!.previousDocumentData;
      expect(prevData.name).toBe('Original');
      expect(prevData.age).toBe(20);
      expect(prevData._rev).toBe(original._rev);
    });
  });
});
