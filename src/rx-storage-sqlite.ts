/**
 * RxStorageSQLite
 *
 * The main RxStorage factory for SQLite.
 * This creates and manages storage instances for RxDB collections.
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
import { PlatformDetection } from './adapters/interface.js';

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
    const { databaseName } = params;

    // Get or create database connection
    let adapter = DATABASE_CONNECTIONS.get(databaseName);

    if (!adapter) {
      adapter = this.adapterFactory(this.options);
      await adapter.open(databaseName, this.options);
      DATABASE_CONNECTIONS.set(databaseName, adapter);
      DATABASE_INSTANCE_COUNT.set(databaseName, 0);
    }

    // Increment instance count
    const currentCount = DATABASE_INSTANCE_COUNT.get(databaseName) ?? 0;
    DATABASE_INSTANCE_COUNT.set(databaseName, currentCount + 1);

    // Create the storage instance
    const instance = await createSQLiteStorageInstance<RxDocType>(
      this,
      params,
      adapter
    );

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
          console.error('[RxStorageSQLite] Error closing adapter:', adapterErr);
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
 * Get the appropriate adapter factory for the current platform
 * Auto-detects the platform and returns the corresponding adapter factory
 */
async function getDefaultAdapterFactory(): Promise<SQLiteAdapterFactory> {
  const platform = PlatformDetection.detectPlatform();

  switch (platform) {
    case 'capacitor': {
      const { getCapacitorAdapter } = await import('./adapters/capacitor/index.js');
      return getCapacitorAdapter;
    }
    case 'tauri': {
      const { getTauriAdapter } = await import('./adapters/tauri/index.js');
      return getTauriAdapter;
    }
    case 'electron': {
      const { getElectronAdapter } = await import('./adapters/electron/index.js');
      return getElectronAdapter;
    }
    case 'bun': {
      const { getBunAdapter } = await import('./adapters/bun/index.js');
      return getBunAdapter;
    }
    case 'react-native': {
      const { getReactNativeAdapter } = await import('./adapters/react-native/index.js');
      return getReactNativeAdapter;
    }
    case 'browser': {
      const { getBrowserAdapter } = await import('./adapters/browser/index.js');
      return getBrowserAdapter;
    }
    case 'node': {
      const { getNodeAdapter } = await import('./adapters/node/index.js');
      return getNodeAdapter;
    }
    default: {
      const supportedPlatforms = [
        'browser', 'capacitor', 'tauri', 'node', 'bun', 'electron', 'react-native'
      ];
      throw new Error(
        `[SQLITE_NO_ADAPTER] No SQLite adapter available for platform: "${platform}". ` +
        `Supported platforms: ${supportedPlatforms.join(', ')}. ` +
        'Please either: (1) Use a supported platform, or (2) Specify a custom adapter explicitly via the "adapter" option.'
      );
    }
  }
}

/**
 * Create an RxStorage instance for SQLite
 *
 * @example
 * ```typescript
 * import { createRxDatabase } from 'rxdb';
 * import { getRxStorageSQLiteCommunity } from '@basepurpose/rxdb-sqlite';
 *
 * const db = await createRxDatabase({
 *   name: 'mydb',
 *   storage: getRxStorageSQLite()
 * });
 * ```
 */
export function getRxStorageSQLiteCommunity(
  options: SQLiteStorageOptions & {
    /**
     * Custom adapter factory. If not provided, auto-detects based on platform.
     */
    adapter?: SQLiteAdapterFactory;
  } = {}
): RxStorage<SQLiteInternals, SQLiteInstanceCreationOptions> {
  const { adapter: customAdapter, ...storageOptions } = options;

  if (customAdapter) {
    return new RxStorageSQLite(customAdapter, storageOptions);
  }

  // Return a lazy-initialized storage that auto-detects the platform
  return new LazyRxStorageSQLite(storageOptions);
}

/**
 * Lazy-initialized storage that auto-detects platform on first use
 * Uses a single initialization promise to prevent race conditions
 */
class LazyRxStorageSQLite
  implements RxStorage<SQLiteInternals, SQLiteInstanceCreationOptions>
{
  public readonly name = 'sqlite';
  public readonly rxdbVersion = RXDB_VERSION;

  private _initPromise: Promise<RxStorageSQLite> | null = null;

  constructor(private readonly options: SQLiteStorageOptions) {}

  /**
   * Ensure the storage is initialized exactly once.
   * Multiple concurrent calls will all await the same promise.
   */
  private _ensureInitialized(): Promise<RxStorageSQLite> {
    if (!this._initPromise) {
      this._initPromise = (async () => {
        const adapterFactory = await getDefaultAdapterFactory();
        return new RxStorageSQLite(adapterFactory, this.options);
      })();
    }
    return this._initPromise;
  }

  async createStorageInstance<RxDocType>(
    params: RxStorageInstanceCreationParams<RxDocType, SQLiteInstanceCreationOptions>
  ): Promise<RxStorageInstanceSQLite<RxDocType>> {
    const storage = await this._ensureInitialized();
    return storage.createStorageInstance(params);
  }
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
