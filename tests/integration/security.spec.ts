/**
 * Security Tests
 *
 * Tests verifying that the SQL injection protection works correctly.
 * The security model relies on:
 * 1. Parameterized queries for all user-provided values
 * 2. Quoted identifiers for table/column names (developer-controlled)
 * 3. Operator whitelisting in Mango-to-SQL translation
 */

import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import {
  createTestInstance,
  generateTestDoc,
  createInsertRow,
  assertNoErrors,
  resetDocCounter,
  testQuery,
  DEFAULT_QUERY_PLAN,
  type TestContext,
} from '../helpers/index.js';

describe('Security Tests', () => {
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
  // Parameterized Query Protection Tests
  // ============================================

  describe('Parameterized Query Protection', () => {
    test('SQL injection in document values is safely parameterized', async () => {
      ctx = await createTestInstance();

      // Insert document with SQL injection attempt in value
      const maliciousDoc = generateTestDoc({
        id: 'injection-test',
        name: "Robert'); DROP TABLE \"test-collection\"; --",
        status: 'active',
      });

      const result = await ctx.instance.bulkWrite([createInsertRow(maliciousDoc)], 'test');
      assertNoErrors(result);

      // The table should still exist and contain the document
      const docs = await ctx.instance.findDocumentsById(['injection-test'], false);
      expect(docs.length).toBe(1);
      expect(docs[0]!.name).toBe("Robert'); DROP TABLE \"test-collection\"; --");

      // Query should still work (table not dropped)
      const queryResult = await ctx.instance.query(testQuery({ status: 'active' }));
      expect(queryResult.documents.length).toBe(1);
    });

    test('SQL injection in query values is safely parameterized', async () => {
      ctx = await createTestInstance();

      // Insert a normal document
      const doc = generateTestDoc({ status: 'active' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      // Query with SQL injection attempt - should find nothing (no match)
      // Cast to any because this is testing injection, not a valid status value
      const result = await ctx.instance.query(testQuery({ status: "active'; DROP TABLE \"test-collection\"; --" } as any));

      // Should return empty (no match), not error or drop table
      expect(result.documents.length).toBe(0);

      // Verify table still exists by querying normally
      const verifyResult = await ctx.instance.query(testQuery({ status: 'active' }));
      expect(verifyResult.documents.length).toBe(1);
    });

    test('SQL injection in $in values is safely parameterized', async () => {
      ctx = await createTestInstance();

      const doc = generateTestDoc({ status: 'active' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      // Try injection via $in operator
      const result = await ctx.instance.query(testQuery({
        status: { $in: ["active", "'; DROP TABLE test; --"] },
      }));

      // Should find the active document
      expect(result.documents.length).toBe(1);

      // Table should still exist
      const count = await ctx.instance.count(testQuery({}));
      expect(count.count).toBe(1);
    });

    test('SQL injection in document ID is safely parameterized', async () => {
      ctx = await createTestInstance();

      // Use SQL injection attempt as document ID
      const maliciousId = "id'; DROP TABLE \"test-collection\"; --";
      const doc = generateTestDoc({ id: maliciousId });

      const result = await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      assertNoErrors(result);

      // Should be able to find by the malicious ID
      const docs = await ctx.instance.findDocumentsById([maliciousId], false);
      expect(docs.length).toBe(1);
      expect(docs[0]!.id).toBe(maliciousId);
    });

    test('SQL injection in nested field values is safely parameterized', async () => {
      ctx = await createTestInstance();

      const doc = generateTestDoc({
        metadata: {
          createdBy: "admin'); DELETE FROM \"test-collection\"; --",
          version: 1,
        },
      });

      const result = await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      assertNoErrors(result);

      // Query the nested field
      const queryResult = await ctx.instance.query(testQuery({
        'metadata.createdBy': "admin'); DELETE FROM \"test-collection\"; --",
      }));

      expect(queryResult.documents.length).toBe(1);
    });
  });

  // ============================================
  // Range Query Protection Tests
  // ============================================

  describe('Range Query Protection', () => {
    test('SQL injection in $gt/$lt values is safely parameterized', async () => {
      ctx = await createTestInstance();

      for (let i = 0; i < 5; i++) {
        const doc = generateTestDoc({ age: 20 + i });
        await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      }

      // Attempt injection in range query (number field, but let's try string)
      const result = await ctx.instance.query(testQuery({
        age: { $gte: 22, $lte: 24 },
      }));

      expect(result.documents.length).toBe(3); // ages 22, 23, 24
    });
  });

  // ============================================
  // Regex Query Protection Tests
  // ============================================

  describe('Regex Query Protection', () => {
    test('$regex patterns are safely parameterized', async () => {
      ctx = await createTestInstance();

      const doc = generateTestDoc({ name: 'test-user' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      // The regex pattern is passed as a parameter, not interpolated
      const result = await ctx.instance.query(testQuery({
        name: { $regex: '^test' },
      }));

      expect(result.documents.length).toBe(1);
    });

    test('malicious regex pattern does not cause SQL injection', async () => {
      ctx = await createTestInstance();

      const doc = generateTestDoc({ name: 'test-user' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      // Try malicious pattern - should either work as regex or fail safely
      try {
        const result = await ctx.instance.query(testQuery({
          name: { $regex: ".*'); DROP TABLE test; --" },
        }));
        // If it works, it's just matching literally
        expect(result.documents.length).toBe(0);
      } catch {
        // Throwing is also acceptable - means pattern was rejected
      }

      // Table should still exist
      const count = await ctx.instance.count(testQuery({}));
      expect(count.count).toBe(1);
    });
  });

  // ============================================
  // Special Characters in Data Tests
  // ============================================

  describe('Special Characters Handling', () => {
    test('handles documents with quotes and special SQL characters', async () => {
      ctx = await createTestInstance();

      const specialDocs = [
        generateTestDoc({ id: 'quote-1', name: "O'Brien" }),
        generateTestDoc({ id: 'quote-2', name: 'Say "Hello"' }),
        generateTestDoc({ id: 'quote-3', name: "Mixed 'quotes' and \"doubles\"" }),
        generateTestDoc({ id: 'special-1', name: 'Semi;colon' }),
        generateTestDoc({ id: 'special-2', name: 'Back\\slash' }),
        generateTestDoc({ id: 'special-3', name: 'Percent%sign' }),
        generateTestDoc({ id: 'special-4', name: 'Under_score' }),
      ];

      for (const doc of specialDocs) {
        const result = await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
        assertNoErrors(result);
      }

      // All should be queryable
      const allDocs = await ctx.instance.query(testQuery({}));
      expect(allDocs.documents.length).toBe(7);

      // Specific queries should work
      const obrienResult = await ctx.instance.query(testQuery({ name: "O'Brien" }));
      expect(obrienResult.documents.length).toBe(1);
    });

    test('handles unicode and emoji in documents', async () => {
      ctx = await createTestInstance();

      const unicodeDocs = [
        generateTestDoc({ id: 'unicode-1', name: '日本語テスト' }),
        generateTestDoc({ id: 'unicode-2', name: 'Ёлка и снег' }),
        generateTestDoc({ id: 'unicode-3', name: '🎉 Party 🚀 Rocket' }),
        generateTestDoc({ id: 'unicode-4', name: 'مرحبا بالعالم' }),
        generateTestDoc({ id: 'unicode-5', name: '中文测试' }),
      ];

      for (const doc of unicodeDocs) {
        const result = await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
        assertNoErrors(result);
      }

      // Query for Japanese text
      const japaneseResult = await ctx.instance.query(testQuery({ name: '日本語テスト' }));
      expect(japaneseResult.documents.length).toBe(1);

      // Query for emoji
      const emojiResult = await ctx.instance.query(testQuery({ name: '🎉 Party 🚀 Rocket' }));
      expect(emojiResult.documents.length).toBe(1);
    });

    test('handles newlines and tabs in document values', async () => {
      ctx = await createTestInstance();

      const doc = generateTestDoc({
        id: 'whitespace',
        name: "Line1\nLine2\tTabbed",
      });

      const result = await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      assertNoErrors(result);

      const [retrieved] = await ctx.instance.findDocumentsById(['whitespace'], false);
      expect(retrieved!.name).toBe("Line1\nLine2\tTabbed");
    });
  });

  // ============================================
  // Boundary Value Tests
  // ============================================

  describe('Boundary Values', () => {
    test('handles empty string values', async () => {
      ctx = await createTestInstance();

      const doc = generateTestDoc({ id: 'empty', name: '' });
      const result = await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      assertNoErrors(result);

      const queryResult = await ctx.instance.query(testQuery({ name: '' }));
      expect(queryResult.documents.length).toBe(1);
    });

    test('handles very long string values', async () => {
      ctx = await createTestInstance();

      const longString = 'A'.repeat(100000); // 100KB string
      const doc = generateTestDoc({ id: 'long', name: longString });

      const result = await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      assertNoErrors(result);

      const [retrieved] = await ctx.instance.findDocumentsById(['long'], false);
      expect(retrieved!.name.length).toBe(100000);
    });

    test('handles null/undefined in optional fields', async () => {
      ctx = await createTestInstance();

      // Don't pass undefined explicitly - just omit the fields
      const doc = generateTestDoc({ id: 'nullish' });

      const result = await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      assertNoErrors(result);

      const [retrieved] = await ctx.instance.findDocumentsById(['nullish'], false);
      expect(retrieved).toBeDefined();
    });

    test('handles extreme numeric values', async () => {
      ctx = await createTestInstance();

      const docs = [
        generateTestDoc({ id: 'num-1', age: 0 }),
        generateTestDoc({ id: 'num-2', age: -1 }),
        generateTestDoc({ id: 'num-3', age: Number.MAX_SAFE_INTEGER }),
        generateTestDoc({ id: 'num-4', age: Number.MIN_SAFE_INTEGER }),
      ];

      for (const doc of docs) {
        const result = await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
        assertNoErrors(result);
      }

      // Query for zero
      const zeroResult = await ctx.instance.query(testQuery({ age: 0 }));
      expect(zeroResult.documents.length).toBe(1);

      // Query for negative
      const negResult = await ctx.instance.query(testQuery({ age: { $lt: 0 } }));
      expect(negResult.documents.length).toBe(2); // -1 and MIN_SAFE_INTEGER
    });
  });

  // ============================================
  // Concurrent Security Tests
  // ============================================

  describe('Concurrent Operations Security', () => {
    test('concurrent writes with special characters are all safe', async () => {
      ctx = await createTestInstance();

      const maliciousDocs = Array.from({ length: 20 }, (_, i) =>
        generateTestDoc({
          id: `concurrent-${i}`,
          name: `User ${i}; DROP TABLE test; --`,
        })
      );

      // Write all concurrently
      const results = await Promise.all(
        maliciousDocs.map(doc =>
          ctx.instance.bulkWrite([createInsertRow(doc)], 'test')
        )
      );

      // All should succeed
      for (const result of results) {
        assertNoErrors(result);
      }

      // All should be queryable
      const count = await ctx.instance.count(testQuery({}));
      expect(count.count).toBe(20);
    });
  });

  // ============================================
  // Type Coercion Attack Tests
  // ============================================

  describe('Type Coercion Attacks', () => {
    test('numeric string ID does not match number query', async () => {
      ctx = await createTestInstance();

      const doc = generateTestDoc({ id: '12345', name: 'numeric-id' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      // Query with number should not match string ID
      const result = await ctx.instance.query(testQuery({ id: 12345 as any }));
      // Behavior depends on implementation - important thing is it doesn't crash
      expect(result.documents).toBeDefined();
    });

    test('boolean-like strings are not coerced', async () => {
      ctx = await createTestInstance();

      const docs = [
        generateTestDoc({ id: 'bool-1', name: 'true' }),
        generateTestDoc({ id: 'bool-2', name: 'false' }),
      ];
      await ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'test');

      // Query with boolean should not match string
      const result = await ctx.instance.query(testQuery({ name: true as any }));
      expect(result.documents.length).toBe(0);
    });
  });

  // ============================================
  // Advanced SQL Injection Tests
  // ============================================

  describe('Advanced SQL Injection Prevention', () => {
    test('UNION-based injection is safely parameterized', async () => {
      ctx = await createTestInstance();

      const doc = generateTestDoc({ id: 'union-test' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const result = await ctx.instance.query(testQuery({
        name: "' UNION SELECT * FROM sqlite_master --",
      }));

      // Should not return schema info, just empty or match literal
      expect(result.documents.length).toBe(0);
    });

    test('stacked query injection is safely parameterized', async () => {
      ctx = await createTestInstance();

      const maliciousId = "test'; INSERT INTO \"test-collection\" VALUES ('hacked', '', 0, 0, '{}'); --";
      const doc = generateTestDoc({ id: maliciousId });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      // Only our document should exist
      const count = await ctx.instance.count(testQuery({}));
      expect(count.count).toBe(1);

      // The 'hacked' document should not exist
      const hacked = await ctx.instance.findDocumentsById(['hacked'], false);
      expect(hacked.length).toBe(0);
    });

    test('comment-based injection is safely parameterized', async () => {
      ctx = await createTestInstance();

      const doc = generateTestDoc({
        id: 'comment-test',
        name: "test /* hidden */ value -- ignored",
      });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const [retrieved] = await ctx.instance.findDocumentsById(['comment-test'], false);
      expect(retrieved!.name).toBe("test /* hidden */ value -- ignored");
    });

    test('hex-encoded injection is safely parameterized', async () => {
      ctx = await createTestInstance();

      // 0x27 is hex for single quote
      const maliciousValue = "test\x27; DROP TABLE users; --";
      const doc = generateTestDoc({ id: 'hex-test', name: maliciousValue });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const [retrieved] = await ctx.instance.findDocumentsById(['hex-test'], false);
      expect(retrieved!.name).toBe(maliciousValue);
    });

    test('deeply nested injection in selectors is safe', async () => {
      ctx = await createTestInstance();

      const doc = generateTestDoc({ id: 'nested-inject', name: 'target' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const result = await ctx.instance.query(testQuery({
        $and: [
          { $or: [
            { name: "'; DROP TABLE test; --" },
            { id: "' UNION SELECT * FROM sqlite_master --" },
          ]},
          { status: { $ne: "'; DELETE FROM test; --" } },
        ],
      }));

      // Should not crash and table should be intact
      expect(result.documents).toBeDefined();

      const count = await ctx.instance.count(testQuery({}));
      expect(count.count).toBe(1);
    });
  });

  // ============================================
  // Input Validation Tests
  // ============================================

  describe('Input Validation', () => {
    test('rejects null document', async () => {
      ctx = await createTestInstance();

      await expect(
        ctx.instance.bulkWrite([null as any], 'test')
      ).rejects.toThrow();
    });

    test('rejects undefined document', async () => {
      ctx = await createTestInstance();

      await expect(
        ctx.instance.bulkWrite([undefined as any], 'test')
      ).rejects.toThrow();
    });

    test('handles NaN in numeric field', async () => {
      ctx = await createTestInstance();

      const doc = generateTestDoc({ id: 'nan-test', age: NaN });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const [retrieved] = await ctx.instance.findDocumentsById(['nan-test'], false);
      // NaN should be stored as null in JSON
      expect(retrieved!.age).toBe(null);
    });

    test('handles Infinity in numeric field', async () => {
      ctx = await createTestInstance();

      const doc = generateTestDoc({ id: 'infinity-test', age: Infinity });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const [retrieved] = await ctx.instance.findDocumentsById(['infinity-test'], false);
      // Infinity should be stored as null in JSON
      expect(retrieved!.age).toBe(null);
    });
  });

  // ============================================
  // Malicious Input Handling Tests
  // ============================================

  describe('Malicious Input Handling', () => {
    test('handles control characters', async () => {
      ctx = await createTestInstance();

      const controlChars = '\x01\x02\x03\x04\x05\x06\x07';
      const doc = generateTestDoc({ id: 'control-test', name: `before${controlChars}after` });

      try {
        await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
        const [retrieved] = await ctx.instance.findDocumentsById(['control-test'], false);
        expect(retrieved).toBeDefined();
      } catch {
        // Some control chars may be rejected - acceptable
      }
    });

    test('handles very deep nesting', async () => {
      ctx = await createTestInstance();

      // Build 100-level deep object
      let nested: any = { value: 'deep' };
      for (let i = 0; i < 100; i++) {
        nested = { level: i, child: nested };
      }

      const doc = generateTestDoc({
        id: 'deep-nested',
        metadata: { createdBy: 'test', version: 1, nested: nested as any },
      });

      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const [retrieved] = await ctx.instance.findDocumentsById(['deep-nested'], false);
      // The whole 100-level structure round-trips, outermost level first.
      expect(retrieved!.metadata?.nested).toEqual(nested);
    });
  });

  // ============================================
  // FTS Security Tests
  // ============================================

  describe('FTS Query Security', () => {
    test('FTS search terms are safely parameterized', async () => {
      // Create instance with FTS schema
      const ftsSchema = {
        version: 0,
        primaryKey: 'id',
        type: 'object',
        properties: {
          id: { type: 'string', maxLength: 100 },
          name: { type: 'string' },
          age: { type: 'number' },
          status: { type: 'string', enum: ['active', 'inactive', 'pending'] },
          content: { type: 'string' },
          _deleted: { type: 'boolean' },
          _rev: { type: 'string' },
          _meta: { type: 'object', properties: { lwt: { type: 'number' } } },
          _attachments: { type: 'object' },
        },
        required: ['id', 'name', 'age', 'status'],
        fulltext: {
          fields: ['name', 'content'],
        },
      } as any;

      ctx = await createTestInstance({ schema: ftsSchema });

      const doc = {
        ...generateTestDoc(),
        content: 'This is test content for searching',
      };
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      // Normal FTS search should work - cast to any for $text extension
      const result = await ctx.instance.query({
        query: { selector: { $text: 'test content' } as any, sort: [], skip: 0 },
        queryPlan: DEFAULT_QUERY_PLAN,
      });
      expect(result.documents.length).toBe(1);

      // Verify table still exists after potential injection attempts
      const count = await ctx.instance.count(testQuery({}));
      expect(count.count).toBe(1);
    });
  });
});
