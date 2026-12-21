/**
 * Change events for writes that involve deleted documents.
 *
 * RxDB's own storages categorize writes this way (categorizeBulkWriteRows in
 * rxdb/rx-storage-helper), and RxQuery's event-reduce relies on it: an event
 * says what changed for a query over the non-deleted documents.
 *
 *   new document, deleted      -> no event
 *   new document, live         -> INSERT
 *   deleted -> live (restore)  -> INSERT
 *   live -> live               -> UPDATE
 *   live -> deleted            -> DELETE
 *   deleted -> deleted         -> DELETE
 *
 * Found in an app: after signing in again, the first pull brought every
 * document, deletions included. Each deleted one was announced as an INSERT,
 * so queries already open showed every document ever deleted until the app
 * restarted.
 */

import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import type { RxStorageChangeEvent, RxDocumentData, RxCollection } from 'rxdb';
import { createRxDatabase, addRxPlugin } from 'rxdb';
import { replicateRxCollection } from 'rxdb/plugins/replication';
import { RxDBDevModePlugin } from 'rxdb/plugins/dev-mode';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import { getRxStorageSQLite } from '../../src/index.js';
import { getNodeAdapter } from '../../src/adapters/node/index.js';
import {
  createTestInstance,
  generateTestDoc,
  createInsertRow,
  createUpdateRow,
  createDeleteRow,
  resetDocCounter,
  type TestContext,
  type TestDoc,
} from '../helpers/index.js';

addRxPlugin(RxDBDevModePlugin);

const tick = () => new Promise((r) => setTimeout(r, 10));

describe('Change events for deleted documents', () => {
  let ctx: TestContext;
  let events: RxStorageChangeEvent<RxDocumentData<TestDoc>>[];
  let unsubscribe: () => void;

  beforeEach(async () => {
    resetDocCounter();
    ctx = await createTestInstance();
    events = [];
    const sub = ctx.instance.changeStream().subscribe((bulk) => events.push(...bulk.events));
    unsubscribe = () => sub.unsubscribe();
  });

  afterEach(async () => {
    unsubscribe();
    await ctx.cleanup();
  });

  const read = async (id: string) => (await ctx.instance.findDocumentsById([id], true))[0]!;

  test('a new document written deleted emits no event, and is stored', async () => {
    const row = createInsertRow(generateTestDoc({ id: 'pulled-deleted' }));
    row.document._deleted = true;
    const result = await ctx.instance.bulkWrite([row], 'test');
    await tick();

    expect(result.error).toHaveLength(0);
    expect(events).toHaveLength(0);
    expect((await read('pulled-deleted'))._deleted).toBe(true);
  });

  test('a deleted document written live again emits INSERT', async () => {
    const row = createInsertRow(generateTestDoc({ id: 'restored' }));
    row.document._deleted = true;
    await ctx.instance.bulkWrite([row], 'setup');
    const deleted = await read('restored');
    events.length = 0;

    const restore = createUpdateRow(
      { id: 'restored', name: 'Back', age: 30, status: 'active' },
      deleted,
    );
    await ctx.instance.bulkWrite([restore], 'test');
    await tick();

    expect(events).toHaveLength(1);
    expect(events[0]!.operation).toBe('INSERT');
    expect(events[0]!.documentData._deleted).toBe(false);
    expect(events[0]!.previousDocumentData).toBeUndefined();
  });

  test('a deleted document written deleted again emits DELETE', async () => {
    await ctx.instance.bulkWrite([createInsertRow(generateTestDoc({ id: 'twice' }))], 'setup');
    await ctx.instance.bulkWrite([createDeleteRow(await read('twice'))], 'setup');
    const deleted = await read('twice');
    events.length = 0;

    await ctx.instance.bulkWrite([createDeleteRow(deleted)], 'test');
    await tick();

    expect(events).toHaveLength(1);
    expect(events[0]!.operation).toBe('DELETE');
    expect(events[0]!.previousDocumentData!._deleted).toBe(true);
  });

  test('a mixed bulk emits only the events that change what a query sees', async () => {
    const live = createInsertRow(generateTestDoc({ id: 'live' }));
    const gone = createInsertRow(generateTestDoc({ id: 'gone' }));
    gone.document._deleted = true;
    await ctx.instance.bulkWrite([live, gone], 'test');
    await tick();

    expect(events.map((e) => [e.documentId, e.operation])).toEqual([['live', 'INSERT']]);
  });
});

describe('An open query during a pull of deletions', () => {
  test('shows only the live documents, then follows a delete and a restore', async () => {
    const schema = {
      version: 0,
      primaryKey: 'id',
      type: 'object',
      properties: {
        id: { type: 'string', maxLength: 50 },
        n: { type: 'number' },
      },
      required: ['id', 'n'],
    } as const;
    const server = Array.from({ length: 30 }, (_, i) => ({
      id: 'd' + String(i).padStart(3, '0'),
      n: i,
      _deleted: i % 3 === 0,
    }));

    const db = await createRxDatabase<{ docs: RxCollection<{ id: string; n: number }> }>({
      name: 'pull-deleted-' + Math.random().toString(36).slice(2),
      storage: wrappedValidateAjvStorage({
        storage: getRxStorageSQLite({
          adapter: getNodeAdapter,
          node: { inMemory: true },
        }),
      }),
      multiInstance: false,
    });
    await db.addCollections({ docs: { schema } });

    let open = -1;
    const sub = db.docs.find().$.subscribe((d) => (open = d.length));
    await tick();

    const replication = replicateRxCollection({
      collection: db.docs,
      replicationIdentifier: 'pull-deleted',
      live: false,
      pull: {
        batchSize: 100,
        handler: async (checkpoint: any, limit: number) => {
          const start = checkpoint?.i ?? 0;
          const documents = server.slice(start, start + limit);
          return {
            documents: documents as any,
            checkpoint: { i: start + documents.length },
          };
        },
      },
    });
    await replication.awaitInitialReplication();
    await tick();
    expect(open).toBe(20);
    expect(await db.docs.count().exec()).toBe(20);

    const doc = await db.docs.findOne('d001').exec();
    const before = doc!.toJSON();
    await doc!.remove();
    await tick();
    expect(open).toBe(19);

    await db.docs.upsert({ ...before });
    await tick();
    expect(open).toBe(20);

    sub.unsubscribe();
    await replication.cancel();
    await db.remove();
  });
});
