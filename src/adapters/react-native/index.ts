/**
 * React Native SQLite Adapter
 *
 * Uses expo-sqlite for React Native and Expo applications.
 * This adapter provides native SQLite performance on iOS and Android.
 *
 * @requires expo-sqlite (peer dependency)
 *
 * Installation:
 * ```bash
 * npx expo install expo-sqlite
 * ```
 *
 * Usage:
 * ```typescript
 * // Simple - use the convenience function
 * import { getRxStorageSQLite } from '@basepurpose/rxdb-sqlite/react-native';
 * const storage = getRxStorageSQLite();
 *
 * // Or with explicit adapter
 * import { getReactNativeAdapter } from '@basepurpose/rxdb-sqlite/react-native';
 * import { getRxStorageSQLiteCommunity } from '@basepurpose/rxdb-sqlite';
 * const storage = getRxStorageSQLiteCommunity({ adapter: getReactNativeAdapter });
 * ```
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

// Type definitions for expo-sqlite
interface ExpoSQLiteDatabase {
  execAsync(sql: string): Promise<void>;
  runAsync(sql: string, ...args: unknown[]): Promise<{ changes: number; lastInsertRowId: number }>;
  getAllAsync<T = Record<string, unknown>>(sql: string, ...args: unknown[]): Promise<T[]>;
  getFirstAsync<T = Record<string, unknown>>(sql: string, ...args: unknown[]): Promise<T | null>;
  closeAsync(): Promise<void>;
  withTransactionAsync<T>(fn: () => Promise<T>): Promise<T>;
  isInTransactionAsync(): Promise<boolean>;
}

interface ExpoSQLite {
  openDatabaseAsync(name: string): Promise<ExpoSQLiteDatabase>;
  deleteDatabaseAsync(name: string): Promise<void>;
}

/**
 * React Native adapter using expo-sqlite
 */
export class ReactNativeSQLiteAdapter extends BaseSQLiteAdapter {
  readonly name = 'react-native-sqlite';

  private _db: ExpoSQLiteDatabase | null = null;
  private _expoSqlite: ExpoSQLite | null = null;
  private _inTransaction = false;

  async open(databaseName: string, options?: SQLiteStorageOptions): Promise<void> {
    this.ensureNotOpen();

    this._databaseName = databaseName;
    this._options = options ?? null;

    // Dynamically import expo-sqlite
    try {
      // @ts-expect-error - expo-sqlite is a peer dependency
      const expoSqlite = await import('expo-sqlite');
      this._expoSqlite = expoSqlite as ExpoSQLite;
    } catch {
      throw new Error(
        'expo-sqlite is not installed. Please install it with: npx expo install expo-sqlite'
      );
    }

    // Determine database name with extension
    const extension = options?.reactNative?.extension ?? '.db';
    const dbName = databaseName.endsWith(extension) ? databaseName : `${databaseName}${extension}`;

    this.debug('Opening React Native database:', dbName);

    // Open the database
    this._db = await this._expoSqlite.openDatabaseAsync(dbName);

    // Apply PRAGMA settings
    await this._applyPragmaSettings(options?.pragma);

    this._isOpen = true;
    this.debug('React Native database opened successfully');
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
      await this._db.execAsync(`PRAGMA ${key} = ${pragmaValue}`);
    }

    this.debug('PRAGMA settings applied:', settings);
  }

  async exec(sql: string, params?: unknown[]): Promise<SQLiteExecResult> {
    this.ensureOpen();

    try {
      this.debug('Executing SQL:', sql, params);

      if (params && params.length > 0) {
        const result = await this._db!.runAsync(sql, ...params);
        return {
          rowsAffected: result.changes,
          lastInsertId: result.lastInsertRowId,
        };
      } else {
        await this._db!.execAsync(sql);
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

      const rows = await this._db!.getAllAsync<T>(sql, ...(params ?? []));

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
    if (this._inTransaction) {
      // Already in a transaction, just execute the function
      return fn();
    }

    this._inTransaction = true;

    try {
      // Use expo-sqlite's withTransactionAsync for proper transaction handling
      const result = await this._db!.withTransactionAsync(async () => {
        return fn();
      });
      return result;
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
      await this._db.closeAsync();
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

    if (!dbName || !this._expoSqlite) {
      return;
    }

    // Determine full database name
    const extension = this._options?.reactNative?.extension ?? '.db';
    const fullDbName = dbName.endsWith(extension) ? dbName : `${dbName}${extension}`;

    try {
      await this._expoSqlite.deleteDatabaseAsync(fullDbName);
      this.debug('Removed database file');
    } catch (err) {
      this.logError('Could not remove database file:', err);
    }
  }

  /**
   * React Native (expo-sqlite) does NOT support custom SQL functions,
   * so REGEXP is not available. Complex regex patterns will throw an error.
   */
  override supportsRegexp(): boolean {
    return false;
  }
}

/**
 * Create a new React Native adapter instance
 */
export function getReactNativeAdapter(_options?: SQLiteStorageOptions): SQLiteAdapter {
  return new ReactNativeSQLiteAdapter();
}

/**
 * Check if React Native adapter is available
 * Note: This is a basic check - full check requires trying to import expo-sqlite
 */
export function isReactNativeAdapterSupported(): boolean {
  // Check for React Native environment indicators
  return (
    typeof navigator !== 'undefined' &&
    typeof (navigator as any).product === 'string' &&
    (navigator as any).product === 'ReactNative'
  );
}

/**
 * Convenience function to get RxStorage pre-configured for React Native.
 *
 * This is the recommended way to use the storage in React Native apps.
 *
 * @example
 * ```typescript
 * import { createRxDatabase } from 'rxdb';
 * import { getRxStorageSQLite } from '@basepurpose/rxdb-sqlite/react-native';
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
  return new RxStorageSQLite(getReactNativeAdapter, options);
}

export default getReactNativeAdapter;
