/**
 * SQLite Index Advisor
 *
 * Analyzes query patterns and suggests optimal indexes for better performance.
 * This module provides:
 * - Query analysis for index suggestions
 * - Index coverage analysis
 * - Query plan explanation
 */

import type { MangoQuery, MangoQuerySelector, RxJsonSchema, RxDocumentData } from 'rxdb';
import type { SQLiteAdapter } from '../types/index.js';
import { sanitizeIdentifier } from '../validation.js';

/**
 * Priority weights for index suggestions
 * Higher weights indicate more impactful index opportunities
 */
const PRIORITY_WEIGHTS = {
  /** Equality conditions (=, IN) benefit most from indexes */
  EQUALITY: 30,
  /** Range conditions (<, >, <=, >=) benefit from indexes */
  RANGE: 20,
  /** Sort fields can use indexes to avoid sorting */
  SORT: 15,
  /** IN conditions can use indexes but are less selective */
  IN: 10,
} as const;

/**
 * Thresholds for improvement estimation
 */
const COVERAGE_THRESHOLDS = {
  /** High coverage - likely 10x+ improvement */
  HIGH: 80,
  /** Medium coverage - likely 2-5x improvement */
  MEDIUM: 50,
  /** Low coverage - marginal improvement */
  LOW: 20,
} as const;

/**
 * Index suggestion with reasoning
 */
export interface IndexSuggestion {
  /**
   * The suggested index columns
   */
  columns: string[];

  /**
   * Reason for the suggestion
   */
  reason: string;

  /**
   * Priority score (higher = more impactful)
   */
  priority: number;

  /**
   * SQL to create the index
   */
  createSQL: string;

  /**
   * Estimated improvement (if calculable)
   */
  estimatedImprovement?: string;
}

/**
 * Query analysis result
 */
export interface QueryAnalysis {
  /**
   * Fields used in equality conditions
   */
  equalityFields: string[];

  /**
   * Fields used in range conditions
   */
  rangeFields: string[];

  /**
   * Fields used in sorting
   */
  sortFields: string[];

  /**
   * Fields used in IN conditions
   */
  inFields: string[];

  /**
   * Whether the query uses full-text search
   */
  usesFTS: boolean;

  /**
   * Nested field paths used
   */
  nestedPaths: string[];
}

/**
 * Index coverage information
 */
export interface IndexCoverage {
  /**
   * Name of the index
   */
  indexName: string;

  /**
   * Columns in the index
   */
  columns: string[];

  /**
   * How well this index covers the query (0-100)
   */
  coveragePercent: number;

  /**
   * Whether this index fully covers the query
   */
  isFullyCovering: boolean;

  /**
   * Fields from query not covered by index
   */
  uncoveredFields: string[];
}

/**
 * Analyze a Mango query and extract field usage patterns
 */
export function analyzeQuery<T>(query: MangoQuery<T>): QueryAnalysis {
  const analysis: QueryAnalysis = {
    equalityFields: [],
    rangeFields: [],
    sortFields: [],
    inFields: [],
    usesFTS: false,
    nestedPaths: [],
  };

  // Analyze selector
  if (query.selector) {
    analyzeSelector(query.selector, analysis, '');
  }

  // Analyze sort
  if (query.sort) {
    for (const sortItem of query.sort) {
      if (typeof sortItem === 'string') {
        analysis.sortFields.push(sortItem);
      } else if (typeof sortItem === 'object') {
        const keys = Object.keys(sortItem);
        for (const key of keys) {
          analysis.sortFields.push(key);
        }
      }
    }
  }

  return analysis;
}

/**
 * Recursively analyze a selector for field usage
 */
