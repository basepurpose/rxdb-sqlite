/**
 * Real SQLite Adapter for Testing
 *
 * Uses better-sqlite3 for actual SQLite operations in Node.js/Bun.
 * This provides real database behavior for comprehensive testing.
 */

import Database from 'better-sqlite3';
import type {
  SQLiteAdapter,
  SQLiteExecResult,
  SQLiteStorageOptions,
} from '../../src/types/index.js';

export class RealSQLiteAdapter implements SQLiteAdapter {
  readonly name = 'better-sqlite3';

  private _db: Database.Database | null = null;
  private _isOpen = false;
  private _databaseName: string | null = null;
  private _inTransaction = false;

  async open(databaseName: string, options?: SQLiteStorageOptions): Promise<void> {
    if (this._isOpen) {
      throw new Error(`Database already open: ${this._databaseName}`);
    }

    // Use in-memory database for testing (fast and isolated)
    this._db = new Database(':memory:');
    this._databaseName = databaseName;
    this._isOpen = true;

    // Apply PRAGMA settings for optimal performance
    const pragma = options?.pragma ?? {};
    this._db.pragma(`journal_mode = ${pragma.journal_mode ?? 'WAL'}`);
    this._db.pragma(`synchronous = ${pragma.synchronous ?? 'NORMAL'}`);
    this._db.pragma(`cache_size = ${pragma.cache_size ?? -64000}`);
    this._db.pragma(`temp_store = ${pragma.temp_store ?? 'MEMORY'}`);
    this._db.pragma(`foreign_keys = ${pragma.foreign_keys !== false ? 'ON' : 'OFF'}`);

    // Add REGEXP function for regex support
    this._db.function('REGEXP', (pattern: string, value: string) => {
      if (value === null || pattern === null) return 0;
      try {
        const regex = new RegExp(pattern);
        return regex.test(value) ? 1 : 0;
      } catch {
        return 0;
      }
    });
  }

  async exec(sql: string, params: unknown[] = []): Promise<SQLiteExecResult> {
    this.ensureOpen();

    try {
      const stmt = this._db!.prepare(sql);
      const result = stmt.run(...params);

      return {
        rowsAffected: result.changes,
        lastInsertId: Number(result.lastInsertRowid),
      };
    } catch (error: any) {
      throw new Error(`SQL exec error: ${error.message}\nSQL: ${sql}\nParams: ${JSON.stringify(params)}`);
    }
  }

  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    this.ensureOpen();

    try {
      const stmt = this._db!.prepare(sql);
      const rows = stmt.all(...params) as T[];
      return rows;
    } catch (error: any) {
      throw new Error(`SQL query error: ${error.message}\nSQL: ${sql}\nParams: ${JSON.stringify(params)}`);
    }
  }

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    this.ensureOpen();

    if (this._inTransaction) {
      // Nested transaction - just execute (SQLite savepoints could be used but not needed for tests)
      return fn();
    }

    this._inTransaction = true;
    this._db!.exec('BEGIN TRANSACTION');

    try {
      const result = await fn();
      this._db!.exec('COMMIT');
      this._inTransaction = false;
      return result;
    } catch (error) {
      this._db!.exec('ROLLBACK');
      this._inTransaction = false;
      throw error;
    }
  }

  isOpen(): boolean {
    return this._isOpen;
  }

  getDatabaseName(): string | null {
    return this._databaseName;
  }

  supportsRegexp(): boolean {
    // This adapter registers REGEXP function in open()
    return true;
  }

  supportsNestedTransactions(): boolean {
    return false;
  }

  async close(): Promise<void> {
    if (this._db) {
      this._db.close();
      this._db = null;
    }
    this._isOpen = false;
    this._databaseName = null;
  }

  async remove(): Promise<void> {
    // For in-memory database, just close it
    await this.close();
  }

  private ensureOpen(): void {
    if (!this._isOpen || !this._db) {
      throw new Error('Database is not open');
    }
  }

  // ============================================
  // Test Helper Methods
  // ============================================

  /**
   * Get list of all tables in the database
   */
  getTableNames(): string[] {
    if (!this._db) return [];
    const rows = this._db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
    ).all() as Array<{ name: string }>;
    return rows.map((r) => r.name);
  }

  /**
   * Get raw table data for debugging
   */
  getTableData(tableName: string): Record<string, unknown>[] {
    if (!this._db) return [];
    try {
      return this._db.prepare(`SELECT * FROM "${tableName}"`).all() as Record<string, unknown>[];
    } catch {
      return [];
    }
  }

  /**
   * Execute raw SQL for testing (dangerous - use carefully)
   */
  execRaw(sql: string): void {
    this._db?.exec(sql);
  }
}

/**
 * Create a new real SQLite adapter instance
 */
export function createRealSQLiteAdapter(): RealSQLiteAdapter {
  return new RealSQLiteAdapter();
}
