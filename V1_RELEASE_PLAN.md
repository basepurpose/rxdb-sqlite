# RxDB SQLite Community Plugin - v1.0 Release Plan

## Overview

This document outlines everything required to ship a production-ready v1.0 release of the RxDB SQLite Community Plugin. The goal is a storage adapter that developers can trust for production applications across Browser, Capacitor, Tauri, and Node.js platforms.

**Current State:** 276 passing tests, solid core implementation, better query performance than official trial version.

**Target:** Complete, production-ready storage with all RxDB features working correctly.

---

## Phase 1: Critical Fixes (Must Complete)

### 1.1 Implement Attachment Write Support

**File:** `src/rx-storage-instance-sqlite.ts`

**Current State:** Attachment table exists, `getAttachmentData()` works, but `bulkWrite()` doesn't write attachments.

**Required Changes:**

1. In `bulkWrite()`, after writing the document, process `_attachments`:
   - Compare new attachments with previous attachments
   - INSERT new attachments
   - UPDATE changed attachments (different digest)
   - DELETE removed attachments

2. Handle attachment data formats:
   - Base64 string (most common)
   - Blob (browser)
   - Buffer (Node.js)

3. Update `remove()` to also clean up attachments when collection is removed.

**Tests to Add:**
- Write attachment with document insert
- Update attachment data
- Remove attachment from document
- Multiple attachments per document
- Large attachments (1MB+)
- Attachment with special characters in ID
- Concurrent attachment operations

### 1.2 Register REGEXP Function in All Adapters

**Files:**
- `src/adapters/browser/index.ts`
- `src/adapters/capacitor/index.ts`
- `src/adapters/tauri/index.ts`

**Current State:** Only `better-sqlite3` test adapter has REGEXP. Production adapters will fail on regex queries.

**Required Changes:**

For Browser adapter (sqlite-wasm supports custom functions):
```typescript
// After opening database
this._db.createFunction('REGEXP', (pattern, value) => {
    if (value === null || pattern === null) return 0;
    try {
        return new RegExp(pattern).test(value) ? 1 : 0;
    } catch { return 0; }
}, { deterministic: true });
```

For Capacitor adapter: Check if custom functions are supported. If not, document limitation.

For Tauri adapter: Tauri's SQL plugin may not support custom functions - document limitation or find workaround.

**Fallback:** The Mango-to-SQL translator already has LIKE fallback for simple patterns. Document which regex patterns work on which platforms.

---

## Phase 2: Additional Adapters

### 2.1 Node.js Adapter (better-sqlite3)

**Purpose:** Server-side rendering, CLI tools, testing, Electron apps.

**File to Create:** `src/adapters/node/index.ts`

**Implementation:**
```typescript
import Database from 'better-sqlite3';

export class NodeSQLiteAdapter extends BaseSQLiteAdapter {
    readonly name = 'node-better-sqlite3';
    private _db: Database.Database | null = null;

    async open(databaseName: string, options?: SQLiteStorageOptions): Promise<void> {
        const dbPath = options?.node?.path
            ? `${options.node.path}/${databaseName}.db`
            : ':memory:';

        this._db = new Database(dbPath);
        // Apply PRAGMAs...
        // Register REGEXP function...
    }
    // ... rest of implementation
}
```

**Tests:** Can reuse existing test suite since it already uses better-sqlite3.

### 2.2 Expo SQLite Adapter (React Native)

**Purpose:** React Native apps using Expo.

**File to Create:** `src/adapters/expo/index.ts`

**Dependencies:** `expo-sqlite`

**Note:** Expo SQLite has async API similar to Capacitor. Implementation pattern will be similar.

### 2.3 React Native Quick SQLite Adapter

**Purpose:** React Native apps not using Expo.

**File to Create:** `src/adapters/react-native/index.ts`

**Dependencies:** `react-native-quick-sqlite` or `@op-engineering/op-sqlite`

**Note:** These are synchronous APIs, similar to better-sqlite3.

### 2.4 Bun SQLite Adapter

**Purpose:** Bun runtime (uses built-in SQLite).

**File to Create:** `src/adapters/bun/index.ts`

**Implementation:** Bun has `bun:sqlite` built-in with API similar to better-sqlite3.

### Adapter Priority Order

1. **Node.js** (HIGH) - Enables SSR, testing, Electron
2. **Expo** (MEDIUM) - Large React Native audience
3. **React Native** (MEDIUM) - Non-Expo React Native apps
4. **Bun** (LOW) - Niche but growing

---

## Phase 3: Test Coverage Improvements

### 3.1 RxDB Integration Tests

**Purpose:** Verify the plugin works correctly with actual RxDB, not just the storage interface.

**File to Create:** `tests/integration/rxdb-integration.spec.ts`

