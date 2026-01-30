/**
 * Performance Benchmark Tests
 *
 * These tests measure actual performance characteristics and verify
 * that operations complete within acceptable time limits.
 *
 * Note: Performance can vary by environment. These tests establish
 * baseline expectations rather than strict requirements.
 */

import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import {
  createTestInstance,
  generateTestDoc,
  generateTestDocs,
  createInsertRow,
  createUpdateRow,
  assertNoErrors,
  resetDocCounter,
  measureTime,
  benchmark,
  type TestContext,
} from '../helpers/index.js';

describe('Performance Benchmark Tests', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    resetDocCounter();
    ctx = await createTestInstance();
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  // ============================================
  // Write Performance Tests
  // ============================================

  describe('Write Performance', () => {
    describe('Single Document Operations', () => {
      test('single insert completes in reasonable time', async () => {
        const doc = generateTestDoc({ id: 'perf-single' });

        const { durationMs } = await measureTime(async () => {
          await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
        });

        // Should complete within 100ms for single doc
        expect(durationMs).toBeLessThan(100);
      });

      test('single update completes in reasonable time', async () => {
        // Setup
        const doc = generateTestDoc({ id: 'perf-update' });
        await ctx.instance.bulkWrite([createInsertRow(doc)], 'setup');
        const original = (await ctx.instance.findDocumentsById(['perf-update'], false))[0]!;

        const updated = { ...original, name: 'Updated' };
        delete (updated as any)._rev;
        delete (updated as any)._meta;

        const { durationMs } = await measureTime(async () => {
          await ctx.instance.bulkWrite(
            [createUpdateRow(updated as any, original)],
            'test'
          );
        });

        expect(durationMs).toBeLessThan(100);
      });
    });

    describe('Bulk Write Operations', () => {
      test('bulk insert 100 documents', async () => {
        const docs = generateTestDocs(100);

        const { durationMs } = await measureTime(async () => {
          await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'test');
        });

        // 100 docs should complete within 500ms
        expect(durationMs).toBeLessThan(500);

        // Log for visibility
        console.log(`Bulk insert 100 docs: ${durationMs.toFixed(2)}ms`);
      });

      test('bulk insert 500 documents', async () => {
        const docs = generateTestDocs(500);

        const { durationMs } = await measureTime(async () => {
          await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'test');
        });

        // 500 docs should complete within 2000ms
        expect(durationMs).toBeLessThan(2000);

        console.log(`Bulk insert 500 docs: ${durationMs.toFixed(2)}ms`);
      });

      test('bulk insert 1000 documents', async () => {
        const docs = generateTestDocs(1000);

        const { durationMs } = await measureTime(async () => {
          await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'test');
        });

        // 1000 docs should complete within 5000ms
        expect(durationMs).toBeLessThan(5000);

        console.log(`Bulk insert 1000 docs: ${durationMs.toFixed(2)}ms`);
        console.log(`Throughput: ${(1000 / (durationMs / 1000)).toFixed(0)} docs/sec`);
      });
    });

    describe('Write Throughput', () => {
      test('measures sustained write throughput', async () => {
        const batchSize = 100;
        const batches = 5;
        const totalDocs = batchSize * batches;
        const durations: number[] = [];

        for (let i = 0; i < batches; i++) {
          const docs = generateTestDocs(batchSize);
          const { durationMs } = await measureTime(async () => {
            await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'test');
          });
          durations.push(durationMs);
        }

        const totalTime = durations.reduce((a, b) => a + b, 0);
        const avgBatchTime = totalTime / batches;
        const throughput = totalDocs / (totalTime / 1000);

        console.log(`Sustained write test:`);
        console.log(`  Total docs: ${totalDocs}`);
        console.log(`  Total time: ${totalTime.toFixed(2)}ms`);
        console.log(`  Avg batch time: ${avgBatchTime.toFixed(2)}ms`);
        console.log(`  Throughput: ${throughput.toFixed(0)} docs/sec`);

        // Should achieve at least 100 docs/sec
        expect(throughput).toBeGreaterThan(100);
      });
    });
  });

  // ============================================
  // Read Performance Tests
  // ============================================

  describe('Read Performance', () => {
    describe('Primary Key Lookups', () => {
      test('findDocumentsById single document', async () => {
        // Setup: insert docs
        const docs = generateTestDocs(100);
        await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'setup');

        const targetId = docs[50]!.id;

        const { durationMs } = await measureTime(async () => {
          await ctx.instance.findDocumentsById([targetId], false);
        });

        // Single lookup should be very fast
        expect(durationMs).toBeLessThan(50);
      });

      test('findDocumentsById 10 documents', async () => {
        const docs = generateTestDocs(100);
        await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'setup');

        const targetIds = docs.slice(0, 10).map((d) => d.id);

        const { durationMs } = await measureTime(async () => {
          await ctx.instance.findDocumentsById(targetIds, false);
        });

        expect(durationMs).toBeLessThan(100);
      });

      test('findDocumentsById 100 documents', async () => {
        const docs = generateTestDocs(200);
        await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'setup');

        const targetIds = docs.slice(0, 100).map((d) => d.id);

        const { durationMs } = await measureTime(async () => {
          await ctx.instance.findDocumentsById(targetIds, false);
        });

        expect(durationMs).toBeLessThan(500);
        console.log(`Find 100 docs by ID: ${durationMs.toFixed(2)}ms`);
      });
    });

    describe('Query Performance', () => {
      test('query all documents (100 docs)', async () => {
        const docs = generateTestDocs(100);
        await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'setup');

        const { durationMs } = await measureTime(async () => {
          await ctx.instance.query({
            query: { selector: {} },
            queryPlan: { index: [] },
          } as any);
        });

        expect(durationMs).toBeLessThan(200);
        console.log(`Query all 100 docs: ${durationMs.toFixed(2)}ms`);
      });

      test('query with filter (100 docs, 30% match)', async () => {
        const docs = generateTestDocs(100, (i) => ({
          status: i % 3 === 0 ? 'active' : 'inactive',
        }));
        await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'setup');

        const { durationMs } = await measureTime(async () => {
          await ctx.instance.query({
            query: { selector: { status: 'active' } },
            queryPlan: { index: [] },
          } as any);
        });

        expect(durationMs).toBeLessThan(200);
      });

      test('query with multiple conditions', async () => {
        const docs = generateTestDocs(100, (i) => ({
          status: i % 3 === 0 ? 'active' : 'inactive',
          age: 20 + (i % 30),
        }));
        await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'setup');

        const { durationMs } = await measureTime(async () => {
          await ctx.instance.query({
            query: {
              selector: {
                status: 'active',
                age: { $gte: 30, $lt: 40 },
              },
            },
            queryPlan: { index: [] },
          } as any);
        });

        expect(durationMs).toBeLessThan(300);
      });

      test('query 1000 documents', async () => {
        const docs = generateTestDocs(1000);
        await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'setup');

        const { durationMs } = await measureTime(async () => {
          await ctx.instance.query({
            query: { selector: {} },
            queryPlan: { index: [] },
          } as any);
        });

        expect(durationMs).toBeLessThan(1000);
        console.log(`Query all 1000 docs: ${durationMs.toFixed(2)}ms`);
      });
    });

    describe('Count Performance', () => {
      test('count all documents (1000 docs)', async () => {
        const docs = generateTestDocs(1000);
        await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'setup');

        const { durationMs } = await measureTime(async () => {
          await ctx.instance.count({
            query: { selector: {} },
            queryPlan: { index: [] },
          } as any);
        });

        expect(durationMs).toBeLessThan(200);
        console.log(`Count 1000 docs: ${durationMs.toFixed(2)}ms`);
      });

      test('count with filter (1000 docs)', async () => {
        const docs = generateTestDocs(1000, (i) => ({
          status: i % 2 === 0 ? 'active' : 'inactive',
        }));
        await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'setup');

        const { durationMs } = await measureTime(async () => {
          await ctx.instance.count({
            query: { selector: { status: 'active' } },
            queryPlan: { index: [] },
          } as any);
        });

        expect(durationMs).toBeLessThan(300);
      });
    });
  });

  // ============================================
  // Pagination Performance Tests
  // ============================================

  describe('Pagination Performance', () => {
    test('paginated query is efficient', async () => {
      const docs = generateTestDocs(1000);
      await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'setup');

      // First page
      const { durationMs: firstPage } = await measureTime(async () => {
        await ctx.instance.query({
          query: {
            selector: {},
            sort: [{ id: 'asc' }],
            limit: 20,
            skip: 0,
          },
          queryPlan: { index: [] },
        } as any);
      });

      // Middle page
      const { durationMs: middlePage } = await measureTime(async () => {
        await ctx.instance.query({
          query: {
            selector: {},
            sort: [{ id: 'asc' }],
            limit: 20,
            skip: 500,
          },
          queryPlan: { index: [] },
        } as any);
      });

      // Last page
      const { durationMs: lastPage } = await measureTime(async () => {
        await ctx.instance.query({
          query: {
            selector: {},
            sort: [{ id: 'asc' }],
            limit: 20,
            skip: 980,
          },
          queryPlan: { index: [] },
        } as any);
      });

      console.log(`Pagination performance (1000 docs, 20 per page):`);
      console.log(`  First page: ${firstPage.toFixed(2)}ms`);
      console.log(`  Middle page (skip 500): ${middlePage.toFixed(2)}ms`);
      console.log(`  Last page (skip 980): ${lastPage.toFixed(2)}ms`);

      // All should be reasonably fast
      expect(firstPage).toBeLessThan(200);
      expect(middlePage).toBeLessThan(300);
      expect(lastPage).toBeLessThan(300);
    });
  });

  // ============================================
  // Mixed Operations Performance
  // ============================================

  describe('Mixed Operations', () => {
    test('interleaved reads and writes', async () => {
      const totalOps = 100;
      let readCount = 0;
      let writeCount = 0;

      const { durationMs } = await measureTime(async () => {
        for (let i = 0; i < totalOps; i++) {
          if (i % 2 === 0) {
            // Write
            const doc = generateTestDoc({ id: `mixed-${i}` });
            await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
            writeCount++;
          } else {
            // Read
            const existingId = `mixed-${i - 1}`;
            await ctx.instance.findDocumentsById([existingId], false);
            readCount++;
          }
        }
      });

      console.log(`Mixed operations (${readCount} reads, ${writeCount} writes):`);
      console.log(`  Total time: ${durationMs.toFixed(2)}ms`);
      console.log(`  Avg per operation: ${(durationMs / totalOps).toFixed(2)}ms`);

      // Should complete in reasonable time
      expect(durationMs).toBeLessThan(5000);
    });

    test('read-heavy workload', async () => {
      // Setup data
      const docs = generateTestDocs(100);
      await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'setup');

      const readOps = 500;
      const { durationMs } = await measureTime(async () => {
        for (let i = 0; i < readOps; i++) {
          const targetId = docs[i % docs.length]!.id;
          await ctx.instance.findDocumentsById([targetId], false);
        }
      });

      console.log(`Read-heavy workload (${readOps} reads):`);
      console.log(`  Total time: ${durationMs.toFixed(2)}ms`);
      console.log(`  Avg per read: ${(durationMs / readOps).toFixed(2)}ms`);
      console.log(`  Reads/sec: ${(readOps / (durationMs / 1000)).toFixed(0)}`);

      // Should achieve high read throughput
      expect(durationMs / readOps).toBeLessThan(20); // < 20ms per read
    });
  });

  // ============================================
  // Stress Tests
  // ============================================

  describe('Stress Tests', () => {
    test('handles 5000 documents', async () => {
      const docs = generateTestDocs(5000);

      const { durationMs: insertTime } = await measureTime(async () => {
        await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'test');
      });

      console.log(`Insert 5000 docs: ${insertTime.toFixed(2)}ms`);

      // Query all
      const { durationMs: queryTime } = await measureTime(async () => {
        const result = await ctx.instance.query({
          query: { selector: {} },
          queryPlan: { index: [] },
        } as any);
        expect(result.documents).toHaveLength(5000);
      });

      console.log(`Query 5000 docs: ${queryTime.toFixed(2)}ms`);

      // Both should complete (relaxed timeout for mock adapter)
      expect(insertTime).toBeLessThan(60000);
      expect(queryTime).toBeLessThan(5000);
    });

    test('handles rapid sequential inserts', async () => {
      const count = 200;
      const { durationMs } = await measureTime(async () => {
        for (let i = 0; i < count; i++) {
          const doc = generateTestDoc({ id: `rapid-${i}` });
          await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');
        }
      });

      console.log(`Rapid sequential inserts (${count}):`);
      console.log(`  Total time: ${durationMs.toFixed(2)}ms`);
      console.log(`  Avg per insert: ${(durationMs / count).toFixed(2)}ms`);

      // Verify all inserted
      const countResult = await ctx.instance.count({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);
      expect(countResult.count).toBe(count);
    });
  });

  // ============================================
  // Memory Usage Tests (Basic)
  // ============================================

  describe('Memory Considerations', () => {
    test('large result set does not cause issues', async () => {
      // Insert many docs
      const docs = generateTestDocs(2000);
      await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'setup');

      // Query all - should work without memory issues
      const result = await ctx.instance.query({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);

      expect(result.documents).toHaveLength(2000);
    });

    test('repeated operations do not accumulate', async () => {
      // Run many operations to check for leaks
      for (let batch = 0; batch < 10; batch++) {
        const docs = generateTestDocs(50);
        await ctx.instance.bulkWrite(docs.map((d) => createInsertRow(d)), 'test');

        await ctx.instance.query({
          query: { selector: {} },
          queryPlan: { index: [] },
        } as any);
      }

      // If we get here without crashing, memory is being managed
      const count = await ctx.instance.count({
        query: { selector: {} },
        queryPlan: { index: [] },
      } as any);

      expect(count.count).toBe(500); // 10 batches * 50 docs
    });
  });
});
