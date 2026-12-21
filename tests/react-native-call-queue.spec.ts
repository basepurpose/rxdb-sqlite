/**
 * React Native adapter: one call at a time on the connection.
 *
 * expo-sqlite runs each native call on a thread pool, and getAllAsync is
 * several of them (prepare, execute, fetch, finalize). SQLite refuses a
 * DROP TABLE while any statement on the connection is open ("database table
 * is locked"). This fake expo-sqlite keeps those rules, with each step
 * taking a random moment, so overlapping calls interleave as they can on a
 * phone.
 */
import { describe, test, expect, vi, beforeEach } from 'vitest';

const state = { openStatements: 0, inTransaction: false, closed: false, log: [] as string[] };
const pause = () => new Promise((r) => setTimeout(r, Math.random() * 3));

const fakeDb = {
  async execAsync(sql: string) {
    await pause();
    if (state.closed) throw new Error('database is closed');
    if (/^DROP/i.test(sql) && state.openStatements > 0) throw new Error('database table is locked');
    if (sql === 'BEGIN') {
      if (state.inTransaction) throw new Error('cannot start a transaction within a transaction');
      state.inTransaction = true;
    }
    if (sql === 'COMMIT' || sql === 'ROLLBACK') state.inTransaction = false;
    state.log.push(sql);
  },
  async runAsync(sql: string) {
    await pause();
    state.log.push(sql);
    return { changes: 1, lastInsertRowId: 1 };
  },
  async getAllAsync(sql: string) {
    await pause();
    state.openStatements++; // prepare + execute
    await pause();
    await pause(); // fetch
    state.openStatements--; // finalize
    state.log.push(sql);
    return [];
  },
  async isInTransactionAsync() {
    return state.inTransaction;
  },
  async closeAsync() {
    await pause();
    state.closed = true;
  },
  async withTransactionAsync(fn: () => Promise<unknown>) {
    await this.execAsync('BEGIN');
    try {
      const r = await fn();
      await this.execAsync('COMMIT');
      return r;
    } catch (e) {
      await this.execAsync('ROLLBACK');
      throw e;
    }
  },
};

vi.mock('expo-sqlite', () => ({
  openDatabaseAsync: async () => fakeDb,
  deleteDatabaseAsync: async () => undefined,
}));

const { ReactNativeSQLiteAdapter } = await import('../src/adapters/react-native/index.js');

async function openAdapter() {
  const a = new ReactNativeSQLiteAdapter();
  await a.open('test');
  state.log.length = 0;
  return a;
}

describe('React Native adapter: one call at a time', () => {
  beforeEach(() => {
    Object.assign(state, { openStatements: 0, inTransaction: false, closed: false, log: [] });
  });

  test('a DROP never lands during another read (several collections migrating at once)', async () => {
    const a = await openAdapter();
    const work: Promise<unknown>[] = [];
    for (let i = 0; i < 20; i++) {
      work.push(a.query(`SELECT * FROM "c${i % 3}"`, []));
      work.push(a.exec(`DROP TABLE IF EXISTS "old${i}"`));
      work.push(
        a.transaction(async () => {
          await a.query('SELECT * FROM "c0" WHERE id = ?', ['x']);
          await a.exec('INSERT INTO "c0" VALUES (?)', ['x']);
        })
      );
    }
    // Every call settles before asserting, so a failure here can't leak
    // into the next test.
    const failed = (await Promise.allSettled(work)).filter((r) => r.status === 'rejected');
    expect(failed.map((r) => String((r as PromiseRejectedResult).reason))).toEqual([]);
    expect(state.log.filter((s) => s.startsWith('DROP'))).toHaveLength(20);
    expect(state.log.filter((s) => s === 'COMMIT')).toHaveLength(20);
  });

  test('a transaction runs its own statements in order and commits', async () => {
    const a = await openAdapter();
    const result = await a.transaction(async () => {
      await a.query('SELECT 1', []);
      await a.exec('INSERT INTO "t" VALUES (?)', [1]);
      return 'done';
    });
    expect(result).toBe('done');
    expect(state.log).toEqual(['BEGIN', 'SELECT 1', 'INSERT INTO "t" VALUES (?)', 'COMMIT']);
  });

  test('a failed transaction rolls back, reports its own error, and the next one runs', async () => {
    const a = await openAdapter();
    await expect(
      a.transaction(async () => {
        await a.exec('INSERT INTO "t" VALUES (?)', [1]);
        throw new Error('boom');
      })
    ).rejects.toThrow('boom');
    await a.transaction(async () => {
      await a.query('SELECT 1', []);
    });
    expect(state.log).toEqual(['BEGIN', 'INSERT INTO "t" VALUES (?)', 'ROLLBACK', 'BEGIN', 'SELECT 1', 'COMMIT']);
  });

  test('close waits for queued calls; a call after it fails as not open', async () => {
    const a = await openAdapter();
    const reads = [a.query('SELECT 1', []), a.query('SELECT 2', [])];
    const closing = a.close();
    await Promise.all(reads);
    await closing;
    expect(state.log).toEqual(['SELECT 1', 'SELECT 2']);
    expect(state.closed).toBe(true);
    await expect(a.query('SELECT 3', [])).rejects.toThrow(/not open/);
  });
});