**Tests:**
```typescript
describe('RxDB Integration', () => {
    it('creates a database with SQLite storage');
    it('creates collections with schemas');
    it('performs CRUD through RxDB API');
    it('queries work through RxDB query builder');
    it('subscriptions receive change events');
    it('handles schema migrations');
    it('works with RxDB plugins (encryption, compression)');
});
```

### 3.2 Replication Tests

**Purpose:** Verify replication works correctly.

**File to Create:** `tests/integration/replication.spec.ts`

**Tests:**
- `getChangedDocumentsSince()` returns correct documents
- Checkpoint tracking is accurate
- Deleted documents are included in replication
- Handles high-frequency changes

### 3.3 Multi-Instance Tests

**Purpose:** Verify multiple storage instances on same database work correctly.

**File to Create:** `tests/integration/multi-instance.spec.ts`

**Tests:**
- Multiple collections on same database
- Concurrent writes to different collections
- Connection pooling works correctly
- Cleanup when last instance closes

### 3.4 Schema Index Tests

**Purpose:** Verify indexes are created and used correctly.

**File to Create:** `tests/integration/indexes.spec.ts`

**Tests:**
- Indexes created from schema
- Compound indexes work
- Queries use indexes (check EXPLAIN QUERY PLAN)
- Index on nested fields

### 3.5 Cleanup/Tombstone Tests

**Purpose:** Verify cleanup() works correctly.

**File to Add to:** `tests/integration/crud.spec.ts`

**Tests:**
- Cleanup removes old deleted documents
- Cleanup respects minimumDeletedTime
- Cleanup doesn't affect non-deleted documents
- Multiple cleanup calls are idempotent

### 3.6 Platform-Specific Adapter Tests

**Purpose:** Test each adapter in its actual environment.

**Approach:**
1. Create example apps for each platform
2. Run E2E tests using platform-appropriate tools:
   - Browser: Playwright
   - Capacitor: Appium or Detox
   - Tauri: Tauri's test utilities
   - Node: Regular Vitest

**Minimum Tests per Platform:**
- Open/close database
- CRUD operations
- Query with index
- Persistence (data survives restart)
- Concurrent transactions

---

## Phase 4: Error Handling & Edge Cases

### 4.1 Improve Error Messages

**Files:** All adapter files, `rx-storage-instance-sqlite.ts`

**Changes:**
- Include context in error messages (database name, collection name, operation)
- Use RxDB error codes where appropriate
- Provide actionable guidance in error messages

### 4.2 Handle Platform-Specific Edge Cases

**Browser:**
- OPFS quota exceeded → Throw with clear message
- SharedArrayBuffer not available → Warn about performance
- Private browsing mode → Warn about persistence

**Capacitor:**
- Permission denied → Clear error message
- Database locked → Retry with backoff
- App backgrounded during transaction → Handle gracefully

**Tauri:**
- File system permissions → Clear error message
- Database file corruption → Attempt recovery or clear error

### 4.3 Input Validation

**Add validation for:**
- Database name (no special characters that could cause path issues)
- Collection name (valid SQL identifier)
- Document size (warn if approaching SQLite limits)
- Query complexity (warn if no index can be used)

---

## Phase 5: Performance & Optimization

### 5.1 Prepared Statement Caching

**Purpose:** Avoid re-preparing common queries.

**Implementation:**
- Cache prepared statements for common operations:
  - `SELECT * FROM table WHERE id = ?`
  - `INSERT INTO table VALUES (...)`
  - `UPDATE table SET ... WHERE id = ?`
- Clear cache on close

### 5.2 Batch Insert Optimization

**Current:** Each document in bulkWrite is inserted individually.

**Optimization:**
- Use multi-row INSERT for inserts (no previous)
- Use UPSERT where supported
- Batch existence checks

### 5.3 Query Performance Validation

**Add:** Query explain analysis to detect full table scans.

```typescript
if (this.devMode) {
    const plan = await this.adapter.query(`EXPLAIN QUERY PLAN ${sql}`, params);
    if (plan.includes('SCAN')) {
        console.warn(`Query may be slow (full table scan): ${sql}`);
    }
}
```

---

## Phase 6: Documentation

### 6.1 API Documentation

**Create:** `docs/api.md`

**Contents:**
- `getRxStorageSQLiteCommunity(options)` - all options documented
- Adapter-specific options
- PRAGMA settings
- Type definitions

### 6.2 Platform Guides

**Create:**
- `docs/browser.md` - OPFS requirements, headers needed, fallback behavior
- `docs/capacitor.md` - Plugin setup, encryption, iOS/Android differences
- `docs/tauri.md` - Rust plugin setup, file locations
- `docs/node.md` - File paths, in-memory options

### 6.3 Migration Guide

**Create:** `docs/migration.md`

**Contents:**
- Migrating from other RxDB storage adapters
- Migrating from official SQLite trial
- Data export/import

