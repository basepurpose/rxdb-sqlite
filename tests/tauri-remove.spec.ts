/**
 * Tauri adapter: remove() deletes the file the plugin opened.
 *
 * tauri-plugin-sql joins the path after `sqlite:` onto the app config
 * directory (an absolute path replaces it). remove() used to delete
 * `${appDataDir()}${name}.db` instead: another directory on some platforms,
 * no path separator on all of them, and customPath ignored. It swallowed the
 * error, so the database file stayed while removal reported success.
 */
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdtempSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fakePlugin } from './helpers/fake-tauri-plugin-sql.js';
import { TauriSQLiteAdapter } from '../src/adapters/tauri/index.js';

const fsState = { removed: [] as string[], failWith: null as string | null };

vi.mock('@tauri-apps/plugin-sql', () => import('./helpers/fake-tauri-plugin-sql.js'));
vi.mock('@tauri-apps/api/path', () => ({
  appConfigDir: async () => fakePlugin.dir,
  isAbsolute: async (p: string) => isAbsolute(p),
  join: async (...parts: string[]) => join(...parts),
}));
vi.mock('@tauri-apps/plugin-fs', () => ({
  // Errors worded as the plugin's Rust side words them.
  remove: async (path: string) => {
    if (fsState.failWith) throw new Error(fsState.failWith);
    if (!existsSync(path)) throw new Error(`failed to remove path: ${path}: No such file or directory (os error 2)`);
    unlinkSync(path);
    fsState.removed.push(path);
  },
}));

async function openWithData(name: string, options: object = {}) {
  const adapter = new TauriSQLiteAdapter();
  await adapter.open(name, options as any);
  await adapter.exec('CREATE TABLE t (id TEXT PRIMARY KEY)');
  await adapter.exec('INSERT INTO t VALUES (?)', ['a']);
  return adapter;
}

describe('Tauri adapter remove()', () => {
  beforeEach(() => {
    fakePlugin.reset();
    fsState.removed = [];
    fsState.failWith = null;
  });
  afterEach(() => fakePlugin.reset());

  test('deletes the database file from the app config directory, with its WAL files', async () => {
    const name = `remove-${Date.now()}`;
    const file = join(fakePlugin.dir, `${name}.db`);
    const adapter = await openWithData(name);
    expect(existsSync(file)).toBe(true);

    await adapter.remove();

    expect(existsSync(file)).toBe(false);
    expect(existsSync(`${file}-wal`)).toBe(false);
    expect(existsSync(`${file}-shm`)).toBe(false);
    expect(fsState.removed).toContain(file);
  });

  test('uses customPath, relative to the config directory or absolute', async () => {
    const relativeName = `remove-rel-${Date.now()}`;
    const sub = mkdtempSync(join(fakePlugin.dir, 'sub-'));
    const relative = sub.slice(fakePlugin.dir.length + 1);
    const a = await openWithData(relativeName, { tauri: { customPath: relative } });
    await a.remove();
    expect(existsSync(join(sub, `${relativeName}.db`))).toBe(false);
    expect(fsState.removed).toContain(join(fakePlugin.dir, relative, `${relativeName}.db`));

    const absoluteDir = mkdtempSync(join(tmpdir(), 'tauri-abs-'));
    const absoluteName = `remove-abs-${Date.now()}`;
    const b = await openWithData(absoluteName, { tauri: { customPath: absoluteDir } });
    await b.remove();
    expect(existsSync(join(absoluteDir, `${absoluteName}.db`))).toBe(false);
  });

  test('a database file that is already gone is not an error', async () => {
    const name = `remove-gone-${Date.now()}`;
    const adapter = await openWithData(name);
    await adapter.close();
    for (const suffix of ['', '-wal', '-shm']) {
      const f = join(fakePlugin.dir, `${name}.db${suffix}`);
      if (existsSync(f)) unlinkSync(f);
    }
    await expect(adapter.remove()).resolves.toBeUndefined();
  });

  test('a file that cannot be removed is reported, not swallowed', async () => {
    const name = `remove-denied-${Date.now()}`;
    const adapter = await openWithData(name);
    fsState.failWith = 'forbidden path: not allowed on the configured scope';
    await expect(adapter.remove()).rejects.toThrow(/forbidden path/);
    expect(existsSync(join(fakePlugin.dir, `${name}.db`))).toBe(true);
  });
});
