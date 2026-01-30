# Contributing to rxdb-storage-sqlite

Thank you for your interest in contributing! This project is community-driven, and we welcome contributions of all kinds.

## Code of Conduct

Be respectful and inclusive. We're all here to build something useful together.

## How to Contribute

### Reporting Bugs

1. Check existing issues to avoid duplicates
2. Use the bug report template
3. Include:
   - Platform (Browser/Capacitor/Tauri) and version
   - RxDB version
   - Minimal reproduction code
   - Expected vs actual behavior

### Suggesting Features

1. Check existing issues/discussions
2. Open a discussion first for major features
3. Explain the use case and proposed solution

### Submitting Code

1. Fork the repository
2. Create a feature branch: `git checkout -b feature/my-feature`
3. Make your changes
4. Add/update tests
5. Run the test suite: `npm test`
6. Run linting: `npm run lint`
7. Commit with conventional commits: `feat: add xyz`
8. Push and open a PR

## Development Setup

```bash
# Clone your fork
git clone https://github.com/YOUR_USERNAME/rxdb-storage-sqlite.git
cd rxdb-storage-sqlite

# Install dependencies
npm install

# Run tests
npm test

# Run tests in watch mode
npm run test:watch

# Run specific test file
npm test -- tests/mango-to-sql.spec.ts

# Build
npm run build

# Lint
npm run lint

# Type check
npm run typecheck
```

## Project Structure

```
rxdb-storage-sqlite/
├── src/
│   ├── index.ts                 # Main entry point
│   ├── types/                   # TypeScript type definitions
│   │   └── index.ts
│   ├── rx-storage-sqlite.ts     # RxStorage factory
│   ├── rx-storage-instance-sqlite.ts  # RxStorageInstance implementation
│   ├── mango-to-sql/            # Query translator
│   │   ├── index.ts
│   │   ├── selector.ts
│   │   ├── sort.ts
│   │   └── operators.ts
│   └── adapters/                # Platform-specific adapters
│       ├── interface.ts         # SQLiteAdapter interface
│       ├── browser/
│       │   └── index.ts
│       ├── capacitor/
│       │   └── index.ts
│       └── tauri/
│           └── index.ts
├── tests/
│   ├── rxdb-test-suite.spec.ts  # Official RxDB tests
│   ├── mango-to-sql.spec.ts     # Query translation tests
│   ├── sqlite-specific.spec.ts  # SQLite-specific behavior
│   ├── performance.spec.ts      # Benchmarks
│   └── adapters/
│       ├── browser.spec.ts
│       ├── capacitor.spec.ts
│       └── tauri.spec.ts
├── examples/
│   ├── browser/
│   ├── react/
│   ├── capacitor/
│   └── tauri/
└── benchmarks/
```

## Coding Standards

### TypeScript

- Use strict TypeScript (`strict: true`)
- Export types for all public APIs
- Prefer `interface` over `type` for objects
- Use descriptive variable names
- Add JSDoc comments for public APIs

```typescript
/**
 * Creates a new SQLite storage instance.
 *
 * @param options - Configuration options
 * @returns The storage instance
 *
 * @example
 * ```typescript
 * const storage = getRxStorageSQLite({ debug: true });
 * ```
 */
export function getRxStorageSQLite(options?: SQLiteStorageOptions): RxStorage {
  // ...
}
```

### Testing

- Write tests for all new functionality
- Follow the existing test patterns
- Test edge cases and error conditions
- Keep tests focused and readable

```typescript
describe('bulkWrite', () => {
  test('inserts new document', async () => {
    // Arrange
    const doc = { id: '1', name: 'Test' };

    // Act
    const result = await instance.bulkWrite([{ document: doc }], 'test');

    // Assert
    expect(result.error).toHaveLength(0);
    const found = await instance.findDocumentsById(['1'], false);
    expect(found[0].name).toBe('Test');
  });

  test('returns conflict error for existing document', async () => {
    // ...
  });
});
```

### Commits

Use [Conventional Commits](https://www.conventionalcommits.org/):

- `feat: add support for $regex operator`
- `fix: handle null values in query translation`
- `docs: update browser setup guide`
- `test: add tests for compound indexes`
- `refactor: simplify transaction handling`
- `perf: optimize bulk insert`
- `chore: update dependencies`

### Pull Requests

- Keep PRs focused on a single change
- Update documentation if needed
- Add tests for new functionality
- Ensure CI passes
- Respond to review feedback

## Testing Platforms

### Browser Tests

```bash
# Run browser tests
npm run test:browser

# Run in headed mode for debugging
npm run test:browser -- --headed
```

### Capacitor Tests

```bash
# Run on iOS simulator
npm run test:capacitor:ios

# Run on Android emulator
npm run test:capacitor:android
```

### Tauri Tests

```bash
# Run desktop tests
npm run test:tauri
```

## Performance Considerations

When contributing performance-sensitive code:

1. Add benchmarks to `tests/performance.spec.ts`
2. Test with large datasets (10k+ documents)
3. Profile memory usage
4. Consider both cold and warm start scenarios

## Release Process

(For maintainers)

1. Create changeset: `npx changeset`
2. Merge to main
3. CI creates release PR
4. Review and merge release PR
5. CI publishes to npm

## Getting Help

- Open a GitHub Discussion for questions
- Join the RxDB Discord server
- Check existing issues and PRs

## Recognition

Contributors are recognized in:
- CHANGELOG.md
- GitHub release notes
- README.md (for significant contributions)

Thank you for contributing!
