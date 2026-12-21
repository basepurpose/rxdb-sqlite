/**
 * Migration Tests
 *
 * These tests verify that the SQLite storage works correctly with RxDB's
 * migration system. Migrations are critical for production apps that need
 * to evolve their schemas over time.
 *
 * NOTE: These tests require persistent storage (not in-memory) to work
 * properly since migrations happen across database connection cycles.
 * Tests are skipped in in-memory mode.
 *
 * Key scenarios tested:
 * - Schema version changes with data migration
 * - Migration strategies (simple and complex)
 * - Data preservation during migration
 * - Migration failure handling and recovery
 * - Concurrent access during migration
 * - Large dataset migrations
 */

import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createRxDatabase,
  addRxPlugin,
  type RxJsonSchema,
  type MigrationStrategies,
} from 'rxdb';
import { RxDBDevModePlugin } from 'rxdb/plugins/dev-mode';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import { RxDBMigrationSchemaPlugin } from 'rxdb/plugins/migration-schema';
import { RxDBQueryBuilderPlugin } from 'rxdb/plugins/query-builder';

import { getRxStorageSQLite } from '../../src/index.js';
import { getNodeAdapter } from '../../src/adapters/node/index.js';

// Add RxDB plugins
addRxPlugin(RxDBDevModePlugin);
addRxPlugin(RxDBMigrationSchemaPlugin);
addRxPlugin(RxDBQueryBuilderPlugin);

// ============================================
// Schema Definitions for Migration Tests
// ============================================

interface HeroDocV0 {
  id: string;
  name: string;
  power: number;
}

interface HeroDocV1 {
  id: string;
  name: string;
  power: number;
  level: number; // New required field
}

interface HeroDocV2 {
  id: string;
  fullName: string; // Renamed from 'name'
  power: number;
  level: number;
  skills: string[]; // New array field
}

interface HeroDocV3 {
  id: string;
  fullName: string;
  power: number;
  level: number;
  skills: string[];
  metadata: {
    createdAt: number;
    updatedAt: number;
  };
}

const heroSchemaV0: RxJsonSchema<HeroDocV0> = {
  version: 0,
  primaryKey: 'id',
  type: 'object',
  properties: {
    id: { type: 'string', maxLength: 100 },
    name: { type: 'string', maxLength: 200 },
    power: { type: 'number', minimum: 0, maximum: 1000, multipleOf: 1 },
  },
  required: ['id', 'name', 'power'],
};

const heroSchemaV1: RxJsonSchema<HeroDocV1> = {
  version: 1,
  primaryKey: 'id',
  type: 'object',
  properties: {
    id: { type: 'string', maxLength: 100 },
    name: { type: 'string', maxLength: 200 },
    power: { type: 'number', minimum: 0, maximum: 1000, multipleOf: 1 },
    level: { type: 'number', minimum: 1, maximum: 100, multipleOf: 1 },
  },
  required: ['id', 'name', 'power', 'level'],
};

const heroSchemaV2: RxJsonSchema<HeroDocV2> = {
  version: 2,
  primaryKey: 'id',
  type: 'object',
  properties: {
    id: { type: 'string', maxLength: 100 },
    fullName: { type: 'string', maxLength: 200 },
    power: { type: 'number', minimum: 0, maximum: 1000, multipleOf: 1 },
    level: { type: 'number', minimum: 1, maximum: 100, multipleOf: 1 },
    skills: { type: 'array', items: { type: 'string' } },
  },
  required: ['id', 'fullName', 'power', 'level'],
};

const heroSchemaV3: RxJsonSchema<HeroDocV3> = {
  version: 3,
  primaryKey: 'id',
  type: 'object',
  properties: {
    id: { type: 'string', maxLength: 100 },
    fullName: { type: 'string', maxLength: 200 },
    power: { type: 'number', minimum: 0, maximum: 1000, multipleOf: 1 },
    level: { type: 'number', minimum: 1, maximum: 100, multipleOf: 1 },
    skills: { type: 'array', items: { type: 'string' } },
    metadata: {
      type: 'object',
      properties: {
        createdAt: { type: 'number' },
        updatedAt: { type: 'number' },
      },
    },
  },
  required: ['id', 'fullName', 'power', 'level'],
};

// ============================================
// Migration Strategies
// ============================================

