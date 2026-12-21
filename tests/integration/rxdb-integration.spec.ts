/**
 * RxDB Integration Tests
 *
 * These tests verify that the SQLite storage works correctly with the actual RxDB API.
 * This is critical for ensuring end-to-end compatibility.
 */

import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import {
  createRxDatabase,
  addRxPlugin,
  type RxDatabase,
  type RxCollection,
  type RxJsonSchema,
} from 'rxdb';
import { RxDBDevModePlugin } from 'rxdb/plugins/dev-mode';
import { wrappedValidateAjvStorage } from 'rxdb/plugins/validate-ajv';
import { RxDBQueryBuilderPlugin } from 'rxdb/plugins/query-builder';

import { getRxStorageSQLite } from '../../src/index.js';
import { getNodeAdapter } from '../../src/adapters/node/index.js';

// Add RxDB plugins
addRxPlugin(RxDBDevModePlugin);
addRxPlugin(RxDBQueryBuilderPlugin);

// ============================================
// Test Schema
// ============================================

interface HeroDocument {
  id: string;
  name: string;
  color: string;
  hp: number;
  skills: string[];
  createdAt: number;
}

const heroSchema: RxJsonSchema<HeroDocument> = {
  version: 0,
  primaryKey: 'id',
  type: 'object',
  properties: {
    id: { type: 'string', maxLength: 100 },
    name: { type: 'string', maxLength: 200 },
    color: { type: 'string', maxLength: 50 },
    hp: { type: 'number', minimum: 0, maximum: 1000, multipleOf: 1 },
    skills: { type: 'array', items: { type: 'string' } },
    createdAt: { type: 'number', minimum: 0, maximum: 9999999999999, multipleOf: 1 },
  },
  required: ['id', 'name', 'color', 'hp'],
  indexes: ['name', 'color', ['color', 'hp']],
};

// ============================================
// Test Suite
// ============================================

