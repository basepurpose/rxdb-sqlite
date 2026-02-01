/**
 * Mango to SQL Query Translator
 *
 * Translates MongoDB/Mango-style query selectors to SQL queries
 * for use with SQLite's JSON functions.
 */

import type { MangoOperator, TranslatedQuery } from '../types/index.js';

/**
 * Options for query translation
 */
export interface TranslateOptions {
  /**
   * Sort specification
   */
  sort?: Array<{ [field: string]: 'asc' | 'desc' }> | undefined;

  /**
   * Number of documents to skip
   */
  skip?: number | undefined;

  /**
   * Maximum number of documents to return
   */
  limit?: number | undefined;

  /**
   * Prefer LIKE over REGEXP for simple patterns (faster)
   */
  preferLike?: boolean | undefined;

  /**
   * Whether the adapter supports the REGEXP SQL function
   * When false, complex regex patterns will throw an error
   * @default true
   */
  supportsRegexp?: boolean | undefined;

  /**
   * Table name for internal field mapping
   */
  tableName?: string | undefined;

  /**
   * Collection name (required for FTS queries)
   */
  collectionName?: string | undefined;

  /**
   * Fields indexed for full-text search
   */
  ftsFields?: string[] | undefined;
}

/**
 * Internal field mappings - these RxDB fields are stored as columns, not in JSON
 */
const INTERNAL_FIELD_MAPPINGS: Record<string, string> = {
  _deleted: 'deleted',
  _rev: 'revision',
  '_meta.lwt': 'last_write_time',
};

/**
 * Maps Mango type names to SQLite json_type() return values
 */
const TYPE_MAPPINGS: Record<string, string[]> = {
  string: ['text'],
  number: ['integer', 'real'],
  boolean: ['true', 'false'],
  object: ['object'],
  array: ['array'],
  null: ['null'],
};

/**
 * Translate a Mango selector to SQL WHERE clause
 */
export function translateMangoToSQL(
  selector: Record<string, unknown>,
  options: TranslateOptions = {}
): TranslatedQuery {
  const params: unknown[] = [];

  // Handle empty selector - match all
  if (!selector || Object.keys(selector).length === 0) {
    const result: TranslatedQuery = {
      whereClause: '1 = 1',
      params: [],
      orderByClause: translateSort(options.sort),
    };
    if (options.limit !== undefined) result.limit = options.limit;
    if (options.skip !== undefined) result.offset = options.skip;
    return result;
  }

  const whereClause = translateSelector(selector, params, options);

  const result: TranslatedQuery = {
    whereClause,
    params,
    orderByClause: translateSort(options.sort),
  };
  if (options.limit !== undefined) result.limit = options.limit;
  if (options.skip !== undefined) result.offset = options.skip;
  return result;
}

/**
 * Translate a selector object to SQL WHERE clause
 */
function translateSelector(
  selector: Record<string, unknown>,
  params: unknown[],
  options: TranslateOptions
): string {
  const conditions: string[] = [];

  for (const [key, value] of Object.entries(selector)) {
    if (key === '$text') {
      // Full-text search operator
      const condition = translateTextOperator(value, params, options);
      if (condition) {
        conditions.push(condition);
      }
    } else if (key.startsWith('$')) {
      // Logical operator at root level
      const condition = translateLogicalOperator(
        key as MangoOperator,
        value,
        params,
        options
      );
      if (condition) {
        conditions.push(condition);
      }
    } else {
      // Field condition
      const condition = translateFieldCondition(key, value, params, options);
      if (condition) {
        conditions.push(condition);
      }
    }
  }

  if (conditions.length === 0) {
    return '1 = 1';
  }

  if (conditions.length === 1) {
    return conditions[0]!;
  }

  return `(${conditions.join(' AND ')})`;
}

/**
 * Translate $text operator to FTS5 query
 */
