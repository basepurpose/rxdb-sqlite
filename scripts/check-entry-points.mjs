/**
 * Loads every entry point of the built package the way a user does, by
 * package name through package.json's "exports", with import and require.
 * Run after a build.
 */
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
let failed = false;

for (const entry of Object.keys(pkg.exports)) {
  const name = pkg.name + entry.slice(1);
  for (const [how, load] of [
    ['import', () => import(name)],
    ['require', () => require(name)],
  ]) {
    try {
      const { getRxStorageSQLite } = await load();
      if (typeof getRxStorageSQLite !== 'function') throw new Error('no getRxStorageSQLite export');
      if (entry !== '.' && getRxStorageSQLite().name !== 'sqlite') throw new Error('not a storage');
    } catch (err) {
      failed = true;
      console.error(`${how} ${name}: ${err.message}`);
    }
  }
}

if (failed) process.exit(1);
console.log(`All ${Object.keys(pkg.exports).length} entry points load with import and require.`);
