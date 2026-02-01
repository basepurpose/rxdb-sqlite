/**
 * Full-Text Search (FTS5) Support
 *
 * Provides full-text search capabilities using SQLite's FTS5 extension.
 * This module handles:
 * - FTS5 virtual table creation
 * - Document indexing
 * - Query translation for $text operator
 */

import type { RxJsonSchema, RxDocumentData } from 'rxdb';
import type { SQLiteAdapter } from '../types/index.js';
import { sanitizeIdentifier } from '../validation.js';

/**
 * Full-text search configuration for a schema
 */
export interface FullTextSearchConfig {
  /**
   * Fields to include in full-text search index
   * These should be string fields in your schema
   */
  fields: string[];

  /**
   * FTS5 tokenizer to use
   * @default 'unicode61'
   */
  tokenizer?: 'unicode61' | 'porter' | 'ascii' | 'trigram';

  /**
   * Additional tokenizer options
   * e.g., { remove_diacritics: 1 }
   */
  tokenizerOptions?: Record<string, string | number>;

  /**
   * Optional field weights for BM25 ranking
   * Higher weights make matches in that field more important
   * @example { title: 2.0, content: 1.0 } // title matches are twice as important
   */
  fieldWeights?: Record<string, number>;
}

/**
 * Text search query options
 */
export interface TextSearchQuery {
  /**
   * The search query string
   */
  $search: string;

  /**
   * Optional: Specific field to search in
   */
  $field?: string;
}

/**
 * Default FTS5 tokenizer
 */
const DEFAULT_TOKENIZER = 'unicode61';

/**
 * Get the FTS table name for a collection
 * @param collectionName - The collection/table name
 * @returns Sanitized FTS table name
 */
export function getFTSTableName(collectionName: string): string {
  return `${sanitizeIdentifier(collectionName)}_fts`;
}

/**
 * Extract FTS configuration from schema
 * Looks for 'fulltext' property in schema definition
 */
export function extractFTSConfig<T>(
  schema: RxJsonSchema<RxDocumentData<T>>
): FullTextSearchConfig | null {
  // Check for fulltext configuration in schema
  const fulltext = (schema as any).fulltext as FullTextSearchConfig | undefined;

  if (!fulltext || !fulltext.fields || fulltext.fields.length === 0) {
    return null;
  }

  const config: FullTextSearchConfig = {
    fields: fulltext.fields,
    tokenizer: fulltext.tokenizer || DEFAULT_TOKENIZER,
  };

  if (fulltext.tokenizerOptions) {
    config.tokenizerOptions = fulltext.tokenizerOptions;
  }

  return config;
}

/**
 * Generate SQL to create an FTS5 virtual table
 * Uses a standalone FTS5 table (not external content) for simpler sync
 * @param collectionName - The collection/table name
 * @param config - FTS configuration with fields and tokenizer
 * @returns SQL to create FTS5 virtual table
 */
export function getCreateFTSTableSQL(
  collectionName: string,
  config: FullTextSearchConfig
): string {
  const ftsTableName = getFTSTableName(collectionName);

  // Build tokenizer string - tokenizer names are predefined constants, safe to use
  let tokenizerStr: string = config.tokenizer || DEFAULT_TOKENIZER;
  if (config.tokenizerOptions) {
    const opts = Object.entries(config.tokenizerOptions)
      .map(([key, value]) => `${key} ${value}`)
      .join(' ');
    tokenizerStr = `${tokenizerStr} ${opts}`;
  }

  // FTS5 columns: doc_id (UNINDEXED for linking), plus all indexed fields
  // Sanitize field names to prevent SQL injection
  const safeFields = config.fields.map(field => sanitizeIdentifier(field));
  const fieldColumns = safeFields.join(', ');

  return `
    CREATE VIRTUAL TABLE IF NOT EXISTS "${ftsTableName}"
    USING fts5(
      doc_id UNINDEXED,
      ${fieldColumns},
      tokenize='${tokenizerStr}'
    )
  `;
}

/**
 * Generate SQL to create FTS triggers for automatic sync
 * These triggers keep FTS index in sync with main table
 * @param collectionName - The collection/table name
 * @param config - FTS configuration with fields
 * @returns Array of SQL trigger creation statements
 */
