import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { withMetrics } from "../src/plugin.ts";
import { MetricsManager } from "../src/utils/MetricsManager.ts";

function positiveInt(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}
const iterations = positiveInt("BENCH_ALLOCATION_ITERATIONS", 50000);
const rounds = positiveInt("BENCH_ROUNDS", 3);
const warmupMs = positiveInt("BENCH_WARMUP_MS", 300);
const durationMs = positiveInt("BENCH_DURATION_MS", 500);
const latencySamples = positiveInt("BENCH_LATENCY_SAMPLES", 10000);
const labels = Object.freeze({ method: "POST", url: "https://bench.test/items" });
const labelExtractors = {
  requestLabels: () => labels,
  operationKey: () => "POST https://bench.test/items",
};
const byteExtractors = { bytesSent: () => 8, bytesReceived: () => 0 };
const request = Object.freeze({
  protocol: "rest",
  input: Object.freeze({ method: "POST", url: labels.url, headers: {}, body: { id: 1 } }),
});
const raw = Object.freeze({
  status: 200,
  headers: { "content-type": "application/json" },
  body: '{"value":42}',
});
const response = Object.freeze({
  protocol: "rest",
  ok: true,
  status: 200,
  headers: raw.headers,
  data: raw.body,
  raw,
});
const outcome = Object.freeze({ ok: true, response });
const metric = Object.freeze({
  protocol: "rest",
  operationKey: "POST https://bench.test/items",
  requestLabels: labels,
  method: "POST",
  url: labels.url,
  status: 200,
  statusCode: 200,
  outcome: "success",
  startTime: 1,
  endTime: 2,
  duration: 1,
  retries: 0,
  bytesSent: 0,
  bytesReceived: 0,
  cached: false,
  stages: { serializationMs: 0, networkMs: 0 },
});
const cases = [
  { name: "control/context" },
  { name: "control/settlement-context", settled: true },
  { name: "timing/legacy", timingOnly: true },
  { name: "timing/settled", timingOnly: true, settled: true },
  ...[128, 1024, 10000].map((summary) => ({
    name: `manager/summary-${summary}`,
    summary,
  })),
  ...[128, 1000, 1024, 10000].flatMap((summary) =>
    ["ascending", "descending", "random", "duplicates"].map((distribution) => ({
      name: `manager/summary-${summary}-${distribution}`,
      summary,
      distribution,
    })),
  ),
  { name: "manager/reused-record", manager: true },
  { name: "manager/new-record", manager: true, freshRecord: true },
  { name: "extract/default", extractOnly: true },
  { name: "extract/static-labels", extractOnly: true, staticLabels: true },
  { name: "extract/static-bytes", extractOnly: true, staticBytes: true },
  {
    name: "extract/static-labels-and-bytes",
    extractOnly: true,
    staticLabels: true,
    staticBytes: true,
  },
  { name: "plugin/legacy" },
  { name: "plugin/settled", settled: true },
  { name: "plugin/settled-static-labels", settled: true, staticLabels: true },
  { name: "plugin/settled-static-bytes", settled: true, staticBytes: true },
  {
    name: "plugin/settled-static-labels-and-bytes",
    settled: true,
    staticLabels: true,
    staticBytes: true,
  },
  { name: "plugin/settled-metadata", settled: true, metadata: true },
  { name: "plugin/settled-unique-url", settled: true, uniqueUrl: true },
];
let sink;
function createContext(settled, metadata) {
  const context = {
    requestId: "bench",
    startTime: Date.now(),
    meta: metadata ? { retryCount: 2, timings: { serializationMs: 1, networkMs: 2 } } : {},
    state: {},
  };
  if (settled)
    context.onSettled = (callback) => {
      context.callback = callback;
    };
  return context;
}

