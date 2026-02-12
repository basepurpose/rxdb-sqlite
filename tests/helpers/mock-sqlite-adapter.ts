/**
 * Mock SQLite Adapter for Testing
 *
 * This adapter provides a real in-memory SQLite implementation using better-sqlite3
 * or a pure JavaScript implementation for testing purposes.
 *
 * Unlike simple mocks, this actually executes SQL and stores data,
 * providing realistic testing of the entire storage stack.
 */

import type {
  SQLiteAdapter,
  SQLiteExecResult,
  SQLiteStorageOptions,
} from '../../src/types/index.js';

/**
 * Simple in-memory data store that mimics SQLite behavior
 * This is a pure JS implementation for environments without native SQLite
 */
interface TableData {
  columns: string[];
  rows: Map<string, Record<string, unknown>>;
  indexes: Map<string, Map<unknown, Set<string>>>;
}

interface ParsedInsert {
  table: string;
  columns: string[];
  values: unknown[];
}

interface ParsedUpdate {
  table: string;
  setClause: Map<string, unknown>;
  whereColumn: string;
  whereValue: unknown;
}

interface ParsedSelect {
  table: string;
  columns: string[];
  whereClause: string | null;
  orderBy: Array<{ field: string; direction: 'ASC' | 'DESC' }>;
  limit: number | null;
  offset: number | null;
}

export class MockSQLiteAdapter implements SQLiteAdapter {
  readonly name = 'mock-sqlite';

  private _isOpen = false;
  private _databaseName: string | null = null;
  private _tables = new Map<string, TableData>();
  private _inTransaction = false;
  private _transactionBackup: Map<string, TableData> | null = null;

  async open(databaseName: string, _options?: SQLiteStorageOptions): Promise<void> {
    if (this._isOpen) {
      throw new Error(`Database already open: ${this._databaseName}`);
    }
    this._databaseName = databaseName;
    this._isOpen = true;
    this._tables.clear();
  }

  async exec(sql: string, params: unknown[] = []): Promise<SQLiteExecResult> {
    this.ensureOpen();

    const normalizedSQL = sql.trim().toUpperCase();

    if (normalizedSQL.startsWith('CREATE TABLE')) {
      return this.execCreateTable(sql);
    }

    if (normalizedSQL.startsWith('CREATE INDEX')) {
      return this.execCreateIndex(sql);
    }

    if (normalizedSQL.startsWith('DROP TABLE')) {
      return this.execDropTable(sql);
    }

    if (normalizedSQL.startsWith('INSERT')) {
      return this.execInsert(sql, params);
    }

    if (normalizedSQL.startsWith('UPDATE')) {
      return this.execUpdate(sql, params);
    }

    if (normalizedSQL.startsWith('DELETE')) {
      return this.execDelete(sql, params);
    }

    // Unknown statement - just succeed
    return { rowsAffected: 0 };
  }

  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    this.ensureOpen();

    const normalizedSQL = sql.trim().toUpperCase();

    if (normalizedSQL.startsWith('SELECT')) {
      return this.execSelect(sql, params) as T[];
    }