function analyzeSelector(
  selector: MangoQuerySelector<unknown>,
  analysis: QueryAnalysis,
  prefix: string
): void {
  for (const [key, value] of Object.entries(selector)) {
    // Handle logical operators
    if (key === '$and' || key === '$or' || key === '$nor') {
      if (Array.isArray(value)) {
        for (const subSelector of value) {
          analyzeSelector(subSelector as MangoQuerySelector<unknown>, analysis, prefix);
        }
      }
      continue;
    }

    if (key === '$not') {
      if (typeof value === 'object' && value !== null) {
        analyzeSelector(value as MangoQuerySelector<unknown>, analysis, prefix);
      }
      continue;
    }

    // Handle FTS
    if (key === '$text') {
      analysis.usesFTS = true;
      continue;
    }

    // Skip internal RxDB fields
    if (key.startsWith('_')) continue;

    const fieldPath = prefix ? `${prefix}.${key}` : key;

    // Track nested paths
    if (fieldPath.includes('.')) {
      analysis.nestedPaths.push(fieldPath);
    }

    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      const operators = Object.keys(value);

      for (const op of operators) {
        switch (op) {
          case '$eq':
            analysis.equalityFields.push(fieldPath);
            break;
          case '$gt':
          case '$gte':
          case '$lt':
          case '$lte':
            if (!analysis.rangeFields.includes(fieldPath)) {
              analysis.rangeFields.push(fieldPath);
            }
            break;
          case '$in':
          case '$nin':
            analysis.inFields.push(fieldPath);
            break;
          case '$elemMatch':
            // Recurse into elemMatch
            analyzeSelector(
              (value as Record<string, unknown>)[op] as MangoQuerySelector<unknown>,
              analysis,
              fieldPath
            );
            break;
        }
      }
    } else {
      // Direct value comparison is equality
      analysis.equalityFields.push(fieldPath);
    }
  }
}

/**
 * Generate index suggestions based on query analysis
 */
export function suggestIndexes<T>(
  query: MangoQuery<T>,
  collectionName: string,
  existingIndexes: string[][] = []
): IndexSuggestion[] {
  const analysis = analyzeQuery(query);
  const suggestions: IndexSuggestion[] = [];

  // Check if existing indexes cover the query
  const coveredFields = new Set<string>();
  for (const indexCols of existingIndexes) {
    for (const col of indexCols) {
      coveredFields.add(col);
    }
  }

  // Build optimal index based on query pattern
  // Order: equality fields first, then range, then sort
  const optimalColumns: string[] = [];

  // Add equality fields first (most selective)
  for (const field of analysis.equalityFields) {
    if (!optimalColumns.includes(field) && !coveredFields.has(field)) {
      optimalColumns.push(field);
    }
  }

  // Add IN fields (can use index)
  for (const field of analysis.inFields) {
    if (!optimalColumns.includes(field) && !coveredFields.has(field)) {
      optimalColumns.push(field);
    }
  }

  // Add range fields (one range per index is efficient)
  for (const field of analysis.rangeFields) {
    if (!optimalColumns.includes(field) && !coveredFields.has(field)) {
      optimalColumns.push(field);
    }
  }

  // Add sort fields (helps avoid sort operations)
  for (const field of analysis.sortFields) {
    if (!optimalColumns.includes(field) && !coveredFields.has(field)) {
      optimalColumns.push(field);
    }
  }

  if (optimalColumns.length > 0) {
    // Sanitize column names to prevent SQL injection
    const safeColumns = optimalColumns.map(col => sanitizeIdentifier(col));
    const safeCollectionName = sanitizeIdentifier(collectionName);
    const indexName = `idx_${safeCollectionName}_${safeColumns.join('_')}`.substring(0, 60);

    suggestions.push({
      columns: optimalColumns,
      reason: buildSuggestionReason(analysis, optimalColumns),
      priority: calculatePriority(analysis, optimalColumns),
      createSQL: buildCreateIndexSQL(collectionName, indexName, optimalColumns),
      estimatedImprovement: estimateImprovement(analysis, optimalColumns),
    });
  }

  // Suggest covering index for read-heavy queries
  if (analysis.sortFields.length > 0 && analysis.equalityFields.length > 0) {
    const coveringColumns = [...analysis.equalityFields, ...analysis.sortFields];
    const uniqueColumns = [...new Set(coveringColumns)].filter(c => !coveredFields.has(c));

    if (uniqueColumns.length > 0 && uniqueColumns.length !== optimalColumns.length) {
      const safeCollectionName = sanitizeIdentifier(collectionName);
      const indexName = `idx_${safeCollectionName}_covering`.substring(0, 60);

      suggestions.push({
        columns: uniqueColumns,
        reason: 'Covering index for both filtering and sorting',
        priority: 70,
        createSQL: buildCreateIndexSQL(collectionName, indexName, uniqueColumns),
      });
    }
  }

  // Sort by priority
  suggestions.sort((a, b) => b.priority - a.priority);

  return suggestions;
}

