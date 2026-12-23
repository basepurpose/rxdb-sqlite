/**
 * Browser SQLite Adapter
 *
 * Uses @sqlite.org/sqlite-wasm with OPFS for persistence.
 * Falls back to in-memory storage if OPFS is not available.
 */

import type { RxStorage } from 'rxdb';
import type {
  SQLiteAdapter,
  SQLiteExecResult,
  SQLiteStorageOptions,
  SQLiteInternals,
  SQLiteInstanceCreationOptions,
} from '../../types/index.js';
import { BaseSQLiteAdapter, PlatformDetection, wrapAdapterError } from '../interface.js';
import { RxStorageSQLite } from '../../rx-storage-sqlite.js';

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

    // Register REGEXP function for regex support
    this._registerRegexpFunction();

    this._isOpen = true;
    this.debug('Database opened successfully');
  }

  /**
   * Register REGEXP function for regex pattern matching in SQL
   * Uses sqlite-wasm's createFunction API
   */
  private _registerRegexpFunction(): void {
    if (!this._db || !this._sqlite3) return;

    try {
      // sqlite-wasm uses capi for creating functions
      const capi = this._sqlite3.capi;
      const wasm = this._sqlite3.wasm;

      if (capi && wasm && capi.sqlite3_create_function_v2) {
        capi.sqlite3_create_function_v2(
          this._db.pointer,
          'REGEXP',
          2, // number of arguments
          capi.SQLITE_UTF8 | capi.SQLITE_DETERMINISTIC,
          0, // pApp
          (context: number, _argc: number, argv: number) => {
            try {
              const pattern = capi.sqlite3_value_text(wasm.peekPtr(argv));
              const value = capi.sqlite3_value_text(wasm.peekPtr(argv + wasm.ptrSizeof));

              if (value === null || pattern === null) {
                capi.sqlite3_result_int(context, 0);
                return;
              }

              const regex = new RegExp(pattern);
              capi.sqlite3_result_int(context, regex.test(value) ? 1 : 0);
            } catch {
              capi.sqlite3_result_int(context, 0);
            }
          },
          0, // xStep
          0, // xFinal
          0  // xDestroy
        );
        this.debug('REGEXP function registered via capi');
      } else {
        // Fallback: Try using the oo1 API if available
        this.debug('REGEXP function registration not available - regex queries will use LIKE fallback');
      }
    } catch (err) {
      // Non-fatal - regex queries will fall back to LIKE
      this.debug('Could not register REGEXP function:', err);
    }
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
      throw wrapAdapterError(this.name, 'exec', sql, params, err);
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
      throw wrapAdapterError(this.name, 'query', sql, params, err);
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

/**
 * Get an RxStorage that uses this adapter. The recommended way to use the
 * storage in the browser.
 *
 * @example
 * ```typescript
 * import { createRxDatabase } from 'rxdb';
 * import { getRxStorageSQLite } from '@basepurpose/rxdb-sqlite/browser';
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
  return new RxStorageSQLite(getBrowserAdapter, options);
}

export default getBrowserAdapter;