function translateTextOperator(
  value: unknown,
  params: unknown[],
  options: TranslateOptions
): string {
  if (!options.collectionName) {
    throw new Error(
      `[MANGO_QUERY_ERROR] $text operator requires collectionName in options. ` +
      `This is set automatically when using the storage instance.`
    );
  }

  if (!options.ftsFields || options.ftsFields.length === 0) {
    throw new Error(
      `[MANGO_QUERY_ERROR] $text operator requires full-text search to be enabled on the collection. ` +
      `Add a "fulltext" configuration to your schema: { fulltext: { fields: ["field1", "field2"] } }`
    );
  }

  const ftsTableName = `${options.collectionName}_fts`;

  // Handle different $text query formats
  if (typeof value === 'string') {
    // Simple string query
    params.push(value);
    return `id IN (SELECT doc_id FROM "${ftsTableName}" WHERE "${ftsTableName}" MATCH ?)`;
  }

  if (typeof value === 'object' && value !== null) {
    const textQuery = value as Record<string, unknown>;

    // Must have $search
    if (!textQuery.$search || typeof textQuery.$search !== 'string') {
      throw new Error(
        `[MANGO_QUERY_ERROR] $text operator requires a $search string. ` +
        `Example: { $text: { $search: "search terms" } }`
      );
    }

    let searchQuery = textQuery.$search as string;

    // If $field is specified, prefix the query with the field name
    if (textQuery.$field && typeof textQuery.$field === 'string') {
      if (!options.ftsFields.includes(textQuery.$field)) {
        throw new Error(
          `[MANGO_QUERY_ERROR] Field "${textQuery.$field}" is not indexed for full-text search. ` +
          `Indexed fields: ${options.ftsFields.join(', ')}`
        );
      }
      searchQuery = `${textQuery.$field}:${searchQuery}`;
    }

    params.push(searchQuery);
    return `id IN (SELECT doc_id FROM "${ftsTableName}" WHERE "${ftsTableName}" MATCH ?)`;
  }

  throw new Error(
    `[MANGO_QUERY_ERROR] $text operator requires a string or object with $search. ` +
    `Examples: { $text: "search terms" } or { $text: { $search: "search terms" } }`
  );
}

/**
 * Translate a logical operator ($and, $or, $not, $nor)
 */
function translateLogicalOperator(
  operator: MangoOperator,
  value: unknown,
  params: unknown[],
  options: TranslateOptions
): string {
  switch (operator) {
    case '$and': {
      if (!Array.isArray(value)) {
        throw new Error(
          `[MANGO_QUERY_ERROR] $and operator requires an array of conditions, but received ${typeof value}. ` +
          `Example: { $and: [{ field1: "value1" }, { field2: "value2" }] }`
        );
      }
      const conditions = value.map((v) =>
        translateSelector(v as Record<string, unknown>, params, options)
      );
      return conditions.length > 0 ? `(${conditions.join(' AND ')})` : '1 = 1';
    }

    case '$or': {
      if (!Array.isArray(value)) {
        throw new Error(
          `[MANGO_QUERY_ERROR] $or operator requires an array of conditions, but received ${typeof value}. ` +
          `Example: { $or: [{ field1: "value1" }, { field2: "value2" }] }`
        );
      }
      const conditions = value.map((v) =>
        translateSelector(v as Record<string, unknown>, params, options)
      );
      return conditions.length > 0 ? `(${conditions.join(' OR ')})` : '0 = 1';
    }

    case '$not': {
      const innerCondition = translateSelector(
        value as Record<string, unknown>,
        params,
        options
      );
      return `NOT (${innerCondition})`;
    }

    case '$nor': {
      if (!Array.isArray(value)) {
        throw new Error(
          `[MANGO_QUERY_ERROR] $nor operator requires an array of conditions, but received ${typeof value}. ` +
          `Example: { $nor: [{ field1: "value1" }, { field2: "value2" }] }`
        );
      }
      const conditions = value.map((v) =>
        translateSelector(v as Record<string, unknown>, params, options)
      );
      return conditions.length > 0
        ? `NOT (${conditions.join(' OR ')})`
        : '1 = 1';
    }

    default:
      throw new Error(
        `[MANGO_QUERY_ERROR] Unknown logical operator: "${operator}". ` +
        `Supported logical operators: $and, $or, $not, $nor`
      );
  }
}

/**
 * Translate a field condition to SQL
 */
