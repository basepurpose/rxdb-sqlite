/**
 * Tauri adapter against tauri-plugin-sql's connection pool (issue #1).
 *
 * tauri-plugin-sql runs each execute/select IPC call on whichever connection
 * of an sqlx pool is idle (up to 10 by default). A transaction made of
 * separate calls (BEGIN, the writes, COMMIT) therefore spreads over several
 * connections: BEGIN leaves a transaction open on one of them, the writes
 * commit on their own on others, and COMMIT finds no transaction where it
 * lands. The fake plugin used here keeps that model over real SQLite
 * connections; see tests/helpers/fake-tauri-plugin-sql.ts.
 */
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { randomToken } from 'rxdb/plugins/core';
import { fakePlugin } from './helpers/fake-tauri-plugin-sql.js';
import { getRxStorageSQLite } from '../src/index.js';
import { getTauriAdapter } from '../src/adapters/tauri/index.js';
import {
  simpleSchema,
  generateTestDocs,
  createInsertRow,
  createUpdateRow,
  resetDocCounter,
  type TestDoc,
} from './helpers/test-utils.js';

vi.mock('@tauri-apps/plugin-sql', () => import('./helpers/fake-tauri-plugin-sql.js'));

const storage = () => getRxStorageSQLite({ adapter: getTauriAdapter });

function params(databaseName: string, collectionName: string) {
  return {
    databaseName,
    collectionName,
    schema: simpleSchema,
    options: {},
    devMode: false,
    multiInstance: false,
    databaseInstanceToken: randomToken(10),
  } as any;
}

/** Rows committed to a collection's table, read through a connection of our own. */
function committedIds(collectionName: string): string[] {
  const pool = fakePlugin.pools.at(-1)!;
  const db = new Database(pool.file, { readonly: true });
  try {
    const table = `${collectionName}-${simpleSchema.version}`;
    return (db.prepare(`SELECT id FROM "${table}" ORDER BY id`).all() as { id: string }[]).map((r) => r.id);
  } finally {
    db.close();
  }
}

const openTransactions = () => fakePlugin.pools.flatMap((p) => p.openTransactions());

