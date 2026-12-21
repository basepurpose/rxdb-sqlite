/**
 * Adapter Smoke Test
 *
 * A lightweight, portable test that verifies any SQLite adapter works correctly.
 *
 * This test can be run:
 * - In Node.js with the Node adapter
 * - In Bun with the Bun adapter
 * - Copy-pasted into React Native/Electron projects
 *
 * Usage:
 *   // Node.js
 *   npx tsx tests/adapter-smoke-test.ts
 *
 *   // Bun
 *   bun tests/adapter-smoke-test.ts
 *
 *   // Or import and run in your platform
 *   import { runAdapterSmokeTest } from './adapter-smoke-test';
 *   await runAdapterSmokeTest(myAdapter);
 */

import { pathToFileURL } from 'node:url';
import type { BaseSQLiteAdapter } from '../src/adapters/interface.js';

interface SmokeTestResult {
  passed: boolean;
  tests: Array<{
    name: string;
    passed: boolean;
    error?: string;
    duration: number;
  }>;
  summary: string;
}

/**
 * Run smoke tests against any SQLite adapter
 */
export async function runAdapterSmokeTest(
  adapter: BaseSQLiteAdapter,
  options: { verbose?: boolean } = {}
): Promise<SmokeTestResult> {
  const { verbose = true } = options;
  const results: SmokeTestResult['tests'] = [];
  const log = verbose ? console.log : () => {};

  const runTest = async (name: string, fn: () => Promise<void>) => {
    const start = performance.now();
    try {
      await fn();
      const duration = performance.now() - start;
      results.push({ name, passed: true, duration });
      log(`  ✓ ${name} (${duration.toFixed(1)}ms)`);
    } catch (err: any) {
      const duration = performance.now() - start;
      results.push({ name, passed: false, error: err.message, duration });
      log(`  ✗ ${name}: ${err.message}`);
    }
  };

  const assert: (condition: unknown, message: string) => asserts condition = (condition, message) => {
    if (!condition) throw new Error(message);
  };

  log(`\n▶ Testing adapter: ${adapter.name}`);
  log('─'.repeat(50));

  // ═══════════════════════════════════════════════════
  // CONNECTION LIFECYCLE
  // ═══════════════════════════════════════════════════
  log('\n📦 Connection Lifecycle');

  await runTest('isOpen returns false before open', async () => {
    assert(adapter.isOpen() === false, 'Expected isOpen to be false');
  });

  await runTest('getDatabaseName returns null before open', async () => {
    assert(adapter.getDatabaseName() === null, 'Expected null database name');
  });

  await runTest('open succeeds', async () => {
    await adapter.open(`smoke-test-${Date.now()}`, {
      pragma: { journal_mode: 'WAL' },
      // Platform-specific in-memory options
      node: { inMemory: true },
      bun: { inMemory: true },
      electron: { inMemory: true },
    } as any);
  });

  await runTest('isOpen returns true after open', async () => {
    assert(adapter.isOpen() === true, 'Expected isOpen to be true');
  });

  await runTest('getDatabaseName returns name after open', async () => {
    const name = adapter.getDatabaseName();
    assert(name !== null && name.includes('smoke-test'), `Expected database name, got: ${name}`);
  });

  // ═══════════════════════════════════════════════════
  // BASIC SQL OPERATIONS
  // ═══════════════════════════════════════════════════
  log('\n📝 Basic SQL Operations');

  await runTest('exec: CREATE TABLE', async () => {
    await adapter.exec(`
      CREATE TABLE IF NOT EXISTS test_items (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        value INTEGER,
        active INTEGER DEFAULT 1,
        data TEXT
      )
    `);
  });

  await runTest('exec: INSERT with params', async () => {
    const result = await adapter.exec(
      'INSERT INTO test_items (id, name, value) VALUES (?, ?, ?)',
      ['item-1', 'Test Item', 42]
    );
    assert(result.rowsAffected === 1, `Expected 1 row affected, got ${result.rowsAffected}`);
  });

  await runTest('query: SELECT returns array', async () => {
    const rows = await adapter.query<{ id: string; name: string }>(
      'SELECT id, name FROM test_items WHERE id = ?',
      ['item-1']
    );
    assert(Array.isArray(rows), 'Expected array result');
    assert(rows.length === 1, `Expected 1 row, got ${rows.length}`);
    const [first] = rows;
    assert(first !== undefined, 'Expected a row');
    assert(first.id === 'item-1', `Expected id 'item-1', got '${first.id}'`);
    assert(first.name === 'Test Item', `Expected name 'Test Item', got '${first.name}'`);
  });

  await runTest('query: SELECT returns empty array for no results', async () => {
    const rows = await adapter.query('SELECT * FROM test_items WHERE id = ?', ['nonexistent']);
    assert(Array.isArray(rows), 'Expected array result');
    assert(rows.length === 0, `Expected 0 rows, got ${rows.length}`);
  });

  await runTest('exec: UPDATE with rowsAffected', async () => {
    const result = await adapter.exec(
      'UPDATE test_items SET value = ? WHERE id = ?',
      [100, 'item-1']
    );
    assert(result.rowsAffected === 1, `Expected 1 row affected, got ${result.rowsAffected}`);
  });

  await runTest('exec: DELETE with rowsAffected', async () => {
    await adapter.exec('INSERT INTO test_items (id, name) VALUES (?, ?)', ['to-delete', 'Delete Me']);
    const result = await adapter.exec('DELETE FROM test_items WHERE id = ?', ['to-delete']);
    assert(result.rowsAffected === 1, `Expected 1 row affected, got ${result.rowsAffected}`);
  });

  // ═══════════════════════════════════════════════════
  // DATA TYPES
  // ═══════════════════════════════════════════════════
  log('\n🔢 Data Types');

  await runTest('handles NULL values', async () => {
    await adapter.exec('INSERT INTO test_items (id, name, data) VALUES (?, ?, ?)', ['null-test', 'Null', null]);
    const [row] = await adapter.query<{ data: string | null }>('SELECT data FROM test_items WHERE id = ?', ['null-test']);
    assert(row !== undefined, 'Expected a row');
    assert(row.data === null, `Expected null, got ${row.data}`);
  });

  await runTest('handles integer values', async () => {
    await adapter.exec('INSERT INTO test_items (id, name, value) VALUES (?, ?, ?)', ['int-test', 'Int', 12345]);
    const [row] = await adapter.query<{ value: number }>('SELECT value FROM test_items WHERE id = ?', ['int-test']);
    assert(row !== undefined, 'Expected a row');
    assert(row.value === 12345, `Expected 12345, got ${row.value}`);
  });

  await runTest('handles float values', async () => {
    await adapter.exec('CREATE TABLE IF NOT EXISTS float_test (id TEXT, val REAL)');
    await adapter.exec('INSERT INTO float_test VALUES (?, ?)', ['f1', 3.14159]);
    const [row] = await adapter.query<{ val: number }>('SELECT val FROM float_test WHERE id = ?', ['f1']);
    assert(row !== undefined, 'Expected a row');
    assert(Math.abs(row.val - 3.14159) < 0.0001, `Expected ~3.14159, got ${row.val}`);
  });

  await runTest('handles text with special characters', async () => {
    const special = "Test's \"quoted\" value\nwith\tnewlines & symbols: < > © ™";
    await adapter.exec('INSERT INTO test_items (id, name, data) VALUES (?, ?, ?)', ['special', 'Special', special]);
    const [row] = await adapter.query<{ data: string }>('SELECT data FROM test_items WHERE id = ?', ['special']);
    assert(row !== undefined, 'Expected a row');
    assert(row.data === special, `Special characters not preserved`);
  });

  await runTest('handles JSON in TEXT column', async () => {
    const json = JSON.stringify({ foo: 'bar', nested: { arr: [1, 2, 3] } });
    await adapter.exec('INSERT INTO test_items (id, name, data) VALUES (?, ?, ?)', ['json-test', 'JSON', json]);
    const [row] = await adapter.query<{ data: string }>('SELECT data FROM test_items WHERE id = ?', ['json-test']);
    assert(row !== undefined, 'Expected a row');
    const parsed = JSON.parse(row.data);
    assert(parsed.foo === 'bar', 'JSON not preserved correctly');
    assert(parsed.nested.arr.length === 3, 'Nested JSON not preserved');
  });

  await runTest('handles large text (100KB)', async () => {
    const largeText = 'X'.repeat(100000);
    await adapter.exec('INSERT INTO test_items (id, name, data) VALUES (?, ?, ?)', ['large', 'Large', largeText]);
    const [row] = await adapter.query<{ data: string }>('SELECT data FROM test_items WHERE id = ?', ['large']);
    assert(row !== undefined, 'Expected a row');
    assert(row.data.length === 100000, `Expected 100000 chars, got ${row.data.length}`);
  });

  // ═══════════════════════════════════════════════════
  // TRANSACTIONS
  // ═══════════════════════════════════════════════════
  log('\n🔄 Transactions');

  await runTest('transaction commits on success', async () => {
    await adapter.transaction(async () => {
      await adapter.exec('INSERT INTO test_items (id, name) VALUES (?, ?)', ['tx-commit', 'TX']);
    });
    const [row] = await adapter.query('SELECT id FROM test_items WHERE id = ?', ['tx-commit']);
    assert(row !== undefined, 'Transaction should have committed');
  });

  await runTest('transaction rolls back on error', async () => {
    try {
      await adapter.transaction(async () => {
        await adapter.exec('INSERT INTO test_items (id, name) VALUES (?, ?)', ['tx-rollback', 'TX']);
        throw new Error('Intentional rollback');
      });
    } catch {
      // Expected
    }
    const rows = await adapter.query('SELECT id FROM test_items WHERE id = ?', ['tx-rollback']);
    assert(rows.length === 0, 'Transaction should have rolled back');
  });

  await runTest('transaction returns value', async () => {
    const result = await adapter.transaction(async () => {
      await adapter.exec('INSERT INTO test_items (id, name, value) VALUES (?, ?, ?)', ['tx-return', 'TX', 999]);
      const [row] = await adapter.query<{ value: number }>('SELECT value FROM test_items WHERE id = ?', ['tx-return']);
      assert(row !== undefined, 'Expected a row');
      return row.value;
    });
    assert(result === 999, `Expected 999, got ${result}`);
  });

  // ═══════════════════════════════════════════════════
  // ERROR HANDLING
  // ═══════════════════════════════════════════════════
  log('\n⚠️ Error Handling');

  await runTest('exec throws on invalid SQL', async () => {
    try {
      await adapter.exec('INVALID SQL SYNTAX HERE');
      throw new Error('Should have thrown');
    } catch (err: any) {
      assert(!err.message.includes('Should have thrown'), 'Expected SQL error');
    }
  });

  await runTest('query throws on nonexistent table', async () => {
    try {
      await adapter.query('SELECT * FROM nonexistent_table_xyz_123');
      throw new Error('Should have thrown');
    } catch (err: any) {
      assert(!err.message.includes('Should have thrown'), 'Expected SQL error');
    }
  });

  // ═══════════════════════════════════════════════════
  // CAPABILITY DETECTION
  // ═══════════════════════════════════════════════════
  log('\n🔧 Capabilities');

  await runTest('supportsRegexp returns boolean', async () => {
    const result = adapter.supportsRegexp();
    assert(typeof result === 'boolean', `Expected boolean, got ${typeof result}`);
    log(`     → supportsRegexp: ${result}`);
  });

  await runTest('supportsNestedTransactions returns boolean', async () => {
    const result = adapter.supportsNestedTransactions();
    assert(typeof result === 'boolean', `Expected boolean, got ${typeof result}`);
    log(`     → supportsNestedTransactions: ${result}`);
  });

  // If REGEXP is supported, test it
  if (adapter.supportsRegexp()) {
    await runTest('REGEXP function works', async () => {
      await adapter.exec('INSERT INTO test_items (id, name) VALUES (?, ?)', ['regex-test', 'Hello World']);
      const rows = await adapter.query(
        "SELECT id FROM test_items WHERE name REGEXP ?",
        ['^Hello']
      );
      assert(rows.length >= 1, 'REGEXP should match');
    });
  }

  // ═══════════════════════════════════════════════════
  // CLEANUP
  // ═══════════════════════════════════════════════════
  log('\n🧹 Cleanup');

  await runTest('close succeeds', async () => {
    await adapter.close();
  });

  await runTest('isOpen returns false after close', async () => {
    assert(adapter.isOpen() === false, 'Expected isOpen to be false after close');
  });

  await runTest('close is idempotent', async () => {
    await adapter.close(); // Should not throw
    await adapter.close(); // Should not throw
  });

  // ═══════════════════════════════════════════════════
  // SUMMARY
  // ═══════════════════════════════════════════════════
  const passed = results.filter(r => r.passed).length;
  const failed = results.filter(r => !r.passed).length;
  const total = results.length;
  const allPassed = failed === 0;

  log('\n' + '═'.repeat(50));
  log(`${allPassed ? '✅' : '❌'} ${passed}/${total} tests passed`);

  if (failed > 0) {
    log('\nFailed tests:');
    results.filter(r => !r.passed).forEach(r => {
      log(`  • ${r.name}: ${r.error}`);
    });
  }

  return {
    passed: allPassed,
    tests: results,
    summary: `${passed}/${total} tests passed`,
  };
}

/**
 * Auto-detect platform and run smoke test
 */
async function main() {
  // Detect platform and import appropriate adapter
  let adapter: BaseSQLiteAdapter;
  let platform: string;

  // Check for Bun
  if (typeof (globalThis as any).Bun !== 'undefined') {
    platform = 'Bun';
    const { BunSQLiteAdapter } = await import('../src/adapters/bun/index.js');
    adapter = new BunSQLiteAdapter();
  }
  // Check for Node.js
  else if (typeof process !== 'undefined' && process.versions?.node) {
    platform = 'Node.js';
    const { NodeSQLiteAdapter } = await import('../src/adapters/node/index.js');
    adapter = new NodeSQLiteAdapter();
  }
  else {
    console.error('Unknown platform. Run in Node.js or Bun, or import and call runAdapterSmokeTest directly.');
    process.exit(1);
  }

  console.log(`\n🚀 Running adapter smoke test on ${platform}\n`);

  const result = await runAdapterSmokeTest(adapter);

  process.exit(result.passed ? 0 : 1);
}

// Run if executed directly
const isMainModule = typeof require !== 'undefined'
  ? require.main === module
  : process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainModule) {
  main().catch(err => {
    console.error('Smoke test failed:', err);
    process.exit(1);
  });
}
