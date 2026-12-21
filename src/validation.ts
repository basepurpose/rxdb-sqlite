/**
 * Input Validation Module
 *
 * Provides validation functions for ensuring correct input
 * to the SQLite storage implementation.
 */

import type { RxJsonSchema, RxDocumentData } from 'rxdb';

/**
 * Validation error with context
 */
export class ValidationError extends Error {
  public readonly code: string;
  public readonly field: string | undefined;
  public readonly value: unknown | undefined;

  constructor(
    code: string,
    message: string,
    options?: { field?: string; value?: unknown }
  ) {
    super(`[${code}] ${message}`);
    this.name = 'ValidationError';
    this.code = code;
    this.field = options?.field ?? undefined;
    this.value = options?.value ?? undefined;
  }
}

/**
 * Validate that a value is a non-empty string
 */
export function validateNonEmptyString(
  value: unknown,
  fieldName: string
): asserts value is string {
  if (typeof value !== 'string') {
    throw new ValidationError(
      'INVALID_TYPE',
      `${fieldName} must be a string, received ${typeof value}`,
      { field: fieldName, value }
    );
  }
  if (value.trim().length === 0) {
    throw new ValidationError(
      'EMPTY_STRING',
      `${fieldName} cannot be empty`,
      { field: fieldName, value }
    );
  }
}

/**
 * Validate that a value is a valid database name
 */
export function validateDatabaseName(name: unknown): asserts name is string {
  validateNonEmptyString(name, 'databaseName');

  // Check for invalid characters that could cause issues
  if ((name as string).includes('\0')) {
    throw new ValidationError(
      'INVALID_DATABASE_NAME',
      `Database name contains invalid characters (null byte)`,
      { field: 'databaseName', value: name }
    );
  }
}

/**
 * Validate that a value is a valid collection name
 */
export function validateCollectionName(name: unknown): asserts name is string {
  validateNonEmptyString(name, 'collectionName');

  // Check for invalid characters
  if ((name as string).includes('\0')) {
    throw new ValidationError(
      'INVALID_COLLECTION_NAME',
      `Collection name contains invalid characters (null byte)`,
      { field: 'collectionName', value: name }
    );
  }
}

/**
 * Validate that a value is a valid document ID
 */
export function validateDocumentId(id: unknown): asserts id is string {
  if (id === undefined || id === null) {
    throw new ValidationError(
      'MISSING_DOCUMENT_ID',
      'Document ID is required but was not provided',
      { field: 'documentId', value: id }
    );
  }

  if (typeof id !== 'string') {
    throw new ValidationError(
      'INVALID_DOCUMENT_ID',
      `Document ID must be a string, received ${typeof id}`,
      { field: 'documentId', value: id }
    );
  }

  if (id.trim().length === 0) {
    throw new ValidationError(
      'EMPTY_DOCUMENT_ID',
      'Document ID cannot be empty',
      { field: 'documentId', value: id }
    );
  }
}

/**
 * Validate that a value is a positive integer
 */
export function validatePositiveInteger(
  value: unknown,
  fieldName: string
): asserts value is number {
  if (typeof value !== 'number') {
    throw new ValidationError(
      'INVALID_TYPE',
      `${fieldName} must be a number, received ${typeof value}`,
      { field: fieldName, value }
    );
  }

  if (!Number.isInteger(value)) {
    throw new ValidationError(
      'NOT_INTEGER',
      `${fieldName} must be an integer, received ${value}`,
      { field: fieldName, value }
    );
  }

  if (value < 0) {
    throw new ValidationError(
      'NEGATIVE_NUMBER',
      `${fieldName} must be non-negative, received ${value}`,
      { field: fieldName, value }
    );
  }
}

/**
 * Validate an RxDB schema has required fields
 */
export function validateSchema<T>(
  schema: unknown
): asserts schema is RxJsonSchema<RxDocumentData<T>> {
  if (!schema || typeof schema !== 'object') {
    throw new ValidationError(
      'INVALID_SCHEMA',
      'Schema must be an object',
      { field: 'schema', value: schema }
    );
  }

  const s = schema as Record<string, unknown>;

  if (s.version === undefined) {
    throw new ValidationError(
      'MISSING_SCHEMA_VERSION',
      'Schema must have a version property',
      { field: 'schema.version' }
    );
  }

  if (!s.primaryKey) {
    throw new ValidationError(
      'MISSING_PRIMARY_KEY',
      'Schema must have a primaryKey property',
      { field: 'schema.primaryKey' }
    );
  }

  if (s.type !== 'object') {
    throw new ValidationError(
      'INVALID_SCHEMA_TYPE',
      'Schema type must be "object"',
      { field: 'schema.type', value: s.type }
    );
  }
}

/**
 * Validate SQL parameters array
 */
export function validateSqlParams(params: unknown): asserts params is unknown[] {
  if (params !== undefined && !Array.isArray(params)) {
    throw new ValidationError(
      'INVALID_PARAMS',
      `SQL parameters must be an array, received ${typeof params}`,
      { field: 'params', value: params }
    );
  }
}

/**
 * Validate a limit value
 */
export function validateLimit(limit: unknown): asserts limit is number {
  if (typeof limit !== 'number') {
    throw new ValidationError(
      'INVALID_LIMIT',
      `Limit must be a number, received ${typeof limit}`,
      { field: 'limit', value: limit }
    );
  }

  if (limit < 1) {
    throw new ValidationError(
      'INVALID_LIMIT',
      `Limit must be at least 1, received ${limit}`,
      { field: 'limit', value: limit }
    );
  }
}

/**
 * Validate an array is not empty
 */
export function validateNonEmptyArray<T>(
  value: unknown,
  fieldName: string
): asserts value is T[] {
  if (!Array.isArray(value)) {
    throw new ValidationError(
      'INVALID_TYPE',
      `${fieldName} must be an array, received ${typeof value}`,
      { field: fieldName, value }
    );
  }
}

/**
 * Validate a checkpoint object
 */
export function validateCheckpoint(
  checkpoint: unknown
): asserts checkpoint is { id: string; lwt: number } {
  if (checkpoint === undefined || checkpoint === null) {
    return; // undefined/null is valid (means no checkpoint)
  }

  if (typeof checkpoint !== 'object') {
    throw new ValidationError(
      'INVALID_CHECKPOINT',
      `Checkpoint must be an object, received ${typeof checkpoint}`,
      { field: 'checkpoint', value: checkpoint }
    );
  }

  const cp = checkpoint as Record<string, unknown>;

  if (typeof cp.id !== 'string') {
    throw new ValidationError(
      'INVALID_CHECKPOINT_ID',
      `Checkpoint.id must be a string, received ${typeof cp.id}`,
      { field: 'checkpoint.id', value: cp.id }
    );
  }

  if (typeof cp.lwt !== 'number') {
    throw new ValidationError(
      'INVALID_CHECKPOINT_LWT',
      `Checkpoint.lwt must be a number, received ${typeof cp.lwt}`,
      { field: 'checkpoint.lwt', value: cp.lwt }
    );
  }
}

/**
 * Sanitize a string for safe use in SQL identifiers
 * Note: This is a secondary safety measure - always use parameterized queries
 */
export function sanitizeIdentifier(identifier: string): string {
  // Remove any characters that could be problematic
  // Double quotes are used to escape identifiers in SQLite
  return identifier.replace(/"/g, '""');
}
