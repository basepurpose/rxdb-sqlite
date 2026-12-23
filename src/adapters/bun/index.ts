/**
 * Bun SQLite Adapter
 *
 * Uses Bun's built-in SQLite support (bun:sqlite).
 * This adapter provides native SQLite performance in Bun runtime.
 *
 * Note: This adapter only works in Bun runtime.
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

// Type for Bun's SQLite Database
type BunDatabase = {
  query(sql: string): {
    run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
    all(...params: unknown[]): unknown[];
  };
  exec(sql: string): void;
  close(): void;
};

/**
 * Bun adapter using bun:sqlite
 */
export class BunSQLiteAdapter extends BaseSQLiteAdapter {
  readonly name = 'bun-sqlite';

  private _db: BunDatabase | null = null;
  private _inTransaction = false;

  async open(databaseName: string, options?: SQLiteStorageOptions): Promise<void> {
    this.ensureNotOpen();

    this._databaseName = databaseName;
    this._options = options ?? null;

    // Dynamically import bun:sqlite
    // @ts-expect-error - bun:sqlite is a Bun-specific module
    const { Database } = await import('bun:sqlite');

    // Determine database path
    let dbPath: string;
    if (options?.bun?.inMemory) {
      dbPath = ':memory:';
    } else if (options?.bun?.path) {
      dbPath = `${options.bun.path}/${databaseName}.db`;
    } else {
      // Default to current directory
      dbPath = `${databaseName}.db`;
    }

    this.debug('Opening Bun database:', dbPath);

    // Open the database
    this._db = new Database(dbPath) as BunDatabase;

    // Apply PRAGMA settings
    await this._applyPragmaSettings(options?.pragma);

    // Register REGEXP function for regex support
    this._registerRegexpFunction();

    this._isOpen = true;
    this.debug('Bun database opened successfully');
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
      this._db.exec(`PRAGMA ${key} = ${pragmaValue}`);
    }

    this.debug('PRAGMA settings applied:', settings);
  }

  /**
   * Register REGEXP function for regex pattern matching in SQL
   * Note: Bun's SQLite doesn't support custom SQL functions,
   * so REGEXP queries will fall back to LIKE patterns
   */
  private _registerRegexpFunction(): void {
    // Bun's SQLite doesn't support custom functions the same way
    // Regex queries will fall back to LIKE patterns
    this.debug('REGEXP function not available in Bun SQLite - using LIKE fallback');
  }

  /**
   * Bun adapter does NOT support REGEXP (no custom function API)
   * Complex regex patterns will throw an error suggesting LIKE alternatives
   */
  override supportsRegexp(): boolean {
    return false;
  }

  async exec(sql: string, params?: unknown[]): Promise<SQLiteExecResult> {
    this.ensureOpen();

    try {
      this.debug('Executing SQL:', sql, params);

      if (params && params.length > 0) {
        const query = this._db!.query(sql);
        const result = query.run(...params);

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

      const query = this._db!.query(sql);
      const rows = query.all(...(params ?? [])) as T[];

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
    const wasInMemory = this._options?.bun?.inMemory;
    const customPath = this._options?.bun?.path;

    // Close first if open
    await this.close();

    // If it was in-memory, nothing to remove
    if (wasInMemory || !dbName) {
      return;
    }

    // Remove the database file using Bun's fs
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
}

/**
 * Create a new Bun adapter instance
 */
export function getBunAdapter(_options?: SQLiteStorageOptions): SQLiteAdapter {
  return new BunSQLiteAdapter();
}

/**
 * Check if Bun adapter is available
 */
export function isBunAdapterSupported(): boolean {
  return typeof (globalThis as any).Bun !== 'undefined';
}

/**
 * Get an RxStorage that uses this adapter. The recommended way to use the
 * storage in Bun.
 *
 * @example
 * ```typescript
 * import { createRxDatabase } from 'rxdb';
 * import { getRxStorageSQLite } from '@basepurpose/rxdb-sqlite/bun';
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
  return new RxStorageSQLite(getBunAdapter, options);
}

export default getBunAdapter;