/**
 * Build a human-readable reason for the suggestion
 */
function buildSuggestionReason(analysis: QueryAnalysis, columns: string[]): string {
  const parts: string[] = [];

  const equalityInIndex = columns.filter(c => analysis.equalityFields.includes(c));
  const rangeInIndex = columns.filter(c => analysis.rangeFields.includes(c));
  const sortInIndex = columns.filter(c => analysis.sortFields.includes(c));

  if (equalityInIndex.length > 0) {
    parts.push(`Optimizes equality filters on ${equalityInIndex.join(', ')}`);
  }

  if (rangeInIndex.length > 0) {
    parts.push(`Supports range queries on ${rangeInIndex.join(', ')}`);
  }

  if (sortInIndex.length > 0) {
    parts.push(`Eliminates sort operation for ${sortInIndex.join(', ')}`);
  }

  return parts.join('. ') || 'General query optimization';
}

/**
 * Calculate priority score for a suggestion
 */
function calculatePriority(analysis: QueryAnalysis, columns: string[]): number {
  let priority = 0;

  // Equality matches are high value
  for (const col of columns) {
    if (analysis.equalityFields.includes(col)) {
      priority += PRIORITY_WEIGHTS.EQUALITY;
    }
    if (analysis.rangeFields.includes(col)) {
      priority += PRIORITY_WEIGHTS.RANGE;
    }
    if (analysis.sortFields.includes(col)) {
      priority += PRIORITY_WEIGHTS.SORT;
    }
    if (analysis.inFields.includes(col)) {
      priority += PRIORITY_WEIGHTS.IN;
    }
  }

  // Cap at 100
  return Math.min(priority, 100);
}

/**
 * Build CREATE INDEX SQL statement
 * @param collectionName - The collection/table name
 * @param indexName - The name for the index
 * @param columns - Column/field names to index
 * @returns SQL CREATE INDEX statement
 */
function buildCreateIndexSQL(
  collectionName: string,
  indexName: string,
  columns: string[]
): string {
  // Sanitize all identifiers to prevent SQL injection
  const safeCollectionName = sanitizeIdentifier(collectionName);
  const safeIndexName = sanitizeIdentifier(indexName);

  // Convert field paths to JSON extract expressions with sanitized field names
  const columnExprs = columns.map(col => {
    // Sanitize the field path to prevent injection through field names
    const safeCol = sanitizeIdentifier(col);
    return `json_extract(data, '$.${safeCol}')`;
  });

  return `CREATE INDEX IF NOT EXISTS "${safeIndexName}" ON "${safeCollectionName}" (${columnExprs.join(', ')})`;
}

/**
 * Estimate potential improvement from an index
 */
function estimateImprovement(analysis: QueryAnalysis, columns: string[]): string {
  let coverage = 0;

  for (const col of columns) {
    if (analysis.equalityFields.includes(col)) coverage += 40;
    else if (analysis.rangeFields.includes(col)) coverage += 25;
    else if (analysis.sortFields.includes(col)) coverage += 20;
    else if (analysis.inFields.includes(col)) coverage += 15;
  }

  coverage = Math.min(coverage, 95);

  if (coverage >= COVERAGE_THRESHOLDS.HIGH) {
    return 'High - likely 10x or more faster';
  } else if (coverage >= COVERAGE_THRESHOLDS.MEDIUM) {
    return 'Medium - likely 2-5x faster';
  } else if (coverage >= COVERAGE_THRESHOLDS.LOW) {
    return 'Low - marginal improvement';
  }
  return 'Minimal';
}

/**
 * Analyze index coverage for a query
 */
