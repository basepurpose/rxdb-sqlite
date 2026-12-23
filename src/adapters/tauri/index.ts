/**
 * Tauri SQLite Adapter
 *
 * Uses @tauri-apps/plugin-sql for native desktop SQLite access.
 *
 * CONNECTION POOL: tauri-plugin-sql opens SQLite as an sqlx pool (up to 10
 * connections by default) and runs each execute/select call on whichever
 * connection is idle. Separate calls are not on one connection, so a
 * transaction cannot be made of several calls (BEGIN, the writes, COMMIT):
 * they spread over the pool. Writes therefore go through executeBatch(), which
 * sends the whole transaction as one call; sqlx runs a multi-statement string
 * on one connection, binding `?` parameters across its statements in order.
 * See issue #1 and tauri-apps/plugins-workspace#886.
 *
 * LIMITATIONS:
 * - REGEXP function is NOT available (Tauri SQL plugin doesn't support custom functions)
 * - Complex regex patterns will fall back to LIKE which may not match all patterns
 * - For regex queries, consider using simpler patterns or application-level filtering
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
import { RxStorageSQLite } from '../../rx-storage-sqlite.js';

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

  /**
   * Run write statements atomically, in one call to the plugin.
   *
   * The call is `BEGIN IMMEDIATE; <statements>; COMMIT`, so it runs on one
   * pooled connection, holds the write lock from its start, and is all or
   * nothing. Statements must use plain `?` parameters (not `?NNN`/`$NNN`),
   * which are bound in order across the whole call.
   *
   * sqlx stops at the first statement that fails and does not end the
   * transaction, leaving it open on a connection this side cannot address.
   * After a failure the adapter therefore rolls back on every pooled
   * connection (see _rollBackOpenTransactions) before reporting the error.
   */
  async executeBatch(statements: SQLiteStatement[]): Promise<void> {
    this.ensureOpen();

    if (!this._db) {
      throw new Error('Database not initialized');
    }
    if (statements.length === 0) return;

    const sql = [
      'BEGIN IMMEDIATE',
      ...statements.map((s) => s.sql.trim().replace(/;+$/, '')),
      'COMMIT',
    ].join(';\n');
    const params = statements.flatMap((s) => s.params);

    for (let attempt = 1; ; attempt++) {
      try {
        this.debug('Executing batch of', statements.length, 'statements');
        await this._db.execute(sql, params);
        return;
      } catch (err) {
        await this._rollBackOpenTransactions();
        // A transaction left open on the connection by an earlier failure:
        // BEGIN failed before anything ran, and it is rolled back now.
        if (attempt === 1 && /within a transaction/i.test(String((err as Error)?.message ?? err))) {
          continue;
        }
        this.logError('SQL batch error:', err);
        throw wrapAdapterError(this.name, 'executeBatch', sql, params, err);
      }
    }
  }

  /**
   * Roll back a transaction a failed batch left open on a pooled connection.
   *
   * A call cannot pick its connection, so ROLLBACK is sent as many times as
   * the pool has connections. sqlx hands out idle connections in turn, so
   * consecutive calls reach each of them. This cannot end a transaction that
   * is still in use: a batch holds its connection for the whole call, so an
   * idle connection's open transaction is always a leftover. ROLLBACK where no
   * transaction is open fails harmlessly ("no transaction is active").
   */
  private async _rollBackOpenTransactions(): Promise<void> {
    const connections = this._options?.tauri?.maxConnections ?? 10;
    for (let i = 0; i < connections; i++) {
      try {
        await this._db?.execute('ROLLBACK');
      } catch {
        // No transaction open on that connection.
      }
    }
  }

  /**
   * Run fn between BEGIN and COMMIT.
   *
   * Not atomic on a pool of more than one connection: each statement is its
   * own plugin call and may run on another connection than BEGIN. The storage
   * writes through executeBatch() instead; this stays for the adapter
   * interface and for a plugin patched to one connection.
   */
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

  /**
   * Close the database and delete its file, with its -wal and -shm files.
   *
   * The file is where tauri-plugin-sql opened it: the plugin joins the path
   * after `sqlite:` onto the app config directory (an absolute path replaces
   * it). Needs @tauri-apps/plugin-fs, with permission to remove that file.
   * A file that does not exist is not an error; any other failure is thrown,
   * since a database that was meant to be erased must not stay silently.
   */
  async remove(): Promise<void> {
    const dbName = this._databaseName;
    const customPath = this._options?.tauri?.customPath;

    // Close first if open
    await this.close();

    if (!dbName) {
      return;
    }

    let fs: typeof import('@tauri-apps/plugin-fs');
    try {
      fs = await import('@tauri-apps/plugin-fs');
    } catch (err) {
      throw wrapAdapterError(
        this.name,
        'remove',
        undefined,
        undefined,
        new Error(`Removing a Tauri database needs @tauri-apps/plugin-fs: ${(err as Error)?.message ?? err}`)
      );
    }
    const { appConfigDir, isAbsolute, join } = await import('@tauri-apps/api/path');

    // Same path as open() gives the plugin.
    const relative = customPath ? `${customPath}/${dbName}.db` : `${dbName}.db`;
    const dbPath = (await isAbsolute(relative)) ? relative : await join(await appConfigDir(), relative);

    const isMissing = (err: unknown) =>
      /os error 2\b|no such file|not found|cannot find/i.test(String((err as Error)?.message ?? err));

    try {
      await fs.remove(dbPath);
    } catch (err) {
      if (!isMissing(err)) {
        this.logError('Could not remove database file:', err);
        throw wrapAdapterError(this.name, 'remove', undefined, undefined, err);
      }
    }
    // The WAL and shared-memory files exist only while, or if, WAL was used.
    for (const suffix of ['-wal', '-shm']) {
      try {
        await fs.remove(`${dbPath}${suffix}`);
      } catch (err) {
        if (!isMissing(err)) {
          throw wrapAdapterError(this.name, 'remove', undefined, undefined, err);
        }
      }
    }
    this.debug('Removed Tauri database file', dbPath);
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

/**
 * Get an RxStorage that uses this adapter. The recommended way to use the
 * storage in Tauri.
 *
 * @example
 * ```typescript
 * import { createRxDatabase } from 'rxdb';
 * import { getRxStorageSQLite } from '@basepurpose/rxdb-sqlite/tauri';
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
  return new RxStorageSQLite(getTauriAdapter, options);
}

export default getTauriAdapter;
