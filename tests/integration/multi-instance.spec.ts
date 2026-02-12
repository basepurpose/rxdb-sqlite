/**
 * Multi-Instance Tests
 *
 * Tests for multiple storage instances sharing the same database.
 * This verifies connection pooling and proper resource management.
 */

import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { randomCouchString } from 'rxdb/plugins/core';
import { closeAllSQLiteConnections } from '../../src/rx-storage-sqlite.js';
import { createSQLiteStorageInstance } from '../../src/rx-storage-instance-sqlite.js';
import { createRealSQLiteAdapter } from '../helpers/real-sqlite-adapter.js';
import {
  generateTestDoc,
  createInsertRow,
  assertNoErrors,
  resetDocCounter,
  simpleSchema,
  testQuery,
} from '../helpers/test-utils.js';
import type { RxStorageInstanceSQLite } from '../../src/rx-storage-instance-sqlite.js';
import type { TestDoc } from '../helpers/test-utils.js';

describe('Multi-Instance Tests', () => {
  beforeEach(() => {
    resetDocCounter();
  });

  afterEach(async () => {
    await closeAllSQLiteConnections();
  });

  // ============================================
  // Multiple Collections Same Database
  // ============================================

  describe('Multiple Collections', () => {
    test('creates multiple collections on same database', async () => {
      const dbName = `multi-col-${Date.now()}`;
      const adapter = createRealSQLiteAdapter();
      await adapter.open(dbName);

      // Create first collection
      const instance1 = await createSQLiteStorageInstance<TestDoc>(
        { name: 'sqlite', rxdbVersion: '15.0.0' },
        {
          databaseName: dbName,
          collectionName: 'users',
          schema: simpleSchema,
          options: {} as any,
          devMode: true,
          multiInstance: false,
          databaseInstanceToken: randomCouchString(10),
        },
        adapter
      );

      // Create second collection
      const instance2 = await createSQLiteStorageInstance<TestDoc>(
        { name: 'sqlite', rxdbVersion: '15.0.0' },
        {
          databaseName: dbName,
          collectionName: 'products',
          schema: simpleSchema,
          options: {} as any,
          devMode: true,
          multiInstance: false,
          databaseInstanceToken: randomCouchString(10),
        },
        adapter
      );

      // Both should be able to write
      const doc1 = generateTestDoc({ id: 'user-1', name: 'User Doc' });
      const doc2 = generateTestDoc({ id: 'product-1', name: 'Product Doc' });

      const result1 = await instance1.bulkWrite([createInsertRow(doc1)], 'test');
      const result2 = await instance2.bulkWrite([createInsertRow(doc2)], 'test');

      assertNoErrors(result1);
      assertNoErrors(result2);

      // Verify they're in separate tables
      const users = await instance1.findDocumentsById(['user-1'], false);
      const products = await instance2.findDocumentsById(['product-1'], false);

      expect(users.length).toBe(1);
      expect(products.length).toBe(1);
      expect(users[0]!.name).toBe('User Doc');
      expect(products[0]!.name).toBe('Product Doc');

      // Cross-collection isolation
      const crossCheck1 = await instance1.findDocumentsById(['product-1'], false);
      const crossCheck2 = await instance2.findDocumentsById(['user-1'], false);

      expect(crossCheck1.length).toBe(0);
      expect(crossCheck2.length).toBe(0);

      await instance1.close();
      await instance2.close();
      await adapter.close();
    });

    test('collections can have same document IDs', async () => {
      const dbName = `same-ids-${Date.now()}`;
      const adapter = createRealSQLiteAdapter();
      await adapter.open(dbName);

      const instance1 = await createSQLiteStorageInstance<TestDoc>(
        { name: 'sqlite', rxdbVersion: '15.0.0' },
        {
          databaseName: dbName,
          collectionName: 'collection1',
          schema: simpleSchema,
          options: {} as any,
          devMode: true,
          multiInstance: false,
          databaseInstanceToken: randomCouchString(10),
        },
        adapter
      );

      const instance2 = await createSQLiteStorageInstance<TestDoc>(
        { name: 'sqlite', rxdbVersion: '15.0.0' },
        {
          databaseName: dbName,
          collectionName: 'collection2',
          schema: simpleSchema,
          options: {} as any,
          devMode: true,
          multiInstance: false,
          databaseInstanceToken: randomCouchString(10),
        },
        adapter
      );

      // Same ID in both collections
      const doc1 = generateTestDoc({ id: 'same-id', name: 'In Collection 1' });
      const doc2 = generateTestDoc({ id: 'same-id', name: 'In Collection 2' });

      await instance1.bulkWrite([createInsertRow(doc1)], 'test');
      await instance2.bulkWrite([createInsertRow(doc2)], 'test');

      const result1 = await instance1.findDocumentsById(['same-id'], false);
      const result2 = await instance2.findDocumentsById(['same-id'], false);

      expect(result1[0]!.name).toBe('In Collection 1');
      expect(result2[0]!.name).toBe('In Collection 2');

      await instance1.close();
      await instance2.close();
      await adapter.close();
    });
  });

  // ============================================
  // Concurrent Operations
  // ============================================

  describe('Concurrent Operations', () => {
    test('handles concurrent writes to different collections', async () => {
      const dbName = `concurrent-${Date.now()}`;
      const adapter = createRealSQLiteAdapter();
      await adapter.open(dbName);

      const instances: RxStorageInstanceSQLite<TestDoc>[] = [];

      // Create 5 collections
      for (let i = 0; i < 5; i++) {
        const instance = await createSQLiteStorageInstance<TestDoc>(
          { name: 'sqlite', rxdbVersion: '15.0.0' },
          {
            databaseName: dbName,
            collectionName: `collection-${i}`,
            schema: simpleSchema,
            options: {} as any,
            devMode: true,
            multiInstance: false,
            databaseInstanceToken: randomCouchString(10),
          },
          adapter
        );
        instances.push(instance);
      }

      // Concurrent writes to all collections
      const writePromises = instances.map((instance, idx) => {
        const doc = generateTestDoc({ id: `doc-${idx}`, name: `Doc in ${idx}` });
        return instance.bulkWrite([createInsertRow(doc)], 'test');
      });

      const results = await Promise.all(writePromises);

      // All should succeed
      for (const result of results) {
        assertNoErrors(result);
      }

      // Verify each collection has its document
      for (let i = 0; i < instances.length; i++) {
        const docs = await instances[i]!.findDocumentsById([`doc-${i}`], false);
        expect(docs.length).toBe(1);
      }

      // Cleanup
      for (const instance of instances) {
        await instance.close();
      }
      await adapter.close();
    });

    test('handles concurrent reads and writes', async () => {
      const dbName = `read-write-${Date.now()}`;
      const adapter = createRealSQLiteAdapter();
      await adapter.open(dbName);

      const instance = await createSQLiteStorageInstance<TestDoc>(
        { name: 'sqlite', rxdbVersion: '15.0.0' },
        {
          databaseName: dbName,
          collectionName: 'concurrent-rw',
          schema: simpleSchema,
          options: {} as any,
          devMode: true,
          multiInstance: false,
          databaseInstanceToken: randomCouchString(10),
        },
        adapter
      );

      // Pre-populate
      for (let i = 0; i < 100; i++) {
        const doc = generateTestDoc({ id: `doc-${i}` });
        await instance.bulkWrite([createInsertRow(doc)], 'test');
      }

      // Concurrent reads and writes
      const operations: Promise<any>[] = [];

      // 50 reads
      for (let i = 0; i < 50; i++) {
        operations.push(instance.findDocumentsById([`doc-${i}`], false));
      }

      // 50 writes (new documents)
      for (let i = 100; i < 150; i++) {
        const doc = generateTestDoc({ id: `doc-${i}` });
        operations.push(instance.bulkWrite([createInsertRow(doc)], 'test'));
      }

      // All should complete without error
      await Promise.all(operations);

      // Verify final state
      const allDocs = await instance.query(testQuery({}, { limit: 200 }));

      expect(allDocs.documents.length).toBe(150);

      await instance.close();
      await adapter.close();
    });
  });

  // ============================================
  // Instance Lifecycle
  // ============================================

  describe('Instance Lifecycle', () => {
    test('closing one instance does not affect others', async () => {
      const dbName = `lifecycle-${Date.now()}`;
      const adapter = createRealSQLiteAdapter();
      await adapter.open(dbName);

      const instance1 = await createSQLiteStorageInstance<TestDoc>(
        { name: 'sqlite', rxdbVersion: '15.0.0' },
        {
          databaseName: dbName,
          collectionName: 'col1',
          schema: simpleSchema,
          options: {} as any,
          devMode: true,
          multiInstance: false,
          databaseInstanceToken: randomCouchString(10),
        },
        adapter
      );

      const instance2 = await createSQLiteStorageInstance<TestDoc>(
        { name: 'sqlite', rxdbVersion: '15.0.0' },
        {
          databaseName: dbName,
          collectionName: 'col2',
          schema: simpleSchema,
          options: {} as any,
          devMode: true,
          multiInstance: false,
          databaseInstanceToken: randomCouchString(10),
        },
        adapter
      );

      // Write to both
      const doc1 = generateTestDoc({ id: 'doc1' });
      const doc2 = generateTestDoc({ id: 'doc2' });
      await instance1.bulkWrite([createInsertRow(doc1)], 'test');
      await instance2.bulkWrite([createInsertRow(doc2)], 'test');

      // Close first instance
      await instance1.close();

      // Second instance should still work
      const result = await instance2.findDocumentsById(['doc2'], false);
      expect(result.length).toBe(1);

      // Can still write to second instance
      const doc3 = generateTestDoc({ id: 'doc3' });
      const writeResult = await instance2.bulkWrite([createInsertRow(doc3)], 'test');
      assertNoErrors(writeResult);

      await instance2.close();
      await adapter.close();
    });

    test('removes collection data without affecting others', async () => {
      const dbName = `remove-${Date.now()}`;
      const adapter = createRealSQLiteAdapter();
      await adapter.open(dbName);

      const instance1 = await createSQLiteStorageInstance<TestDoc>(
        { name: 'sqlite', rxdbVersion: '15.0.0' },
        {
          databaseName: dbName,
          collectionName: 'keep-me',
          schema: simpleSchema,
          options: {} as any,
          devMode: true,
          multiInstance: false,
          databaseInstanceToken: randomCouchString(10),
        },
        adapter
      );

      const instance2 = await createSQLiteStorageInstance<TestDoc>(
        { name: 'sqlite', rxdbVersion: '15.0.0' },
        {
          databaseName: dbName,
          collectionName: 'delete-me',
          schema: simpleSchema,
          options: {} as any,
          devMode: true,
          multiInstance: false,
          databaseInstanceToken: randomCouchString(10),
        },
        adapter
      );

      // Write to both
      const doc1 = generateTestDoc({ id: 'keeper' });
      const doc2 = generateTestDoc({ id: 'deleted' });
      await instance1.bulkWrite([createInsertRow(doc1)], 'test');
      await instance2.bulkWrite([createInsertRow(doc2)], 'test');

      // Remove second collection
      await instance2.remove();

      // First collection should be intact
      const result = await instance1.findDocumentsById(['keeper'], false);
      expect(result.length).toBe(1);
      expect(result[0]!.id).toBe('keeper');

      await instance1.close();
      await adapter.close();
    });
  });

  // ============================================
  // Query Isolation
  // ============================================

  describe('Query Isolation', () => {
    test('queries only affect own collection', async () => {
      const dbName = `query-iso-${Date.now()}`;
      const adapter = createRealSQLiteAdapter();
      await adapter.open(dbName);

      const instance1 = await createSQLiteStorageInstance<TestDoc>(
        { name: 'sqlite', rxdbVersion: '15.0.0' },
        {
          databaseName: dbName,
          collectionName: 'active-users',
          schema: simpleSchema,
          options: {} as any,
          devMode: true,
          multiInstance: false,
          databaseInstanceToken: randomCouchString(10),
        },
        adapter
      );

      const instance2 = await createSQLiteStorageInstance<TestDoc>(
        { name: 'sqlite', rxdbVersion: '15.0.0' },
        {
          databaseName: dbName,
          collectionName: 'inactive-users',
          schema: simpleSchema,
          options: {} as any,
          devMode: true,
          multiInstance: false,
          databaseInstanceToken: randomCouchString(10),
        },
        adapter
      );

      // Add users to both with same status
      for (let i = 0; i < 5; i++) {
        const activeUser = generateTestDoc({ id: `active-${i}`, status: 'active' });
        const inactiveUser = generateTestDoc({ id: `inactive-${i}`, status: 'active' }); // Same status!
        await instance1.bulkWrite([createInsertRow(activeUser)], 'test');
        await instance2.bulkWrite([createInsertRow(inactiveUser)], 'test');
      }

      // Query active users collection
      const activeResult = await instance1.query(testQuery({ status: 'active' }));

      // Should only get 5, not 10
      expect(activeResult.documents.length).toBe(5);
      expect(activeResult.documents.every((d) => d.id.startsWith('active-'))).toBe(true);

      // Count should also be isolated
      const count = await instance1.count(testQuery({}));
      expect(count.count).toBe(5);

      await instance1.close();
      await instance2.close();
      await adapter.close();
    });
  });

  // ============================================
  // Change Stream Isolation
  // ============================================

  describe('Change Stream Isolation', () => {
    test('change streams only receive events from own collection', async () => {
      const dbName = `change-iso-${Date.now()}`;
      const adapter = createRealSQLiteAdapter();
      await adapter.open(dbName);

      const instance1 = await createSQLiteStorageInstance<TestDoc>(
        { name: 'sqlite', rxdbVersion: '15.0.0' },
        {
          databaseName: dbName,
          collectionName: 'stream1',
          schema: simpleSchema,
          options: {} as any,
          devMode: true,
          multiInstance: false,
          databaseInstanceToken: randomCouchString(10),
        },
        adapter
      );

      const instance2 = await createSQLiteStorageInstance<TestDoc>(
        { name: 'sqlite', rxdbVersion: '15.0.0' },
        {
          databaseName: dbName,
          collectionName: 'stream2',
          schema: simpleSchema,
          options: {} as any,
          devMode: true,
          multiInstance: false,
          databaseInstanceToken: randomCouchString(10),
        },
        adapter
      );

      const events1: string[] = [];
      const events2: string[] = [];

      const sub1 = instance1.changeStream().subscribe((bulk) => {
        bulk.events.forEach((e) => events1.push(e.documentId));
      });

      const sub2 = instance2.changeStream().subscribe((bulk) => {
        bulk.events.forEach((e) => events2.push(e.documentId));
      });

      // Write to instance1
      const doc1 = generateTestDoc({ id: 'stream1-doc' });
      await instance1.bulkWrite([createInsertRow(doc1)], 'test');

      // Write to instance2
      const doc2 = generateTestDoc({ id: 'stream2-doc' });
      await instance2.bulkWrite([createInsertRow(doc2)], 'test');

      // Give time for events
      await new Promise((r) => setTimeout(r, 50));

      sub1.unsubscribe();
      sub2.unsubscribe();

      // Each stream should only have its own events
      expect(events1).toEqual(['stream1-doc']);
      expect(events2).toEqual(['stream2-doc']);

      await instance1.close();
      await instance2.close();
      await adapter.close();
    });
  });
});
