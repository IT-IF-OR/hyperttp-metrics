# Metrics allocation benchmark

Run from `hyperttp-metrics`:

```sh
bun run benchmark
BENCH_FILTER='^(plugin/settled|extract/)' bun run benchmark
BENCH_JSON_PATH=/tmp/metrics-stages.json bun run benchmark
BENCH_HEAP_PROFILE=/tmp/metrics.heapprofile node --import tsx benchmark/stages.bench.mjs --case plugin/settled
```

Allocation profiling is **Node/V8-only**, even when launched through Bun's package script. For throughput-only runs on Node, Bun or Deno, set `BENCH_ALLOCATIONS=0`; allocation columns then report `n/a`.

```sh
BENCH_FILTER='manager/summary' BENCH_ALLOCATIONS=0 bun benchmark/stages.bench.mjs
BENCH_FILTER='manager/summary' BENCH_ALLOCATIONS=0 deno run -A --sloppy-imports benchmark/stages.bench.mjs
```

Node imports local TypeScript through tsx; Bun and Deno use their TypeScript loaders. No production exports or instrumentation are added.

Defaults: 3 rounds, 50,000 allocation operations, 10,000 single-operation latency samples, 300 ms warmup and 500 ms throughput measurement per scenario. Override with `BENCH_ROUNDS`, `BENCH_ALLOCATION_ITERATIONS`, `BENCH_LATENCY_SAMPLES`, `BENCH_WARMUP_MS`, `BENCH_DURATION_MS`. Each scenario/round runs in a separate child process; order rotates between rounds. JSON rows include top allocation sites. Optional JSON output preserves all rounds and settings.

The table reports median p50/p95/p99 latency in microseconds across rounds. Latency is measured after throughput, separately from allocation profiling, and includes timer overhead. Throughput is measured in batches; its reciprocal is not the single-operation p50.

## Scenarios

- `control/context`: fresh request context without hooks.
- `control/settlement-context`: same with a settlement registration function.
- `timing/*`: actual onRequest hook only, without completing the request; includes context construction. Measures timing state and callback registration, not retained memory growth.
- `manager/summary-*`: complete summary generation over 128, 1024 or 10,000 prebuilt equal-duration records, plus 128/1000/1024/10,000-record ascending, descending, seeded-random and duplicate-heavy distributions. Setup computes an independent sorted p99 reference.
- `manager/reused-record`: real MetricsManager.record with an already constructed record, bounded history of 100 entries and FIFO eviction.
- `manager/new-record`: same, including record and stages object copies.
- `extract/*`: actual request/response hooks with history insertion replaced by a capture-only sink. This replacement is confined to the isolated child and restored on disposal. Includes context, timing, metadata snapshot, extraction, and record construction; **not a pure extraction-function measurement**.
- `plugin/legacy`: full direct hook cycle with response-hook recording.
- `plugin/settled`: full direct hook cycle with final settlement recording, including the response hook that defers recording.
- `static-labels`: custom extractors returning fixed labels and operation key instead of URL parsing and label/key construction.
- `static-bytes`: custom extractors returning fixed byte counts instead of header enumeration and payload inspection.
- `settled-metadata`: context contains retryCount and stage timings.
- `settled-unique-url`: allocates a fresh request/input/URL each operation. Unlike other scenarios, this includes fresh alias insertion and cleanup on FIFO eviction; aliases are bounded by retained history.

Setup and validation occur outside measured regions. Validation checks actual records, history bounds, timing-only behavior, metadata and byte extraction. The body/header fixture mirrors the core plugin benchmark. Current default bytesReceived is zero because extraction inspects `response.raw` (an envelope), not `response.raw.body`; this benchmark preserves that behavior rather than correcting it.

## Interpretation

Summary cases measure repeated calls over prebuilt history after warmup. The manager
reuses its duration buffer, so sampled B/op excludes initial buffer allocation and
growth. This trades repeated allocations for retained numeric capacity; reset releases
the buffer. Summary results are not cached and p99 is recalculated every time.

Allocation sampling includes minor/major-GC-collected objects and uses a 1024-byte sampling interval. It is an estimate of allocated bytes, **not retained heap size or an exact allocation counter**. Top-site attribution can move into callers due to JIT inlining; source lines can be imprecise after TypeScript transformation. Compare medians, controls and saved profiles, not a single stack entry.

All measured operations are synchronous direct hooks: no HyperCore, transport, await per operation, network, or parser. Therefore B/op is **not directly interchangeable** with `hyperttp-core/benchmarks/plugins.bench.mjs`. Use that integration benchmark to verify production-pipeline impact.

Static extractor variants are diagnostic ablations, not semantically equivalent production replacements: labels are reused and byte counts are constants. Differences are not additive due to JIT, object shapes, history-key construction and sampling. Throughput and allocation sampling never overlap.

The helper `allocations.mjs` is a local copy of the core benchmark's sampling helper, keeping this package's benchmark independently runnable.
