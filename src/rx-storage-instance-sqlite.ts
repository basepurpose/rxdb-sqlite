/**
 * RxStorageInstanceSQLite
 *
 * Implements the RxStorageInstance interface for SQLite.
 * This is the main class that handles all database operations for a single collection.
 */

import { Subject, Observable } from 'rxjs';
import type {
  RxStorageInstance,
  RxStorageInstanceCreationParams,
  RxDocumentData,
  BulkWriteRow,
  RxStorageBulkWriteResponse,
  EventBulk,
  RxStorageChangeEvent,
  RxStorageDefaultCheckpoint,
  PreparedQuery,
  RxStorageQueryResult,
  RxStorageCountResult,
  StringKeys,
  RxJsonSchema,
  RxStorageWriteErrorConflict,
  RxStorageWriteError,
  RxAttachmentWriteData,
} from 'rxdb';
import {
  createRevision,
  now,
  RXDB_VERSION,
} from 'rxdb/plugins/core';

import type {
  SQLiteAdapter,
  SQLiteStatement,
  SQLiteInternals,
  SQLiteInstanceCreationOptions,
} from './types/index.js';
import {
  translateMangoToSQL,
  buildSelectQuery,
  buildCountQuery,
} from './mango-to-sql/index.js';
import {
  extractFTSConfig,
  getCreateFTSTableSQL,
  getCreateFTSTriggerSQL,
  getPopulateFTSSQL,
  getDropFTSSQL,
} from './fts/index.js';
import type { FullTextSearchConfig } from './fts/index.js';
import {
  validateCollectionName,
  validateDatabaseName,
  validateSchema,
  validateNonEmptyArray,
  validateLimit,
  validateCheckpoint,
} from './validation.js';
import { logger } from './logger.js';

/**
 * Internal document row as stored in SQLite
 */
interface DocumentRow {
  id: string;
  revision: string;
  deleted: number;
  last_write_time: number;
  data: string;
}

/**
 * Error codes and messages for SQLite storage operations
 */
const SQLiteErrorCodes = {
  STORAGE_CLOSED: 'SQLITE_STORAGE_CLOSED',
  DOCUMENT_NOT_FOUND: 'SQLITE_DOCUMENT_NOT_FOUND',
  ATTACHMENT_NOT_FOUND: 'SQLITE_ATTACHMENT_NOT_FOUND',
  DIGEST_MISMATCH: 'SQLITE_DIGEST_MISMATCH',
  WRITE_FAILED: 'SQLITE_WRITE_FAILED',
  QUERY_FAILED: 'SQLITE_QUERY_FAILED',
  INVALID_DOCUMENT_ID: 'SQLITE_INVALID_DOCUMENT_ID',
  TRANSACTION_FAILED: 'SQLITE_TRANSACTION_FAILED',
} as const;

/**
 * Writes on one connection, one at a time.
 *
 * The storage instances of a database share one adapter, so one SQLite
 * connection, and a transaction on it is the connection's. A bulkWrite that
 * began while another collection's was open used to join that open
 * transaction (the adapters run a transaction "inside" another one inline),
 * so a rollback of either undid the other's rows after they were reported
 * written. Queued per adapter, each bulkWrite has the transaction to itself.
 */
const WRITE_QUEUES = new WeakMap<object, Promise<unknown>>();

function serializeWrites<T>(adapter: object, write: () => Promise<T>): Promise<T> {
  const previous = WRITE_QUEUES.get(adapter) ?? Promise.resolve();
  const run = previous.then(write, write);
  WRITE_QUEUES.set(
    adapter,
    run.catch(() => undefined)
  );
  return run;
}

/**
 * Create a detailed error with context information
 */
function createStorageError(
  code: string,
  message: string,
  context: {
    database?: string;
    collection?: string;
    documentId?: string;
    attachmentId?: string;
    operation?: string;
    cause?: Error;
  }
): Error {
  const contextParts: string[] = [];

  if (context.database) contextParts.push(`database="${context.database}"`);
  if (context.collection) contextParts.push(`collection="${context.collection}"`);
  if (context.documentId) contextParts.push(`documentId="${context.documentId}"`);
  if (context.attachmentId) contextParts.push(`attachmentId="${context.attachmentId}"`);
  if (context.operation) contextParts.push(`operation="${context.operation}"`);

  const contextStr = contextParts.length > 0 ? ` [${contextParts.join(', ')}]` : '';
  const fullMessage = `[${code}] ${message}${contextStr}`;

  const error = new Error(fullMessage);
  error.name = code;

  if (context.cause) {
    (error as any).cause = context.cause;
  }

  return error;
}

/**
 * Attachment metadata stored in document._attachments
 */
interface AttachmentMeta {
  digest: string;
  length: number;
  type: string;
}

/**
 * Create the SQL table schema for a collection
 */
function getCreateTableSQL(collectionName: string): string {
  return `
    CREATE TABLE IF NOT EXISTS "${collectionName}" (
      id TEXT PRIMARY KEY NOT NULL,
      revision TEXT NOT NULL,
      deleted INTEGER DEFAULT 0,
      last_write_time INTEGER NOT NULL,
      data TEXT NOT NULL
    )
  `;
}

