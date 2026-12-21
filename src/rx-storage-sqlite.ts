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
 * One connection per database name, shared by its storage instances, and
 * closed when the last of them is closed or removed.
 *
 * The entry is made before the connection opens, holding the opening, so
 * instances created at the same time share one connection rather than each
 * opening its own. Each instance releases its share once: by close() or by
 * remove(). Before, remove() never released it (a schema migration removes
 * the old collection's instance, so the connection stayed open after the
 * database was closed), and closing an instance twice released it twice.
 */
interface SharedConnection {
  adapter: Promise<SQLiteAdapter>;
  instances: number;
}
const DATABASE_CONNECTIONS = new Map<string, SharedConnection>();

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

  /** Open a connection to a database, with the storage's options. */
  private async _open(databaseName: string): Promise<SQLiteAdapter> {
    const adapter = this.adapterFactory(this.options);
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

    return adapter;
  }

  /**
   * Create a new storage instance for a collection
   */
  async createStorageInstance<RxDocType>(
    params: RxStorageInstanceCreationParams<RxDocType, SQLiteInstanceCreationOptions>
  ): Promise<RxStorageInstanceSQLite<RxDocType>> {
    const { databaseName, collectionName, schema } = params;

    logger.debug(`createStorageInstance START: ${collectionName} v${schema.version} in ${databaseName}`);

    // Get or create the database connection
    let connection = DATABASE_CONNECTIONS.get(databaseName);
    if (!connection) {
      logger.debug(`Opening database ${databaseName}...`);
      const opening = this._open(databaseName);
      connection = { adapter: opening, instances: 0 };
      DATABASE_CONNECTIONS.set(databaseName, connection);
      const entry = connection;
      // A failed open is forgotten, so the next instance tries again.
      opening.catch(() => {
        if (DATABASE_CONNECTIONS.get(databaseName) === entry) {
          DATABASE_CONNECTIONS.delete(databaseName);
        }
      });
    } else {
      logger.debug(`Reusing existing adapter for ${databaseName}`);
    }
    connection.instances++;

    let released = false;
    const release = async () => {
      if (released) return;
      released = true;
      connection!.instances--;
      if (connection!.instances > 0) return;
      // The last instance: close the connection.
      if (DATABASE_CONNECTIONS.get(databaseName) === connection) {
        DATABASE_CONNECTIONS.delete(databaseName);
      }
      try {
        await (await connection!.adapter).close();
      } catch (adapterErr) {
        // Best effort
        logger.error('Error closing adapter:', adapterErr);
      }
    };

    let adapter: SQLiteAdapter;
    let instance: RxStorageInstanceSQLite<RxDocType>;
    try {
      adapter = await connection.adapter;
      logger.debug(`Creating storage instance for ${collectionName}...`);
      instance = await createSQLiteStorageInstance<RxDocType>(this, params, adapter);
    } catch (err) {
      await release();
      throw err;
    }
    logger.debug(`Storage instance created for ${collectionName}`);

    // Closing or removing the instance releases its share of the connection,
    // once, also when it fails.
    const originalClose = instance.close.bind(instance);
    instance.close = async () => {
      try {
        await originalClose();
      } finally {
        await release();
      }
    };
    const originalRemove = instance.remove.bind(instance);
    instance.remove = async () => {
      try {
        await originalRemove();
      } finally {
        await release();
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
 * import { getRxStorageSQLite } from '@basepurpose/rxdb-sqlite';
 * import { getReactNativeAdapter } from '@basepurpose/rxdb-sqlite/react-native';
 *
 * const storage = getRxStorageSQLite({
 *   adapter: getReactNativeAdapter,
 * });
 * ```
 */
export function getRxStorageSQLite(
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

  for (const [, connection] of DATABASE_CONNECTIONS) {
    const adapter = await connection.adapter.catch(() => null);
    if (!adapter) continue;
    closePromises.push(adapter.close());
  }

  await Promise.all(closePromises);

  DATABASE_CONNECTIONS.clear();
}

/**
 * Helper to check if a database is currently open
 */
export function isDatabaseOpen(databaseName: string): boolean {
  return DATABASE_CONNECTIONS.has(databaseName);
}

export default getRxStorageSQLite;