describe('Tauri adapter on a pooled tauri-plugin-sql connection', () => {
  beforeEach(() => {
    fakePlugin.reset();
    resetDocCounter();
  });
  afterEach(() => {
    fakePlugin.reset();
  });

  for (const pool of [10, 1]) {
    test(`concurrent writes from two collections all commit (pool of ${pool})`, async () => {
      fakePlugin.maxConnections = pool;
      const name = `tauri-pool-${randomToken(6)}`;
      const s = storage();
      const [a, b] = await Promise.all([
        s.createStorageInstance<TestDoc>(params(name, 'alpha')),
        s.createStorageInstance<TestDoc>(params(name, 'beta')),
      ]);

      const written = { alpha: [] as string[], beta: [] as string[] };
      const failures: unknown[] = [];
      await Promise.all(
        (['alpha', 'beta'] as const).flatMap((col) =>
          Array.from({ length: 5 }, async (_, round) => {
            const docs = generateTestDocs(10, (i) => ({ id: `${col}-${round}-${i}` }));
            const instance = col === 'alpha' ? a : b;
            try {
              const res = await instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'test');
              expect(res.error).toEqual([]);
              written[col].push(...docs.map((d) => d.id));
            } catch (err) {
              failures.push(err);
            }
          })
        )
      );

      expect(failures.map((e) => String((e as Error).message ?? e))).toEqual([]);
      expect(openTransactions()).toEqual([]);
      expect(committedIds('alpha')).toEqual([...written.alpha].sort());
      expect(committedIds('beta')).toEqual([...written.beta].sort());

      await a.close();
      await b.close();
    });
  }

  test('a write that fails is rolled back, leaves no transaction open, and later writes work', async () => {
    const name = `tauri-fail-${randomToken(6)}`;
    const s = storage();
    const people = await s.createStorageInstance<TestDoc>(params(name, 'people'));
    // Grow the pool the way app start-up does: several calls at once.
    await Promise.all(Array.from({ length: 6 }, () => people.findDocumentsById(['x'], false)));

    let inserts = 0;
    fakePlugin.failOn = (sql) => sql.startsWith('INSERT') && ++inserts === 3;
    const docs = generateTestDocs(5, (i) => ({ id: `fail-${i}` }));
    await expect(people.bulkWrite(docs.map((d) => createInsertRow(d)), 'test')).rejects.toThrow(/locked/);
    fakePlugin.failOn = null;

    expect(openTransactions()).toEqual([]);
    expect(committedIds('people')).toEqual([]);

    const later = generateTestDocs(5, (i) => ({ id: `later-${i}` }));
    const res = await people.bulkWrite(later.map((d) => createInsertRow(d)), 'test');
    expect(res.error).toEqual([]);
    expect(committedIds('people')).toEqual(later.map((d) => d.id).sort());
    expect(openTransactions()).toEqual([]);

    await people.close();
  });

  test('a bulkWrite is one read and one write call, whatever its size', async () => {
    const name = `tauri-calls-${randomToken(6)}`;
    const people = await storage().createStorageInstance<TestDoc>(params(name, 'people'));
    const docs = generateTestDocs(200, (i) => ({ id: `calls-${i}` }));

    const before = fakePlugin.log.length;
    const res = await people.bulkWrite(docs.map((d) => createInsertRow(d)), 'test');
    const calls = fakePlugin.log.slice(before);

    expect(res.error).toEqual([]);
    expect(calls.filter((c) => c.sql.startsWith('SELECT'))).toHaveLength(1);
    expect(calls.filter((c) => c.sql === 'BEGIN IMMEDIATE')).toHaveLength(1);
    expect(calls.filter((c) => c.sql === 'COMMIT')).toHaveLength(1);
    // Every statement of the transaction ran on the connection that began it.
    const begin = calls.findIndex((c) => c.sql === 'BEGIN IMMEDIATE');
    const commit = calls.findIndex((c) => c.sql === 'COMMIT');
    expect(new Set(calls.slice(begin, commit + 1).map((c) => c.conn)).size).toBe(1);
    expect(committedIds('people')).toHaveLength(200);

    await people.close();
  });

  test('a document written twice in one bulkWrite: the second write sees the first', async () => {
    const name = `tauri-twice-${randomToken(6)}`;
    const people = await storage().createStorageInstance<TestDoc>(params(name, 'people'));
    const [doc] = generateTestDocs(1, () => ({ id: 'twice' }));
    const insert = createInsertRow(doc!);
    const first = { ...insert.document, _rev: '1-a' };
    const update = createUpdateRow({ ...doc!, name: 'second' } as TestDoc, first);
    update.document._rev = '2-b';

    const res = await people.bulkWrite([{ document: first }, update], 'test');
    expect(res.error).toEqual([]);
    const [stored] = await people.findDocumentsById(['twice'], false);
    expect(stored?._rev).toBe('2-b');
    expect(stored?.name).toBe('second');

    // A stale write in the same bulk still conflicts.
    const stale = createUpdateRow({ ...doc!, name: 'stale' } as TestDoc, first);
    const res2 = await people.bulkWrite([stale], 'test');
    expect(res2.error.map((e) => e.status)).toEqual([409]);

    await people.close();
  });

  test('a write that meets a transaction left open on its connection rolls it back and succeeds', async () => {
    // One connection, so the write is certain to land on the one left open.
    fakePlugin.maxConnections = 1;
    const name = `tauri-stale-${randomToken(6)}`;
    const people = await storage().createStorageInstance<TestDoc>(params(name, 'people'));
    fakePlugin.pools.at(-1)!.leaveTransactionOpen();

    for (let round = 0; round < 4; round++) {
      const docs = generateTestDocs(3, (i) => ({ id: `stale-${round}-${i}` }));
      const res = await people.bulkWrite(docs.map((d) => createInsertRow(d)), 'test');
      expect(res.error).toEqual([]);
    }
    expect(committedIds('people')).toHaveLength(12);
    expect(openTransactions()).toEqual([]);

    await people.close();
  });
});