/**
 * Create indexes for the collection based on schema
 */
function getCreateIndexSQL(
  collectionName: string,
  schema: RxJsonSchema<any>
): string[] {
  const indexes: string[] = [];

  // Always create indexes on internal fields
  indexes.push(
    `CREATE INDEX IF NOT EXISTS "idx_${collectionName}_deleted" ON "${collectionName}" (deleted)`
  );
  indexes.push(
    `CREATE INDEX IF NOT EXISTS "idx_${collectionName}_lwt" ON "${collectionName}" (last_write_time)`
  );

  // Create indexes from schema
  if (schema.indexes) {
    schema.indexes.forEach((indexDef, i) => {
      const fields = Array.isArray(indexDef) ? indexDef : [indexDef];
      const indexName = `idx_${collectionName}_${i}`;
      const indexFields = fields.map((field) => {
        if (field === '_deleted') return 'deleted';
        if (field === '_meta.lwt') return 'last_write_time';
        return `json_extract(data, '$.${field}')`;
      });
      indexes.push(
        `CREATE INDEX IF NOT EXISTS "${indexName}" ON "${collectionName}" (${indexFields.join(', ')})`
      );
    });
  }

  return indexes;
}

/**
 * Create the attachments table for a collection
 */
function getCreateAttachmentsTableSQL(collectionName: string): string {
  return `
    CREATE TABLE IF NOT EXISTS "${collectionName}_attachments" (
      doc_id TEXT NOT NULL,
      attachment_id TEXT NOT NULL,
      digest TEXT NOT NULL,
      length INTEGER NOT NULL,
      type TEXT NOT NULL,
      data TEXT NOT NULL,
      PRIMARY KEY (doc_id, attachment_id)
    )
  `;
}

