# Changelog

## [3.0.5] - 2026-11-02

### Changed

- Reuse the default operation-key string for the last primitive method and sanitized URL pair. The one-entry cache is cleared on setup and reset, preserves independent labels and custom extractors, and never retains raw credential/query-bearing URLs. Non-string methods are coerced on every request.
- Summary generation traverses stored values directly and reuses a per-manager numeric scratch buffer. Exact p99 is still recalculated on every call; nested summaries lease separate buffers and reset releases retained scratch storage.
- History uses numeric sequence keys and reuses internal entries on FIFO eviction, avoiding eager exact-key string construction and per-eviction wrapper allocation. Exact string-key lookup remains supported.
- **Behavior change:** operation-key and URL aliases now refer only to retained, non-expired history. Evicted records are no longer available through aliases.

### Tests

- Added explicit Node.js, Bun, Deno, and real headless Chromium test commands plus a sequential fail-fast `test:all` matrix; retained the existing `test` command. The full shared suite runs without runtime skips or Node API polyfills, using `@vitest/browser-playwright@5.1.2` matched to installed Vitest.
- Added coverage for canonical URL and operation-key reuse, UTF-8 payload sizes, metadata and header edge cases, summary reentrancy, FIFO eviction, and alias expiration.

### Tooling

- Added a benchmark script and type-checking for the test configuration; updated the `@hyperttp/types` peer dependency to `^0.5.8` and development tooling.
- Consolidate test typechecking in root-level `tsconfig.test.json` and remove the nested `tests/tsconfig.json` configuration.
- Add GitHub Actions quality/build checks and Node.js, Bun, Deno, and Chromium runtime jobs; create a missing `v<version>` tag only after all required jobs succeed on a push to `main`, without replacing existing tags.

## [2.0.1] - 2026-11-02

### Fixed

- Default `requestLabels.url`, collected `url`, and `operationKey` now strip URL credentials, query strings, and fragments to prevent sensitive data from leaking into metrics.
- Relative URLs are normalized to pathnames; invalid and non-network URLs are omitted instead of recorded verbatim.

### Changed

- Updated the `@hyperttp/types` peer dependency to `^0.4.2`.
- Updated development tooling dependencies (`oxfmt` and `oxlint`).

### Added

- Documentation for default URL sanitization and custom extractors, which remain responsible for redacting sensitive data in their results.
- Regression tests for URL sanitization, error-path metrics, and custom extractor overrides.

## [2.0.0] - 2026-08-22

### Changed

- **Breaking:** Migrated the metrics plugin to the Core v2 universal request/response envelope.
- **Breaking:** Updated the `@hyperttp/types` peer dependency to `^0.3.0`.
- Metrics hooks now observe protocol-neutral `SendRequest`, `UniversalResponse`, and `RequestContext` values.
- Request and response data now follow the Core v2 `input`, `metadata`, and `data` envelope fields.
