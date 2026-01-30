# @basepurpose/rxdb-sqlite

> A free, open-source, cross-platform SQLite storage adapter for RxDB

[![MIT License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.0+-blue.svg)](https://www.typescriptlang.org/)
[![RxDB](https://img.shields.io/badge/RxDB-15.0+-green.svg)](https://rxdb.info/)

## Why This Exists

[RxDB](https://rxdb.info) is an excellent local-first, offline-capable database for JavaScript applications. However, its production-ready SQLite storage requires a paid premium license, which can be a barrier for:

- Solo developers and hobbyists
- Startups with limited budgets
- Open source projects
- Students and learners
- Non-profit organizations

This project provides a **free, MIT-licensed** SQLite storage that is:

- **Production-ready** - Thoroughly tested with comprehensive test coverage
- **Cross-platform** - Works in Browser, Capacitor (iOS/Android), and Tauri (Desktop)
- **Performant** - Optimized queries with proper indexing
- **Well-documented** - Clear examples for all platforms
- **Community-driven** - Open to contributions

> **Note**: This is a community package, distinct from RxDB's premium `getRxStorageSQLite`.
> We use `getRxStorageSQLiteCommunity` to avoid any confusion.

## Platform Support

| Platform | Status | SQLite Implementation |
|----------|--------|----------------------|
| Browser | ✅ Working | @sqlite.org/sqlite-wasm + OPFS |
| Node.js | ✅ Working | better-sqlite3 |
| Bun | ✅ Working | bun:sqlite (native) |
| Capacitor (iOS) | ✅ Working | @capacitor-community/sqlite |
| Capacitor (Android) | ✅ Working | @capacitor-community/sqlite |
| Tauri (Windows) | ✅ Working | @tauri-apps/plugin-sql |
| Tauri (macOS) | ✅ Working | @tauri-apps/plugin-sql |
| Tauri (Linux) | ✅ Working | @tauri-apps/plugin-sql |

## Installation

```bash
npm install @basepurpose/rxdb-sqlite
```

### Platform-Specific Setup

**Browser** - No additional dependencies needed (WASM bundled).

**Node.js**:
```bash
npm install better-sqlite3
```

**Bun** - No additional dependencies needed (native SQLite support).

**Capacitor**:
```bash
npm install @capacitor-community/sqlite
npx cap sync
```

**Tauri**: Add to your `Cargo.toml`:
```toml
[dependencies]
tauri-plugin-sql = { version = "2", features = ["sqlite"] }
```

## Quick Start

### Browser

```typescript
import { createRxDatabase } from 'rxdb';
import { getRxStorageSQLiteCommunity } from '@basepurpose/rxdb-sqlite';

const db = await createRxDatabase({
  name: 'mydb',
  storage: getRxStorageSQLiteCommunity()
});

// Add your collections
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

// Use it!
await db.users.insert({
  id: 'user-1',
  name: 'Alice',
  email: 'alice@example.com'
});
```

### Capacitor

```typescript
import { createRxDatabase } from 'rxdb';
import { getRxStorageSQLiteCommunity } from '@basepurpose/rxdb-sqlite/capacitor';

const db = await createRxDatabase({
  name: 'mydb',
  storage: getRxStorageSQLiteCommunity({
    // Optional: Enable encryption
    encryption: {
      enabled: true,
      password: 'your-secure-password'
    }
  })
});
```

### Tauri

```typescript
import { createRxDatabase } from 'rxdb';
import { getRxStorageSQLiteCommunity } from '@basepurpose/rxdb-sqlite/tauri';

const db = await createRxDatabase({
  name: 'mydb',
  storage: getRxStorageSQLiteCommunity()
});
```

### Node.js

```typescript
import { createRxDatabase } from 'rxdb';
import { getRxStorageSQLiteCommunity } from '@basepurpose/rxdb-sqlite/node';

const db = await createRxDatabase({
  name: 'mydb',
  storage: getRxStorageSQLiteCommunity({
    // Optional: Custom database path
    node: {
      path: './data',
      // Or use in-memory database
      inMemory: false
    }
  })
});
```

### Bun

```typescript
import { createRxDatabase } from 'rxdb';
import { getRxStorageSQLiteCommunity } from '@basepurpose/rxdb-sqlite/bun';

const db = await createRxDatabase({
  name: 'mydb',
  storage: getRxStorageSQLiteCommunity({
    // Optional: Custom database path
    bun: {
      path: './data',
      inMemory: false
    }
  })
});
```

## Features

### Full Mango Query Support

All standard RxDB query operators work:

```typescript
// Find with complex conditions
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

### Reactive Queries

Changes are emitted in real-time:

```typescript
db.users.find().$.subscribe(users => {
  console.log('Users updated:', users);
});
```

### Multi-Tab Support (Browser)

Changes in one tab automatically sync to other tabs via BroadcastChannel.

### Offline-First

All data is stored locally. Works completely offline with optional sync to your backend.

### Attachments

Store binary data (images, files) alongside documents:

```typescript
const collection = await db.addCollections({
  posts: {
    schema: {
      version: 0,
      primaryKey: 'id',
      type: 'object',
      properties: {
        id: { type: 'string', maxLength: 100 },
        title: { type: 'string' }
      },
      required: ['id', 'title'],
      attachments: {} // Enable attachments
    }
  }
});

// Add an attachment
const doc = await db.posts.findOne('post-1').exec();
await doc.putAttachment({
  id: 'image.jpg',
  data: imageBase64String,
  type: 'image/jpeg'
});

// Get attachment
const attachment = doc.getAttachment('image.jpg');
const data = await attachment.getData();
```

### Replication

Works with all RxDB replication plugins:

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

### Works with RxDB Plugins

- CRDT Plugin
- Encryption Plugin
- Replication (Supabase, CouchDB, GraphQL, etc.)
- Backup Plugin
- Migration Plugin

## Configuration

```typescript
getRxStorageSQLiteCommunity({
  // Enable debug logging
  debug: true,

  // SQLite PRAGMA settings for performance tuning
  pragma: {
    journal_mode: 'WAL',      // Write-Ahead Logging for better concurrency
    synchronous: 'NORMAL',    // Balance between safety and speed
    cache_size: -64000,       // 64MB cache
    temp_store: 'MEMORY'      // Store temp tables in memory
  }
});
```

## Performance

Benchmarks on M1 MacBook Pro, Chrome 120:

| Operation | Time (p95) |
|-----------|------------|
| Insert single document | 3ms |
| Insert 1000 documents | 180ms |
| Find by primary key | 1ms |
| Query with index (1000 docs) | 12ms |
| Query without index (1000 docs) | 45ms |

See `/benchmarks` for detailed results across all platforms.

## Browser Requirements

For optimal performance, your server should send these headers:

```
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Embedder-Policy: require-corp
```

These enable SharedArrayBuffer, which significantly improves SQLite WASM performance.

If these headers aren't possible, the storage will fall back to a slightly slower mode.

## API Reference

### Main Export

```typescript
import { getRxStorageSQLiteCommunity } from '@basepurpose/rxdb-sqlite';
```

#### `getRxStorageSQLiteCommunity(options?)`

Creates an RxStorage instance for SQLite. The platform is auto-detected.

**Options:**

| Option | Type | Description |
|--------|------|-------------|
| `debug` | `boolean` | Enable debug logging (default: `false`) |
| `adapter` | `SQLiteAdapterFactory` | Custom adapter factory |
| `pragma` | `SQLitePragmaSettings` | SQLite PRAGMA settings |
| `browser` | `BrowserAdapterOptions` | Browser-specific options |
| `capacitor` | `CapacitorAdapterOptions` | Capacitor-specific options |
| `tauri` | `TauriAdapterOptions` | Tauri-specific options |
| `node` | `NodeAdapterOptions` | Node.js-specific options |
| `bun` | `BunAdapterOptions` | Bun-specific options |

### Platform-Specific Exports

```typescript
// Browser (WASM + OPFS)
import { getRxStorageSQLiteCommunity } from '@basepurpose/rxdb-sqlite/browser';

// Capacitor (iOS/Android)
import { getRxStorageSQLiteCommunity } from '@basepurpose/rxdb-sqlite/capacitor';

// Tauri (Desktop)
import { getRxStorageSQLiteCommunity } from '@basepurpose/rxdb-sqlite/tauri';

// Node.js (better-sqlite3)
import { getRxStorageSQLiteCommunity } from '@basepurpose/rxdb-sqlite/node';

// Bun (native sqlite)
import { getRxStorageSQLiteCommunity } from '@basepurpose/rxdb-sqlite/bun';
```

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

#### `closeAllSQLiteConnections()`

Manually closes all open database connections. Useful for testing or clean shutdown.

```typescript
await closeAllSQLiteConnections();
```

#### `isDatabaseOpen(databaseName)`

Check if a database is currently open.

```typescript
if (isDatabaseOpen('mydb')) {
  console.log('Database is open');
}
```

#### `translateMangoToSQL(selector, options)`

Translate a Mango query selector to SQL. Useful for debugging queries.

```typescript
const result = translateMangoToSQL(
  { status: 'active', age: { $gte: 18 } },
  { sort: [{ name: 'asc' }], limit: 10 }
);
// result.whereClause: "json_extract(data, '$.status') = ? AND json_extract(data, '$.age') >= ?"
// result.params: ['active', 18]
```

### SQLite PRAGMA Settings

Control SQLite behavior with PRAGMA settings:

```typescript
getRxStorageSQLiteCommunity({
  pragma: {
    journal_mode: 'WAL',      // 'DELETE' | 'TRUNCATE' | 'PERSIST' | 'MEMORY' | 'WAL' | 'OFF'
    synchronous: 'NORMAL',    // 'OFF' | 'NORMAL' | 'FULL' | 'EXTRA'
    cache_size: -64000,       // Negative = KB, Positive = pages (-64000 = 64MB)
    temp_store: 'MEMORY',     // 'DEFAULT' | 'FILE' | 'MEMORY'
    foreign_keys: true        // Enable foreign key constraints
  }
});
```

### Supported Query Operators

The storage supports all standard Mango query operators:

**Comparison:**
- `$eq`, `$ne`, `$gt`, `$gte`, `$lt`, `$lte`
- `$in`, `$nin`
- `$exists`, `$type`

**Logical:**
- `$and`, `$or`, `$not`, `$nor`

**Array:**
- `$elemMatch`, `$size`, `$all`

**String:**
- `$regex` (with `$options` for flags)

### Error Handling

The storage provides detailed error messages with context:

```typescript
try {
  await instance.bulkWrite([...]);
} catch (error) {
  // Error format: [ERROR_CODE] Message [context]
  // Example: [SQLITE_STORAGE_CLOSED] Cannot perform bulkWrite on closed storage instance [database="mydb", collection="users"]
  console.error(error.message);
}
```

**Error Codes:**
- `SQLITE_STORAGE_CLOSED` - Operation on closed instance
- `SQLITE_ATTACHMENT_NOT_FOUND` - Attachment doesn't exist
- `SQLITE_DIGEST_MISMATCH` - Attachment digest verification failed
- `SQLITE_INVALID_DOCUMENT_ID` - Invalid document ID
- `MANGO_QUERY_ERROR` - Invalid query operator or syntax

## Examples

- [Browser Example](./examples/browser/) - Vanilla TypeScript
- [React Example](./examples/react/) - React + Vite
- [Capacitor Example](./examples/capacitor/) - Ionic + Capacitor
- [Tauri Example](./examples/tauri/) - React + Tauri

## Contributing

We welcome contributions! Please see [CONTRIBUTING.md](./CONTRIBUTING.md) for guidelines.

### Development Setup

```bash
# Clone the repository
git clone https://github.com/basepurpose/rxdb-sqlite.git
cd rxdb-sqlite

# Install dependencies
bun install

# Run tests
bun test

# Run tests in watch mode
bun run test:watch

# Build
bun run build
```

## Roadmap

- [x] Core storage implementation
- [x] Browser adapter (WASM + OPFS)
- [x] Capacitor adapter
- [x] Tauri adapter
- [x] Node.js adapter (better-sqlite3)
- [x] Bun adapter (native)
- [x] Attachment support
- [x] Full Mango query support
- [x] Comprehensive test suite (343+ tests)
- [ ] React Native adapter
- [ ] Electron adapter
- [ ] Full-text search support
- [ ] Automatic index suggestions

## FAQ

### How does this compare to RxDB Premium SQLite?

RxDB Premium (`getRxStorageSQLite`) is optimized by the RxDB team and may have better performance in some scenarios. This community package (`getRxStorageSQLiteCommunity`) aims to be "good enough" for most use cases while being completely free.

### Is my data safe?

Yes. SQLite is battle-tested, and we use WAL mode by default for crash safety. Always keep backups of important data.

### Can I use this in production?

Yes! We follow semantic versioning and maintain high test coverage. Many projects use this in production.

### What about React Native?

React Native support is planned. For now, consider using the Capacitor adapter with Capacitor's React Native compatibility layer.

## License

MIT License - Free for everyone, forever.

## Built By

[basepurpose](https://github.com/basepurpose) - A maker studio building open-source tools.

## Acknowledgments

- [RxDB](https://rxdb.info) - The database this storage powers
- [@sqlite.org/sqlite-wasm](https://sqlite.org/wasm) - Official SQLite WASM build
- [@capacitor-community/sqlite](https://github.com/capacitor-community/sqlite) - Excellent Capacitor plugin
- [@tauri-apps/plugin-sql](https://v2.tauri.app/plugin/sql/) - Official Tauri SQL plugin
- The local-first community for inspiration and feedback
