# @hyperttp/metrics

> [English](https://github.com/IT-IF-OR/hyperttp-metrics) · [Русский](https://github.com/IT-IF-OR/hyperttp-metrics/blob/main/lang/ru/README.md)

Request lifecycle metrics for Hyperttp, with bounded in-memory history and protocol-neutral extractors.

## Installation

```bash
npm install @hyperttp/metrics
# or
bun add @hyperttp/metrics
```

The current peer dependency is `@hyperttp/types ^0.5.8`. Examples using `hyperttp`
or `@hyperttp/core` require that host package too.

## Usage

`HyperClient` from `hyperttp` registers metrics automatically; configure the built-in
plugin rather than adding a second instance:

```ts
import { HyperClient } from "hyperttp";

const client = new HyperClient({
  metrics: { maxHistory: 500, ttl: 60_000 },
});
```

With `@hyperttp/core`, register the plugin explicitly. This example configures
collection only; sending requests also requires a protocol and transport.

```ts
import { HyperCore } from "@hyperttp/core";
import { withMetrics } from "@hyperttp/metrics";

const core = new HyperCore();
core.use(withMetrics({ maxHistory: 500, ttl: 60_000 }));

console.log(core.getAllMetrics?.()); // [] before requests
console.log(core.getMetricsSummary?.()); // null before requests
```

The query methods are installed on the **core**, not exposed directly by `HyperClient`.
Importing this package alone does not register a plugin.

## Options

`withMetrics(options?)` accepts `MetricsOptions`. During setup, factory options
shallowly override `config.metrics` (including the entire `extractors` object).

| Option | Default / behavior |
| --- | --- |
| `maxHistory` | `1000` retained records; FIFO eviction. Use a positive integer. |
| `ttl` | `3_600_000` milliseconds from insertion; expiration is lazy. |
| `extractors` | Synchronous overrides for `operationKey`, `requestLabels`, `outcome`, `status`, `bytesSent`, `bytesReceived`, and `cached`. |
| `enabled` | Core activation checks `config.metrics.enabled`, then `config.trackMetrics !== false`. Factory `options.enabled` is not consulted by that check. |

Disable collection through client/core configuration: `metrics: { enabled: false }`
or `trackMetrics: false` (an explicit `metrics.enabled` takes precedence).
Capacity and TTL are not validated by the manager; do not rely on zero/negative
values as a way to disable collection.

`scopeDepth`, `failureThreshold`, `resetTimeout`, `slowRequestMs`,
`skipCircuitBreaker`, and `weights` are compatibility options only. This plugin
implements no circuit breaker, CPU profiling, or process-memory collection.

## Lifecycle and collected values

When `RequestContext.onSettled` exists, one record reflects the final logical
outcome after blocking response transformations and error recovery. Duration
includes that work: a recovered successful response counts as success; rejection
or a resolved response with `ok: false` counts as failure by default. Custom
`outcome` and `status` extractors override these defaults.

Without settlement support, collection uses response/error hooks and cannot
reliably observe later transformations or recovery. Register metrics before
short-circuiting plugins such as cache so timing and settlement registration run
for hits and followers too. Background hooks and streaming-body consumption are
not included in settlement timing.

Records include protocol, operation key, labels, outcome/status, duration in
milliseconds, Unix start/end times in milliseconds, sent/received bytes, cache
flag, retries, and serialization/network stage durations. Stage durations and
`retryCount` come from merged context/request metadata; request metadata wins.
Missing stage durations and retry counts default to zero.

Default byte extraction prefers a finite non-negative `Content-Length`, then
measures strings as UTF-8, `Uint8Array`, `ArrayBuffer`, or `Blob`. Unsupported
objects and streams contribute zero; bodies are not consumed. These values are
not a measurement of total wire traffic. Cache detection reads `cached`/`fromCache`
from response metadata, then request/context metadata.

Extractors receive `{ request, requestContext, response, error }`. They are not
awaited. A supplied extractor returning `undefined` does not fall back to the
default; undefined byte counts become zero and undefined `cached` becomes false.
Extraction/recording exceptions are suppressed and the record is skipped, without
failing the request.

## History, lookup, and summaries

- `getMetrics(key)` returns the latest retained record for an operation key or URL,
  or an exact `operationKey:timestamp:sequence` history key; absent/expired records
  return `undefined`. URL aliases use the stored, sanitized URL. Alias lookup does
  not fall back to an older record.
- `getAllMetrics()` returns a new array in insertion order, containing the original
  metric objects, not clones. Records are retained by reference; treat them as read-only.
- `getMetricsSummary()` and its alias `getStats()` return `null` for empty history.
  Otherwise they return `totalRequests`, `successRate` (percent), `errorCount`,
  `avgDurationMs`, `maxDurationMs`, `p99DurationMs`, `totalBytesReceived`, and
  `bottlenecks.serialization`/`network` (average durations formatted as `"N.NNms"`).
- Summary counts/durations cover retained, non-expired history. The received-byte
  accumulator instead covers all recorded received bytes since reset, independently
  of eviction/TTL. Average duration is rounded; p99 uses interpolation, rounded
  when the percentile rank is not integral.
- `resetMetrics()` clears history, aliases, byte totals, and default label caches;
  `resetCircuits()` is a compatibility no-op.

TTL expires only when `now > expiresAt`; reads do not refresh it or change FIFO
order. Eviction, expiration, and reset remove aliases. Internal entries are reused
on eviction without mutating previously returned metric objects. Summaries reuse
a numeric duration buffer, recalculate exact p99 on every call (including mutations
to retained records), and do not cache results. Initial creation and buffer growth
still allocate; warmed allocation measurements exclude that setup. Reset releases
the retained buffer, and reentrant summaries use separate buffers.

The exported `MetricsManager` offers the same storage independently via `record`,
`get`, `getAll`, `getSummary`, and `clear`. Its `record()` does not update the byte
accumulator: call `recordBytes()` separately when using it directly.

## URL labels and sensitive data

Default `requestLabels.url`, collected `url`, and the URL portion of `operationKey`
retain only origin and pathname: credentials, query strings, and fragments are
removed. The default operation key combines the method and sanitized URL when
both exist. Relative URLs use only a pathname (`widgets?token=secret` becomes
`/widgets`); invalid or unsupported non-network URLs are omitted, not stored verbatim.

Custom `requestLabels` and `operationKey` extractors are explicit overrides, stored
unchanged even when they return `undefined`. Custom labels are retained by reference.
**Custom extractors must redact secrets themselves.** Default pathnames are retained,
so override extraction if paths contain sensitive data.

## Testing

Install development dependencies with `bun install`. The existing `bun run test` command is unchanged.

```sh
bun run test:node
bun run test:bun
bun run test:deno
bun run test:browser
bun run test:all
```

All four commands run the full shared `tests/**/*.test.ts` suite. The browser command uses Vitest Browser Mode with Playwright in real headless Chromium, not a DOM emulator or Node API polyfills. `test:all` runs Node.js, Bun, Deno, then Chromium sequentially and stops on the first failure. The browser runner itself uses Node.js.

Prerequisites: Node.js, Bun, Deno, and Playwright Chromium with its system dependencies. After `bun install`, provision Chromium if it is not already cached:

```sh
bunx playwright install chromium
```

Vitest and `@vitest/browser-playwright` are matched at `5.1.2`. Deno runs Vitest with Node compatibility, full permissions (`-A`), and the existing manually installed `node_modules`. No tests are skipped for a runtime.

## License

MIT © dirold2
