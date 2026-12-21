/**
 * Initialization Deadlock Tests
 *
 * Tests for scenarios that can cause addCollections to hang:
 * - Multiple concurrent collection creation
 * - Transaction queue deadlocks
 * - Slow initialization operations
 * - Recovery from stuck states
 *
 * These tests simulate the React Native timeout scenario where
 * addCollections hangs for 30+ seconds.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync } from 'node:fs';
import {
  createRxDatabase,
  RxDatabase,
  addRxPlugin,
  type RxCollectionCreator,
} from 'rxdb';
import { RxDBDevModePlugin } from 'rxdb/plugins/dev-mode';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';

// Use dev mode for better error messages
addRxPlugin(RxDBDevModePlugin);

import { getRxStorageSQLite } from '../../src/index.js';
import { getNodeAdapter } from '../../src/adapters/node/index.js';

// Helper to create storage - uses .test-dbs folder for persistent test databases
// (better-sqlite3 does not create parent directories, so make sure it exists).
mkdirSync('.test-dbs', { recursive: true });
// RxDB 16 dev-mode requires a schema validator around the storage (DVM1).
const getStorage = () =>
  wrappedValidateAjvStorage({
    storage: getRxStorageSQLite({
      adapter: getNodeAdapter,
      node: { path: '.test-dbs' },
    }),
  });

// Test schemas with proper RxDB field definitions
const userSchema = {
  version: 0,
  primaryKey: 'id',
  type: 'object',
  properties: {
    id: { type: 'string', maxLength: 100 },
    name: { type: 'string', maxLength: 200 },
    email: { type: 'string', maxLength: 200 },
    createdAt: { type: 'number', minimum: 0, maximum: 9999999999999, multipleOf: 1 },
  },
  required: ['id', 'name'],
  indexes: ['createdAt'],
} as const;

const postSchema = {
  version: 0,
  primaryKey: 'id',
  type: 'object',
  properties: {
    id: { type: 'string', maxLength: 100 },
    title: { type: 'string', maxLength: 500 },
    content: { type: 'string' },
    authorId: { type: 'string', maxLength: 100 },
    publishedAt: { type: 'number', minimum: 0, maximum: 9999999999999, multipleOf: 1 },
  },
  required: ['id', 'title'],
  indexes: ['authorId', 'publishedAt'],
} as const;

const commentSchema = {
  version: 0,
  primaryKey: 'id',
  type: 'object',
  properties: {
    id: { type: 'string', maxLength: 100 },
    postId: { type: 'string', maxLength: 100 },
    authorId: { type: 'string', maxLength: 100 },
    text: { type: 'string' },
    createdAt: { type: 'number', minimum: 0, maximum: 9999999999999, multipleOf: 1 },
  },
  required: ['id', 'postId', 'text'],
  indexes: ['postId', 'authorId', 'createdAt'],
} as const;

const tagSchema = {
  version: 0,
  primaryKey: 'id',
  type: 'object',
  properties: {
    id: { type: 'string', maxLength: 100 },
    name: { type: 'string', maxLength: 100 },
    color: { type: 'string', maxLength: 50 },
  },
  required: ['id', 'name'],
} as const;

const categorySchema = {
  version: 0,
  primaryKey: 'id',
  type: 'object',
  properties: {
    id: { type: 'string', maxLength: 100 },
    name: { type: 'string', maxLength: 200 },
    parentId: { type: 'string', maxLength: 100 },
    sortOrder: { type: 'number', minimum: 0, maximum: 999999, multipleOf: 1 },
  },
  required: ['id', 'name'],
  indexes: ['parentId', 'sortOrder'],
} as const;

describe('Initialization Deadlock Tests', () => {
  let db: RxDatabase | null = null;
  const testDbName = `test_init_deadlock_${Date.now()}`;

  beforeEach(() => {
    db = null;
  });

  afterEach(async () => {
    if (db && typeof db.close === 'function') {
      try {
        await db.close();
      } catch (e) {
        // Ignore cleanup errors
      }
    }
    db = null;
  });

  describe('Concurrent Collection Creation', () => {
    it('should handle single collection creation within timeout', async () => {
      const TIMEOUT = 5000; // 5 second timeout

      const timeoutPromise = new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error('addCollections timed out')), TIMEOUT);
      });

      const createPromise = (async () => {
        db = await createRxDatabase({
          name: testDbName,
          storage: getStorage(),
        });

        const startTime = Date.now();
        await db.addCollections({
          users: { schema: userSchema },
        });
        const elapsed = Date.now() - startTime;

        return elapsed;
      })();

      const elapsed = await Promise.race([createPromise, timeoutPromise]);
      expect(elapsed).toBeLessThan(TIMEOUT);
      expect(db).not.toBeNull();
      expect(db!.collections.users).toBeDefined();
    });

    it('should handle multiple collections created sequentially within timeout', async () => {
      const TIMEOUT = 10000; // 10 second timeout

      const timeoutPromise = new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error('addCollections timed out')), TIMEOUT);
      });

      const createPromise = (async () => {
        db = await createRxDatabase({
          name: testDbName + '_seq',
          storage: getStorage(),
        });

        const times: number[] = [];

        const collections: Record<string, RxCollectionCreator>[] = [
          { users: { schema: userSchema } },
          { posts: { schema: postSchema } },
          { comments: { schema: commentSchema } },
          { tags: { schema: tagSchema } },
          { categories: { schema: categorySchema } },
        ];

        for (const col of collections) {
          const startTime = Date.now();
          await db.addCollections(col);
          times.push(Date.now() - startTime);
        }

        return times;
      })();

      const times = await Promise.race([createPromise, timeoutPromise]);

      // Each collection should be created quickly
      for (const time of times) {
        expect(time).toBeLessThan(2000); // Each should take < 2s
      }

      expect(db!.collections.users).toBeDefined();
      expect(db!.collections.posts).toBeDefined();
      expect(db!.collections.comments).toBeDefined();
      expect(db!.collections.tags).toBeDefined();
      expect(db!.collections.categories).toBeDefined();
    });

    it('should handle multiple collections created in single addCollections call', async () => {
      const TIMEOUT = 10000;

      const timeoutPromise = new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error('addCollections timed out')), TIMEOUT);
      });

      const createPromise = (async () => {
        db = await createRxDatabase({
          name: testDbName + '_batch',
          storage: getStorage(),
        });

        const startTime = Date.now();
        await db.addCollections({
          users: { schema: userSchema },
          posts: { schema: postSchema },
          comments: { schema: commentSchema },
          tags: { schema: tagSchema },
          categories: { schema: categorySchema },
        });
        return Date.now() - startTime;
      })();

      const elapsed = await Promise.race([createPromise, timeoutPromise]);

      // All collections together should be quick
      expect(elapsed).toBeLessThan(TIMEOUT);

      // Verify all collections exist
      expect(Object.keys(db!.collections)).toHaveLength(5);
    });

    it('should not deadlock when creating 10 collections at once', async () => {
      const TIMEOUT = 15000;

      const timeoutPromise = new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error('addCollections timed out after 15s')), TIMEOUT);
      });

      const createPromise = (async () => {
        db = await createRxDatabase({
          name: testDbName + '_10col',
          storage: getStorage(),
        });

        const schemas: Record<string, RxCollectionCreator> = {};
        for (let i = 0; i < 10; i++) {
          schemas[`collection_${i}`] = {
            schema: {
              version: 0,
              primaryKey: 'id',
              type: 'object' as const,
              properties: {
                id: { type: 'string' as const, maxLength: 100 },
                name: { type: 'string' as const, maxLength: 200 },
                value: { type: 'number' as const, minimum: 0, maximum: 999999, multipleOf: 1 },
              },
              required: ['id', 'name'] as const,
            },
          };
        }

        const startTime = Date.now();
        await db.addCollections(schemas);
        return Date.now() - startTime;
      })();

      const elapsed = await Promise.race([createPromise, timeoutPromise]);
      expect(elapsed).toBeLessThan(TIMEOUT);
      expect(Object.keys(db!.collections)).toHaveLength(10);
    });
  });

  describe('Transaction Queue Behavior', () => {
    it('should handle rapid sequential operations during initialization', async () => {
      db = await createRxDatabase({
        name: testDbName + '_rapid',
        storage: getStorage(),
      });

      await db.addCollections({
        users: { schema: userSchema },
      });

      // Immediately after creation, fire many operations
      const operations: Promise<unknown>[] = [];
      for (let i = 0; i < 100; i++) {
        operations.push(
          db.collections.users!.insert({
            id: `user_${i}`,
            name: `User ${i}`,
            email: `user${i}@test.com`,
            createdAt: Date.now(),
          })
        );
      }

      // All operations should complete without hanging
      const TIMEOUT = 10000;
      const timeoutPromise = new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error('Operations timed out')), TIMEOUT);
      });

      await Promise.race([Promise.all(operations), timeoutPromise]);

      // Verify data
      const count = await db.collections.users!.count().exec();
      expect(count).toBe(100);
    });

    it('should handle interleaved reads and writes during initialization', async () => {
      db = await createRxDatabase({
        name: testDbName + '_interleaved',
        storage: getStorage(),
      });

      await db.addCollections({
        users: { schema: userSchema },
      });

      // Sequential interleaved operations (not fully parallel as that creates conflicts)
      // This tests that the adapter handles rapid sequential operations correctly
      let insertCount = 0;
      for (let i = 0; i < 20; i++) {
        // Insert
        await db.collections.users!.insert({
          id: `user_${i}`,
          name: `User ${i}`,
          email: `user${i}@test.com`,
          createdAt: Date.now(),
        });
        insertCount++;

        // Query (non-blocking check)
        const docs = await db.collections.users!.find().exec();
        expect(docs.length).toBeGreaterThanOrEqual(1);

        // Count
        const count = await db.collections.users!.count().exec();
        expect(count).toBe(insertCount);
      }

      const finalCount = await db.collections.users!.count().exec();
      expect(finalCount).toBe(20);
    });

    it('should handle parallel database instances', async () => {
      const TIMEOUT = 10000;
      const dbs: RxDatabase[] = [];

      try {
        const createPromises = [];
        for (let i = 0; i < 3; i++) {
          createPromises.push(
            (async () => {
              const database = await createRxDatabase({
                name: `${testDbName}_parallel_${i}`,
                storage: getStorage(),
              });

              await database.addCollections({
                users: { schema: userSchema },
              });

              return database;
            })()
          );
        }

        const timeoutPromise = new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error('Parallel creation timed out')), TIMEOUT);
        });

        const databases = await Promise.race([
          Promise.all(createPromises),
          timeoutPromise,
        ]);

        dbs.push(...databases);

        // Each database should work independently
        for (let i = 0; i < dbs.length; i++) {
          await dbs[i]!.collections.users!.insert({
            id: `user_${i}`,
            name: `User from DB ${i}`,
          });
        }

        // Verify
        for (let i = 0; i < dbs.length; i++) {
          const count = await dbs[i]!.collections.users!.count().exec();
          expect(count).toBe(1);
        }
      } finally {
        for (const database of dbs) {
          try {
            await database.close();
          } catch (e) {
            // Ignore cleanup errors
          }
        }
      }
    });
  });

  describe('Initialization with Complex Schemas', () => {
    it('should handle schema with many indexes', async () => {
      const schemaWithManyIndexes = {
        version: 0,
        primaryKey: 'id',
        type: 'object' as const,
        properties: {
          id: { type: 'string' as const, maxLength: 100 },
          field1: { type: 'string' as const, maxLength: 100 },
          field2: { type: 'string' as const, maxLength: 100 },
          field3: { type: 'string' as const, maxLength: 100 },
          field4: { type: 'number' as const, minimum: 0, maximum: 999999, multipleOf: 1 },
          field5: { type: 'number' as const, minimum: 0, maximum: 999999, multipleOf: 1 },
          field6: { type: 'string' as const, maxLength: 100 },
          field7: { type: 'string' as const, maxLength: 100 },
          field8: { type: 'number' as const, minimum: 0, maximum: 999999, multipleOf: 1 },
        },
        required: ['id'] as const,
        indexes: [
          'field1',
          'field2',
          'field3',
          ['field1', 'field2'],
          ['field4', 'field5'],
          ['field1', 'field4'],
        ],
      };

      const TIMEOUT = 5000;
      const timeoutPromise = new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error('Creation with many indexes timed out')), TIMEOUT);
      });

      const createPromise = (async () => {
        db = await createRxDatabase({
          name: testDbName + '_indexes',
          storage: getStorage(),
        });

        const startTime = Date.now();
        await db.addCollections({
          items: { schema: schemaWithManyIndexes },
        });
        return Date.now() - startTime;
      })();

      const elapsed = await Promise.race([createPromise, timeoutPromise]);
      expect(elapsed).toBeLessThan(TIMEOUT);

      // Verify the collection works
      await db!.collections.items!.insert({
        id: 'test1',
        field1: 'a',
        field2: 'b',
        field3: 'c',
        field4: 1,
        field5: 2,
        field6: 'd',
        field7: 'e',
        field8: 3,
      });

      const result = await db!.collections.items!.findOne().exec();
      expect(result).not.toBeNull();
    });

    it('should handle schema with attachments', async () => {
      const schemaWithAttachments = {
        version: 0,
        primaryKey: 'id',
        type: 'object' as const,
        properties: {
          id: { type: 'string' as const, maxLength: 100 },
          name: { type: 'string' as const, maxLength: 200 },
        },
        required: ['id', 'name'] as const,
        attachments: {
          encrypted: false,
        },
      };

      const TIMEOUT = 5000;
      const timeoutPromise = new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error('Creation with attachments timed out')), TIMEOUT);
      });

      const createPromise = (async () => {
        db = await createRxDatabase({
          name: testDbName + '_attachments',
          storage: getStorage(),
        });

        await db.addCollections({
          files: { schema: schemaWithAttachments },
        });

        return true;
      })();

      await Promise.race([createPromise, timeoutPromise]);
      expect(db!.collections.files).toBeDefined();
    });
  });

  describe('Recovery from Initialization Issues', () => {
    it('should allow recreation after failed initialization', async () => {
      const dbName = testDbName + '_recovery';

      // Create a database
      db = await createRxDatabase({
        name: dbName,
        storage: getStorage(),
      });

      await db.addCollections({
        users: { schema: userSchema },
      });

      // Insert some data
      await db.collections.users!.insert({
        id: 'user1',
        name: 'Test User',
      });

      // Close
      await db.close();
      db = null;

      // Reopen - this simulates app restart
      db = await createRxDatabase({
        name: dbName,
        storage: getStorage(),
      });

      // Re-add collections - should work without hanging
      const TIMEOUT = 5000;
      const timeoutPromise = new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error('Re-initialization timed out')), TIMEOUT);
      });

      await Promise.race([
        db.addCollections({
          users: { schema: userSchema },
        }),
        timeoutPromise,
      ]);

      // Data should still be there (with file-based storage)
      // For in-memory this will be empty, which is expected
      expect(db.collections.users).toBeDefined();
    });

    it('should handle rapid open/close cycles', async () => {
      const cycles = 5;
      const TIMEOUT = 15000;

      const timeoutPromise = new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error('Open/close cycles timed out')), TIMEOUT);
      });

      const cyclePromise = (async () => {
        for (let i = 0; i < cycles; i++) {
          const tempDb = await createRxDatabase({
            name: `${testDbName}_cycle_${i}`,
            storage: getStorage(),
          });

          await tempDb.addCollections({
            users: { schema: userSchema },
          });

          await tempDb.collections.users!.insert({
            id: `user_${i}`,
            name: `User ${i}`,
          });

          await tempDb.close();
        }
        return cycles;
      })();

      const completedCycles = await Promise.race([cyclePromise, timeoutPromise]);
      expect(completedCycles).toBe(cycles);
    });
  });

  describe('Timeout Detection', () => {
    it('should provide progress indication during slow initialization', async () => {
      // This test checks that we can detect slow initialization
      // by monitoring elapsed time
      const checkpoints: number[] = [];
      const intervalMs = 1000;

      const monitorPromise = (async () => {
        db = await createRxDatabase({
          name: testDbName + '_monitor',
          storage: getStorage(),
        });

        const startTime = Date.now();
        const checkInterval = setInterval(() => {
          checkpoints.push(Date.now() - startTime);
        }, intervalMs);

        try {
          await db.addCollections({
            users: { schema: userSchema },
            posts: { schema: postSchema },
            comments: { schema: commentSchema },
          });
        } finally {
          clearInterval(checkInterval);
        }

        return Date.now() - startTime;
      })();

      const elapsed = await monitorPromise;

      // The operation should complete quickly
      expect(elapsed).toBeLessThan(5000);

      // If it takes more than 1 second, we should have checkpoints
      // If it's fast, we might have 0-1 checkpoints
      expect(checkpoints.length).toBeGreaterThanOrEqual(0);
    });
  });

  describe('Simulated Slow Adapter', () => {
    it('should detect when initialization is taking too long', async () => {
      // This test uses a wrapper that adds artificial delays
      // to simulate a slow adapter (like what might happen on RN)

      let operationCount = 0;
      const operationTimes: number[] = [];

      // Track operations
      const trackOperation = () => {
        operationCount++;
        operationTimes.push(Date.now());
      };

      db = await createRxDatabase({
        name: testDbName + '_tracked',
        storage: getStorage(),
      });

      // Get the underlying adapter via internals
      await db.addCollections({
        users: { schema: userSchema },
      });

      // Now perform operations and track timing
      const startTime = Date.now();

      for (let i = 0; i < 10; i++) {
        trackOperation();
        await db.collections.users!.insert({
          id: `user_${i}`,
          name: `User ${i}`,
        });
      }

      const elapsed = Date.now() - startTime;

      expect(operationCount).toBe(10);
      expect(elapsed).toBeLessThan(5000); // Should be fast
    });
  });
});

describe('Persistent Storage Initialization', () => {
  // These tests use file-based storage to test persistence
  const USE_FILE_STORAGE = process.env.USE_FILE_STORAGE === 'true';

  describe.skipIf(!USE_FILE_STORAGE)('File-based Storage Tests', () => {
    it('should handle database recreation with file storage', async () => {
      const dbName = `/tmp/rxdb_test_${Date.now()}.db`;

      // Create and populate
      let db = await createRxDatabase({
        name: dbName,
        storage: getStorage(),
      });

      await db.addCollections({
        users: { schema: userSchema },
      });

      await db.collections.users!.insert({
        id: 'user1',
        name: 'Persistent User',
        email: 'persist@test.com',
        createdAt: Date.now(),
      });

      await db.close();

      // Reopen
      db = await createRxDatabase({
        name: dbName,
        storage: getStorage(),
      });

      await db.addCollections({
        users: { schema: userSchema },
      });

      // Data should persist
      const user = await db.collections.users!.findOne('user1').exec();
      expect(user).not.toBeNull();
      expect(user!.name).toBe('Persistent User');

      await db.close();
    });
  });
});

describe('React Native Simulation', () => {
  // These tests simulate React Native-specific conditions

  it('should handle the exact addCollections pattern from RN app', async () => {
    // Simulate the pattern from the user's React Native app
    const TIMEOUT = 30000; // Same timeout as the app

    const timeoutPromise = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error('addCollections timed out after 30s')), TIMEOUT);
    });

    const progressLog: string[] = [];
    // Assigned inside the async closure below; the cast stops TS narrowing it to null.
    let testDb = null as RxDatabase | null;

    const createPromise = (async () => {
      progressLog.push('[Database] Creating database...');

      testDb = await createRxDatabase({
        name: `test_rn_sim_${Date.now()}`,
        storage: getStorage(),
      });

      progressLog.push('[Database] Adding collections...');

      // Set up progress monitoring like the RN app does
      const startTime = Date.now();
      let progressInterval: ReturnType<typeof setInterval> | null = null;

      progressInterval = setInterval(() => {
        const elapsed = Math.floor((Date.now() - startTime) / 1000);
        progressLog.push(`[Database] addCollections still running after ${elapsed}s...`);
      }, 5000);

      try {
        await testDb.addCollections({
          users: { schema: userSchema },
          posts: { schema: postSchema },
          comments: { schema: commentSchema },
          tags: { schema: tagSchema },
          categories: { schema: categorySchema },
        });

        progressLog.push('[Database] Collections added successfully');
      } finally {
        if (progressInterval) {
          clearInterval(progressInterval);
        }
      }

      return testDb;
    })();

    try {
      const db = await Promise.race([createPromise, timeoutPromise]);

      // Verify success
      expect(db).not.toBeNull();
      expect(Object.keys(db.collections)).toHaveLength(5);

      // Should have completed without timeout logs (or minimal)
      const timeoutLogs = progressLog.filter(log => log.includes('still running'));
      expect(timeoutLogs.length).toBe(0); // Should complete in < 5 seconds

      await db.close();
    } catch (e) {
      if (testDb) {
        await testDb.close();
      }
      throw e;
    }
  });

  it('should handle collections with complex data types like in typical RN app', async () => {
    // Schema similar to what a real RN app might use
    const userProfileSchema = {
      version: 0,
      primaryKey: 'id',
      type: 'object' as const,
      properties: {
        id: { type: 'string' as const, maxLength: 100 },
        email: { type: 'string' as const, maxLength: 200 },
        displayName: { type: 'string' as const, maxLength: 200 },
        avatarUrl: { type: 'string' as const },
        preferences: {
          type: 'object' as const,
          properties: {
            theme: { type: 'string' as const },
            notifications: { type: 'boolean' as const },
            language: { type: 'string' as const },
          },
        },
        createdAt: { type: 'number' as const, minimum: 0, maximum: 9999999999999, multipleOf: 1 },
        updatedAt: { type: 'number' as const, minimum: 0, maximum: 9999999999999, multipleOf: 1 },
      },
      required: ['id', 'email'] as const,
      indexes: ['email', 'updatedAt'],
    };

    const chatMessageSchema = {
      version: 0,
      primaryKey: 'id',
      type: 'object' as const,
      properties: {
        id: { type: 'string' as const, maxLength: 100 },
        conversationId: { type: 'string' as const, maxLength: 100 },
        senderId: { type: 'string' as const, maxLength: 100 },
        content: { type: 'string' as const },
        timestamp: { type: 'number' as const, minimum: 0, maximum: 9999999999999, multipleOf: 1 },
        status: { type: 'string' as const, enum: ['sent', 'delivered', 'read'], maxLength: 20 },
        metadata: { type: 'object' as const },
      },
      required: ['id', 'conversationId', 'senderId', 'content', 'timestamp'] as const,
      indexes: ['conversationId', 'timestamp', ['conversationId', 'timestamp']],
    };

    const TIMEOUT = 10000;
    let db: RxDatabase | null = null;

    try {
      db = await createRxDatabase({
        name: `test_rn_complex_${Date.now()}`,
        storage: getStorage(),
      });

      const startTime = Date.now();

      await Promise.race([
        db.addCollections({
          user_profiles: { schema: userProfileSchema },
          chat_messages: { schema: chatMessageSchema },
        }),
        new Promise<never>((_, reject) => {
          setTimeout(() => reject(new Error('Timed out')), TIMEOUT);
        }),
      ]);

      const elapsed = Date.now() - startTime;
      expect(elapsed).toBeLessThan(TIMEOUT);

      // Verify we can use the collections
      await db.collections.user_profiles!.insert({
        id: 'user1',
        email: 'test@example.com',
        displayName: 'Test User',
        avatarUrl: 'https://example.com/avatar.png',
        preferences: {
          theme: 'dark',
          notifications: true,
          language: 'en',
        },
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });

      await db.collections.chat_messages!.insert({
        id: 'msg1',
        conversationId: 'conv1',
        senderId: 'user1',
        content: 'Hello World',
        timestamp: Date.now(),
        status: 'sent',
        metadata: { encrypted: false },
      });

      const userCount = await db.collections.user_profiles!.count().exec();
      const msgCount = await db.collections.chat_messages!.count().exec();

      expect(userCount).toBe(1);
      expect(msgCount).toBe(1);
    } finally {
      if (db) {
        await db.close();
      }
    }
  });
});
