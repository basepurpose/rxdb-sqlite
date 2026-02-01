/**
 * Tauri SQLite Adapter
 *
 * Uses @tauri-apps/plugin-sql for native desktop SQLite access.
 *
 * LIMITATIONS:
 * - REGEXP function is NOT available (Tauri SQL plugin doesn't support custom functions)
 * - Complex regex patterns will fall back to LIKE which may not match all patterns
 * - For regex queries, consider using simpler patterns or application-level filtering
 */

import type {
  SQLiteAdapter,
  SQLiteExecResult,
  SQLiteStorageOptions,
} from '../../types/index.js';
import { BaseSQLiteAdapter, wrapAdapterError } from '../interface.js';

// Type for the Tauri SQL plugin
type TauriDatabase = {
  execute: (sql: string, params?: unknown[]) => Promise<{ rowsAffected: number; lastInsertId: number }>;
  select: <T = unknown[]>(sql: string, params?: unknown[]) => Promise<T[]>;
  close: () => Promise<boolean>;
};

/**
 * Tauri adapter using @tauri-apps/plugin-sql
 */
export class TauriSQLiteAdapter extends BaseSQLiteAdapter {
  readonly name = 'tauri-sqlite';

  private _db: TauriDatabase | null = null;
  private _inTransaction = false;

  async open(databaseName: string, options?: SQLiteStorageOptions): Promise<void> {
    this.ensureNotOpen();

    this._databaseName = databaseName;
    this._options = options ?? null;

    // Import Tauri SQL plugin
    const { default: Database } = await import('@tauri-apps/plugin-sql');

    // Build database path
    let dbPath: string;

    if (options?.tauri?.customPath) {
      dbPath = `sqlite:${options.tauri.customPath}/${databaseName}.db`;
    } else {
      // Use default Tauri app data directory
      dbPath = `sqlite:${databaseName}.db`;
    }

    this.debug('Opening Tauri database:', dbPath);

    // Open the database
    this._db = await Database.load(dbPath) as unknown as TauriDatabase;

    // Apply PRAGMA settings
    await this._applyPragmaSettings(options?.pragma);

    this._isOpen = true;
    this.debug('Tauri database opened successfully');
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
      await this._db.execute(`PRAGMA ${key} = ${pragmaValue}`);
    }

    this.debug('PRAGMA settings applied:', settings);
  }

  async exec(sql: string, params?: unknown[]): Promise<SQLiteExecResult> {
    this.ensureOpen();

    if (!this._db) {
      throw new Error('Database not initialized');
    }

    try {
      this.debug('Executing SQL:', sql, params);

      const result = await this._db.execute(sql, params ?? []);

      return {
        rowsAffected: result.rowsAffected,
        lastInsertId: result.lastInsertId,
      };
    } catch (err) {
      this.logError('SQL execution error:', err);
      throw wrapAdapterError(this.name, 'exec', sql, params, err);
    }
  }

  async query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> {
    this.ensureOpen();

    if (!this._db) {
      throw new Error('Database not initialized');
    }

    try {
      this.debug('Querying SQL:', sql, params);

      const rows = await this._db.select<T>(sql, params ?? []);

      this.debug('Query returned', rows.length, 'rows');
      return rows;
    } catch (err) {
      this.logError('SQL query error:', err);
      throw wrapAdapterError(this.name, 'query', sql, params, err);
    }
  }

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    this.ensureOpen();

    if (!this._db) {
      throw new Error('Database not initialized');
    }

    if (this._inTransaction) {
      // Already in a transaction, just execute the function
      return fn();
    }

    this._inTransaction = true;

    try {
      await this._db.execute('BEGIN TRANSACTION');
      const result = await fn();
      await this._db.execute('COMMIT');
      return result;
    } catch (err) {
      await this._db.execute('ROLLBACK');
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
      await this._db.close();
    } catch (err) {
      this.logError('Error closing database:', err);
    }

    this._db = null;
    this._isOpen = false;
  }

  async remove(): Promise<void> {
    const dbName = this._databaseName;

    // Close first if open
    await this.close();

    if (!dbName) {
      return;
    }

    // Remove the database file using Tauri's fs API
    try {
      const { remove } = await import('@tauri-apps/plugin-fs' as string);
      const { appDataDir } = await import('@tauri-apps/api/path');

      const dataDir = await appDataDir();
      const dbPath = `${dataDir}${dbName}.db`;

      await remove(dbPath);
      this.debug('Removed Tauri database file');

      // Also try to remove WAL and SHM files if they exist
      try {
        await remove(`${dbPath}-wal`);
        await remove(`${dbPath}-shm`);
      } catch {
        // These files might not exist, that's okay
      }
    } catch (err) {
      this.logError('Could not remove database file:', err);
    }
  }
}

/**
 * Create a new Tauri adapter instance
 */
export function getTauriAdapter(_options?: SQLiteStorageOptions): SQLiteAdapter {
  return new TauriSQLiteAdapter();
}

/**
 * Check if Tauri SQL plugin is available
 */
export function isTauriAdapterSupported(): boolean {
  return typeof (window as any).__TAURI__ !== 'undefined';
}

export default getTauriAdapter;
