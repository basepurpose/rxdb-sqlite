/**
 * Index Advisor Tests
 *
 * Tests for the automatic index suggestion functionality.
 */

import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import type { RxJsonSchema, RxDocumentData } from 'rxdb';
import {
  analyzeQuery,
  suggestIndexes,
  analyzeIndexCoverage,
  explainQuery,
  getExistingIndexes,
  suggestIndexesFromSchema,
} from '../../src/index-advisor/index.js';
import {
  createTestInstance,
  resetDocCounter,
  type TestContext,
  type TestDoc,
} from '../helpers/index.js';

describe('Index Advisor Tests', () => {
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
  // Query Analysis Tests
  // ============================================

  describe('Query Analysis', () => {
    test('analyzes equality fields', () => {
      const analysis = analyzeQuery({
        selector: {
          status: 'active',
          name: 'test',
        },
      });

      expect(analysis.equalityFields).toContain('status');
      expect(analysis.equalityFields).toContain('name');
    });

    test('analyzes range fields', () => {
      const analysis = analyzeQuery({
        selector: {
          age: { $gt: 18, $lt: 65 },
        },
      });

      expect(analysis.rangeFields).toContain('age');
    });

    test('analyzes IN fields', () => {
      const analysis = analyzeQuery({
        selector: {
          status: { $in: ['active', 'pending'] },
        },
      });

      expect(analysis.inFields).toContain('status');
    });

    test('analyzes sort fields', () => {
      const analysis = analyzeQuery({
        selector: {},
        sort: [{ createdAt: 'desc' }],
      });

      expect(analysis.sortFields).toContain('createdAt');
    });

    test('detects FTS usage', () => {
      const analysis = analyzeQuery({
        selector: {
          $text: 'search term',
        } as any,
      });

      expect(analysis.usesFTS).toBe(true);
    });

    test('analyzes nested paths', () => {
      const analysis = analyzeQuery({
        selector: {
          'metadata.createdBy': 'user123',
        },
      });

      expect(analysis.nestedPaths).toContain('metadata.createdBy');
      expect(analysis.equalityFields).toContain('metadata.createdBy');
    });

    test('handles $and operator', () => {
      const analysis = analyzeQuery({
        selector: {
          $and: [{ status: 'active' }, { age: { $gt: 18 } }],
        },
      });

      expect(analysis.equalityFields).toContain('status');
      expect(analysis.rangeFields).toContain('age');
    });

    test('handles $or operator', () => {
      const analysis = analyzeQuery({
        selector: {
          $or: [{ status: 'active' }, { status: 'pending' }],
        },
      });

      expect(analysis.equalityFields).toContain('status');
    });

    test('ignores internal RxDB fields', () => {
      const analysis = analyzeQuery({
        selector: {
          _deleted: false,
          _rev: '1-xxx',
          name: 'test',
        },
      });

      expect(analysis.equalityFields).toContain('name');
      expect(analysis.equalityFields).not.toContain('_deleted');
      expect(analysis.equalityFields).not.toContain('_rev');
    });
  });

  // ============================================
  // Index Suggestion Tests
  // ============================================

  describe('Index Suggestions', () => {
    test('suggests index for equality query', () => {
      const suggestions = suggestIndexes(
        {
          selector: { status: 'active' },
        },
        'test-collection'
      );

      expect(suggestions.length).toBeGreaterThan(0);
      expect(suggestions[0]!.columns).toContain('status');
      expect(suggestions[0]!.createSQL).toContain('CREATE INDEX');
    });

    test('suggests composite index for multiple fields', () => {
      const suggestions = suggestIndexes(
        {
          selector: {
            status: 'active',
            age: { $gt: 18 },
          },
        },
        'test-collection'
      );

      expect(suggestions.length).toBeGreaterThan(0);
      expect(suggestions[0]!.columns).toContain('status');
      expect(suggestions[0]!.columns).toContain('age');
    });

    test('prioritizes equality fields before range fields', () => {
      const suggestions = suggestIndexes(
        {
          selector: {
            age: { $gt: 18 },
            status: 'active',
          },
        },
        'test-collection'
      );

      const firstSuggestion = suggestions[0]!;
      const statusIndex = firstSuggestion.columns.indexOf('status');
      const ageIndex = firstSuggestion.columns.indexOf('age');

      expect(statusIndex).toBeLessThan(ageIndex);
    });

    test('includes sort fields in suggestion', () => {
      const suggestions = suggestIndexes(
        {
          selector: { status: 'active' },
          sort: [{ createdAt: 'desc' }],
        },
        'test-collection'
      );

      expect(suggestions.length).toBeGreaterThan(0);
      expect(suggestions[0]!.columns).toContain('createdAt');
    });

    test('excludes fields already covered by existing indexes', () => {
      const suggestions = suggestIndexes(
        {
          selector: {
            status: 'active',
            name: 'test',
          },
        },
        'test-collection',
        [['status']] // status is already indexed
      );

      if (suggestions.length > 0) {
        expect(suggestions[0]!.columns).not.toContain('status');
        expect(suggestions[0]!.columns).toContain('name');
      }
    });

    test('provides priority score', () => {
      const suggestions = suggestIndexes(
        {
          selector: {
            status: 'active',
            age: { $gt: 18 },
          },
        },
        'test-collection'
      );

      expect(suggestions[0]!.priority).toBeGreaterThan(0);
      expect(suggestions[0]!.priority).toBeLessThanOrEqual(100);
    });

    test('provides estimated improvement', () => {
      const suggestions = suggestIndexes(
        {
          selector: { status: 'active' },
        },
        'test-collection'
      );

      expect(suggestions[0]!.estimatedImprovement).toBeDefined();
    });
  });

  // ============================================
  // Index Coverage Analysis Tests
  // ============================================

  describe('Index Coverage Analysis', () => {
    test('calculates coverage percentage', () => {
      const coverage = analyzeIndexCoverage(
        {
          selector: {
            status: 'active',
            name: 'test',
          },
        },
        [{ name: 'idx_status', columns: ['status'] }]
      );

      expect(coverage.length).toBe(1);
      expect(coverage[0]!.coveragePercent).toBe(50); // 1 of 2 fields
    });

    test('identifies fully covering index', () => {
      const coverage = analyzeIndexCoverage(
        {
          selector: { status: 'active' },
        },
        [{ name: 'idx_status', columns: ['status'] }]
      );

      expect(coverage[0]!.isFullyCovering).toBe(true);
    });

    test('lists uncovered fields', () => {
      const coverage = analyzeIndexCoverage(
        {
          selector: {
            status: 'active',
            name: 'test',
            age: { $gt: 18 },
          },
        },
        [{ name: 'idx_status', columns: ['status'] }]
      );

      expect(coverage[0]!.uncoveredFields).toContain('name');
      expect(coverage[0]!.uncoveredFields).toContain('age');
    });
  });

  // ============================================
  // Schema-based Suggestions Tests
  // ============================================

  describe('Schema-based Suggestions', () => {
    test('suggests indexes from schema indexes definition', () => {
      const schema: RxJsonSchema<RxDocumentData<TestDoc>> = {
        version: 0,
        primaryKey: 'id',
        type: 'object',
        properties: {
          id: { type: 'string', maxLength: 100 },
          name: { type: 'string' },
          age: { type: 'number' },
          status: { type: 'string' },
        },
        required: ['id', 'name', 'age', 'status'],
        indexes: [['status'], ['name', 'age']],
      } as any;

      const suggestions = suggestIndexesFromSchema(schema, 'test-collection');

      expect(suggestions.length).toBeGreaterThan(0);

      const statusIndex = suggestions.find(s => s.columns.includes('status'));
      expect(statusIndex).toBeDefined();
      expect(statusIndex!.reason).toContain('Schema-defined');
    });

    test('suggests indexes for common filter fields', () => {
      const schema: RxJsonSchema<RxDocumentData<any>> = {
        version: 0,
        primaryKey: 'id',
        type: 'object',
        properties: {
          id: { type: 'string', maxLength: 100 },
          status: { type: 'string' },
          type: { type: 'string' },
          createdAt: { type: 'number' },
        },
        required: ['id'],
      } as any;

      const suggestions = suggestIndexesFromSchema(schema, 'test-collection');

      const statusSuggestion = suggestions.find(s => s.columns.includes('status'));
      expect(statusSuggestion).toBeDefined();
      expect(statusSuggestion!.reason).toContain('Common filter field');
    });
  });

  // ============================================
  // Integration Tests with Real Database
  // ============================================

  describe('Integration with Database', () => {
    test('gets existing indexes from database', async () => {
      ctx = await createTestInstance();

      // Create an index
      await ctx.adapter.exec(
        `CREATE INDEX IF NOT EXISTS "idx_test_status" ON "test-collection" (json_extract(data, '$.status'))`
      );

      const indexes = await getExistingIndexes(ctx.adapter, 'test-collection');

      expect(indexes.length).toBeGreaterThanOrEqual(1);
      const statusIndex = indexes.find(i => i.name === 'idx_test_status');
      expect(statusIndex).toBeDefined();
      expect(statusIndex!.columns).toContain('status');
    });

    test('explains query plan', async () => {
      ctx = await createTestInstance();

      const plan = await explainQuery(
        ctx.adapter,
        `SELECT data FROM "test-collection" WHERE json_extract(data, '$.status') = ?`,
        ['active']
      );

      expect(plan.length).toBeGreaterThan(0);
      expect(typeof plan[0]).toBe('string');
    });

    test('explains query plan with index', async () => {
      ctx = await createTestInstance();

      // Create an index
      await ctx.adapter.exec(
        `CREATE INDEX IF NOT EXISTS "idx_test_status" ON "test-collection" (json_extract(data, '$.status'))`
      );

      const plan = await explainQuery(
        ctx.adapter,
        `SELECT data FROM "test-collection" WHERE json_extract(data, '$.status') = ?`,
        ['active']
      );

      // Plan should mention the index
      const planStr = plan.join(' ');
      expect(planStr).toMatch(/idx_test_status|SEARCH|INDEX/i);
    });
  });

  // ============================================
  // Edge Cases
  // ============================================

  describe('Edge Cases', () => {
    test('handles empty selector', () => {
      const analysis = analyzeQuery({
        selector: {},
      });

      expect(analysis.equalityFields.length).toBe(0);
      expect(analysis.rangeFields.length).toBe(0);
    });

    test('handles undefined sort', () => {
      const analysis = analyzeQuery({
        selector: { status: 'active' },
      });

      expect(analysis.sortFields.length).toBe(0);
    });

    test('handles complex nested queries', () => {
      const analysis = analyzeQuery({
        selector: {
          $and: [
            { $or: [{ status: 'active' }, { status: 'pending' }] },
            { age: { $gte: 18 } },
            { 'metadata.verified': true },
          ],
        },
      });

      expect(analysis.equalityFields).toContain('status');
      expect(analysis.equalityFields).toContain('metadata.verified');
      expect(analysis.rangeFields).toContain('age');
    });

    test('returns empty suggestions when all fields indexed', () => {
      const suggestions = suggestIndexes(
        {
          selector: { status: 'active' },
        },
        'test-collection',
        [['status']] // Already covered
      );

      // Should have no new suggestions or empty suggestions
      expect(suggestions.every(s => !s.columns.includes('status'))).toBe(true);
    });
  });
});
