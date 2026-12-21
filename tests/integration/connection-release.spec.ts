/**
 * One connection per database, released when its last instance is closed
 * or removed.
 *
 * - remove() released nothing: a schema migration removes the old
 *   collection's instance, so after a migration the connection stayed open
 *   when the database was closed, and the next database of that name in
 *   the process reused it.
 * - Closing an instance twice released its share twice, so the connection
 *   could close under instances still using it.
 * - Instances created at the same time for a new database each opened a
 *   connection of their own.
 */
import { describe, test, expect } from 'vitest';
import { tmpdir } from 'node:os';
import { createRxDatabase, addRxPlugin, type RxJsonSchema } from 'rxdb';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { randomToken } from 'rxdb/plugins/core';
import { getRxStorageSQLite, isDatabaseOpen } from '../../src/index.js';
import { getNodeAdapter } from '../../src/adapters/node/index.js';
import { simpleSchema } from '../helpers/test-utils.js';

addRxPlugin(RxDBMigrationSchemaPlugin);

const path = tmpdir();
/** RxDB 15 closes a database with destroy(), 16 and later with close(). */
const closeDatabase = (db: any): Promise<unknown> => (db.close ?? db.destroy).call(db);
const uniqueName = (what: string) => `release-${what}-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/** A storage whose adapter factory counts the connections it makes. */
function countingStorage(failFirstOpen = false) {
  const made = { count: 0 };
  const factory = (options: any) => {
    made.count++;
    const adapter: any = getNodeAdapter(options);
    if (failFirstOpen && made.count === 1) {
      adapter.open = async () => {
        throw new Error('unable to open database file');
      };
    }
    return adapter;
  };
  const storage = getRxStorageSQLite({ adapter: factory, node: { inMemory: false, path } } as any);
  return { storage, made };
}

const params = (databaseName: string, collectionName: string) => ({
  databaseName,
  collectionName,
  schema: simpleSchema,
  options: {},
  devMode: false,
  multiInstance: false,
  databaseInstanceToken: randomToken(10),
});

type HeroV0 = { id: string; name: string };
type Hero = HeroV0 & { level: number };
const v0: RxJsonSchema<HeroV0> = {
  version: 0,
  primaryKey: 'id',
  type: 'object',
  properties: { id: { type: 'string', maxLength: 100 }, name: { type: 'string' } },
  required: ['id', 'name'],
};
const v1: RxJsonSchema<Hero> = {
  ...v0,
  version: 1,
  properties: { ...v0.properties, level: { type: 'number' } },
  required: ['id', 'name'],
};

describe('connection release', () => {
  test('a database closed after a schema migration releases its connection', async () => {
    const name = uniqueName('migration');
    const { storage } = countingStorage();

    let db = await createRxDatabase({ name, storage, multiInstance: false });
    const v0Collections = await db.addCollections({ heroes: { schema: v0 } });
    await v0Collections.heroes.insert({ id: 'a', name: 'A' });
    await closeDatabase(db);
    expect(isDatabaseOpen(name)).toBe(false);

    db = await createRxDatabase({ name, storage, multiInstance: false });
    const v1Collections = await db.addCollections({
      heroes: { schema: v1, migrationStrategies: { 1: (doc: HeroV0): Hero => ({ ...doc, level: 1 }) } },
    });
    expect((await v1Collections.heroes.findOne('a').exec())?.level).toBe(1);
    await closeDatabase(db);

    expect(isDatabaseOpen(name)).toBe(false);
  });

  test('closing an instance twice releases its share once', async () => {
    const name = uniqueName('twice');
    const { storage } = countingStorage();
    const a = await storage.createStorageInstance(params(name, 'a') as any);
    const b = await storage.createStorageInstance(params(name, 'b') as any);

    await a.close();
    await a.close();
    // b still holds the connection.
    expect(isDatabaseOpen(name)).toBe(true);

    await b.close();
    expect(isDatabaseOpen(name)).toBe(false);
  });

  test('remove() releases its share', async () => {
    const name = uniqueName('remove');
    const { storage } = countingStorage();
    const a = await storage.createStorageInstance(params(name, 'a') as any);
    const b = await storage.createStorageInstance(params(name, 'b') as any);

    await b.remove();
    expect(isDatabaseOpen(name)).toBe(true);
    await a.close();
    expect(isDatabaseOpen(name)).toBe(false);
  });

  test('instances created at the same time share one connection', async () => {
    const name = uniqueName('together');
    const { storage, made } = countingStorage();
    const instances = await Promise.all(
      ['a', 'b', 'c'].map((c) => storage.createStorageInstance(params(name, c) as any))
    );
    expect(made.count).toBe(1);
    await Promise.all(instances.map((i) => i.close()));
    expect(isDatabaseOpen(name)).toBe(false);
  });

  test('a connection that failed to open is forgotten, and the next instance opens one', async () => {
    const name = uniqueName('failed');
    const { storage, made } = countingStorage(true);
    await expect(storage.createStorageInstance(params(name, 'a') as any)).rejects.toThrow(
      /unable to open/
    );
    expect(isDatabaseOpen(name)).toBe(false);

    const b = await storage.createStorageInstance(params(name, 'b') as any);
    expect(made.count).toBe(2);
    await b.close();
    expect(isDatabaseOpen(name)).toBe(false);
  });
});
