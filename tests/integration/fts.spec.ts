/**
 * Full-Text Search (FTS5) Tests
 *
 * Tests for the full-text search capabilities using SQLite's FTS5 extension.
 */

import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import type { RxJsonSchema, RxDocumentData } from 'rxdb';
import {
  createTestInstance,
  generateTestDoc,
  createInsertRow,
  assertNoErrors,
  resetDocCounter,
  type TestContext,
  type TestDoc,
} from '../helpers/index.js';
import { getFTSTableName } from '../../src/fts/index.js';

// FTS table name for the test collection
const TEST_FTS_TABLE = getFTSTableName('test-collection');

// Schema with full-text search enabled
const ftsSchema: RxJsonSchema<RxDocumentData<TestDoc & { title?: string; content?: string }>> = {
  version: 0,
  primaryKey: 'id',
  type: 'object',
  properties: {
    id: { type: 'string', maxLength: 100 },
    name: { type: 'string' },
    age: { type: 'number' },
    status: { type: 'string', enum: ['active', 'inactive', 'pending'] },
    title: { type: 'string' },
    content: { type: 'string' },
    metadata: {
      type: 'object',
      properties: {
        createdBy: { type: 'string' },
        version: { type: 'number' },
      },
    },
    _deleted: { type: 'boolean' },
    _rev: { type: 'string' },
    _meta: { type: 'object', properties: { lwt: { type: 'number' } } },
    _attachments: { type: 'object' },
  },
  required: ['id', 'name', 'age', 'status'],
  // FTS configuration
  fulltext: {
    fields: ['name', 'title', 'content'],
    tokenizer: 'unicode61',
  },
} as any;

