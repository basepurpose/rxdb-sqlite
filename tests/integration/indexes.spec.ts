/**
 * Index Tests
 *
 * Tests to verify that indexes are created correctly from schema definitions
 * and that queries can utilize them properly.
 */

import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import type { RxJsonSchema, RxDocumentData } from 'rxdb';
import {
  createTestInstance,
  generateTestDoc,
  createInsertRow,
  assertNoErrors,
  resetDocCounter,
  testQuery,
  type TestContext,
  type TestDoc,
} from '../helpers/index.js';

describe('Index Tests', () => {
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
  // Index Creation Tests
  // ============================================

  describe('Index Creation', () => {
    test('creates indexes from schema definition', async () => {
      ctx = await createTestInstance();

      // Check that indexes exist
      const indexes = await ctx.adapter.query<{ name: string }>(
        `SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='test-collection-0'`,
        []
      );

      const indexNames = indexes.map((i) => i.name);

      // Should have internal indexes
      expect(indexNames.some((n) => n.includes('deleted'))).toBe(true);
      expect(indexNames.some((n) => n.includes('lwt'))).toBe(true);

      // Should have schema-defined indexes (status, age, and compound)
      expect(indexNames.some((n) => n.includes('idx_test-collection-0_0'))).toBe(true);
      expect(indexNames.some((n) => n.includes('idx_test-collection-0_1'))).toBe(true);
      expect(indexNames.some((n) => n.includes('idx_test-collection-0_2'))).toBe(true);
    });

    test('creates compound indexes correctly', async () => {
      ctx = await createTestInstance();

      // Get index info for compound index
      const indexInfo = await ctx.adapter.query<{ sql: string }>(
        `SELECT sql FROM sqlite_master WHERE type='index' AND name LIKE '%idx_test-collection-0_2%'`,
        []
      );

      expect(indexInfo.length).toBe(1);
      // Compound index on [status, age]
      const sql = indexInfo[0]!.sql;
      expect(sql).toContain('status');
      expect(sql).toContain('age');
    });

    test('creates single-field indexes correctly', async () => {
      ctx = await createTestInstance();

      // Get index info for status index
      const statusIndex = await ctx.adapter.query<{ sql: string }>(
        `SELECT sql FROM sqlite_master WHERE type='index' AND name LIKE '%idx_test-collection-0_0%'`,
        []
      );

      expect(statusIndex.length).toBe(1);
      expect(statusIndex[0]!.sql).toContain('status');
    });

    test('does not create duplicate indexes on re-initialization', async () => {
      ctx = await createTestInstance();

      const countBefore = await ctx.adapter.query<{ count: number }>(
        `SELECT COUNT(*) as count FROM sqlite_master WHERE type='index' AND tbl_name='test-collection-0'`,
        []
      );

      // Re-initialize (simulate reopening)
      await ctx.instance.initialize();

      const countAfter = await ctx.adapter.query<{ count: number }>(
        `SELECT COUNT(*) as count FROM sqlite_master WHERE type='index' AND tbl_name='test-collection-0'`,
        []
      );

      expect(countAfter[0]!.count).toBe(countBefore[0]!.count);
    });
  });

  // ============================================
  // Index Usage Tests
  // ============================================

  describe('Index Usage', () => {
    test('queries on indexed field are efficient', async () => {
      ctx = await createTestInstance();

      // Insert 1000 documents
      const docs = [];
      for (let i = 0; i < 1000; i++) {
        const status = ['active', 'inactive', 'pending'][i % 3] as TestDoc['status'];
        docs.push(generateTestDoc({ id: `doc-${i}`, status }));
      }

      for (const doc of docs) {
        await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      }

      // Query on indexed field (status)
      const startTime = performance.now();
      const result = await ctx.instance.query(testQuery({ status: 'active' }));
      const duration = performance.now() - startTime;

      expect(result.documents.length).toBe(334); // ~1/3 of 1000
      expect(duration).toBeLessThan(100); // Should be fast with index
    });

    test('compound index query is efficient', async () => {
      ctx = await createTestInstance();

      // Insert documents
      for (let i = 0; i < 500; i++) {
        const status = ['active', 'inactive', 'pending'][i % 3] as TestDoc['status'];
        const doc = generateTestDoc({ id: `doc-${i}`, status, age: 20 + (i % 60) });
        await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      }

      // Query on compound index (status + age)
      const startTime = performance.now();
      const result = await ctx.instance.query(testQuery({ status: 'active', age: { $gte: 50 } }));
      const duration = performance.now() - startTime;

      expect(result.documents.length).toBeGreaterThan(0);
      expect(duration).toBeLessThan(100);
    });
  });

  // ============================================
  // Nested Field Index Tests
  // ============================================

  describe('Nested Field Indexes', () => {
    test('creates index on nested fields', async () => {
      const nestedSchema: RxJsonSchema<RxDocumentData<TestDoc>> = {
        version: 0,
        primaryKey: 'id',
        type: 'object',
        properties: {
          id: { type: 'string', maxLength: 100 },
          name: { type: 'string' },
          age: { type: 'number' },
          status: { type: 'string', enum: ['active', 'inactive', 'pending'] },
          email: { type: 'string' },
          tags: { type: 'array', items: { type: 'string' } },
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
        indexes: [['metadata.createdBy']],
      };

      ctx = await createTestInstance({ schema: nestedSchema });

      // Check index was created
      const indexes = await ctx.adapter.query<{ sql: string }>(
        `SELECT sql FROM sqlite_master WHERE type='index' AND name LIKE '%idx_test-collection-0_0%'`,
        []
      );

      expect(indexes.length).toBe(1);
      expect(indexes[0]!.sql).toContain("json_extract");
      expect(indexes[0]!.sql).toContain("metadata");
    });

    test('queries on nested indexed fields work correctly', async () => {
      const nestedSchema: RxJsonSchema<RxDocumentData<TestDoc>> = {
        version: 0,
        primaryKey: 'id',
        type: 'object',
        properties: {
          id: { type: 'string', maxLength: 100 },
          name: { type: 'string' },
          age: { type: 'number' },
          status: { type: 'string', enum: ['active', 'inactive', 'pending'] },
          email: { type: 'string' },
          tags: { type: 'array', items: { type: 'string' } },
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
        indexes: [['metadata.createdBy']],
      };

      ctx = await createTestInstance({ schema: nestedSchema });

      // Insert documents with nested fields
      for (let i = 0; i < 100; i++) {
        const doc = generateTestDoc({
          id: `doc-${i}`,
          metadata: {
            createdBy: `user-${i % 10}`,
            version: i,
          },
        });
        await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      }

      // Query on nested field
      const result = await ctx.instance.query(testQuery({ 'metadata.createdBy': 'user-5' }));

      expect(result.documents.length).toBe(10);
      expect(result.documents.every((d) => d.metadata?.createdBy === 'user-5')).toBe(true);
    });
  });

  // ============================================
  // Internal Index Tests
  // ============================================

  describe('Internal Indexes', () => {
    test('deleted index is always created', async () => {
      ctx = await createTestInstance();

      const deletedIndex = await ctx.adapter.query<{ name: string }>(
        `SELECT name FROM sqlite_master WHERE type='index' AND name LIKE '%deleted%'`,
        []
      );

      expect(deletedIndex.length).toBe(1);
    });

    test('lwt index is always created', async () => {
      ctx = await createTestInstance();

      const lwtIndex = await ctx.adapter.query<{ name: string }>(
        `SELECT name FROM sqlite_master WHERE type='index' AND name LIKE '%lwt%'`,
        []
      );

      expect(lwtIndex.length).toBe(1);
    });

    test('internal indexes are used for _deleted queries', async () => {
      ctx = await createTestInstance();

      // Insert and delete some documents
      for (let i = 0; i < 100; i++) {
        const doc = generateTestDoc({ id: `doc-${i}` });
        await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      }

      // Query for non-deleted (uses index)
      const startTime = performance.now();
      const result = await ctx.instance.query(testQuery({}));
      const duration = performance.now() - startTime;

      expect(result.documents.length).toBe(100);
      expect(duration).toBeLessThan(50);
    });
  });

  // ============================================
  // No Index Schema Tests
  // ============================================

  describe('Schema Without Indexes', () => {
    test('works correctly without custom indexes', async () => {
      const minimalSchema: RxJsonSchema<RxDocumentData<TestDoc>> = {
        version: 0,
        primaryKey: 'id',
        type: 'object',
        properties: {
          id: { type: 'string', maxLength: 100 },
          name: { type: 'string' },
          age: { type: 'number' },
          status: { type: 'string', enum: ['active', 'inactive', 'pending'] },
          email: { type: 'string' },
          tags: { type: 'array', items: { type: 'string' } },
          metadata: { type: 'object', properties: { createdBy: { type: 'string' }, version: { type: 'number' } } },
          _deleted: { type: 'boolean' },
          _rev: { type: 'string' },
          _meta: { type: 'object', properties: { lwt: { type: 'number' } } },
          _attachments: { type: 'object' },
        },
        required: ['id', 'name', 'age', 'status'],
        // No indexes defined
      };

      ctx = await createTestInstance({ schema: minimalSchema });

      // Should still have internal indexes
      const indexes = await ctx.adapter.query<{ name: string }>(
        `SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='test-collection-0'`,
        []
      );

      // Should have deleted and lwt indexes (plus possibly auto-created primary key index)
      expect(indexes.length).toBeGreaterThanOrEqual(2);
      expect(indexes.some((i) => i.name.includes('deleted'))).toBe(true);
      expect(indexes.some((i) => i.name.includes('lwt'))).toBe(true);

      // CRUD should still work
      const doc = generateTestDoc({ id: 'no-index-doc' });
      const result = await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      assertNoErrors(result);
    });
  });
});
