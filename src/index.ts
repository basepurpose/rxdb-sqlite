/**
 * @basepurpose/rxdb-sqlite
 *
 * A free, open-source, cross-platform SQLite storage adapter for RxDB.
 *
 * @packageDocumentation
 */

// ============================================
// Main Storage Export
// ============================================

export {
  getRxStorageSQLiteCommunity,
  RxStorageSQLite,
  closeAllSQLiteConnections,
  isDatabaseOpen,
} from './rx-storage-sqlite.js';

// ============================================
// Storage Instance Export
// ============================================

export {
  RxStorageInstanceSQLite,
  createSQLiteStorageInstance,
} from './rx-storage-instance-sqlite.js';

// ============================================
// Query Translation Export
// ============================================

export {
  translateMangoToSQL,
  buildSelectQuery,
  buildCountQuery,
  type TranslateOptions,
} from './mango-to-sql/index.js';

// ============================================
// Type Exports
// ============================================

export type {
  // Configuration
  SQLiteStorageOptions,
  SQLitePragmaSettings,
  BrowserAdapterOptions,
  CapacitorAdapterOptions,
  TauriAdapterOptions,
  NodeAdapterOptions,
  BunAdapterOptions,
  // Adapter
  SQLiteAdapter,
  SQLiteAdapterFactory,
  SQLiteExecResult,
  // Storage
  SQLiteInternals,
  SQLiteInstanceCreationOptions,
  RxStorageSQLite as RxStorageSQLiteType,
  RxStorageInstanceSQLite as RxStorageInstanceSQLiteType,
  SQLiteStorageInstanceCreationParams,
  // Query
  TranslatedQuery,
  MangoOperator,
  // Events
  SQLiteChangeEvent,
  SQLiteEventBulk,
  // Utilities
  SQLiteStoredDocument,
  Logger,
  LogLevel,
} from './types/index.js';

// ============================================
// Adapter Utilities Export
// ============================================

export {
  BaseSQLiteAdapter,
  validateAdapter,
  PlatformDetection,
  type Platform,
} from './adapters/interface.js';

// ============================================
// Validation Utilities Export
// ============================================

export {
  ValidationError,
  validateDatabaseName,
  validateCollectionName,
  validateDocumentId,
  validateSchema,
  validateNonEmptyString,
  validatePositiveInteger,
  validateLimit,
  validateCheckpoint,
  sanitizeIdentifier,
} from './validation.js';

// ============================================
// Default Export
// ============================================

export { getRxStorageSQLiteCommunity as default } from './rx-storage-sqlite.js';
