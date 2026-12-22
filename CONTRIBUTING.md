# Contributing to @basepurpose/rxdb-sqlite

Thank you for your interest in contributing! This project is community-driven, and we welcome contributions of all kinds.

## Code of Conduct

Be respectful and inclusive. We're all here to build something useful together.

## How to Contribute

### Reporting Bugs

1. Check existing issues to avoid duplicates
2. Use the bug report template
3. Include:
   - Platform (Browser/Node/Bun/React Native/Electron/Capacitor/Tauri) and version
   - RxDB version
   - Minimal reproduction code
   - Expected vs actual behavior

### Platform Testing

We especially welcome testing reports for platforms that haven't been verified on real devices yet. If you test the package on any platform, please open an issue with your results.

### Suggesting Features

1. Check existing issues/discussions
2. Open a discussion first for major features
3. Explain the use case and proposed solution

### Submitting Code

1. Fork the repository
2. Create a feature branch: `git checkout -b feature/my-feature`
3. Make your changes
4. Add/update tests
5. Run the test suite: `bun test`
6. Run linting: `bun run lint`
7. Commit with conventional commits: `feat: add xyz`
8. Push and open a PR

## Development Setup

```bash
# Clone your fork
git clone https://github.com/YOUR_USERNAME/rxdb-sqlite.git
cd rxdb-sqlite

# Install dependencies
bun install

# Run tests
bun test

# Run tests in watch mode
bun run test:watch

# Run specific test file
bun test tests/mango-to-sql.spec.ts

# Build
bun run build

# Lint
bun run lint

# Type check
bun run typecheck
```

## Project Structure

```
rxdb-storage-sqlite/
├── src/
│   ├── index.ts                       # Main entry point & exports
│   ├── rx-storage-sqlite.ts           # RxStorage factory
│   ├── rx-storage-instance-sqlite.ts  # RxStorageInstance implementation
│   ├── logger.ts                      # Centralized logging
│   ├── validation.ts                  # Input validation utilities
│   ├── types/
│   │   └── index.ts                   # TypeScript type definitions
│   ├── mango-to-sql/
│   │   └── index.ts                   # Mango query to SQL translator
│   ├── fts/
│   │   └── index.ts                   # Full-Text Search (FTS5)
│   ├── index-advisor/
│   │   └── index.ts                   # Query optimization & index suggestions
│   └── adapters/
│       ├── interface.ts               # SQLiteAdapter base class
│       ├── browser/                   # Browser WASM + OPFS
│       ├── capacitor/                 # Capacitor iOS/Android
│       ├── tauri/                     # Tauri desktop
│       ├── node/                      # Node.js (better-sqlite3)
│       ├── bun/                       # Bun (native SQLite)
│       ├── react-native/             # React Native (expo-sqlite)
│       └── electron/                  # Electron (better-sqlite3)
├── tests/
│   ├── mango-to-sql.spec.ts          # Query translation tests
│   ├── sqlite-specific.spec.ts       # SQLite-specific behavior
│   ├── performance.spec.ts           # Benchmarks
│   ├── adapter-smoke-test.ts         # Cross-platform adapter tests
│   ├── integration/                   # Integration test suites
│   └── helpers/                       # Test utilities
└── dist/                              # Compiled output (gitignored)
```

## Coding Standards

### TypeScript

- Use strict TypeScript (`strict: true`)
- Export types for all public APIs
- Prefer `interface` over `type` for objects
- Use descriptive variable names

### Testing

- Write tests for all new functionality
- Follow the existing test patterns
- Test edge cases and error conditions
- Keep tests focused and readable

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

## Releasing

Maintainers release by pushing a version tag; `.github/workflows/publish.yml` does the rest.

1. In a pull request, set `version` in `package.json` and add a `## [x.y.z] - YYYY-MM-DD` section to `CHANGELOG.md` (with a compare link at the bottom). Merge it once CI passes.
2. Tag the merged commit on `main` and push the tag:
   ```bash
   git tag v0.2.0 && git push origin v0.2.0
   ```
3. The workflow checks that the tag matches `package.json`, then runs lint, typecheck, build and the tests. It publishes to npm with provenance and creates the GitHub release from the changelog section.

A version with a suffix (`0.3.0-beta.1`) is published under npm's `next` tag and marked as a pre-release. If a run fails after publishing to npm, re-run it: an already-published version is skipped.

## Getting Help

- Open a [GitHub Issue](https://github.com/basepurpose/rxdb-sqlite/issues) for bugs
- Start a [GitHub Discussion](https://github.com/basepurpose/rxdb-sqlite/discussions) for questions

Thank you for contributing!