function fixture(spec) {
  if (spec.name.startsWith("control/"))
    return {
      run() {
        sink = createContext(spec.settled, false);
      },
      verify() {
        assert.equal(sink.requestId, "bench");
      },
      dispose() {},
    };
  if (spec.summary) {
    const manager = new MetricsManager({ maxHistory: spec.summary, ttl: 3600000 });

    let seed = 42;
    const durations = Array.from({ length: spec.summary }, (_, i) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      switch (spec.distribution) {
        case "ascending":
          return i / 3;
        case "descending":
          return (spec.summary - i) / 3;
        case "random":
          return seed / 4294967.296;
        case "duplicates":
          return seed % 7;
        default:
          return 1;
      }
    });
    for (const duration of durations) manager.record({ ...metric, duration });
    durations.sort((a, b) => a - b);
    const rank = 0.99 * (durations.length - 1);
    const low = Math.floor(rank);
    const high = Math.ceil(rank);
    const expected =
      low === high
        ? durations[low]
        : Math.round(durations[low] * (1 - (rank - low)) + durations[high] * (rank - low));
    return {
      run() {
        sink = manager.getSummary();
      },
      verify() {
        assert.equal(sink.totalRequests, spec.summary);
        assert.equal(sink.p99DurationMs, expected);
      },
      dispose() {
        manager.clear();
      },
    };
  }
  if (spec.manager) {
    const manager = new MetricsManager({ maxHistory: 100, ttl: 3600000 });
    return {
      run() {
        manager.record(spec.freshRecord ? { ...metric, stages: { ...metric.stages } } : metric);
      },
      verify() {
        assert.equal(manager.getAll().length, 100);
      },
      dispose() {
        manager.clear();
      },
    };
  }
  const originalRecord = MetricsManager.prototype.record;
  let captured;
  if (spec.extractOnly) {
    // Only in this isolated child: retain extraction, bypass history insertion.
    MetricsManager.prototype.record = function (value) {
      captured = value;
    };
  }
  const core = {};
  const plugin = withMetrics({
    maxHistory: 100,
    ttl: 3600000,
    extractors: {
      ...(spec.staticLabels ? labelExtractors : {}),
      ...(spec.staticBytes ? byteExtractors : {}),
    },
  });
  plugin.setup({ config: {}, core });
  let sequence = 0;
  return {
    run() {
      const context = createContext(spec.settled, spec.metadata);
      const req = spec.uniqueUrl
        ? { ...request, input: { ...request.input, url: `${labels.url}/${sequence++}` } }
        : request;
      plugin.onRequest(req, undefined, context);
      if (spec.timingOnly) {
        sink = context;
      } else if (spec.settled) {
        // Match the real hook sequence; onResponse must defer to settlement.
        plugin.onResponse(response, req, undefined, context);
        context.callback(outcome);
      } else {
        plugin.onResponse(response, req, undefined, context);
      }
    },
    verify() {
      if (spec.timingOnly) {
        assert.equal(typeof sink.state["hyperttp.metrics.timing"].hrStart, "number");
        assert.equal(core.getAllMetrics().length, 0);
        if (spec.settled) assert.equal(typeof sink.callback, "function");
        return;
      }
      const records = core.getAllMetrics();
      const result = spec.extractOnly ? captured : records.at(-1);
      assert.equal(result.status, 200);
      assert.equal(result.method, "POST");
      assert.equal(result.url, spec.uniqueUrl ? `${labels.url}/${sequence - 1}` : labels.url);
      assert.equal(result.retries, spec.metadata ? 2 : 0);
      assert.equal(result.bytesSent, spec.staticBytes ? 8 : 0);
      // The current default inspects response.raw, not raw.body.
      assert.equal(result.bytesReceived, 0);
      assert.equal(records.length, spec.extractOnly ? 0 : 100);
    },
    dispose() {
      MetricsManager.prototype.record = originalRecord;
      core.resetMetrics();
    },
  };
}