describe('RxDB Integration Tests', () => {
  let db: RxDatabase;
  let collection: RxCollection<HeroDocument>;

  beforeEach(async () => {
    // Create a new database for each test
    db = await createRxDatabase({
      name: `test-db-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      storage: wrappedValidateAjvStorage({
        storage: getRxStorageSQLite({
          adapter: getNodeAdapter,
          node: { inMemory: true },
        }),
      }),
    });

    // Add collection
    const collections = await db.addCollections({
      heroes: { schema: heroSchema },
    });
    collection = collections.heroes;
  });

  afterEach(async () => {
    if (db) {
      await db.close();
    }
  });

  // ============================================
  // Basic CRUD Tests
  // ============================================

  describe('Basic CRUD Operations', () => {
    test('creates a document', async () => {
      const doc = await collection.insert({
        id: 'hero-1',
        name: 'Superman',
        color: 'blue',
        hp: 100,
        skills: ['flight', 'strength'],
        createdAt: Date.now(),
      });

      expect(doc.id).toBe('hero-1');
      expect(doc.name).toBe('Superman');
      expect(doc.hp).toBe(100);
    });

    test('reads a document by ID', async () => {
      await collection.insert({
        id: 'hero-2',
        name: 'Batman',
        color: 'black',
        hp: 80,
        skills: ['intelligence', 'gadgets'],
        createdAt: Date.now(),
      });

      const doc = await collection.findOne('hero-2').exec();
      expect(doc).not.toBeNull();
      expect(doc!.name).toBe('Batman');
    });

    test('updates a document', async () => {
      const doc = await collection.insert({
        id: 'hero-3',
        name: 'Flash',
        color: 'red',
        hp: 70,
        skills: ['speed'],
        createdAt: Date.now(),
      });

      await doc.patch({ hp: 85 });

      const updated = await collection.findOne('hero-3').exec();
      expect(updated!.hp).toBe(85);
    });

    test('deletes a document', async () => {
      const doc = await collection.insert({
        id: 'hero-4',
        name: 'Aquaman',
        color: 'green',
        hp: 90,
        skills: ['swimming'],
        createdAt: Date.now(),
      });

      await doc.remove();

      const deleted = await collection.findOne('hero-4').exec();
      expect(deleted).toBeNull();
    });

    test('bulk inserts multiple documents', async () => {
      const heroes = [
        { id: 'bulk-1', name: 'Hero 1', color: 'red', hp: 50, skills: [], createdAt: Date.now() },
        { id: 'bulk-2', name: 'Hero 2', color: 'blue', hp: 60, skills: [], createdAt: Date.now() },
        { id: 'bulk-3', name: 'Hero 3', color: 'green', hp: 70, skills: [], createdAt: Date.now() },
      ];

      const result = await collection.bulkInsert(heroes);
      expect(result.success.length).toBe(3);

      const allDocs = await collection.find().exec();
      expect(allDocs.length).toBe(3);
    });
  });

  // ============================================
  // Query Tests
  // ============================================

  describe('Query Operations', () => {
    beforeEach(async () => {
      // Insert test data
      await collection.bulkInsert([
        { id: 'q1', name: 'Superman', color: 'blue', hp: 100, skills: ['flight'], createdAt: 1 },
        { id: 'q2', name: 'Batman', color: 'black', hp: 80, skills: ['gadgets'], createdAt: 2 },
        { id: 'q3', name: 'Flash', color: 'red', hp: 70, skills: ['speed'], createdAt: 3 },
        { id: 'q4', name: 'Wonder Woman', color: 'red', hp: 95, skills: ['strength'], createdAt: 4 },
        { id: 'q5', name: 'Aquaman', color: 'green', hp: 85, skills: ['swimming'], createdAt: 5 },
      ]);
    });

    test('finds documents by equality', async () => {
      const docs = await collection.find({ selector: { color: 'red' } }).exec();
      expect(docs.length).toBe(2);
    });

    test('finds documents with $gt operator', async () => {
      const docs = await collection.find({ selector: { hp: { $gt: 85 } } }).exec();
      expect(docs.length).toBe(2); // Superman (100), Wonder Woman (95)
    });

    test('finds documents with $in operator', async () => {
      const docs = await collection.find({
        selector: { color: { $in: ['blue', 'green'] } },
      }).exec();
      expect(docs.length).toBe(2); // Superman (blue), Aquaman (green)
    });

    test('finds documents with combined selectors', async () => {
      const docs = await collection.find({
        selector: {
          color: 'red',
          hp: { $gte: 90 },
        },
      }).exec();
      expect(docs.length).toBe(1);
      expect(docs[0]!.name).toBe('Wonder Woman');
    });

    test('sorts documents ascending', async () => {
      const docs = await collection.find({
        selector: {},
        sort: [{ hp: 'asc' }],
      }).exec();

      expect(docs[0]!.name).toBe('Flash'); // 70
      expect(docs[docs.length - 1]!.name).toBe('Superman'); // 100
    });

    test('sorts documents descending', async () => {
      const docs = await collection.find({
        selector: {},
        sort: [{ hp: 'desc' }],
      }).exec();

      expect(docs[0]!.name).toBe('Superman'); // 100
      expect(docs[docs.length - 1]!.name).toBe('Flash'); // 70
    });

    test('limits results', async () => {
      const docs = await collection.find({
        selector: {},
        limit: 2,
      }).exec();

      expect(docs.length).toBe(2);
    });

    test('skips results', async () => {
      const docs = await collection.find({
        selector: {},
        sort: [{ createdAt: 'asc' }],
        skip: 2,
      }).exec();

      expect(docs.length).toBe(3);
      expect(docs[0]!.id).toBe('q3'); // Flash (createdAt: 3)
    });

    test('counts documents', async () => {
      const count = await collection.count({ selector: { color: 'red' } }).exec();
      expect(count).toBe(2);
    });

    test('finds one document', async () => {
      const doc = await collection.findOne({ selector: { name: 'Batman' } }).exec();
      expect(doc).not.toBeNull();
      expect(doc!.color).toBe('black');
    });
  });

  // ============================================
  // Subscription Tests
  // ============================================

  describe('Reactive Subscriptions', () => {
    test('subscribes to document changes', async () => {
      const doc = await collection.insert({
        id: 'sub-1',
        name: 'Reactive Hero',
        color: 'purple',
        hp: 50,
        skills: [],
        createdAt: Date.now(),
      });

      const values: number[] = [];
      const subscription = doc.$.subscribe((d) => {
        values.push(d.hp);
      });

      // Wait for initial value
      await new Promise((r) => setTimeout(r, 100));

      // Update document - need to get fresh reference after each update
      await doc.incrementalPatch({ hp: 60 });
      await new Promise((r) => setTimeout(r, 100));

      await doc.incrementalPatch({ hp: 70 });
      await new Promise((r) => setTimeout(r, 100));

      subscription.unsubscribe();

      expect(values).toContain(50);
      expect(values).toContain(60);
      expect(values).toContain(70);
    });

    test('subscribes to query results', async () => {
      await collection.insert({
        id: 'query-sub-1',
        name: 'Hero A',
        color: 'blue',
        hp: 50,
        skills: [],
        createdAt: Date.now(),
      });

      const results: number[] = [];
      const subscription = collection
        .find({ selector: { color: 'blue' } })
        .$.subscribe((docs) => {
          results.push(docs.length);
        });

      await new Promise((r) => setTimeout(r, 50));

      // Add another blue hero
      await collection.insert({
        id: 'query-sub-2',
        name: 'Hero B',
        color: 'blue',
        hp: 60,
        skills: [],
        createdAt: Date.now(),
      });

      await new Promise((r) => setTimeout(r, 50));

      subscription.unsubscribe();

      expect(results).toContain(1);
      expect(results).toContain(2);
    });
  });

  // ============================================
  // Multiple Collections Tests
  // ============================================

  describe('Multiple Collections', () => {
    interface VillainDocument {
      id: string;
      name: string;
      power: number;
    }

    const villainSchema: RxJsonSchema<VillainDocument> = {
      version: 0,
      primaryKey: 'id',
      type: 'object',
      properties: {
        id: { type: 'string', maxLength: 100 },
        name: { type: 'string' },
        power: { type: 'number' },
      },
      required: ['id', 'name', 'power'],
    };

    test('creates multiple collections on same database', async () => {
      const collections = await db.addCollections({
        villains: { schema: villainSchema },
      });

      await collection.insert({
        id: 'hero-multi',
        name: 'Superman',
        color: 'blue',
        hp: 100,
        skills: [],
        createdAt: Date.now(),
      });

      await collections.villains.insert({
        id: 'villain-1',
        name: 'Lex Luthor',
        power: 50,
      });

      const heroes = await collection.find().exec();
      const villains = await collections.villains.find().exec();

      expect(heroes.length).toBe(1);
      expect(villains.length).toBe(1);
    });
  });

  // ============================================
  // Edge Cases
  // ============================================

  describe('Edge Cases', () => {
    test('handles empty collections', async () => {
      const docs = await collection.find().exec();
      expect(docs.length).toBe(0);

      const count = await collection.count().exec();
      expect(count).toBe(0);
    });

    test('handles special characters in data', async () => {
      await collection.insert({
        id: 'special-chars',
        name: "Hero's \"Special\" Name",
        color: 'blue\nwith\ttabs',
        hp: 100,
        skills: ['skill with spaces', 'emoji 🦸'],
        createdAt: Date.now(),
      });

      const retrieved = await collection.findOne('special-chars').exec();
      expect(retrieved!.name).toBe("Hero's \"Special\" Name");
      expect(retrieved!.skills).toContain('emoji 🦸');
    });

    test('handles unicode names', async () => {
      await collection.insert({
        id: 'unicode-hero',
        name: '超级英雄',
        color: '蓝色',
        hp: 100,
        skills: ['飞行'],
        createdAt: Date.now(),
      });

      const retrieved = await collection.findOne('unicode-hero').exec();
      expect(retrieved!.name).toBe('超级英雄');
    });

    test('handles large skill arrays', async () => {
      const skills = Array.from({ length: 100 }, (_, i) => `skill-${i}`);
      await collection.insert({
        id: 'many-skills',
        name: 'Skilled Hero',
        color: 'gold',
        hp: 100,
        skills,
        createdAt: Date.now(),
      });

      const retrieved = await collection.findOne('many-skills').exec();
      expect(retrieved!.skills.length).toBe(100);
    });

    test('handles concurrent inserts', async () => {
      const promises = Array.from({ length: 20 }, (_, i) =>
        collection.insert({
          id: `concurrent-${i}`,
          name: `Hero ${i}`,
          color: 'mixed',
          hp: 50 + i,
          skills: [],
          createdAt: Date.now(),
        })
      );

      await Promise.all(promises);

      const docs = await collection.find({ selector: { color: 'mixed' } }).exec();
      expect(docs.length).toBe(20);
    });
  });

  // ============================================
  // Database Lifecycle Tests
  // ============================================

  describe('Database Lifecycle', () => {
    test('database can be destroyed and recreated', async () => {
      await collection.insert({
        id: 'lifecycle-1',
        name: 'Lifecycle Hero',
        color: 'orange',
        hp: 100,
        skills: [],
        createdAt: Date.now(),
      });

      const dbName = db.name;
      await db.close();

      // Create new database with same name
      const newDb = await createRxDatabase({
        name: dbName,
        storage: wrappedValidateAjvStorage({
          storage: getRxStorageSQLite({
            adapter: getNodeAdapter,
            node: { inMemory: true },
          }),
        }),
      });

      const newCollections = await newDb.addCollections({
        heroes: { schema: heroSchema },
      });

      // Should be empty (in-memory, so data is gone)
      const docs = await newCollections.heroes.find().exec();
      expect(docs.length).toBe(0);

      await newDb.close();
    });

    test('collection can be removed', async () => {
      await collection.insert({
        id: 'remove-col-1',
        name: 'Remove Test',
        color: 'pink',
        hp: 100,
        skills: [],
        createdAt: Date.now(),
      });

      await collection.remove();

      // Collection should no longer be accessible
      expect(db.collections.heroes).toBeUndefined();
    });
  });
});
