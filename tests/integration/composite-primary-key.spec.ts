/**
 * Composite primary keys
 *
 * RxDB's own replication-meta collections use a composite primary key:
 * schema.primaryKey is an object whose `key` names the stored field. The
 * storage must page through them with checkpoints like any other
 * collection; RxDB's schema migration copies these collections and waits
 * on exactly that. Before the fix, checkpoints came back without an id,
 * the next call rejected them, and a migration hung forever.
 */

import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import type { RxJsonSchema, RxDocumentData } from 'rxdb';
import {
  createTestInstance,
  generateTestDoc,
  createInsertRow,
  resetDocCounter,
  simpleSchema,
  type TestContext,
  type TestDoc,
} from '../helpers/index.js';

const compositeSchema = {
  ...simpleSchema,
  primaryKey: { key: 'id', fields: ['name', 'status'], separator: '|' },
} as unknown as RxJsonSchema<RxDocumentData<TestDoc>>;

describe('Composite primary key', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    resetDocCounter();
    ctx = await createTestInstance({ schema: compositeSchema });
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  test('pages through changes with checkpoints that carry the id', async () => {
    const docs = ['a', 'b', 'c', 'd', 'e'].map((name) =>
      generateTestDoc({ id: `${name}|active`, name, status: 'active' })
    );
    await ctx.instance.bulkWrite(docs.map(createInsertRow), 'test');

    const seen: string[] = [];
    let checkpoint: any = undefined;
    for (let i = 0; i < 10; i++) {
      const page = await ctx.instance.getChangedDocumentsSince(2, checkpoint);
      if (page.documents.length === 0) break;
      seen.push(...page.documents.map((d) => d.id));
      expect(typeof page.checkpoint.id).toBe('string');
      checkpoint = page.checkpoint;
    }
    expect(seen.sort()).toEqual(docs.map((d) => d.id).sort());
  });

  test('accepts a checkpoint saved without an id and resumes from its time', async () => {
    const doc = generateTestDoc({ id: 'x|active', name: 'x', status: 'active' });
    await ctx.instance.bulkWrite([createInsertRow(doc)], 'test');

    const page = await ctx.instance.getChangedDocumentsSince(10, { lwt: 0 } as any);
    expect(page.documents.map((d) => d.id)).toEqual(['x|active']);
  });
});