async function child(spec) {
  const test = fixture(spec);
  try {
    for (let i = 0; i < 128; i++) test.run();
    test.verify();
    const deadline = performance.now() + warmupMs;
    do {
      for (let i = 0; i < 128; i++) test.run();
    } while (performance.now() < deadline);
    let count = 0;
    const start = performance.now();
    do {
      for (let i = 0; i < 128; i++) test.run();
      count += 128;
    } while (performance.now() - start < durationMs);
    const opsPerSecond = (count * 1000) / (performance.now() - start);
    const samples = [];
    for (let i = 0; i < latencySamples; i++) {
      const before = performance.now();
      test.run();
      samples.push((performance.now() - before) * 1000);
    }
    samples.sort((a, b) => a - b);
    const percentile = (p) => samples[Math.ceil(samples.length * p) - 1];
    const latency = { p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99) };
    const allocations =
      process.env.BENCH_ALLOCATIONS === "0"
        ? { mode: "disabled", bytesPerOperation: null }
        : await (
            await import("./allocations.mjs")
          ).measureAllocations(test.run, iterations, {
            synchronous: true,
            profilePath: process.env.BENCH_HEAP_PROFILE,
          });
    test.verify();
    // Keep the observed result alive until after sampling.
    assert.ok(sink || spec.manager || !spec.timingOnly);
    console.log(JSON.stringify({ name: spec.name, opsPerSecond, ...latency, ...allocations }));
  } finally {
    test.dispose();
  }
}

if (process.argv[2] === "--case") {
  const spec = cases.find((item) => item.name === process.argv[3]);
  assert.ok(spec, "Unknown scenario");
  await child(spec);
} else {
  assert.ok(!process.env.BENCH_HEAP_PROFILE, "Use --case for heap profile output");
  const selected = cases.filter(
    (spec) => !process.env.BENCH_FILTER || new RegExp(process.env.BENCH_FILTER).test(spec.name),
  );
  assert.ok(selected.length, "No matching scenarios");
  console.log(
    `Runtime ${process.execPath} (${process.version}); ${iterations} operations; ${rounds} rounds; synchronous direct hooks, no HyperCore or transport`,
  );
  const results = new Map(selected.map((spec) => [spec.name, []]));
  for (let round = 0; round < rounds; round++) {
    const offset = round % selected.length;
    for (const spec of selected.slice(offset).concat(selected.slice(0, offset))) {
      const childResult = spawnSync(
        process.execPath,
        [
          ...(globalThis.Deno ? ["run", "-A", "--sloppy-imports"] : process.execArgv),
          fileURLToPath(import.meta.url),
          "--case",
          spec.name,
        ],
        { encoding: "utf8", env: process.env, timeout: 60000 },
      );
      assert.ok(
        !childResult.error && childResult.status === 0,
        `${spec.name}: ${childResult.error ?? childResult.stderr}`,
      );
      const row = JSON.parse(childResult.stdout.trim());
      results.get(spec.name).push(row);
      console.log(JSON.stringify({ round: round + 1, ...row }));
    }
  }
  const median = (values) => {
    values.sort((a, b) => a - b);
    const mid = Math.floor(values.length / 2);
    return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
  };
  const summary = [...results].map(([name, rows]) => ({
    scenario: name,
    "median ops/s": Math.round(median(rows.map((r) => r.opsPerSecond))),
    "p50 µs": Number(median(rows.map((r) => r.p50)).toFixed(3)),
    "p95 µs": Number(median(rows.map((r) => r.p95)).toFixed(3)),
    "p99 µs": Number(median(rows.map((r) => r.p99)).toFixed(3)),
    "median sampled B/op":
      rows[0].bytesPerOperation === null
        ? "n/a"
        : median(rows.map((r) => r.bytesPerOperation)).toFixed(2),
    "min sampled B/op":
      rows[0].bytesPerOperation === null
        ? "n/a"
        : Math.min(...rows.map((r) => r.bytesPerOperation)).toFixed(2),
    "max sampled B/op":
      rows[0].bytesPerOperation === null
        ? "n/a"
        : Math.max(...rows.map((r) => r.bytesPerOperation)).toFixed(2),
  }));
  console.table(summary);
  if (process.env.BENCH_JSON_PATH)
    await writeFile(
      process.env.BENCH_JSON_PATH,
      JSON.stringify(
        {
          runtime: process.version,
          iterations,
          rounds,
          warmupMs,
          durationMs,
          latencySamples,
          summary,
          results: Object.fromEntries(results),
        },
        null,
        2,
      ),
    );
}
