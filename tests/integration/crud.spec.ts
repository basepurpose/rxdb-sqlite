/**
 * CRUD Integration Tests
 *
 * These tests verify that basic Create, Read, Update, Delete operations
 * work correctly with actual data persistence.
 */

import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import type { RxDocumentData } from 'rxdb';
import {
  createTestInstance,
  generateTestDoc,
  generateTestDocs,
  createInsertRow,
  createUpdateRow,
  createDeleteRow,
  assertNoErrors,
  assertDocumentsMatch,
  resetDocCounter,
  type TestContext,
  type TestDoc,
} from '../helpers/index.js';

describe('CRUD Integration Tests', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    resetDocCounter();
    ctx = await createTestInstance();
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  // ============================================
  // CREATE (Insert) Tests
  // ============================================

  describe('Create (Insert)', () => {
    test('inserts a single document successfully', async () => {
      const doc = generateTestDoc({ id: 'test-1', name: 'Alice', age: 30 });
      const result = await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      assertNoErrors(result);

      // Verify document is retrievable
      const retrieved = await ctx.instance.findDocumentsById(['test-1'], false);
      expect(retrieved).toHaveLength(1);
      assertDocumentsMatch(retrieved[0]!, doc);
    });

    test('inserts multiple documents in a single bulkWrite', async () => {
      const docs = generateTestDocs(10);
      const rows = docs.map((d) => createInsertRow(d));

      const result = await ctx.instance.bulkWrite(rows, 'test');
      assertNoErrors(result);

      // Verify all documents are retrievable
      const ids = docs.map((d) => d.id);
      const retrieved = await ctx.instance.findDocumentsById(ids, false);
      expect(retrieved).toHaveLength(10);
    });

    test('inserts 100 documents in bulk', async () => {
      const docs = generateTestDocs(100);
      const rows = docs.map((d) => createInsertRow(d));

      const result = await ctx.instance.bulkWrite(rows, 'test');
      assertNoErrors(result);

      // Verify count
      const ids = docs.map((d) => d.id);
      const retrieved = await ctx.instance.findDocumentsById(ids, false);
      expect(retrieved).toHaveLength(100);
    });

    test('generates revision on insert', async () => {
      const doc = generateTestDoc({ id: 'rev-test' });
      const result = await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      assertNoErrors(result);

      const retrieved = await ctx.instance.findDocumentsById(['rev-test'], false);
      expect(retrieved).toHaveLength(1);
      expect(retrieved[0]!._rev).toBeTruthy();
      expect(typeof retrieved[0]!._rev).toBe('string');
      expect(retrieved[0]!._rev.length).toBeGreaterThan(0);
    });

    test('sets _meta.lwt (last write time) on insert', async () => {
      const beforeInsert = Date.now();
      const doc = generateTestDoc({ id: 'lwt-test' });
      const result = await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      const afterInsert = Date.now();

      assertNoErrors(result);

      const retrieved = await ctx.instance.findDocumentsById(['lwt-test'], false);
      expect(retrieved).toHaveLength(1);
      expect(retrieved[0]!._meta.lwt).toBeGreaterThanOrEqual(beforeInsert);
      expect(retrieved[0]!._meta.lwt).toBeLessThanOrEqual(afterInsert + 1);
    });

    test('handles empty bulkWrite', async () => {
      const result = await ctx.instance.bulkWrite([], 'test');
      expect(result.error).toHaveLength(0);
    });

    test('preserves all document fields on insert', async () => {
      const doc = generateTestDoc({
        id: 'full-doc',
        name: 'Full Test',
        age: 42,
        status: 'pending',
        email: 'test@example.com',
        tags: ['tag1', 'tag2', 'tag3'],
        metadata: {
          createdBy: 'system',
          version: 5,
          nested: {
            deep: 'nested-value',
          },
        },
      });

      const result = await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      assertNoErrors(result);

      const retrieved = await ctx.instance.findDocumentsById(['full-doc'], false);
      expect(retrieved).toHaveLength(1);

      const r = retrieved[0]!;
      expect(r.id).toBe('full-doc');
      expect(r.name).toBe('Full Test');
      expect(r.age).toBe(42);
      expect(r.status).toBe('pending');
      expect(r.email).toBe('test@example.com');
      expect(r.tags).toEqual(['tag1', 'tag2', 'tag3']);
      expect(r.metadata).toEqual({
        createdBy: 'system',
        version: 5,
        nested: {
          deep: 'nested-value',
        },
      });
    });
  });

  // ============================================
  // READ (Query) Tests
  // ============================================

  describe('Read (Query)', () => {
    beforeEach(async () => {
      // Insert test data
      const docs = [
        generateTestDoc({ id: 'read-1', name: 'Alice', age: 30, status: 'active' }),
        generateTestDoc({ id: 'read-2', name: 'Bob', age: 25, status: 'inactive' }),
        generateTestDoc({ id: 'read-3', name: 'Charlie', age: 35, status: 'active' }),
        generateTestDoc({ id: 'read-4', name: 'Diana', age: 28, status: 'pending' }),
        generateTestDoc({ id: 'read-5', name: 'Eve', age: 30, status: 'active' }),
      ];
      const rows = docs.map((d) => createInsertRow(d));
      await ctx.instance.bulkWrite(rows, 'setup');
    });

    test('findDocumentsById returns correct document', async () => {
      const docs = await ctx.instance.findDocumentsById(['read-1'], false);
      expect(docs).toHaveLength(1);
      expect(docs[0]!.id).toBe('read-1');
      expect(docs[0]!.name).toBe('Alice');
    });

    test('findDocumentsById returns multiple documents', async () => {
      const docs = await ctx.instance.findDocumentsById(['read-1', 'read-3', 'read-5'], false);
      expect(docs).toHaveLength(3);

      const names = docs.map((d) => d.name).sort();
      expect(names).toEqual(['Alice', 'Charlie', 'Eve']);
    });

    test('findDocumentsById returns empty array for non-existent ids', async () => {
      const docs = await ctx.instance.findDocumentsById(['non-existent'], false);
      expect(docs).toHaveLength(0);
    });

    test('findDocumentsById handles empty array', async () => {
      const docs = await ctx.instance.findDocumentsById([], false);
      expect(docs).toHaveLength(0);
    });

    test('query returns all documents when selector is empty', async () => {
      const result = await ctx.instance.query({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);

      expect(result.documents).toHaveLength(5);
    });

    test('query filters by equality', async () => {
      const result = await ctx.instance.query({
        query: { selector: { status: 'active' } },
        queryPlan: { index: [] },
      } as any);

      expect(result.documents).toHaveLength(3);
      result.documents.forEach((doc) => {
        expect(doc.status).toBe('active');
      });
    });

    test('count returns correct total', async () => {
      const result = await ctx.instance.count({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);

      expect(result.count).toBe(5);
    });

    test('count with filter returns correct count', async () => {
      const result = await ctx.instance.count({
        query: { selector: { status: 'active' } },
        queryPlan: { index: [] },
      } as any);

      expect(result.count).toBe(3);
    });
  });

  // ============================================
  // UPDATE Tests
  // ============================================

  describe('Update', () => {
    let insertedDoc: RxDocumentData<TestDoc>;

    beforeEach(async () => {
      const doc = generateTestDoc({ id: 'update-test', name: 'Original', age: 25 });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'setup');

      const retrieved = await ctx.instance.findDocumentsById(['update-test'], false);
      insertedDoc = retrieved[0]!;
    });

    test('updates a document successfully', async () => {
      const updatedDoc = { ...insertedDoc, name: 'Updated', age: 30 };
      delete (updatedDoc as any)._rev;
      delete (updatedDoc as any)._meta;

      const result = await ctx.instance.bulkWrite(
        [createUpdateRow(updatedDoc as TestDoc, insertedDoc)],
        'test'
      );
      assertNoErrors(result);

      const retrieved = await ctx.instance.findDocumentsById(['update-test'], false);
      expect(retrieved).toHaveLength(1);
      expect(retrieved[0]!.name).toBe('Updated');
      expect(retrieved[0]!.age).toBe(30);
    });

    test('update changes revision', async () => {
      const originalRev = insertedDoc._rev;

      const updatedDoc = { ...insertedDoc, name: 'Changed' };
      delete (updatedDoc as any)._rev;
      delete (updatedDoc as any)._meta;

      await ctx.instance.bulkWrite(
        [createUpdateRow(updatedDoc as TestDoc, insertedDoc)],
        'test'
      );

      const retrieved = await ctx.instance.findDocumentsById(['update-test'], false);
      expect(retrieved[0]!._rev).not.toBe(originalRev);
    });

    test('update changes lwt', async () => {
      const originalLwt = insertedDoc._meta.lwt;

      // Wait a bit to ensure time difference
      await new Promise((r) => setTimeout(r, 5));

      const updatedDoc = { ...insertedDoc, name: 'Changed' };
      delete (updatedDoc as any)._rev;
      delete (updatedDoc as any)._meta;

      await ctx.instance.bulkWrite(
        [createUpdateRow(updatedDoc as TestDoc, insertedDoc)],
        'test'
      );

      const retrieved = await ctx.instance.findDocumentsById(['update-test'], false);
      expect(retrieved[0]!._meta.lwt).toBeGreaterThan(originalLwt);
    });

    test('multiple sequential updates work correctly', async () => {
      let currentDoc = insertedDoc;

      for (let i = 1; i <= 5; i++) {
        const updatedDoc = { ...currentDoc, name: `Update ${i}`, age: 25 + i };
        delete (updatedDoc as any)._rev;
        delete (updatedDoc as any)._meta;

        await ctx.instance.bulkWrite(
          [createUpdateRow(updatedDoc as TestDoc, currentDoc)],
          'test'
        );

        const retrieved = await ctx.instance.findDocumentsById(['update-test'], false);
        currentDoc = retrieved[0]!;
        expect(currentDoc.name).toBe(`Update ${i}`);
        expect(currentDoc.age).toBe(25 + i);
      }

      // Final verification
      const final = await ctx.instance.findDocumentsById(['update-test'], false);
      expect(final[0]!.name).toBe('Update 5');
      expect(final[0]!.age).toBe(30);
    });

    test('can update nested fields', async () => {
      // Insert doc with metadata
      const docWithMeta = generateTestDoc({
        id: 'nested-update',
        metadata: { createdBy: 'user1', version: 1 },
      });
      await ctx.instance.bulkWrite([createInsertRow(docWithMeta)], 'setup');

      const retrieved = await ctx.instance.findDocumentsById(['nested-update'], false);
      const original = retrieved[0]!;

      // Update nested field
      const updated = {
        ...original,
        metadata: { ...original.metadata, version: 2, createdBy: 'user2' },
      };
      delete (updated as any)._rev;
      delete (updated as any)._meta;

      await ctx.instance.bulkWrite(
        [createUpdateRow(updated as TestDoc, original)],
        'test'
      );

      const final = await ctx.instance.findDocumentsById(['nested-update'], false);
      expect(final[0]!.metadata?.version).toBe(2);
      expect(final[0]!.metadata?.createdBy).toBe('user2');
    });
  });

  // ============================================
  // DELETE Tests
  // ============================================

  describe('Delete', () => {
    let insertedDoc: RxDocumentData<TestDoc>;

    beforeEach(async () => {
      const doc = generateTestDoc({ id: 'delete-test', name: 'ToBeDeleted' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'setup');

      const retrieved = await ctx.instance.findDocumentsById(['delete-test'], false);
      insertedDoc = retrieved[0]!;
    });

    test('soft deletes a document', async () => {
      const result = await ctx.instance.bulkWrite([createDeleteRow(insertedDoc)], 'test');
      assertNoErrors(result);

      // Document should not be returned without withDeleted
      const notDeleted = await ctx.instance.findDocumentsById(['delete-test'], false);
      expect(notDeleted).toHaveLength(0);

      // Document should be returned with withDeleted
      const withDeleted = await ctx.instance.findDocumentsById(['delete-test'], true);
      expect(withDeleted).toHaveLength(1);
      expect(withDeleted[0]!._deleted).toBe(true);
    });

    test('deleted document not included in query results', async () => {
      await ctx.instance.bulkWrite([createDeleteRow(insertedDoc)], 'test');

      const result = await ctx.instance.query({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);

      const deletedDoc = result.documents.find((d) => d.id === 'delete-test');
      expect(deletedDoc).toBeUndefined();
    });

    test('deleted document not included in count', async () => {
      // Insert another doc
      const anotherDoc = generateTestDoc({ id: 'count-test' });
      await ctx.instance.bulkWrite([createInsertRow(anotherDoc)], 'setup');

      const countBefore = await ctx.instance.count({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);

      // Delete one
      await ctx.instance.bulkWrite([createDeleteRow(insertedDoc)], 'test');

      const countAfter = await ctx.instance.count({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);

      expect(countAfter.count).toBe(countBefore.count - 1);
    });

    test('can delete multiple documents', async () => {
      // Insert more docs
      const docs = generateTestDocs(5);
      const rows = docs.map((d) => createInsertRow(d));
      await ctx.instance.bulkWrite(rows, 'setup');

      // Get all docs
      const allDocs = await ctx.instance.findDocumentsById(
        ['delete-test', ...docs.map((d) => d.id)],
        false
      );

      // Delete all
      const deleteRows = allDocs.map((d) => createDeleteRow(d));
      const result = await ctx.instance.bulkWrite(deleteRows, 'test');
      assertNoErrors(result);

      // Verify all deleted
      const remaining = await ctx.instance.findDocumentsById(
        ['delete-test', ...docs.map((d) => d.id)],
        false
      );
      expect(remaining).toHaveLength(0);
    });

    test('cleanup removes old deleted documents', async () => {
      // Delete the document
      await ctx.instance.bulkWrite([createDeleteRow(insertedDoc)], 'test');

      // Verify it exists with withDeleted
      const beforeCleanup = await ctx.instance.findDocumentsById(['delete-test'], true);
      expect(beforeCleanup).toHaveLength(1);

      // Cleanup with 0 minimumDeletedTime (immediate cleanup)
      await ctx.instance.cleanup(0);

      // Verify it's gone even with withDeleted
      const afterCleanup = await ctx.instance.findDocumentsById(['delete-test'], true);
      expect(afterCleanup).toHaveLength(0);
    });
  });

  // ============================================
  // Full Lifecycle Tests
  // ============================================

  describe('Full Lifecycle', () => {
    test('insert -> read -> update -> read -> delete -> verify', async () => {
      // 1. Insert
      const doc = generateTestDoc({ id: 'lifecycle-1', name: 'Initial', age: 20 });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'insert');

      // 2. Read and verify
      let retrieved = await ctx.instance.findDocumentsById(['lifecycle-1'], false);
      expect(retrieved).toHaveLength(1);
      expect(retrieved[0]!.name).toBe('Initial');

      // 3. Update
      const updatedDoc = { ...retrieved[0]!, name: 'Updated', age: 25 };
      delete (updatedDoc as any)._rev;
      delete (updatedDoc as any)._meta;
      await ctx.instance.bulkWrite(
        [createUpdateRow(updatedDoc as TestDoc, retrieved[0]!)],
        'update'
      );

      // 4. Read and verify update
      retrieved = await ctx.instance.findDocumentsById(['lifecycle-1'], false);
      expect(retrieved).toHaveLength(1);
      expect(retrieved[0]!.name).toBe('Updated');
      expect(retrieved[0]!.age).toBe(25);

      // 5. Delete
      await ctx.instance.bulkWrite([createDeleteRow(retrieved[0]!)], 'delete');

      // 6. Verify deleted
      const afterDelete = await ctx.instance.findDocumentsById(['lifecycle-1'], false);
      expect(afterDelete).toHaveLength(0);

      const withDeleted = await ctx.instance.findDocumentsById(['lifecycle-1'], true);
      expect(withDeleted).toHaveLength(1);
      expect(withDeleted[0]!._deleted).toBe(true);
    });

    test('handles interleaved operations on multiple documents', async () => {
      // Insert doc1
      const doc1 = generateTestDoc({ id: 'interleave-1', name: 'Doc1', status: 'active' });
      await ctx.instance.bulkWrite([createInsertRow(doc1)], 'insert1');

      // Insert doc2
      const doc2 = generateTestDoc({ id: 'interleave-2', name: 'Doc2', status: 'pending' });
      await ctx.instance.bulkWrite([createInsertRow(doc2)], 'insert2');

      // Update doc1
      const retrieved1 = await ctx.instance.findDocumentsById(['interleave-1'], false);
      const updated1 = { ...retrieved1[0]!, status: 'inactive' as const };
      delete (updated1 as any)._rev;
      delete (updated1 as any)._meta;
      await ctx.instance.bulkWrite(
        [createUpdateRow(updated1 as TestDoc, retrieved1[0]!)],
        'update1'
      );

      // Insert doc3
      const doc3 = generateTestDoc({ id: 'interleave-3', name: 'Doc3', status: 'active' });
      await ctx.instance.bulkWrite([createInsertRow(doc3)], 'insert3');

      // Delete doc2
      const retrieved2 = await ctx.instance.findDocumentsById(['interleave-2'], false);
      await ctx.instance.bulkWrite([createDeleteRow(retrieved2[0]!)], 'delete2');

      // Verify final state
      const allDocs = await ctx.instance.findDocumentsById(
        ['interleave-1', 'interleave-2', 'interleave-3'],
        false
      );
      expect(allDocs).toHaveLength(2); // doc2 was deleted

      const doc1Final = allDocs.find((d) => d.id === 'interleave-1');
      const doc3Final = allDocs.find((d) => d.id === 'interleave-3');

      expect(doc1Final?.status).toBe('inactive');
      expect(doc3Final?.status).toBe('active');
    });
  });
});