function translateFieldCondition(
  field: string,
  value: unknown,
  params: unknown[],
  options: TranslateOptions
): string {
  const sqlField = fieldToSQL(field);

  // Direct equality (implicit $eq)
  if (value === null) {
    return `${sqlField} IS NULL`;
  }

  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value) ||
    value instanceof Date
  ) {
    return translateComparisonOperator(sqlField, '$eq', value, params);
  }

  // Object with operators
  const conditions: string[] = [];
  let regexValue: unknown = null;
  let regexOptions: string | undefined;

  // First pass: collect $regex and $options together
  for (const [op, opValue] of Object.entries(value)) {
    if (op === '$regex') {
      regexValue = opValue;
    } else if (op === '$options') {
      regexOptions = opValue as string;
    }
  }

  // Second pass: process all operators
  for (const [op, opValue] of Object.entries(value)) {
    if (op === '$options') {
      continue; // Handled with $regex
    }

    if (op === '$regex') {
      const condition = translateRegex(
        sqlField,
        regexValue as string,
        regexOptions,
        params,
        options
      );
      conditions.push(condition);
    } else if (op === '$not') {
      // $not wraps another condition
      const innerCondition = translateFieldCondition(
        field,
        opValue,
        params,
        options
      );
      conditions.push(`NOT (${innerCondition})`);
    } else if (op.startsWith('$')) {
      const condition = translateComparisonOperator(
        sqlField,
        op as MangoOperator,
        opValue,
        params
      );
      if (condition) {
        conditions.push(condition);
      }
    }
  }

  return conditions.length === 1
    ? conditions[0]!
    : conditions.length > 1
      ? `(${conditions.join(' AND ')})`
      : '1 = 1';
}

/**
 * Convert a field path to SQL expression
 */
function fieldToSQL(field: string): string {
  // Check if it's an internal RxDB field
  if (INTERNAL_FIELD_MAPPINGS[field]) {
    return INTERNAL_FIELD_MAPPINGS[field]!;
  }

  // Check for nested internal fields
  for (const [internalField, sqlColumn] of Object.entries(
    INTERNAL_FIELD_MAPPINGS
  )) {
    if (field === internalField) {
      return sqlColumn;
    }
  }

  // Convert dot notation to JSON path
  // Handle array indices: items.0.name -> items[0].name
  const jsonPath = field
    .split('.')
    .map((part, index) => {
      if (/^\d+$/.test(part)) {
        return `[${part}]`;
      }
      return index === 0 ? part : `.${part}`;
    })
    .join('');

  return `json_extract(data, '$.${jsonPath}')`;
}

/**
 * Translate a comparison operator to SQL
 */
function translateComparisonOperator(
  sqlField: string,
  operator: MangoOperator | '$eq',
  value: unknown,
  params: unknown[]
): string {
  switch (operator) {
    case '$eq':
      if (value === null) {
        return `${sqlField} IS NULL`;
      }
      params.push(convertValue(value));
      return `${sqlField} = ?`;

    case '$ne':
      if (value === null) {
        return `${sqlField} IS NOT NULL`;
      }
      params.push(convertValue(value));
      return `${sqlField} != ?`;

    case '$gt':
      params.push(convertValue(value));
      return `${sqlField} > ?`;

    case '$gte':
      params.push(convertValue(value));
      return `${sqlField} >= ?`;

    case '$lt':
      params.push(convertValue(value));
      return `${sqlField} < ?`;

    case '$lte':
      params.push(convertValue(value));
      return `${sqlField} <= ?`;

    case '$in': {
      if (!Array.isArray(value)) {
        throw new Error(
          `[MANGO_QUERY_ERROR] $in operator requires an array of values, but received ${typeof value}. ` +
          `Example: { field: { $in: ["value1", "value2"] } }`
        );
      }
      if (value.length === 0) {
        return '0 = 1'; // Empty $in matches nothing
      }
      const placeholders = value.map(() => '?').join(', ');
      value.forEach((v) => params.push(convertValue(v)));
      return `${sqlField} IN (${placeholders})`;
    }

    case '$nin': {
      if (!Array.isArray(value)) {
        throw new Error(
          `[MANGO_QUERY_ERROR] $nin operator requires an array of values, but received ${typeof value}. ` +
          `Example: { field: { $nin: ["value1", "value2"] } }`
        );
      }
      if (value.length === 0) {
        return '1 = 1'; // Empty $nin matches everything
      }
      const placeholders = value.map(() => '?').join(', ');
      value.forEach((v) => params.push(convertValue(v)));
      return `${sqlField} NOT IN (${placeholders})`;
    }

    case '$exists':
      return value
        ? `${sqlField} IS NOT NULL`
        : `${sqlField} IS NULL`;

    case '$type': {
      const sqlTypes = TYPE_MAPPINGS[value as string];
      if (!sqlTypes) {
        const supportedTypes = Object.keys(TYPE_MAPPINGS).join(', ');
        throw new Error(
          `[MANGO_QUERY_ERROR] Unknown $type value: "${value}". ` +
          `Supported types: ${supportedTypes}`
        );
      }
      // json_type returns: null, true, false, integer, real, text, array, object
      const typeField = sqlField.replace('json_extract', 'json_type');
      if (sqlTypes.length === 1) {
        return `${typeField} = '${sqlTypes[0]}'`;
      }
      return `${typeField} IN (${sqlTypes.map((t) => `'${t}'`).join(', ')})`;
    }

    case '$size': {
      // Get array length
      const lengthField = sqlField.replace('json_extract', 'json_array_length');
      params.push(value);
      return `${lengthField} = ?`;
    }

    case '$elemMatch': {
      // Array element matching - complex query using json_each
      return translateElemMatch(sqlField, value as Record<string, unknown>, params);
    }

    case '$all': {
      // Array must contain all values
      if (!Array.isArray(value)) {
        throw new Error(
          `[MANGO_QUERY_ERROR] $all operator requires an array of values, but received ${typeof value}. ` +
          `Example: { arrayField: { $all: ["value1", "value2"] } }`
        );
      }
      if (value.length === 0) {
        return '1 = 1';
      }
      // Each value must exist in the array
      const conditions = value.map((v) => {
        params.push(JSON.stringify(v));
        // Use json_each to search for the value in the array
        const jsonPath = sqlField.match(/json_extract\(data, '(.+)'\)/)?.[1] ?? '$';
        return `EXISTS (SELECT 1 FROM json_each(data, '${jsonPath}') WHERE value = json(?))`;
      });
      return `(${conditions.join(' AND ')})`;
    }

    default:
      throw new Error(
        `[MANGO_QUERY_ERROR] Unknown comparison operator: "${operator}". ` +
        `Supported comparison operators: $eq, $ne, $gt, $gte, $lt, $lte, $in, $nin, $exists, $type, $size, $elemMatch, $all, $regex`
      );
  }
}

