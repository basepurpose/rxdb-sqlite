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
| Browser | Working | @sqlite.org/sqlite-wasm + OPFS |
| Capacitor (iOS) | Working | @capacitor-community/sqlite |
| Capacitor (Android) | Working | @capacitor-community/sqlite |
| Tauri (Windows) | Working | @tauri-apps/plugin-sql |
| Tauri (macOS) | Working | @tauri-apps/plugin-sql |
| Tauri (Linux) | Working | @tauri-apps/plugin-sql |

## Installation

```bash
npm install @basepurpose/rxdb-sqlite
```

### Platform-Specific Setup

**Browser** - No additional dependencies needed.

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

See [PLAN.md](./PLAN.md#api-reference) for full API documentation.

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
