# RxDB SQLite Storage Plugin

## A free, open-source, cross-platform SQLite storage adapter for RxDB

> **Mission**: Provide a production-ready, fully-tested SQLite storage solution for RxDB that works seamlessly across Browser (WASM), Capacitor (iOS/Android), and Tauri (Desktop) - free for everyone.

---

## Table of Contents

1. [Vision & Goals](#vision--goals)
2. [Success Criteria](#success-criteria)
3. [Architecture Overview](#architecture-overview)
4. [Test Specifications](#test-specifications)
5. [Implementation Phases](#implementation-phases)
6. [API Reference](#api-reference)
7. [Platform Adapters](#platform-adapters)
8. [Performance Benchmarks](#performance-benchmarks)
9. [Release Checklist](#release-checklist)

---

## Vision & Goals

### Why This Exists

RxDB is an excellent local-first database, but its production SQLite storage requires a paid premium license. This creates a barrier for:

- Solo developers building side projects
- Startups with limited budgets
- Open source projects
- Students and learners
- Non-profit organizations

This project provides a **free, MIT-licensed** alternative that is:

- **Production-ready**: Thoroughly tested, battle-hardened
- **Cross-platform**: Browser, iOS, Android, Windows, macOS, Linux
- **Performant**: Optimized queries, proper indexing
- **Maintainable**: Clean code, comprehensive documentation
- **Community-driven**: Open to contributions, responsive to issues

### Target Users

1. **Application Developers** - Building offline-first apps with RxDB
2. **Framework Authors** - Integrating RxDB into their solutions
3. **Enterprise Teams** - Needing auditable, open-source dependencies

### Non-Goals

- Competing with RxDB Premium (they deserve revenue for their work)
- Supporting every edge case immediately (we iterate based on real usage)
- Matching Premium's performance exactly (good enough > perfect)

---

## Success Criteria

### What "Production Ready" Means

For this plugin to be considered production-ready, it MUST:

#### 1. Functional Completeness

- [ ] Pass 100% of RxDB's official storage test suite
- [ ] Implement ALL RxStorageInstance methods correctly
- [ ] Handle ALL Mango query operators that RxDB uses
- [ ] Support attachments (binary data storage)
- [ ] Support encryption (field-level and full-database)
- [ ] Work with RxDB's CRDT plugin
- [ ] Work with RxDB's replication plugins

#### 2. Platform Support

- [ ] **Browser**: Chrome 90+, Firefox 90+, Safari 15+, Edge 90+
- [ ] **Capacitor**: iOS 13+, Android 8+ (API 26+)
- [ ] **Tauri**: Windows 10+, macOS 10.15+, Linux (Ubuntu 20.04+)

#### 3. Performance Targets

| Operation | Target | Measurement |
|-----------|--------|-------------|
| Single document write | < 5ms | p95 latency |
| Bulk write (1000 docs) | < 500ms | total time |
| Single document read | < 2ms | p95 latency |
| Query (1000 docs, indexed) | < 50ms | p95 latency |
| Query (1000 docs, non-indexed) | < 200ms | p95 latency |
| Database open (cold) | < 200ms | total time |
| Database open (warm) | < 50ms | total time |

#### 4. Reliability Requirements

- [ ] Zero data loss under any circumstance
- [ ] Graceful handling of storage quota exceeded
- [ ] Proper cleanup on database removal
- [ ] Correct behavior during concurrent access
- [ ] Recovery from interrupted writes (crash safety)

#### 5. Developer Experience

- [ ] TypeScript types for all public APIs
- [ ] Comprehensive error messages
- [ ] Debug mode with detailed logging
- [ ] Clear migration path from other storages
- [ ] Examples for all platforms

#### 6. Quality Standards

- [ ] 100% test coverage on core logic
- [ ] No known memory leaks
- [ ] Bundle size < 100KB (gzipped, excluding SQLite WASM)
- [ ] Zero runtime dependencies beyond SQLite bindings
- [ ] ESM and CommonJS builds

---

## Architecture Overview

```
┌──────────────────────────────────────────────────────────────────────────────┐
│                                                                              │
│                         @basepurpose/rxdb-sqlite                       │
│                                                                              │
├──────────────────────────────────────────────────────────────────────────────┤
│                                                                              │
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │                         RxStorageSQLite                                │  │
│  │  ────────────────────────────────────────────────────────────────────  │  │
│  │  Factory class implementing RxStorage interface                        │  │
│  │  - Creates storage instances per collection                            │  │
│  │  - Manages shared database connections                                 │  │
│  │  - Handles configuration and initialization                            │  │
│  └────────────────────────────────────────────────────────────────────────┘  │
│                                      │                                       │
│                                      ▼                                       │
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │                      RxStorageInstanceSQLite                           │  │
│  │  ────────────────────────────────────────────────────────────────────  │  │
│  │  Instance per collection implementing RxStorageInstance                │  │
│  │  - bulkWrite()      - CRUD operations                                  │  │
│  │  - findDocumentsById() - Primary key lookups                           │  │
│  │  - query()          - Mango query execution                            │  │
│  │  - count()          - Counting with filters                            │  │
│  │  - changeStream()   - Reactive change notifications                    │  │
│  │  - cleanup()        - Tombstone removal                                │  │
│  │  - close() / remove() - Lifecycle management                           │  │
│  └────────────────────────────────────────────────────────────────────────┘  │
│                                      │                                       │
│                                      ▼                                       │
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │                          MangoToSQL                                    │  │
│  │  ────────────────────────────────────────────────────────────────────  │  │
│  │  Query translator from Mango/MongoDB syntax to SQL                     │  │
│  │  - Selector translation ($eq, $gt, $in, $regex, etc.)                  │  │
│  │  - Sort translation                                                    │  │
│  │  - Index utilization hints                                             │  │
│  │  - JSON path extraction for nested fields                              │  │
│  └────────────────────────────────────────────────────────────────────────┘  │
│                                      │                                       │
│                                      ▼                                       │
│  ┌────────────────────────────────────────────────────────────────────────┐  │
│  │                        SQLiteAdapter (Interface)                       │  │
│  │  ────────────────────────────────────────────────────────────────────  │  │
│  │  Unified interface for all SQLite implementations                      │  │
│  │  - open(name, options)                                                 │  │
│  │  - exec(sql, params)    - Execute non-returning statements             │  │
│  │  - query<T>(sql, params) - Execute SELECT statements                   │  │
│  │  - transaction(fn)      - Wrap operations in transaction               │  │
│  │  - close()                                                             │  │
│  └────────────────────────────────────────────────────────────────────────┘  │
│                                      │                                       │
│            ┌─────────────────────────┼─────────────────────────┐             │
│            │                         │                         │             │
│            ▼                         ▼                         ▼             │
│  ┌──────────────────┐   ┌──────────────────┐   ┌──────────────────┐         │
│  │  BrowserAdapter  │   │ CapacitorAdapter │   │   TauriAdapter   │         │
│  │  ──────────────  │   │  ──────────────  │   │  ──────────────  │         │
│  │  @sqlite.org/    │   │  @capacitor-     │   │  @tauri-apps/   │         │
│  │  sqlite-wasm     │   │  community/      │   │  plugin-sql      │         │
│  │                  │   │  sqlite          │   │                  │         │
│  │  - OPFS storage  │   │  - Native iOS    │   │  - Native Win    │         │
│  │  - Web Worker    │   │  - Native Android│   │  - Native macOS  │         │
│  │  - SharedArray   │   │  - Encryption    │   │  - Native Linux  │         │
│  └──────────────────┘   └──────────────────┘   └──────────────────┘         │
│                                                                              │
└──────────────────────────────────────────────────────────────────────────────┘
```

### Database Schema

Each RxDB collection maps to a SQLite table:

```sql
-- Main documents table (per collection)
CREATE TABLE "{collection_name}" (
  id TEXT PRIMARY KEY,           -- Primary key from RxDB schema
  revision TEXT NOT NULL,        -- _rev field for conflict detection
  deleted INTEGER DEFAULT 0,     -- _deleted flag (0 or 1)
  last_write_time INTEGER,       -- _meta.lwt in milliseconds
  data TEXT NOT NULL,            -- Full document as JSON

  -- Indexed fields extracted for query performance
  -- (dynamically created based on schema indexes)
);

-- Attachments table (per collection)
CREATE TABLE "{collection_name}_attachments" (
  doc_id TEXT NOT NULL,
  attachment_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  length INTEGER NOT NULL,
  type TEXT NOT NULL,
  data TEXT NOT NULL,            -- Base64 encoded
  PRIMARY KEY (doc_id, attachment_id)
);

-- Metadata table (shared)
CREATE TABLE "_rxdb_meta" (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Indexes (dynamically created based on schema)
CREATE INDEX "idx_{collection}_{field}" ON "{collection}" (
  json_extract(data, '$.{field}')
);
```

---

## Test Specifications

### Test Categories

#### Category 1: RxDB Official Test Suite

RxDB provides a standard test suite that all storage implementations must pass.

```typescript
// Location: tests/rxdb-test-suite.spec.ts
import { runStorageTests } from 'rxdb/test';

describe('RxStorageSQLite - Official Test Suite', () => {
  runStorageTests({
    storage: getRxStorageSQLiteCommunity({ adapter: 'browser' }),
    // All official tests run here
  });
});
```

**Tests included:**
- Basic CRUD operations
- Query operations (all Mango operators)
- Sorting and pagination
- Conflict handling
- Attachment support
- Multi-instance support
- Schema migration
- Cleanup operations

#### Category 2: SQLite-Specific Tests

```typescript
// Location: tests/sqlite-specific.spec.ts

describe('SQLite-Specific Behavior', () => {

  describe('Database Lifecycle', () => {
    test('opens database with correct PRAGMA settings');
    test('creates tables on first collection access');
    test('reuses connection for same database name');
    test('closes all connections on database close');
    test('removes all data on database remove');
    test('handles database open during ongoing close');
  });

  describe('Transaction Safety', () => {
    test('wraps bulkWrite in transaction');
    test('rolls back on partial failure');
    test('handles nested transaction attempts');
    test('recovers from interrupted transaction');
  });

  describe('JSON Storage', () => {
    test('stores documents as valid JSON');
    test('preserves all data types (string, number, boolean, null, array, object)');
    test('handles deeply nested objects');
    test('handles special characters in strings');
    test('handles Unicode correctly');
    test('handles large documents (1MB+)');
  });

  describe('Index Management', () => {
    test('creates indexes from schema');
    test('uses indexes for equality queries');
    test('uses indexes for range queries');
    test('handles compound indexes');
    test('updates indexes on schema change');
  });
});
```

#### Category 3: Mango Query Translation Tests

```typescript
// Location: tests/mango-to-sql.spec.ts

describe('Mango to SQL Translation', () => {

  describe('Comparison Operators', () => {
    test('$eq - equals', () => {
      expectSQL({ status: 'active' })
        .toBe("json_extract(data, '$.status') = ?", ['active']);
    });

    test('$ne - not equals');
    test('$gt - greater than');
    test('$gte - greater than or equal');
    test('$lt - less than');
    test('$lte - less than or equal');
    test('$in - in array');
    test('$nin - not in array');
  });

  describe('Logical Operators', () => {
    test('$and - implicit (multiple fields)');
    test('$and - explicit');
    test('$or - multiple conditions');
    test('$not - negation');
    test('$nor - not or');
    test('nested logical operators');
  });

  describe('Element Operators', () => {
    test('$exists - field exists');
    test('$type - field type check');
  });

  describe('Array Operators', () => {
    test('$elemMatch - array element match');
    test('$size - array size');
    test('$all - array contains all');
  });

  describe('String Operators', () => {
    test('$regex - regular expression');
    test('$regex with $options');
  });

  describe('Nested Fields', () => {
    test('dot notation - single level');
    test('dot notation - deep nesting');
    test('array index access');
  });

  describe('Sort Translation', () => {
    test('single field ascending');
    test('single field descending');
    test('multiple fields');
    test('nested field sorting');
  });

  describe('Pagination', () => {
    test('skip without limit');
    test('limit without skip');
    test('skip and limit combined');
  });

  describe('Edge Cases', () => {
    test('empty selector');
    test('null values');
    test('undefined values');
    test('empty string');
    test('special SQL characters (injection prevention)');
  });
});
```

#### Category 4: Platform Adapter Tests

```typescript
// Location: tests/adapters/browser.spec.ts

describe('Browser Adapter', () => {

  describe('OPFS Storage', () => {
    test('creates database file in OPFS');
    test('persists data across page reloads');
    test('handles storage quota exceeded');
    test('works in Web Worker');
  });

  describe('SharedArrayBuffer', () => {
    test('works with SharedArrayBuffer available');
    test('falls back gracefully without SharedArrayBuffer');
  });

  describe('Multi-Tab Support', () => {
    test('broadcasts changes via BroadcastChannel');
    test('receives changes from other tabs');
    test('handles tab close during operation');
    test('leader election for cleanup tasks');
  });

  describe('Browser Compatibility', () => {
    test('Chrome 90+');
    test('Firefox 90+');
    test('Safari 15+');
    test('Edge 90+');
  });
});
```

```typescript
// Location: tests/adapters/capacitor.spec.ts

describe('Capacitor Adapter', () => {

  describe('Native SQLite', () => {
    test('creates database in app documents');
    test('uses native SQLite (not WASM)');
    test('handles app backgrounding');
    test('handles low memory warnings');
  });

  describe('Platform Specific', () => {
    test('iOS - correct file location');
    test('iOS - excluded from iCloud backup');
    test('Android - correct file location');
    test('Android - handles permissions');
  });

  describe('Encryption', () => {
    test('encrypts database with password');
    test('fails gracefully with wrong password');
    test('allows password change');
  });
});
```

```typescript
// Location: tests/adapters/tauri.spec.ts

describe('Tauri Adapter', () => {

  describe('Native SQLite', () => {
    test('creates database in app data directory');
    test('uses native SQLite');
    test('handles app quit during operation');
  });

  describe('Platform Specific', () => {
    test('Windows - correct file location');
    test('macOS - correct file location');
    test('Linux - correct file location');
  });
});
```

#### Category 5: Performance Tests

```typescript
// Location: tests/performance.spec.ts

describe('Performance Benchmarks', () => {

  describe('Write Performance', () => {
    benchmark('single document insert', async () => {
      await collection.insert(generateDoc());
    }, { target: 5 }); // < 5ms p95

    benchmark('bulk insert 100 documents', { target: 100 });
    benchmark('bulk insert 1000 documents', { target: 500 });
    benchmark('bulk insert 10000 documents', { target: 5000 });

    benchmark('single document update', { target: 5 });
    benchmark('single document delete', { target: 5 });
  });

  describe('Read Performance', () => {
    benchmark('findOne by primary key', { target: 2 });
    benchmark('findMany by primary keys (100)', { target: 20 });

    benchmark('query with indexed field', { target: 50 });
    benchmark('query with non-indexed field', { target: 200 });
    benchmark('query with compound conditions', { target: 100 });
    benchmark('query with sort', { target: 100 });
    benchmark('query with skip/limit', { target: 50 });
  });

  describe('Database Lifecycle', () => {
    benchmark('database open (cold)', { target: 200 });
    benchmark('database open (warm)', { target: 50 });
    benchmark('database close', { target: 50 });
  });

  describe('Memory Usage', () => {
    test('no memory leak on repeated operations');
    test('memory released on database close');
    test('handles large result sets without OOM');
  });
});
```

#### Category 6: Integration Tests

```typescript
// Location: tests/integration.spec.ts

describe('RxDB Integration', () => {

  describe('With CRDT Plugin', () => {
    test('stores CRDT operations correctly');
    test('applies CRDT merge on conflict');
    test('handles concurrent CRDT updates');
  });

  describe('With Replication', () => {
    test('provides correct checkpoint format');
    test('getChangedDocumentsSince works correctly');
    test('handles replication conflicts');
  });

  describe('With Encryption Plugin', () => {
    test('encrypts specified fields');
    test('queries work on encrypted data');
  });

  describe('Schema Migration', () => {
    test('handles schema version upgrade');
    test('migrates data correctly');
    test('handles migration failure gracefully');
  });
});
```

#### Category 7: Error Handling Tests

```typescript
// Location: tests/error-handling.spec.ts

describe('Error Handling', () => {

  describe('Write Errors', () => {
    test('conflict error (409) - document modified');
    test('validation error (422) - schema violation');
    test('attachment error (510) - missing attachment');
    test('returns correct error format');
    test('partial success in bulk operations');
  });

  describe('Storage Errors', () => {
    test('handles database corruption');
    test('handles disk full');
    test('handles permission denied');
    test('handles concurrent access violations');
  });

  describe('Recovery', () => {
    test('recovers from crashed transaction');
    test('recovers from partial write');
    test('maintains consistency after error');
  });
});
```

#### Category 8: Security Tests

```typescript
// Location: tests/security.spec.ts

describe('Security', () => {

  describe('SQL Injection Prevention', () => {
    test('escapes string values');
    test('escapes field names');
    test('escapes table names');
    test('handles malicious query selectors');
  });

  describe('Data Isolation', () => {
    test('collections cannot access each other');
    test('databases cannot access each other');
  });
});
```

---

## Implementation Phases

### Phase 0: Project Setup (Week 1)

**Goal**: Establish project infrastructure

- [ ] Initialize npm package
- [ ] Configure TypeScript
- [ ] Configure ESLint + Prettier
- [ ] Configure Vitest for testing
- [ ] Set up GitHub repository
- [ ] Configure CI/CD (GitHub Actions)
- [ ] Create project documentation structure
- [ ] Set up changesets for versioning

**Deliverables**:
- Empty but fully configured project
- CI running (even with no tests)
- README with project vision

### Phase 1: Core Types & Interfaces (Week 1-2)

**Goal**: Define all TypeScript types and interfaces

- [ ] Define SQLiteAdapter interface
- [ ] Define configuration types
- [ ] Define internal types
- [ ] Export public API types
- [ ] Write type tests

**Deliverables**:
- `src/types/index.ts` - All type definitions
- `src/adapter/interface.ts` - SQLiteAdapter interface
- Type-only package (no implementation)

### Phase 2: Mango-to-SQL Translator (Week 2-3)

**Goal**: Build query translation layer

- [ ] Implement selector translation
- [ ] Implement sort translation
- [ ] Implement pagination
- [ ] Handle all Mango operators
- [ ] Add SQL injection protection
- [ ] Write comprehensive tests

**Deliverables**:
- `src/mango-to-sql/index.ts` - Query translator
- 100% test coverage on translator
- Documentation of supported operators

### Phase 3: RxStorageInstance Implementation (Week 3-5)

**Goal**: Implement core storage instance

- [ ] Implement bulkWrite
- [ ] Implement findDocumentsById
- [ ] Implement query
- [ ] Implement count
- [ ] Implement changeStream
- [ ] Implement getAttachmentData
- [ ] Implement cleanup
- [ ] Implement close/remove
- [ ] Write tests against mock adapter

**Deliverables**:
- `src/rx-storage-instance-sqlite.ts`
- Tests with mock SQLite adapter
- Documentation of each method

### Phase 4: Browser Adapter (Week 5-7)

**Goal**: Implement browser SQLite adapter with OPFS

- [ ] Set up @sqlite.org/sqlite-wasm
- [ ] Implement OPFS persistence
- [ ] Implement Web Worker execution
- [ ] Implement BroadcastChannel for multi-tab
- [ ] Handle SharedArrayBuffer requirements
- [ ] Write browser-specific tests
- [ ] Create example app

**Deliverables**:
- `src/adapters/browser/index.ts`
- Browser example in `examples/browser/`
- Browser compatibility documentation

### Phase 5: Capacitor Adapter (Week 7-8)

**Goal**: Implement Capacitor SQLite adapter

- [ ] Set up @capacitor-community/sqlite
- [ ] Implement adapter methods
- [ ] Handle iOS-specific requirements
- [ ] Handle Android-specific requirements
- [ ] Write Capacitor-specific tests
- [ ] Create example app

**Deliverables**:
- `src/adapters/capacitor/index.ts`
- Capacitor example in `examples/capacitor/`
- Mobile platform documentation

### Phase 6: Tauri Adapter (Week 8-9)

**Goal**: Implement Tauri SQLite adapter

- [ ] Set up @tauri-apps/plugin-sql
- [ ] Implement adapter methods
- [ ] Handle platform-specific paths
- [ ] Write Tauri-specific tests
- [ ] Create example app

**Deliverables**:
- `src/adapters/tauri/index.ts`
- Tauri example in `examples/tauri/`
- Desktop platform documentation

### Phase 7: RxDB Test Suite (Week 9-10)

**Goal**: Pass all official RxDB storage tests

- [ ] Run RxDB test suite
- [ ] Fix any failing tests
- [ ] Document any intentional deviations
- [ ] Performance optimization pass

**Deliverables**:
- All RxDB tests passing
- Performance benchmark results
- Compatibility report

### Phase 8: Documentation & Examples (Week 10-11)

**Goal**: Complete documentation for release

- [ ] API reference documentation
- [ ] Migration guides
- [ ] Troubleshooting guide
- [ ] Performance tuning guide
- [ ] Complete all examples
- [ ] Record video tutorials

**Deliverables**:
- Complete documentation site
- Example apps for all platforms
- Video content (optional)

### Phase 9: Beta Release (Week 11-12)

**Goal**: Public beta for community testing

- [ ] Publish to npm as beta
- [ ] Announce on RxDB Discord
- [ ] Announce on relevant subreddits
- [ ] Collect feedback
- [ ] Fix reported issues

**Deliverables**:
- npm package (beta)
- Community feedback incorporated

### Phase 10: Stable Release (Week 12+)

**Goal**: Production-ready 1.0 release

- [ ] Final bug fixes
- [ ] Performance validation
- [ ] Security audit
- [ ] Publish 1.0.0
- [ ] Ongoing maintenance plan

**Deliverables**:
- npm package (stable)
- Long-term support commitment

---

## API Reference

### Installation

```bash
# Core package
npm install @basepurpose/rxdb-sqlite

# Platform-specific peer dependencies
# Browser: nothing extra needed
# Capacitor: npm install @capacitor-community/sqlite
# Tauri: configured via Cargo.toml
```

### Basic Usage

```typescript
import { createRxDatabase } from 'rxdb';
import { getRxStorageSQLiteCommunity } from '@basepurpose/rxdb-sqlite';

// Browser
const db = await createRxDatabase({
  name: 'mydb',
  storage: getRxStorageSQLiteCommunity()
});

// Capacitor
import { getRxStorageSQLiteCommunity } from '@basepurpose/rxdb-sqlite/capacitor';

const db = await createRxDatabase({
  name: 'mydb',
  storage: getRxStorageSQLiteCommunity()
});

// Tauri
import { getRxStorageSQLiteCommunity } from '@basepurpose/rxdb-sqlite/tauri';

const db = await createRxDatabase({
  name: 'mydb',
  storage: getRxStorageSQLiteCommunity()
});
```

### Configuration Options

```typescript
interface SQLiteStorageOptions {
  /**
   * Enable debug logging
   * @default false
   */
  debug?: boolean;

  /**
   * SQLite PRAGMA settings
   */
  pragma?: {
    journal_mode?: 'DELETE' | 'TRUNCATE' | 'PERSIST' | 'MEMORY' | 'WAL' | 'OFF';
    synchronous?: 'OFF' | 'NORMAL' | 'FULL' | 'EXTRA';
    cache_size?: number;
    temp_store?: 'DEFAULT' | 'FILE' | 'MEMORY';
  };

  /**
   * Browser-specific options
   */
  browser?: {
    /**
     * Use OPFS for persistence (recommended)
     * @default true
     */
    useOPFS?: boolean;

    /**
     * Path to SQLite WASM file
     * @default auto-detected
     */
    wasmPath?: string;
  };

  /**
   * Capacitor-specific options
   */
  capacitor?: {
    /**
     * Enable database encryption
     */
    encryption?: {
      enabled: boolean;
      password: string;
    };
  };
}
```

---

## Platform Adapters

### Browser Adapter

**Requirements**:
- Modern browser with OPFS support
- HTTPS or localhost (for SharedArrayBuffer)
- Cross-Origin-Opener-Policy: same-origin
- Cross-Origin-Embedder-Policy: require-corp

**Features**:
- OPFS persistence (survives cache clear)
- Web Worker execution (non-blocking)
- Multi-tab support via BroadcastChannel
- Fallback to in-memory if OPFS unavailable

### Capacitor Adapter

**Requirements**:
- @capacitor-community/sqlite installed
- iOS 13+ or Android API 26+
- Capacitor 5+

**Features**:
- Native SQLite performance
- Optional encryption
- Background operation support
- Proper file system location

### Tauri Adapter

**Requirements**:
- @tauri-apps/plugin-sql configured
- Tauri 2.0+

**Features**:
- Native SQLite via sqlx
- Platform-appropriate data directory
- Full desktop OS support

---

## Performance Benchmarks

Benchmarks run on reference hardware:
- Browser: M1 MacBook Pro, Chrome 120
- Capacitor: iPhone 14, iOS 17 / Pixel 7, Android 14
- Tauri: M1 MacBook Pro, macOS 14

Results will be published in `/benchmarks/` directory.

---

## Release Checklist

Before any release:

- [ ] All tests passing
- [ ] No TypeScript errors
- [ ] No ESLint errors
- [ ] Performance benchmarks meet targets
- [ ] Documentation updated
- [ ] CHANGELOG updated
- [ ] Version bumped appropriately
- [ ] Security review completed
- [ ] Bundle size checked

---

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md) for guidelines.

## License

MIT License - Free for everyone, forever.

---

## Acknowledgments

- [RxDB](https://rxdb.info) - The excellent database this storage supports
- [@sqlite.org/sqlite-wasm](https://sqlite.org/wasm) - Official SQLite WASM
- [@capacitor-community/sqlite](https://github.com/capacitor-community/sqlite) - Capacitor SQLite plugin
- [@tauri-apps/plugin-sql](https://v2.tauri.app/plugin/sql/) - Tauri SQL plugin
- The entire local-first community
