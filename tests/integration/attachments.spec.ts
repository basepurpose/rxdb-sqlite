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
      expect(tables).toContain('test-collection-0_attachments');
    });

    test('can store attachment data', async () => {
      // Insert document first
      const doc = generateTestDoc({ id: 'attachment-doc' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'setup');

      // Store attachment directly (simulating what RxDB would do)
      await ctx.adapter.exec(
        `INSERT INTO "test-collection-0_attachments" (doc_id, attachment_id, digest, length, type, data)
         VALUES (?, ?, ?, ?, ?, ?)`,
        ['attachment-doc', 'photo.jpg', 'md5-abc123', 1024, 'image/jpeg', 'base64datahere==']
      );

      // Query to verify
      const rows = await ctx.adapter.query<{
        doc_id: string;
        attachment_id: string;
        digest: string;
      }>(
        `SELECT doc_id, attachment_id, digest FROM "test-collection-0_attachments" WHERE doc_id = ?`,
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
        `INSERT INTO "test-collection-0_attachments" (doc_id, attachment_id, digest, length, type, data)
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
      ).rejects.toThrow('SQLITE_ATTACHMENT_NOT_FOUND');
    });

    test('getAttachmentData throws for wrong digest', async () => {
      // Insert document and attachment
      const doc = generateTestDoc({ id: 'wrong-digest' });
      await ctx.instance.bulkWrite([createInsertRow(doc)], 'setup');

      await ctx.adapter.exec(
        `INSERT INTO "test-collection-0_attachments" (doc_id, attachment_id, digest, length, type, data)
         VALUES (?, ?, ?, ?, ?, ?)`,
        ['wrong-digest', 'file.txt', 'md5-correct', 10, 'text/plain', 'data']
      );

      await expect(
        ctx.instance.getAttachmentData('wrong-digest', 'file.txt', 'md5-wrong')
      ).rejects.toThrow('SQLITE_DIGEST_MISMATCH');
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
          `INSERT INTO "test-collection-0_attachments" (doc_id, attachment_id, digest, length, type, data)
           VALUES (?, ?, ?, ?, ?, ?)`,
          ['multi-attach', att.id, att.digest, att.data.length, att.type, att.data]
        );
      }

      // Verify all stored
      const rows = await ctx.adapter.query<{ attachment_id: string }>(
        `SELECT attachment_id FROM "test-collection-0_attachments" WHERE doc_id = ?`,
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
        `INSERT INTO "test-collection-0_attachments" (doc_id, attachment_id, digest, length, type, data)
         VALUES (?, ?, ?, ?, ?, ?)`,
        ['specific-attach', 'first.txt', 'md5-first', 5, 'text/plain', 'first']
      );
      await ctx.adapter.exec(
        `INSERT INTO "test-collection-0_attachments" (doc_id, attachment_id, digest, length, type, data)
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
        `INSERT INTO "test-collection-0_attachments" (doc_id, attachment_id, digest, length, type, data)
         VALUES (?, ?, ?, ?, ?, ?)`,
        ['update-attach', 'file.txt', 'md5-v1', 8, 'text/plain', 'original']
      );

      // Update attachment (replace)
      await ctx.adapter.exec(
        `UPDATE "test-collection-0_attachments"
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
        `INSERT INTO "test-collection-0_attachments" (doc_id, attachment_id, digest, length, type, data)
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
        `INSERT INTO "test-collection-0_attachments" (doc_id, attachment_id, digest, length, type, data)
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
        `INSERT INTO "test-collection-0_attachments" (doc_id, attachment_id, digest, length, type, data)
         VALUES (?, ?, ?, ?, ?, ?)`,
        ['cleanup-attach', 'file.txt', 'md5-clean', 4, 'text/plain', 'data']
      );

      // Verify exists
      const rows = await ctx.adapter.query(
        `SELECT * FROM "test-collection-0_attachments"`,
        []
      );
      expect(rows.length).toBeGreaterThan(0);

      // Remove collection
      await ctx.instance.remove();

      // Table should be gone
      const tables = ctx.adapter.getTableNames();
      expect(tables).not.toContain('test-collection-0_attachments');
    });
  });

  // ============================================
  // BulkWrite Attachment Integration Tests
  // ============================================

  describe('BulkWrite Attachment Integration', () => {
    test('writes new attachment via bulkWrite', async () => {
      const doc = generateTestDoc({ id: 'bulkwrite-attach' });
      const docData = {
        ...doc,
        _deleted: false,
        _rev: '',
        _meta: { lwt: Date.now() },
        _attachments: {
          'file.txt': {
            digest: 'md5-bulkwrite',
            length: 11,
            type: 'text/plain',
            data: 'SGVsbG8gV29ybGQ=', // "Hello World" in base64
          },
        },
      };

      const result = await ctx.instance.bulkWrite(
        [{ document: docData as any }],
        'test'
      );

      assertNoErrors(result);

      // Verify attachment was written
      const attachmentData = await ctx.instance.getAttachmentData(
        'bulkwrite-attach',
        'file.txt',
        'md5-bulkwrite'
      );

      expect(attachmentData).toBe('SGVsbG8gV29ybGQ=');
    });

    test('writes multiple attachments via bulkWrite', async () => {
      const doc = generateTestDoc({ id: 'multi-bulk-attach' });
      const docData = {
        ...doc,
        _deleted: false,
        _rev: '',
        _meta: { lwt: Date.now() },
        _attachments: {
          'file1.txt': {
            digest: 'md5-file1',
            length: 5,
            type: 'text/plain',
            data: 'ZmlsZTE=',
          },
          'file2.txt': {
            digest: 'md5-file2',
            length: 5,
            type: 'text/plain',
            data: 'ZmlsZTI=',
          },
          'image.png': {
            digest: 'md5-image',
            length: 8,
            type: 'image/png',
            data: 'aW1hZ2VkYXRh',
          },
        },
      };

      const result = await ctx.instance.bulkWrite(
        [{ document: docData as any }],
        'test'
      );

      assertNoErrors(result);

      // Verify all attachments were written
      const data1 = await ctx.instance.getAttachmentData('multi-bulk-attach', 'file1.txt', 'md5-file1');
      const data2 = await ctx.instance.getAttachmentData('multi-bulk-attach', 'file2.txt', 'md5-file2');
      const data3 = await ctx.instance.getAttachmentData('multi-bulk-attach', 'image.png', 'md5-image');

      expect(data1).toBe('ZmlsZTE=');
      expect(data2).toBe('ZmlsZTI=');
      expect(data3).toBe('aW1hZ2VkYXRh');
    });

    test('updates attachment via bulkWrite', async () => {
      // Insert document with attachment
      const doc = generateTestDoc({ id: 'update-bulk-attach' });
      const initialDocData = {
        ...doc,
        _deleted: false,
        _rev: '',
        _meta: { lwt: Date.now() },
        _attachments: {
          'file.txt': {
            digest: 'md5-v1',
            length: 7,
            type: 'text/plain',
            data: 'b3JpZ2luYWw=', // "original"
          },
        },
      };

      const insertResult = await ctx.instance.bulkWrite(
        [{ document: initialDocData as any }],
        'test'
      );
      assertNoErrors(insertResult);

      // Get the inserted document to use as previous
      const docs = await ctx.instance.findDocumentsById(['update-bulk-attach'], false);
      const previousDoc = docs[0]!;

      // Update with new attachment data
      const updatedDocData = {
        ...doc,
        _deleted: false,
        _rev: '',
        _meta: { lwt: Date.now() },
        _attachments: {
          'file.txt': {
            digest: 'md5-v2',
            length: 7,
            type: 'text/plain',
            data: 'dXBkYXRlZA==', // "updated"
          },
        },
      };

      const updateResult = await ctx.instance.bulkWrite(
        [{ document: updatedDocData as any, previous: previousDoc }],
        'test'
      );
      assertNoErrors(updateResult);

      // Verify attachment was updated
      const data = await ctx.instance.getAttachmentData('update-bulk-attach', 'file.txt', 'md5-v2');
      expect(data).toBe('dXBkYXRlZA==');
    });

    test('removes attachment via bulkWrite', async () => {
      // Insert document with attachment
      const doc = generateTestDoc({ id: 'remove-bulk-attach' });
      const initialDocData = {
        ...doc,
        _deleted: false,
        _rev: '',
        _meta: { lwt: Date.now() },
        _attachments: {
          'file.txt': {
            digest: 'md5-remove',
            length: 4,
            type: 'text/plain',
            data: 'ZGF0YQ==',
          },
        },
      };

      const insertResult = await ctx.instance.bulkWrite(
        [{ document: initialDocData as any }],
        'test'
      );
      assertNoErrors(insertResult);

      // Get the inserted document
      const docs = await ctx.instance.findDocumentsById(['remove-bulk-attach'], false);
      const previousDoc = docs[0]!;

      // Update document without the attachment
      const updatedDocData = {
        ...doc,
        _deleted: false,
        _rev: '',
        _meta: { lwt: Date.now() },
        _attachments: {}, // Empty - attachment removed
      };

      const updateResult = await ctx.instance.bulkWrite(
        [{ document: updatedDocData as any, previous: previousDoc }],
        'test'
      );
      assertNoErrors(updateResult);

      // Verify attachment was removed
      await expect(
        ctx.instance.getAttachmentData('remove-bulk-attach', 'file.txt', 'md5-remove')
      ).rejects.toThrow('SQLITE_ATTACHMENT_NOT_FOUND');
    });

    test('adds new attachment to existing document', async () => {
      // Insert document without attachments
      const doc = generateTestDoc({ id: 'add-attach' });
      const initialDocData = {
        ...doc,
        _deleted: false,
        _rev: '',
        _meta: { lwt: Date.now() },
        _attachments: {},
      };

      await ctx.instance.bulkWrite([{ document: initialDocData as any }], 'test');

      // Get document
      const docs = await ctx.instance.findDocumentsById(['add-attach'], false);
      const previousDoc = docs[0]!;

      // Add attachment
      const updatedDocData = {
        ...doc,
        _deleted: false,
        _rev: '',
        _meta: { lwt: Date.now() },
        _attachments: {
          'newfile.txt': {
            digest: 'md5-new',
            length: 3,
            type: 'text/plain',
            data: 'bmV3',
          },
        },
      };

      const result = await ctx.instance.bulkWrite(
        [{ document: updatedDocData as any, previous: previousDoc }],
        'test'
      );
      assertNoErrors(result);

      // Verify attachment was added
      const data = await ctx.instance.getAttachmentData('add-attach', 'newfile.txt', 'md5-new');
      expect(data).toBe('bmV3');
    });

    test('handles mixed attachment operations (add, update, remove)', async () => {
      // Insert document with two attachments
      const doc = generateTestDoc({ id: 'mixed-attach' });
      const initialDocData = {
        ...doc,
        _deleted: false,
        _rev: '',
        _meta: { lwt: Date.now() },
        _attachments: {
          'keep.txt': {
            digest: 'md5-keep-v1',
            length: 4,
            type: 'text/plain',
            data: 'a2VlcA==',
          },
          'remove.txt': {
            digest: 'md5-remove',
            length: 6,
            type: 'text/plain',
            data: 'cmVtb3Zl',
          },
        },
      };

      await ctx.instance.bulkWrite([{ document: initialDocData as any }], 'test');
      const docs = await ctx.instance.findDocumentsById(['mixed-attach'], false);
      const previousDoc = docs[0]!;

      // Update: keep one (update it), remove one, add one
      const updatedDocData = {
        ...doc,
        _deleted: false,
        _rev: '',
        _meta: { lwt: Date.now() },
        _attachments: {
          'keep.txt': {
            digest: 'md5-keep-v2',
            length: 7,
            type: 'text/plain',
            data: 'dXBkYXRlZA==', // Updated
          },
          // 'remove.txt' is gone
          'new.txt': {
            digest: 'md5-new',
            length: 3,
            type: 'text/plain',
            data: 'bmV3', // New
          },
        },
      };

      const result = await ctx.instance.bulkWrite(
        [{ document: updatedDocData as any, previous: previousDoc }],
        'test'
      );
      assertNoErrors(result);

      // Verify: keep.txt updated
      const keepData = await ctx.instance.getAttachmentData('mixed-attach', 'keep.txt', 'md5-keep-v2');
      expect(keepData).toBe('dXBkYXRlZA==');

      // Verify: new.txt added
      const newData = await ctx.instance.getAttachmentData('mixed-attach', 'new.txt', 'md5-new');
      expect(newData).toBe('bmV3');

      // Verify: remove.txt removed
      await expect(
        ctx.instance.getAttachmentData('mixed-attach', 'remove.txt', 'md5-remove')
      ).rejects.toThrow('SQLITE_ATTACHMENT_NOT_FOUND');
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
        `INSERT INTO "test-collection-0_attachments" (doc_id, attachment_id, digest, length, type, data)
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
        `INSERT INTO "test-collection-0_attachments" (doc_id, attachment_id, digest, length, type, data)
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
