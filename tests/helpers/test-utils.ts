/**
 * Test Utilities
 *
 * Provides helper functions for creating test instances, generating test data,
 * and common test assertions.
 */

import type { RxJsonSchema, RxDocumentData, BulkWriteRow, PreparedQuery, FilledMangoQuery, RxQueryPlan } from 'rxdb';
import { createRealSQLiteAdapter, type RealSQLiteAdapter } from './real-sqlite-adapter.js';
import {
  RxStorageInstanceSQLite,
  createSQLiteStorageInstance,
} from '../../src/rx-storage-instance-sqlite.js';
import { randomCouchString } from 'rxdb/plugins/core';

// ============================================
// Test Schema Definitions
// ============================================

/**
 * Simple test document type
 */
export interface TestDoc {
  id: string;
  name: string;
  age: number;
  status: 'active' | 'inactive' | 'pending';
  email?: string;
  tags?: string[];
  metadata?: {
    createdBy: string;
    version: number;
    nested?: {
      deep: string;
    };
  };
}

/**
 * Default test collection name (used by createTestInstance)
 */
export const TEST_COLLECTION_NAME = 'test-collection';

/**
 * Default test table name in SQLite (includes schema version)
 * This follows RxDB's convention: collectionName-schemaVersion
 */
export const TEST_TABLE_NAME = 'test-collection-0';

/**
 * Simple schema for basic tests
 */
export const simpleSchema: RxJsonSchema<RxDocumentData<TestDoc>> = {
  version: 0,
  primaryKey: 'id',
  type: 'object',
  properties: {
    id: { type: 'string', maxLength: 100 },
    name: { type: 'string' },
    age: { type: 'number' },
    status: { type: 'string', enum: ['active', 'inactive', 'pending'] },
    email: { type: 'string' },
    tags: { type: 'array', items: { type: 'string' } },
    metadata: {
      type: 'object',
      properties: {
        createdBy: { type: 'string' },
        version: { type: 'number' },
        nested: {
          type: 'object',
          properties: {
            deep: { type: 'string' },
          },
        },
      },
    },
    _deleted: { type: 'boolean' },
    _rev: { type: 'string' },
    _meta: {
      type: 'object',
      properties: {
        lwt: { type: 'number' },
      },
    },
    _attachments: { type: 'object' },
  },
  required: ['id', 'name', 'age', 'status'],
  indexes: [['status'], ['age'], ['status', 'age']],
};

/**
 * Schema with attachments enabled
 */
export const schemaWithAttachments: RxJsonSchema<RxDocumentData<TestDoc>> = {
  ...simpleSchema,
  attachments: {},
};

// ============================================
// Test Instance Factory
// ============================================

export interface TestContext {
  adapter: RealSQLiteAdapter;
  instance: RxStorageInstanceSQLite<TestDoc>;
  cleanup: () => Promise<void>;
}

/**
 * Create a test storage instance with real SQLite adapter
 */
