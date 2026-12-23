import { describe, test, expect } from 'vitest';
import { mergeRows } from '../src/adapters/merge-rows.js';

const insert = 'INSERT INTO "t" (id, n)\n VALUES (?, ?)';
const upsert = `${insert} ON CONFLICT(id) DO UPDATE SET n = excluded.n`;

describe('mergeRows', () => {
  test('merges neighbouring rows of the same insert, and keeps what follows VALUES', () => {
    expect(
      mergeRows([
        { sql: upsert, params: ['a', 1] },
        { sql: upsert, params: ['b', 2] },
        { sql: upsert, params: ['a', 3] },
      ])
    ).toEqual([
      {
        sql: 'INSERT INTO "t" (id, n)\n VALUES (?, ?), (?, ?), (?, ?) ON CONFLICT(id) DO UPDATE SET n = excluded.n',
        params: ['a', 1, 'b', 2, 'a', 3],
      },
    ]);
  });

  test('keeps the order of different statements', () => {
    const batch = [
      { sql: insert, params: ['a', 1] },
      { sql: upsert, params: ['a', 2] },
      { sql: insert, params: ['b', 3] },
    ];
    expect(mergeRows(batch)).toEqual(batch);
  });

  test('stays within the parameter limit', () => {
    const batch = Array.from({ length: 5 }, (_, i) => ({ sql: insert, params: [`${i}`, i] }));
    const merged = mergeRows(batch, 5);
    expect(merged.map((s) => s.params.length)).toEqual([4, 4, 2]);
    expect(merged.flatMap((s) => s.params)).toEqual(batch.flatMap((s) => s.params));
  });

  test('leaves other statements, and an insert it cannot read for certain, as they are', () => {
    const twice = (sql: string) => [
      { sql, params: ['a'] },
      { sql, params: ['b'] },
    ];
    for (const sql of [
      'DELETE FROM "t" WHERE id = ?',
      'INSERT INTO "t VALUES (?)" (id) VALUES (?)',
      'INSERT INTO "t" (id, n) VALUES (?, 1)',
    ]) {
      expect(mergeRows(twice(sql))).toEqual(twice(sql));
    }
  });
});