export function getCreateFTSTriggerSQL(
  collectionName: string,
  config: FullTextSearchConfig
): string[] {
  const ftsTableName = getFTSTableName(collectionName);
  const safeCollectionName = sanitizeIdentifier(collectionName);
  const triggers: string[] = [];

  // Sanitize field names to prevent SQL injection
  const safeFields = config.fields.map(field => sanitizeIdentifier(field));

  // Extract field values from JSON for INSERT (with sanitized field paths)
  const fieldExtracts = config.fields
    .map(field => `json_extract(NEW.data, '$.${sanitizeIdentifier(field)}')`)
    .join(', ');

  // Note: We don't use oldFieldExtracts because we delete by doc_id
  // The DELETE and UPDATE triggers just need the doc_id, not the old field values

  // INSERT trigger
  triggers.push(`
    CREATE TRIGGER IF NOT EXISTS "${safeCollectionName}_fts_insert"
    AFTER INSERT ON "${safeCollectionName}"
    WHEN NEW.deleted = 0
    BEGIN
      INSERT INTO "${ftsTableName}" (doc_id, ${safeFields.join(', ')})
      VALUES (NEW.id, ${fieldExtracts});
    END
  `);

  // UPDATE trigger - delete old entry and insert new
  triggers.push(`
    CREATE TRIGGER IF NOT EXISTS "${safeCollectionName}_fts_update"
    AFTER UPDATE ON "${safeCollectionName}"
    BEGIN
      DELETE FROM "${ftsTableName}" WHERE doc_id = OLD.id;
      INSERT INTO "${ftsTableName}" (doc_id, ${safeFields.join(', ')})
      SELECT NEW.id, ${fieldExtracts}
      WHERE NEW.deleted = 0;
    END
  `);

  // DELETE trigger
  triggers.push(`
    CREATE TRIGGER IF NOT EXISTS "${safeCollectionName}_fts_delete"
    AFTER DELETE ON "${safeCollectionName}"
    BEGIN
      DELETE FROM "${ftsTableName}" WHERE doc_id = OLD.id;
    END
  `);

  return triggers;
}

/**
 * Generate SQL to populate FTS table from existing data
 * Call this after creating FTS table if collection already has data
 * @param collectionName - The collection/table name
 * @param config - FTS configuration with fields
 * @returns SQL to populate FTS table from existing documents
 */
export function getPopulateFTSSQL(
  collectionName: string,
  config: FullTextSearchConfig
): string {
  const ftsTableName = getFTSTableName(collectionName);
  const safeCollectionName = sanitizeIdentifier(collectionName);

  // Sanitize field names
  const safeFields = config.fields.map(field => sanitizeIdentifier(field));

  const fieldExtracts = config.fields
    .map(field => `json_extract(data, '$.${sanitizeIdentifier(field)}')`)
    .join(', ');

  return `
    INSERT INTO "${ftsTableName}" (doc_id, ${safeFields.join(', ')})
    SELECT id, ${fieldExtracts}
    FROM "${safeCollectionName}"
    WHERE deleted = 0
  `;
}

/**
 * Translate a $text query to SQL using FTS5
 * @param collectionName - The collection/table name
 * @param textQuery - The text search query
 * @param config - FTS configuration
 * @returns SQL fragment and parameters
 */
export function translateTextQuery(
  collectionName: string,
  textQuery: TextSearchQuery,
  config: FullTextSearchConfig
): { sql: string; params: unknown[] } {
  const ftsTableName = getFTSTableName(collectionName);

  let searchQuery = textQuery.$search;

  // If a specific field is requested, prefix the query with sanitized field name
  if (textQuery.$field && config.fields.includes(textQuery.$field)) {
    const safeField = sanitizeIdentifier(textQuery.$field);
    searchQuery = `${safeField}:${searchQuery}`;
  }

  // Use FTS5 MATCH operator via subquery
  const sql = `id IN (
    SELECT doc_id FROM "${ftsTableName}"
    WHERE "${ftsTableName}" MATCH ?
  )`;

  return {
    sql,
    params: [searchQuery],
  };
}

/**
 * Build a full-text search query with ranking
 * Returns documents sorted by relevance
 * @param collectionName - The collection/table name
 * @param searchQuery - The FTS search query
 * @param config - FTS configuration (used for field weights)
 * @param options - Query options (limit, offset, includeScore)
 * @returns SQL query and parameters
 */
export function buildFTSSearchQuery(
  collectionName: string,
  searchQuery: string,
  config: FullTextSearchConfig,
  options: {
    limit?: number;
    offset?: number;
    includeScore?: boolean;
  } = {}
): { sql: string; params: unknown[] } {
  const ftsTableName = getFTSTableName(collectionName);
  const safeCollectionName = sanitizeIdentifier(collectionName);

  // Build BM25 weights if configured (column 0 is doc_id which is unweighted)
  let bm25Args = '';
  if (config.fieldWeights) {
    const weights = config.fields.map(field => config.fieldWeights?.[field] ?? 1.0);
    // First column (doc_id) has weight 0, then each field in order
    bm25Args = `0, ${weights.join(', ')}`;
  }

  const bm25Call = bm25Args
    ? `bm25("${ftsTableName}", ${bm25Args})`
    : `bm25("${ftsTableName}")`;

  let sql: string;

  if (options.includeScore) {
    // Include BM25 relevance score
    sql = `
      SELECT
        main.data,
        ${bm25Call} as score
      FROM "${safeCollectionName}" AS main
      INNER JOIN "${ftsTableName}" ON main.id = "${ftsTableName}".doc_id
      WHERE "${ftsTableName}" MATCH ?
        AND main.deleted = 0
      ORDER BY score
    `;
  } else {
    sql = `
      SELECT main.data
      FROM "${safeCollectionName}" AS main
      INNER JOIN "${ftsTableName}" ON main.id = "${ftsTableName}".doc_id
      WHERE "${ftsTableName}" MATCH ?
        AND main.deleted = 0
      ORDER BY ${bm25Call}
    `;
  }

  if (options.limit !== undefined) {
    sql += ` LIMIT ${options.limit}`;
  }

  if (options.offset !== undefined) {
    sql += ` OFFSET ${options.offset}`;
  }

  return {
    sql,
    params: [searchQuery],
  };
}

