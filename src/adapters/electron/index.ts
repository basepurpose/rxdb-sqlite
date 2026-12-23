/**
 * Electron SQLite Adapter
 *
 * Uses better-sqlite3 in Electron's main process for native SQLite performance.
 * This adapter provides full SQLite functionality in Electron applications.
 *
 * @requires better-sqlite3 (peer dependency)
 *
 * Installation:
 * ```bash
 * npm install better-sqlite3
 * # For TypeScript:
 * npm install -D @types/better-sqlite3
 * ```
 *
 * Usage (Main Process):
 * ```typescript
 * import { getRxStorageSQLite } from '@basepurpose/rxdb-sqlite/electron';
 *
 * const storage = getRxStorageSQLite();
 * ```
 *
 * Note: This adapter is designed for use in Electron's main process.
 * For renderer process usage, consider using the browser adapter with sql.js.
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

// Type definitions for better-sqlite3
interface BetterSqlite3Statement {
  run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
  all(...params: unknown[]): unknown[];
  get(...params: unknown[]): unknown | undefined;
}

interface BetterSqlite3Database {
  prepare(sql: string): BetterSqlite3Statement;
  exec(sql: string): BetterSqlite3Database;
  close(): void;
  pragma(pragma: string): unknown;
  transaction<T>(fn: (...args: unknown[]) => T): (...args: unknown[]) => T;
  inTransaction: boolean;
  function(name: string, fn: (...args: unknown[]) => unknown): void;
}

/**
 * Electron adapter using better-sqlite3
 */
export class ElectronSQLiteAdapter extends BaseSQLiteAdapter {
  readonly name = 'electron-sqlite';

  private _db: BetterSqlite3Database | null = null;
  private _inTransaction = false;
  private _dbPath: string | null = null;

  async open(databaseName: string, options?: SQLiteStorageOptions): Promise<void> {
    this.ensureNotOpen();

    this._databaseName = databaseName;
    this._options = options ?? null;

    // Dynamically import better-sqlite3
    let Database: new (filename: string, options?: { readonly?: boolean }) => BetterSqlite3Database;
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const betterSqlite3Module = 'better-sqlite3';
      const betterSqlite3 = await import(/* @vite-ignore */ betterSqlite3Module);
      Database = betterSqlite3.default || betterSqlite3;
    } catch {
      throw new Error(
        'better-sqlite3 is not installed. Please install it with: npm install better-sqlite3'
      );
    }

    // Determine database path
    let dbPath: string;
    if (options?.electron?.inMemory) {
      dbPath = ':memory:';
    } else if (options?.electron?.path) {
      dbPath = `${options.electron.path}/${databaseName}.db`;
    } else {
      // Try to get Electron's userData path if available
      try {
        // @ts-expect-error - electron is a peer dependency
        const { app } = await import('electron');
        const userDataPath = app.getPath('userData');
        dbPath = `${userDataPath}/${databaseName}.db`;
      } catch {
        // Fallback to current directory if not in Electron
        dbPath = `${databaseName}.db`;
      }
    }

    this._dbPath = dbPath;
    this.debug('Opening Electron database:', dbPath);

    // Open the database
    this._db = new Database(dbPath);

    // Apply PRAGMA settings
    this._applyPragmaSettings(options?.pragma);

    // Register REGEXP function for regex support
    this._registerRegexpFunction();

    this._isOpen = true;
    this.debug('Electron database opened successfully');
  }

  private _applyPragmaSettings(pragma?: SQLiteStorageOptions['pragma']): void {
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

    try {
      this._db.function('REGEXP', (pattern: unknown, text: unknown) => {
        if (typeof pattern !== 'string' || typeof text !== 'string') {
          return 0;
        }
        try {
          const regex = new RegExp(pattern);
          return regex.test(text) ? 1 : 0;
        } catch {
          return 0;
        }
      });
      this.debug('REGEXP function registered');
    } catch (err) {
      this.debug('Could not register REGEXP function:', err);
    }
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

    // Check if we're already in a transaction
    if (this._inTransaction || this._db!.inTransaction) {
      return fn();
    }

    this._inTransaction = true;

    try {
      // Use better-sqlite3's transaction method
      // Note: better-sqlite3 transactions are synchronous, but we wrap for API consistency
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
    const dbPath = this._dbPath;
    const wasInMemory = this._options?.electron?.inMemory;

    // Close first if open
    await this.close();

    // If it was in-memory, nothing to remove
    if (wasInMemory || !dbPath) {
      return;
    }

    // Remove the database file
    try {
      const fs = await import('fs/promises');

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
   * Electron adapter supports REGEXP via better-sqlite3's custom function API
   */
  override supportsRegexp(): boolean {
    return true;
  }
}

/**
 * Create a new Electron adapter instance
 */
export function getElectronAdapter(_options?: SQLiteStorageOptions): SQLiteAdapter {
  return new ElectronSQLiteAdapter();
}

/**
 * Check if Electron adapter is available
 */
export function isElectronAdapterSupported(): boolean {
  // Check for Electron environment
  return (
    typeof process !== 'undefined' &&
    typeof (process as any).versions?.electron !== 'undefined'
  );
}

/**
 * Get an RxStorage that uses this adapter. The recommended way to use the
 * storage in Electron's main process.
 *
 * @example
 * ```typescript
 * import { createRxDatabase } from 'rxdb';
 * import { getRxStorageSQLite } from '@basepurpose/rxdb-sqlite/electron';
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
  return new RxStorageSQLite(getElectronAdapter, options);
}

export default getElectronAdapter;
