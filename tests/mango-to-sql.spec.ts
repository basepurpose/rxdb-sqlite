/**
 * Mango to SQL Translation Tests
 *
 * These tests verify that MongoDB/Mango-style query selectors
 * are correctly translated to SQL queries.
 */

import { describe, test, expect } from 'vitest';
import { translateMangoToSQL, buildSelectQuery, buildCountQuery } from '../src/mango-to-sql/index.js';

describe('Mango to SQL Translation', () => {
  describe('Comparison Operators', () => {
    test('$eq - equals value (implicit)', () => {
      const result = translateMangoToSQL({ status: 'active' });
      expect(result.whereClause).toBe("json_extract(data, '$.status') = ?");
      expect(result.params).toEqual(['active']);
    });

    test('$eq - equals value (explicit)', () => {
      const result = translateMangoToSQL({ status: { $eq: 'active' } });
      expect(result.whereClause).toBe("json_extract(data, '$.status') = ?");
      expect(result.params).toEqual(['active']);
    });

    test('$eq - equals null', () => {
      const result = translateMangoToSQL({ status: null });
      expect(result.whereClause).toBe("json_extract(data, '$.status') IS NULL");
      expect(result.params).toEqual([]);
    });

    test('$ne - not equals', () => {
      const result = translateMangoToSQL({ status: { $ne: 'deleted' } });
      expect(result.whereClause).toBe("json_extract(data, '$.status') != ?");
      expect(result.params).toEqual(['deleted']);
    });

    test('$gt - greater than', () => {
      const result = translateMangoToSQL({ age: { $gt: 18 } });
      expect(result.whereClause).toBe("json_extract(data, '$.age') > ?");
      expect(result.params).toEqual([18]);
    });

    test('$gte - greater than or equal', () => {
      const result = translateMangoToSQL({ age: { $gte: 18 } });
      expect(result.whereClause).toBe("json_extract(data, '$.age') >= ?");
      expect(result.params).toEqual([18]);
    });

    test('$lt - less than', () => {
      const result = translateMangoToSQL({ age: { $lt: 65 } });
      expect(result.whereClause).toBe("json_extract(data, '$.age') < ?");
      expect(result.params).toEqual([65]);
    });

    test('$lte - less than or equal', () => {
      const result = translateMangoToSQL({ age: { $lte: 65 } });
      expect(result.whereClause).toBe("json_extract(data, '$.age') <= ?");
      expect(result.params).toEqual([65]);
    });

    test('$in - value in array', () => {
      const result = translateMangoToSQL({ status: { $in: ['active', 'pending'] } });
      expect(result.whereClause).toBe("json_extract(data, '$.status') IN (?, ?)");
      expect(result.params).toEqual(['active', 'pending']);
    });

    test('$nin - value not in array', () => {
      const result = translateMangoToSQL({ status: { $nin: ['deleted', 'archived'] } });
      expect(result.whereClause).toBe("json_extract(data, '$.status') NOT IN (?, ?)");
      expect(result.params).toEqual(['deleted', 'archived']);
    });

    test('$in with empty array', () => {
      const result = translateMangoToSQL({ status: { $in: [] } });
      // Empty $in should match nothing
      expect(result.whereClause).toBe('0 = 1');
      expect(result.params).toEqual([]);
    });

    test('$nin with empty array', () => {
      const result = translateMangoToSQL({ status: { $nin: [] } });
      // Empty $nin should match everything
      expect(result.whereClause).toBe('1 = 1');
      expect(result.params).toEqual([]);
    });
  });

  describe('Logical Operators', () => {
    test('$and - implicit (multiple fields)', () => {
      const result = translateMangoToSQL({
        status: 'active',
        age: { $gte: 18 },
      });
      expect(result.whereClause).toBe(
        "(json_extract(data, '$.status') = ? AND json_extract(data, '$.age') >= ?)"
      );
      expect(result.params).toEqual(['active', 18]);
    });

    test('$and - explicit', () => {
      const result = translateMangoToSQL({
        $and: [{ status: 'active' }, { age: { $gte: 18 } }],
      });
      expect(result.whereClause).toBe(
        "(json_extract(data, '$.status') = ? AND json_extract(data, '$.age') >= ?)"
      );
      expect(result.params).toEqual(['active', 18]);
    });

    test('$or - multiple conditions', () => {
      const result = translateMangoToSQL({
        $or: [{ status: 'active' }, { status: 'pending' }],
      });
      expect(result.whereClause).toBe(
        "(json_extract(data, '$.status') = ? OR json_extract(data, '$.status') = ?)"
      );
      expect(result.params).toEqual(['active', 'pending']);
    });

    test('$not - negation', () => {
      const result = translateMangoToSQL({
        status: { $not: { $eq: 'deleted' } },
      });
      expect(result.whereClause).toBe("NOT (json_extract(data, '$.status') = ?)");
      expect(result.params).toEqual(['deleted']);
    });

    test('$nor - not or', () => {
      const result = translateMangoToSQL({
        $nor: [{ status: 'deleted' }, { status: 'archived' }],
      });
      expect(result.whereClause).toBe(
        "NOT (json_extract(data, '$.status') = ? OR json_extract(data, '$.status') = ?)"
      );
      expect(result.params).toEqual(['deleted', 'archived']);
    });

    test('nested logical operators', () => {
      const result = translateMangoToSQL({
        $and: [
          { $or: [{ type: 'A' }, { type: 'B' }] },
          { status: 'active' },
        ],
      });
      expect(result.whereClause).toBe(
        "((json_extract(data, '$.type') = ? OR json_extract(data, '$.type') = ?) AND json_extract(data, '$.status') = ?)"
      );
      expect(result.params).toEqual(['A', 'B', 'active']);
    });
  });

  describe('Element Operators', () => {
    test('$exists - field exists (true)', () => {
      const result = translateMangoToSQL({ email: { $exists: true } });
      expect(result.whereClause).toBe("json_extract(data, '$.email') IS NOT NULL");
      expect(result.params).toEqual([]);
    });

    test('$exists - field does not exist (false)', () => {
      const result = translateMangoToSQL({ email: { $exists: false } });
      expect(result.whereClause).toBe("json_extract(data, '$.email') IS NULL");
      expect(result.params).toEqual([]);
    });

    test('$type - field type check (string)', () => {
      const result = translateMangoToSQL({ name: { $type: 'string' } });
      expect(result.whereClause).toBe("json_type(data, '$.name') = 'text'");
      expect(result.params).toEqual([]);
    });

    test('$type - field type check (number)', () => {
      const result = translateMangoToSQL({ age: { $type: 'number' } });
      expect(result.whereClause).toContain("json_type(data, '$.age')");
      // SQLite returns 'integer' or 'real' for numbers
      expect(result.whereClause).toContain('integer');
    });
  });

  describe('String Operators', () => {
    test('$regex - simple pattern', () => {
      const result = translateMangoToSQL({ name: { $regex: '^John' } });
      expect(result.whereClause).toBe("json_extract(data, '$.name') REGEXP ?");
      expect(result.params).toEqual(['^John']);
    });

    test('$regex - case insensitive', () => {
      const result = translateMangoToSQL({
        name: { $regex: 'john', $options: 'i' },
      });
      expect(result.whereClause).toBe("LOWER(json_extract(data, '$.name')) REGEXP LOWER(?)");
      expect(result.params).toEqual(['john']);
    });

    test('$regex - LIKE fallback for simple patterns', () => {
      // For patterns like "starts with", LIKE is faster than REGEXP
      const result = translateMangoToSQL({ name: { $regex: '^John' } }, { preferLike: true });
      expect(result.whereClause).toBe("json_extract(data, '$.name') LIKE ?");
      expect(result.params).toEqual(['John%']);
    });
  });

  describe('Array Operators', () => {
    test('$size - array size', () => {
      const result = translateMangoToSQL({ tags: { $size: 3 } });
      expect(result.whereClause).toBe("json_array_length(data, '$.tags') = ?");
      expect(result.params).toEqual([3]);
    });

    test('$elemMatch - array element match', () => {
      const result = translateMangoToSQL({
        items: { $elemMatch: { status: 'active', price: { $gt: 10 } } },
      });
      expect(result.whereClause).toContain('json_each');
      expect(result.whereClause).toContain('EXISTS');
    });

    test('$all - array contains all', () => {
      const result = translateMangoToSQL({ tags: { $all: ['a', 'b'] } });
      expect(result.whereClause).toContain('EXISTS');
      expect(result.whereClause).toContain('json_each');
    });
  });

  describe('Nested Fields', () => {
    test('dot notation - single level', () => {
      const result = translateMangoToSQL({ 'address.city': 'NYC' });
      expect(result.whereClause).toBe("json_extract(data, '$.address.city') = ?");
      expect(result.params).toEqual(['NYC']);
    });

    test('dot notation - deep nesting', () => {
      const result = translateMangoToSQL({ 'user.profile.settings.theme': 'dark' });
      expect(result.whereClause).toBe(
        "json_extract(data, '$.user.profile.settings.theme') = ?"
      );
      expect(result.params).toEqual(['dark']);
    });

    test('array index access', () => {
      const result = translateMangoToSQL({ 'items.0.name': 'First' });
      expect(result.whereClause).toBe("json_extract(data, '$.items[0].name') = ?");
      expect(result.params).toEqual(['First']);
    });
  });

  describe('Sort Translation', () => {
    test('single field ascending', () => {
      const result = translateMangoToSQL({}, { sort: [{ name: 'asc' }] });
      expect(result.orderByClause).toBe("json_extract(data, '$.name') ASC");
    });

    test('single field descending', () => {
      const result = translateMangoToSQL({}, { sort: [{ name: 'desc' }] });
      expect(result.orderByClause).toBe("json_extract(data, '$.name') DESC");
    });

    test('multiple fields', () => {
      const result = translateMangoToSQL({}, {
        sort: [{ status: 'asc' }, { createdAt: 'desc' }],
      });
      expect(result.orderByClause).toBe(
        "json_extract(data, '$.status') ASC, json_extract(data, '$.createdAt') DESC"
      );
    });

    test('nested field sorting', () => {
      const result = translateMangoToSQL({}, { sort: [{ 'address.city': 'asc' }] });
      expect(result.orderByClause).toBe("json_extract(data, '$.address.city') ASC");
    });
  });

  describe('Pagination', () => {
    test('skip without limit', () => {
      const result = translateMangoToSQL({}, { skip: 10 });
      expect(result.offset).toBe(10);
      expect(result.limit).toBeUndefined();
    });

    test('limit without skip', () => {
      const result = translateMangoToSQL({}, { limit: 20 });
      expect(result.limit).toBe(20);
      expect(result.offset).toBeUndefined();
    });

    test('skip and limit combined', () => {
      const result = translateMangoToSQL({}, { skip: 10, limit: 20 });
      expect(result.offset).toBe(10);
      expect(result.limit).toBe(20);
    });
  });

  describe('Edge Cases', () => {
    test('empty selector', () => {
      const result = translateMangoToSQL({});
      expect(result.whereClause).toBe('1 = 1'); // Match all
      expect(result.params).toEqual([]);
    });

    test('null values', () => {
      const result = translateMangoToSQL({ field: null });
      expect(result.whereClause).toBe("json_extract(data, '$.field') IS NULL");
    });

    test('boolean values', () => {
      const result = translateMangoToSQL({ active: true });
      expect(result.whereClause).toBe("json_extract(data, '$.active') = ?");
      expect(result.params).toEqual([1]); // SQLite uses 1/0 for booleans
    });

    test('empty string', () => {
      const result = translateMangoToSQL({ name: '' });
      expect(result.whereClause).toBe("json_extract(data, '$.name') = ?");
      expect(result.params).toEqual(['']);
    });

    test('special SQL characters (injection prevention)', () => {
      const result = translateMangoToSQL({ name: "Robert'); DROP TABLE users;--" });
      // Should use parameterized query, not string concatenation
      expect(result.whereClause).toBe("json_extract(data, '$.name') = ?");
      expect(result.params).toEqual(["Robert'); DROP TABLE users;--"]);
    });

    test('field names with special characters', () => {
      const result = translateMangoToSQL({ 'field-with-dashes': 'value' });
      expect(result.whereClause).toBe("json_extract(data, '$.field-with-dashes') = ?");
    });

    test('numeric field names', () => {
      const result = translateMangoToSQL({ '123': 'value' });
      // Numeric field names use bracket notation in JSON path
      expect(result.whereClause).toBe("json_extract(data, '$.[123]') = ?");
    });
  });

  describe('RxDB Internal Fields', () => {
    test('_deleted field', () => {
      const result = translateMangoToSQL({ _deleted: false });
      // _deleted is stored as a separate column, not in JSON
      expect(result.whereClause).toBe('deleted = ?');
      expect(result.params).toEqual([0]);
    });

    test('_rev field', () => {
      const result = translateMangoToSQL({ _rev: '1-abc123' });
      expect(result.whereClause).toBe('revision = ?');
      expect(result.params).toEqual(['1-abc123']);
    });

    test('_meta.lwt field', () => {
      const result = translateMangoToSQL({ '_meta.lwt': { $gt: 1234567890 } });
      expect(result.whereClause).toBe('last_write_time > ?');
      expect(result.params).toEqual([1234567890]);
    });
  });

  describe('Query Building', () => {
    test('buildSelectQuery - basic query', () => {
      const translated = translateMangoToSQL({ status: 'active' });
      const { sql, params } = buildSelectQuery('users', translated);

      expect(sql).toBe(`SELECT * FROM "users" WHERE json_extract(data, '$.status') = ?`);
      expect(params).toEqual(['active']);
    });

    test('buildSelectQuery - with sort and limit', () => {
      const translated = translateMangoToSQL(
        { status: 'active' },
        { sort: [{ createdAt: 'desc' }], limit: 10, skip: 5 }
      );
      const { sql, params } = buildSelectQuery('users', translated);

      expect(sql).toContain('ORDER BY');
      expect(sql).toContain('LIMIT 10');
      expect(sql).toContain('OFFSET 5');
      expect(params).toEqual(['active']);
    });

    test('buildCountQuery', () => {
      const translated = translateMangoToSQL({ status: 'active' });
      const { sql, params } = buildCountQuery('users', translated);

      expect(sql).toBe(`SELECT COUNT(*) as count FROM "users" WHERE json_extract(data, '$.status') = ?`);
      expect(params).toEqual(['active']);
    });
  });

  describe('Complex Real-World Queries', () => {
    test('typical user search query', () => {
      const result = translateMangoToSQL(
        {
          $and: [
            { _deleted: false },
            {
              $or: [
                { name: { $regex: 'john', $options: 'i' } },
                { email: { $regex: 'john', $options: 'i' } },
              ],
            },
            { status: { $in: ['active', 'pending'] } },
            { createdAt: { $gte: '2024-01-01' } },
          ],
        },
        {
          sort: [{ createdAt: 'desc' }],
          limit: 20,
          skip: 0,
        }
      );

      expect(result.params.length).toBeGreaterThan(0);
      expect(result.limit).toBe(20);
      expect(result.orderByClause).toContain('DESC');
    });

    test('inventory query with nested conditions', () => {
      const result = translateMangoToSQL({
        $and: [
          { 'product.category': 'electronics' },
          { 'stock.quantity': { $gt: 0 } },
          {
            $or: [
              { 'pricing.onSale': true },
              { 'pricing.price': { $lt: 100 } },
            ],
          },
        ],
      });

      // The value 'electronics' is a parameter, not part of the SQL string
      expect(result.whereClause).toContain('product.category');
      expect(result.params).toContain('electronics');
    });
  });
});