export class RxStorageInstanceSQLite<RxDocType>
  implements
    RxStorageInstance<
      RxDocType,
      SQLiteInternals,
      SQLiteInstanceCreationOptions,
      RxStorageDefaultCheckpoint
    >
{
  public readonly primaryPath: StringKeys<RxDocumentData<RxDocType>>;
  public readonly internals: SQLiteInternals;
  public readonly options: SQLiteInstanceCreationOptions;

  /**
   * Full-text search configuration extracted from schema
   */
  public readonly ftsConfig: FullTextSearchConfig | null;

  /**
   * The actual SQLite table name, which includes the schema version.
   * This follows RxDB's convention used by other storage implementations
   * (Dexie, MongoDB, LokiJS, DenoKV) to support schema migrations.
   * Format: collectionName-schemaVersion (e.g., "heroes-0", "heroes-1")
   */
  public readonly tableName: string;

  private _closed = false;
  private _changeEventSubject = new Subject<
    EventBulk<RxStorageChangeEvent<RxDocumentData<RxDocType>>, RxStorageDefaultCheckpoint>
  >();

  private _lastCheckpoint: RxStorageDefaultCheckpoint = {
    id: '',
    lwt: 0,
  };

  constructor(
    public readonly storage: any,
    public readonly databaseName: string,
    public readonly collectionName: string,
    public readonly schema: Readonly<RxJsonSchema<RxDocumentData<RxDocType>>>,
    private readonly adapter: SQLiteAdapter,
    options: SQLiteInstanceCreationOptions,
    public readonly devMode: boolean
  ) {
    // A composite key (RxDB's replication-meta collections use one) is an
    // object; the stored field's name is its `key`.
    this.primaryPath = (
      typeof schema.primaryKey === 'string' ? schema.primaryKey : (schema.primaryKey as any).key
    ) as StringKeys<RxDocumentData<RxDocType>>;
    this.options = options;
    this.internals = {
      adapter,
      databaseName,
      collectionName,
      closed: false,
    };

    // Generate versioned table name (following RxDB convention)
    this.tableName = `${collectionName}-${schema.version}`;

    // Extract FTS configuration from schema
    this.ftsConfig = extractFTSConfig<RxDocType>(this.schema);
  }

  /**
   * Initialize the storage instance - create tables and indexes
   *
   * Queued with the writes: on a shared connection a CREATE TABLE run while
   * another collection's write transaction is open would be part of that
   * transaction, and be undone if it rolls back.
   */
  async initialize(): Promise<void> {
    await serializeWrites(this.adapter, () => this._createTables());
  }

  private async _createTables(): Promise<void> {
    logger.debug(`initialize() START for ${this.tableName}`);

    // Create main documents table (using versioned table name)
    logger.debug(`Creating table ${this.tableName}...`);
    await this.adapter.exec(getCreateTableSQL(this.tableName));
    logger.debug(`Table created`);

    // Create indexes
    const indexStatements = getCreateIndexSQL(this.tableName, this.schema);
    logger.debug(`Creating ${indexStatements.length} indexes...`);
    for (const sql of indexStatements) {
      await this.adapter.exec(sql);
    }
    logger.debug(`Indexes created`);

    // Create attachments table if schema has attachments
    if (this.schema.attachments) {
      logger.debug(`Creating attachments table...`);
      await this.adapter.exec(getCreateAttachmentsTableSQL(this.tableName));
      logger.debug(`Attachments table created`);
    }

    // Create FTS5 table and triggers if full-text search is enabled
    if (this.ftsConfig) {
      logger.debug(`Initializing FTS...`);
      await this._initializeFTS();
      logger.debug(`FTS initialized`);
    }

    logger.debug(`initialize() DONE for ${this.tableName}`);
  }

  /**
   * Initialize Full-Text Search tables and triggers
   */
  private async _initializeFTS(): Promise<void> {
    if (!this.ftsConfig) return;

    try {
      // Create FTS5 virtual table
      await this.adapter.exec(getCreateFTSTableSQL(this.tableName, this.ftsConfig));

      // Create triggers for automatic sync
      const triggers = getCreateFTSTriggerSQL(this.tableName, this.ftsConfig);
      for (const sql of triggers) {
        await this.adapter.exec(sql);
      }

      // Populate FTS table if there's existing data
      // (This handles re-initialization scenarios)
      const countResult = await this.adapter.query<{ count: number }>(
        `SELECT COUNT(*) as count FROM "${this.tableName}" WHERE deleted = 0`,
        []
      );

      const ftsCountResult = await this.adapter.query<{ count: number }>(
        `SELECT COUNT(*) as count FROM "${this.tableName}_fts"`,
        []
      );

      // Only populate if main table has data but FTS is empty
      const mainCount = countResult[0]?.count ?? 0;
      const ftsCount = ftsCountResult[0]?.count ?? 0;
      if (mainCount > 0 && ftsCount === 0 && this.ftsConfig) {
        await this.adapter.exec(getPopulateFTSSQL(this.tableName, this.ftsConfig));
      }
    } catch (err) {
      // FTS5 might not be available on all SQLite builds
      if (this.devMode) {
        console.warn(
          `[SQLite] Full-text search initialization failed for "${this.collectionName}". ` +
          `FTS5 may not be supported in this SQLite build.`,
          err
        );
      }
    }
  }

  /**
   * Bulk write documents to the database
   */
  async bulkWrite(
    documentWrites: BulkWriteRow<RxDocType>[],
    context: string
  ): Promise<RxStorageBulkWriteResponse<RxDocType>> {
    logger.debug(`bulkWrite() START: ${this.tableName}, ${documentWrites.length} docs, context="${context}"`,
      documentWrites.map(w => w.document[this.primaryPath]));

    if (this._closed) {
      throw createStorageError(
        SQLiteErrorCodes.STORAGE_CLOSED,
        'Cannot perform bulkWrite on closed storage instance',
        {
          database: this.databaseName,
          collection: this.collectionName,
          operation: 'bulkWrite',
        }
      );
    }

    const successDocs: RxDocumentData<RxDocType>[] = [];
    const errors: RxStorageWriteError<RxDocType>[] = [];

    if (documentWrites.length === 0) {
      logger.debug(`bulkWrite() DONE: empty write`);
      return { error: errors };
    }

    const eventBulkId = Math.random().toString(36).substring(2);
    const events: RxStorageChangeEvent<RxDocumentData<RxDocType>>[] = [];
    const currentTime = now();

    // All or nothing: a row that fails (an SQL error, not a conflict) fails
    // the whole write and rolls it back, as RxDB's own storages do. Its
    // callers can then retry it as a whole; a half-written batch, reported
    // as a per-row error, left the rest written without its bookkeeping
    // (a schema migration then never finished).
    //
    // The write is read, then planned, then applied as one batch: the rows it
    // touches are read in one query, conflicts and the statements to run are
    // decided here, and the statements go to the adapter together. Writes are
    // queued per adapter, so nothing else writes between the read and the
    // batch. An adapter with executeBatch() runs the batch in one call; that is
    // what keeps a transaction on one connection when the driver hands each
    // call to any connection of a pool (tauri-plugin-sql), and it is two round
    // trips instead of two per document.
    const failed = { id: 'unknown' };
    try {
      await serializeWrites(this.adapter, async () => {
        const docIds = documentWrites.map((writeRow) => {
          failed.id = String(writeRow.document[this.primaryPath] ?? 'unknown');
          return this._documentIdOf(writeRow);
        });
        const rows = await this._readRows(docIds);

        const batch: { docId: string; statement: SQLiteStatement }[] = [];
        documentWrites.forEach((writeRow, i) => {
          const docId = docIds[i]!;
          failed.id = docId;
          const result = this._planWrite(writeRow, docId, rows, currentTime);
          if ('error' in result) {
            errors.push(result.error);
            return;
          }
          for (const statement of result.statements) batch.push({ docId, statement });
          successDocs.push(result.document);
          if (result.event) {
            events.push(result.event);
          }
        });

        await this._applyBatch(batch, failed);
      });
    } catch (err: any) {
      // Nothing of a failed write is kept, so nothing of it is reported.
      successDocs.length = 0;
      events.length = 0;
      if (this.devMode) {
        console.error(
          `[SQLite] Write failed for document "${failed.id}" in "${this.collectionName}":`,
          err
        );
      }
      throw createStorageError(
        SQLiteErrorCodes.WRITE_FAILED,
        `bulkWrite failed and was rolled back: ${err?.message ?? err}`,
        {
          database: this.databaseName,
          collection: this.collectionName,
          documentId: failed.id,
          operation: 'bulkWrite',
          cause: err,
        }
      );
    }

    // Emit change events
    if (events.length > 0) {
      const lastEvent = events[events.length - 1]!;
      this._lastCheckpoint = {
        id: lastEvent.documentId,
        lwt: lastEvent.documentData._meta.lwt,
      };

      // RxDB 15 reads startTime/endTime from the bulk; RxDB 16 dropped them from EventBulk.
      const eventBulk: EventBulk<
        RxStorageChangeEvent<RxDocumentData<RxDocType>>,
        RxStorageDefaultCheckpoint
      > & { startTime: number; endTime: number } = {
        id: eventBulkId,
        events,
        checkpoint: this._lastCheckpoint,
        context,
        startTime: currentTime,
        endTime: now(),
      };
      this._changeEventSubject.next(eventBulk);
    }

    if (errors.length > 0) {
      logger.debug(`bulkWrite() errors:`, errors.map(e => ({ id: e.documentId, status: e.status })));
    }
    logger.debug(`bulkWrite() DONE: ${this.tableName}, success=${successDocs.length}, errors=${errors.length}, eventsEmitted=${events.length}`);
    return { error: errors };
  }

  /**
   * The id of the document a write is for, validated.
   */
  private _documentIdOf(writeRow: BulkWriteRow<RxDocType>): string {
    // Get document ID - handle both 'id' and custom primary keys
    let docId = writeRow.document[this.primaryPath] as string;

    // Fallback: if primaryPath doesn't work, try 'id' directly
    if (docId === undefined || docId === null) {
      docId = (writeRow.document as any).id as string;
    }

    // Validate document ID
    if (!docId || typeof docId !== 'string') {
      throw createStorageError(
        SQLiteErrorCodes.INVALID_DOCUMENT_ID,
        `Document must have a valid string ID. Primary key path: "${String(this.primaryPath)}", received: ${typeof docId}`,
        {
          database: this.databaseName,
          collection: this.collectionName,
          documentId: String(docId),
          operation: 'bulkWrite',
        }
      );
    }
    return docId;
  }

  /**
   * The stored rows of these documents, deleted ones included, by id.
   * Documents that have no row map to undefined.
   */
  private async _readRows(docIds: string[]): Promise<Map<string, DocumentRow | undefined>> {
    const rows = new Map<string, DocumentRow | undefined>();
    const unique = [...new Set(docIds)];
    // Well under SQLite's bound-parameter limit (999 before 3.32).
    const CHUNK = 500;
    for (let i = 0; i < unique.length; i += CHUNK) {
      const chunk = unique.slice(i, i + CHUNK);
      const found = await this.adapter.query<DocumentRow>(
        `SELECT * FROM "${this.tableName}" WHERE id IN (${chunk.map(() => '?').join(', ')})`,
        chunk
      );
      for (const row of found) rows.set(row.id, row);
    }
    for (const id of unique) if (!rows.has(id)) rows.set(id, undefined);
    return rows;
  }

  /**
   * Run a write's statements atomically: with the adapter's executeBatch() if
   * it has one, else one by one in a transaction.
   */
  private async _applyBatch(
    batch: { docId: string; statement: SQLiteStatement }[],
    failed: { id: string }
  ): Promise<void> {
    if (batch.length === 0) return;
    if (this.adapter.executeBatch) {
      failed.id = batch.length === 1 ? batch[0]!.docId : `${batch[0]!.docId} (and the rest of the write)`;
      await this.adapter.executeBatch(batch.map((b) => b.statement));
      return;
    }
    await this.adapter.transaction(async () => {
      for (const { docId, statement } of batch) {
        failed.id = docId;
        await this.adapter.exec(statement.sql, statement.params);
      }
    });
  }

  /**
   * Decide one document write: a conflict, or the statements that write it and
   * its change event. `rows` holds the stored state of the write's documents,
   * and is updated here so that a later write of the same document in the same
   * bulkWrite sees this one.
   */
  private _planWrite(
    writeRow: BulkWriteRow<RxDocType>,
    docId: string,
    rows: Map<string, DocumentRow | undefined>,
    currentTime: number
  ):
    | {
        document: RxDocumentData<RxDocType>;
        event: RxStorageChangeEvent<RxDocumentData<RxDocType>> | null;
        statements: SQLiteStatement[];
      }
    | { error: RxStorageWriteError<RxDocType> } {
    const previousDoc = writeRow.previous;
    const existingDoc = rows.get(docId);

    // Conflict detection
    if (existingDoc) {
      const existingDocData = JSON.parse(existingDoc.data) as RxDocumentData<RxDocType>;

      if (!previousDoc) {
        // Trying to insert, but document exists
        return {
          error: {
            status: 409,
            isError: true,
            documentId: docId,
            writeRow,
            documentInDb: existingDocData,
          } as RxStorageWriteErrorConflict<RxDocType>,
        };
      }

      // Check revision match
      if (existingDoc.revision !== previousDoc._rev) {
        return {
          error: {
            status: 409,
            isError: true,
            documentId: docId,
            writeRow,
            documentInDb: existingDocData,
          } as RxStorageWriteErrorConflict<RxDocType>,
        };
      }
    } else if (previousDoc) {
      // Expected document to exist but it doesn't
      return {
        error: {
          status: 409,
          isError: true,
          documentId: docId,
          writeRow,
          documentInDb: undefined as any,
        } as RxStorageWriteErrorConflict<RxDocType>,
      };
    }

    // Build the document to write
    // Use the revision provided by RxDB if available, otherwise generate one
    const newRev = writeRow.document._rev || createRevision(
      RXDB_VERSION,
      previousDoc ?? null as any
    );

    const docToWrite: RxDocumentData<RxDocType> = {
      ...writeRow.document,
      _rev: newRev,
      _meta: {
        ...writeRow.document._meta,
        lwt: currentTime,
      },
    } as any;

    const isDeleted = writeRow.document._deleted ?? false;
    const data = JSON.stringify(docToWrite);
    const statements: SQLiteStatement[] = [];

    // Insert or update. The update is an upsert, so that an adapter can write
    // many rows with one statement (mergeRows) for updates too.
    const insert = `INSERT INTO "${this.tableName}" (id, revision, deleted, last_write_time, data)
         VALUES (?, ?, ?, ?, ?)`;
    statements.push({
      sql: existingDoc
        ? `${insert}
         ON CONFLICT(id) DO UPDATE SET revision = excluded.revision, deleted = excluded.deleted,
           last_write_time = excluded.last_write_time, data = excluded.data`
        : insert,
      params: [docId, newRev, isDeleted ? 1 : 0, currentTime, data],
    });
    rows.set(docId, {
      id: docId,
      revision: newRev,
      deleted: isDeleted ? 1 : 0,
      last_write_time: currentTime,
      data,
    });

    // Build change event, as RxDB's own storages do (categorizeBulkWriteRows
    // in rxdb/rx-storage-helper): an event says what changed for a query
    // over the non-deleted documents. Writing a document that is already
    // deleted and wasn't there before (a pull of deletions, e.g. a fresh
    // sign-in) is no event; a deleted document written live again is an
    // INSERT; any write of a deleted document over an existing one is a
    // DELETE. The conflict checks above make previousDoc present exactly
    // when the row exists.
    let event: RxStorageChangeEvent<RxDocumentData<RxDocType>> | null = null;

    if (!previousDoc) {
      if (!isDeleted) {
        event = {
          operation: 'INSERT',
          documentId: docId,
          documentData: docToWrite,
          previousDocumentData: undefined as any,
        };
      }
    } else if (previousDoc._deleted && !isDeleted) {
      event = {
        operation: 'INSERT',
        documentId: docId,
        documentData: docToWrite,
        previousDocumentData: undefined as any,
      };
    } else if (!isDeleted) {
      event = {
        operation: 'UPDATE',
        documentId: docId,
        documentData: docToWrite,
        previousDocumentData: previousDoc as RxDocumentData<RxDocType>,
      };
    } else {
      event = {
        operation: 'DELETE',
        documentId: docId,
        documentData: docToWrite,
        previousDocumentData: previousDoc as RxDocumentData<RxDocType>,
      };
    }

    // Handle attachments if schema supports them
    if (this.schema.attachments) {
      statements.push(...this._planAttachments(docId, writeRow, previousDoc));
    }

    return { document: docToWrite, event, statements };
  }

  /**
   * The statements that write a document's attachments:
   * insert, update, and delete.
   */
  private _planAttachments(
    docId: string,
    writeRow: BulkWriteRow<RxDocType>,
    previousDoc: RxDocumentData<RxDocType> | undefined
  ): SQLiteStatement[] {
    const statements: SQLiteStatement[] = [];
    const newAttachments = (writeRow.document as any)._attachments || {};
    const previousAttachments = previousDoc?._attachments || {};

    // Get the set of attachment IDs
    const newAttachmentIds = new Set(Object.keys(newAttachments));
    const previousAttachmentIds = new Set(Object.keys(previousAttachments));

    // Delete removed attachments
    for (const attachmentId of previousAttachmentIds) {
      if (!newAttachmentIds.has(attachmentId)) {
        statements.push({
          sql: `DELETE FROM "${this.tableName}_attachments" WHERE doc_id = ? AND attachment_id = ?`,
          params: [docId, attachmentId],
        });
      }
    }

    // Insert or update attachments
    for (const attachmentId of newAttachmentIds) {
      const attachment = newAttachments[attachmentId] as RxAttachmentWriteData | AttachmentMeta;
      const previousAttachment = previousAttachments[attachmentId] as AttachmentMeta | undefined;

      // Check if this is new attachment data (has 'data' property) or just metadata
      const hasData = 'data' in attachment && typeof attachment.data === 'string';

      if (hasData) {
        // This is a new attachment or an update with new data
        const attachmentData = attachment as RxAttachmentWriteData;

        if (previousAttachment) {
          // Update existing attachment
          statements.push({
            sql: `UPDATE "${this.tableName}_attachments"
             SET digest = ?, length = ?, type = ?, data = ?
             WHERE doc_id = ? AND attachment_id = ?`,
            params: [
              attachmentData.digest,
              attachmentData.length,
              attachmentData.type,
              attachmentData.data,
              docId,
              attachmentId,
            ],
          });
        } else {
          // Insert new attachment
          statements.push({
            sql: `INSERT INTO "${this.tableName}_attachments" (doc_id, attachment_id, digest, length, type, data)
             VALUES (?, ?, ?, ?, ?, ?)`,
            params: [
              docId,
              attachmentId,
              attachmentData.digest,
              attachmentData.length,
              attachmentData.type,
              attachmentData.data,
            ],
          });
        }
      } else if (!previousAttachment) {
        // New attachment but only has metadata - this shouldn't normally happen
        // but handle it gracefully by inserting with empty data
        const attachmentMeta = attachment as AttachmentMeta;
        statements.push({
          sql: `INSERT INTO "${this.tableName}_attachments" (doc_id, attachment_id, digest, length, type, data)
           VALUES (?, ?, ?, ?, ?, ?)`,
          params: [
            docId,
            attachmentId,
            attachmentMeta.digest,
            attachmentMeta.length,
            attachmentMeta.type,
            '', // Empty data - will need to be fetched separately
          ],
        });
      }
      // If it's just metadata and attachment already exists, no need to update
    }
    return statements;
  }

  /**
   * Find documents by their primary keys
   */
  async findDocumentsById(
    ids: string[],
    withDeleted: boolean
  ): Promise<RxDocumentData<RxDocType>[]> {
    logger.debug(`findDocumentsById() START: ${this.tableName}, ids=${JSON.stringify(ids)}, withDeleted=${withDeleted}`);

    if (this._closed) {
      throw createStorageError(
        SQLiteErrorCodes.STORAGE_CLOSED,
        'Cannot perform findDocumentsById on closed storage instance',
        {
          database: this.databaseName,
          collection: this.collectionName,
          operation: 'findDocumentsById',
        }
      );
    }

    // Validate input
    validateNonEmptyArray<string>(ids, 'ids');

    if (ids.length === 0) {
      logger.debug(`findDocumentsById() DONE: empty ids`);
      return [];
    }

    const placeholders = ids.map(() => '?').join(', ');
    let sql = `SELECT data FROM "${this.tableName}" WHERE id IN (${placeholders})`;

    if (!withDeleted) {
      sql += ' AND deleted = 0';
    }

    const rows = await this.adapter.query<{ data: string }>(sql, ids);

    logger.debug(`findDocumentsById() DONE: ${this.tableName}, found ${rows.length} docs`);
    return rows.map((row) => JSON.parse(row.data) as RxDocumentData<RxDocType>);
  }

  /**
   * Execute a query against the collection
   */
  async query(
    preparedQuery: PreparedQuery<RxDocType>
  ): Promise<RxStorageQueryResult<RxDocType>> {
    logger.debug(`query() START: ${this.tableName}`);

    if (this._closed) {
      throw createStorageError(
        SQLiteErrorCodes.STORAGE_CLOSED,
        'Cannot perform query on closed storage instance',
        {
          database: this.databaseName,
          collection: this.collectionName,
          operation: 'query',
        }
      );
    }

    const { query } = preparedQuery;
    const selector = query.selector || {};

    // Ensure we filter out deleted docs unless explicitly requested
    const withDeleted = (selector as any)._deleted === true;
    const finalSelector = withDeleted
      ? selector
      : { ...selector, _deleted: { $ne: true } };

    const translated = translateMangoToSQL(finalSelector as any, {
      sort: query.sort as any,
      skip: query.skip,
      limit: query.limit,
      collectionName: this.tableName,
      ftsFields: this.ftsConfig?.fields,
    });

    const { sql, params } = buildSelectQuery(
      this.tableName,
      translated,
      'data'
    );

    const rows = await this.adapter.query<{ data: string }>(sql, params);
    const documents = rows.map(
      (row) => JSON.parse(row.data) as RxDocumentData<RxDocType>
    );

    logger.debug(`query() DONE: ${this.tableName}, ${documents.length} docs`);
    return { documents };
  }

  /**
   * Count documents matching a query
   */
  async count(
    preparedQuery: PreparedQuery<RxDocType>
  ): Promise<RxStorageCountResult> {
    if (this._closed) {
      throw createStorageError(
        SQLiteErrorCodes.STORAGE_CLOSED,
        'Cannot perform count on closed storage instance',
        {
          database: this.databaseName,
          collection: this.collectionName,
          operation: 'count',
        }
      );
    }

    const { query } = preparedQuery;
    const selector = query.selector || {};

    // Ensure we filter out deleted docs
    const finalSelector = { ...selector, _deleted: { $ne: true } };

    const translated = translateMangoToSQL(finalSelector as any, {
      collectionName: this.tableName,
      ftsFields: this.ftsConfig?.fields,
    });
    const { sql, params } = buildCountQuery(this.tableName, translated);

    const rows = await this.adapter.query<{ count: number }>(sql, params);
    const count = rows[0]?.count ?? 0;

    return { count, mode: 'fast' };
  }

  /**
   * Get the change stream for this collection
   */
  changeStream(): Observable<
    EventBulk<RxStorageChangeEvent<RxDocumentData<RxDocType>>, RxStorageDefaultCheckpoint>
  > {
    logger.debug(`changeStream() called for ${this.tableName}`);
    // Wrap to log subscriptions
    const observable = this._changeEventSubject.asObservable();
    return new Observable((subscriber) => {
      logger.debug(`changeStream() SUBSCRIBED for ${this.tableName}`);
      const subscription = observable.subscribe({
        next: (value) => {
          logger.debug(`changeStream() EMIT for ${this.tableName}:`, value.events.length, 'events');
          subscriber.next(value);
        },
        error: (err) => subscriber.error(err),
        complete: () => subscriber.complete(),
      });
      return () => {
        logger.debug(`changeStream() UNSUBSCRIBED for ${this.tableName}`);
        subscription.unsubscribe();
      };
    });
  }

  /**
   * Get all documents that changed since a checkpoint
   * Note: RxDB signature is (limit, checkpoint) not (checkpoint, limit)
   */
  async getChangedDocumentsSince(
    limit: number,
    checkpoint?: RxStorageDefaultCheckpoint
  ): Promise<{
    documents: RxDocumentData<RxDocType>[];
    checkpoint: RxStorageDefaultCheckpoint;
  }> {
    logger.debug(`getChangedDocumentsSince() START: ${this.tableName}, limit=${limit}, checkpoint=${JSON.stringify(checkpoint)}`);

    if (this._closed) {
      throw createStorageError(
        SQLiteErrorCodes.STORAGE_CLOSED,
        'Cannot perform getChangedDocumentsSince on closed storage instance',
        {
          database: this.databaseName,
          collection: this.collectionName,
          operation: 'getChangedDocumentsSince',
        }
      );
    }

    // Checkpoints saved before the composite-key fix have no id: resume
    // from the start of their write time instead of failing every call.
    if (checkpoint && typeof checkpoint === 'object' && typeof (checkpoint as any).id !== 'string') {
      checkpoint = { ...checkpoint, id: '' };
    }

    // Validate inputs
    validateLimit(limit);
    if (checkpoint !== undefined) {
      validateCheckpoint(checkpoint);
    }

    let sql: string;
    let params: unknown[];

    if (checkpoint) {
      // Get documents after the checkpoint
      sql = `
        SELECT data FROM "${this.tableName}"
        WHERE last_write_time > ?
        OR (last_write_time = ? AND id > ?)
        ORDER BY last_write_time ASC, id ASC
        LIMIT ?
      `;
      params = [checkpoint.lwt, checkpoint.lwt, checkpoint.id, limit];
    } else {
      // Get all documents from the beginning
      sql = `
        SELECT data FROM "${this.tableName}"
        ORDER BY last_write_time ASC, id ASC
        LIMIT ?
      `;
      params = [limit];
    }

    logger.debug(`getChangedDocumentsSince() querying...`);
    const rows = await this.adapter.query<{ data: string }>(sql, params);
    logger.debug(`getChangedDocumentsSince() got ${rows.length} rows`);

    const documents = rows.map(
      (row) => JSON.parse(row.data) as RxDocumentData<RxDocType>
    );

    let newCheckpoint: RxStorageDefaultCheckpoint;
    if (documents.length > 0) {
      const lastDoc = documents[documents.length - 1]!;
      newCheckpoint = {
        id: lastDoc[this.primaryPath] as string,
        lwt: lastDoc._meta.lwt,
      };
    } else {
      newCheckpoint = checkpoint ?? { id: '', lwt: 0 };
    }

    logger.debug(`getChangedDocumentsSince() DONE: ${documents.length} docs, newCheckpoint=${JSON.stringify(newCheckpoint)}`);
    return { documents, checkpoint: newCheckpoint };
  }

  /**
   * Get attachment data
   */
  async getAttachmentData(
    documentId: string,
    attachmentId: string,
    digest: string
  ): Promise<string> {
    if (this._closed) {
      throw createStorageError(
        SQLiteErrorCodes.STORAGE_CLOSED,
        'Cannot perform getAttachmentData on closed storage instance',
        {
          database: this.databaseName,
          collection: this.collectionName,
          documentId,
          attachmentId,
          operation: 'getAttachmentData',
        }
      );
    }

    const rows = await this.adapter.query<{ data: string; digest: string }>(
      `SELECT data, digest FROM "${this.tableName}_attachments"
       WHERE doc_id = ? AND attachment_id = ?`,
      [documentId, attachmentId]
    );

    if (rows.length === 0) {
      throw createStorageError(
        SQLiteErrorCodes.ATTACHMENT_NOT_FOUND,
        `Attachment "${attachmentId}" not found on document "${documentId}"`,
        {
          database: this.databaseName,
          collection: this.collectionName,
          documentId,
          attachmentId,
          operation: 'getAttachmentData',
        }
      );
    }

    const row = rows[0]!;
    if (row.digest !== digest) {
      throw createStorageError(
        SQLiteErrorCodes.DIGEST_MISMATCH,
        `Attachment digest mismatch: expected "${digest}" but found "${row.digest}"`,
        {
          database: this.databaseName,
          collection: this.collectionName,
          documentId,
          attachmentId,
          operation: 'getAttachmentData',
        }
      );
    }

    return row.data;
  }

  /**
   * Clean up old deleted documents and their attachments
   */
  async cleanup(minimumDeletedTime: number): Promise<boolean> {
    if (this._closed) {
      return true;
    }

    const cutoffTime = now() - minimumDeletedTime;

    // Queued with the writes, so a delete cannot land between a write's read
    // of a row and its update of it.
    return serializeWrites(this.adapter, async () => {
      // If attachments are enabled, clean them up first
      if (this.schema.attachments) {
        // Delete attachments for documents that will be cleaned up
        await this.adapter.exec(
          `DELETE FROM "${this.tableName}_attachments"
           WHERE doc_id IN (
             SELECT id FROM "${this.tableName}"
             WHERE deleted = 1 AND last_write_time < ?
           )`,
          [cutoffTime]
        );
      }

      const result = await this.adapter.exec(
        `DELETE FROM "${this.tableName}"
         WHERE deleted = 1 AND last_write_time < ?`,
        [cutoffTime]
      );

      // Return true if there might be more to clean up
      return result.rowsAffected > 0;
    });
  }

  /**
   * Conflict resolution tasks (for replication).
   * Part of the RxStorageInstance interface in RxDB 15; RxDB 16 removed it (and its
   * task types). Kept, typed without those types, so the adapter still works on 15.
   */
  conflictResultionTasks(): Observable<never> {
    logger.debug(`conflictResultionTasks() called for ${this.tableName}`);
    // SQLite storage doesn't emit conflict resolution tasks
    // Conflicts are handled during write
    return new Subject<never>().asObservable();
  }

  /**
   * Resolve a conflict (for replication). RxDB 15 only; see conflictResultionTasks().
   */
  async resolveConflictResultionTask(_taskSolution: unknown): Promise<void> {
    // No-op for SQLite - conflicts are handled during write
  }

  /**
   * Close the storage instance
   */
  async close(): Promise<void> {
    if (this._closed) {
      return;
    }

    this._closed = true;
    this.internals.closed = true;
    this._changeEventSubject.complete();
  }

  /**
   * Remove all data for this collection
   */
  async remove(): Promise<void> {
    if (this._closed) {
      throw createStorageError(
        SQLiteErrorCodes.STORAGE_CLOSED,
        'Cannot perform remove on closed storage instance',
        {
          database: this.databaseName,
          collection: this.collectionName,
          operation: 'remove',
        }
      );
    }

    // Queued with the writes: on a shared connection a DROP run while another
    // collection's write transaction is open would be part of that transaction.
    await serializeWrites(this.adapter, async () => {
      // Drop FTS tables and triggers if they exist
      if (this.ftsConfig) {
        const dropStatements = getDropFTSSQL(this.tableName);
        for (const sql of dropStatements) {
          try {
            await this.adapter.exec(sql);
          } catch {
            // Ignore errors - tables/triggers might not exist
          }
        }
      }

      await this.adapter.exec(`DROP TABLE IF EXISTS "${this.tableName}"`);
      await this.adapter.exec(
        `DROP TABLE IF EXISTS "${this.tableName}_attachments"`
      );
    });

    this._closed = true;
    this.internals.closed = true;
    this._changeEventSubject.complete();
  }
}

/**
 * Create a new RxStorageInstanceSQLite
 */
export async function createSQLiteStorageInstance<RxDocType>(
  storage: any,
  params: RxStorageInstanceCreationParams<RxDocType, SQLiteInstanceCreationOptions>,
  adapter: SQLiteAdapter
): Promise<RxStorageInstanceSQLite<RxDocType>> {
  // Validate inputs
  validateDatabaseName(params.databaseName);
  validateCollectionName(params.collectionName);
  validateSchema<RxDocType>(params.schema);

  const instance = new RxStorageInstanceSQLite<RxDocType>(
    storage,
    params.databaseName,
    params.collectionName,
    params.schema,
    adapter,
    params.options,
    params.devMode ?? false
  );

  await instance.initialize();

  return instance;
}
