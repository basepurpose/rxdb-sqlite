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
 */
export function getFTSTableName(collectionName: string): string {
  return `${collectionName}_fts`;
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
 */
export function getCreateFTSTableSQL(
  collectionName: string,
  config: FullTextSearchConfig
): string {
  const ftsTableName = getFTSTableName(collectionName);

  // Build tokenizer string
  let tokenizerStr: string = config.tokenizer || DEFAULT_TOKENIZER;
  if (config.tokenizerOptions) {
    const opts = Object.entries(config.tokenizerOptions)
      .map(([key, value]) => `${key} ${value}`)
      .join(' ');
    tokenizerStr = `${tokenizerStr} ${opts}`;
  }

  // FTS5 columns: doc_id (UNINDEXED for linking), plus all indexed fields
  // We use a standalone FTS5 table, not external content, for simpler sync
  const fieldColumns = config.fields.join(', ');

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
 */
export function getCreateFTSTriggerSQL(
  collectionName: string,
  config: FullTextSearchConfig
): string[] {
  const ftsTableName = getFTSTableName(collectionName);
  const triggers: string[] = [];

  // Extract field values from JSON for INSERT
  const fieldExtracts = config.fields
    .map(field => `json_extract(NEW.data, '$.${field}')`)
    .join(', ');

  // Note: We don't use oldFieldExtracts because we delete by doc_id
  // The DELETE and UPDATE triggers just need the doc_id, not the old field values

  // INSERT trigger
  triggers.push(`
    CREATE TRIGGER IF NOT EXISTS "${collectionName}_fts_insert"
    AFTER INSERT ON "${collectionName}"
    WHEN NEW.deleted = 0
    BEGIN
      INSERT INTO "${ftsTableName}" (doc_id, ${config.fields.join(', ')})
      VALUES (NEW.id, ${fieldExtracts});
    END
  `);

  // UPDATE trigger - delete old entry and insert new
  triggers.push(`
    CREATE TRIGGER IF NOT EXISTS "${collectionName}_fts_update"
    AFTER UPDATE ON "${collectionName}"
    BEGIN
      DELETE FROM "${ftsTableName}" WHERE doc_id = OLD.id;
      INSERT INTO "${ftsTableName}" (doc_id, ${config.fields.join(', ')})
      SELECT NEW.id, ${fieldExtracts}
      WHERE NEW.deleted = 0;
    END
  `);

  // DELETE trigger
  triggers.push(`
    CREATE TRIGGER IF NOT EXISTS "${collectionName}_fts_delete"
    AFTER DELETE ON "${collectionName}"
    BEGIN
      DELETE FROM "${ftsTableName}" WHERE doc_id = OLD.id;
    END
  `);

  return triggers;
}

/**
 * Generate SQL to populate FTS table from existing data
 * Call this after creating FTS table if collection already has data
 */
export function getPopulateFTSSQL(
  collectionName: string,
  config: FullTextSearchConfig
): string {
  const ftsTableName = getFTSTableName(collectionName);

  const fieldExtracts = config.fields
    .map(field => `json_extract(data, '$.${field}')`)
    .join(', ');

  return `
    INSERT INTO "${ftsTableName}" (doc_id, ${config.fields.join(', ')})
    SELECT id, ${fieldExtracts}
    FROM "${collectionName}"
    WHERE deleted = 0
  `;
}

/**
 * Translate a $text query to SQL using FTS5
 */
export function translateTextQuery(
  collectionName: string,
  textQuery: TextSearchQuery,
  config: FullTextSearchConfig
): { sql: string; params: unknown[] } {
  const ftsTableName = getFTSTableName(collectionName);

  let searchQuery = textQuery.$search;

  // If a specific field is requested, prefix the query
  if (textQuery.$field && config.fields.includes(textQuery.$field)) {
    searchQuery = `${textQuery.$field}:${searchQuery}`;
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
 */
export function buildFTSSearchQuery(
  collectionName: string,
  searchQuery: string,
  _config: FullTextSearchConfig,
  options: {
    limit?: number;
    offset?: number;
    includeScore?: boolean;
  } = {}
): { sql: string; params: unknown[] } {
  // Note: _config is available for future extensions (field-specific weights, etc.)
  const ftsTableName = getFTSTableName(collectionName);

  let sql: string;

  if (options.includeScore) {
    // Include BM25 relevance score
    sql = `
      SELECT
        main.data,
        bm25("${ftsTableName}") as score
      FROM "${collectionName}" AS main
      INNER JOIN "${ftsTableName}" ON main.id = "${ftsTableName}".doc_id
      WHERE "${ftsTableName}" MATCH ?
        AND main.deleted = 0
      ORDER BY score
    `;
  } else {
    sql = `
      SELECT main.data
      FROM "${collectionName}" AS main
      INNER JOIN "${ftsTableName}" ON main.id = "${ftsTableName}".doc_id
      WHERE "${ftsTableName}" MATCH ?
        AND main.deleted = 0
      ORDER BY bm25("${ftsTableName}")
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
 */
export function getDropFTSSQL(collectionName: string): string[] {
  const ftsTableName = getFTSTableName(collectionName);

  return [
    `DROP TRIGGER IF EXISTS "${collectionName}_fts_insert"`,
    `DROP TRIGGER IF EXISTS "${collectionName}_fts_update"`,
    `DROP TRIGGER IF EXISTS "${collectionName}_fts_delete"`,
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
 */
export function buildHighlightQuery(
  collectionName: string,
  searchQuery: string,
  field: string,
  markers: { start: string; end: string } = { start: '<b>', end: '</b>' }
): { sql: string; params: unknown[] } {
  const ftsTableName = getFTSTableName(collectionName);

  const sql = `
    SELECT
      doc_id,
      highlight("${ftsTableName}", ${field === 'doc_id' ? 0 : 1}, ?, ?) as highlighted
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
  const {
    startMarker = '<b>',
    endMarker = '</b>',
    ellipsis = '...',
    maxTokens = 64,
  } = options;

  const sql = `
    SELECT
      doc_id,
      snippet("${ftsTableName}", ${field === 'doc_id' ? 0 : 1}, ?, ?, ?, ?) as snippet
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