### 6.4 Troubleshooting Guide

**Create:** `docs/troubleshooting.md`

**Contents:**
- Common errors and solutions
- Performance debugging
- Platform-specific issues

---

## Phase 7: Package & Release

### 7.1 Package Configuration

**Update:** `package.json`

```json
{
    "name": "@basepurpose/rxdb-sqlite",
    "version": "1.0.0",
    "exports": {
        ".": {
            "import": "./dist/esm/index.js",
            "require": "./dist/cjs/index.js",
            "types": "./dist/types/index.d.ts"
        },
        "./adapters/browser": "...",
        "./adapters/capacitor": "...",
        "./adapters/tauri": "...",
        "./adapters/node": "..."
    },
    "peerDependencies": {
        "rxdb": ">=15.0.0"
    },
    "peerDependenciesMeta": {
        "@sqlite.org/sqlite-wasm": { "optional": true },
        "@capacitor-community/sqlite": { "optional": true },
        "@tauri-apps/plugin-sql": { "optional": true },
        "better-sqlite3": { "optional": true }
    }
}
```

### 7.2 Build Verification

**Ensure:**
- ESM build works
- CJS build works
- TypeScript types are correct
- Tree-shaking works (unused adapters not bundled)

### 7.3 Example Projects

**Create:**
- `examples/browser-vite/` - Vite + WASM SQLite
- `examples/capacitor-react/` - Capacitor + React
- `examples/tauri-svelte/` - Tauri + Svelte
- `examples/node-express/` - Node.js + Express

### 7.4 CI/CD

**Setup:**
- Run tests on push
- Build verification
- Publish to npm on release tag

---

## Implementation Order

### Week 1: Critical Fixes
- [ ] 1.1 Attachment write support
- [ ] 1.2 REGEXP function in adapters

### Week 2: Node.js Adapter & Tests
- [ ] 2.1 Node.js adapter
- [ ] 3.1 RxDB integration tests
- [ ] 3.2 Replication tests
- [ ] 3.3 Multi-instance tests

### Week 3: Additional Tests & Error Handling
- [ ] 3.4 Schema index tests
- [ ] 3.5 Cleanup tests
- [ ] 4.1 Improve error messages
- [ ] 4.2 Platform edge cases
- [ ] 4.3 Input validation

### Week 4: Documentation & Release Prep
- [ ] 6.1 API documentation
- [ ] 6.2 Platform guides
- [ ] 7.1 Package configuration
- [ ] 7.2 Build verification
- [ ] 7.3 At least one example project

### Post v1.0: Additional Adapters
- [ ] 2.2 Expo adapter
- [ ] 2.3 React Native adapter
- [ ] 2.4 Bun adapter
- [ ] 5.x Performance optimizations

---

## Success Criteria for v1.0

1. **All 276+ tests passing**
2. **Attachment read AND write working**
3. **At least 4 adapters: Browser, Capacitor, Tauri, Node.js**
4. **RxDB integration tests passing**
5. **Complete API documentation**
6. **At least one example project per platform**
7. **No known critical bugs**
8. **Clear documentation of limitations**

---

## Known Limitations (to document, not fix for v1.0)

1. **Multi-tab synchronization** - Not implemented. Use single tab or coordinate externally.
2. **Field-level encryption** - Not implemented. Use RxDB encryption plugin instead.
3. **Full-text search** - Not implemented. Use application-level search or SQLite FTS separately.
4. **$regex limitations** - Complex patterns may not work on all platforms. Document per-platform behavior.
5. **$where operator** - Not supported (would require JS execution in SQLite).
6. **Automatic conflict resolution** - Conflicts return errors; resolution is application responsibility.

---

## Appendix: Files to Create/Modify

### New Files
- `src/adapters/node/index.ts`
- `tests/integration/rxdb-integration.spec.ts`
- `tests/integration/replication.spec.ts`
- `tests/integration/multi-instance.spec.ts`
- `tests/integration/indexes.spec.ts`
- `docs/api.md`
- `docs/browser.md`
- `docs/capacitor.md`
- `docs/tauri.md`
- `docs/node.md`
- `docs/migration.md`
- `docs/troubleshooting.md`
- `examples/browser-vite/`
- `examples/node-express/`

### Files to Modify
- `src/rx-storage-instance-sqlite.ts` (attachment writes)
- `src/adapters/browser/index.ts` (REGEXP)
- `src/adapters/capacitor/index.ts` (REGEXP if possible, error handling)
- `src/adapters/tauri/index.ts` (REGEXP if possible, error handling)
- `src/rx-storage-sqlite.ts` (input validation)
- `src/types/index.ts` (new adapter options)
- `package.json` (exports, peer deps)
- `README.md` (updated docs)
- `tests/integration/crud.spec.ts` (cleanup tests)
- `tests/integration/attachments.spec.ts` (write tests)
