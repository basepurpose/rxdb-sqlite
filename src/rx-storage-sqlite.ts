/**
 * RxStorageSQLite
 *
 * The main RxStorage factory for SQLite.
 * This creates and manages storage instances for RxDB collections.
 *
 * IMPORTANT: This main entry point does NOT include any platform-specific adapters.
 * You must either:
 * 1. Pass an adapter explicitly via the `adapter` option
 * 2. Use a platform-specific entry point like `@basepurpose/rxdb-sqlite/react-native`
 *
 * This design ensures bundlers (especially Metro for React Native) don't include
 * unused platform adapters in your bundle.
 */

import type {
  RxStorage,
  RxStorageInstanceCreationParams,
} from 'rxdb';
import { RXDB_VERSION } from 'rxdb/plugins/core';

import type {
  SQLiteStorageOptions,
  SQLiteInternals,
  SQLiteInstanceCreationOptions,
  SQLiteAdapter,
  SQLiteAdapterFactory,
} from './types/index.js';
import {
  RxStorageInstanceSQLite,
  createSQLiteStorageInstance,
} from './rx-storage-instance-sqlite.js';
import { logger } from './logger.js';

/**
 * Shared database connections per database name
 */
const DATABASE_CONNECTIONS = new Map<string, SQLiteAdapter>();

/**
 * Instance count per database (for cleanup tracking)
 */
const DATABASE_INSTANCE_COUNT = new Map<string, number>();

/**
 * RxStorage implementation for SQLite
 */
export class RxStorageSQLite
  implements RxStorage<SQLiteInternals, SQLiteInstanceCreationOptions>
{
  public readonly name = 'sqlite';
  public readonly rxdbVersion = RXDB_VERSION;

  constructor(
    private readonly adapterFactory: SQLiteAdapterFactory,
    private readonly options: SQLiteStorageOptions = {}
  ) {}

  /**
   * Create a new storage instance for a collection
   */
  async createStorageInstance<RxDocType>(
    params: RxStorageInstanceCreationParams<RxDocType, SQLiteInstanceCreationOptions>
  ): Promise<RxStorageInstanceSQLite<RxDocType>> {
    const { databaseName, collectionName, schema } = params;

    logger.debug(`createStorageInstance START: ${collectionName} v${schema.version} in ${databaseName}`);

    // Get or create database connection
    let adapter = DATABASE_CONNECTIONS.get(databaseName);

    if (!adapter) {
      logger.debug(`Creating new adapter for ${databaseName}`);
      adapter = this.adapterFactory(this.options);
      logger.debug(`Opening database ${databaseName}...`);
      await adapter.open(databaseName, this.options);
      logger.debug(`Database opened successfully`);

      // List all tables for debugging
      try {
        const tables = await adapter.query<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
          []
        );
        logger.debug(`Existing tables:`, tables.map(t => t.name));

        // Dump _rxdb_internal-0 contents for debugging migration issues
        if (tables.some(t => t.name === '_rxdb_internal-0')) {
          const internalDocs = await adapter.query<{ id: string; data: string }>(
            'SELECT id, data FROM "_rxdb_internal-0"',
            []
          );
          logger.debug(`_rxdb_internal-0 contents (${internalDocs.length} docs):`);
          for (const doc of internalDocs) {
            logger.debug(`  - ${doc.id}`);
          }
        }
      } catch (e) {
        logger.debug(`Could not list tables:`, e);
      }

      DATABASE_CONNECTIONS.set(databaseName, adapter);
      DATABASE_INSTANCE_COUNT.set(databaseName, 0);
    } else {
      logger.debug(`Reusing existing adapter for ${databaseName}`);
    }

    // Increment instance count
    const currentCount = DATABASE_INSTANCE_COUNT.get(databaseName) ?? 0;
    DATABASE_INSTANCE_COUNT.set(databaseName, currentCount + 1);

    // Create the storage instance
    logger.debug(`Creating storage instance for ${collectionName}...`);
    const instance = await createSQLiteStorageInstance<RxDocType>(
      this,
      params,
      adapter
    );
    logger.debug(`Storage instance created for ${collectionName}`);

    // Set up cleanup on close with proper error handling
    const originalClose = instance.close.bind(instance);
    instance.close = async () => {
      let closeError: Error | undefined;

      // Try to close the instance first
      try {
        await originalClose();
      } catch (err) {
        closeError = err as Error;
      }

      // Always perform cleanup, even if close() failed
      const count = DATABASE_INSTANCE_COUNT.get(databaseName) ?? 1;
      const newCount = count - 1;

      if (newCount <= 0) {
        // Last instance closed - close the database connection
        DATABASE_INSTANCE_COUNT.delete(databaseName);
        DATABASE_CONNECTIONS.delete(databaseName);

        // Try to close the adapter, but don't throw if it fails
        try {
          await adapter!.close();
        } catch (adapterErr) {
          // Log but don't throw - cleanup is best effort
          logger.error('Error closing adapter:', adapterErr);
        }
      } else {
        DATABASE_INSTANCE_COUNT.set(databaseName, newCount);
      }

      // Re-throw the original error if close() failed
      if (closeError) {
        throw closeError;
      }
    };

    return instance;
  }
}

