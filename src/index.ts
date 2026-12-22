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
  getRxStorageSQLite,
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
  ReactNativeAdapterOptions,
  ElectronAdapterOptions,
  // Adapter
  SQLiteAdapter,
  SQLiteAdapterFactory,
  SQLiteExecResult,
  SQLiteStatement,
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
// Full-Text Search Export
// ============================================

export {
  extractFTSConfig,
  getFTSTableName,
  getCreateFTSTableSQL,
  getCreateFTSTriggerSQL,
  getPopulateFTSSQL,
  translateTextQuery,
  buildFTSSearchQuery,
  getRebuildFTSSQL,
  getDropFTSSQL,
  isFTSSupported,
  buildHighlightQuery,
  buildSnippetQuery,
} from './fts/index.js';

export type {
  FullTextSearchConfig,
  TextSearchQuery,
} from './fts/index.js';

// ============================================
// Index Advisor Export
// ============================================

export {
  analyzeQuery,
  suggestIndexes,
  analyzeIndexCoverage,
  explainQuery,
  getExistingIndexes,
  suggestIndexesFromSchema,
} from './index-advisor/index.js';

export type {
  IndexSuggestion,
  QueryAnalysis,
  IndexCoverage,
} from './index-advisor/index.js';

// ============================================
// Logger Export
// ============================================

export {
  configureLogger,
  getLoggerConfig,
  logger,
  type LogLevel as SQLiteLogLevel,
} from './logger.js';

// ============================================
// Default Export
// ============================================

export { getRxStorageSQLite as default } from './rx-storage-sqlite.js';
