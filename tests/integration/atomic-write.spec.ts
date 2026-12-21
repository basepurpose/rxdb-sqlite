/**
 * bulkWrite is all or nothing.
 *
 * A row that fails with an SQL error (not a conflict) fails the whole write:
 * it rejects, nothing of it is written, and no change event is emitted.
 * Before, such a row was reported as a per-row error with status 500 while
 * the other rows stayed written. RxDB treats a non-409 row error as fatal
 * and retries the write as a whole, so the batch was half written without
 * the caller's bookkeeping: a schema migration interrupted that way looped
 * forever on the next start.
 *
 * And a write has its transaction to itself: the instances of a database
 * share one connection, and a write that began while another collection's
 * was open joined that transaction, so a rollback of one undid the other.
 */
import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { randomToken } from 'rxdb/plugins/core';
import { createRealSQLiteAdapter, type RealSQLiteAdapter } from '../helpers/real-sqlite-adapter.js';
import { createSQLiteStorageInstance } from '../../src/rx-storage-instance-sqlite.js';
import {
  simpleSchema,
  generateTestDocs,
  createInsertRow,
  resetDocCounter,
  type TestDoc,
} from '../helpers/test-utils.js';

describe('bulkWrite is all or nothing', () => {
  let adapter: RealSQLiteAdapter;
  const databaseName = `atomic-${Date.now()}`;
  const open = (collectionName: string) =>
    createSQLiteStorageInstance<TestDoc>(
      { name: 'sqlite', rxdbVersion: '16.0.0' } as any,
      {
        databaseName,
        collectionName,
        schema: simpleSchema,
        options: {} as any,
        devMode: false,
        multiInstance: false,
        databaseInstanceToken: randomToken(10),
      },
      adapter,
    );

  /** The nth INSERT into a table fails, as SQLite does when the table is locked. */
  const failInsert = (table: string, n: number) => {
    const exec = adapter.exec.bind(adapter);
    let seen = 0;
    adapter.exec = (async (sql: string, params?: unknown[]) => {
      if (sql.startsWith('INSERT') && sql.includes(`"${table}`) && ++seen === n) {
        throw new Error('database table is locked');
      }
      return exec(sql, params);
    }) as any;
    return () => {
      adapter.exec = exec as any;
    };
  };

  const count = async (instance: any) =>
    (
      await instance.query({
        query: { selector: {}, skip: 0, sort: [{ id: 'asc' }] },
        queryPlan: {} as any,
      })
    ).documents.length;

  beforeEach(async () => {
    resetDocCounter();
    adapter = createRealSQLiteAdapter();
    await adapter.open(databaseName);
  });

  afterEach(async () => {
    await adapter.close();
  });

  test('a row that fails rejects the write and leaves none of its rows', async () => {
    const instance = await open('people');
    const events: unknown[] = [];
    const sub = instance.changeStream().subscribe((bulk) => events.push(...bulk.events));
    const restore = failInsert('people', 3);

    await expect(
      instance.bulkWrite(generateTestDocs(5).map(createInsertRow), 'test'),
    ).rejects.toThrow(/SQLITE_WRITE_FAILED.*rolled back.*database table is locked/);
    restore();

    expect(await count(instance)).toBe(0);
    expect(events).toEqual([]);

    // The same write, retried, goes through whole.
    const docs = generateTestDocs(5);
    const result = await instance.bulkWrite(docs.map(createInsertRow), 'test');
    expect(result.error).toEqual([]);
    expect(await count(instance)).toBe(5);
    expect(events.length).toBe(5);

    sub.unsubscribe();
    await instance.close();
  });

  test('a conflict is still a per-row 409 and the other rows are written', async () => {
    const instance = await open('people');
    const [first] = generateTestDocs(1);
    await instance.bulkWrite([createInsertRow(first!)], 'test');

    const result = await instance.bulkWrite(
      [createInsertRow(first!), ...generateTestDocs(2).map(createInsertRow)],
      'test',
    );
    expect(result.error.map((e) => e.status)).toEqual([409]);
    expect(await count(instance)).toBe(3);
    await instance.close();
  });

  test("another collection's write is not undone by this one's rollback", async () => {
    const people = await open('people');
    const pets = await open('pets');
    const restore = failInsert('people', 4);

    // Started together: each yields between its rows.
    const [failed, written] = await Promise.allSettled([
      people.bulkWrite(generateTestDocs(6).map(createInsertRow), 'test'),
      pets.bulkWrite(generateTestDocs(6).map(createInsertRow), 'test'),
    ]);
    restore();

    expect(failed.status).toBe('rejected');
    expect(written.status).toBe('fulfilled');
    expect((written as PromiseFulfilledResult<any>).value.error).toEqual([]);
    expect(await count(people)).toBe(0);
    expect(await count(pets)).toBe(6);

    await people.close();
    await pets.close();
  });
});
