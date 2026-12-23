/**
 * Every platform entry point exports getRxStorageSQLite(), using its adapter.
 */
import { describe, test, expect } from 'vitest';
import { randomToken } from 'rxdb/plugins/core';
import { RxStorageSQLite } from '../src/index.js';
import * as browser from '../src/adapters/browser/index.js';
import * as bun from '../src/adapters/bun/index.js';
import * as capacitor from '../src/adapters/capacitor/index.js';
import * as electron from '../src/adapters/electron/index.js';
import * as node from '../src/adapters/node/index.js';
import * as reactNative from '../src/adapters/react-native/index.js';
import * as tauri from '../src/adapters/tauri/index.js';
import { simpleSchema, generateTestDocs, createInsertRow } from './helpers/test-utils.js';

describe('platform entry points', () => {
  test.each([
    ['browser', browser, browser.BrowserSQLiteAdapter],
    ['bun', bun, bun.BunSQLiteAdapter],
    ['capacitor', capacitor, capacitor.CapacitorSQLiteAdapter],
    ['electron', electron, electron.ElectronSQLiteAdapter],
    ['node', node, node.NodeSQLiteAdapter],
    ['react-native', reactNative, reactNative.ReactNativeSQLiteAdapter],
    ['tauri', tauri, tauri.TauriSQLiteAdapter],
  ])('%s: getRxStorageSQLite() uses the platform adapter and the options', (_name, entry, Adapter) => {
    const options = { debug: false };
    const storage = entry.getRxStorageSQLite(options);
    expect(storage).toBeInstanceOf(RxStorageSQLite);
    const { adapterFactory, options: used } = storage as any;
    expect(adapterFactory()).toBeInstanceOf(Adapter);
    expect(used).toBe(options);
  });

  test('node: the storage works without passing an adapter', async () => {
    const storage = node.getRxStorageSQLite({ node: { inMemory: true } });
    const instance = await storage.createStorageInstance<any>({
      databaseName: `db-${randomToken(8)}`,
      collectionName: 'a',
      schema: simpleSchema,
      options: {},
      devMode: false,
      multiInstance: false,
      databaseInstanceToken: randomToken(10),
    } as any);
    const [doc] = generateTestDocs(1);
    await instance.bulkWrite([createInsertRow(doc!)] as any, 'test');
    expect(await instance.findDocumentsById([doc!.id], false)).toHaveLength(1);
    await instance.close();
  });
});
