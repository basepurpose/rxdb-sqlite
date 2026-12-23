# @basepurpose/rxdb-sqlite

> A free, open-source, cross-platform SQLite storage adapter for [RxDB](https://rxdb.info)

[![MIT License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.0+-blue.svg)](https://www.typescriptlang.org/)
[![RxDB](https://img.shields.io/badge/RxDB-15.0+-green.svg)](https://rxdb.info/)

> **Looking for the official, production-optimized SQLite storage?**
> See [RxDB Premium SQLite](https://rxdb.info/rx-storage-sqlite.html).
>
> This is a **community-built** alternative, scoped under `@basepurpose`.

## Why This Exists

[RxDB](https://rxdb.info) is an excellent local-first, offline-capable database for JavaScript applications. Its production-ready SQLite storage requires a paid premium license, which can be a barrier for solo developers, startups, open source projects, students, and non-profits.

This project provides a **free, MIT-licensed** SQLite storage adapter that works across multiple platforms.

## Platform Support

| Platform | SQLite Implementation | Testing Status |
|----------|----------------------|----------------|
| React Native (Android) | expo-sqlite | Verified on device |
| React Native (iOS) | expo-sqlite | Tests pass, needs device verification |
| Browser | @sqlite.org/sqlite-wasm + OPFS | Tests pass, needs device verification |
| Node.js | better-sqlite3 | Tests pass, needs device verification |
| Bun | bun:sqlite (native) | Tests pass, needs device verification |
| Electron | better-sqlite3 | Tests pass, needs device verification |
| Capacitor (iOS/Android) | @capacitor-community/sqlite | Tests pass, needs device verification |
| Tauri (Windows/macOS/Linux) | @tauri-apps/plugin-sql | Verified on macOS with a patched plugin ([#1](https://github.com/basepurpose/rxdb-sqlite/issues/1)); stock plugin needs device verification ([Tauri Notes](#tauri-notes)) |

The full test suite runs in CI on every push and pull request. React Native on Android has been verified on a real device, and Tauri on macOS with a patched plugin. **Community help testing other platforms is welcome** -- please [open an issue](https://github.com/basepurpose/rxdb-sqlite/issues) with your results.

## Installation

```bash
npm install @basepurpose/rxdb-sqlite
```

### Platform-Specific Dependencies

| Platform | Additional Install |
|----------|-------------------|
| Browser | None (WASM bundled) |
| Node.js | `npm install better-sqlite3` |
| Bun | None (native SQLite) |
| React Native | `npx expo install expo-sqlite` |
| Electron | `npm install better-sqlite3` |
| Capacitor | `npm install @capacitor-community/sqlite && npx cap sync` |
| Tauri | Add `tauri-plugin-sql` to `Cargo.toml` |

## Quick Start

```typescript
import { createRxDatabase } from 'rxdb';
// Import from your platform's entry point (see Platform-Specific Imports)
import { getRxStorageSQLite } from '@basepurpose/rxdb-sqlite/node';

const db = await createRxDatabase({
  name: 'mydb',
  storage: getRxStorageSQLite()
});

await db.addCollections({
  users: {
    schema: {
      version: 0,
      primaryKey: 'id',
      type: 'object',
      properties: {
        id: { type: 'string', maxLength: 100 },
        name: { type: 'string' },
        email: { type: 'string' }
      },
      required: ['id', 'name']
    }
  }
});

await db.users.insert({ id: 'user-1', name: 'Alice', email: 'alice@example.com' });
```

### Platform-Specific Imports

```typescript
// Browser (WASM + OPFS)
import { getRxStorageSQLite } from '@basepurpose/rxdb-sqlite/browser';

// Node.js
import { getRxStorageSQLite } from '@basepurpose/rxdb-sqlite/node';

// Bun
import { getRxStorageSQLite } from '@basepurpose/rxdb-sqlite/bun';

// React Native (Expo)
import { getRxStorageSQLite } from '@basepurpose/rxdb-sqlite/react-native';

// Electron
import { getRxStorageSQLite } from '@basepurpose/rxdb-sqlite/electron';

// Capacitor (iOS/Android)
import { getRxStorageSQLite } from '@basepurpose/rxdb-sqlite/capacitor';

// Tauri (Desktop)
import { getRxStorageSQLite } from '@basepurpose/rxdb-sqlite/tauri';
```

## Features

### Mango Query Support

All standard RxDB query operators work:

```typescript
const results = await db.users.find({
  selector: {
    $and: [
      { age: { $gte: 18 } },
      { status: { $in: ['active', 'pending'] } },
      { 'address.country': 'US' }
    ]
  },
  sort: [{ name: 'asc' }],
  limit: 10
}).exec();
```

**Supported operators:** `$eq`, `$ne`, `$gt`, `$gte`, `$lt`, `$lte`, `$in`, `$nin`, `$exists`, `$type`, `$and`, `$or`, `$not`, `$nor`, `$elemMatch`, `$size`, `$all`, `$regex`, `$text`

### Reactive Queries

```typescript
db.users.find().$.subscribe(users => {
  console.log('Users updated:', users);
});
```

### Attachments

Store binary data alongside documents:

```typescript
const doc = await db.posts.findOne('post-1').exec();
await doc.putAttachment({
  id: 'image.jpg',
  data: imageBase64String,
  type: 'image/jpeg'
});
```

### Full-Text Search (FTS5)

```typescript
const schema = {
  // ... your schema
  fulltext: {
    fields: ['title', 'content'],
    tokenizer: 'unicode61' // 'unicode61' | 'porter' | 'ascii' | 'trigram'
  }
};

const results = await db.articles.find({
  selector: { $text: 'javascript tutorial' }
}).exec();
```

### Index Advisor

Analyze queries and get index suggestions:

```typescript
import { analyzeQuery, suggestIndexes } from '@basepurpose/rxdb-sqlite';

const suggestions = suggestIndexes(
  { selector: { status: 'active', age: { $gte: 18 } } },
  'users'
);
```

### Replication

Works with all RxDB replication plugins (CouchDB, Supabase, GraphQL, etc.):

```typescript
import { replicateCouchDB } from 'rxdb/plugins/replication-couchdb';

const replication = replicateCouchDB({
  collection: db.users,
  url: 'https://your-couchdb.example.com/users',
  live: true,
  pull: {},
  push: {}
});
```

### Multi-Tab Support (Browser)

Changes in one tab automatically sync to other tabs via BroadcastChannel.

### RxDB Plugin Compatibility

Works with CRDT, Encryption, Replication, Backup, and Migration plugins.

## Configuration

```typescript
getRxStorageSQLite({
  debug: true,

  pragma: {
    journal_mode: 'WAL',
    synchronous: 'NORMAL',
    cache_size: -64000,   // 64MB cache
    temp_store: 'MEMORY'
  }
});
```

## API Reference

### `getRxStorageSQLite(options?)`

Creates an RxStorage instance. Import it from your [platform's entry point](#platform-specific-imports), which picks the adapter. The platform is not auto-detected.

The main entry point exports it too, for use with an adapter you pass yourself; there `adapter` is required:

```typescript
import { getRxStorageSQLite } from '@basepurpose/rxdb-sqlite';
import { getNodeAdapter } from '@basepurpose/rxdb-sqlite/node';

const storage = getRxStorageSQLite({ adapter: getNodeAdapter });
```

| Option | Type | Description |
|--------|------|-------------|
| `debug` | `boolean` | Enable debug logging (default: `false`) |
| `adapter` | `SQLiteAdapterFactory` | Adapter factory. Main entry point only, where it is required |
| `pragma` | `SQLitePragmaSettings` | SQLite PRAGMA settings |
| `browser` | `BrowserAdapterOptions` | Browser-specific options |
| `capacitor` | `CapacitorAdapterOptions` | Capacitor-specific options |
| `tauri` | `TauriAdapterOptions` | Tauri-specific options |
| `node` | `NodeAdapterOptions` | Node.js-specific options |
| `bun` | `BunAdapterOptions` | Bun-specific options |
| `reactNative` | `ReactNativeAdapterOptions` | React Native-specific options |
| `electron` | `ElectronAdapterOptions` | Electron-specific options |

### Utility Functions

```typescript
import {
  closeAllSQLiteConnections,
  isDatabaseOpen,
  translateMangoToSQL,
  buildSelectQuery,
  buildCountQuery,
} from '@basepurpose/rxdb-sqlite';
```

### Browser Requirements

For optimal performance, serve with these headers to enable SharedArrayBuffer:

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

The storage falls back to a slower mode if these headers aren't available.

### Tauri Notes

`tauri-plugin-sql` opens SQLite as a connection pool (sqlx's default, up to 10 connections) and runs each `execute`/`select` call on whichever connection is idle. A transaction made of separate calls (`BEGIN`, the writes, `COMMIT`) therefore spreads over several connections: version 0.1.0 of this adapter failed with `database is locked` or `cannot commit - no transaction is active` unless the plugin was patched to one connection ([#1](https://github.com/basepurpose/rxdb-sqlite/issues/1)).

The adapter now sends each write as **one** plugin call, `BEGIN IMMEDIATE; …; COMMIT`, which runs on a single connection and is all or nothing. It works with the stock plugin; the `max_connections(1)` patch is no longer needed (it still works). A write is two calls in all: one read of the documents it touches and one batch.

- **Patched pool size.** If a write fails part way, the adapter rolls back on each pooled connection before reporting the error, assuming the plugin's default of 10. If you patched the pool to another size, set `tauri: { maxConnections: n }`.
- **Several windows writing one database.** Writes are queued per JavaScript context. Two webviews of one app each have their own queue: each write stays atomic, but a write from one window can land between another window's conflict check and its write. Write to a database from one window.
- **Removing a database** deletes its file with `@tauri-apps/plugin-fs`: install it and allow `fs:allow-remove` for the database's directory (the app config directory unless you set `customPath`). A file that cannot be removed is an error.
- **Logging.** sqlx logs every statement at Debug level. With `tauri-plugin-log`, cap it, e.g. `.level_for("sqlx", log::LevelFilter::Info)`.

A schema migration of 156,000 documents on macOS stayed linear on this adapter: it did not slow down as it went, and its last stretch was its fastest. The same migration slowed down about 526x as it went on WKWebView's IndexedDB. These are the shapes, not rates: the run used 0.1.0 with one call per statement. Thanks to @nabki for the measurements ([#1](https://github.com/basepurpose/rxdb-sqlite/issues/1)).

### Error Codes

| Code | Description |
|------|-------------|
| `SQLITE_STORAGE_CLOSED` | Operation on closed instance |
| `SQLITE_ATTACHMENT_NOT_FOUND` | Attachment doesn't exist |
| `SQLITE_DIGEST_MISMATCH` | Attachment digest verification failed |
| `SQLITE_INVALID_DOCUMENT_ID` | Invalid document ID |
| `MANGO_QUERY_ERROR` | Invalid query operator or syntax |

## Contributing

Contributions are welcome. See [CONTRIBUTING.md](./CONTRIBUTING.md) for guidelines.

```bash
git clone https://github.com/basepurpose/rxdb-sqlite.git
cd rxdb-sqlite
bun install
bun test
bun run build
```

## License

MIT -- see [LICENSE](./LICENSE).

## Acknowledgments

- [RxDB](https://rxdb.info) -- the database this storage powers
- [@sqlite.org/sqlite-wasm](https://sqlite.org/wasm) -- official SQLite WASM build
- [@capacitor-community/sqlite](https://github.com/capacitor-community/sqlite) -- Capacitor SQLite plugin
- [@tauri-apps/plugin-sql](https://v2.tauri.app/plugin/sql/) -- Tauri SQL plugin

## Built By

[basepurpose](https://github.com/basepurpose) -- a maker lab building open-source tools.
