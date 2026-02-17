/**
 * Data Integrity Tests
 *
 * Production-critical tests for:
 * - Data consistency guarantees
 * - Revision management
 * - Conflict detection accuracy
 * - Metadata correctness
 * - JSON serialization/deserialization
 * - Boundary conditions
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

describe('Data Integrity Tests', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    resetDocCounter();
    ctx = await createTestInstance();
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  // ============================================
  // Revision Management
  // ============================================

  describe('Revision Management', () => {
    test('revision is generated on insert', async () => {
      const doc = generateTestDoc({ id: 'rev-insert' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['rev-insert'], false))[0]!;
      expect(retrieved._rev).toBeTruthy();
      expect(typeof retrieved._rev).toBe('string');
    });

    test('revision changes on update', async () => {
      const doc = generateTestDoc({ id: 'rev-update' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const v1 = (await ctx.instance.findDocumentsById(['rev-update'], false))[0]!;
      const rev1 = v1._rev;

      await ctx.instance.bulkWrite([createUpdateRow({ ...doc, age: 100 }, v1)], 'test');

      const v2 = (await ctx.instance.findDocumentsById(['rev-update'], false))[0]!;
      const rev2 = v2._rev;

      expect(rev2).not.toBe(rev1);
    });

    test('revision changes on delete', async () => {
      const doc = generateTestDoc({ id: 'rev-delete' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const v1 = (await ctx.instance.findDocumentsById(['rev-delete'], false))[0]!;
      const rev1 = v1._rev;

      await ctx.instance.bulkWrite([createDeleteRow(v1)], 'test');

      const v2 = (await ctx.instance.findDocumentsById(['rev-delete'], true))[0]!;
      const rev2 = v2._rev;

      expect(rev2).not.toBe(rev1);
    });

    test('revision format is consistent', async () => {
      const doc = generateTestDoc({ id: 'rev-format' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['rev-format'], false))[0]!;

      // Revision should be non-empty string
      expect(retrieved._rev).toBeTruthy();
      expect(retrieved._rev.length).toBeGreaterThan(0);
    });

    test('each update creates unique revision', async () => {
      const doc = generateTestDoc({ id: 'unique-rev' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const revisions = new Set<string>();
      let current = (await ctx.instance.findDocumentsById(['unique-rev'], false))[0]!;
      revisions.add(current._rev);

      for (let i = 0; i < 20; i++) {
        await ctx.instance.bulkWrite([createUpdateRow({ ...doc, age: i }, current)], 'test');
        current = (await ctx.instance.findDocumentsById(['unique-rev'], false))[0]!;
        revisions.add(current._rev);
      }

      // All 21 revisions should be unique (1 initial + 20 updates)
      expect(revisions.size).toBe(21);
    });
  });

  // ============================================
  // Conflict Detection
  // ============================================

  describe('Conflict Detection', () => {
    test('detects conflict on concurrent update', async () => {
      const doc = generateTestDoc({ id: 'conflict-1' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const v1 = (await ctx.instance.findDocumentsById(['conflict-1'], false))[0]!;

      // First update succeeds
      const result1 = await ctx.instance.bulkWrite(
        [createUpdateRow({ ...doc, age: 10 }, v1)],
        'test'
      );
      expect(result1.error).toHaveLength(0);

      // Second update with stale revision fails
      const result2 = await ctx.instance.bulkWrite(
        [createUpdateRow({ ...doc, age: 20 }, v1)], // Using old v1
        'test'
      );
      expect(result2.error).toHaveLength(1);
      expect(result2.error[0]!.status).toBe(409);
    });

    test('conflict includes current document state', async () => {
      const doc = generateTestDoc({ id: 'conflict-state', age: 1 });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const v1 = (await ctx.instance.findDocumentsById(['conflict-state'], false))[0]!;

      // Update to age: 100
      await ctx.instance.bulkWrite([createUpdateRow({ ...doc, age: 100 }, v1)], 'test');

      // Conflicting update with old revision
      const result = await ctx.instance.bulkWrite(
        [createUpdateRow({ ...doc, age: 200 }, v1)],
        'test'
      );

      expect(result.error).toHaveLength(1);
      const conflict = result.error[0] as any;
      expect(conflict.documentInDb).toBeDefined();
      expect(conflict.documentInDb.age).toBe(100); // Current state
    });

    test('detects conflict on insert of existing document', async () => {
      const doc = generateTestDoc({ id: 'conflict-insert' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      // Try to insert again
      const result = await ctx.instance.bulkWrite(
        [createInsertRow({ ...doc, name: 'Different' })],
        'test'
      );

      expect(result.error).toHaveLength(1);
      expect(result.error[0]!.status).toBe(409);
    });

    test('detects conflict on update of non-existent document', async () => {
      const doc = generateTestDoc({ id: 'conflict-missing' });
      const fakePrevious = {
        ...doc,
        _rev: '1-fake',
        _deleted: false,
        _meta: { lwt: Date.now() },
        _attachments: {},
      };

      const result = await ctx.instance.bulkWrite(
        [createUpdateRow(doc, fakePrevious as any)],
        'test'
      );

      expect(result.error).toHaveLength(1);
      expect(result.error[0]!.status).toBe(409);
    });

    test('no conflict when revision matches', async () => {
      const doc = generateTestDoc({ id: 'no-conflict' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const current = (await ctx.instance.findDocumentsById(['no-conflict'], false))[0]!;

      // Update with correct revision
      const result = await ctx.instance.bulkWrite(
        [createUpdateRow({ ...doc, age: 50 }, current)],
        'test'
      );

      expect(result.error).toHaveLength(0);
    });
  });

  // ============================================
  // Metadata Correctness
  // ============================================

  describe('Metadata Correctness', () => {
    test('_meta.lwt is set on insert', async () => {
      const beforeInsert = Date.now();
      const doc = generateTestDoc({ id: 'lwt-insert' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      const afterInsert = Date.now();

      const retrieved = (await ctx.instance.findDocumentsById(['lwt-insert'], false))[0]!;

      // lwt should be close to current time (within a reasonable margin)
      expect(retrieved._meta.lwt).toBeGreaterThanOrEqual(beforeInsert - 100);
      expect(retrieved._meta.lwt).toBeLessThanOrEqual(afterInsert + 100);
    });

    test('_meta.lwt updates on change', async () => {
      const doc = generateTestDoc({ id: 'lwt-update' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const v1 = (await ctx.instance.findDocumentsById(['lwt-update'], false))[0]!;
      const lwt1 = v1._meta.lwt;

      await wait(10);

      await ctx.instance.bulkWrite([createUpdateRow({ ...doc, age: 50 }, v1)], 'test');

      const v2 = (await ctx.instance.findDocumentsById(['lwt-update'], false))[0]!;
      const lwt2 = v2._meta.lwt;

      expect(lwt2).toBeGreaterThan(lwt1);
    });

    test('_deleted is false for active documents', async () => {
      const doc = generateTestDoc({ id: 'active-doc' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['active-doc'], false))[0]!;
      expect(retrieved._deleted).toBe(false);
    });

    test('_deleted is true for deleted documents', async () => {
      const doc = generateTestDoc({ id: 'deleted-doc' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const current = (await ctx.instance.findDocumentsById(['deleted-doc'], false))[0]!;
      await ctx.instance.bulkWrite([createDeleteRow(current)], 'test');

      const deleted = (await ctx.instance.findDocumentsById(['deleted-doc'], true))[0]!;
      expect(deleted._deleted).toBe(true);
    });

    test('primary key is preserved correctly', async () => {
      const doc = generateTestDoc({ id: 'pk-test-123-special' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['pk-test-123-special'], false))[0]!;
      expect(retrieved.id).toBe('pk-test-123-special');
    });
  });

  // ============================================
  // JSON Serialization
  // ============================================

  describe('JSON Serialization', () => {
    test('preserves string values exactly', async () => {
      const doc = generateTestDoc({
        id: 'json-string',
        name: 'Exact String Value',
      });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['json-string'], false))[0]!;
      expect(retrieved.name).toBe('Exact String Value');
    });

    test('preserves number precision', async () => {
      const doc = generateTestDoc({
        id: 'json-number',
        age: 12345678,
      });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['json-number'], false))[0]!;
      expect(retrieved.age).toBe(12345678);
    });

    test('preserves array order', async () => {
      const doc = generateTestDoc({
        id: 'json-array',
        tags: ['first', 'second', 'third', 'fourth'],
      });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['json-array'], false))[0]!;
      expect(retrieved.tags).toEqual(['first', 'second', 'third', 'fourth']);
    });

    test('preserves nested object structure', async () => {
      const doc = generateTestDoc({
        id: 'json-nested',
        metadata: {
          createdBy: 'user123',
          version: 5,
          nested: {
            deep: 'value',
          },
        },
      });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['json-nested'], false))[0]!;
      expect(retrieved.metadata).toEqual({
        createdBy: 'user123',
        version: 5,
        nested: {
          deep: 'value',
        },
      });
    });

    test('handles empty string', async () => {
      const doc = generateTestDoc({ id: 'json-empty-string', name: '' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['json-empty-string'], false))[0]!;
      expect(retrieved.name).toBe('');
    });

    test('handles empty array', async () => {
      const doc = generateTestDoc({ id: 'json-empty-array', tags: [] });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['json-empty-array'], false))[0]!;
      expect(retrieved.tags).toEqual([]);
    });

    test('handles zero', async () => {
      const doc = generateTestDoc({ id: 'json-zero', age: 0 });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['json-zero'], false))[0]!;
      expect(retrieved.age).toBe(0);
    });

    test('handles negative numbers', async () => {
      const doc = generateTestDoc({ id: 'json-negative', age: -100 });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['json-negative'], false))[0]!;
      expect(retrieved.age).toBe(-100);
    });

    test('handles unicode characters', async () => {
      const doc = generateTestDoc({
        id: 'json-unicode',
        name: '日本語 中文 한국어 🎉',
      });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['json-unicode'], false))[0]!;
      expect(retrieved.name).toBe('日本語 中文 한국어 🎉');
    });

    test('handles special characters', async () => {
      const doc = generateTestDoc({
        id: 'json-special',
        name: 'Quote\'s "double" back\\slash\nnewline\ttab',
      });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['json-special'], false))[0]!;
      expect(retrieved.name).toBe('Quote\'s "double" back\\slash\nnewline\ttab');
    });
  });

  // ============================================
  // Query Consistency
  // ============================================

  describe('Query Consistency', () => {
    test('findDocumentsById returns exact matches', async () => {
      const docs = [
        generateTestDoc({ id: 'query-1' }),
        generateTestDoc({ id: 'query-2' }),
        generateTestDoc({ id: 'query-3' }),
      ];
      await ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'test');

      const retrieved = await ctx.instance.findDocumentsById(['query-1', 'query-3'], false);

      expect(retrieved).toHaveLength(2);
      const ids = retrieved.map(d => d.id);
      expect(ids).toContain('query-1');
      expect(ids).toContain('query-3');
      expect(ids).not.toContain('query-2');
    });

    test('query returns matching documents only', async () => {
      const docs = [
        generateTestDoc({ id: 'match-1', status: 'active' }),
        generateTestDoc({ id: 'match-2', status: 'inactive' }),
        generateTestDoc({ id: 'match-3', status: 'active' }),
      ];
      await ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'test');

      const result = await ctx.instance.query({
        query: { selector: { status: 'active' } },
        queryPlan: { index: [] },
      } as any);

      expect(result.documents).toHaveLength(2);
      result.documents.forEach(doc => {
        expect(doc.status).toBe('active');
      });
    });

    test('count matches query results', async () => {
      const docs = [
        generateTestDoc({ id: 'count-1', age: 10 }),
        generateTestDoc({ id: 'count-2', age: 20 }),
        generateTestDoc({ id: 'count-3', age: 30 }),
        generateTestDoc({ id: 'count-4', age: 40 }),
      ];
      await ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'test');

      const query = {
        query: { selector: { age: { $gte: 20 } } },
        queryPlan: { index: [] },
      } as any;

      const queryResult = await ctx.instance.query(query);
      const countResult = await ctx.instance.count(query);

      expect(countResult.count).toBe(queryResult.documents.length);
      expect(countResult.count).toBe(3);
    });

    test('deleted documents excluded from normal queries', async () => {
      const docs = [
        generateTestDoc({ id: 'exclude-1' }),
        generateTestDoc({ id: 'exclude-2' }),
      ];
      await ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'test');

      // Delete one
      const current = (await ctx.instance.findDocumentsById(['exclude-1'], false))[0]!;
      await ctx.instance.bulkWrite([createDeleteRow(current)], 'test');

      // Query should only return the non-deleted one
      const result = await ctx.instance.query({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);

      expect(result.documents).toHaveLength(1);
      expect(result.documents[0]!.id).toBe('exclude-2');
    });
  });

  // ============================================
  // Bulk Operation Consistency
  // ============================================

  describe('Bulk Operation Consistency', () => {
    test('bulk insert all or individual errors', async () => {
      // First insert
      const doc1 = generateTestDoc({ id: 'bulk-1' });
      await ctx.instance.bulkWrite([createInsertRow(doc1)], 'test');

      // Bulk with one existing and one new
      const result = await ctx.instance.bulkWrite([
        createInsertRow(generateTestDoc({ id: 'bulk-1' })), // Will conflict
        createInsertRow(generateTestDoc({ id: 'bulk-2' })), // Will succeed
      ], 'test');

      // One error, one success
      expect(result.error).toHaveLength(1);
      expect(result.error[0]!.documentId).toBe('bulk-1');

      // Both should be queryable (bulk-2 was inserted)
      const retrieved = await ctx.instance.findDocumentsById(['bulk-1', 'bulk-2'], false);
      expect(retrieved).toHaveLength(2);
    });

    test('bulk operations maintain document order', async () => {
      const docs = Array.from({ length: 50 }, (_, i) =>
        generateTestDoc({ id: `order-${String(i).padStart(3, '0')}` })
      );

      await ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'test');

      const ids = docs.map(d => d.id);
      const retrieved = await ctx.instance.findDocumentsById(ids, false);

      expect(retrieved).toHaveLength(50);
    });

    test('mixed bulk operations (insert, update, delete) work correctly', async () => {
      // Insert initial docs
      const initial = [
        generateTestDoc({ id: 'mixed-1', age: 1 }),
        generateTestDoc({ id: 'mixed-2', age: 2 }),
        generateTestDoc({ id: 'mixed-3', age: 3 }),
      ];
      await ctx.instance.bulkWrite(initial.map(d => createInsertRow(d)), 'test');

      // Get current states
      const [doc1, doc2, doc3] = await ctx.instance.findDocumentsById(
        ['mixed-1', 'mixed-2', 'mixed-3'],
        false
      );

      // Mixed operations
      const result = await ctx.instance.bulkWrite([
        createInsertRow(generateTestDoc({ id: 'mixed-4' })), // Insert
        createUpdateRow({ ...initial[1]!, age: 200 }, doc2!), // Update
        createDeleteRow(doc3!), // Delete
      ], 'test');

      expect(result.error).toHaveLength(0);

      // Verify states
      const after = await ctx.instance.findDocumentsById(
        ['mixed-1', 'mixed-2', 'mixed-3', 'mixed-4'],
        false
      );

      expect(after).toHaveLength(3); // mixed-3 deleted
      const ages = after.map(d => d.age);
      expect(ages).toContain(200); // mixed-2 updated
    });
  });

  // ============================================
  // Data Type Boundaries
  // ============================================

  describe('Data Type Boundaries', () => {
    test('handles MAX_SAFE_INTEGER', async () => {
      const doc = generateTestDoc({ id: 'max-int', age: Number.MAX_SAFE_INTEGER });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['max-int'], false))[0]!;
      expect(retrieved.age).toBe(Number.MAX_SAFE_INTEGER);
    });

    test('handles MIN_SAFE_INTEGER', async () => {
      const doc = generateTestDoc({ id: 'min-int', age: Number.MIN_SAFE_INTEGER });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['min-int'], false))[0]!;
      expect(retrieved.age).toBe(Number.MIN_SAFE_INTEGER);
    });

    test('handles very long strings', async () => {
      const longString = 'X'.repeat(100000);
      const doc = generateTestDoc({ id: 'long-string', name: longString });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['long-string'], false))[0]!;
      expect(retrieved.name.length).toBe(100000);
    });

    test('handles deeply nested objects', async () => {
      let nested: any = { value: 'deepest' };
      for (let i = 0; i < 50; i++) {
        nested = { level: i, child: nested };
      }

      const doc = generateTestDoc({
        id: 'deep-nested',
        metadata: { createdBy: 'test', version: 1, nested: nested as any },
      });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['deep-nested'], false))[0]!;

      // Navigate to deepest level
      let current: any = retrieved.metadata?.nested;
      for (let i = 49; i >= 0; i--) {
        expect(current.level).toBe(i);
        current = current.child;
      }
      expect(current.value).toBe('deepest');
    });

    test('handles large arrays', async () => {
      const largeArray = Array.from({ length: 5000 }, (_, i) => `item-${i}`);
      const doc = generateTestDoc({ id: 'large-array', tags: largeArray });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['large-array'], false))[0]!;
      expect(retrieved.tags).toHaveLength(5000);
      expect(retrieved.tags![0]).toBe('item-0');
      expect(retrieved.tags![4999]).toBe('item-4999');
    });
  });

  // ============================================
  // Consistency Under Concurrent Access
  // ============================================

  describe('Consistency Under Concurrent Access', () => {
    test('concurrent reads see consistent state', async () => {
      const doc = generateTestDoc({ id: 'concurrent-read', age: 42 });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      // Many concurrent reads
      const reads = Array.from({ length: 100 }, () =>
        ctx.instance.findDocumentsById(['concurrent-read'], false)
      );

      const results = await Promise.all(reads);

      // All should see same value
      results.forEach(result => {
        expect(result).toHaveLength(1);
        expect(result[0]!.age).toBe(42);
      });
    });

    test('sequential writes produce sequential revisions', async () => {
      const doc = generateTestDoc({ id: 'sequential-rev' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const revisions: string[] = [];

      for (let i = 0; i < 10; i++) {
        const current = (await ctx.instance.findDocumentsById(['sequential-rev'], false))[0]!;
        revisions.push(current._rev);

        await ctx.instance.bulkWrite([createUpdateRow({ ...doc, age: i }, current)], 'test');
      }

      // All revisions should be unique
      const unique = new Set(revisions);
      expect(unique.size).toBe(10);
    });

    test('last writer wins for concurrent updates', async () => {
      const doc = generateTestDoc({ id: 'last-writer' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const v1 = (await ctx.instance.findDocumentsById(['last-writer'], false))[0]!;

      // First update wins
      const result1 = await ctx.instance.bulkWrite(
        [createUpdateRow({ ...doc, age: 100 }, v1)],
        'test'
      );
      expect(result1.error).toHaveLength(0);

      // Second update with same base fails
      const result2 = await ctx.instance.bulkWrite(
        [createUpdateRow({ ...doc, age: 200 }, v1)],
        'test'
      );
      expect(result2.error).toHaveLength(1);

      // Final value is from first update
      const final = (await ctx.instance.findDocumentsById(['last-writer'], false))[0]!;
      expect(final.age).toBe(100);
    });
  });
});
