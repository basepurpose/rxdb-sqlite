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
  RxConflictResultionTask,
  RxConflictResultionTaskSolution,
  RxJsonSchema,
  RxStorageWriteErrorConflict,
  RxStorageWriteError,
} from 'rxdb';
import {
  newRxError,
  createRevision,
  now,
  RXDB_VERSION,
} from 'rxdb/plugins/core';

import type {
  SQLiteAdapter,
  SQLiteInternals,
  SQLiteInstanceCreationOptions,
} from './types/index.js';
import {
  translateMangoToSQL,
  buildSelectQuery,
  buildCountQuery,
} from './mango-to-sql/index.js';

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
    this.primaryPath = (schema.primaryKey as any) as StringKeys<RxDocumentData<RxDocType>>;
    this.options = options;
    this.internals = {
      adapter,
      databaseName,
      collectionName,
      closed: false,
    };
  }

  /**
   * Initialize the storage instance - create tables and indexes
   */
  async initialize(): Promise<void> {
    // Create main documents table
    await this.adapter.exec(getCreateTableSQL(this.collectionName));

    // Create indexes
    const indexStatements = getCreateIndexSQL(this.collectionName, this.schema);
    for (const sql of indexStatements) {
      await this.adapter.exec(sql);
    }

    // Create attachments table if schema has attachments
    if (this.schema.attachments) {
      await this.adapter.exec(getCreateAttachmentsTableSQL(this.collectionName));
    }
  }

  /**
   * Bulk write documents to the database
   */
  async bulkWrite(
    documentWrites: BulkWriteRow<RxDocType>[],
    context: string
  ): Promise<RxStorageBulkWriteResponse<RxDocType>> {
    if (this._closed) {
      throw newRxError('SC1', {
        collection: this.collectionName,
        database: this.databaseName,
      });
    }

    const successDocs: RxDocumentData<RxDocType>[] = [];
    const errors: RxStorageWriteError<RxDocType>[] = [];

    if (documentWrites.length === 0) {
      return { error: errors };
    }

    const eventBulkId = Math.random().toString(36).substring(2);
    const events: RxStorageChangeEvent<RxDocumentData<RxDocType>>[] = [];
    const currentTime = now();

    await this.adapter.transaction(async () => {
      for (const writeRow of documentWrites) {
        try {
          const result = await this._writeSingleDocument(writeRow, currentTime);

          if ('error' in result) {
            errors.push(result.error);
          } else {
            successDocs.push(result.document);
            if (result.event) {
              events.push(result.event);
            }
          }
        } catch (err: any) {
          errors.push({
            status: 500,
            isError: true,
            documentId: writeRow.document[this.primaryPath] as string,
            writeRow,
            validationErrors: [],
          } as any);
        }
      }
    });

    // Emit change events
    if (events.length > 0) {
      const lastEvent = events[events.length - 1]!;
      this._lastCheckpoint = {
        id: lastEvent.documentId,
        lwt: lastEvent.documentData._meta.lwt,
      };

      this._changeEventSubject.next({
        id: eventBulkId,
        events,
        checkpoint: this._lastCheckpoint,
        context,
        startTime: currentTime,
        endTime: now(),
      });
    }

    return { error: errors };
  }

  /**
   * Write a single document and return result or error
   */
  private async _writeSingleDocument(
    writeRow: BulkWriteRow<RxDocType>,
    currentTime: number
  ): Promise<
    | { document: RxDocumentData<RxDocType>; event: RxStorageChangeEvent<RxDocumentData<RxDocType>> | null }
    | { error: RxStorageWriteError<RxDocType> }
  > {
    const docId = writeRow.document[this.primaryPath] as string;
    const previousDoc = writeRow.previous;

    // Check for existing document
    const existingDocs = await this.adapter.query<DocumentRow>(
      `SELECT * FROM "${this.collectionName}" WHERE id = ?`,
      [docId]
    );
    const existingDoc = existingDocs[0];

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
    const newRev = createRevision(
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

    // Insert or update
    if (existingDoc) {
      await this.adapter.exec(
        `UPDATE "${this.collectionName}"
         SET revision = ?, deleted = ?, last_write_time = ?, data = ?
         WHERE id = ?`,
        [
          newRev,
          isDeleted ? 1 : 0,
          currentTime,
          JSON.stringify(docToWrite),
          docId,
        ]
      );
    } else {
      await this.adapter.exec(
        `INSERT INTO "${this.collectionName}" (id, revision, deleted, last_write_time, data)
         VALUES (?, ?, ?, ?, ?)`,
        [
          docId,
          newRev,
          isDeleted ? 1 : 0,
          currentTime,
          JSON.stringify(docToWrite),
        ]
      );
    }

    // Build change event
    let event: RxStorageChangeEvent<RxDocumentData<RxDocType>> | null = null;

    if (previousDoc && isDeleted) {
      // Delete
      event = {
        operation: 'DELETE',
        documentId: docId,
        documentData: docToWrite,
        previousDocumentData: previousDoc as RxDocumentData<RxDocType>,
      };
    } else if (previousDoc) {
      // Update
      event = {
        operation: 'UPDATE',
        documentId: docId,
        documentData: docToWrite,
        previousDocumentData: previousDoc as RxDocumentData<RxDocType>,
      };
    } else {
      // Insert
      event = {
        operation: 'INSERT',
        documentId: docId,
        documentData: docToWrite,
        previousDocumentData: undefined as any,
      };
    }

    return { document: docToWrite, event };
  }

  /**
   * Find documents by their primary keys
   */
  async findDocumentsById(
    ids: string[],
    withDeleted: boolean
  ): Promise<RxDocumentData<RxDocType>[]> {
    if (this._closed) {
      throw newRxError('SC1', {
        collection: this.collectionName,
        database: this.databaseName,
      });
    }

    if (ids.length === 0) {
      return [];
    }

    const placeholders = ids.map(() => '?').join(', ');
    let sql = `SELECT data FROM "${this.collectionName}" WHERE id IN (${placeholders})`;

    if (!withDeleted) {
      sql += ' AND deleted = 0';
    }

    const rows = await this.adapter.query<{ data: string }>(sql, ids);

    return rows.map((row) => JSON.parse(row.data) as RxDocumentData<RxDocType>);
  }

  /**
   * Execute a query against the collection
   */
  async query(
    preparedQuery: PreparedQuery<RxDocType>
  ): Promise<RxStorageQueryResult<RxDocType>> {
    if (this._closed) {
      throw newRxError('SC1', {
        collection: this.collectionName,
        database: this.databaseName,
      });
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
    });

    const { sql, params } = buildSelectQuery(
      this.collectionName,
      translated,
      'data'
    );

    const rows = await this.adapter.query<{ data: string }>(sql, params);
    const documents = rows.map(
      (row) => JSON.parse(row.data) as RxDocumentData<RxDocType>
    );

    return { documents };
  }

  /**
   * Count documents matching a query
   */
  async count(
    preparedQuery: PreparedQuery<RxDocType>
  ): Promise<RxStorageCountResult> {
    if (this._closed) {
      throw newRxError('SC1', {
        collection: this.collectionName,
        database: this.databaseName,
      });
    }

    const { query } = preparedQuery;
    const selector = query.selector || {};

    // Ensure we filter out deleted docs
    const finalSelector = { ...selector, _deleted: { $ne: true } };

    const translated = translateMangoToSQL(finalSelector as any, {});
    const { sql, params } = buildCountQuery(this.collectionName, translated);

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
    return this._changeEventSubject.asObservable();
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
    if (this._closed) {
      throw newRxError('SC1', {
        collection: this.collectionName,
        database: this.databaseName,
      });
    }

    let sql: string;
    let params: unknown[];

    if (checkpoint) {
      // Get documents after the checkpoint
      sql = `
        SELECT data FROM "${this.collectionName}"
        WHERE last_write_time > ?
        OR (last_write_time = ? AND id > ?)
        ORDER BY last_write_time ASC, id ASC
        LIMIT ?
      `;
      params = [checkpoint.lwt, checkpoint.lwt, checkpoint.id, limit];
    } else {
      // Get all documents from the beginning
      sql = `
        SELECT data FROM "${this.collectionName}"
        ORDER BY last_write_time ASC, id ASC
        LIMIT ?
      `;
      params = [limit];
    }

    const rows = await this.adapter.query<{ data: string }>(sql, params);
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
      throw newRxError('SC1', {
        collection: this.collectionName,
        database: this.databaseName,
      });
    }

    const rows = await this.adapter.query<{ data: string; digest: string }>(
      `SELECT data, digest FROM "${this.collectionName}_attachments"
       WHERE doc_id = ? AND attachment_id = ?`,
      [documentId, attachmentId]
    );

    if (rows.length === 0) {
      throw new Error(
        `Attachment not found: ${attachmentId} on document ${documentId} in collection ${this.collectionName}`
      );
    }

    const row = rows[0]!;
    if (row.digest !== digest) {
      throw new Error(
        `Attachment digest mismatch: ${attachmentId} on document ${documentId} in collection ${this.collectionName}`
      );
    }

    return row.data;
  }

  /**
   * Clean up old deleted documents
   */
  async cleanup(minimumDeletedTime: number): Promise<boolean> {
    if (this._closed) {
      return true;
    }

    const cutoffTime = now() - minimumDeletedTime;

    const result = await this.adapter.exec(
      `DELETE FROM "${this.collectionName}"
       WHERE deleted = 1 AND last_write_time < ?`,
      [cutoffTime]
    );

    // Return true if there might be more to clean up
    return result.rowsAffected > 0;
  }

  /**
   * Conflict resolution tasks (for replication)
   */
  conflictResultionTasks(): Observable<RxConflictResultionTask<RxDocType>> {
    // SQLite storage doesn't emit conflict resolution tasks
    // Conflicts are handled during write
    return new Subject<RxConflictResultionTask<RxDocType>>().asObservable();
  }

  /**
   * Resolve a conflict (for replication)
   */
  async resolveConflictResultionTask(
    _taskSolution: RxConflictResultionTaskSolution<RxDocType>
  ): Promise<void> {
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
      throw newRxError('SC1', {
        collection: this.collectionName,
        database: this.databaseName,
      });
    }

    await this.adapter.exec(`DROP TABLE IF EXISTS "${this.collectionName}"`);
    await this.adapter.exec(
      `DROP TABLE IF EXISTS "${this.collectionName}_attachments"`
    );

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
