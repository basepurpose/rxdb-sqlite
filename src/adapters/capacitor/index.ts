/**
 * Capacitor SQLite Adapter
 *
 * Uses @capacitor-community/sqlite for native iOS and Android SQLite access.
 *
 * LIMITATIONS:
 * - REGEXP function is NOT available (Capacitor SQLite doesn't support custom functions)
 * - Complex regex patterns will fall back to LIKE which may not match all patterns
 * - For regex queries, consider using simpler patterns or application-level filtering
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

// Types for @capacitor-community/sqlite
type CapacitorSQLitePlugin = any;

/**
 * Capacitor adapter using @capacitor-community/sqlite
 */
export class CapacitorSQLiteAdapter extends BaseSQLiteAdapter {
  readonly name = 'capacitor-sqlite';

  private _sqlite: CapacitorSQLitePlugin | null = null;
  private _inTransaction = false;

  async open(databaseName: string, options?: SQLiteStorageOptions): Promise<void> {
    this.ensureNotOpen();

    this._databaseName = databaseName;
    this._options = options ?? null;

    // Import Capacitor SQLite
    const { CapacitorSQLite } = await import('@capacitor-community/sqlite');
    this._sqlite = CapacitorSQLite;

    // Create connection
    const encrypted = options?.capacitor?.encryption?.enabled ?? false;
    const mode = encrypted ? 'encryption' : 'no-encryption';

    await this._sqlite.createConnection({
      database: databaseName,
      encrypted,
      mode,
      version: 1,
      readonly: false,
    });

    // Open the database
    await this._sqlite.open({ database: databaseName, readonly: false });

    // Apply PRAGMA settings
    await this._applyPragmaSettings(options?.pragma);

    this._isOpen = true;
    this.debug('Capacitor database opened successfully');
  }

  private async _applyPragmaSettings(pragma?: SQLiteStorageOptions['pragma']): Promise<void> {
    if (!this._sqlite || !this._databaseName) return;

    const settings = {
      journal_mode: pragma?.journal_mode ?? 'WAL',
      synchronous: pragma?.synchronous ?? 'NORMAL',
      cache_size: pragma?.cache_size ?? -64000,
      temp_store: pragma?.temp_store ?? 'MEMORY',
      foreign_keys: pragma?.foreign_keys ?? true,
    };

    for (const [key, value] of Object.entries(settings)) {
      const pragmaValue = typeof value === 'boolean' ? (value ? 'ON' : 'OFF') : value;
      await this._sqlite.execute({
        database: this._databaseName,
        statements: `PRAGMA ${key} = ${pragmaValue};`,
        transaction: false,
      });
    }

    this.debug('PRAGMA settings applied:', settings);
  }

  async exec(sql: string, params?: unknown[]): Promise<SQLiteExecResult> {
    this.ensureOpen();

    if (!this._sqlite || !this._databaseName) {
      throw new Error('Database not initialized');
    }

    try {
      this.debug('Executing SQL:', sql, params);

      let result;

      if (params && params.length > 0) {
        // Use run for parameterized queries
        result = await this._sqlite.run({
          database: this._databaseName,
          statement: sql,
          values: params as any[],
          transaction: false,
        });
      } else {
        // Use execute for simple statements
        result = await this._sqlite.execute({
          database: this._databaseName,
          statements: sql,
          transaction: false,
        });
      }

      const execResult: SQLiteExecResult = {
        rowsAffected: result.changes?.changes ?? 0,
      };
      if (result.changes?.lastId !== undefined) {
        execResult.lastInsertId = result.changes.lastId;
      }
      return execResult;
    } catch (err) {
      this.logError('SQL execution error:', err);
      throw wrapAdapterError(this.name, 'exec', sql, params, err);
    }
  }

  async query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> {
    this.ensureOpen();

    if (!this._sqlite || !this._databaseName) {
      throw new Error('Database not initialized');
    }

    try {
      this.debug('Querying SQL:', sql, params);

      const result = await this._sqlite.query({
        database: this._databaseName,
        statement: sql,
        values: params as any[] ?? [],
      });

      const rows = result.values ?? [];
      this.debug('Query returned', rows.length, 'rows');

      return rows as T[];
    } catch (err) {
      this.logError('SQL query error:', err);
      throw wrapAdapterError(this.name, 'query', sql, params, err);
    }
  }

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    this.ensureOpen();

    if (!this._sqlite || !this._databaseName) {
      throw new Error('Database not initialized');
    }

    if (this._inTransaction) {
      // Already in a transaction, just execute the function
      return fn();
    }

    this._inTransaction = true;

    try {
      await this._sqlite.execute({
        database: this._databaseName,
        statements: 'BEGIN TRANSACTION;',
        transaction: false,
      });

      const result = await fn();

      await this._sqlite.execute({
        database: this._databaseName,
        statements: 'COMMIT;',
        transaction: false,
      });

      return result;
    } catch (err) {
      await this._sqlite.execute({
        database: this._databaseName,
        statements: 'ROLLBACK;',
        transaction: false,
      });
      throw err;
    } finally {
      this._inTransaction = false;
    }
  }

  async close(): Promise<void> {
    if (!this._isOpen || !this._sqlite || !this._databaseName) {
      return;
    }

    this.debug('Closing database');

    try {
      // Close the database
      await this._sqlite.close({ database: this._databaseName, readonly: false });

      // Close the connection
      await this._sqlite.closeConnection({ database: this._databaseName, readonly: false });
    } catch (err) {
      this.logError('Error closing database:', err);
    }

    this._sqlite = null;
    this._isOpen = false;
  }

  async remove(): Promise<void> {
    const dbName = this._databaseName;

    if (!dbName) {
      return;
    }

    // Close first if open
    if (this._isOpen) {
      await this.close();
    }

    // Re-import to delete
    const { CapacitorSQLite } = await import('@capacitor-community/sqlite');

    try {
      // Check if database exists
      const { result: exists } = await CapacitorSQLite.isDatabase({ database: dbName });

      if (exists) {
        await CapacitorSQLite.deleteDatabase({ database: dbName, readonly: false });
        this.debug('Removed Capacitor database');
      }
    } catch (err) {
      this.logError('Could not remove database:', err);
    }
  }
}

/**
 * Create a new Capacitor adapter instance
 */
export function getCapacitorAdapter(_options?: SQLiteStorageOptions): SQLiteAdapter {
  return new CapacitorSQLiteAdapter();
}

/**
 * Check if Capacitor SQLite is available
 */
export async function isCapacitorAdapterSupported(): Promise<boolean> {
  try {
    await import('@capacitor-community/sqlite');
    return true;
  } catch {
    return false;
  }
}

/**
 * Get an RxStorage that uses this adapter. The recommended way to use the
 * storage in Capacitor.
 *
 * @example
 * ```typescript
 * import { createRxDatabase } from 'rxdb';
 * import { getRxStorageSQLite } from '@basepurpose/rxdb-sqlite/capacitor';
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
  return new RxStorageSQLite(getCapacitorAdapter, options);
}

export default getCapacitorAdapter;