const migrationsV0toV1: MigrationStrategies = {
  1: (oldDoc: HeroDocV0): HeroDocV1 => ({
    ...oldDoc,
    level: 1, // Default value for new field
  }),
};

const migrationsV0toV2: MigrationStrategies = {
  1: (oldDoc: HeroDocV0): HeroDocV1 => ({
    ...oldDoc,
    level: 1,
  }),
  // Keep the rest of the document: RxDB restores only _meta after a strategy,
  // so _deleted and _attachments must be carried over by the strategy itself.
  2: ({ name, ...rest }: HeroDocV1): HeroDocV2 => ({
    ...rest,
    fullName: name, // Renamed field
    skills: [], // New empty array
  }),
};

const migrationsV0toV3: MigrationStrategies = {
  1: (oldDoc: HeroDocV0): HeroDocV1 => ({
    ...oldDoc,
    level: 1,
  }),
  2: ({ name, ...rest }: HeroDocV1): HeroDocV2 => ({
    ...rest,
    fullName: name,
    skills: [],
  }),
  3: (oldDoc: HeroDocV2): HeroDocV3 => ({
    ...oldDoc,
    metadata: {
      createdAt: Date.now(),
      updatedAt: Date.now(),
    },
  }),
};

// ============================================
// Helper Functions
// ============================================

// File-backed databases go in a fresh temp directory; better-sqlite3 does not create parent directories.
const DB_DIR = mkdtempSync(join(tmpdir(), 'rxdb-sqlite-migration-'));

function createStorage() {
  // RxDB 16 dev-mode requires a schema validator around the storage (DVM1).
  return wrappedValidateAjvStorage({
    storage: getRxStorageSQLite({
      adapter: getNodeAdapter,
      // Use persistent storage for migration tests
      // In-memory databases don't persist across connection cycles
      node: { inMemory: false, path: DB_DIR },
    }),
  });
}