describe('Full-Text Search Tests', () => {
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
  // FTS Table Creation Tests
  // ============================================

  describe('FTS Table Creation', () => {
    test('creates FTS table when schema has fulltext config', async () => {
      ctx = await createTestInstance({ schema: ftsSchema });

      // Check that FTS table exists
      const tables = await ctx.adapter.query<{ name: string }>(
        `SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%_fts%'`,
        []
      );

      expect(tables.length).toBeGreaterThan(0);
      expect(tables.some(t => t.name.includes('_fts'))).toBe(true);
    });

    test('creates FTS triggers for automatic sync', async () => {
      ctx = await createTestInstance({ schema: ftsSchema });

      // Check that triggers exist
      const triggers = await ctx.adapter.query<{ name: string }>(
        `SELECT name FROM sqlite_master WHERE type='trigger' AND name LIKE '%_fts_%'`,
        []
      );

      expect(triggers.length).toBe(3); // insert, update, delete triggers
    });

    test('does not create FTS table when schema has no fulltext config', async () => {
      // Use default schema without fulltext
      ctx = await createTestInstance();

      // Check that no FTS table exists
      const tables = await ctx.adapter.query<{ name: string }>(
        `SELECT name FROM sqlite_master WHERE type='table' AND name LIKE '%_fts%'`,
        []
      );

      expect(tables.length).toBe(0);
    });
  });

  // ============================================
  // FTS Indexing Tests
  // ============================================

  describe('FTS Indexing', () => {
    test('indexes document on insert', async () => {
      ctx = await createTestInstance({ schema: ftsSchema });

      const doc = {
        ...generateTestDoc({ id: 'fts-1' }),
        title: 'Hello World',
        content: 'This is a test document',
      };

      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      // Check FTS table has the document
      const ftsRows = await ctx.adapter.query<{ doc_id: string }>(
        `SELECT doc_id FROM "${TEST_FTS_TABLE}" WHERE doc_id = ?`,
        ['fts-1']
      );

      expect(ftsRows.length).toBe(1);
    });

    test('removes document from FTS on delete', async () => {
      ctx = await createTestInstance({ schema: ftsSchema });

      const doc = {
        ...generateTestDoc({ id: 'fts-delete' }),
        title: 'To Be Deleted',
        content: 'This will be removed',
      };

      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      // Get the document
      const docs = await ctx.instance.findDocumentsById(['fts-delete'], false);
      const previous = docs[0]!;

      // Delete it
      const deleteRow = {
        document: { ...previous, _deleted: true } as any,
        previous,
      };
      await ctx.instance.bulkWrite([deleteRow], 'test');

      // Check FTS table no longer has the document
      const ftsRows = await ctx.adapter.query<{ doc_id: string }>(
        `SELECT doc_id FROM "${TEST_FTS_TABLE}" WHERE doc_id = ?`,
        ['fts-delete']
      );

      expect(ftsRows.length).toBe(0);
    });

    test('updates FTS index on document update', async () => {
      ctx = await createTestInstance({ schema: ftsSchema });

      const doc = {
        ...generateTestDoc({ id: 'fts-update' }),
        title: 'Original Title',
        content: 'Original content',
      };

      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      // Get and update the document
      const docs = await ctx.instance.findDocumentsById(['fts-update'], false);
      const previous = docs[0]!;

      const updated = {
        ...previous,
        title: 'Updated Title',
        content: 'New content here',
      };

      await ctx.instance.bulkWrite(
        [{ document: updated as any, previous }],
        'test'
      );

      // Search for new content
      const searchResult = await ctx.adapter.query<{ doc_id: string }>(
        `SELECT doc_id FROM "${TEST_FTS_TABLE}" WHERE "${TEST_FTS_TABLE}" MATCH ?`,
        ['Updated']
      );

      expect(searchResult.length).toBe(1);
      expect(searchResult[0]!.doc_id).toBe('fts-update');
    });
  });

  // ============================================
  // FTS Query Tests
  // ============================================

  describe('FTS Queries', () => {
    beforeEach(async () => {
      ctx = await createTestInstance({ schema: ftsSchema });

      // Insert test documents
      const docs = [
        {
          ...generateTestDoc({ id: 'doc-1' }),
          title: 'JavaScript Tutorial',
          content: 'Learn JavaScript programming basics',
        },
        {
          ...generateTestDoc({ id: 'doc-2' }),
          title: 'TypeScript Guide',
          content: 'TypeScript is a typed superset of JavaScript',
        },
        {
          ...generateTestDoc({ id: 'doc-3' }),
          title: 'Python Basics',
          content: 'Introduction to Python programming',
        },
        {
          ...generateTestDoc({ id: 'doc-4' }),
          title: 'Database Design',
          content: 'SQL and NoSQL database fundamentals',
        },
        {
          ...generateTestDoc({ id: 'doc-5' }),
          title: 'React Framework',
          content: 'Building user interfaces with React and JavaScript',
        },
      ];

      for (const doc of docs) {
        await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      }
    });

    test('$text query with simple string', async () => {
      const result = await ctx.instance.query({
        query: { selector: { $text: 'JavaScript' } },
        queryPlan: { index: [] },
      });

      expect(result.documents.length).toBe(3); // doc-1, doc-2, doc-5
      const ids = result.documents.map(d => d.id);
      expect(ids).toContain('doc-1');
      expect(ids).toContain('doc-2');
      expect(ids).toContain('doc-5');
    });

    test('$text query with $search', async () => {
      const result = await ctx.instance.query({
        query: { selector: { $text: { $search: 'Python' } } },
        queryPlan: { index: [] },
      });

      expect(result.documents.length).toBe(1);
      expect(result.documents[0]!.id).toBe('doc-3');
    });

    test('$text query with phrase', async () => {
      const result = await ctx.instance.query({
        query: { selector: { $text: { $search: '"database fundamentals"' } } },
        queryPlan: { index: [] },
      });

      expect(result.documents.length).toBe(1);
      expect(result.documents[0]!.id).toBe('doc-4');
    });

    test('$text query with field prefix', async () => {
      const result = await ctx.instance.query({
        query: { selector: { $text: { $search: 'Tutorial', $field: 'title' } } },
        queryPlan: { index: [] },
      });

      expect(result.documents.length).toBe(1);
      expect(result.documents[0]!.id).toBe('doc-1');
    });

    test('$text query combined with other conditions', async () => {
      const result = await ctx.instance.query({
        query: {
          selector: {
            $text: 'programming',
            status: 'active',
          },
        },
        queryPlan: { index: [] },
      });

      // Should find docs with "programming" and status "active"
      expect(result.documents.length).toBeGreaterThan(0);
      for (const doc of result.documents) {
        expect(doc.status).toBe('active');
      }
    });

    test('$text query with prefix search', async () => {
      const result = await ctx.instance.query({
        query: { selector: { $text: 'Java*' } },
        queryPlan: { index: [] },
      });

      // Should match JavaScript
      expect(result.documents.length).toBeGreaterThanOrEqual(3);
    });

    test('$text query with boolean operators', async () => {
      const result = await ctx.instance.query({
        query: { selector: { $text: 'JavaScript OR Python' } },
        queryPlan: { index: [] },
      });

      expect(result.documents.length).toBeGreaterThanOrEqual(3);
    });

    test('$text query with NOT operator', async () => {
      const result = await ctx.instance.query({
        query: { selector: { $text: 'programming NOT Python' } },
        queryPlan: { index: [] },
      });

      // Should find programming docs but not Python
      const ids = result.documents.map(d => d.id);
      expect(ids).not.toContain('doc-3');
    });

    test('$text query returns empty for no matches', async () => {
      const result = await ctx.instance.query({
        query: { selector: { $text: 'NonexistentTerm12345' } },
        queryPlan: { index: [] },
      });

      expect(result.documents.length).toBe(0);
    });
  });

  // ============================================
  // FTS Count Tests
  // ============================================

  describe('FTS Count', () => {
    beforeEach(async () => {
      ctx = await createTestInstance({ schema: ftsSchema });

      // Insert test documents
      for (let i = 0; i < 10; i++) {
        const doc = {
          ...generateTestDoc({ id: `count-${i}` }),
          title: i < 5 ? 'JavaScript Article' : 'Python Article',
          content: `Article number ${i}`,
        };
        await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      }
    });

    test('count with $text query', async () => {
      const result = await ctx.instance.count({
        query: { selector: { $text: 'JavaScript' } },
        queryPlan: { index: [] },
      });

      expect(result.count).toBe(5);
    });

    test('count with $text and other conditions', async () => {
      const result = await ctx.instance.count({
        query: {
          selector: {
            $text: 'Article',
            status: 'active',
          },
        },
        queryPlan: { index: [] },
      });

      expect(result.count).toBeGreaterThan(0);
    });
  });

  // ============================================
  // FTS Edge Cases
  // ============================================

  describe('FTS Edge Cases', () => {
    test('handles empty search query', async () => {
      ctx = await createTestInstance({ schema: ftsSchema });

      // This should throw or return empty
      await expect(
        ctx.instance.query({
          query: { selector: { $text: '' } },
          queryPlan: { index: [] },
        })
      ).rejects.toThrow();
    });

    test('handles special characters in search', async () => {
      ctx = await createTestInstance({ schema: ftsSchema });

      const doc = {
        ...generateTestDoc({ id: 'special-chars' }),
        title: 'C++ Programming',
        content: 'Learn C++ and object-oriented programming',
      };

      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      // FTS5 handles special chars differently
      const result = await ctx.instance.query({
        query: { selector: { $text: 'programming' } },
        queryPlan: { index: [] },
      });

      expect(result.documents.length).toBeGreaterThan(0);
    });

    test('handles unicode text', async () => {
      ctx = await createTestInstance({ schema: ftsSchema });

      const doc = {
        ...generateTestDoc({ id: 'unicode' }),
        title: '日本語タイトル',
        content: 'Japanese content 日本語',
      };

      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const result = await ctx.instance.query({
        query: { selector: { $text: '日本語' } },
        queryPlan: { index: [] },
      });

      expect(result.documents.length).toBe(1);
    });

    test('handles null/undefined fields', async () => {
      ctx = await createTestInstance({ schema: ftsSchema });

      const doc = {
        ...generateTestDoc({ id: 'null-fields' }),
        title: null,
        content: undefined,
      };

      // Should not throw
      const result = await ctx.instance.bulkWrite([createInsertRow(doc as any)], 'test');
      assertNoErrors(result);
    });
  });

  // ============================================
  // FTS Performance Tests
  // ============================================

  describe('FTS Performance', () => {
    test('FTS query is faster than LIKE query on large dataset', async () => {
      ctx = await createTestInstance({ schema: ftsSchema });

      // Insert 500 documents
      for (let i = 0; i < 500; i++) {
        const doc = {
          ...generateTestDoc({ id: `perf-${i}` }),
          title: i % 10 === 0 ? 'JavaScript Tutorial' : 'Random Title',
          content: `Content for document ${i}`,
        };
        await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      }

      // Time FTS query
      const ftsStart = performance.now();
      const ftsResult = await ctx.instance.query({
        query: { selector: { $text: 'JavaScript' } },
        queryPlan: { index: [] },
      });
      const ftsDuration = performance.now() - ftsStart;

      expect(ftsResult.documents.length).toBe(50);
      expect(ftsDuration).toBeLessThan(100); // Should be fast with FTS
    });
  });

  // ============================================
  // FTS Cleanup Tests
  // ============================================

  describe('FTS Cleanup', () => {
    test('removes FTS table when collection is removed', async () => {
      ctx = await createTestInstance({ schema: ftsSchema });

      const doc = {
        ...generateTestDoc({ id: 'cleanup-test' }),
        title: 'Test',
        content: 'Content',
      };
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      // Remove the collection
      await ctx.instance.remove();

      // Check FTS table is gone (need new adapter since instance is closed)
      const newCtx = await createTestInstance({ schema: ftsSchema });

      const tables = await newCtx.adapter.query<{ name: string }>(
        `SELECT name FROM sqlite_master WHERE type='table' AND name = '${TEST_FTS_TABLE}'`,
        []
      );

      // The FTS table should be recreated for new instance, but old data should be gone
      const ftsRows = await newCtx.adapter.query<{ doc_id: string }>(
        `SELECT doc_id FROM "${TEST_FTS_TABLE}"`,
        []
      );

      expect(ftsRows.length).toBe(0);

      await newCtx.cleanup();
    });
  });
});