export function analyzeIndexCoverage<T>(
  query: MangoQuery<T>,
  existingIndexes: Array<{ name: string; columns: string[] }>
): IndexCoverage[] {
  const analysis = analyzeQuery(query);
  const allQueryFields = [
    ...analysis.equalityFields,
    ...analysis.rangeFields,
    ...analysis.sortFields,
    ...analysis.inFields,
  ];
  const uniqueQueryFields = [...new Set(allQueryFields)];

  return existingIndexes.map(index => {
    const coveredByIndex = uniqueQueryFields.filter(f => index.columns.includes(f));
    const uncovered = uniqueQueryFields.filter(f => !index.columns.includes(f));
    const coveragePercent =
      uniqueQueryFields.length > 0
        ? Math.round((coveredByIndex.length / uniqueQueryFields.length) * 100)
        : 0;

    return {
      indexName: index.name,
      columns: index.columns,
      coveragePercent,
      isFullyCovering: uncovered.length === 0 && uniqueQueryFields.length > 0,
      uncoveredFields: uncovered,
    };
  });
}

/**
 * Get EXPLAIN QUERY PLAN for a query (useful for debugging)
 */
export async function explainQuery(
  adapter: SQLiteAdapter,
  sql: string,
  params: unknown[] = []
): Promise<string[]> {
  const result = await adapter.query<{
    id: number;
    parent: number;
    notused: number;
    detail: string;
  }>(`EXPLAIN QUERY PLAN ${sql}`, params);

  return result.map(row => row.detail);
}

/**
 * Get existing indexes for a collection
 */
export async function getExistingIndexes(
  adapter: SQLiteAdapter,
  collectionName: string
): Promise<Array<{ name: string; columns: string[] }>> {
  const indexes = await adapter.query<{ name: string; sql: string }>(
    `SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql IS NOT NULL`,
    [collectionName]
  );

  return indexes.map(idx => {
    // Extract field names from json_extract expressions directly from full SQL
    // Example: CREATE INDEX "idx_test" ON "collection" (json_extract(data, '$.field'))
    const columns: string[] = [];

    // Match json_extract patterns in the entire SQL
    const fieldMatches = idx.sql.matchAll(/json_extract\s*\(\s*data\s*,\s*'\$\.([^']+)'\s*\)/g);
    for (const fieldMatch of fieldMatches) {
      if (fieldMatch[1]) {
        columns.push(fieldMatch[1]);
      }
    }

    return {
      name: idx.name,
      columns,
    };
  });
}

/**
 * Suggest indexes based on schema definition
 * Automatically suggests indexes for fields commonly used in queries
 */
export function suggestIndexesFromSchema<T>(
  schema: RxJsonSchema<RxDocumentData<T>>,
  collectionName: string
): IndexSuggestion[] {
  const suggestions: IndexSuggestion[] = [];

  // Index on primary key is automatic in SQLite

  // Suggest indexes for schema-defined indexes
  if (schema.indexes) {
    for (const indexDef of schema.indexes) {
      const columns = Array.isArray(indexDef) ? indexDef : [indexDef];
      const stringColumns = columns.filter((c): c is string => typeof c === 'string');

      if (stringColumns.length > 0) {
        // Sanitize identifiers for index name construction
        const safeCollectionName = sanitizeIdentifier(collectionName);
        const safeColumns = stringColumns.map(col => sanitizeIdentifier(col));
        const indexName = `idx_${safeCollectionName}_${safeColumns.join('_')}`.substring(0, 60);

        suggestions.push({
          columns: stringColumns,
          reason: 'Schema-defined index',
          priority: 90,
          createSQL: buildCreateIndexSQL(collectionName, indexName, stringColumns),
        });
      }
    }
  }

  // Suggest indexes for commonly filtered fields
  const properties = schema.properties || {};
  const commonFilterPatterns = ['status', 'type', 'category', 'createdAt', 'updatedAt', 'userId'];

  for (const field of commonFilterPatterns) {
    if (field in properties) {
      const safeCollectionName = sanitizeIdentifier(collectionName);
      const safeField = sanitizeIdentifier(field);
      const indexName = `idx_${safeCollectionName}_${safeField}`;

      suggestions.push({
        columns: [field],
        reason: `Common filter field: ${field}`,
        priority: 50,
        createSQL: buildCreateIndexSQL(collectionName, indexName, [field]),
      });
    }
  }

  return suggestions;
}

export default {
  analyzeQuery,
  suggestIndexes,
  analyzeIndexCoverage,
  explainQuery,
  getExistingIndexes,
  suggestIndexesFromSchema,
};
