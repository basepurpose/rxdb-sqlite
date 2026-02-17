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
            metadata: idx % 3 === 0 ? {
              createdBy: `user-${idx}`,
              version: idx,
              nested: { deep: `value-${idx}` },
            } : undefined,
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
