/**
 * Type definitions for rxdb-storage-sqlite
 *
 * This module contains all TypeScript type definitions used throughout
 * the storage implementation.
 */

import type {
  RxStorage,
  RxStorageInstance,
  RxStorageInstanceCreationParams,
  RxDocumentData,
  EventBulk,
  RxStorageChangeEvent,
  RxStorageDefaultCheckpoint,
} from 'rxdb';

// ============================================
// Configuration Types
// ============================================

/**
 * SQLite PRAGMA settings for performance tuning
 */
export interface SQLitePragmaSettings {
  /**
   * Journal mode for transaction safety
   * WAL is recommended for better concurrency
   * @default 'WAL'
   */
  journal_mode?: 'DELETE' | 'TRUNCATE' | 'PERSIST' | 'MEMORY' | 'WAL' | 'OFF';

  /**
   * Synchronous mode for durability
   * NORMAL is a good balance between safety and speed
   * @default 'NORMAL'
   */
  synchronous?: 'OFF' | 'NORMAL' | 'FULL' | 'EXTRA';

  /**
   * Cache size in pages (negative = KB)
   * -64000 = 64MB cache
   * @default -64000
   */
  cache_size?: number;

  /**
   * Where to store temporary tables
   * MEMORY is faster but uses more RAM
   * @default 'MEMORY'
   */
  temp_store?: 'DEFAULT' | 'FILE' | 'MEMORY';

  /**
   * Enable foreign key constraints
   * @default true
   */
  foreign_keys?: boolean;
}

/**
 * Browser-specific configuration options
 */
export interface BrowserAdapterOptions {
  /**
   * Use Origin Private File System for persistence
   * Falls back to in-memory if OPFS is unavailable
   * @default true
   */
  useOPFS?: boolean;

  /**
   * Custom path to SQLite WASM file
   * If not provided, will be auto-detected from node_modules
   */
  wasmPath?: string;

  /**
   * Name of the Web Worker file for SQLite operations
   * Required for OPFS mode
   */
  workerPath?: string;
}

/**
 * Capacitor-specific configuration options
 */
export interface CapacitorAdapterOptions {
  /**
   * Database encryption settings
   */
  encryption?: {
    /**
     * Enable encryption
     * @default false
     */
    enabled: boolean;

    /**
     * Encryption password
     * Required if encryption is enabled
     */
    password: string;
  };

  /**
   * iOS-specific settings
   */
  ios?: {
    /**
     * Location for database storage
     * @default 'default'
     */
    location?: 'default' | 'Library' | 'Documents';
  };

  /**
   * Android-specific settings
   */
  android?: {
    /**
     * Location for database storage
     * @default 'default'
     */
    location?: 'default';
  };
}

/**
 * Tauri-specific configuration options
 */
export interface TauriAdapterOptions {
  /**
   * Custom database directory path
   * If not provided, uses Tauri's app data directory
   */
  customPath?: string;

  /**
   * The most connections tauri-plugin-sql's pool opens for this database.
   * The stock plugin uses sqlx's default, 10. A write that fails part way can
   * leave its transaction open on one pooled connection; the adapter then rolls
   * back on up to this many connections. Set it if you patched the plugin's pool.
   * @default 10
   */
  maxConnections?: number;
}

/**
 * Node.js-specific configuration options
 */
export interface NodeAdapterOptions {
  /**
   * Use in-memory database (data is not persisted)
   * @default false
   */
  inMemory?: boolean;

  /**
   * Custom directory path for database files
   * If not provided, uses current working directory
   */
  path?: string;
}

/**
 * Bun-specific configuration options
 */
export interface BunAdapterOptions {
  /**
   * Use in-memory database (data is not persisted)
   * @default false
   */
  inMemory?: boolean;

  /**
   * Custom directory path for database files
   * If not provided, uses current working directory
   */
  path?: string;
}

/**
 * React Native-specific configuration options (expo-sqlite)
 */
