import type { SQLiteStatement } from '../types/index.js';

const VALUES_ROW = /\bVALUES\s*(\(\s*\?(?:\s*,\s*\?)*\s*\))/g;

/**
 * Merge neighbouring statements that are the same `INSERT … VALUES (?, …)`
 * into one that inserts all their rows. The order of the rows is kept, so a
 * document written twice in a batch ends as its last write. Any other
 * statement is left as it is.
 *
 * @param maxParams - Bound parameters per statement. SQLite allows 32766
 *   since 3.32, and 999 before.
 */
export function mergeRows(statements: SQLiteStatement[], maxParams = 999): SQLiteStatement[] {
  const merged: SQLiteStatement[] = [];
  for (let i = 0; i < statements.length; ) {
    const { sql, params } = statements[i]!;
    const max = params.length > 0 ? Math.floor(maxParams / params.length) : 1;
    let end = i + 1;
    while (end < statements.length && end - i < max && statements[end]!.sql === sql) end++;

    const rows = statements.slice(i, end);
    const values = /^\s*INSERT\b/i.test(sql) ? [...sql.matchAll(VALUES_ROW)] : [];
    if (rows.length > 1 && values.length === 1) {
      const row = values[0]![1]!;
      const rowEnd = values[0]!.index! + values[0]![0].length;
      merged.push({
        sql: sql.slice(0, rowEnd) + `, ${row}`.repeat(rows.length - 1) + sql.slice(rowEnd),
        params: rows.flatMap((r) => r.params),
      });
    } else {
      merged.push(...rows);
    }
    i = end;
  }
  return merged;
}