function generateUniqueDbName() {
  return `migration-test-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

// Helper to clean up database files after test
async function cleanupDb(dbName: string) {
  const fs = await import('fs/promises');
  // Same file name the node adapter opens: <path>/<name>.db
  const dbPath = join(DB_DIR, `${dbName}.db`);
  try {
    await fs.unlink(dbPath);
  } catch {
    // Ignore if file doesn't exist
  }
  try {
    await fs.unlink(`${dbPath}-wal`);
  } catch {
    // Ignore if file doesn't exist
  }
  try {
    await fs.unlink(`${dbPath}-shm`);
  } catch {
    // Ignore if file doesn't exist
  }
}

// ============================================
// Test Suites
// ============================================

// Migration tests require file-based persistent storage
// Skip in environments without file system access or when using in-memory mode
const SKIP_MIGRATION_TESTS = process.env.SKIP_MIGRATION_TESTS === 'true';

describe.skipIf(SKIP_MIGRATION_TESTS)('Migration Tests', () => {
  let dbName: string;

  beforeEach(() => {
    dbName = generateUniqueDbName();
  });

  afterEach(async () => {
    // Clean up database files
    await cleanupDb(dbName);
  });

  // ============================================
  // Simple Field Addition Migration
  // ============================================

  describe('Simple Field Addition (V0 -> V1)', () => {
    test('migrates documents with new required field', async () => {
      // Create V0 database and insert data
      const dbV0 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV0 = await dbV0.addCollections({
        heroes: { schema: heroSchemaV0 },
      });

      await collectionsV0.heroes.bulkInsert([
        { id: 'hero-1', name: 'Superman', power: 100 },
        { id: 'hero-2', name: 'Batman', power: 80 },
        { id: 'hero-3', name: 'Wonder Woman', power: 95 },
      ]);

      await dbV0.close();

      // Reopen with V1 schema and migration
      const dbV1 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV1 = await dbV1.addCollections({
        heroes: {
          schema: heroSchemaV1,
          migrationStrategies: migrationsV0toV1,
          autoMigrate: false,
        },
      });

      // Trigger migration
      await collectionsV1.heroes.migratePromise();

      // Verify migrated data
      const docs = await collectionsV1.heroes.find().exec();
      expect(docs).toHaveLength(3);

      docs.forEach((doc) => {
        expect(doc.level).toBe(1); // Default value from migration
        expect(doc.name).toBeTruthy();
        expect(doc.power).toBeGreaterThan(0);
      });

      await dbV1.close();
    });

    test('preserves existing field values during migration', async () => {
      const dbV0 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV0 = await dbV0.addCollections({
        heroes: { schema: heroSchemaV0 },
      });

      await collectionsV0.heroes.insert({
        id: 'special-hero',
        name: 'Flash',
        power: 99,
      });

      await dbV0.close();

      const dbV1 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV1 = await dbV1.addCollections({
        heroes: {
          schema: heroSchemaV1,
          migrationStrategies: migrationsV0toV1,
          autoMigrate: false,
        },
      });

      await collectionsV1.heroes.migratePromise();

      const doc = await collectionsV1.heroes.findOne('special-hero').exec();
      expect(doc).not.toBeNull();
      expect(doc!.id).toBe('special-hero');
      expect(doc!.name).toBe('Flash');
      expect(doc!.power).toBe(99);
      expect(doc!.level).toBe(1);

      await dbV1.close();
    });
  });

  // ============================================
  // Field Rename Migration
  // ============================================

  describe('Field Rename Migration (V0 -> V2)', () => {
    test('handles field rename correctly', async () => {
      const dbV0 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV0 = await dbV0.addCollections({
        heroes: { schema: heroSchemaV0 },
      });

      await collectionsV0.heroes.insert({
        id: 'rename-test',
        name: 'Original Name',
        power: 50,
      });

      await dbV0.close();

      const dbV2 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV2 = await dbV2.addCollections({
        heroes: {
          schema: heroSchemaV2,
          migrationStrategies: migrationsV0toV2,
          autoMigrate: false,
        },
      });

      await collectionsV2.heroes.migratePromise();

      const doc = await collectionsV2.heroes.findOne('rename-test').exec();
      expect(doc).not.toBeNull();
      expect(doc!.fullName).toBe('Original Name'); // Renamed field
      expect((doc as any).name).toBeUndefined(); // Old field gone
      expect(doc!.skills).toEqual([]); // New array field

      await dbV2.close();
    });
  });

  // ============================================
  // Multi-Step Migration
  // ============================================

  describe('Multi-Step Migration (V0 -> V3)', () => {
    test('migrates through multiple schema versions', async () => {
      const dbV0 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV0 = await dbV0.addCollections({
        heroes: { schema: heroSchemaV0 },
      });

      await collectionsV0.heroes.bulkInsert([
        { id: 'multi-1', name: 'Hero One', power: 10 },
        { id: 'multi-2', name: 'Hero Two', power: 20 },
      ]);

      await dbV0.close();

      // Jump directly to V3
      const dbV3 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV3 = await dbV3.addCollections({
        heroes: {
          schema: heroSchemaV3,
          migrationStrategies: migrationsV0toV3,
          autoMigrate: false,
        },
      });

      await collectionsV3.heroes.migratePromise();

      const docs = await collectionsV3.heroes.find().exec();
      expect(docs).toHaveLength(2);

      docs.forEach((doc) => {
        expect(doc.fullName).toBeTruthy(); // Renamed
        expect(doc.level).toBe(1); // Default
        expect(doc.skills).toEqual([]); // New array
        expect(doc.metadata).toBeDefined(); // New object
        expect(doc.metadata!.createdAt).toBeGreaterThan(0);
      });

      await dbV3.close();
    });

    test('tracks migration progress', async () => {
      const dbV0 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV0 = await dbV0.addCollections({
        heroes: { schema: heroSchemaV0 },
      });

      // Insert 50 documents
      const docs = Array.from({ length: 50 }, (_, i) => ({
        id: `batch-${i}`,
        name: `Hero ${i}`,
        power: i * 2,
      }));
      await collectionsV0.heroes.bulkInsert(docs);

      await dbV0.close();

      const dbV3 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV3 = await dbV3.addCollections({
        heroes: {
          schema: heroSchemaV3,
          migrationStrategies: migrationsV0toV3,
          autoMigrate: false,
        },
      });

      // Track progress
      const progressValues: number[] = [];
      const migrationState = collectionsV3.heroes.getMigrationState();

      migrationState.$.subscribe((state) => {
        if (state.status === 'RUNNING') {
          progressValues.push(state.count.percent);
        }
      });

      await collectionsV3.heroes.migratePromise();

      // Any progress reported is a percentage that only moves forward.
      for (const [i, percent] of progressValues.entries()) {
        expect(percent).toBeGreaterThanOrEqual(0);
        expect(percent).toBeLessThanOrEqual(100);
        if (i > 0) expect(percent).toBeGreaterThanOrEqual(progressValues[i - 1]!);
      }

      // Verify all documents migrated
      const migratedDocs = await collectionsV3.heroes.find().exec();
      expect(migratedDocs).toHaveLength(50);

      await dbV3.close();
    });
  });

  // ============================================
  // Large Dataset Migration
  // ============================================

  describe('Large Dataset Migration', () => {
    test('handles migration of 500 documents efficiently', async () => {
      const dbV0 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV0 = await dbV0.addCollections({
        heroes: { schema: heroSchemaV0 },
      });

      // Insert 500 documents in batches
      const batchSize = 100;
      for (let batch = 0; batch < 5; batch++) {
        const docs = Array.from({ length: batchSize }, (_, i) => ({
          id: `large-${batch * batchSize + i}`,
          name: `Hero ${batch * batchSize + i}`,
          power: Math.floor(Math.random() * 100),
        }));
        await collectionsV0.heroes.bulkInsert(docs);
      }

      await dbV0.close();

      const startTime = Date.now();

      const dbV1 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV1 = await dbV1.addCollections({
        heroes: {
          schema: heroSchemaV1,
          migrationStrategies: migrationsV0toV1,
          autoMigrate: false,
        },
      });

      await collectionsV1.heroes.migratePromise();

      const migrationTime = Date.now() - startTime;

      // Verify all documents migrated
      const count = await collectionsV1.heroes.count().exec();
      expect(count).toBe(500);

      // Migration should complete in reasonable time (< 10 seconds for in-memory)
      expect(migrationTime).toBeLessThan(10000);

      await dbV1.close();
    });

    test('preserves document IDs during large migration', async () => {
      const dbV0 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV0 = await dbV0.addCollections({
        heroes: { schema: heroSchemaV0 },
      });

      const originalIds = Array.from({ length: 100 }, (_, i) => `preserve-id-${i}`);
      const docs = originalIds.map((id, i) => ({
        id,
        name: `Hero ${i}`,
        power: i,
      }));
      await collectionsV0.heroes.bulkInsert(docs);

      await dbV0.close();

      const dbV1 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV1 = await dbV1.addCollections({
        heroes: {
          schema: heroSchemaV1,
          migrationStrategies: migrationsV0toV1,
          autoMigrate: false,
        },
      });

      await collectionsV1.heroes.migratePromise();

      // Verify all original IDs preserved
      for (const id of originalIds) {
        const doc = await collectionsV1.heroes.findOne(id).exec();
        expect(doc).not.toBeNull();
        expect(doc!.id).toBe(id);
      }

      await dbV1.close();
    });
  });

  // ============================================
  // Data Transformation Migration
  // ============================================

  describe('Data Transformation Migration', () => {
    test('transforms data during migration', async () => {
      const dbV0 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV0 = await dbV0.addCollections({
        heroes: { schema: heroSchemaV0 },
      });

      await collectionsV0.heroes.insert({
        id: 'transform-test',
        name: 'lowercase hero',
        power: 50,
      });

      await dbV0.close();

      // Custom migration that transforms data
      const transformMigration: MigrationStrategies = {
        1: (oldDoc: HeroDocV0): HeroDocV1 => ({
          ...oldDoc,
          name: oldDoc.name.toUpperCase(), // Transform to uppercase
          power: oldDoc.power * 2, // Double the power
          level: Math.ceil(oldDoc.power / 10), // Calculate level from power
        }),
      };

      const dbV1 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV1 = await dbV1.addCollections({
        heroes: {
          schema: heroSchemaV1,
          migrationStrategies: transformMigration,
          autoMigrate: false,
        },
      });

      await collectionsV1.heroes.migratePromise();

      const doc = await collectionsV1.heroes.findOne('transform-test').exec();
      expect(doc).not.toBeNull();
      expect(doc!.name).toBe('LOWERCASE HERO'); // Transformed
      expect(doc!.power).toBe(100); // Doubled
      expect(doc!.level).toBe(5); // Calculated

      await dbV1.close();
    });

    test('handles async migration strategies', async () => {
      const dbV0 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV0 = await dbV0.addCollections({
        heroes: { schema: heroSchemaV0 },
      });

      await collectionsV0.heroes.insert({
        id: 'async-test',
        name: 'Async Hero',
        power: 75,
      });

      await dbV0.close();

      // Async migration strategy
      const asyncMigration: MigrationStrategies = {
        1: async (oldDoc: HeroDocV0): Promise<HeroDocV1> => {
          // Simulate async operation (e.g., fetching data from external source)
          await new Promise((resolve) => setTimeout(resolve, 10));
          return {
            ...oldDoc,
            level: oldDoc.power >= 50 ? 2 : 1, // Conditional logic
          };
        },
      };

      const dbV1 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV1 = await dbV1.addCollections({
        heroes: {
          schema: heroSchemaV1,
          migrationStrategies: asyncMigration,
          autoMigrate: false,
        },
      });

      await collectionsV1.heroes.migratePromise();

      const doc = await collectionsV1.heroes.findOne('async-test').exec();
      expect(doc).not.toBeNull();
      expect(doc!.level).toBe(2); // Conditional level assignment

      await dbV1.close();
    });
  });

  // ============================================
  // Migration with Special Data
  // ============================================

  describe('Migration with Special Data', () => {
    test('preserves Unicode characters during migration', async () => {
      const dbV0 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV0 = await dbV0.addCollections({
        heroes: { schema: heroSchemaV0 },
      });

      await collectionsV0.heroes.bulkInsert([
        { id: 'unicode-1', name: '日本語ヒーロー', power: 100 },
        { id: 'unicode-2', name: '超级英雄', power: 90 },
        { id: 'unicode-3', name: 'Héros français', power: 80 },
        { id: 'unicode-4', name: '🦸‍♂️ Emoji Hero 🦸‍♀️', power: 70 },
      ]);

      await dbV0.close();

      const dbV1 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV1 = await dbV1.addCollections({
        heroes: {
          schema: heroSchemaV1,
          migrationStrategies: migrationsV0toV1,
          autoMigrate: false,
        },
      });

      await collectionsV1.heroes.migratePromise();

      const docs = await collectionsV1.heroes.find().sort({ id: 'asc' }).exec();

      expect(docs[0]!.name).toBe('日本語ヒーロー');
      expect(docs[1]!.name).toBe('超级英雄');
      expect(docs[2]!.name).toBe('Héros français');
      expect(docs[3]!.name).toBe('🦸‍♂️ Emoji Hero 🦸‍♀️');

      await dbV1.close();
    });

    test('preserves special characters during migration', async () => {
      const dbV0 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV0 = await dbV0.addCollections({
        heroes: { schema: heroSchemaV0 },
      });

      await collectionsV0.heroes.insert({
        id: 'special-chars',
        name: "Hero's \"Special\" Name\nWith\tTabs & Newlines",
        power: 50,
      });

      await dbV0.close();

      const dbV1 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV1 = await dbV1.addCollections({
        heroes: {
          schema: heroSchemaV1,
          migrationStrategies: migrationsV0toV1,
          autoMigrate: false,
        },
      });

      await collectionsV1.heroes.migratePromise();

      const doc = await collectionsV1.heroes.findOne('special-chars').exec();
      expect(doc).not.toBeNull();
      expect(doc!.name).toBe("Hero's \"Special\" Name\nWith\tTabs & Newlines");

      await dbV1.close();
    });
  });

  // ============================================
  // Migration Edge Cases
  // ============================================

  describe('Migration Edge Cases', () => {
    test('handles empty collection migration', async () => {
      const dbV0 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      await dbV0.addCollections({
        heroes: { schema: heroSchemaV0 },
      });

      // Don't insert any documents

      await dbV0.close();

      const dbV1 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV1 = await dbV1.addCollections({
        heroes: {
          schema: heroSchemaV1,
          migrationStrategies: migrationsV0toV1,
          autoMigrate: false,
        },
      });

      // Should not throw
      await collectionsV1.heroes.migratePromise();

      const count = await collectionsV1.heroes.count().exec();
      expect(count).toBe(0);

      await dbV1.close();
    });

    test('handles single document migration', async () => {
      const dbV0 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV0 = await dbV0.addCollections({
        heroes: { schema: heroSchemaV0 },
      });

      await collectionsV0.heroes.insert({
        id: 'single',
        name: 'Alone Hero',
        power: 1,
      });

      await dbV0.close();

      const dbV1 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV1 = await dbV1.addCollections({
        heroes: {
          schema: heroSchemaV1,
          migrationStrategies: migrationsV0toV1,
          autoMigrate: false,
        },
      });

      await collectionsV1.heroes.migratePromise();

      const doc = await collectionsV1.heroes.findOne('single').exec();
      expect(doc).not.toBeNull();
      expect(doc!.level).toBe(1);

      await dbV1.close();
    });

    test('handles documents with null/undefined optional fields', async () => {
      const dbV0 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV0 = await dbV0.addCollections({
        heroes: { schema: heroSchemaV0 },
      });

      await collectionsV0.heroes.insert({
        id: 'minimal',
        name: 'Minimal Hero',
        power: 0, // Edge case: zero power
      });

      await dbV0.close();

      const dbV1 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV1 = await dbV1.addCollections({
        heroes: {
          schema: heroSchemaV1,
          migrationStrategies: migrationsV0toV1,
          autoMigrate: false,
        },
      });

      await collectionsV1.heroes.migratePromise();

      const doc = await collectionsV1.heroes.findOne('minimal').exec();
      expect(doc).not.toBeNull();
      expect(doc!.power).toBe(0);
      expect(doc!.level).toBe(1);

      await dbV1.close();
    });

    test('migration with same schema version is no-op', async () => {
      const dbV0 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV0 = await dbV0.addCollections({
        heroes: { schema: heroSchemaV0 },
      });

      await collectionsV0.heroes.insert({
        id: 'no-change',
        name: 'No Change Hero',
        power: 50,
      });

      await dbV0.close();

      // Reopen with same schema version
      const dbAgain = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsAgain = await dbAgain.addCollections({
        heroes: { schema: heroSchemaV0 }, // Same version
      });

      // Should work without migration
      const doc = await collectionsAgain.heroes.findOne('no-change').exec();
      expect(doc).not.toBeNull();
      expect(doc!.name).toBe('No Change Hero');

      await dbAgain.close();
    });
  });

  // ============================================
  // Concurrent Operations During Migration
  // ============================================

  describe('Concurrent Operations During Migration', () => {
    test('handles reads during migration', async () => {
      const dbV0 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV0 = await dbV0.addCollections({
        heroes: { schema: heroSchemaV0 },
      });

      // Insert enough documents that migration takes some time
      const docs = Array.from({ length: 100 }, (_, i) => ({
        id: `concurrent-${i}`,
        name: `Hero ${i}`,
        power: i,
      }));
      await collectionsV0.heroes.bulkInsert(docs);

      await dbV0.close();

      const dbV1 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV1 = await dbV1.addCollections({
        heroes: {
          schema: heroSchemaV1,
          migrationStrategies: migrationsV0toV1,
          autoMigrate: false,
        },
      });

      // Start migration
      const migrationPromise = collectionsV1.heroes.migratePromise();

      // Perform reads during migration
      const readPromises = Array.from({ length: 10 }, async () => {
        try {
          const doc = await collectionsV1.heroes.findOne().exec();
          // Document might or might not exist during migration
          return doc;
        } catch {
          // Ignore errors during migration
          return null;
        }
      });

      await Promise.all([migrationPromise, ...readPromises]);

      // After migration, all docs should be accessible
      const count = await collectionsV1.heroes.count().exec();
      expect(count).toBe(100);

      await dbV1.close();
    });
  });

  // ============================================
  // Multiple Collections Migration
  // ============================================

  describe('Multiple Collections Migration', () => {
    interface VillainDocV0 {
      id: string;
      name: string;
      evilLevel: number;
    }

    interface VillainDocV1 {
      id: string;
      name: string;
      evilLevel: number;
      weakness: string;
    }

    const villainSchemaV0: RxJsonSchema<VillainDocV0> = {
      version: 0,
      primaryKey: 'id',
      type: 'object',
      properties: {
        id: { type: 'string', maxLength: 100 },
        name: { type: 'string' },
        evilLevel: { type: 'number' },
      },
      required: ['id', 'name', 'evilLevel'],
    };

    const villainSchemaV1: RxJsonSchema<VillainDocV1> = {
      version: 1,
      primaryKey: 'id',
      type: 'object',
      properties: {
        id: { type: 'string', maxLength: 100 },
        name: { type: 'string' },
        evilLevel: { type: 'number' },
        weakness: { type: 'string' },
      },
      required: ['id', 'name', 'evilLevel', 'weakness'],
    };

    test('migrates multiple collections independently', async () => {
      const dbV0 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV0 = await dbV0.addCollections({
        heroes: { schema: heroSchemaV0 },
        villains: { schema: villainSchemaV0 },
      });

      await collectionsV0.heroes.bulkInsert([
        { id: 'h1', name: 'Hero 1', power: 100 },
        { id: 'h2', name: 'Hero 2', power: 90 },
      ]);

      await collectionsV0.villains.bulkInsert([
        { id: 'v1', name: 'Villain 1', evilLevel: 80 },
        { id: 'v2', name: 'Villain 2', evilLevel: 70 },
      ]);

      await dbV0.close();

      const dbV1 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV1 = await dbV1.addCollections({
        heroes: {
          schema: heroSchemaV1,
          migrationStrategies: migrationsV0toV1,
          autoMigrate: false,
        },
        villains: {
          schema: villainSchemaV1,
          migrationStrategies: {
            1: (oldDoc: VillainDocV0): VillainDocV1 => ({
              ...oldDoc,
              weakness: 'unknown',
            }),
          },
          autoMigrate: false,
        },
      });

      // Migrate both collections
      await Promise.all([
        collectionsV1.heroes.migratePromise(),
        collectionsV1.villains.migratePromise(),
      ]);

      // Verify heroes migrated
      const heroes = await collectionsV1.heroes.find().exec();
      expect(heroes).toHaveLength(2);
      heroes.forEach((h) => expect(h.level).toBe(1));

      // Verify villains migrated
      const villains = await collectionsV1.villains.find().exec();
      expect(villains).toHaveLength(2);
      villains.forEach((v) => expect(v.weakness).toBe('unknown'));

      await dbV1.close();
    });
  });

  // ============================================
  // Migration After CRUD Operations
  // ============================================

  describe('Migration After CRUD Operations', () => {
    test('migrates documents that were updated before migration', async () => {
      const dbV0 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV0 = await dbV0.addCollections({
        heroes: { schema: heroSchemaV0 },
      });

      // Insert
      const doc = await collectionsV0.heroes.insert({
        id: 'updated-hero',
        name: 'Original',
        power: 10,
      });

      // Update
      await doc.patch({ name: 'Updated', power: 20 });

      await dbV0.close();

      const dbV1 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV1 = await dbV1.addCollections({
        heroes: {
          schema: heroSchemaV1,
          migrationStrategies: migrationsV0toV1,
          autoMigrate: false,
        },
      });

      await collectionsV1.heroes.migratePromise();

      const migratedDoc = await collectionsV1.heroes.findOne('updated-hero').exec();
      expect(migratedDoc).not.toBeNull();
      expect(migratedDoc!.name).toBe('Updated'); // Should have latest value
      expect(migratedDoc!.power).toBe(20);

      await dbV1.close();
    });

    test('does not migrate deleted documents', async () => {
      const dbV0 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV0 = await dbV0.addCollections({
        heroes: { schema: heroSchemaV0 },
      });

      // Insert and delete
      const doc = await collectionsV0.heroes.insert({
        id: 'deleted-hero',
        name: 'To Be Deleted',
        power: 1,
      });
      await doc.remove();

      // Insert another that stays
      await collectionsV0.heroes.insert({
        id: 'kept-hero',
        name: 'Keeping',
        power: 99,
      });

      await dbV0.close();

      const dbV1 = await createRxDatabase({
        name: dbName,
        storage: createStorage(),
      });

      const collectionsV1 = await dbV1.addCollections({
        heroes: {
          schema: heroSchemaV1,
          migrationStrategies: migrationsV0toV1,
          autoMigrate: false,
        },
      });

      await collectionsV1.heroes.migratePromise();

      // Deleted doc should not be present
      const deletedDoc = await collectionsV1.heroes.findOne('deleted-hero').exec();
      expect(deletedDoc).toBeNull();

      // Kept doc should be migrated
      const keptDoc = await collectionsV1.heroes.findOne('kept-hero').exec();
      expect(keptDoc).not.toBeNull();
      expect(keptDoc!.level).toBe(1);

      await dbV1.close();
    });
  });
});
