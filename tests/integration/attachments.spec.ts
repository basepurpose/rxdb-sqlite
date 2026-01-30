/**
 * Attachment Tests
 *
 * These tests verify that attachment storage and retrieval works correctly.
 */

import { describe, test, expect, beforeEach, afterEach } from 'vitest';
import {
  createTestInstance,
  generateTestDoc,
  createInsertRow,
  assertNoErrors,
  resetDocCounter,
  schemaWithAttachments,
  type TestContext,
} from '../helpers/index.js';

describe('Attachment Tests', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    resetDocCounter();
    ctx = await createTestInstance({ schema: schemaWithAttachments });
  });

  afterEach(async () => {
    await ctx.cleanup();
  });

  // ============================================
  // Attachment Storage Tests
  // ============================================

  describe('Attachment Storage', () => {
    test('attachments table is created for schema with attachments', async () => {
      // The table should exist
      const tables = ctx.adapter.getTableNames();
      expect(tables).toContain('test-collection_attachments');
    });

    test('can store attachment data', async () => {
      // Insert document first
      const doc = generateTestDoc({ id: 'attachment-doc' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'setup');

      // Store attachment directly (simulating what RxDB would do)
      await ctx.adapter.exec(
        `INSERT INTO "test-collection_attachments" (doc_id, attachment_id, digest, length, type, data)
         VALUES (?, ?, ?, ?, ?, ?)`,
        ['attachment-doc', 'photo.jpg', 'md5-abc123', 1024, 'image/jpeg', 'base64datahere==']
      );

      // Query to verify
      const rows = await ctx.adapter.query<{
        doc_id: string;
        attachment_id: string;
        digest: string;
      }>(
        `SELECT doc_id, attachment_id, digest FROM "test-collection_attachments" WHERE doc_id = ?`,
        ['attachment-doc']
      );

      expect(rows).toHaveLength(1);
      expect(rows[0]!.attachment_id).toBe('photo.jpg');
      expect(rows[0]!.digest).toBe('md5-abc123');
    });

    test('can retrieve attachment data', async () => {
      // Insert document
      const doc = generateTestDoc({ id: 'retrieve-attach' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'setup');

      // Store attachment
      const testData = 'SGVsbG8gV29ybGQh'; // "Hello World!" in base64
      await ctx.adapter.exec(
        `INSERT INTO "test-collection_attachments" (doc_id, attachment_id, digest, length, type, data)
         VALUES (?, ?, ?, ?, ?, ?)`,
        ['retrieve-attach', 'test.txt', 'md5-test', 12, 'text/plain', testData]
      );

      // Retrieve using storage method
      const data = await ctx.instance.getAttachmentData(
        'retrieve-attach',
        'test.txt',
        'md5-test'
      );

      expect(data).toBe(testData);
    });

    test('getAttachmentData throws for non-existent attachment', async () => {
      const doc = generateTestDoc({ id: 'no-attach' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'setup');

      await expect(
        ctx.instance.getAttachmentData('no-attach', 'missing.txt', 'md5-none')
      ).rejects.toThrow('Attachment not found');
    });

    test('getAttachmentData throws for wrong digest', async () => {
      // Insert document and attachment
      const doc = generateTestDoc({ id: 'wrong-digest' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'setup');

      await ctx.adapter.exec(
        `INSERT INTO "test-collection_attachments" (doc_id, attachment_id, digest, length, type, data)
         VALUES (?, ?, ?, ?, ?, ?)`,
        ['wrong-digest', 'file.txt', 'md5-correct', 10, 'text/plain', 'data']
      );

      await expect(
        ctx.instance.getAttachmentData('wrong-digest', 'file.txt', 'md5-wrong')
      ).rejects.toThrow('Attachment digest mismatch');
    });
  });

  // ============================================
  // Multiple Attachments Tests
  // ============================================

  describe('Multiple Attachments', () => {
    test('can store multiple attachments per document', async () => {
      const doc = generateTestDoc({ id: 'multi-attach' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'setup');

      // Store multiple attachments
      const attachments = [
        { id: 'photo1.jpg', digest: 'md5-1', type: 'image/jpeg', data: 'data1' },
        { id: 'photo2.png', digest: 'md5-2', type: 'image/png', data: 'data2' },
        { id: 'doc.pdf', digest: 'md5-3', type: 'application/pdf', data: 'data3' },
      ];

      for (const att of attachments) {
        await ctx.adapter.exec(
          `INSERT INTO "test-collection_attachments" (doc_id, attachment_id, digest, length, type, data)
           VALUES (?, ?, ?, ?, ?, ?)`,
          ['multi-attach', att.id, att.digest, att.data.length, att.type, att.data]
        );
      }

      // Verify all stored
      const rows = await ctx.adapter.query<{ attachment_id: string }>(
        `SELECT attachment_id FROM "test-collection_attachments" WHERE doc_id = ?`,
        ['multi-attach']
      );

      expect(rows).toHaveLength(3);
      const ids = rows.map((r) => r.attachment_id);
      expect(ids).toContain('photo1.jpg');
      expect(ids).toContain('photo2.png');
      expect(ids).toContain('doc.pdf');
    });

    test('can retrieve specific attachment from multiple', async () => {
      const doc = generateTestDoc({ id: 'specific-attach' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'setup');

      // Store attachments
      await ctx.adapter.exec(
        `INSERT INTO "test-collection_attachments" (doc_id, attachment_id, digest, length, type, data)
         VALUES (?, ?, ?, ?, ?, ?)`,
        ['specific-attach', 'first.txt', 'md5-first', 5, 'text/plain', 'first']
      );
      await ctx.adapter.exec(
        `INSERT INTO "test-collection_attachments" (doc_id, attachment_id, digest, length, type, data)
         VALUES (?, ?, ?, ?, ?, ?)`,
        ['specific-attach', 'second.txt', 'md5-second', 6, 'text/plain', 'second']
      );

      // Retrieve specific one
      const data = await ctx.instance.getAttachmentData(
        'specific-attach',
        'second.txt',
        'md5-second'
      );

      expect(data).toBe('second');
    });
  });

  // ============================================
  // Attachment Update Tests
  // ============================================

  describe('Attachment Updates', () => {
    test('can update attachment data', async () => {
      const doc = generateTestDoc({ id: 'update-attach' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'setup');

      // Store initial attachment
      await ctx.adapter.exec(
        `INSERT INTO "test-collection_attachments" (doc_id, attachment_id, digest, length, type, data)
         VALUES (?, ?, ?, ?, ?, ?)`,
        ['update-attach', 'file.txt', 'md5-v1', 8, 'text/plain', 'original']
      );

      // Update attachment (replace)
      await ctx.adapter.exec(
        `UPDATE "test-collection_attachments"
         SET digest = ?, length = ?, data = ?
         WHERE doc_id = ? AND attachment_id = ?`,
        ['md5-v2', 7, 'updated', 'update-attach', 'file.txt']
      );

      // Verify update
      const data = await ctx.instance.getAttachmentData(
        'update-attach',
        'file.txt',
        'md5-v2'
      );

      expect(data).toBe('updated');
    });
  });

  // ============================================
  // Large Attachment Tests
  // ============================================

  describe('Large Attachments', () => {
    test('can store and retrieve large attachment (100KB)', async () => {
      const doc = generateTestDoc({ id: 'large-attach' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'setup');

      // Create 100KB of base64 data
      const largeData = Buffer.alloc(100 * 1024).fill('A').toString('base64');

      await ctx.adapter.exec(
        `INSERT INTO "test-collection_attachments" (doc_id, attachment_id, digest, length, type, data)
         VALUES (?, ?, ?, ?, ?, ?)`,
        ['large-attach', 'large.bin', 'md5-large', largeData.length, 'application/octet-stream', largeData]
      );

      const retrieved = await ctx.instance.getAttachmentData(
        'large-attach',
        'large.bin',
        'md5-large'
      );

      expect(retrieved).toBe(largeData);
      expect(retrieved.length).toBe(largeData.length);
    });

    test('can store and retrieve 1MB attachment', async () => {
      const doc = generateTestDoc({ id: 'mb-attach' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'setup');

      // Create 1MB of base64 data
      const mbData = Buffer.alloc(1024 * 1024).fill('X').toString('base64');

      await ctx.adapter.exec(
        `INSERT INTO "test-collection_attachments" (doc_id, attachment_id, digest, length, type, data)
         VALUES (?, ?, ?, ?, ?, ?)`,
        ['mb-attach', 'megabyte.bin', 'md5-mb', mbData.length, 'application/octet-stream', mbData]
      );

      const retrieved = await ctx.instance.getAttachmentData(
        'mb-attach',
        'megabyte.bin',
        'md5-mb'
      );

      expect(retrieved.length).toBe(mbData.length);
    });
  });

  // ============================================
  // Attachment Cleanup Tests
  // ============================================

  describe('Attachment Cleanup', () => {
    test('attachments are deleted when collection is removed', async () => {
      const doc = generateTestDoc({ id: 'cleanup-attach' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'setup');

      await ctx.adapter.exec(
        `INSERT INTO "test-collection_attachments" (doc_id, attachment_id, digest, length, type, data)
         VALUES (?, ?, ?, ?, ?, ?)`,
        ['cleanup-attach', 'file.txt', 'md5-clean', 4, 'text/plain', 'data']
      );

      // Verify exists
      let rows = await ctx.adapter.query(
        `SELECT * FROM "test-collection_attachments"`,
        []
      );
      expect(rows.length).toBeGreaterThan(0);

      // Remove collection
      await ctx.instance.remove();

      // Table should be gone
      const tables = ctx.adapter.getTableNames();
      expect(tables).not.toContain('test-collection_attachments');
    });
  });

  // ============================================
  // Special Characters in Attachment IDs
  // ============================================

  describe('Special Characters', () => {
    test('handles attachment ID with spaces', async () => {
      const doc = generateTestDoc({ id: 'space-attach' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'setup');

      await ctx.adapter.exec(
        `INSERT INTO "test-collection_attachments" (doc_id, attachment_id, digest, length, type, data)
         VALUES (?, ?, ?, ?, ?, ?)`,
        ['space-attach', 'my file name.txt', 'md5-space', 4, 'text/plain', 'data']
      );

      const data = await ctx.instance.getAttachmentData(
        'space-attach',
        'my file name.txt',
        'md5-space'
      );

      expect(data).toBe('data');
    });

    test('handles attachment ID with unicode', async () => {
      const doc = generateTestDoc({ id: 'unicode-attach' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'setup');

      await ctx.adapter.exec(
        `INSERT INTO "test-collection_attachments" (doc_id, attachment_id, digest, length, type, data)
         VALUES (?, ?, ?, ?, ?, ?)`,
        ['unicode-attach', '文件.txt', 'md5-unicode', 4, 'text/plain', 'data']
      );

      const data = await ctx.instance.getAttachmentData(
        'unicode-attach',
        '文件.txt',
        'md5-unicode'
      );

      expect(data).toBe('data');
    });
  });
});