    return [];
  }

  async transaction<T>(fn: () => Promise<T>): Promise<T> {
    this.ensureOpen();

    if (this._inTransaction) {
      // Nested transaction - just execute the function
      return fn();
    }

    this._inTransaction = true;
    this._transactionBackup = this.cloneTables();

    try {
      const result = await fn();
      this._transactionBackup = null;
      this._inTransaction = false;
      return result;
    } catch (error) {
      // Rollback
      if (this._transactionBackup) {
        this._tables = this._transactionBackup;
        this._transactionBackup = null;
      }
      this._inTransaction = false;
      throw error;
    }
  }

  isOpen(): boolean {
    return this._isOpen;
  }

  supportsRegexp(): boolean {
    return false;
  }

  supportsNestedTransactions(): boolean {
    return false;
  }

  async close(): Promise<void> {
    this._isOpen = false;
    this._databaseName = null;
  }

  async remove(): Promise<void> {
    this._tables.clear();
    this._isOpen = false;
    this._databaseName = null;
  }

  // ============================================
  // Internal SQL Execution Methods
  // ============================================

  private ensureOpen(): void {
    if (!this._isOpen) {
      throw new Error('Database is not open');
    }
  }

  private cloneTables(): Map<string, TableData> {
    const clone = new Map<string, TableData>();
    for (const [name, table] of this._tables) {
      clone.set(name, {
        columns: [...table.columns],
        rows: new Map(table.rows),
        indexes: new Map(table.indexes),
      });
    }
    return clone;
  }

  private execCreateTable(sql: string): SQLiteExecResult {
    // Parse: CREATE TABLE IF NOT EXISTS "tablename" (...)
    const match = sql.match(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"?([^"(\s]+)"?\s*\(([^)]+)\)/i);
    if (!match) {
      throw new Error(`Failed to parse CREATE TABLE: ${sql}`);
    }

    const tableName = match[1]!;
    const columnsDef = match[2]!;

    if (this._tables.has(tableName)) {
      return { rowsAffected: 0 };
    }

    // Parse columns
    const columns = columnsDef
      .split(',')
      .map((col) => {
        const parts = col.trim().split(/\s+/);
        return parts[0]!.replace(/"/g, '');
      })
      .filter((col) => col && !col.toUpperCase().startsWith('PRIMARY') && !col.toUpperCase().startsWith('FOREIGN'));

    this._tables.set(tableName, {
      columns,
      rows: new Map(),
      indexes: new Map(),
    });

    return { rowsAffected: 0 };
  }

  private execCreateIndex(_sql: string): SQLiteExecResult {
    // Index creation is a no-op for our mock (we don't need real indexes for correctness)
    return { rowsAffected: 0 };
  }

  private execDropTable(sql: string): SQLiteExecResult {
    const match = sql.match(/DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?"?([^";\s]+)"?/i);
    if (!match) {
      return { rowsAffected: 0 };
    }

    const tableName = match[1]!;
    this._tables.delete(tableName);
    return { rowsAffected: 0 };
  }

  private execInsert(sql: string, params: unknown[]): SQLiteExecResult {
    const parsed = this.parseInsert(sql);
    const table = this._tables.get(parsed.table);

    if (!table) {
      throw new Error(`Table not found: ${parsed.table}`);
    }

    // Build row data from columns and params
    const rowData: Record<string, unknown> = {};
    for (let i = 0; i < parsed.columns.length; i++) {
      const colName = parsed.columns[i]!;
      const value = params[i];
      rowData[colName] = value;
    }

    const id = rowData['id'] as string;
    if (!id) {
      throw new Error('INSERT must include id column');
    }

    table.rows.set(id, rowData);

    return { rowsAffected: 1, lastInsertId: table.rows.size };
  }

  private parseInsert(sql: string): ParsedInsert {
    // Parse: INSERT INTO "tablename" (col1, col2) VALUES (?, ?)
    const match = sql.match(/INSERT\s+INTO\s+"?([^"(\s]+)"?\s*\(([^)]+)\)\s*VALUES\s*\(([^)]+)\)/i);
    if (!match) {
      throw new Error(`Failed to parse INSERT: ${sql}`);
    }

    const table = match[1]!;
    const columns = match[2]!.split(',').map((c) => c.trim().replace(/"/g, ''));
    const valuesPlaceholders = match[3]!.split(',').map((v) => v.trim());

    return { table, columns, values: valuesPlaceholders };
  }

  private execUpdate(sql: string, params: unknown[]): SQLiteExecResult {
    const parsed = this.parseUpdate(sql, params);
    const table = this._tables.get(parsed.table);

    if (!table) {
      throw new Error(`Table not found: ${parsed.table}`);
    }

    let affected = 0;

    for (const [_id, row] of table.rows) {
      if (row[parsed.whereColumn] === parsed.whereValue) {
        for (const [col, val] of parsed.setClause) {
          row[col] = val;
        }
        affected++;
      }
    }

    return { rowsAffected: affected };
  }

  private parseUpdate(sql: string, params: unknown[]): ParsedUpdate {
    // Parse: UPDATE "tablename" SET col1 = ?, col2 = ? WHERE id = ?
    const match = sql.match(/UPDATE\s+"?([^"(\s]+)"?\s*SET\s+(.+)\s+WHERE\s+(\w+)\s*=\s*\?/i);
    if (!match) {
      throw new Error(`Failed to parse UPDATE: ${sql}`);
    }

    const table = match[1]!;
    const setParts = match[2]!;
    const whereColumn = match[3]!;

    // Parse SET clause
    const setClause = new Map<string, unknown>();
    const setMatches = setParts.match(/(\w+)\s*=\s*\?/g) || [];
    let paramIndex = 0;

    for (const setMatch of setMatches) {
      const colMatch = setMatch.match(/(\w+)\s*=/);
      if (colMatch) {
        setClause.set(colMatch[1]!, params[paramIndex]);
        paramIndex++;
      }
    }

    const whereValue = params[paramIndex];

    return { table, setClause, whereColumn, whereValue };
  }

  private execDelete(sql: string, params: unknown[]): SQLiteExecResult {
    // Parse: DELETE FROM "tablename" WHERE condition
    const tableMatch = sql.match(/DELETE\s+FROM\s+"?([^"(\s]+)"?/i);
    if (!tableMatch) {
      throw new Error(`Failed to parse DELETE: ${sql}`);
    }

    const tableName = tableMatch[1]!;
    const table = this._tables.get(tableName);

    if (!table) {
      throw new Error(`Table not found: ${tableName}`);
    }

    // Simple WHERE parsing for common cases
    const whereMatch = sql.match(/WHERE\s+(.+)/i);
    if (!whereMatch) {
      // Delete all
      const count = table.rows.size;
      table.rows.clear();
      return { rowsAffected: count };
    }

    const whereClause = whereMatch[1]!;
    let affected = 0;

    // Handle: deleted = 1 AND last_write_time < ?
    if (whereClause.includes('deleted') && whereClause.includes('last_write_time')) {
      const cutoffTime = params[0] as number;
      const toDelete: string[] = [];

      for (const [id, row] of table.rows) {
        if (row['deleted'] === 1 && (row['last_write_time'] as number) < cutoffTime) {
          toDelete.push(id);
        }
      }

      for (const id of toDelete) {
        table.rows.delete(id);
        affected++;
      }
    }

    return { rowsAffected: affected };
  }

  private execSelect(sql: string, params: unknown[]): Record<string, unknown>[] {
    const parsed = this.parseSelect(sql);
    const table = this._tables.get(parsed.table);

    if (!table) {
      return [];
    }

    let results = Array.from(table.rows.values());

    // Apply WHERE clause filtering
    if (parsed.whereClause) {
      results = this.applyWhereClause(results, parsed.whereClause, params);
    }

    // Apply ORDER BY
    if (parsed.orderBy.length > 0) {
      results = this.applyOrderBy(results, parsed.orderBy);
    }

    // Apply OFFSET
    if (parsed.offset !== null && parsed.offset > 0) {
      results = results.slice(parsed.offset);
    }

    // Apply LIMIT
    if (parsed.limit !== null) {
      results = results.slice(0, parsed.limit);
    }

    // Select specific columns if not *
    if (!parsed.columns.includes('*')) {
      results = results.map((row) => {
        const selected: Record<string, unknown> = {};
        for (const col of parsed.columns) {
          // Handle COUNT(*) as count
          if (col.toUpperCase().includes('COUNT(*)')) {
            // This is handled separately
            continue;
          }
          selected[col] = row[col];
        }
        return selected;
      });
    }

    // Handle COUNT queries
    if (sql.toUpperCase().includes('COUNT(*)')) {
      return [{ count: results.length }];
    }

    return results;
  }

  private parseSelect(sql: string): ParsedSelect {
    // Basic SELECT parsing
    const selectMatch = sql.match(/SELECT\s+(.+?)\s+FROM\s+"?([^"(\s]+)"?/i);
    if (!selectMatch) {
      throw new Error(`Failed to parse SELECT: ${sql}`);
    }

    const columnsStr = selectMatch[1]!;
    const table = selectMatch[2]!;

    const columns = columnsStr === '*' ? ['*'] : columnsStr.split(',').map((c) => c.trim());

    // Parse WHERE
    const whereMatch = sql.match(/WHERE\s+(.+?)(?:\s+ORDER|\s+LIMIT|\s+OFFSET|\s*$)/i);
    const whereClause = whereMatch ? whereMatch[1]!.trim() : null;

    // Parse ORDER BY
    const orderBy: Array<{ field: string; direction: 'ASC' | 'DESC' }> = [];
    const orderMatch = sql.match(/ORDER\s+BY\s+(.+?)(?:\s+LIMIT|\s+OFFSET|\s*$)/i);
    if (orderMatch) {
      const orderParts = orderMatch[1]!.split(',');
      for (const part of orderParts) {
        const fieldMatch = part.match(/(.+?)\s+(ASC|DESC)/i);
        if (fieldMatch) {
          orderBy.push({
            field: fieldMatch[1]!.trim(),
            direction: fieldMatch[2]!.toUpperCase() as 'ASC' | 'DESC',
          });
        }
      }
    }

    // Parse LIMIT
    const limitMatch = sql.match(/LIMIT\s+(\d+)/i);
    const limit = limitMatch ? parseInt(limitMatch[1]!, 10) : null;

    // Parse OFFSET
    const offsetMatch = sql.match(/OFFSET\s+(\d+)/i);
    const offset = offsetMatch ? parseInt(offsetMatch[1]!, 10) : null;

    return { table, columns, whereClause, orderBy, limit, offset };
  }

  private applyWhereClause(
    rows: Record<string, unknown>[],
    whereClause: string,
    params: unknown[]
  ): Record<string, unknown>[] {
    let paramIndex = 0;

    const getNextParam = (): unknown => {
      return params[paramIndex++];
    };

    return rows.filter((row) => {
      return this.evaluateCondition(row, whereClause, getNextParam);
    });
  }

  private evaluateCondition(
    row: Record<string, unknown>,
    condition: string,
    getNextParam: () => unknown
  ): boolean {
    // Handle AND conditions
    if (condition.toUpperCase().includes(' AND ')) {
      const parts = condition.split(/\s+AND\s+/i);
      return parts.every((part) => this.evaluateCondition(row, part.trim(), getNextParam));
    }

    // Handle OR conditions (simple case)
    if (condition.toUpperCase().includes(' OR ')) {
      const parts = condition.split(/\s+OR\s+/i);
      return parts.some((part) => this.evaluateCondition(row, part.trim(), getNextParam));
    }

    // Handle id IN (?, ?, ...)
    const inMatch = condition.match(/(\w+)\s+IN\s+\(([^)]+)\)/i);
    if (inMatch) {
      const field = inMatch[1]!;
      const placeholders = inMatch[2]!.split(',').map((p) => p.trim());
      const values = placeholders.map(() => getNextParam());
      const rowValue = row[field];
      return values.includes(rowValue);
    }

    // Handle json_extract(data, '$.field') = ?
    const jsonExtractMatch = condition.match(/json_extract\(data,\s*'\$\.([^']+)'\)\s*([=!<>]+|IS|IS NOT|LIKE|REGEXP)\s*(\?|NULL)/i);
    if (jsonExtractMatch) {
      const fieldPath = jsonExtractMatch[1]!;
      const operator = jsonExtractMatch[2]!.toUpperCase();
      const isNull = jsonExtractMatch[3]!.toUpperCase() === 'NULL';

      // Get value from data JSON
      const data = row['data'];
      let fieldValue: unknown;

      if (typeof data === 'string') {
        try {
          const parsed = JSON.parse(data);
          fieldValue = this.getNestedValue(parsed, fieldPath);
        } catch {
          fieldValue = undefined;
        }
      } else {
        fieldValue = undefined;
      }

      if (isNull) {
        if (operator === 'IS NOT') {
          return fieldValue !== null && fieldValue !== undefined;
        }
        return fieldValue === null || fieldValue === undefined;
      }

      const param = getNextParam();
      return this.compareValues(fieldValue, operator, param);
    }

    // Handle simple column comparisons: column = ?
    const simpleMatch = condition.match(/(\w+)\s*([=!<>]+)\s*\?/);
    if (simpleMatch) {
      const field = simpleMatch[1]!;
      const operator = simpleMatch[2]!;
      const param = getNextParam();
      const rowValue = row[field];
      return this.compareValues(rowValue, operator, param);
    }

    // Handle column = 0 or column = 1 (literal values)
    const literalMatch = condition.match(/(\w+)\s*=\s*(\d+)/);
    if (literalMatch) {
      const field = literalMatch[1]!;
      const value = parseInt(literalMatch[2]!, 10);
      return row[field] === value;
    }

    // Default: include row
    return true;
  }

  private getNestedValue(obj: unknown, path: string): unknown {
    const parts = path.split('.');
    let current: unknown = obj;

    for (const part of parts) {
      if (current === null || current === undefined) {
        return undefined;
      }
      if (typeof current === 'object') {
        current = (current as Record<string, unknown>)[part];
      } else {
        return undefined;
      }
    }

    return current;
  }

  private compareValues(left: unknown, operator: string, right: unknown): boolean {
    switch (operator) {
      case '=':
        return left === right;
      case '!=':
      case '<>':
        return left !== right;
      case '>':
        return (left as number) > (right as number);
      case '>=':
        return (left as number) >= (right as number);
      case '<':
        return (left as number) < (right as number);
      case '<=':
        return (left as number) <= (right as number);
      default:
        return false;
    }
  }

  private applyOrderBy(
    rows: Record<string, unknown>[],
    orderBy: Array<{ field: string; direction: 'ASC' | 'DESC' }>
  ): Record<string, unknown>[] {
    return rows.sort((a, b) => {
      for (const { field, direction } of orderBy) {
        let aVal: unknown;
        let bVal: unknown;

        // Handle json_extract
        if (field.includes('json_extract')) {
          const pathMatch = field.match(/json_extract\(data,\s*'\$\.([^']+)'\)/);
          if (pathMatch) {
            const path = pathMatch[1]!;
            const aData = typeof a['data'] === 'string' ? JSON.parse(a['data']) : {};
            const bData = typeof b['data'] === 'string' ? JSON.parse(b['data']) : {};
            aVal = this.getNestedValue(aData, path);
            bVal = this.getNestedValue(bData, path);
          }
        } else {
          aVal = a[field];
          bVal = b[field];
        }

        if (aVal === bVal) continue;

        const comparison = aVal! < bVal! ? -1 : 1;
        return direction === 'ASC' ? comparison : -comparison;
      }
      return 0;
    });
  }

  // ============================================
  // Test Helper Methods
  // ============================================

  /**
   * Get raw table data for test assertions
   */
  getTableData(tableName: string): Map<string, Record<string, unknown>> | undefined {
    return this._tables.get(tableName)?.rows;
  }

  /**
   * Get all table names
   */
  getTableNames(): string[] {
    return Array.from(this._tables.keys());
  }

  /**
   * Clear all data (useful between tests)
   */
  clearAllData(): void {
    for (const table of this._tables.values()) {
      table.rows.clear();
    }
  }
}

/**
 * Create a new mock adapter instance
 */
export function createMockAdapter(): MockSQLiteAdapter {
  return new MockSQLiteAdapter();
}