/**
 * Create an RxStorage instance for SQLite
 *
 * IMPORTANT: You must provide an adapter. Use platform-specific imports:
 *
 * @example React Native
 * ```typescript
 * import { getRxStorageSQLite } from '@basepurpose/rxdb-sqlite/react-native';
 * const storage = getRxStorageSQLite();
 * ```
 *
 * @example Browser
 * ```typescript
 * import { getRxStorageSQLite } from '@basepurpose/rxdb-sqlite/browser';
 * const storage = getRxStorageSQLite();
 * ```
 *
 * @example With explicit adapter
 * ```typescript
 * import { getRxStorageSQLiteCommunity } from '@basepurpose/rxdb-sqlite';
 * import { getReactNativeAdapter } from '@basepurpose/rxdb-sqlite/react-native';
 *
 * const storage = getRxStorageSQLiteCommunity({
 *   adapter: getReactNativeAdapter,
 * });
 * ```
 */
export function getRxStorageSQLiteCommunity(
  options: SQLiteStorageOptions & {
    /**
     * Adapter factory function. REQUIRED.
     * Import from a platform-specific entry point like:
     * - `@basepurpose/rxdb-sqlite/react-native`
     * - `@basepurpose/rxdb-sqlite/browser`
     * - `@basepurpose/rxdb-sqlite/node`
     * etc.
     */
    adapter: SQLiteAdapterFactory;
  }
): RxStorage<SQLiteInternals, SQLiteInstanceCreationOptions> {
  const { adapter, ...storageOptions } = options;

  if (!adapter) {
    throw new Error(
      '[SQLITE_NO_ADAPTER] You must provide an adapter. ' +
      'Either use a platform-specific import like `@basepurpose/rxdb-sqlite/react-native`, ' +
      'or pass an adapter explicitly via the `adapter` option. ' +
      'See documentation for examples.'
    );
  }

  return new RxStorageSQLite(adapter, storageOptions);
}

/**
 * Helper to manually close all database connections
 * Useful for testing or when you need to ensure clean shutdown
 */
export async function closeAllSQLiteConnections(): Promise<void> {
  const closePromises: Promise<void>[] = [];

  for (const [, adapter] of DATABASE_CONNECTIONS) {
    closePromises.push(adapter.close());
  }

  await Promise.all(closePromises);

  DATABASE_CONNECTIONS.clear();
  DATABASE_INSTANCE_COUNT.clear();
}

/**
 * Helper to check if a database is currently open
 */
export function isDatabaseOpen(databaseName: string): boolean {
  return DATABASE_CONNECTIONS.has(databaseName);
}

export default getRxStorageSQLiteCommunity;
