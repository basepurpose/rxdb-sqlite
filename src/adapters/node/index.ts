/**
 * Node.js SQLite Adapter
 *
 * Uses better-sqlite3 for native SQLite access in Node.js.
 * This adapter provides synchronous SQLite operations wrapped in async interface.
 *
 * Also works with Bun since better-sqlite3 is compatible.
 */

import type { RxStorage } from 'rxdb';
import type {
  SQLiteAdapter,
  SQLiteExecResult,
  SQLiteStorageOptions,
  SQLiteInternals,
  SQLiteInstanceCreationOptions,
} from '../../types/index.js';
import { BaseSQLiteAdapter, wrapAdapterError } from '../interface.js';
import { RxStorageSQLite } from '../../rx-storage-sqlite.js';

// Type for better-sqlite3 Database
type BetterSqlite3Database = {
  pragma(pragma: string): unknown;
  exec(sql: string): void;
  prepare(sql: string): {
    run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
    all(...params: unknown[]): unknown[];
  };
  function(name: string, fn: (...args: any[]) => any): void;
  close(): void;
};

/**
 * Node.js adapter using better-sqlite3
 */
export class NodeSQLiteAdapter extends BaseSQLiteAdapter {
  readonly name = 'node-better-sqlite3';

  private _db: BetterSqlite3Database | null = null;
  private _inTransaction = false;

  async open(databaseName: string, options?: SQLiteStorageOptions): Promise<void> {
    this.ensureNotOpen();

    this._databaseName = databaseName;
    this._options = options ?? null;

    // Dynamically import better-sqlite3
    const Database = (await import('better-sqlite3')).default;

    // Determine database path
    let dbPath: string;
    if (options?.node?.inMemory) {
      dbPath = ':memory:';
    } else if (options?.node?.path) {
      dbPath = `${options.node.path}/${databaseName}.db`;
    } else {
      // Default to current directory
      dbPath = `${databaseName}.db`;
    }

    this.debug('Opening Node.js database:', dbPath);

    // Open the database
    this._db = new Database(dbPath) as unknown as BetterSqlite3Database;

    // Apply PRAGMA settings
    await this._applyPragmaSettings(options?.pragma);

    // Register REGEXP function for regex support
    this._registerRegexpFunction();

    this._isOpen = true;
    this.debug('Node.js database opened successfully');
  }

  private async _applyPragmaSettings(pragma?: SQLiteStorageOptions['pragma']): Promise<void> {
    if (!this._db) return;

    const settings = {
      journal_mode: pragma?.journal_mode ?? 'WAL',
      synchronous: pragma?.synchronous ?? 'NORMAL',
      cache_size: pragma?.cache_size ?? -64000,
      temp_store: pragma?.temp_store ?? 'MEMORY',
      foreign_keys: pragma?.foreign_keys ?? true,
    };

    for (const [key, value] of Object.entries(settings)) {
      const pragmaValue = typeof value === 'boolean' ? (value ? 'ON' : 'OFF') : value;
      this._db.pragma(`${key} = ${pragmaValue}`);
    }

    this.debug('PRAGMA settings applied:', settings);
  }

  /**
   * Register REGEXP function for regex pattern matching in SQL
   */
  private _registerRegexpFunction(): void {
    if (!this._db) return;

    this._db.function('REGEXP', (pattern: string, value: string) => {
      if (value === null || pattern === null) return 0;
      try {
        const regex = new RegExp(pattern);
        return regex.test(value) ? 1 : 0;
      } catch {
        return 0;
      }
    });

    this.debug('REGEXP function registered');
  }

  async exec(sql: string, params?: unknown[]): Promise<SQLiteExecResult> {
    this.ensureOpen();

    try {
      this.debug('Executing SQL:', sql, params);

      if (params && params.length > 0) {
        const stmt = this._db!.prepare(sql);
        const result = stmt.run(...params);

        return {
          rowsAffected: result.changes,
          lastInsertId: Number(result.lastInsertRowid),
        };
      } else {
        this._db!.exec(sql);
        return {
          rowsAffected: 0,
        };
      }
    } catch (err) {
      this.logError('SQL execution error:', err);
      throw wrapAdapterError(this.name, 'exec', sql, params, err);
    }
  }

  async query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> {
    this.ensureOpen();

    try {
      this.debug('Querying SQL:', sql, params);

      const stmt = this._db!.prepare(sql);
      const rows = stmt.all(...(params ?? [])) as T[];

      this.debug('Query returned', rows.length, 'rows');
      return rows;
    } catch (err) {
      this.logError('SQL query error:', err);
      throw wrapAdapterError(this.name, 'query', sql, params, err);
    }
  }

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    this.ensureOpen();

    if (this._inTransaction) {
      // Already in a transaction, just execute the function (savepoint semantics)
      return fn();
    }

    this._inTransaction = true;

    try {
      this._db!.exec('BEGIN TRANSACTION');
      const result = await fn();
      this._db!.exec('COMMIT');
      return result;
    } catch (err) {
      this._db!.exec('ROLLBACK');
      throw err;
    } finally {
      this._inTransaction = false;
    }
  }

  async close(): Promise<void> {
    if (!this._isOpen || !this._db) {
      return;
    }

    this.debug('Closing database');

    try {
      this._db.close();
    } catch (err) {
      this.logError('Error closing database:', err);
    }

    this._db = null;
    this._isOpen = false;
  }

  async remove(): Promise<void> {
    const dbName = this._databaseName;
    const wasInMemory = this._options?.node?.inMemory;
    const customPath = this._options?.node?.path;

    // Close first if open
    await this.close();

    // If it was in-memory, nothing to remove
    if (wasInMemory || !dbName) {
      return;
    }

    // Remove the database file
    try {
      const fs = await import('fs/promises');
      const dbPath = customPath ? `${customPath}/${dbName}.db` : `${dbName}.db`;

      await fs.unlink(dbPath).catch(() => {});
      // Also try to remove WAL and SHM files
      await fs.unlink(`${dbPath}-wal`).catch(() => {});
      await fs.unlink(`${dbPath}-shm`).catch(() => {});

      this.debug('Removed database file');
    } catch (err) {
      this.logError('Could not remove database file:', err);
    }
  }

  /**
   * Node.js adapter supports REGEXP via better-sqlite3's custom function API
   */
  override supportsRegexp(): boolean {
    return true;
  }
}

/**
 * Create a new Node.js adapter instance
 */
export function getNodeAdapter(_options?: SQLiteStorageOptions): SQLiteAdapter {
  return new NodeSQLiteAdapter();
}

/**
 * Check if Node.js adapter is available
 */
export function isNodeAdapterSupported(): boolean {
  return typeof process !== 'undefined' && process.versions?.node != null;
}

/**
 * Get an RxStorage that uses this adapter. The recommended way to use the
 * storage in Node.js.
 *
 * @example
 * ```typescript
 * import { createRxDatabase } from 'rxdb';
 * import { getRxStorageSQLite } from '@basepurpose/rxdb-sqlite/node';
 *
 * const db = await createRxDatabase({
 *   name: 'mydb',
 *   storage: getRxStorageSQLite(),
 * });
 * ```
 */
export function getRxStorageSQLite(
  options: Omit<SQLiteStorageOptions, 'adapter'> = {}
): RxStorage<SQLiteInternals, SQLiteInstanceCreationOptions> {
  return new RxStorageSQLite(getNodeAdapter, options);
}

export default getNodeAdapter;
