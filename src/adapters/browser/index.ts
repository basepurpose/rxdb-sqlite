/**
 * Browser SQLite Adapter
 *
 * Uses @sqlite.org/sqlite-wasm with OPFS for persistence.
 * Falls back to in-memory storage if OPFS is not available.
 */

import type {
  SQLiteAdapter,
  SQLiteExecResult,
  SQLiteStorageOptions,
} from '../../types/index.js';
import { BaseSQLiteAdapter, PlatformDetection } from '../interface.js';

// The actual SQLite instance type
type Sqlite3 = any;

/**
 * Browser adapter using @sqlite.org/sqlite-wasm
 */
export class BrowserSQLiteAdapter extends BaseSQLiteAdapter {
  readonly name = 'browser-wasm';

  private _sqlite3: Sqlite3 | null = null;
  private _db: any | null = null;
  private _useOPFS = true;
  private _inTransaction = false;

  async open(databaseName: string, options?: SQLiteStorageOptions): Promise<void> {
    this.ensureNotOpen();

    this._databaseName = databaseName;
    this._options = options ?? null;
    this._useOPFS = options?.browser?.useOPFS !== false && PlatformDetection.hasOPFS();

    // Dynamically import sqlite-wasm
    const sqliteWasm = await import('@sqlite.org/sqlite-wasm');
    const sqlite3InitModule = sqliteWasm.default;

    // Initialize SQLite
    this._sqlite3 = await sqlite3InitModule({
      print: options?.debug ? console.log : () => {},
      printErr: console.error,
    });

    const sqlite3 = this._sqlite3;

    // Open database - use OPFS if available, otherwise in-memory
    if (this._useOPFS && sqlite3.oo1.OpfsDb) {
      this.debug('Opening OPFS database:', databaseName);
      try {
        this._db = new sqlite3.oo1.OpfsDb(`/${databaseName}.sqlite3`);
      } catch (err) {
        this.logError('Failed to open OPFS database, falling back to in-memory', err);
        this._db = new sqlite3.oo1.DB(':memory:');
        this._useOPFS = false;
      }
    } else {
      this.debug('Opening in-memory database:', databaseName);
      this._db = new sqlite3.oo1.DB(':memory:');
      this._useOPFS = false;
    }

    // Apply PRAGMA settings
    await this._applyPragmaSettings(options?.pragma);

    this._isOpen = true;
    this.debug('Database opened successfully');
  }

  private async _applyPragmaSettings(pragma?: SQLiteStorageOptions['pragma']): Promise<void> {
    const settings = {
      journal_mode: pragma?.journal_mode ?? 'WAL',
      synchronous: pragma?.synchronous ?? 'NORMAL',
      cache_size: pragma?.cache_size ?? -64000, // 64MB
      temp_store: pragma?.temp_store ?? 'MEMORY',
      foreign_keys: pragma?.foreign_keys ?? true,
    };

    // Note: WAL mode might not work with OPFS, use MEMORY or DELETE instead
    if (this._useOPFS && settings.journal_mode === 'WAL') {
      settings.journal_mode = 'DELETE';
    }

    for (const [key, value] of Object.entries(settings)) {
      const pragmaValue = typeof value === 'boolean' ? (value ? 'ON' : 'OFF') : value;
      this._db.exec(`PRAGMA ${key} = ${pragmaValue}`);
    }

    this.debug('PRAGMA settings applied:', settings);
  }

  async exec(sql: string, params?: unknown[]): Promise<SQLiteExecResult> {
    this.ensureOpen();

    try {
      this.debug('Executing SQL:', sql, params);

      if (params && params.length > 0) {
        this._db.exec({
          sql,
          bind: params,
        });
      } else {
        this._db.exec(sql);
      }

      const rowsAffected = this._db.changes();
      const lastInsertId = this._sqlite3.capi.sqlite3_last_insert_rowid(this._db.pointer);

      return {
        rowsAffected,
        lastInsertId: Number(lastInsertId),
      };
    } catch (err) {
      this.logError('SQL execution error:', err);
      throw err;
    }
  }

  async query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> {
    this.ensureOpen();

    try {
      this.debug('Querying SQL:', sql, params);

      const results: T[] = [];

      this._db.exec({
        sql,
        bind: params,
        rowMode: 'object',
        callback: (row: T) => {
          results.push(row);
        },
      });

      this.debug('Query returned', results.length, 'rows');
      return results;
    } catch (err) {
      this.logError('SQL query error:', err);
      throw err;
    }
  }

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    this.ensureOpen();

    if (this._inTransaction) {
      // Already in a transaction, just execute the function
      return fn();
    }

    this._inTransaction = true;

    try {
      this._db.exec('BEGIN TRANSACTION');
      const result = await fn();
      this._db.exec('COMMIT');
      return result;
    } catch (err) {
      this._db.exec('ROLLBACK');
      throw err;
    } finally {
      this._inTransaction = false;
    }
  }

  async close(): Promise<void> {
    if (!this._isOpen) {
      return;
    }

    this.debug('Closing database');

    try {
      this._db?.close();
    } catch (err) {
      this.logError('Error closing database:', err);
    }

    this._db = null;
    this._sqlite3 = null;
    this._isOpen = false;
  }

  async remove(): Promise<void> {
    const dbName = this._databaseName;

    await this.close();

    // If using OPFS, remove the file
    if (this._useOPFS && PlatformDetection.hasOPFS()) {
      try {
        const root = await navigator.storage.getDirectory();
        await root.removeEntry(`${dbName}.sqlite3`);
        this.debug('Removed OPFS database file');
      } catch (err) {
        // File might not exist, that's okay
        this.debug('Could not remove OPFS file (might not exist):', err);
      }
    }
  }
}

/**
 * Create a new browser adapter instance
 */
export function getBrowserAdapter(_options?: SQLiteStorageOptions): SQLiteAdapter {
  return new BrowserSQLiteAdapter();
}

/**
 * Check if the browser supports this adapter
 */
export function isBrowserAdapterSupported(): boolean {
  return PlatformDetection.isBrowser();
}

/**
 * Check if OPFS persistence is available
 */
export function isOPFSAvailable(): boolean {
  return PlatformDetection.hasOPFS();
}

export default getBrowserAdapter;
