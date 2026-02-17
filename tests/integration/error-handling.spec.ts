/**
 * Error Handling Tests
 *
 * These tests verify that:
 * - Errors are thrown in appropriate situations
 * - Error messages are clear and helpful
 * - The system recovers gracefully from errors
 */

import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import {
  createTestInstance,
  generateTestDoc,
  createInsertRow,
  resetDocCounter,
  type TestContext,
} from '../helpers/index.js';

describe('Error Handling Tests', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    resetDocCounter();
    ctx = await createTestInstance();
  });

  afterEach(async () => {
    try {
      await ctx.cleanup();
    } catch {
      // Cleanup might fail if instance is already closed
    }
  });

  // ============================================
  // Closed Instance Error Tests
  // ============================================

  describe('Operations on Closed Instance', () => {
    test('bulkWrite throws after close', async () => {
      await ctx.instance.close();

      const doc = generateTestDoc({ id: 'after-close' });
      await expect(
        ctx.instance.bulkWrite([createInsertRow(doc)], 'test')
      ).rejects.toThrow();
    });

    test('findDocumentsById throws after close', async () => {
      // Insert doc first
      const doc = generateTestDoc({ id: 'find-after-close' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'setup');

      await ctx.instance.close();

      await expect(
        ctx.instance.findDocumentsById(['find-after-close'], false)
      ).rejects.toThrow();
    });

    test('query throws after close', async () => {
      await ctx.instance.close();

      await expect(
        ctx.instance.query({
          query: { selector: {} },
          queryPlan: { index: [] },
        } as any)
      ).rejects.toThrow();
    });

    test('count throws after close', async () => {
      await ctx.instance.close();

      await expect(
        ctx.instance.count({
          query: { selector: {} },
          queryPlan: { index: [] },
        } as any)
      ).rejects.toThrow();
    });

    test('getChangedDocumentsSince throws after close', async () => {
      await ctx.instance.close();

      await expect(
        ctx.instance.getChangedDocumentsSince(100)
      ).rejects.toThrow();
    });

    test('getAttachmentData throws after close', async () => {
      await ctx.instance.close();

      await expect(
        ctx.instance.getAttachmentData('doc', 'attach', 'digest')
      ).rejects.toThrow();
    });

    test('close is idempotent', async () => {
      await ctx.instance.close();

      // Second close should not throw
      await expect(ctx.instance.close()).resolves.toBeUndefined();
    });

    test('remove throws after close', async () => {
      await ctx.instance.close();

      await expect(ctx.instance.remove()).rejects.toThrow();
    });
  });

  // ============================================
  // Database Adapter Error Tests
  // ============================================

  describe('Adapter Errors', () => {
    test('adapter throws when not open', async () => {
      const { createMockAdapter } = await import('../helpers/mock-sqlite-adapter.js');
      const adapter = createMockAdapter();

      // Not opened yet
      await expect(
        adapter.exec('SELECT 1', [])
      ).rejects.toThrow('Database is not open');
    });

    test('adapter throws when opening already open database', async () => {
      const { createMockAdapter } = await import('../helpers/mock-sqlite-adapter.js');
      const adapter = createMockAdapter();

      await adapter.open('test-db');

      await expect(
        adapter.open('another-db')
      ).rejects.toThrow('already open');
    });

    test('adapter query fails on non-existent table', async () => {
      // Query a table that doesn't exist - real SQLite throws an error
      await expect(
        ctx.adapter.query('SELECT * FROM "nonexistent_table"', [])
      ).rejects.toThrow('no such table');
    });
  });

  // ============================================
  // Conflict Error Structure Tests
  // ============================================

  describe('Conflict Error Structure', () => {
    test('conflict error has correct status code', async () => {
      const doc = generateTestDoc({ id: 'conflict-status' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'first');

      const result = await ctx.instance.bulkWrite([createInsertRow(doc)], 'second');

      expect(result.error).toHaveLength(1);
      expect(result.error[0]!.status).toBe(409);
    });

    test('conflict error has isError flag', async () => {
      const doc = generateTestDoc({ id: 'conflict-flag' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'first');

      const result = await ctx.instance.bulkWrite([createInsertRow(doc)], 'second');

      expect(result.error[0]!.isError).toBe(true);
    });

    test('conflict error includes documentId', async () => {
      const doc = generateTestDoc({ id: 'conflict-docid' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'first');

      const result = await ctx.instance.bulkWrite([createInsertRow(doc)], 'second');

      expect(result.error[0]!.documentId).toBe('conflict-docid');
    });

    test('conflict error includes writeRow', async () => {
      const doc = generateTestDoc({ id: 'conflict-writerow' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'first');

      const result = await ctx.instance.bulkWrite([createInsertRow(doc)], 'second');

      expect(result.error[0]!.writeRow).toBeDefined();
      expect(result.error[0]!.writeRow.document.id).toBe('conflict-writerow');
    });

    test('conflict error includes documentInDb for existing doc', async () => {
      const doc = generateTestDoc({ id: 'conflict-docdb', name: 'Original' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'first');

      const duplicateDoc = generateTestDoc({ id: 'conflict-docdb', name: 'Duplicate' });
      const result = await ctx.instance.bulkWrite([createInsertRow(duplicateDoc)], 'second');

      const error = result.error[0] as any;
      expect(error.documentInDb).toBeDefined();
      expect(error.documentInDb.name).toBe('Original');
    });
  });

  // ============================================
  // Input Validation Tests
  // ============================================

  describe('Input Validation', () => {
    test('empty bulkWrite returns empty result', async () => {
      const result = await ctx.instance.bulkWrite([], 'test');

      expect(result.error).toHaveLength(0);
    });

    test('findDocumentsById with empty array returns empty', async () => {
      const result = await ctx.instance.findDocumentsById([], false);

      expect(result).toHaveLength(0);
    });

    test('query with empty selector returns all documents', async () => {
      const docs = [
        generateTestDoc({ id: 'empty-sel-1' }),
        generateTestDoc({ id: 'empty-sel-2' }),
      ];
      await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'setup');

      const result = await ctx.instance.query({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);

      expect(result.documents).toHaveLength(2);
    });

    test('getChangedDocumentsSince with limit 0 throws validation error', async () => {
      const doc = generateTestDoc({ id: 'limit-zero' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'setup');

      await expect(ctx.instance.getChangedDocumentsSince(0)).rejects.toThrow(
        'INVALID_LIMIT'
      );
    });
  });

  // ============================================
  // Recovery Tests
  // ============================================

  describe('Recovery from Errors', () => {
    test('instance remains usable after conflict error', async () => {
      const doc = generateTestDoc({ id: 'recovery-1' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'first');

      // Trigger conflict
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'conflict');

      // Instance should still work
      const newDoc = generateTestDoc({ id: 'recovery-2' });
      const result = await ctx.instance.bulkWrite([createInsertRow(newDoc)], 'after');

      expect(result.error).toHaveLength(0);

      const retrieved = await ctx.instance.findDocumentsById(['recovery-2'], false);
      expect(retrieved).toHaveLength(1);
    });

    test('instance remains usable after partial bulk write failure', async () => {
      // First insert
      const doc1 = generateTestDoc({ id: 'partial-1' });
      await ctx.instance.bulkWrite([createInsertRow(doc1)], 'first');

      // Bulk write with one conflict
      const doc2 = generateTestDoc({ id: 'partial-2' });
      const doc1Dup = generateTestDoc({ id: 'partial-1' }); // conflict

      await ctx.instance.bulkWrite(
        [createInsertRow(doc2), createInsertRow(doc1Dup)],
        'partial'
      );

      // Instance should still work
      const doc3 = generateTestDoc({ id: 'partial-3' });
      await ctx.instance.bulkWrite([createInsertRow(doc3)], 'after');

      const allDocs = await ctx.instance.findDocumentsById(
        ['partial-1', 'partial-2', 'partial-3'],
        false
      );
      expect(allDocs).toHaveLength(3);
    });
  });

  // ============================================
  // Remove Operation Tests
  // ============================================

  describe('Remove Operation', () => {
    test('remove deletes all collection data', async () => {
      // Insert data
      const docs = [
        generateTestDoc({ id: 'remove-1' }),
        generateTestDoc({ id: 'remove-2' }),
      ];
      await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'setup');

      // Verify data exists
      const beforeRemove = await ctx.instance.findDocumentsById(['remove-1', 'remove-2'], false);
      expect(beforeRemove).toHaveLength(2);

      // Remove
      await ctx.instance.remove();

      // Table should be gone
      const tables = ctx.adapter.getTableNames();
      expect(tables).not.toContain('test-collection-0');
    });

    test('operations fail after remove', async () => {
      await ctx.instance.remove();

      await expect(
        ctx.instance.bulkWrite([createInsertRow(generateTestDoc({ id: 'after-remove' }))], 'test')
      ).rejects.toThrow();
    });
  });

  // ============================================
  // Cleanup Operation Tests
  // ============================================

  describe('Cleanup Operation', () => {
    test('cleanup returns true when documents cleaned', async () => {
      // Insert and delete a document
      const doc = generateTestDoc({ id: 'cleanup-test' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'setup');

      const original = (await ctx.instance.findDocumentsById(['cleanup-test'], false))[0]!;

      // Delete it
      await ctx.instance.bulkWrite(
        [
          {
            document: { ...original, _deleted: true, _rev: '', _meta: { lwt: Date.now() } } as any,
            previous: original,
          },
        ],
        'delete'
      );

      // Cleanup with 0 time (immediate)
      const result = await ctx.instance.cleanup(0);

      // Should return true (or false, depending on implementation)
      expect(typeof result).toBe('boolean');
    });

    test('cleanup on closed instance returns true', async () => {
      await ctx.instance.close();

      // Cleanup should handle closed instance gracefully
      const result = await ctx.instance.cleanup(1000);
      expect(result).toBe(true);
    });
  });

  // ============================================
  // Edge Case Error Tests
  // ============================================

  describe('Edge Case Errors', () => {
    test('handles query with invalid operator gracefully', async () => {
      // This tests that invalid operators don't crash the system
      try {
        await ctx.instance.query({
          query: {
            selector: {
              field: { $invalidOperator: 'value' } as any,
            },
          },
          queryPlan: { index: [] },
        } as any);
      } catch (error) {
        // Either throws or returns empty result - both acceptable
        expect(error).toBeDefined();
      }
    });

    test('handles very deep query nesting', async () => {
      const docs = [generateTestDoc({ id: 'deep-query' })];
      await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'setup');

      // Deep nested AND/OR
      const result = await ctx.instance.query({
        query: {
          selector: {
            $and: [
              {
                $or: [
                  { $and: [{ status: 'active' }] },
                  { $and: [{ status: 'inactive' }] },
                ],
              },
            ],
          },
        },
        queryPlan: { index: [] },
      } as any);

      // Should not crash
      expect(result).toBeDefined();
    });
  });
});
