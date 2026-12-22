/**
 * SQLite Adapter Interface
 *
 * This file defines the contract that all platform-specific adapters must implement.
 * The interface provides a unified API for SQLite operations across:
 * - Browser (WASM + OPFS)
 * - Capacitor (Native iOS/Android)
 * - Tauri (Native Desktop)
 */

import type { SQLiteAdapter, SQLiteExecResult, SQLiteStorageOptions } from '../types/index.js';

/**
 * Abstract base class for SQLite adapters
 *
 * Platform-specific adapters should extend this class and implement
 * the abstract methods.
 */
export abstract class BaseSQLiteAdapter implements SQLiteAdapter {
  abstract readonly name: string;

  protected _isOpen = false;
  protected _databaseName: string | null = null;
  protected _options: SQLiteStorageOptions | null = null;

  /**
   * Open a database connection
   */
  abstract open(databaseName: string, options?: SQLiteStorageOptions): Promise<void>;

  /**
   * Execute a non-SELECT SQL statement
   */
  abstract exec(sql: string, params?: unknown[]): Promise<SQLiteExecResult>;

  /**
   * Execute a SELECT SQL statement
   */
  abstract query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;

  /**
   * Execute operations within a transaction
   */
  abstract transaction<T>(fn: () => Promise<T>): Promise<T>;

  /**
   * Close the database connection
   */
  abstract close(): Promise<void>;

  /**
   * Remove the database completely
   */
  abstract remove(): Promise<void>;

  /**
   * Check if the database is currently open
   */
  isOpen(): boolean {
    return this._isOpen;
  }

  /**
   * Get the current database name
   */
  getDatabaseName(): string | null {
    return this._databaseName;
  }

  /**
   * Ensure the database is open before operations
   */
  protected ensureOpen(): void {
    if (!this._isOpen) {
      throw new Error(
        `SQLite database is not open. Call open() first. Adapter: ${this.name}`
      );
    }
  }

  /**
   * Ensure the database is not already open
   */
  protected ensureNotOpen(): void {
    if (this._isOpen) {
      throw new Error(
        `SQLite database is already open: ${this._databaseName}. Adapter: ${this.name}`
      );
    }
  }

  /**
   * Log debug messages if debug mode is enabled
   */
  protected debug(message: string, ...args: unknown[]): void {
    if (this._options?.debug) {
      console.log(`[${this.name}] ${message}`, ...args);
    }
  }

  /**
   * Log error messages
   */
  protected logError(message: string, error: unknown): void {
    console.error(`[${this.name}] ${message}`, error);
  }

  /**
   * Whether this adapter supports the REGEXP SQL function
   * Adapters that register a custom REGEXP function should override this
   * @returns true if REGEXP is supported, false otherwise
   */
  supportsRegexp(): boolean {
    return false;
  }

  /**
   * Whether this adapter supports nested transactions (savepoints)
   * @returns true if nested transactions are supported, false otherwise
   */
  supportsNestedTransactions(): boolean {
    return false;
  }
}

/**
 * Validate that an adapter implements all required methods
 */
export function validateAdapter(adapter: SQLiteAdapter): void {
  const requiredMethods = [
    'open',
    'exec',
    'query',
    'transaction',
    'isOpen',
    'close',
    'remove',
  ] as const;

  for (const method of requiredMethods) {
    if (typeof adapter[method] !== 'function') {
      throw new Error(`Adapter '${adapter.name}' is missing required method: ${method}`);
    }
  }
}

/**
 * Platform detection utilities
 */
export const PlatformDetection = {
  /**
   * Check if running in a browser environment
   */
  isBrowser(): boolean {
    return typeof window !== 'undefined' && typeof document !== 'undefined';
  },

  /**
   * Check if running in a Capacitor environment
   */
  isCapacitor(): boolean {
    return (
      this.isBrowser() &&
      typeof (window as any).Capacitor !== 'undefined' &&
      (window as any).Capacitor.isNativePlatform?.() === true
    );
  },

  /**
   * Check if running in a Tauri environment
   */
  isTauri(): boolean {
    return (
      this.isBrowser() &&
      typeof (window as any).__TAURI__ !== 'undefined'
    );
  },

  /**
   * Check if running in Node.js (but not Bun or Electron)
   */
  isNode(): boolean {
    return (
      typeof process !== 'undefined' &&
      process.versions != null &&
      process.versions.node != null &&
      !this.isBun() &&
      !this.isElectron()
    );
  },

  /**
   * Check if running in Bun runtime
   */
  isBun(): boolean {
    return (
      typeof process !== 'undefined' &&
      typeof (process as any).versions?.bun !== 'undefined'
    );
  },

  /**
   * Check if running in Electron
   */
  isElectron(): boolean {
    return (
      typeof process !== 'undefined' &&
      typeof (process as any).versions?.electron !== 'undefined'
    );
  },

  /**
   * Check if running in React Native
   */
  isReactNative(): boolean {
    return (
      typeof navigator !== 'undefined' &&
      typeof (navigator as any).product === 'string' &&
      (navigator as any).product === 'ReactNative'
    );
  },

  /**
   * Check if OPFS is available in the browser
   */
  hasOPFS(): boolean {
    return (
      this.isBrowser() &&
      typeof navigator !== 'undefined' &&
      'storage' in navigator &&
      'getDirectory' in (navigator.storage || {})
    );
  },

  /**
   * Check if SharedArrayBuffer is available
   * Required for best WASM SQLite performance
   */
  hasSharedArrayBuffer(): boolean {
    return typeof SharedArrayBuffer !== 'undefined';
  },

  /**
   * Detect the current platform
   * Order matters: more specific platforms are checked first
   */
  detectPlatform(): Platform {
    // Mobile/native platforms first
    if (this.isCapacitor()) return 'capacitor';
    if (this.isReactNative()) return 'react-native';

    // Desktop platforms
    if (this.isTauri()) return 'tauri';
    if (this.isElectron()) return 'electron';

    // Server-side JS runtimes
    if (this.isBun()) return 'bun';
    if (this.isNode()) return 'node';

    // Browser fallback
    if (this.isBrowser()) return 'browser';

    return 'unknown';
  },
};

/**
 * All supported platforms
 */
export type Platform =
  | 'capacitor'
  | 'tauri'
  | 'browser'
  | 'node'
  | 'bun'
  | 'electron'
  | 'react-native'
  | 'unknown';

/**
 * Wrap an adapter error with context for debugging
 * Provides consistent error format across all adapters
 *
 * @param adapterName - Name of the adapter
 * @param operation - The operation that failed (exec, query, transaction)
 * @param sql - The SQL statement that was executed
 * @param params - The parameters passed to the SQL statement
 * @param error - The original error
 * @returns A new Error with context
 */
export function wrapAdapterError(
  adapterName: string,
  operation: 'exec' | 'query' | 'transaction' | 'executeBatch' | 'open' | 'close' | 'remove',
  sql: string | undefined,
  params: unknown[] | undefined,
  error: unknown
): Error {
  const message = error instanceof Error ? error.message : String(error);
  const sqlInfo = sql ? `\nSQL: ${sql}` : '';
  const paramsInfo = params && params.length > 0 ? `\nParams: ${JSON.stringify(params)}` : '';

  const wrappedError = new Error(
    `[${adapterName}] ${operation} error: ${message}${sqlInfo}${paramsInfo}`
  );

  // Preserve the original error as cause
  (wrappedError as any).cause = error;
  (wrappedError as any).adapterName = adapterName;
  (wrappedError as any).operation = operation;
  (wrappedError as any).sql = sql;
  (wrappedError as any).params = params;

  return wrappedError;
}
