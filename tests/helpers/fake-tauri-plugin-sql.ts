/**
 * A stand-in for @tauri-apps/plugin-sql that keeps its connection model.
 *
 * The real plugin (plugins/sql/src/wrapper.rs) opens SQLite with sqlx's
 * `Pool::connect`, i.e. default pool options: up to 10 connections, opened on
 * demand. Every `execute`/`select` IPC call checks out whichever connection is
 * idle (sqlx keeps idle connections in a FIFO queue), runs, and gives it back.
 * Nothing pins two calls to the same connection.
 *
 * Here each pooled connection is a real better-sqlite3 connection to one file,
 * so SQLite's own rules (locks, "cannot commit - no transaction is active", a
 * transaction left open on a connection) apply as on a device. Each call holds
 * its connection for a short random moment, as the IPC round trip does, so
 * concurrent calls spread over the pool the way they do in the app.
 *
 * Like sqlx, `execute` runs every statement in a multi-statement string, in
 * order, binding plain `?` parameters positionally across them, and stops at
 * the first statement that fails.
 */
import Database from 'better-sqlite3';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

type Conn = InstanceType<typeof Database>;

export const fakePlugin = {
  /** sqlx's max_connections for the next load(); the plugin's default is 10. */
  maxConnections: 10,
  /** Milliseconds SQLite waits on a lock (sqlx's busy_timeout). Short: an orphaned lock is never released. */
  busyTimeoutMs: 50,
  dir: mkdtempSync(join(tmpdir(), 'fake-tauri-sql-')),
  /** Every statement run, with the id of the pooled connection that ran it. */
  log: [] as { conn: number; sql: string }[],
  pools: [] as Pool[],
  /** Make a statement fail with an SQLite error, as a locked table or a full disk does. */
  failOn: null as ((sql: string) => boolean) | null,
  reset() {
    for (const p of this.pools) p.closeAll();
    this.pools = [];
    this.log = [];
    this.maxConnections = 10;
    this.failOn = null;
  },
};

const pause = () => new Promise((r) => setTimeout(r, Math.random() * 2));

class Pool {
  private all: { id: number; db: Conn }[] = [];
  private idle: { id: number; db: Conn }[] = [];
  private waiters: ((c: { id: number; db: Conn }) => void)[] = [];
  closed = false;

  constructor(
    readonly file: string,
    readonly max: number
  ) {}

  private async acquire() {
    const c = this.idle.shift();
    if (c) return c;
    if (this.all.length < this.max) {
      const db = new Database(this.file, { timeout: fakePlugin.busyTimeoutMs });
      const conn = { id: this.all.length + 1, db };
      this.all.push(conn);
      return conn;
    }
    return new Promise<{ id: number; db: Conn }>((resolve) => this.waiters.push(resolve));
  }

  private release(c: { id: number; db: Conn }) {
    const next = this.waiters.shift();
    if (next) next(c);
    else this.idle.push(c);
  }

  async run<T>(fn: (c: { id: number; db: Conn }) => T): Promise<T> {
    if (this.closed) throw new Error('error returned from database: pool closed');
    const c = await this.acquire();
    try {
      await pause(); // the IPC round trip: the connection is busy meanwhile
      return fn(c);
    } finally {
      this.release(c);
    }
  }

  closeAll() {
    this.closed = true;
    for (const c of this.all) c.db.close();
  }

  /** Leave a transaction open on an idle connection, as a failure elsewhere can. */
  leaveTransactionOpen() {
    const c = this.idle[0];
    if (!c) throw new Error('no idle connection');
    c.db.exec('BEGIN');
    return c.id;
  }

  /** Connections that still have a transaction open (none should, between calls). */
  openTransactions() {
    return this.all.filter((c) => c.db.inTransaction).map((c) => c.id);
  }
}

/** Split a multi-statement string at top-level semicolons; count each part's `?` parameters. */
function splitStatements(sql: string): { sql: string; params: number }[] {
  const out: { sql: string; params: number }[] = [];
  let cur = '';
  let params = 0;
  let quote: string | null = null;
  for (const ch of sql) {
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
    } else if (ch === '?') {
      params++;
    } else if (ch === ';') {
      if (cur.trim()) out.push({ sql: cur.trim(), params });
      cur = '';
      params = 0;
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push({ sql: cur.trim(), params });
  return out;
}

const toSqlite = (v: unknown) => (typeof v === 'boolean' ? (v ? 1 : 0) : v === undefined ? null : v);

export default class FakeTauriDatabase {
  private constructor(
    readonly path: string,
    private pool: Pool
  ) {}

  static async load(path: string) {
    // As the plugin's path_mapper: the path after `sqlite:` is pushed onto the
    // app config directory (fakePlugin.dir), so an absolute path replaces it.
    const rest = path.replace(/^sqlite:/, '');
    const file = isAbsolute(rest) ? rest : join(fakePlugin.dir, rest);
    const pool = new Pool(file, fakePlugin.maxConnections);
    fakePlugin.pools.push(pool);
    return new FakeTauriDatabase(path, pool);
  }

  get pooled() {
    return this.pool;
  }

  async execute(sql: string, params: unknown[] = []) {
    return this.pool.run(({ id, db }) => {
      let used = 0;
      let rowsAffected = 0;
      let lastInsertId = 0;
      for (const s of splitStatements(sql)) {
        fakePlugin.log.push({ conn: id, sql: s.sql });
        if (fakePlugin.failOn?.(s.sql)) throw new Error('error returned from database: (code: 6) database table is locked');
        const args = params.slice(used, used + s.params).map(toSqlite);
        used += s.params;
        const r = db.prepare(s.sql).run(...args);
        rowsAffected += r.changes;
        lastInsertId = Number(r.lastInsertRowid);
      }
      return { rowsAffected, lastInsertId };
    });
  }

  async select<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return this.pool.run(({ id, db }) => {
      fakePlugin.log.push({ conn: id, sql });
      return db.prepare(sql).all(...params.map(toSqlite)) as T[];
    });
  }

  async close() {
    this.pool.closeAll();
    return true;
  }
}