export async function createTestInstance(
  options: {
    databaseName?: string;
    collectionName?: string;
    schema?: RxJsonSchema<RxDocumentData<TestDoc>>;
  } = {}
): Promise<TestContext> {
  const {
    databaseName = `test-db-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    collectionName = 'test-collection',
    schema = simpleSchema,
  } = options;

  const adapter = createRealSQLiteAdapter();
  await adapter.open(databaseName);

  const instance = await createSQLiteStorageInstance<TestDoc>(
    { name: 'sqlite', rxdbVersion: '15.0.0' },
    {
      databaseName,
      collectionName,
      schema,
      options: {} as any,
      devMode: true,
      multiInstance: false,
      databaseInstanceToken: randomCouchString(10),
    },
    adapter
  );

  const cleanup = async () => {
    await instance.close();
    await adapter.close();
  };

  return { adapter, instance, cleanup };
}

// ============================================
// Test Data Generators
// ============================================

let docCounter = 0;

/**
 * Generate a unique test document
 */
export function generateTestDoc(overrides: Partial<TestDoc> = {}): TestDoc {
  docCounter++;
  const doc: TestDoc = {
    id: overrides.id ?? `doc-${docCounter}-${Date.now()}`,
    name: overrides.name ?? `Test User ${docCounter}`,
    age: overrides.age ?? 25 + (docCounter % 50),
    status: overrides.status ?? 'active',
  };
  // Only add optional properties if they're defined
  if (overrides.email !== undefined) doc.email = overrides.email;
  if (overrides.tags !== undefined) doc.tags = overrides.tags;
  if (overrides.metadata !== undefined) doc.metadata = overrides.metadata;
  return doc;
}

/**
 * Generate multiple test documents
 */
export function generateTestDocs(count: number, overridesFn?: (index: number) => Partial<TestDoc>): TestDoc[] {
  return Array.from({ length: count }, (_, i) => {
    const overrides = overridesFn ? overridesFn(i) : {};
    return generateTestDoc(overrides);
  });
}

/**
 * Create a BulkWriteRow for inserting a new document
 */
export function createInsertRow(doc: TestDoc): BulkWriteRow<TestDoc> {
  const docData: RxDocumentData<TestDoc> = {
    ...doc,
    _deleted: false,
    _rev: '',
    _meta: {
      lwt: Date.now(),
    },
    _attachments: {},
  };

  return {
    document: docData,
  };
}

/**
 * Create a BulkWriteRow for updating an existing document
 */
export function createUpdateRow(
  newDoc: TestDoc,
  previous: RxDocumentData<TestDoc>
): BulkWriteRow<TestDoc> {
  const docData: RxDocumentData<TestDoc> = {
    ...newDoc,
    _deleted: false,
    _rev: '',
    _meta: {
      lwt: Date.now(),
    },
    _attachments: previous._attachments ?? {},
  };

  return {
    document: docData,
    previous,
  };
}

/**
 * Create a BulkWriteRow for deleting a document
 */
export function createDeleteRow(previous: RxDocumentData<TestDoc>): BulkWriteRow<TestDoc> {
  const docData: RxDocumentData<TestDoc> = {
    ...previous,
    _deleted: true,
    _rev: '',
    _meta: {
      lwt: Date.now(),
    },
  };

  return {
    document: docData,
    previous,
  };
}

// ============================================
// Test Assertions Helpers
// ============================================

/**
 * Assert that a document was written successfully
 */
export function assertNoErrors(result: { error: any[] }): void {
  if (result.error.length > 0) {
    const errors = result.error.map((e) => JSON.stringify(e, null, 2)).join('\n');
    throw new Error(`Expected no errors but got:\n${errors}`);
  }
}

/**
 * Assert that a write resulted in a conflict error
 */
export function assertConflictError(result: { error: any[] }, expectedDocId: string): void {
  const conflictError = result.error.find(
    (e) => e.status === 409 && e.documentId === expectedDocId
  );
  if (!conflictError) {
    throw new Error(
      `Expected conflict error for document ${expectedDocId} but got: ${JSON.stringify(result.error)}`
    );
  }
}

/**
 * Assert that documents match (ignoring _rev and _meta.lwt)
 */
export function assertDocumentsMatch(
  actual: RxDocumentData<TestDoc>,
  expected: Partial<TestDoc>,
  message?: string
): void {
  const prefix = message ? `${message}: ` : '';

  for (const [key, expectedValue] of Object.entries(expected)) {
    if (key === '_rev' || key === '_meta') continue;
    const actualValue = (actual as any)[key];
    if (JSON.stringify(actualValue) !== JSON.stringify(expectedValue)) {
      throw new Error(
        `${prefix}Document mismatch on field "${key}": expected ${JSON.stringify(expectedValue)}, got ${JSON.stringify(actualValue)}`
      );
    }
  }
}

// ============================================
// Query Helpers
// ============================================

/**
 * Default query plan for testing - satisfies RxQueryPlan interface
 */
export const DEFAULT_QUERY_PLAN: RxQueryPlan = {
  index: [],
  startKeys: [],
  endKeys: [],
  inclusiveEnd: true,
  inclusiveStart: true,
  sortSatisfiedByIndex: false,
  selectorSatisfiedByIndex: false,
};

/**
 * Create a prepared query object for testing
 * This creates a minimal valid PreparedQuery that satisfies RxDB's type requirements
 */
export function createPreparedQuery<RxDocType = TestDoc>(
  selector: Record<string, unknown>,
  options: {
    sort?: Array<{ [key: string]: 'asc' | 'desc' }>;
    limit?: number;
    skip?: number;
  } = {}
): PreparedQuery<RxDocType> {
  return {
    query: {
      selector,
      sort: options.sort ?? [],
      skip: options.skip ?? 0,
      limit: options.limit,
    } as FilledMangoQuery<RxDocType>,
    queryPlan: DEFAULT_QUERY_PLAN,
  };
}

/**
 * Shorthand to create a test query - for use in tests where we don't care about full typing
 * Use this when you just need { query: {...}, queryPlan: {...} }
 */
export function testQuery(
  selector: Record<string, unknown>,
  options: { sort?: Array<Record<string, 'asc' | 'desc'>>; limit?: number; skip?: number } = {}
): PreparedQuery<any> {
  const query: FilledMangoQuery<any> = {
    selector: selector as any,
    sort: options.sort ?? [],
    skip: options.skip ?? 0,
  };
  if (options.limit !== undefined) {
    query.limit = options.limit;
  }
  return {
    query,
    queryPlan: DEFAULT_QUERY_PLAN,
  };
}

// ============================================
// Wait Utilities
// ============================================

/**
 * Wait for a specified number of milliseconds
 */
export function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Wait for a condition to be true
 */
export async function waitFor(
  condition: () => boolean | Promise<boolean>,
  options: { timeout?: number; interval?: number } = {}
): Promise<void> {
  const { timeout = 5000, interval = 50 } = options;
  const startTime = Date.now();

  while (Date.now() - startTime < timeout) {
    if (await condition()) {
      return;
    }
    await wait(interval);
  }

  throw new Error(`Condition not met within ${timeout}ms`);
}

// ============================================
// Data Type Test Helpers
// ============================================

/**
 * Generate documents with various data types for edge case testing
 */
export function generateEdgeCaseDocuments(): TestDoc[] {
  return [
    // Unicode and special characters
    generateTestDoc({ id: 'unicode-1', name: '日本語テスト' }),
    generateTestDoc({ id: 'unicode-2', name: 'Ёлка' }),
    generateTestDoc({ id: 'unicode-3', name: '🎉 Emoji Test 🚀' }),
    generateTestDoc({ id: 'special-1', name: "Test's \"quoted\" name" }),
    generateTestDoc({ id: 'special-2', name: 'Line\nBreak\tTab' }),
    generateTestDoc({ id: 'special-3', name: 'Backslash\\Test' }),

    // Edge numbers
    generateTestDoc({ id: 'num-1', age: 0 }),
    generateTestDoc({ id: 'num-2', age: -1 }),
    generateTestDoc({ id: 'num-3', age: Number.MAX_SAFE_INTEGER }),

    // Empty/null values
    generateTestDoc({ id: 'empty-1', name: '', age: 0, status: 'active' }),
    generateTestDoc({ id: 'empty-2', tags: [] }),
    generateTestDoc({ id: 'empty-3', metadata: { createdBy: '', version: 0 } }),

    // Long strings
    generateTestDoc({ id: 'long-1', name: 'A'.repeat(10000) }),

    // Complex nested data
    generateTestDoc({
      id: 'nested-1',
      metadata: {
        createdBy: 'test',
        version: 1,
        nested: {
          deep: 'value',
        },
      },
    }),
  ];
}

/**
 * Large document for performance testing
 */
export function generateLargeDocument(sizeKB: number = 100): TestDoc {
  const baseSize = JSON.stringify(generateTestDoc()).length;
  const paddingNeeded = sizeKB * 1024 - baseSize;
  const padding = 'X'.repeat(Math.max(0, paddingNeeded));

  return generateTestDoc({
    id: `large-doc-${sizeKB}kb`,
    name: padding,
  });
}

// ============================================
// Performance Helpers
// ============================================

/**
 * Measure execution time of an async function
 */
export async function measureTime<T>(fn: () => Promise<T>): Promise<{ result: T; durationMs: number }> {
  const start = performance.now();
  const result = await fn();
  const durationMs = performance.now() - start;
  return { result, durationMs };
}

/**
 * Run a function multiple times and return statistics
 */
export async function benchmark(
  fn: () => Promise<void>,
  options: { iterations?: number; warmup?: number } = {}
): Promise<{
  avg: number;
  min: number;
  max: number;
  p50: number;
  p95: number;
  p99: number;
}> {
  const { iterations = 100, warmup = 10 } = options;
  const times: number[] = [];

  // Warmup
  for (let i = 0; i < warmup; i++) {
    await fn();
  }

  // Measured runs
  for (let i = 0; i < iterations; i++) {
    const { durationMs } = await measureTime(fn);
    times.push(durationMs);
  }

  times.sort((a, b) => a - b);

  return {
    avg: times.reduce((a, b) => a + b, 0) / times.length,
    min: times[0]!,
    max: times[times.length - 1]!,
    p50: times[Math.floor(times.length * 0.5)]!,
    p95: times[Math.floor(times.length * 0.95)]!,
    p99: times[Math.floor(times.length * 0.99)]!,
  };
}

// Reset counter between test files
export function resetDocCounter(): void {
  docCounter = 0;
}
