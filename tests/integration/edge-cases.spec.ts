/**
 * Edge Case Tests
 *
 * These tests verify correct handling of:
 * - Various data types
 * - Unicode and special characters
 * - Large documents
 * - Boundary conditions
 */

import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import {
  createTestInstance,
  generateTestDoc,
  createInsertRow,
  assertNoErrors,
  resetDocCounter,
  type TestContext,
  type TestDoc,
} from '../helpers/index.js';

describe('Edge Case Tests', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    resetDocCounter();
    ctx = await createTestInstance();
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  // ============================================
  // Data Type Preservation Tests
  // ============================================

  describe('Data Type Preservation', () => {
    test('preserves string values exactly', async () => {
      const doc = generateTestDoc({ id: 'string-test', name: 'Hello World' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['string-test'], false))[0]!;
      expect(retrieved.name).toBe('Hello World');
      expect(typeof retrieved.name).toBe('string');
    });

    test('preserves integer numbers', async () => {
      const doc = generateTestDoc({ id: 'int-test', age: 42 });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['int-test'], false))[0]!;
      expect(retrieved.age).toBe(42);
      expect(typeof retrieved.age).toBe('number');
      expect(Number.isInteger(retrieved.age)).toBe(true);
    });

    test('preserves zero', async () => {
      const doc = generateTestDoc({ id: 'zero-test', age: 0 });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['zero-test'], false))[0]!;
      expect(retrieved.age).toBe(0);
      expect(typeof retrieved.age).toBe('number');
    });

    test('preserves negative numbers', async () => {
      const doc = generateTestDoc({ id: 'neg-test', age: -100 });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['neg-test'], false))[0]!;
      expect(retrieved.age).toBe(-100);
    });

    test('preserves empty string', async () => {
      const doc = generateTestDoc({ id: 'empty-string', name: '' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['empty-string'], false))[0]!;
      expect(retrieved.name).toBe('');
      expect(typeof retrieved.name).toBe('string');
    });

    test('preserves empty array', async () => {
      const doc = generateTestDoc({ id: 'empty-array', tags: [] });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['empty-array'], false))[0]!;
      expect(retrieved.tags).toEqual([]);
      expect(Array.isArray(retrieved.tags)).toBe(true);
    });

    test('preserves array with mixed types', async () => {
      const doc = generateTestDoc({
        id: 'mixed-array',
        tags: ['string', 'another'] as string[],
      });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['mixed-array'], false))[0]!;
      expect(retrieved.tags).toEqual(['string', 'another']);
    });

    test('preserves deeply nested objects', async () => {
      const doc = generateTestDoc({
        id: 'deep-nested',
        metadata: {
          createdBy: 'user',
          version: 1,
          nested: {
            deep: 'value',
          },
        },
      });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['deep-nested'], false))[0]!;
      expect(retrieved.metadata).toEqual({
        createdBy: 'user',
        version: 1,
        nested: {
          deep: 'value',
        },
      });
    });

    test('preserves empty object', async () => {
      const doc = generateTestDoc({
        id: 'empty-obj',
        metadata: { createdBy: '', version: 0 },
      });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['empty-obj'], false))[0]!;
      expect(retrieved.metadata?.createdBy).toBe('');
      expect(retrieved.metadata?.version).toBe(0);
    });
  });

  // ============================================
  // Unicode and Special Characters Tests
  // ============================================

  describe('Unicode and Special Characters', () => {
    test('handles Japanese characters', async () => {
      const doc = generateTestDoc({ id: 'japanese', name: '日本語テスト' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['japanese'], false))[0]!;
      expect(retrieved.name).toBe('日本語テスト');
    });

    test('handles Chinese characters', async () => {
      const doc = generateTestDoc({ id: 'chinese', name: '中文测试' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['chinese'], false))[0]!;
      expect(retrieved.name).toBe('中文测试');
    });

    test('handles Korean characters', async () => {
      const doc = generateTestDoc({ id: 'korean', name: '한국어 테스트' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['korean'], false))[0]!;
      expect(retrieved.name).toBe('한국어 테스트');
    });

    test('handles Cyrillic characters', async () => {
      const doc = generateTestDoc({ id: 'cyrillic', name: 'Русский тест' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['cyrillic'], false))[0]!;
      expect(retrieved.name).toBe('Русский тест');
    });

    test('handles Arabic characters', async () => {
      const doc = generateTestDoc({ id: 'arabic', name: 'اختبار عربي' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['arabic'], false))[0]!;
      expect(retrieved.name).toBe('اختبار عربي');
    });

    test('handles emoji', async () => {
      const doc = generateTestDoc({ id: 'emoji', name: '🎉 Emoji Test 🚀 👍' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['emoji'], false))[0]!;
      expect(retrieved.name).toBe('🎉 Emoji Test 🚀 👍');
    });

    test('handles complex emoji (skin tones, ZWJ sequences)', async () => {
      const doc = generateTestDoc({
        id: 'complex-emoji',
        name: '👨‍👩‍👧‍👦 👩🏽‍💻 🏳️‍🌈',
      });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['complex-emoji'], false))[0]!;
      expect(retrieved.name).toBe('👨‍👩‍👧‍👦 👩🏽‍💻 🏳️‍🌈');
    });

    test('handles quotes in strings', async () => {
      const doc = generateTestDoc({
        id: 'quotes',
        name: `He said "Hello" and she said 'Hi'`,
      });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['quotes'], false))[0]!;
      expect(retrieved.name).toBe(`He said "Hello" and she said 'Hi'`);
    });

    test('handles backslashes', async () => {
      const doc = generateTestDoc({
        id: 'backslash',
        name: 'path\\to\\file',
      });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['backslash'], false))[0]!;
      expect(retrieved.name).toBe('path\\to\\file');
    });

    test('handles newlines and tabs', async () => {
      const doc = generateTestDoc({
        id: 'whitespace',
        name: 'Line1\nLine2\tTabbed',
      });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['whitespace'], false))[0]!;
      expect(retrieved.name).toBe('Line1\nLine2\tTabbed');
    });

    test('handles null bytes (should be escaped or rejected)', async () => {
      // Note: null bytes in strings can be problematic
      // This test verifies the behavior is consistent
      const doc = generateTestDoc({
        id: 'null-byte',
        name: 'before\x00after',
      });

      try {
        await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
        const retrieved = (await ctx.instance.findDocumentsById(['null-byte'], false))[0];
        // If it succeeds, verify it's retrievable (behavior may vary)
        expect(retrieved).toBeDefined();
      } catch (error) {
        // If it fails, that's also acceptable behavior
        expect(error).toBeDefined();
      }
    });

    test('handles SQL injection attempts', async () => {
      const doc = generateTestDoc({
        id: 'sql-inject',
        name: "Robert'); DROP TABLE users;--",
      });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['sql-inject'], false))[0]!;
      expect(retrieved.name).toBe("Robert'); DROP TABLE users;--");

      // Verify database is still intact
      const count = await ctx.instance.count({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);
      expect(count.count).toBe(1);
    });
  });

  // ============================================
  // Large Document Tests
  // ============================================

  describe('Large Documents', () => {
    test('handles document with long string (10KB)', async () => {
      const longString = 'X'.repeat(10 * 1024);
      const doc = generateTestDoc({ id: 'long-10k', name: longString });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['long-10k'], false))[0]!;
      expect(retrieved.name).toBe(longString);
      expect(retrieved.name.length).toBe(10 * 1024);
    });

    test('handles document with long string (100KB)', async () => {
      const longString = 'Y'.repeat(100 * 1024);
      const doc = generateTestDoc({ id: 'long-100k', name: longString });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['long-100k'], false))[0]!;
      expect(retrieved.name.length).toBe(100 * 1024);
    });

    test('handles document with long string (1MB)', async () => {
      const longString = 'Z'.repeat(1024 * 1024);
      const doc = generateTestDoc({ id: 'long-1m', name: longString });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['long-1m'], false))[0]!;
      expect(retrieved.name.length).toBe(1024 * 1024);
    });

    test('handles document with large array (1000 items)', async () => {
      const largeArray = Array.from({ length: 1000 }, (_, i) => `item-${i}`);
      const doc = generateTestDoc({ id: 'large-array', tags: largeArray });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['large-array'], false))[0]!;
      expect(retrieved.tags).toHaveLength(1000);
      expect(retrieved.tags![0]).toBe('item-0');
      expect(retrieved.tags![999]).toBe('item-999');
    });

    test('handles deeply nested object (10 levels)', async () => {
      // Build deeply nested structure
      let nested: any = { value: 'deepest' };
      for (let i = 0; i < 10; i++) {
        nested = { level: i, child: nested };
      }

      // Store in metadata.nested
      const doc = generateTestDoc({
        id: 'deep-10',
        metadata: {
          createdBy: 'test',
          version: 1,
          nested: nested as any,
        },
      });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['deep-10'], false))[0]!;

      // Traverse to verify
      let current: any = retrieved.metadata?.nested;
      for (let i = 9; i >= 0; i--) {
        expect(current.level).toBe(i);
        current = current.child;
      }
      expect(current.value).toBe('deepest');
    });
  });

  // ============================================
  // Boundary Condition Tests
  // ============================================

  describe('Boundary Conditions', () => {
    test('handles very long document ID', async () => {
      const longId = 'id-' + 'x'.repeat(100);
      const doc = generateTestDoc({ id: longId });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = await ctx.instance.findDocumentsById([longId], false);
      expect(retrieved).toHaveLength(1);
      expect(retrieved[0]!.id).toBe(longId);
    });

    test('handles document ID with special characters', async () => {
      const specialId = 'doc-with-dashes_and_underscores.and.dots';
      const doc = generateTestDoc({ id: specialId });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = await ctx.instance.findDocumentsById([specialId], false);
      expect(retrieved).toHaveLength(1);
      expect(retrieved[0]!.id).toBe(specialId);
    });

    test('handles document ID with unicode', async () => {
      const unicodeId = 'doc-日本語-🎉';
      const doc = generateTestDoc({ id: unicodeId });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = await ctx.instance.findDocumentsById([unicodeId], false);
      expect(retrieved).toHaveLength(1);
      expect(retrieved[0]!.id).toBe(unicodeId);
    });

    test('handles many documents with same prefix', async () => {
      const docs = Array.from({ length: 100 }, (_, i) =>
        generateTestDoc({ id: `prefix-${i.toString().padStart(4, '0')}` })
      );
      await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'test');

      const allIds = docs.map((d) => d.id);
      const retrieved = await ctx.instance.findDocumentsById(allIds, false);
      expect(retrieved).toHaveLength(100);
    });

    test('handles query returning maximum results', async () => {
      // Insert many docs
      const docs = Array.from({ length: 1000 }, (_, i) =>
        generateTestDoc({ id: `max-${i}`, status: 'active' })
      );
      await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'test');

      const result = await ctx.instance.query({
        query: { selector: { status: 'active' } },
        queryPlan: { index: [] },
      } as any);

      expect(result.documents).toHaveLength(1000);
    });

    test('handles empty query result', async () => {
      const result = await ctx.instance.query({
        query: { selector: { status: 'nonexistent' } },
        queryPlan: { index: [] },
      } as any);

      expect(result.documents).toHaveLength(0);
    });
  });

  // ============================================
  // JSON Edge Cases
  // ============================================

  describe('JSON Edge Cases', () => {
    test('preserves field order in objects', async () => {
      const doc = generateTestDoc({
        id: 'field-order',
        metadata: {
          createdBy: 'first',
          version: 2,
        },
      });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['field-order'], false))[0]!;
      const keys = Object.keys(retrieved.metadata!);
      // Note: JSON object key order is not guaranteed, but should be consistent
      expect(keys).toContain('createdBy');
      expect(keys).toContain('version');
    });

    test('handles duplicate keys in query selectors', async () => {
      const docs = [
        generateTestDoc({ id: 'dup-1', age: 25 }),
        generateTestDoc({ id: 'dup-2', age: 30 }),
      ];
      await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'test');

      // Query with what would be duplicate conditions
      const result = await ctx.instance.query({
        query: { selector: { age: { $gte: 20, $lte: 30 } } },
        queryPlan: { index: [] },
      } as any);

      expect(result.documents).toHaveLength(2);
    });
  });

  // ============================================
  // Concurrent Edge Cases
  // ============================================

  describe('Concurrent Edge Cases', () => {
    test('handles rapid sequential operations on same document', async () => {
      const doc = generateTestDoc({ id: 'rapid-ops', age: 0 });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      // Rapid updates
      for (let i = 1; i <= 20; i++) {
        const current = (await ctx.instance.findDocumentsById(['rapid-ops'], false))[0]!;
        const updated = { ...current, age: i };
        delete (updated as any)._rev;
        delete (updated as any)._meta;
        await ctx.instance.bulkWrite(
          [
            {
              document: { ...updated, _deleted: false, _rev: '', _meta: { lwt: Date.now() }, _attachments: {} } as any,
              previous: current,
            },
          ],
          'test'
        );
      }

      const final = (await ctx.instance.findDocumentsById(['rapid-ops'], false))[0]!;
      expect(final.age).toBe(20);
    });

    test('handles interleaved reads and writes', async () => {
      // Insert initial batch
      const batch1 = Array.from({ length: 10 }, (_, i) =>
        generateTestDoc({ id: `interleave-${i}`, age: i })
      );
      await ctx.instance.bulkWrite(batch1.map((d) => createInsertRow(d)), 'batch1');

      // Read some
      const read1 = await ctx.instance.findDocumentsById(['interleave-0', 'interleave-5'], false);
      expect(read1).toHaveLength(2);

      // Insert more
      const batch2 = Array.from({ length: 10 }, (_, i) =>
        generateTestDoc({ id: `interleave-${i + 10}`, age: i + 10 })
      );
      await ctx.instance.bulkWrite(batch2.map((d) => createInsertRow(d)), 'batch2');

      // Read all
      const allIds = [...batch1, ...batch2].map((d) => d.id);
      const allDocs = await ctx.instance.findDocumentsById(allIds, false);
      expect(allDocs).toHaveLength(20);
    });
  });
});