export interface ReactNativeAdapterOptions {
  /**
   * Use in-memory database (data is not persisted)
   * @default false
   */
  inMemory?: boolean;

  /**
   * Database file extension
   * @default '.db'
   */
  extension?: string;
}

/**
 * Electron-specific configuration options
 */
export interface ElectronAdapterOptions {
  /**
   * Use in-memory database (data is not persisted)
   * @default false
   */
  inMemory?: boolean;

  /**
   * Custom directory path for database files
   * If not provided, uses Electron's app.getPath('userData')
   */
  path?: string;

  /**
   * Use better-sqlite3 in main process
   * If false, uses sql.js in renderer process
   * @default true
   */
  useMainProcess?: boolean;
}

/**
 * Main configuration for SQLite storage
 */
export interface SQLiteStorageOptions {
  /**
   * Enable debug logging
   * @default false
   */
  debug?: boolean;

  /**
   * SQLite PRAGMA settings
   */
  pragma?: SQLitePragmaSettings;

  /**
   * Browser-specific options
   */
  browser?: BrowserAdapterOptions;

  /**
   * Capacitor-specific options
   */
  capacitor?: CapacitorAdapterOptions;

  /**
   * Tauri-specific options
   */
  tauri?: TauriAdapterOptions;

  /**
   * Node.js-specific options
   */
  node?: NodeAdapterOptions;

  /**
   * Bun-specific options
   */
  bun?: BunAdapterOptions;

  /**
   * React Native-specific options (expo-sqlite)
   */
  reactNative?: ReactNativeAdapterOptions;

  /**
   * Electron-specific options
   */
  electron?: ElectronAdapterOptions;
}

// ============================================
// Adapter Interface Types
// ============================================

/**
 * Result of an execute (non-SELECT) query
 */
export interface SQLiteExecResult {
  /**
   * Number of rows affected
   */
  rowsAffected: number;

  /**
   * Last inserted row ID (for INSERT statements)
   */
  lastInsertId?: number;
}

/**
 * Unified interface for all SQLite implementations
 *
 * Each platform adapter (Browser, Capacitor, Tauri) implements this interface
 * to provide a consistent API for the storage layer.
 */
/**
 * One SQL statement with its parameters.
 */
export interface SQLiteStatement {
  sql: string;
  params: unknown[];
}

export interface SQLiteAdapter {
  /**
   * Adapter name for debugging
   */
  readonly name: string;

  /**
   * Open a database connection
   *
   * @param databaseName - Name of the database
   * @param options - Platform-specific options
   */
  open(databaseName: string, options?: SQLiteStorageOptions): Promise<void>;

  /**
   * Execute a non-SELECT SQL statement
   *
   * @param sql - SQL statement with ? placeholders
   * @param params - Parameters to bind
   * @returns Execution result with rows affected
   */
  exec(sql: string, params?: unknown[]): Promise<SQLiteExecResult>;

  /**
   * Execute a SELECT SQL statement
   *
   * @param sql - SQL SELECT statement with ? placeholders
   * @param params - Parameters to bind
   * @returns Array of result rows
   */
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;

  /**
   * Execute multiple statements within a transaction
   *
   * @param fn - Function containing transaction operations
   * @returns Result of the transaction function
   */
  transaction<T>(fn: () => Promise<T>): Promise<T>;

  /**
   * Run write statements atomically: all of them, or none.
   *
   * Optional. bulkWrite uses it when present and otherwise runs the statements
   * one by one inside transaction(). An adapter whose driver cannot keep a
   * transaction's statements on one connection (tauri-plugin-sql runs each call
   * on any connection of a pool) implements it to send the whole transaction in
   * one call.
   */
  executeBatch?(statements: SQLiteStatement[]): Promise<void>;

  /**
   * Check if the database is currently open
   */
  isOpen(): boolean;

  /**
   * Close the database connection
   */
  close(): Promise<void>;

  /**
   * Remove the database completely
   */
  remove(): Promise<void>;

