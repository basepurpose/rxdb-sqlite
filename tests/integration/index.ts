/**
 * Integration Tests Index
 *
 * This file exports all integration test modules.
 * Run these tests to verify end-to-end functionality.
 */

// Export test module references for documentation
export const integrationTests = [
  'crud.spec.ts',           // Basic CRUD operations
  'query.spec.ts',          // Mango query operators
  'conflicts.spec.ts',      // Conflict detection and revisions
  'transactions.spec.ts',   // Transaction and rollback behavior
  'change-stream.spec.ts',  // Change stream and checkpoints
  'attachments.spec.ts',    // Attachment storage
  'edge-cases.spec.ts',     // Data types and boundary conditions
  'performance.spec.ts',    // Performance benchmarks
  'error-handling.spec.ts', // Error handling and recovery
];
