/**
 * Stress and Load Tests
 *
 * Production-critical tests for:
 * - High-volume data operations
 * - Memory pressure handling
 * - Sustained load scenarios
 * - Large document handling
 * - Bulk operation limits
 * - Query performance under load
 */

import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import {
  createTestInstance,
  generateTestDoc,
  createInsertRow,
  createUpdateRow,
  resetDocCounter,
  wait,
  measureTime,
  type TestContext,
} from '../helpers/index.js';
import type { TestDoc } from '../helpers/test-utils.js';

/**
 * Cycles through four statuses. 'archived' is outside the schema's enum on purpose:
 * these tests drive the storage instance directly (no schema validation) and query on it.
 */
const STATUSES = ['active', 'inactive', 'pending', 'archived'] as const;
const statusAt = (i: number) => STATUSES[i % STATUSES.length] as TestDoc['status'];

describe('Stress and Load Tests', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    resetDocCounter();
    ctx = await createTestInstance();
  });

  afterEach(async () => {
    try {
      await ctx.cleanup();
    } catch {
      // Ignore cleanup errors in stress tests
    }
  });

  // ============================================
  // High-Volume Insert Tests
  // ============================================

  describe('High-Volume Inserts', () => {
    test('inserts 1000 documents in single bulk write', async () => {
      const docs = Array.from({ length: 1000 }, (_, i) =>
        generateTestDoc({ id: `bulk-1k-${i}`, age: i % 100 })
      );

      const { durationMs } = await measureTime(() =>
        ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'test')
      );

      const count = await ctx.instance.count({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);

      expect(count.count).toBe(1000);
      expect(durationMs).toBeLessThan(5000); // Should complete in < 5 seconds
    });

    test('inserts 5000 documents in batches', async () => {
      const batchSize = 500;
      const totalDocs = 5000;

      const start = performance.now();

      for (let batch = 0; batch < totalDocs / batchSize; batch++) {
        const docs = Array.from({ length: batchSize }, (_, i) => {
          const idx = batch * batchSize + i;
          return generateTestDoc({ id: `batch-5k-${idx}`, age: idx % 100 });
        });
        await ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'test');
      }

      const duration = performance.now() - start;

      const count = await ctx.instance.count({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);

      expect(count.count).toBe(5000);
      expect(duration).toBeLessThan(15000); // Should complete in < 15 seconds
    });

    test('inserts 10000 documents with varied sizes', async () => {
      const start = performance.now();

      for (let batch = 0; batch < 20; batch++) {
        const docs = Array.from({ length: 500 }, (_, i) => {
          const idx = batch * 500 + i;
          // Vary document size
          const tags = Array.from({ length: idx % 10 }, (_, t) => `tag-${t}`);
          return generateTestDoc({
            id: `varied-10k-${idx}`,
            age: idx % 100,
            tags,
            ...(idx % 3 === 0 && {
              metadata: {
                createdBy: `user-${idx}`,
                version: idx,
                nested: { deep: `value-${idx}` },
              },
            }),
          });
        });
        await ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'test');
      }

      const duration = performance.now() - start;

      const count = await ctx.instance.count({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);

      expect(count.count).toBe(10000);
      expect(duration).toBeLessThan(30000); // Should complete in < 30 seconds
    });
  });

  // ============================================
  // High-Volume Query Tests
  // ============================================

  describe('High-Volume Queries', () => {
    beforeEach(async () => {
      // Pre-populate with data
      for (let batch = 0; batch < 10; batch++) {
        const docs = Array.from({ length: 100 }, (_, i) => {
          const idx = batch * 100 + i;
          return generateTestDoc({
            id: `query-stress-${idx}`,
            age: idx % 100,
            status: idx % 3 === 0 ? 'active' : idx % 3 === 1 ? 'inactive' : 'pending',
          });
        });
        await ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'setup');
      }
    });

    test('executes 100 sequential queries', async () => {
      const start = performance.now();

      for (let i = 0; i < 100; i++) {
        await ctx.instance.query({
          query: { selector: { age: { $gte: i % 50 } } },
          queryPlan: { index: [] },
        } as any);
      }

      const duration = performance.now() - start;
      expect(duration).toBeLessThan(5000); // 100 queries in < 5 seconds
    });

    test('executes 50 concurrent queries', async () => {
      const start = performance.now();

      const queries = Array.from({ length: 50 }, (_, i) =>
        ctx.instance.query({
          query: { selector: { age: { $gte: i % 50 } } },
          queryPlan: { index: [] },
        } as any)
      );

      await Promise.all(queries);

      const duration = performance.now() - start;
      expect(duration).toBeLessThan(3000); // 50 concurrent queries in < 3 seconds
    });

    test('handles complex queries on large dataset', async () => {
      const { result, durationMs } = await measureTime(() =>
        ctx.instance.query({
          query: {
            selector: {
              $and: [
                { age: { $gte: 20, $lte: 80 } },
                { status: { $in: ['active', 'pending'] } },
              ],
            },
            sort: [{ age: 'desc' }],
            limit: 100,
          },
          queryPlan: { index: [] },
        } as any)
      );

      expect(result.documents.length).toBeLessThanOrEqual(100);
      expect(durationMs).toBeLessThan(1000); // Complex query in < 1 second
    });

    test('handles pagination through large result set', async () => {
      const pageSize = 50;
      const start = performance.now();
      const allIds: string[] = [];

      for (let skip = 0; skip < 1000; skip += pageSize) {
        const result = await ctx.instance.query({
          query: {
            selector: {},
            sort: [{ age: 'asc' }],
            skip,
            limit: pageSize,
          },
          queryPlan: { index: [] },
        } as any);

        allIds.push(...result.documents.map(d => d.id));
      }

      const duration = performance.now() - start;

      expect(allIds.length).toBe(1000);
      expect(duration).toBeLessThan(5000); // Pagination in < 5 seconds
    });
  });

  // ============================================
  // Large Document Tests
  // ============================================

  describe('Large Documents', () => {
    test('handles 100KB document', async () => {
      const largeContent = 'X'.repeat(100 * 1024);
      const doc = generateTestDoc({
        id: 'large-100kb',
        name: largeContent,
      });

      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['large-100kb'], false))[0]!;
      expect(retrieved.name.length).toBe(100 * 1024);
    });

    test('handles 1MB document', async () => {
      const largeContent = 'Y'.repeat(1024 * 1024);
      const doc = generateTestDoc({
        id: 'large-1mb',
        name: largeContent,
      });

      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['large-1mb'], false))[0]!;
      expect(retrieved.name.length).toBe(1024 * 1024);
    });

    test('handles many medium-sized documents', async () => {
      const docs = Array.from({ length: 100 }, (_, i) => {
        const content = `Document-${i}-`.padEnd(10 * 1024, 'X'); // 10KB each
        return generateTestDoc({
          id: `medium-${i}`,
          name: content,
        });
      });

      const start = performance.now();
      await ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'test');
      const duration = performance.now() - start;

      expect(duration).toBeLessThan(10000); // 100 x 10KB docs in < 10 seconds

      const count = await ctx.instance.count({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);
      expect(count.count).toBe(100);
    });

    test('handles document with large array', async () => {
      const largeArray = Array.from({ length: 10000 }, (_, i) => `item-${i}`);
      const doc = generateTestDoc({
        id: 'large-array',
        tags: largeArray,
      });

      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['large-array'], false))[0]!;
      expect(retrieved.tags).toHaveLength(10000);
    });

    test('handles deeply nested object', async () => {
      // Build 50-level deep object
      let nested: any = { value: 'deepest' };
      for (let i = 0; i < 50; i++) {
        nested = { level: i, child: nested };
      }

      const doc = generateTestDoc({
        id: 'deep-nested-50',
        metadata: {
          createdBy: 'test',
          version: 1,
          nested: nested as any,
        },
      });

      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['deep-nested-50'], false))[0]!;

      // Traverse to verify
      let current: any = retrieved.metadata?.nested;
      for (let i = 49; i >= 0; i--) {
        expect(current.level).toBe(i);
        current = current.child;
      }
      expect(current.value).toBe('deepest');
    });
  });

  // ============================================
  // Sustained Load Tests
  // ============================================

  describe('Sustained Load', () => {
    test('handles sustained write load over time', async () => {
      const iterations = 100;
      const docsPerIteration = 10;
      const errors: Error[] = [];

      const start = performance.now();

      for (let i = 0; i < iterations; i++) {
        try {
          const docs = Array.from({ length: docsPerIteration }, (_, j) =>
            generateTestDoc({ id: `sustained-${i}-${j}` })
          );
          await ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'test');

          // Small delay to simulate realistic load
          if (i % 10 === 0) {
            await wait(10);
          }
        } catch (err) {
          errors.push(err as Error);
        }
      }

      const duration = performance.now() - start;

      expect(errors).toHaveLength(0);

      const count = await ctx.instance.count({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);

      expect(count.count).toBe(iterations * docsPerIteration);
      expect(duration).toBeLessThan(30000); // 1000 docs in < 30 seconds
    });

    test('handles sustained mixed read/write load', async () => {
      // Pre-populate
      const initialDocs = Array.from({ length: 100 }, (_, i) =>
        generateTestDoc({ id: `mixed-load-${i}`, age: i })
      );
      await ctx.instance.bulkWrite(initialDocs.map(d => createInsertRow(d)), 'setup');

      const iterations = 200;
      let writeCount = 0;
      let readCount = 0;
      const errors: Error[] = [];

      const start = performance.now();

      for (let i = 0; i < iterations; i++) {
        try {
          if (i % 3 === 0) {
            // Write
            await ctx.instance.bulkWrite(
              [createInsertRow(generateTestDoc({ id: `mixed-new-${i}` }))],
              'test'
            );
            writeCount++;
          } else {
            // Read
            await ctx.instance.query({
              query: { selector: { age: { $gte: i % 50 } } },
              queryPlan: { index: [] },
            } as any);
            readCount++;
          }
        } catch (err) {
          errors.push(err as Error);
        }
      }

      const duration = performance.now() - start;

      expect(errors).toHaveLength(0);
      expect(writeCount).toBeGreaterThan(50);
      expect(readCount).toBeGreaterThan(100);
      expect(duration).toBeLessThan(15000);
    });

    test('handles burst traffic', async () => {
      // Burst of operations followed by idle period, repeated
      const errors: Error[] = [];

      for (let burst = 0; burst < 5; burst++) {
        // Burst: 50 concurrent operations
        const operations = Array.from({ length: 50 }, (_, i) =>
          ctx.instance.bulkWrite(
            [createInsertRow(generateTestDoc({ id: `burst-${burst}-${i}` }))],
            'test'
          ).catch(err => errors.push(err))
        );

        await Promise.all(operations);

        // Idle period
        await wait(100);
      }

      expect(errors).toHaveLength(0);

      const count = await ctx.instance.count({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);

      expect(count.count).toBe(250); // 5 bursts * 50 docs
    });
  });

  // ============================================
  // Update/Delete Under Load Tests
  // ============================================

  describe('Updates and Deletes Under Load', () => {
    test('handles many sequential updates to same document', async () => {
      const doc = generateTestDoc({ id: 'sequential-update', age: 0 });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      for (let i = 1; i <= 100; i++) {
        const current = (await ctx.instance.findDocumentsById(['sequential-update'], false))[0]!;
        const updated = { ...doc, age: i };
        await ctx.instance.bulkWrite([createUpdateRow(updated, current)], 'test');
      }

      const final = (await ctx.instance.findDocumentsById(['sequential-update'], false))[0]!;
      expect(final.age).toBe(100);
    });

    test('handles bulk updates', async () => {
      // Insert docs
      const docs = Array.from({ length: 100 }, (_, i) =>
        generateTestDoc({ id: `bulk-update-${i}`, age: i })
      );
      await ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'test');

      // Fetch all
      const allDocs = await ctx.instance.findDocumentsById(
        docs.map(d => d.id),
        false
      );

      // Update all
      const updates = allDocs.map(doc => {
        const updated = { ...doc, age: doc.age + 1000 };
        delete (updated as any)._rev;
        delete (updated as any)._meta;
        return createUpdateRow(updated as any, doc);
      });

      await ctx.instance.bulkWrite(updates, 'test');

      // Verify
      const afterUpdate = await ctx.instance.findDocumentsById(
        docs.map(d => d.id),
        false
      );

      afterUpdate.forEach(doc => {
        expect(doc.age).toBeGreaterThanOrEqual(1000);
      });
    });

    test('handles bulk deletes', async () => {
      // Insert docs
      const docs = Array.from({ length: 100 }, (_, i) =>
        generateTestDoc({ id: `bulk-delete-${i}` })
      );
      await ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'test');

      // Fetch and delete all
      const allDocs = await ctx.instance.findDocumentsById(
        docs.map(d => d.id),
        false
      );

      const deletes = allDocs.map(doc => ({
        document: { ...doc, _deleted: true, _rev: '', _meta: { lwt: Date.now() } },
        previous: doc,
      }));

      await ctx.instance.bulkWrite(deletes as any, 'test');

      // Verify all deleted
      const remaining = await ctx.instance.findDocumentsById(
        docs.map(d => d.id),
        false
      );
      expect(remaining).toHaveLength(0);
    });
  });

  // ============================================
  // getChangedDocumentsSince Under Load
  // ============================================

  describe('Replication Under Load', () => {
    test('handles getChangedDocumentsSince with 10000 documents', async () => {
      // Insert 10000 docs in batches
      for (let batch = 0; batch < 20; batch++) {
        const docs = Array.from({ length: 500 }, (_, i) => {
          const idx = batch * 500 + i;
          return generateTestDoc({ id: `repl-stress-${idx}` });
        });
        await ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'test');
      }

      // Paginate through all changes
      const start = performance.now();
      let totalRetrieved = 0;
      let checkpoint: { id: string; lwt: number } | undefined;

      while (true) {
        const result = await ctx.instance.getChangedDocumentsSince(500, checkpoint);
        if (result.documents.length === 0) break;

        totalRetrieved += result.documents.length;
        checkpoint = result.checkpoint;
      }

      const duration = performance.now() - start;

      expect(totalRetrieved).toBe(10000);
      expect(duration).toBeLessThan(10000); // Full replication in < 10 seconds
    });

    test('handles rapid changes during replication', async () => {
      // Initial data
      const initialDocs = Array.from({ length: 100 }, (_, i) =>
        generateTestDoc({ id: `rapid-repl-${i}` })
      );
      await ctx.instance.bulkWrite(initialDocs.map(d => createInsertRow(d)), 'test');

      // Start "replication" while making changes
      const replicationPromise = (async () => {
        let totalRetrieved = 0;
        let checkpoint: { id: string; lwt: number } | undefined;
        let iterations = 0;

        while (iterations < 100) { // Safety limit
          const result = await ctx.instance.getChangedDocumentsSince(20, checkpoint);
          totalRetrieved += result.documents.length;

          if (result.documents.length === 0 && iterations > 10) {
            break;
          }

          checkpoint = result.checkpoint;
          iterations++;
          await wait(5);
        }

        return totalRetrieved;
      })();

      // Make changes while replication is running
      await wait(50);
      for (let i = 0; i < 50; i++) {
        await ctx.instance.bulkWrite(
          [createInsertRow(generateTestDoc({ id: `rapid-repl-new-${i}` }))],
          'test'
        );
        await wait(10);
      }

      const totalRetrieved = await replicationPromise;

      // Should eventually retrieve all documents
      expect(totalRetrieved).toBeGreaterThanOrEqual(100);
    });
  });

  // ============================================
  // Memory Pressure Tests
  // ============================================

  describe('Memory Pressure', () => {
    test('handles inserting many unique IDs without memory issues', async () => {
      // This tests for potential memory leaks from ID indexing
      const iterations = 50;
      const docsPerIteration = 100;

      for (let i = 0; i < iterations; i++) {
        const docs = Array.from({ length: docsPerIteration }, (_, j) =>
          generateTestDoc({ id: `memory-${i}-${j}-${Math.random().toString(36)}` })
        );
        await ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'test');
      }

      const count = await ctx.instance.count({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);

      expect(count.count).toBe(iterations * docsPerIteration);
    });

    test('handles many queries without accumulating state', async () => {
      // Pre-populate
      const docs = Array.from({ length: 100 }, (_, i) =>
        generateTestDoc({ id: `query-memory-${i}`, age: i })
      );
      await ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'test');

      // Many queries
      for (let i = 0; i < 500; i++) {
        await ctx.instance.query({
          query: {
            selector: { age: { $gte: i % 50 } },
            sort: [{ age: 'asc' }],
            limit: 20,
          },
          queryPlan: { index: [] },
        } as any);
      }

      // Should still work correctly
      const finalResult = await ctx.instance.query({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);

      expect(finalResult.documents).toHaveLength(100);
    });

    test('handles creating and closing many instances', async () => {
      // This tests for connection/instance leaks
      const dbName = `instance-stress-${Date.now()}`;

      for (let i = 0; i < 20; i++) {
        const testCtx = await createTestInstance({
          databaseName: `${dbName}-${i}`,
        });

        // Do some operations
        await testCtx.instance.bulkWrite(
          [createInsertRow(generateTestDoc({ id: `instance-${i}` }))],
          'test'
        );

        await testCtx.cleanup();
      }

      // Should complete without hanging or crashing
      expect(true).toBe(true);
    });
  });

  // ============================================
  // BRUTAL STRESS TESTS - 100k+ Documents
  // ============================================

  describe('Brutal Large Dataset Tests (100k+)', () => {
    test('inserts 100,000 documents in optimized batches', async () => {
      const totalDocs = 100_000;
      const batchSize = 1000;
      const errors: Error[] = [];

      const start = performance.now();

      for (let batch = 0; batch < totalDocs / batchSize; batch++) {
        try {
          const docs = Array.from({ length: batchSize }, (_, i) => {
            const idx = batch * batchSize + i;
            return generateTestDoc({
              id: `brutal-100k-${idx}`,
              age: idx % 100,
              status: statusAt(idx),
              tags: [`tag-${idx % 10}`, `category-${idx % 5}`],
            });
          });
          await ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'test');

          // Progress logging every 10k docs
          if ((batch + 1) * batchSize % 10000 === 0) {
            const elapsed = ((performance.now() - start) / 1000).toFixed(1);
            console.log(`  Inserted ${(batch + 1) * batchSize} docs in ${elapsed}s`);
          }
        } catch (err) {
          errors.push(err as Error);
        }
      }

      const duration = performance.now() - start;

      expect(errors).toHaveLength(0);

      const count = await ctx.instance.count({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);

      expect(count.count).toBe(100_000);
      console.log(`\n  100k insert completed in ${(duration / 1000).toFixed(2)}s`);
      console.log(`  Throughput: ${((100_000 / duration) * 1000).toFixed(0)} docs/sec`);

      // Should complete within 3 minutes
      expect(duration).toBeLessThan(180_000);
    }, 300_000); // 5 minute timeout

    test('queries 50,000 documents with complex filter', async () => {
      // First insert 50k docs
      const totalDocs = 50_000;
      const batchSize = 1000;

      console.log('  Inserting 50k documents...');
      const insertStart = performance.now();

      for (let batch = 0; batch < totalDocs / batchSize; batch++) {
        const docs = Array.from({ length: batchSize }, (_, i) => {
          const idx = batch * batchSize + i;
          return generateTestDoc({
            id: `query-50k-${idx}`,
            age: idx % 100,
            status: statusAt(idx),
            name: `User ${idx}`,
          });
        });
        await ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'test');
      }

      const insertDuration = performance.now() - insertStart;
      console.log(`  Insert completed in ${(insertDuration / 1000).toFixed(2)}s`);

      // Now query with complex filter
      console.log('  Running complex queries...');
      const queryStart = performance.now();

      // Query 1: Range + equality
      const result1 = await ctx.instance.query({
        query: {
          selector: {
            age: { $gte: 25, $lte: 75 },
            status: 'active',
          },
          sort: [{ age: 'asc' }],
          limit: 1000,
        },
        queryPlan: { index: [] },
      } as any);

      // Query 2: Multiple conditions
      const result2 = await ctx.instance.query({
        query: {
          selector: {
            $and: [
              { age: { $gte: 10 } },
              { age: { $lte: 90 } },
              { status: { $in: ['active', 'pending'] } },
            ],
          },
          limit: 500,
        },
        queryPlan: { index: [] },
      } as any);

      // Query 3: Count with filter
      const count = await ctx.instance.count({
        query: {
          selector: { status: 'active' },
        },
        queryPlan: { index: [] },
      } as any);

      const queryDuration = performance.now() - queryStart;

      console.log(`  Queries completed in ${queryDuration.toFixed(0)}ms`);
      console.log(`  Result1: ${result1.documents.length} docs`);
      console.log(`  Result2: ${result2.documents.length} docs`);
      console.log(`  Active count: ${count.count}`);

      expect(result1.documents.length).toBeLessThanOrEqual(1000);
      expect(result2.documents.length).toBeLessThanOrEqual(500);
      expect(count.count).toBeGreaterThan(10000); // ~12.5k active docs expected

      // Queries should complete in reasonable time even on 50k dataset
      expect(queryDuration).toBeLessThan(10000);
    }, 180_000); // 3 minute timeout

    test('handles full table scan on 100k documents', async () => {
      const totalDocs = 100_000;
      const batchSize = 2000;

      console.log('  Inserting 100k documents...');
      const insertStart = performance.now();

      for (let batch = 0; batch < totalDocs / batchSize; batch++) {
        const docs = Array.from({ length: batchSize }, (_, i) => {
          const idx = batch * batchSize + i;
          return generateTestDoc({
            id: `scan-100k-${idx}`,
            age: idx % 100,
          });
        });
        await ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'test');
      }

      const insertDuration = performance.now() - insertStart;
      console.log(`  Insert completed in ${(insertDuration / 1000).toFixed(2)}s`);

      // Full count (table scan)
      const countStart = performance.now();
      const count = await ctx.instance.count({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);
      const countDuration = performance.now() - countStart;

      console.log(`  Full count: ${count.count} in ${countDuration.toFixed(0)}ms`);

      expect(count.count).toBe(100_000);
      expect(countDuration).toBeLessThan(5000); // Count should be fast
    }, 300_000);
  });

  // ============================================
  // Complex Nested Query Tests
  // ============================================

  describe('Complex Nested Query Tests', () => {
    beforeEach(async () => {
      // Pre-populate with varied data for complex queries
      const docs = Array.from({ length: 1000 }, (_, i) =>
        generateTestDoc({
          id: `complex-query-${i}`,
          age: i % 100,
          status: statusAt(i),
          name: `User-${i % 50}`,
          tags: [`tag-${i % 10}`, `group-${i % 5}`, i % 3 === 0 ? 'special' : 'normal'],
          metadata: {
            createdBy: `admin-${i % 3}`,
            version: i % 10,
            nested: {
              deep: `level-${i % 5}`,
            },
          },
        })
      );

      for (let batch = 0; batch < 10; batch++) {
        const batchDocs = docs.slice(batch * 100, (batch + 1) * 100);
        await ctx.instance.bulkWrite(batchDocs.map(d => createInsertRow(d)), 'setup');
      }
    });

    test('handles deeply nested $and conditions', async () => {
      const result = await ctx.instance.query({
        query: {
          selector: {
            $and: [
              { age: { $gte: 20 } },
              { age: { $lte: 80 } },
              { status: { $ne: 'archived' } },
              {
                $or: [
                  { name: { $regex: 'User-1' } },
                  { name: { $regex: 'User-2' } },
                ],
              },
            ],
          },
          limit: 100,
        },
        queryPlan: { index: [] },
      } as any);

      expect(result.documents.length).toBeGreaterThan(0);
      expect(result.documents.length).toBeLessThanOrEqual(100);
    });

    test('handles nested $or with $and combinations', async () => {
      const result = await ctx.instance.query({
        query: {
          selector: {
            $or: [
              {
                $and: [
                  { age: { $lt: 30 } },
                  { status: 'active' },
                ],
              },
              {
                $and: [
                  { age: { $gte: 70 } },
                  { status: 'pending' },
                ],
              },
            ],
          },
          sort: [{ age: 'asc' }],
        },
        queryPlan: { index: [] },
      } as any);

      // Verify results match the criteria
      for (const doc of result.documents) {
        const matchesFirst = doc.age < 30 && doc.status === 'active';
        const matchesSecond = doc.age >= 70 && doc.status === 'pending';
        expect(matchesFirst || matchesSecond).toBe(true);
      }
    });

    test('handles $in with many values', async () => {
      const manyStatuses = ['active', 'inactive', 'pending'];
      const manyAges = Array.from({ length: 50 }, (_, i) => i * 2); // Even ages 0-98

      const result = await ctx.instance.query({
        query: {
          selector: {
            status: { $in: manyStatuses },
            age: { $in: manyAges },
          },
        },
        queryPlan: { index: [] },
      } as any);

      expect(result.documents.length).toBeGreaterThan(0);
      for (const doc of result.documents) {
        expect(manyStatuses).toContain(doc.status);
        expect(manyAges).toContain(doc.age);
      }
    });

    test('handles $nin (not in) queries', async () => {
      const result = await ctx.instance.query({
        query: {
          selector: {
            status: { $nin: ['archived', 'inactive'] },
            age: { $gte: 50 },
          },
        },
        queryPlan: { index: [] },
      } as any);

      for (const doc of result.documents) {
        expect(['active', 'pending']).toContain(doc.status);
        expect(doc.age).toBeGreaterThanOrEqual(50);
      }
    });

    test('handles triple nested conditions', async () => {
      const result = await ctx.instance.query({
        query: {
          selector: {
            $and: [
              {
                $or: [
                  { status: 'active' },
                  {
                    $and: [
                      { status: 'pending' },
                      { age: { $gte: 50 } },
                    ],
                  },
                ],
              },
              { age: { $lte: 90 } },
              { age: { $gte: 10 } },
            ],
          },
        },
        queryPlan: { index: [] },
      } as any);

      expect(result.documents.length).toBeGreaterThan(0);
    });

    test('handles combined comparison operators', async () => {
      const result = await ctx.instance.query({
        query: {
          selector: {
            age: {
              $gt: 20,
              $lt: 80,
              $ne: 50,
            },
            status: {
              $ne: 'archived',
              $in: ['active', 'pending', 'inactive'],
            },
          },
          sort: [{ age: 'desc' }],
          limit: 50,
        },
        queryPlan: { index: [] },
      } as any);

      for (const doc of result.documents) {
        expect(doc.age).toBeGreaterThan(20);
        expect(doc.age).toBeLessThan(80);
        expect(doc.age).not.toBe(50);
        expect(doc.status).not.toBe('archived');
      }
    });

    test('stress tests with 100 complex queries', async () => {
      const start = performance.now();
      const errors: Error[] = [];

      for (let i = 0; i < 100; i++) {
        try {
          await ctx.instance.query({
            query: {
              selector: {
                $and: [
                  { age: { $gte: i % 50, $lte: 50 + (i % 50) } },
                  {
                    $or: [
                      { status: 'active' },
                      { status: 'pending' },
                    ],
                  },
                ],
              },
              sort: [{ age: i % 2 === 0 ? 'asc' : 'desc' }],
              limit: 20,
            },
            queryPlan: { index: [] },
          } as any);
        } catch (err) {
          errors.push(err as Error);
        }
      }

      const duration = performance.now() - start;

      expect(errors).toHaveLength(0);
      console.log(`  100 complex queries completed in ${duration.toFixed(0)}ms`);
      expect(duration).toBeLessThan(10000); // 100 complex queries in < 10 seconds
    });
  });

  // ============================================
  // Concurrent Write Stress Tests
  // ============================================

  describe('Concurrent Write Stress Tests', () => {
    test('handles 100 concurrent write operations', async () => {
      const concurrency = 100;
      const errors: Error[] = [];

      const start = performance.now();

      const operations = Array.from({ length: concurrency }, async (_, i) => {
        try {
          const docs = Array.from({ length: 10 }, (_, j) =>
            generateTestDoc({ id: `concurrent-100-${i}-${j}` })
          );
          await ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'test');
        } catch (err) {
          errors.push(err as Error);
        }
      });

      await Promise.all(operations);

      const duration = performance.now() - start;

      expect(errors).toHaveLength(0);

      const count = await ctx.instance.count({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);

      expect(count.count).toBe(concurrency * 10); // 1000 total docs
      console.log(`  100 concurrent writes completed in ${duration.toFixed(0)}ms`);
    });

    test('handles 500 concurrent single-doc writes', async () => {
      const concurrency = 500;
      const errors: Error[] = [];

      const start = performance.now();

      const operations = Array.from({ length: concurrency }, async (_, i) => {
        try {
          await ctx.instance.bulkWrite(
            [createInsertRow(generateTestDoc({ id: `single-500-${i}` }))],
            'test'
          );
        } catch (err) {
          errors.push(err as Error);
        }
      });

      await Promise.all(operations);

      const duration = performance.now() - start;

      expect(errors).toHaveLength(0);

      const count = await ctx.instance.count({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);

      expect(count.count).toBe(500);
      console.log(`  500 concurrent single writes completed in ${duration.toFixed(0)}ms`);
    });

    test('handles mixed concurrent read/write operations', async () => {
      // Pre-populate
      const initialDocs = Array.from({ length: 500 }, (_, i) =>
        generateTestDoc({ id: `mixed-concurrent-${i}`, age: i % 100 })
      );
      await ctx.instance.bulkWrite(initialDocs.map(d => createInsertRow(d)), 'setup');

      const readCount = 200;
      const writeCount = 100;
      const errors: Error[] = [];

      const start = performance.now();

      const readOps = Array.from({ length: readCount }, async (_, i) => {
        try {
          await ctx.instance.query({
            query: {
              selector: { age: { $gte: i % 50 } },
              limit: 20,
            },
            queryPlan: { index: [] },
          } as any);
        } catch (err) {
          errors.push(err as Error);
        }
      });

      const writeOps = Array.from({ length: writeCount }, async (_, i) => {
        try {
          await ctx.instance.bulkWrite(
            [createInsertRow(generateTestDoc({ id: `mixed-new-concurrent-${i}` }))],
            'test'
          );
        } catch (err) {
          errors.push(err as Error);
        }
      });

      await Promise.all([...readOps, ...writeOps]);

      const duration = performance.now() - start;

      expect(errors).toHaveLength(0);

      const count = await ctx.instance.count({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);

      expect(count.count).toBe(500 + writeCount);
      console.log(`  300 mixed concurrent ops completed in ${duration.toFixed(0)}ms`);
    });

    test('handles rapid-fire sequential writes', async () => {
      const totalOps = 1000;
      const errors: Error[] = [];

      const start = performance.now();

      // Fire writes as fast as possible without awaiting
      const promises: Promise<unknown>[] = [];
      for (let i = 0; i < totalOps; i++) {
        promises.push(
          ctx.instance.bulkWrite(
            [createInsertRow(generateTestDoc({ id: `rapid-fire-${i}` }))],
            'test'
          ).catch(err => { errors.push(err); })
        );
      }

      await Promise.all(promises);

      const duration = performance.now() - start;

      expect(errors).toHaveLength(0);

      const count = await ctx.instance.count({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);

      expect(count.count).toBe(1000);
      console.log(`  1000 rapid-fire writes completed in ${duration.toFixed(0)}ms`);
      console.log(`  Throughput: ${((1000 / duration) * 1000).toFixed(0)} writes/sec`);
    });

    test('handles concurrent updates to different documents', async () => {
      // Pre-populate
      const docs = Array.from({ length: 100 }, (_, i) =>
        generateTestDoc({ id: `concurrent-update-${i}`, age: i })
      );
      await ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'setup');

      const errors: Error[] = [];

      // Fetch all docs first
      const allDocs = await ctx.instance.findDocumentsById(
        docs.map(d => d.id),
        false
      );

      const start = performance.now();

      // Update all docs concurrently
      const updateOps = allDocs.map(async (doc) => {
        try {
          const updated = { ...doc, age: doc.age + 1000 };
          delete (updated as any)._rev;
          delete (updated as any)._meta;
          await ctx.instance.bulkWrite(
            [createUpdateRow(updated as any, doc)],
            'test'
          );
        } catch (err) {
          errors.push(err as Error);
        }
      });

      await Promise.all(updateOps);

      const duration = performance.now() - start;

      expect(errors).toHaveLength(0);

      // Verify all updated
      const afterUpdate = await ctx.instance.findDocumentsById(
        docs.map(d => d.id),
        false
      );

      const allUpdated = afterUpdate.every(d => d.age >= 1000);
      expect(allUpdated).toBe(true);
      console.log(`  100 concurrent updates completed in ${duration.toFixed(0)}ms`);
    });
  });

  // ============================================
  // Extreme Memory Pressure Tests
  // ============================================

  describe('Extreme Memory Pressure Tests', () => {
    test('handles 5MB document', async () => {
      const largeContent = 'Z'.repeat(5 * 1024 * 1024); // 5MB
      const doc = generateTestDoc({
        id: 'extreme-5mb',
        name: largeContent,
      });

      const start = performance.now();
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      const writeDuration = performance.now() - start;

      const readStart = performance.now();
      const retrieved = (await ctx.instance.findDocumentsById(['extreme-5mb'], false))[0]!;
      const readDuration = performance.now() - readStart;

      expect(retrieved.name.length).toBe(5 * 1024 * 1024);
      console.log(`  5MB write: ${writeDuration.toFixed(0)}ms, read: ${readDuration.toFixed(0)}ms`);
    });

    test('handles 100 concurrent 100KB document writes', async () => {
      const docSize = 100 * 1024; // 100KB each
      const concurrency = 100;
      const errors: Error[] = [];

      const start = performance.now();

      const operations = Array.from({ length: concurrency }, async (_, i) => {
        try {
          const content = `Doc-${i}-`.padEnd(docSize, 'X');
          const doc = generateTestDoc({
            id: `large-concurrent-${i}`,
            name: content,
          });
          await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
        } catch (err) {
          errors.push(err as Error);
        }
      });

      await Promise.all(operations);

      const duration = performance.now() - start;

      expect(errors).toHaveLength(0);

      const count = await ctx.instance.count({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);

      expect(count.count).toBe(100);
      console.log(`  100 concurrent 100KB writes completed in ${duration.toFixed(0)}ms`);
      console.log(`  Total data written: ~10MB`);
    });

    test('handles document with 100,000 element array', async () => {
      const hugeArray = Array.from({ length: 100_000 }, (_, i) => `item-${i}`);
      const doc = generateTestDoc({
        id: 'huge-array-100k',
        tags: hugeArray,
      });

      const start = performance.now();
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
      const writeDuration = performance.now() - start;

      const readStart = performance.now();
      const retrieved = (await ctx.instance.findDocumentsById(['huge-array-100k'], false))[0]!;
      const readDuration = performance.now() - readStart;

      expect(retrieved.tags).toHaveLength(100_000);
      console.log(`  100k array write: ${writeDuration.toFixed(0)}ms, read: ${readDuration.toFixed(0)}ms`);
    });

    test('handles 100-level deep nested object', async () => {
      // Build 100-level deep object
      let nested: any = { value: 'deepest-100' };
      for (let i = 0; i < 100; i++) {
        nested = { level: i, data: `level-${i}-data`, child: nested };
      }

      const doc = generateTestDoc({
        id: 'deep-nested-100',
        metadata: {
          createdBy: 'test',
          version: 1,
          nested: nested as any,
        },
      });

      await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

      const retrieved = (await ctx.instance.findDocumentsById(['deep-nested-100'], false))[0]!;

      // Traverse to verify
      let current: any = retrieved.metadata?.nested;
      for (let i = 99; i >= 0; i--) {
        expect(current.level).toBe(i);
        current = current.child;
      }
      expect(current.value).toBe('deepest-100');
    });
  });

  // ============================================
  // Throughput Benchmarks
  // ============================================

  describe('Throughput Benchmarks', () => {
    test('measures insert throughput', async () => {
      const totalDocs = 1000;
      const batchSize = 100;

      const start = performance.now();

      for (let batch = 0; batch < totalDocs / batchSize; batch++) {
        const docs = Array.from({ length: batchSize }, (_, i) => {
          const idx = batch * batchSize + i;
          return generateTestDoc({ id: `throughput-${idx}` });
        });
        await ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'test');
      }

      const duration = performance.now() - start;
      const throughput = (totalDocs / duration) * 1000;

      console.log(`Insert throughput: ${throughput.toFixed(2)} docs/second`);

      expect(throughput).toBeGreaterThan(100); // At least 100 docs/second
    });

    test('measures query throughput', async () => {
      // Pre-populate
      const docs = Array.from({ length: 1000 }, (_, i) =>
        generateTestDoc({ id: `query-throughput-${i}`, age: i % 100 })
      );
      await ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'test');

      const queryCount = 100;
      const start = performance.now();

      for (let i = 0; i < queryCount; i++) {
        await ctx.instance.query({
          query: {
            selector: { age: { $gte: i % 50 } },
            limit: 50,
          },
          queryPlan: { index: [] },
        } as any);
      }

      const duration = performance.now() - start;
      const throughput = (queryCount / duration) * 1000;

      console.log(`Query throughput: ${throughput.toFixed(2)} queries/second`);

      expect(throughput).toBeGreaterThan(20); // At least 20 queries/second
    });

    test('measures findDocumentsById throughput', async () => {
      // Pre-populate
      const ids = Array.from({ length: 1000 }, (_, i) => `find-throughput-${i}`);
      const docs = ids.map(id => generateTestDoc({ id }));
      await ctx.instance.bulkWrite(docs.map(d => createInsertRow(d)), 'test');

      const lookupCount = 500;
      const start = performance.now();

      for (let i = 0; i < lookupCount; i++) {
        const lookupIds = ids.slice((i * 10) % 900, ((i * 10) % 900) + 10);
        await ctx.instance.findDocumentsById(lookupIds, false);
      }

      const duration = performance.now() - start;
      const throughput = (lookupCount / duration) * 1000;

      console.log(`FindById throughput: ${throughput.toFixed(2)} lookups/second`);

      expect(throughput).toBeGreaterThan(100); // At least 100 lookups/second
    });
  });
});
