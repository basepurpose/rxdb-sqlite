# Changelog

All notable changes to this package. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the package uses [semantic versioning](https://semver.org/) (in 0.x, a minor version can change behavior).

## [0.2.1] - 2026-12-23

### Fixed

- **Every platform entry point exports `getRxStorageSQLite`** ([#12](https://github.com/basepurpose/rxdb-sqlite/pull/12)), as the README shows. Only `/react-native` did; importing it from `/browser`, `/node`, `/bun`, `/electron`, `/capacitor` or `/tauri` failed.
- **`require()` works.** Node read the CommonJS build as ES modules, so requiring any entry point failed with `exports is not defined in ES module scope`.
- **README:** the Quick Start called the main entry point without an adapter, which throws. It now uses a platform entry point.

## [0.2.0] - 2026-12-22

### Fixed

- **Tauri: writes on the stock `tauri-plugin-sql`** ([#1](https://github.com/basepurpose/rxdb-sqlite/issues/1), [#8](https://github.com/basepurpose/rxdb-sqlite/pull/8)). The plugin runs each call on any connection of a pool, so a transaction's statements spread over several connections and writes failed with `database is locked` or `cannot commit - no transaction is active`. Each write is now one plugin call (`BEGIN IMMEDIATE; …; COMMIT`). The `max_connections(1)` plugin patch is no longer needed.
- **Tauri: `remove()` deletes the database file** ([#9](https://github.com/basepurpose/rxdb-sqlite/pull/9)). It looked in the wrong directory and swallowed the error.
- **Composite primary keys** ([#2](https://github.com/basepurpose/rxdb-sqlite/pull/2)), as RxDB's replication-meta collections use. Without this, a schema migration of a replicated collection waited forever.
- **Change events for deleted documents** follow RxDB's rules ([#3](https://github.com/basepurpose/rxdb-sqlite/pull/3)). Live queries showed deleted documents after a replication pull.
- **React Native: one call at a time on the connection** ([#4](https://github.com/basepurpose/rxdb-sqlite/pull/4)). Concurrent migrations failed with `database table is locked`.
- **`bulkWrite` is all or nothing** ([#5](https://github.com/basepurpose/rxdb-sqlite/pull/5)). A row that failed with an SQL error left the rest of the write in place. Writes on a database are now queued, so one collection's rollback can't undo another's rows.
- **Connections are released once per storage instance**, also on `remove()` ([#6](https://github.com/basepurpose/rxdb-sqlite/pull/6)). After a schema migration the connection stayed open.
- **React Native: a failed `COMMIT` is rolled back** ([#11](https://github.com/basepurpose/rxdb-sqlite/pull/11)). The transaction stayed open, and later writes ran inside it: they were reported as saved, but were lost when the connection closed.
- **Creating a collection waits for other collections' writes** ([#11](https://github.com/basepurpose/rxdb-sqlite/pull/11)). Its `CREATE TABLE` could land in another collection's open transaction, and was undone if that write failed (`no such table`).

### Changed

- **`bulkWrite` reads, then writes in one batch.** It reads the rows it touches in one query, decides conflicts in memory, and applies all statements together. This is two round trips instead of about two per document.
- **Tauri `remove()` now throws** when the file can't be deleted, for example when `@tauri-apps/plugin-fs` is missing or `fs:allow-remove` isn't granted. Before, it reported success and left the file. A file that is already gone is still fine.
- **Development and CI** use RxDB 16 (`^16.21.1`) and Node 20, 22 and 24. The peer dependency is unchanged (`rxdb >=15`), and the code still works on RxDB 15. The Node adapter's `better-sqlite3` 12 needs Node 20 or later.

### Added

- **`SQLiteAdapter.executeBatch(statements)`**: an optional method that runs write statements atomically. Adapters without it run the batch in `transaction()`.
- **`tauri.maxConnections`**: the plugin's pool size, if you changed it (default 10).
- **`@tauri-apps/plugin-fs`** as an optional peer dependency, used by the Tauri adapter's `remove()`.
- **README: Tauri Notes.**

## [0.1.0] - 2026-04-29

Initial public release.

[0.2.1]: https://github.com/basepurpose/rxdb-sqlite/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/basepurpose/rxdb-sqlite/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/basepurpose/rxdb-sqlite/releases/tag/v0.1.0
