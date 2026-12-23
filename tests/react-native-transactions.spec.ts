/**
 * React Native adapter: transactions, over a real SQLite file.
 *
 * The storage instances of a database share one connection, so a transaction
 * left open, or another collection's statement run inside one, affects them
 * all. The fake expo-sqlite runs better-sqlite3 and can fail a statement;
 * what was really saved is read through a second connection.
 */
import { describe, test, expect, vi, beforeEach, afterAll } from 'vitest';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomToken } from 'rxdb/plugins/core';
import { simpleSchema, generateTestDocs, createInsertRow } from './helpers/test-utils.js';

const dir = mkdtempSync(join(tmpdir(), 'rxdb-sqlite-rn-'));
const fake = {
  /** Statements that fail, once each, without reaching SQLite. */
  failOnce: [] as string[],
  /** A write with this parameter fails. */
  failOnParam: null as string | null,
  /** Called once, when the next INSERT runs. */
  onInsert: null as (() => void) | null,
};
const pause = () => new Promise((r) => setTimeout(r, 1));

vi.mock('expo-sqlite', () => ({
  openDatabaseAsync: async (name: string) => {
    const db = new Database(join(dir, name));
    return {
      async execAsync(sql: string) {
        await pause();
        const i = fake.failOnce.indexOf(sql);
        if (i >= 0) {
          fake.failOnce.splice(i, 1);
          throw new Error(`${sql} failed: disk I/O error`);
        }
        db.exec(sql);
      },
      async runAsync(sql: string, ...params: unknown[]) {
        await pause();
        if (/^\s*INSERT/i.test(sql)) {
          const onInsert = fake.onInsert;
          fake.onInsert = null;
          onInsert?.();
        }
        if (fake.failOnParam !== null && params.includes(fake.failOnParam)) {
          throw new Error('write failed');
        }
        const result = db.prepare(sql).run(...params);
        return { changes: result.changes, lastInsertRowId: Number(result.lastInsertRowid) };
      },
      async getAllAsync(sql: string, ...params: unknown[]) {
        await pause();
        return db.prepare(sql).all(...params);
      },
      async isInTransactionAsync() {
        return db.inTransaction;
      },
      async closeAsync() {
        db.close();
      },
    };
  },
  deleteDatabaseAsync: async () => undefined,
}));

const { getRxStorageSQLite, ReactNativeSQLiteAdapter } = await import(
  '../src/adapters/react-native/index.js'
);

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

/** Ids committed to a collection's table. */
function committedIds(databaseName: string, collectionName: string): string[] {
  const db = new Database(join(dir, `${databaseName}.db`), { readonly: true });
  try {
    const rows = db.prepare(`SELECT id FROM "${collectionName}-${simpleSchema.version}" ORDER BY id`).all();
    return (rows as { id: string }[]).map((r) => r.id);
  } finally {
    db.close();
  }
}

describe('React Native adapter: transactions', () => {
  beforeEach(() => {
    Object.assign(fake, { failOnce: [], failOnParam: null, onInsert: null });
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  test.each([
    ['COMMIT fails', ['COMMIT']],
    ['COMMIT and its ROLLBACK fail', ['COMMIT', 'ROLLBACK']],
  ])('%s: the write reports the COMMIT error, and the next write is saved', async (_name, failOnce) => {
    const name = `db-${randomToken(8)}`;
    const instance = await getRxStorageSQLite().createStorageInstance<any>(params(name, 'a'));
    const [first, second] = generateTestDocs(2);

    fake.failOnce = [...failOnce];
    await expect(instance.bulkWrite([createInsertRow(first!)] as any, 'test')).rejects.toThrow(
      /COMMIT failed/
    );

    const result = await instance.bulkWrite([createInsertRow(second!)] as any, 'test');
    expect(result.error).toEqual([]);
    expect(fake.failOnce).toEqual([]);
    expect(committedIds(name, 'a')).toEqual([second!.id]);
    await instance.close();
  });

  test('a leftover transaction does not stay counted as pending', async () => {
    const adapter = new ReactNativeSQLiteAdapter();
    await adapter.open(`db-${randomToken(8)}`);
    fake.failOnce = ['COMMIT', 'ROLLBACK'];
    await expect(adapter.transaction(async () => undefined)).rejects.toThrow(/COMMIT failed/);
    await adapter.transaction(async () => undefined);
    expect(adapter.getTransactionQueueState()).toMatchObject({
      pendingCount: 0,
      inProgress: false,
      depth: 0,
    });
    await adapter.close();
  });

  test("a collection created during another collection's failing write keeps its table", async () => {
    const name = `db-${randomToken(8)}`;
    const storage = getRxStorageSQLite();
    const a = await storage.createStorageInstance<any>(params(name, 'a'));
    const docs = generateTestDocs(6);

    let creating: Promise<any> | undefined;
    fake.onInsert = () => {
      creating = storage.createStorageInstance<any>(params(name, 'b'));
      creating.catch(() => undefined); // asserted below
    };
    fake.failOnParam = docs[4]!.id;
    await expect(
      a.bulkWrite(docs.slice(0, 5).map((d) => createInsertRow(d)) as any, 'test')
    ).rejects.toThrow(/write failed/);
    fake.failOnParam = null;

    const b = await creating!;
    const result = await b.bulkWrite([createInsertRow(docs[5]!)] as any, 'test');
    expect(result.error).toEqual([]);
    expect(committedIds(name, 'a')).toEqual([]);
    expect(committedIds(name, 'b')).toEqual([docs[5]!.id]);
    await a.close();
    await b.close();
  });
});