/**
 * Translate $elemMatch to SQL using json_each
 */
function translateElemMatch(
  sqlField: string,
  conditions: Record<string, unknown>,
  params: unknown[]
): string {
  // Extract the JSON path from the field
  const jsonPath = sqlField.match(/json_extract\(data, '(.+)'\)/)?.[1] ?? '$';

  // Build conditions for each element
  const elemConditions: string[] = [];

  for (const [key, value] of Object.entries(conditions)) {
    if (key.startsWith('$')) {
      // Direct operator on array element value
      const elemField = 'json_each.value';
      const condition = translateComparisonOperator(
        elemField,
        key as MangoOperator,
        value,
        params
      );
      elemConditions.push(condition);
    } else {
      // Nested field within array element
      const elemField = `json_extract(json_each.value, '$.${key}')`;
      if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
        // Has operators
        for (const [op, opValue] of Object.entries(value)) {
          const condition = translateComparisonOperator(
            elemField,
            op as MangoOperator,
            opValue,
            params
          );
          elemConditions.push(condition);
        }
      } else {
        // Direct equality
        params.push(convertValue(value));
        elemConditions.push(`${elemField} = ?`);
      }
    }
  }

  const whereClause = elemConditions.length > 0
    ? elemConditions.join(' AND ')
    : '1 = 1';

  return `EXISTS (SELECT 1 FROM json_each(data, '${jsonPath}') WHERE ${whereClause})`;
}

/**
 * Translate $regex to SQL
 * @param sqlField - The SQL field expression
 * @param pattern - The regex pattern
 * @param options - Regex options (e.g., 'i' for case-insensitive)
 * @param params - Array to append SQL parameters to
 * @param translationOptions - Query translation options
 * @returns SQL condition string
 * @throws Error if REGEXP is not supported and pattern can't be converted to LIKE
 */