  /**
   * Whether this adapter supports the REGEXP SQL function
   * Adapters that register a custom REGEXP function return true
   * @returns true if REGEXP is supported, false otherwise
   */
  supportsRegexp(): boolean;

  /**
   * Whether this adapter supports nested transactions (savepoints)
   * @returns true if nested transactions are supported
   */
  supportsNestedTransactions(): boolean;
}

/**
 * Factory function type for creating adapters
 */
export type SQLiteAdapterFactory = (options?: SQLiteStorageOptions) => SQLiteAdapter;

// ============================================
// Storage Internal Types
// ============================================

/**
 * Internal state for SQLite storage instance
 */
export interface SQLiteInternals {
  /**
   * The SQLite adapter being used
   */
  adapter: SQLiteAdapter;

  /**
   * Database name
   */
  databaseName: string;

  /**
   * Collection/table name
   */
  collectionName: string;

  /**
   * Whether the instance has been closed
   */
  closed: boolean;
}

/**
 * Options passed to storage instance creation
 */
export interface SQLiteInstanceCreationOptions {
  /**
   * The adapter factory to use
   */
  adapterFactory: SQLiteAdapterFactory;

  /**
   * Storage configuration
   */
  storageOptions: SQLiteStorageOptions;
}

// ============================================
// RxDB Storage Types (Re-exports with context)
// ============================================

/**
 * The RxStorage factory type for SQLite
 */
export type RxStorageSQLite = RxStorage<SQLiteInternals, SQLiteInstanceCreationOptions>;

/**
 * The RxStorageInstance type for SQLite
 */
export type RxStorageInstanceSQLite<RxDocType> = RxStorageInstance<
  RxDocType,
  SQLiteInternals,
  SQLiteInstanceCreationOptions,
  RxStorageDefaultCheckpoint
>;

/**
 * Creation parameters for SQLite storage instance
 */
export type SQLiteStorageInstanceCreationParams<RxDocType> = RxStorageInstanceCreationParams<
  RxDocType,
  SQLiteInstanceCreationOptions
>;

// ============================================
// Query Translation Types
// ============================================

/**
 * Translated SQL query
 */
export interface TranslatedQuery {
  /**
   * SQL WHERE clause (without WHERE keyword)
   */
  whereClause: string;

  /**
   * SQL ORDER BY clause (without ORDER BY keyword)
   */
  orderByClause: string;

  /**
   * Parameters for the WHERE clause
   */
  params: unknown[];

  /**
   * LIMIT value
   */
  limit?: number;

  /**
   * OFFSET value
   */
  offset?: number;
}

/**
 * Supported Mango query operators
 */
export type MangoOperator =
  | '$eq'
  | '$ne'
  | '$gt'
  | '$gte'
  | '$lt'
  | '$lte'
  | '$in'
  | '$nin'
  | '$and'
  | '$or'
  | '$not'
  | '$nor'
  | '$exists'
  | '$type'
  | '$regex'
  | '$elemMatch'
  | '$size'
  | '$all'
  | '$text';

// ============================================
// Change Event Types
// ============================================

/**
 * Change event emitted by the storage
 */
export type SQLiteChangeEvent<RxDocType> = RxStorageChangeEvent<RxDocumentData<RxDocType>>;

/**
 * Bulk of change events
 */
export type SQLiteEventBulk<RxDocType> = EventBulk<
  SQLiteChangeEvent<RxDocType>,
  RxStorageDefaultCheckpoint
>;

// ============================================
// Utility Types
// ============================================

/**
 * Document data as stored in SQLite (JSON string)
 */
export interface SQLiteStoredDocument {
  id: string;
  revision: string;
  deleted: number; // SQLite boolean: 0 or 1
  last_write_time: number;
  data: string; // JSON string of the full document
}

/**
 * Log levels for debug output
 */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/**
 * Logger interface for debug output
 */
export interface Logger {
  debug(message: string, ...args: unknown[]): void;
  info(message: string, ...args: unknown[]): void;
  warn(message: string, ...args: unknown[]): void;
  error(message: string, ...args: unknown[]): void;
}