/**
 * Get SQL to rebuild the FTS index
 * Useful after bulk operations or if index gets out of sync
 */
export function getRebuildFTSSQL(
  collectionName: string,
  config: FullTextSearchConfig
): string[] {
  const ftsTableName = getFTSTableName(collectionName);

  return [
    `DELETE FROM "${ftsTableName}"`,
    getPopulateFTSSQL(collectionName, config),
  ];
}

/**
 * Get SQL to drop FTS table and triggers
 * @param collectionName - The collection/table name
 * @returns Array of SQL statements to drop FTS table and triggers
 */
export function getDropFTSSQL(collectionName: string): string[] {
  const ftsTableName = getFTSTableName(collectionName);
  const safeCollectionName = sanitizeIdentifier(collectionName);

  return [
    `DROP TRIGGER IF EXISTS "${safeCollectionName}_fts_insert"`,
    `DROP TRIGGER IF EXISTS "${safeCollectionName}_fts_update"`,
    `DROP TRIGGER IF EXISTS "${safeCollectionName}_fts_delete"`,
    `DROP TABLE IF EXISTS "${ftsTableName}"`,
  ];
}

/**
 * Check if FTS is supported by the adapter
 * FTS5 should be available in all SQLite builds we support
 */
export async function isFTSSupported(adapter: SQLiteAdapter): Promise<boolean> {
  try {
    // Try to create a temporary FTS5 table to check support
    await adapter.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS "_fts_check"
      USING fts5(content)
    `);
    await adapter.exec(`DROP TABLE IF EXISTS "_fts_check"`);
    return true;
  } catch {
    return false;
  }
}

/**
 * Highlight search results with markers
 * Uses FTS5's highlight() function
 * @param collectionName - The collection/table name
 * @param searchQuery - The FTS search query
 * @param field - The field to highlight
 * @param markers - Start and end markers for highlighting
 * @returns SQL query and parameters
 */
export function buildHighlightQuery(
  collectionName: string,
  searchQuery: string,
  field: string,
  markers: { start: string; end: string } = { start: '<b>', end: '</b>' }
): { sql: string; params: unknown[] } {
  const ftsTableName = getFTSTableName(collectionName);
  const safeField = sanitizeIdentifier(field);

  // Determine column index - doc_id is always column 0
  const columnIndex = safeField === 'doc_id' ? 0 : 1;

  const sql = `
    SELECT
      doc_id,
      highlight("${ftsTableName}", ${columnIndex}, ?, ?) as highlighted
    FROM "${ftsTableName}"
    WHERE "${ftsTableName}" MATCH ?
  `;

  return {
    sql,
    params: [markers.start, markers.end, searchQuery],
  };
}

/**
 * Get snippet of matching text (useful for search result previews)
 * @param collectionName - The collection/table name
 * @param searchQuery - The FTS search query
 * @param field - The field to extract snippet from
 * @param options - Snippet formatting options
 * @returns SQL query and parameters
 */
export function buildSnippetQuery(
  collectionName: string,
  searchQuery: string,
  field: string,
  options: {
    startMarker?: string;
    endMarker?: string;
    ellipsis?: string;
    maxTokens?: number;
  } = {}
): { sql: string; params: unknown[] } {
  const ftsTableName = getFTSTableName(collectionName);
  const safeField = sanitizeIdentifier(field);
  const {
    startMarker = '<b>',
    endMarker = '</b>',
    ellipsis = '...',
    maxTokens = 64,
  } = options;

  // Determine column index - doc_id is always column 0
  const columnIndex = safeField === 'doc_id' ? 0 : 1;

  const sql = `
    SELECT
      doc_id,
      snippet("${ftsTableName}", ${columnIndex}, ?, ?, ?, ?) as snippet
    FROM "${ftsTableName}"
    WHERE "${ftsTableName}" MATCH ?
  `;

  return {
    sql,
    params: [startMarker, endMarker, ellipsis, maxTokens, searchQuery],
  };
}

export default {
  getFTSTableName,
  extractFTSConfig,
  getCreateFTSTableSQL,
  getCreateFTSTriggerSQL,
  getPopulateFTSSQL,
  translateTextQuery,
  buildFTSSearchQuery,
  getRebuildFTSSQL,
  getDropFTSSQL,
  isFTSSupported,
  buildHighlightQuery,
  buildSnippetQuery,
};
