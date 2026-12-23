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
 * import { getRxStorageSQLite } from '@basepurpose/rxdb-sqlite';
 * const storage = getRxStorageSQLite({ adapter: getReactNativeAdapter });
 * ```
 */

import type { RxStorage } from 'rxdb';
import type {
  SQLiteAdapter,
  SQLiteExecResult,
  SQLiteStatement,
  SQLiteStorageOptions,
  SQLiteInternals,
  SQLiteInstanceCreationOptions,
} from '../../types/index.js';
import { BaseSQLiteAdapter, wrapAdapterError } from '../interface.js';
import { mergeRows } from '../merge-rows.js';
import { RxStorageSQLite } from '../../rx-storage-sqlite.js';
import { logger } from '../../logger.js';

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
 * Bound parameters per statement: 1000 documents. expo-sqlite brings its own
 * SQLite, which allows 32766.
 */
const MAX_PARAMS = 5000;

/**
 * React Native adapter using expo-sqlite
 */
export class ReactNativeSQLiteAdapter extends BaseSQLiteAdapter {
  readonly name = 'react-native-sqlite';

  private _db: ExpoSQLiteDatabase | null = null;
  private _expoSqlite: ExpoSQLite | null = null;
  /**
   * Track our own transaction depth for nested transaction calls.
   * This is separate from expo-sqlite's internal state.
   */
  private _transactionDepth = 0;
  /**
   * Queue for serializing transaction access.
   * Prevents concurrent transactions which expo-sqlite doesn't support.
   */
  private _transactionQueue: Promise<unknown> = Promise.resolve();
  /**
   * Track pending transaction count for diagnostics
   */
  private _pendingTransactionCount = 0;
  /**
   * Track if a transaction is currently executing
   */
  private _transactionInProgress = false;
  /**
   * One call at a time on the connection.
   *
   * expo-sqlite runs each native call on a thread pool, and one read is
   * several calls (prepare, execute, fetch, finalize). Without this, a DROP
   * TABLE from one collection could land while another collection's read
   * still had its statement open, and SQLite refuses that with "database
   * table is locked" (SQLITE_LOCKED). It happened when an app update
   * migrated several collections at once: RxDB drops the old tables while
   * the other migrations read theirs.
   *
   * Every exec, query, BEGIN, COMMIT, ROLLBACK and close goes through this
   * queue. A transaction holds the transaction queue, not this one, so the
   * statements inside it still run; as before, calls from outside a
   * transaction can run between its statements.
   */
  private _callQueue: Promise<unknown> = Promise.resolve();

  private _serial<T>(fn: (db: ExpoSQLiteDatabase) => Promise<T>): Promise<T> {
    const run = this._callQueue.then(() => {
      // Taken when the call runs: a call queued behind close() fails here.
      if (!this._db) {
        throw new Error(`SQLite database is not open. Call open() first. Adapter: ${this.name}`);
      }
      return fn(this._db);
    });
    this._callQueue = run.catch(() => undefined);
    return run;
  }

  async open(databaseName: string, options?: SQLiteStorageOptions): Promise<void> {
    logger.debug(`[RN] open() START: ${databaseName}`);
    this.ensureNotOpen();

    this._databaseName = databaseName;
    this._options = options ?? null;

    // Dynamically import expo-sqlite
    try {
      logger.debug(`[RN] Importing expo-sqlite...`);
      // @ts-expect-error - expo-sqlite is a peer dependency
      const expoSqlite = await import('expo-sqlite');
      this._expoSqlite = expoSqlite as ExpoSQLite;
      logger.debug(`[RN] expo-sqlite imported`);
    } catch {
      throw new Error(
        'expo-sqlite is not installed. Please install it with: npx expo install expo-sqlite'
      );
    }

    // Determine database name with extension
    const extension = options?.reactNative?.extension ?? '.db';
    const dbName = databaseName.endsWith(extension) ? databaseName : `${databaseName}${extension}`;

    logger.debug(`[RN] Opening database: ${dbName}`);

    // Open the database
    this._db = await this._expoSqlite.openDatabaseAsync(dbName);
    logger.debug(`[RN] Database opened`);

    // Apply PRAGMA settings
    logger.debug(`[RN] Applying PRAGMA settings...`);
    await this._applyPragmaSettings(options?.pragma);
    logger.debug(`[RN] PRAGMA settings applied`);

    this._isOpen = true;
    logger.debug(`[RN] open() DONE`);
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
      await this._serial((db) => db.execAsync(`PRAGMA ${key} = ${pragmaValue}`));
    }

    this.debug('PRAGMA settings applied:', settings);
  }

  async exec(sql: string, params?: unknown[]): Promise<SQLiteExecResult> {
    this.ensureOpen();

    const sqlPreview = sql.length > 80 ? sql.substring(0, 80) + '...' : sql;
    logger.debug(`[RN] exec() START: ${sqlPreview}`);

    try {
      if (params && params.length > 0) {
        const result = await this._serial((db) => db.runAsync(sql, ...params));
        logger.debug(`[RN] exec() DONE: ${result.changes} rows affected`);
        return {
          rowsAffected: result.changes,
          lastInsertId: result.lastInsertRowId,
        };
      } else {
        await this._serial((db) => db.execAsync(sql));
        logger.debug(`[RN] exec() DONE`);
        return {
          rowsAffected: 0,
        };
      }
    } catch (err) {
      logger.error(`[RN] exec() ERROR:`, err);
      throw wrapAdapterError(this.name, 'exec', sql, params, err);
    }
  }

  async query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> {
    this.ensureOpen();

    try {
      this.debug('Querying SQL:', sql, params);

      const rows = await this._serial((db) => db.getAllAsync<T>(sql, ...(params ?? [])));

      this.debug('Query returned', rows.length, 'rows');
      return rows;
    } catch (err) {
      this.logError('SQL query error:', err);
      throw wrapAdapterError(this.name, 'query', sql, params, err);
    }
  }

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    this.ensureOpen();

    // If we're already in a transaction (nested call), just execute the function
    if (this._transactionDepth > 0) {
      this.debug('Nested transaction detected, executing inline');
      return fn();
    }

    this._pendingTransactionCount++;
    this.debug(
      'Transaction queued, pending count:',
      this._pendingTransactionCount,
      'in progress:',
      this._transactionInProgress
    );

    // Serialize transaction access by chaining on the queue
    // This prevents "cannot start a transaction within a transaction" errors
    // when multiple async operations try to start transactions concurrently
    const execute = async (): Promise<T> => {
      this._transactionInProgress = true;
      this._transactionDepth++;
      this.debug('Starting transaction, depth:', this._transactionDepth);

      try {
        await this._rollBackLeftoverTransaction();

        // BEGIN / COMMIT / ROLLBACK as expo-sqlite's withTransactionAsync
        // does, each through the call queue.
        await this._serial((db) => db.execAsync('BEGIN'));
        try {
          const result = await fn();
          // Inside the try: a COMMIT that fails can leave the transaction open,
          // and later writes would then be part of it.
          await this._serial((db) => db.execAsync('COMMIT'));
          return result;
        } catch (err) {
          try {
            await this._serial((db) => db.execAsync('ROLLBACK'));
          } catch {
            // The error that caused the rollback is the one to report
          }
          throw err;
        }
      } finally {
        this._transactionDepth--;
        this._transactionInProgress = false;
        this._pendingTransactionCount--;
        this.debug(
          'Transaction complete, depth:',
          this._transactionDepth,
          'pending:',
          this._pendingTransactionCount
        );
      }
    };

    // Chain this transaction on the queue with timeout detection
    const transactionId = Math.random().toString(36).substring(2, 8);
    const startTime = Date.now();

    // Set up timeout warning (non-blocking)
    const timeoutWarningInterval = setInterval(() => {
      const elapsed = Date.now() - startTime;
      if (elapsed > 5000) {
        logger.warn(
          `[RN] Transaction ${transactionId} has been waiting for ${Math.round(elapsed / 1000)}s. ` +
          `Pending: ${this._pendingTransactionCount}, In Progress: ${this._transactionInProgress}, Depth: ${this._transactionDepth}`
        );
      }
    }, 5000);

    // Create the transaction promise with timeout
    const executeWithCleanup = async (): Promise<T> => {
      try {
        return await execute();
      } finally {
        clearInterval(timeoutWarningInterval);
      }
    };

    // Chain this transaction on the queue
    // Use a new variable to properly capture the result
    const resultPromise = this._transactionQueue.then(
      () => executeWithCleanup(),
      // Even if previous transaction failed, try to execute this one
      () => executeWithCleanup()
    );

    // Update the queue to wait for this transaction
    // Important: we need to catch errors so the queue doesn't get stuck
    this._transactionQueue = resultPromise.catch(() => {
      // Swallow errors in the queue chain - they're propagated via resultPromise
    });

    return resultPromise;
  }

  /**
   * Run write statements atomically, with as few native calls as possible.
   *
   * runAsync is three native calls (prepare, run, finalize), and expo-sqlite
   * has no call that runs several statements with bound parameters. So rows
   * written by the same INSERT go into one statement with many VALUES.
   */
  async executeBatch(statements: SQLiteStatement[]): Promise<void> {
    this.ensureOpen();
    const merged = mergeRows(statements, MAX_PARAMS);
    if (merged.length === 1 && (await this._runAlone(merged[0]!))) return;
    await this.transaction(async () => {
      for (const { sql, params } of merged) {
        try {
          await this._serial((db) => db.runAsync(sql, params));
        } catch (err) {
          logger.error(`[RN] executeBatch() ERROR:`, err);
          throw this._batchError(sql, params, err);
        }
      }
    });
  }

  /** Without the parameters: a merged statement holds up to 1000 documents. */
  private _batchError(sql: string, params: unknown[], err: unknown): Error {
    const summary = `${sql.slice(0, 200)}… (${params.length} parameters)`;
    return wrapAdapterError(this.name, 'executeBatch', summary, undefined, err);
  }

  /**
   * Run one statement without BEGIN and COMMIT: SQLite makes a statement on
   * its own atomic. Returns false, having run nothing, if a transaction is
   * open, since the statement would then be part of it. The check and the
   * statement are one turn in the call queue, so no BEGIN gets between them.
   */
  private async _runAlone({ sql, params }: SQLiteStatement): Promise<boolean> {
    try {
      return await this._serial(async (db) => {
        let open = true;
        try {
          open = await db.isInTransactionAsync();
        } catch {
          // Not available in older expo-sqlite versions
        }
        if (open) return false;
        // As one array: a spread of thousands of arguments can overflow the stack
        await db.runAsync(sql, params);
        return true;
      });
    } catch (err) {
      logger.error(`[RN] executeBatch() ERROR:`, err);
      throw this._batchError(sql, params, err);
    }
  }

  /**
   * Transactions are queued, so one that is open before BEGIN is a leftover
   * whose ROLLBACK failed. Its writes were reported as failed. Running inside
   * it would report new writes as saved while nothing commits them.
   */
  private async _rollBackLeftoverTransaction(): Promise<void> {
    let open: boolean;
    try {
      open = await this._serial((db) => db.isInTransactionAsync());
    } catch {
      // Not available in older expo-sqlite versions. BEGIN fails if one is open.
      return;
    }
    if (!open) return;

    logger.warn('[RN] Rolling back a transaction that was left open');
    await this._serial((db) => db.execAsync('ROLLBACK'));
  }

  /**
   * Get diagnostic information about the transaction queue state.
   * Useful for debugging initialization hangs.
   */
  getTransactionQueueState(): {
    pendingCount: number;
    inProgress: boolean;
    depth: number;
    isOpen: boolean;
  } {
    return {
      pendingCount: this._pendingTransactionCount,
      inProgress: this._transactionInProgress,
      depth: this._transactionDepth,
      isOpen: this._isOpen,
    };
  }

  async close(): Promise<void> {
    if (!this._isOpen || !this._db) {
      return;
    }

    this.debug('Closing database');

    // Wait for any pending transactions to complete before closing
    try {
      await this._transactionQueue;
    } catch {
      // Ignore errors from pending transactions during close
    }

    try {
      // After the calls already queued; calls queued after this find no
      // connection and fail as "not open".
      await this._serial(async (db) => {
        this._db = null;
        await db.closeAsync();
      });
    } catch (err) {
      this.logError('Error closing database:', err);
    }

    this._db = null;
    this._isOpen = false;
    // Reset transaction state
    this._transactionDepth = 0;
    this._transactionQueue = Promise.resolve();
    this._pendingTransactionCount = 0;
    this._transactionInProgress = false;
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