function translateRegex(
  sqlField: string,
  pattern: string,
  options: string | undefined,
  params: unknown[],
  translationOptions: TranslateOptions
): string {
  const caseInsensitive = options?.includes('i');
  const supportsRegexp = translationOptions.supportsRegexp !== false; // Default to true

  // Try to optimize simple patterns to LIKE
  // This is preferred when: explicitly requested, or when REGEXP is not supported
  if (translationOptions.preferLike || !supportsRegexp) {
    const likePattern = regexToLike(pattern);
    if (likePattern !== null) {
      params.push(likePattern);
      if (caseInsensitive) {
        return `LOWER(${sqlField}) LIKE LOWER(?)`;
      }
      return `${sqlField} LIKE ?`;
    }

    // If we can't convert to LIKE and REGEXP is not supported, throw
    if (!supportsRegexp) {
      throw new Error(
        `[MANGO_QUERY_ERROR] $regex pattern "${pattern}" cannot be converted to LIKE and REGEXP is not supported on this platform. ` +
        `Supported patterns for LIKE conversion: ^prefix, suffix$, ^exact$, or simple alphanumeric strings. ` +
        `Consider using a simpler pattern or a platform that supports REGEXP (Node.js, Electron).`
      );
    }
  }

  // Use REGEXP (requires custom function in SQLite)
  params.push(pattern);
  if (caseInsensitive) {
    return `LOWER(${sqlField}) REGEXP LOWER(?)`;
  }
  return `${sqlField} REGEXP ?`;
}

/**
 * Try to convert a regex pattern to a LIKE pattern
 * Returns null if the pattern can't be converted
 */
function regexToLike(pattern: string): string | null {
  // Simple "starts with" pattern: ^foo
  if (pattern.startsWith('^') && !pattern.includes('$')) {
    const rest = pattern.slice(1);
    if (/^[a-zA-Z0-9_\- ]+$/.test(rest)) {
      return `${rest}%`;
    }
  }

  // Simple "ends with" pattern: foo$
  if (pattern.endsWith('$') && !pattern.includes('^')) {
    const rest = pattern.slice(0, -1);
    if (/^[a-zA-Z0-9_\- ]+$/.test(rest)) {
      return `%${rest}`;
    }
  }

  // Simple "contains" pattern (no anchors)
  if (!pattern.includes('^') && !pattern.includes('$')) {
    if (/^[a-zA-Z0-9_\- ]+$/.test(pattern)) {
      return `%${pattern}%`;
    }
  }

  // Exact match pattern: ^foo$
  if (pattern.startsWith('^') && pattern.endsWith('$')) {
    const rest = pattern.slice(1, -1);
    if (/^[a-zA-Z0-9_\- ]+$/.test(rest)) {
      return rest;
    }
  }

  return null;
}

/**
 * Convert a JavaScript value to SQLite-compatible value
 */
function convertValue(value: unknown): unknown {
  if (typeof value === 'boolean') {
    return value ? 1 : 0;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  return value;
}

/**
 * Translate sort specification to SQL ORDER BY clause
 */
function translateSort(
  sort?: Array<{ [field: string]: 'asc' | 'desc' }>
): string {
  if (!sort || sort.length === 0) {
    return '';
  }

  const clauses = sort.map((sortObj) => {
    const [field, direction] = Object.entries(sortObj)[0]!;
    const sqlField = fieldToSQL(field);
    return `${sqlField} ${direction.toUpperCase()}`;
  });

  return clauses.join(', ');
}

/**
 * Build a complete SELECT query
 */
export function buildSelectQuery(
  tableName: string,
  translated: TranslatedQuery,
  columns: string = '*'
): { sql: string; params: unknown[] } {
  let sql = `SELECT ${columns} FROM "${tableName}"`;

  if (translated.whereClause && translated.whereClause !== '1 = 1') {
    sql += ` WHERE ${translated.whereClause}`;
  }

  if (translated.orderByClause) {
    sql += ` ORDER BY ${translated.orderByClause}`;
  }

  if (translated.limit !== undefined) {
    sql += ` LIMIT ${translated.limit}`;
  } else if (translated.offset !== undefined) {
    // SQLite requires LIMIT when using OFFSET, use -1 for unlimited
    sql += ` LIMIT -1`;
  }

  if (translated.offset !== undefined) {
    sql += ` OFFSET ${translated.offset}`;
  }

  return { sql, params: translated.params };
}

/**
 * Build a COUNT query
 */
export function buildCountQuery(
  tableName: string,
  translated: TranslatedQuery
): { sql: string; params: unknown[] } {
  let sql = `SELECT COUNT(*) as count FROM "${tableName}"`;

  if (translated.whereClause && translated.whereClause !== '1 = 1') {
    sql += ` WHERE ${translated.whereClause}`;
  }

  return { sql, params: translated.params };
}

export default translateMangoToSQL;
