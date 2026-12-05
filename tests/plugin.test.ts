import type {
  IHyperCore,
  PluginContext,
  RequestContext,
  RequestOutcome,
  SendRequest,
  UniversalResponse,
} from "@hyperttp/types";
import { describe, expect, it, vi } from "vitest";
import { withMetrics } from "../src/index.js";
import { MetricsManager } from "../src/utils/MetricsManager.js";
import type { CollectedRequestMetrics, MetricsOptions } from "../src/index.js";

function requestContext(): RequestContext {
  return {
    requestId: "request-1",
    startTime: Date.now(),
    meta: {},
    state: {},
  };
}

function setup(options?: Partial<MetricsOptions>) {
  const core = {} as IHyperCore;
  const plugin = withMetrics(options);
  plugin.setup?.({ config: { metrics: { enabled: true } }, core } as PluginContext);
  return { core, plugin };
}

async function collect(
  request: SendRequest,
  response: UniversalResponse,
  options?: Partial<MetricsOptions>,
): Promise<CollectedRequestMetrics> {
  const { core, plugin } = setup(options);
  const context = requestContext();
  await plugin.onRequest?.(request, undefined, context);
  await plugin.onResponse?.(response, request, undefined, context);
  return core.getAllMetrics?.()[0] as CollectedRequestMetrics;
}

describe("withMetrics", () => {
  it("keeps repeated canonical URLs private, labels independent and methods current", async () => {
    const { core, plugin } = setup();
    const response: UniversalResponse = {
      protocol: "rest",
      ok: true,
      status: 200,
      headers: {},
      data: "",
    };
    const record = async (url: string, method = "GET") => {
      const context = requestContext();
      const request: SendRequest = { protocol: "rest", input: { method, url } };
      await plugin.onRequest?.(request, undefined, context);
      await plugin.onResponse?.(response, request, undefined, context);
      return core.getAllMetrics?.().at(-1) as CollectedRequestMetrics;
    };
    const canonical = "https://example.test/items";
    const first = await record(canonical);
    (first.requestLabels as Record<string, string>).url = "mutated";
    const second = await record(canonical, "POST");
    expect(second.requestLabels).toEqual({ method: "POST", url: canonical });
    expect(second.operationKey).toBe(`POST ${canonical}`);
    expect(second.requestLabels).not.toBe(first.requestLabels);
    for (const url of [
      "https://user:password@example.test/items?secret=token#fragment",
      canonical,
      "data:password",
      "https://[invalid",
      canonical,
      "/items?secret=token",
      "https://other.test/items",
      canonical,
    ]) {
      const result = await record(url);
      expect(result.url).toBe(
        url.startsWith("data:") || url.includes("[invalid")
          ? undefined
          : url.startsWith("/")
            ? "/items"
            : url.includes("other.test")
              ? "https://other.test/items"
              : canonical,
      );
      expect(JSON.stringify(result)).not.toMatch(/password|secret|token|fragment/);
    }
    core.resetMetrics?.();
    expect(core.getAllMetrics?.()).toEqual([]);
    expect((await record(canonical)).url).toBe(canonical);
    const other = setup();
    expect(other.core.getAllMetrics?.()).toEqual([]);
  });
  it("keeps default operation keys current across repeated and alternating methods and URLs", async () => {
    const { core, plugin } = setup({ maxHistory: 20 });
    for (const [method, url] of [
      ["GET", "https://example.test/a"],
      ["GET", "https://example.test/a"],
      ["POST", "https://example.test/a"],
      ["POST", "https://example.test/b"],
      ["GET", "https://example.test/a?secret=1"],
      [undefined, "https://example.test/a"],
      ["", "https://example.test/a"],
      ["GET", undefined],
      ["GET", "https://example.test/a"],
    ]) {
      const context = requestContext();
      const request: SendRequest = { protocol: "rest", input: { method, url } };
      await plugin.onRequest?.(request, undefined, context);
      await plugin.onResponse?.(
        { protocol: "rest", ok: true, status: 200, headers: {}, data: "" },
        request,
        undefined,
        context,
      );
      const metric = core.getAllMetrics?.().at(-1) as CollectedRequestMetrics;
      const sanitized = url?.split("?")[0];
      expect(metric.operationKey).toBe(
        sanitized ? (method ? `${method} ${sanitized}` : sanitized) : method,
      );
    }
  });

  it("does not memoize coercion of non-string methods", async () => {
    const { core, plugin } = setup();
    let calls = 0;
    const method = { toString: () => `METHOD-${++calls}` };
    const request: SendRequest = {
      protocol: "rest",
      input: { method, url: "https://example.test/a" },
    };
    for (let i = 1; i <= 2; i++) {
      const context = requestContext();
      await plugin.onRequest?.(request, undefined, context);
      await plugin.onResponse?.(
        { protocol: "rest", ok: true, status: 200, headers: {}, data: "" },
        request,
        undefined,
        context,
      );
      expect((core.getAllMetrics?.().at(-1) as CollectedRequestMetrics).operationKey).toBe(
        `METHOD-${i} https://example.test/a`,
      );
    }
    expect(calls).toBe(2);
  });

  it.each([
    "",
    "ASCII",
    "é€🙂",
    "\ud800",
    "\udc00",
    "\ud800x",
    "\ud800\ud800\udc00",
    "\udc00\ud800",
  ])("matches TextEncoder byte lengths for %j", async (body) => {
    const metric = await collect(
      { protocol: "rest", input: { body } },
      { protocol: "rest", ok: true, status: 200, headers: {}, data: body },
    );
    expect(metric.bytesSent).toBe(new TextEncoder().encode(body).byteLength);
    expect(metric.bytesReceived).toBe(metric.bytesSent);
  });

  it.each(["undefined", "inherited", "non-enumerable"])(
    "uses spread metadata precedence for %s request properties",
    async (kind) => {
      const { core, plugin } = setup();
      const context = requestContext();
      Object.assign(context.meta, { cached: true, retryCount: 3, timings: { networkMs: 7 } });
      const values = { cached: undefined, retryCount: undefined, timings: undefined };
      const metadata = kind === "inherited" ? Object.create(values) : { ...values };
      if (kind === "non-enumerable") {
        for (const key of Object.keys(values)) {
          Object.defineProperty(metadata, key, { enumerable: false });
        }
      }
      const request: SendRequest = { protocol: "rest", input: {}, metadata };
      await plugin.onRequest?.(request, undefined, context);
      await plugin.onResponse?.(
        { protocol: "rest", ok: true, status: 200, headers: {}, data: "" },
        request,
        undefined,
        context,
      );
      expect(core.getAllMetrics?.()[0]).toMatchObject({
        cached: kind !== "undefined",
        retries: kind === "undefined" ? 0 : 3,
        stages: { serializationMs: 0, networkMs: kind === "undefined" ? 0 : 7 },
      });
    },
  );

  it("snapshots retry metadata before extractors while retaining timing object mutations", async () => {
    const metadata = { retryCount: 2, timings: { networkMs: 3 } };
    const calls: string[] = [];
    const metric = await collect(
      { protocol: "rest", input: {}, metadata },
      { protocol: "rest", ok: true, status: 200, headers: {}, data: "" },
      {
        extractors: {
          requestLabels: () => {
            calls.push("labels");
            metadata.retryCount = 9;
            metadata.timings.networkMs = 4;
            metadata.timings = { networkMs: 8 };
            return {};
          },
          operationKey: () => {
            calls.push("key");
            return "custom";
          },
          status: () => {
            calls.push("status");
            return 200;
          },
          outcome: () => {
            calls.push("outcome");
            return "success";
          },
          bytesSent: () => {
            calls.push("sent");
            return 0;
          },
          bytesReceived: () => {
            calls.push("received");
            return 0;
          },
          cached: () => {
            calls.push("cached");
            return false;
          },
        },
      },
    );
    expect(calls).toEqual(["labels", "key", "status", "outcome", "sent", "received", "cached"]);
    expect(metric.retries).toBe(2);
    expect(metric.stages?.networkMs).toBe(4);
  });

  it.each([
    [{ "CoNtEnT-LeNgTh": ["12", "99"] }, 12],
    [{ "content-length": "invalid", "Content-Length": "99" }, 3],
    [{ "content-length": "-1" }, 3],
    [{ "content-length": "Infinity" }, 3],
    [{ "content-length": "" }, 0],
    [Object.create({ "content-length": "99" }), 3],
    [Object.defineProperty({}, "content-length", { value: "99" }), 3],
  ])("preserves content-length behavior for %j", async (headers, expected) => {
    const metric = await collect(
      { protocol: "rest", input: { headers, body: "€" } },
      { protocol: "rest", ok: true, status: 200, headers, data: "€" },
    );
    expect(metric.bytesSent).toBe(expected);
    expect(metric.bytesReceived).toBe(expected);
  });

  it("retains header getter enumeration before selecting content-length", async () => {
    const headers = {
      "content-length": "12",
      get other() {
        throw new Error("header getter");
      },
    };
    expect(
      await collect(
        { protocol: "rest", input: { headers } },
        { protocol: "rest", ok: true, status: 200, headers: {}, data: "" },
      ),
    ).toBeUndefined();
  });
  it("skips headers deleted or hidden by an earlier getter", async () => {
    for (const remove of [true, false]) {
      const headers: Record<string, unknown> = {
        get first() {
          if (remove) delete headers["content-length"];
          else Object.defineProperty(headers, "content-length", { enumerable: false });
          return "ignored";
        },
        "content-length": "99",
        "Content-Length": "7",
      };
      const metric = await collect(
        { protocol: "rest", input: { headers, body: "€" } },
        { protocol: "rest", ok: true, status: 200, headers: {}, data: "" },
      );
      expect(metric.bytesSent).toBe(7);
    }
  });

  it("keeps REST method, URL, status and content-length defaults", async () => {
    const metric = await collect(
      {
        protocol: "rest",
        input: {
          method: "POST",
          url: "https://example.test/widgets",
          headers: { "Content-Length": "12" },
          body: "ignored because the header wins",
        },
      },
      {
        protocol: "rest",
        ok: true,
        status: 201,
        headers: { "content-length": "7" },
        data: "ignored",
        metadata: { fromCache: true },
      },
    );

    expect(metric).toMatchObject({
      protocol: "rest",
      operationKey: "POST https://example.test/widgets",
      requestLabels: {
        method: "POST",
        url: "https://example.test/widgets",
      },
      method: "POST",
      url: "https://example.test/widgets",
      outcome: "success",
      status: 201,
      statusCode: 201,
      bytesSent: 12,
      bytesReceived: 7,
      cached: true,
    });
  });

  it("uses UTF-8 payload byte lengths when content-length is absent", async () => {
    const metric = await collect(
      {
        protocol: "rest",
        input: { method: "POST", url: "/widgets", body: "€" },
      },
      {
        protocol: "rest",
        ok: true,
        status: 200,
        headers: {},
        data: "🙂",
      },
    );

    expect(metric.bytesSent).toBe(3);
    expect(metric.bytesReceived).toBe(4);
  });

  it("keeps request metadata precedence without merging metadata objects", async () => {
    const { core, plugin } = setup();
    const context = requestContext();
    Object.assign(context.meta, {
      cached: true,
      retryCount: 1,
      timings: { serializationMs: 2, networkMs: 3 },
    });
    const request: SendRequest = {
      protocol: "rest",
      input: { method: "GET", url: "/widgets" },
      metadata: {
        cached: false,
        retryCount: 4,
        timings: { serializationMs: 5 },
      },
    };

    await plugin.onRequest?.(request, undefined, context);
    await plugin.onResponse?.(
      { protocol: "rest", ok: true, status: 200, headers: {}, data: "" },
      request,
      undefined,
      context,
    );

    expect(core.getAllMetrics?.()[0]).toMatchObject({
      cached: false,
      retries: 4,
      stages: { serializationMs: 5, networkMs: 0 },
    });
  });
  it.each([
    [
      "https://synthetic-user:synthetic-password@example.test/widgets?token=synthetic-query#synthetic-fragment",
      "https://example.test/widgets",
    ],
    [
      "https://example.test/widgets?token=synthetic-query#synthetic-fragment",
      "https://example.test/widgets",
    ],
    [
      "//synthetic-user:synthetic-password@example.test/widgets?token=synthetic-query#synthetic-fragment",
      "https://example.test/widgets",
    ],
    ["/widgets?token=synthetic-query#synthetic-fragment", "/widgets"],
    ["widgets?token=synthetic-query#synthetic-fragment", "/widgets"],
    ["../widgets?token=synthetic-query#synthetic-fragment", "/widgets"],
    ["?token=synthetic-query#synthetic-fragment", "/"],
    ["#synthetic-fragment", "/"],
    [
      "https://synthetic-user:synthetic-password@[invalid/widgets?token=synthetic-query#synthetic-fragment",
      undefined,
    ],
    ["data:synthetic-password?token=synthetic-query#synthetic-fragment", undefined],
    ["file:///synthetic-password?token=synthetic-query#synthetic-fragment", undefined],
    [
      "blob:https://example.test/synthetic-password?token=synthetic-query#synthetic-fragment",
      undefined,
    ],
  ])("sanitizes default URL metrics for %s", async (url, expectedUrl) => {
    const request: SendRequest = { protocol: "rest", input: { method: "GET", url } };
    const metric = await collect(request, {
      protocol: "rest",
      ok: true,
      status: 200,
      headers: {},
      data: "",
    });

    expect(metric.url).toBe(expectedUrl);
    expect(metric.requestLabels).toEqual(
      expectedUrl ? { method: "GET", url: expectedUrl } : { method: "GET" },
    );
    expect(metric.operationKey).toBe(expectedUrl ? `GET ${expectedUrl}` : "GET");
    const serialized = JSON.stringify(metric);
    for (const secret of [
      "synthetic-user",
      "synthetic-password",
      "synthetic-query",
      "synthetic-fragment",
      "?",
      "#",
      "@",
    ]) {
      expect(serialized).not.toContain(secret);
    }
    expect((request.input as { url: string }).url).toBe(url);
  });

  it("sanitizes operation keys without a method", async () => {
    const metric = await collect(
      {
        protocol: "rest",
        input: {
          url: "https://synthetic-user:synthetic-password@example.test/widgets?token=synthetic-query#synthetic-fragment",
        },
      },
      { protocol: "rest", ok: true, status: 200, headers: {}, data: "" },
    );
    expect(metric.operationKey).toBe("https://example.test/widgets");
    expect(metric.requestLabels).toEqual({ url: "https://example.test/widgets" });
    expect(metric.url).toBe("https://example.test/widgets");
  });

  it("sanitizes default metrics on the error path", async () => {
    const { core, plugin } = setup();
    const context = requestContext();
    const request: SendRequest = {
      protocol: "rest",
      input: {
        method: "GET",
        url: "https://synthetic-user:synthetic-password@example.test/widgets?token=synthetic-query#synthetic-fragment",
      },
    };
    await plugin.onRequest?.(request, undefined, context);
    await plugin.onError?.(new Error("request failed"), request, undefined, context);
    expect(core.getAllMetrics?.()[0]).toMatchObject({
      operationKey: "GET https://example.test/widgets",
      requestLabels: { method: "GET", url: "https://example.test/widgets" },
      url: "https://example.test/widgets",
      outcome: "failure",
    });
  });

  it("keeps explicit custom URL labels and operation keys unchanged", async () => {
    const url =
      "https://synthetic-user:synthetic-password@example.test/widgets?token=synthetic-query#synthetic-fragment";
    const metric = await collect(
      { protocol: "rest", input: { method: "GET", url } },
      { protocol: "rest", ok: true, status: 200, headers: {}, data: "" },
      {
        extractors: {
          requestLabels: () => ({ url, custom: true }),
          operationKey: () => `custom:${url}`,
        },
      },
    );
    expect(metric.requestLabels).toEqual({ url, custom: true });
    expect(metric.url).toBe(url);
    expect(metric.operationKey).toBe(`custom:${url}`);
  });

  it("preserves extractor order when custom labels mutate the request", async () => {
    const input = { method: "GET", url: "https://example.test/before?secret=1" };
    const metric = await collect(
      { protocol: "rest", input },
      { protocol: "rest", ok: true, status: 200, headers: {}, data: "" },
      {
        extractors: {
          requestLabels: () => {
            input.method = "POST";
            input.url = "https://example.test/after?secret=2";
            return { custom: true };
          },
        },
      },
    );
    expect(metric.operationKey).toBe("POST https://example.test/after");
    expect(metric.requestLabels).toEqual({ custom: true });
  });

  it("keeps default labels independent of a custom operation key", async () => {
    const metric = await collect(
      { protocol: "rest", input: { method: "GET", url: "/widgets?secret=1" } },
      { protocol: "rest", ok: true, status: 200, headers: {}, data: "" },
      { extractors: { operationKey: () => undefined } },
    );
    expect(metric.operationKey).toBeUndefined();
    expect(metric.requestLabels).toEqual({ method: "GET", url: "/widgets" });
  });

  it.each([undefined, ""])("preserves a missing or empty default method (%s)", async (method) => {
    const metric = await collect(
      { protocol: "rest", input: { method } },
      { protocol: "rest", ok: true, status: 200, headers: {}, data: "" },
    );
    expect(metric.operationKey).toBe(method);
    expect(metric.requestLabels).toBeUndefined();
  });

  it("does not fall back to defaults when custom extractors return undefined", async () => {
    const metric = await collect(
      {
        protocol: "rest",
        input: { method: "GET", url: "https://example.test/widgets?token=synthetic-query" },
      },
      { protocol: "rest", ok: true, status: 200, headers: {}, data: "" },
      { extractors: { requestLabels: () => undefined, operationKey: () => undefined } },
    );
    expect(metric.requestLabels).toBeUndefined();
    expect(metric.url).toBeUndefined();
    expect(metric.operationKey).toBeUndefined();
  });

  it("uses extractors for a custom protocol without assuming HTTP fields", async () => {
    const metric = await collect(
      {
        protocol: "queue",
        input: { topic: "invoices", payload: new Uint8Array([1, 2, 3]) },
        metadata: { attempt: 2 },
      },
      {
        protocol: "queue",
        ok: true,
        status: 0,
        headers: {},
        data: { acknowledgement: "ack-42", size: 5 },
        metadata: { storage: "local" },
      },
      {
        extractors: {
          operationKey: ({ request }) => `publish:${(request.input as { topic: string }).topic}`,
          requestLabels: ({ request }) => ({
            topic: (request.input as { topic: string }).topic,
            attempt: Number(request.metadata?.attempt),
          }),
          outcome: ({ response }) =>
            (response?.data as { acknowledgement?: string }).acknowledgement
              ? "success"
              : "failure",
          status: ({ response }) => (response?.data as { acknowledgement: string }).acknowledgement,
          bytesSent: ({ request }) => (request.input as { payload: Uint8Array }).payload.byteLength,
          bytesReceived: ({ response }) => (response?.data as { size: number }).size,
          cached: ({ response }) => response?.metadata?.storage === "local",
        },
      },
    );

    expect(metric).toMatchObject({
      protocol: "queue",
      operationKey: "publish:invoices",
      requestLabels: { topic: "invoices", attempt: 2 },
      outcome: "success",
      status: "ack-42",
      bytesSent: 3,
      bytesReceived: 5,
      cached: true,
    });
    expect(metric.method).toBeUndefined();
    expect(metric.url).toBeUndefined();
    expect(metric.statusCode).toBeUndefined();
  });
});

describe("Core3 settlement", () => {
  it.each(["recovery", "transformation", "rejection", "non-ok"] as const)(
    "records the final %s once, including post-hook time and metadata",
    async (scenario) => {
      const clock = vi.spyOn(performance, "now").mockReturnValue(100);
      try {
        const { core, plugin } = setup();
        const callbacks: ((outcome: RequestOutcome) => void | Promise<void>)[] = [];
        const context: RequestContext = {
          ...requestContext(),
          onSettled: (callback) => {
            callbacks.push(callback);
          },
        };
        const request: SendRequest = { protocol: "rest", input: { method: "GET", url: "/items" } };
        const preliminary: UniversalResponse = {
          protocol: "rest",
          ok: true,
          status: 200,
          headers: {},
          data: "early",
        };
        await plugin.onRequest?.(request, undefined, context);
        if (scenario === "recovery")
          await plugin.onError?.(new Error("transient"), request, undefined, context);
        await plugin.onResponse?.(preliminary, request, undefined, context);
        if (scenario === "rejection")
          await plugin.onError?.(new Error("late failure"), request, undefined, context);
        expect(core.getAllMetrics?.()).toEqual([]);
        context.meta.retryCount = 2;
        clock.mockReturnValue(175);
        const final: UniversalResponse = {
          ...preliminary,
          ok: scenario !== "non-ok",
          status: scenario === "non-ok" ? 403 : 201,
          headers: { "content-length": "9" },
          data: "final",
        };
        const outcome: RequestOutcome =
          scenario === "rejection"
            ? { ok: false, error: { status: 502 } }
            : { ok: true, response: final };
        for (const callback of callbacks) await callback(outcome);
        // Even an accidentally repeated callback cannot double-count timing state.
        for (const callback of callbacks) await callback(outcome);
        expect(core.getAllMetrics?.()).toHaveLength(1);
        expect(core.getAllMetrics?.()[0]).toMatchObject({
          outcome: scenario === "rejection" || scenario === "non-ok" ? "failure" : "success",
          status: scenario === "rejection" ? 502 : final.status,
          bytesReceived: scenario === "rejection" ? 0 : 9,
          retries: 2,
          duration: 75,
        });
      } finally {
        clock.mockRestore();
      }
    },
  );
});

describe("MetricsManager history", () => {
  it("matches sorted p99 across sizes, distributions and non-finite durations", () => {
    let seed = 42;
    for (const size of [1, 2, 3, 10, 99, 100, 101, 128, 1000]) {
      const random = Array.from({ length: size }, () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 4294967.296 - 500;
      });
      for (const durations of [
        random,
        [...random].sort((a, b) => a - b),
        [...random].sort((a, b) => b - a),
        random.map((value) => Math.floor(value) % 7),
        random.map(() => 1.25),
        random.map((_, i) => Math.min(i, size - i)),
        [...random, NaN],
        [...random, Infinity],
        [...random, -Infinity],
      ]) {
        const manager = new MetricsManager({ maxHistory: durations.length, ttl: Infinity });
        for (const duration of durations) manager.record({ duration } as CollectedRequestMetrics);
        const sorted = [...durations].sort((a, b) => a - b);
        const rank = 0.99 * (sorted.length - 1);
        const low = Math.floor(rank);
        const high = Math.ceil(rank);
        const weight = rank - low;
        const expected =
          low === high
            ? sorted[low]
            : Math.round(sorted[low] * (1 - weight) + sorted[high] * weight);
        expect(manager.getSummary()?.p99DurationMs).toBe(expected);
        expect(manager.getSummary()?.p99DurationMs).toBe(expected);
        expect(manager.getAll().map((metric) => metric.duration)).toEqual(durations);
      }
    }
  });
  it("refreshes the summary buffer after mutation, eviction and clear", () => {
    const manager = new MetricsManager({ maxHistory: 2, ttl: Infinity });
    const first = { duration: 10 } as CollectedRequestMetrics;
    manager.record(first);
    manager.record({ duration: 20 } as CollectedRequestMetrics);
    const previous = manager.getSummary();
    first.duration = 100;
    expect(manager.getSummary()?.p99DurationMs).toBe(99);
    expect(previous?.p99DurationMs).toBe(20);
    manager.record({ duration: 30 } as CollectedRequestMetrics);
    expect(manager.getSummary()?.p99DurationMs).toBe(30);
    manager.clear();
    expect(manager.getSummary()).toBeNull();
    manager.record({ duration: 5 } as CollectedRequestMetrics);
    expect(manager.getSummary()?.p99DurationMs).toBe(5);
  });

  it("isolates buffers for reentrant summaries and recovers after throwing getters", () => {
    const manager = new MetricsManager({ ttl: Infinity });
    let nested = false;
    let shouldThrow = false;
    let calls = 0;
    manager.record({ duration: 10 } as CollectedRequestMetrics);
    manager.record({
      get duration() {
        if (shouldThrow) throw new Error("duration failed");
        if (!nested) {
          nested = true;
          try {
            expect(manager.getSummary()?.p99DurationMs).toBe(30);
            calls++;
          } finally {
            nested = false;
          }
        }
        return 30;
      },
    } as CollectedRequestMetrics);
    expect(manager.getSummary()?.p99DurationMs).toBe(30);
    expect(calls).toBeGreaterThan(0);
    shouldThrow = true;
    expect(() => manager.getSummary()).toThrow("duration failed");
    shouldThrow = false;
    expect(manager.getSummary()?.totalRequests).toBe(2);
    expect(manager.getSummary()?.p99DurationMs).toBe(30);
  });

  it("aggregates history directly while preserving TTL boundaries and percentiles", () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(100);
    try {
      const manager = new MetricsManager({ ttl: 10 });
      manager.recordBytes(512);
      manager.record({
        duration: 10,
        outcome: "success",
        stages: { serializationMs: 2, networkMs: 4 },
      } as CollectedRequestMetrics);
      clock.mockReturnValue(105);
      manager.record({ duration: 30, status: 500, stages: {} } as CollectedRequestMetrics);
      const getAll = vi.spyOn(manager, "getAll");
      clock.mockReturnValue(110);
      expect(manager.getSummary()).toEqual({
        totalRequests: 2,
        successRate: 50,
        avgDurationMs: 20,
        totalBytesReceived: 512,
        errorCount: 1,
        maxDurationMs: 30,
        p99DurationMs: 30,
        bottlenecks: { serialization: "1.00ms", network: "2.00ms" },
      });
      expect(getAll).not.toHaveBeenCalled();
      clock.mockReturnValue(111);
      expect(manager.getSummary()?.totalRequests).toBe(1);
      expect(manager.getAll()).toHaveLength(1);
      clock.mockReturnValue(116);
      expect(manager.getSummary()).toBeNull();
      expect(manager.getAll()).toEqual([]);
    } finally {
      clock.mockRestore();
    }
  });
  it("keeps FIFO after repeated eviction, TTL deletion and clear", () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(100);
    const manager = new MetricsManager({ maxHistory: 2, ttl: 10 });
    const record = (key: string) => {
      const metric = { duration: 1, operationKey: key } as CollectedRequestMetrics;
      manager.record(metric);
      return metric;
    };
    try {
      record("first");
      record("second");
      record("third");
      record("fourth");
      expect(manager.getAll().map((metric) => metric.operationKey)).toEqual(["third", "fourth"]);
      expect(manager.get("second")).toBeUndefined();
      clock.mockReturnValue(110);
      expect(manager.getAll()).toHaveLength(2);
      clock.mockReturnValue(111);
      expect(manager.getAll()).toEqual([]);
      record("fifth");
      record("sixth");
      record("seventh");
      expect(manager.getAll().map((metric) => metric.operationKey)).toEqual(["sixth", "seventh"]);
      manager.clear();
      expect(manager.get("second")).toBeUndefined();
      record("eighth");
      record("ninth");
      record("tenth");
      expect(manager.getAll().map((metric) => metric.operationKey)).toEqual(["ninth", "tenth"]);
      expect(manager.get("tenth:111:2")?.operationKey).toBe("tenth");
      clock.mockReturnValue(122);
      expect(manager.get("tenth:111:2")).toBeUndefined();
    } finally {
      clock.mockRestore();
    }
  });

  it("reuses internal entries without changing previously returned metrics", () => {
    const manager = new MetricsManager({ maxHistory: 1, ttl: Infinity });
    const first = { duration: 1, operationKey: "first", url: "/first" } as CollectedRequestMetrics;
    manager.record(first);
    const returned = manager.get("first");
    manager.record({
      duration: 2,
      operationKey: "second",
      url: "/second",
    } as CollectedRequestMetrics);
    expect(returned).toBe(first);
    expect(returned?.operationKey).toBe("first");
    expect(returned?.duration).toBe(1);
    expect(manager.get("first")).toBeUndefined();
    expect(manager.get("/first")).toBeUndefined();
    expect(manager.get("second")?.duration).toBe(2);
  });

  it("bounds aliases to retained history and preserves aliases of newer records", () => {
    const manager = new MetricsManager({ maxHistory: 2, ttl: Infinity });
    const record = (operationKey: string, url: string) => {
      const metric = { duration: 1, operationKey, url } as CollectedRequestMetrics;
      manager.record(metric);
      return metric;
    };
    record("first", "/shared");
    const second = record("second", "/shared");
    record("third", "/third");
    expect(manager.get("first")).toBeUndefined();
    expect(manager.get("/shared")).toBe(second);
    for (let i = 0; i < 1000; i++) record(`operation-${i}`, `/url-${i}`);
    expect(manager.get("second")).toBeUndefined();
    expect(manager.get("/shared")).toBeUndefined();
    expect(manager.get("operation-997")).toBeUndefined();
    expect(manager.get("operation-998")?.url).toBe("/url-998");
    expect(manager.get("/url-999")?.operationKey).toBe("operation-999");
    expect(manager.getAll()).toHaveLength(2);
  });

  it.each(["get", "getAll", "getSummary"] as const)(
    "removes expired aliases through %s",
    (method) => {
      const clock = vi.spyOn(Date, "now").mockReturnValue(100);
      try {
        const manager = new MetricsManager({ ttl: 10 });
        const metric = {
          duration: 1,
          operationKey: "GET:/items",
          url: "/items",
        } as CollectedRequestMetrics;
        manager.record(metric);
        clock.mockReturnValue(110);
        expect(manager.get("/items")).toBe(metric);
        expect(manager.get("GET:/items:100:0")).toBe(metric);
        expect(manager.get("GET:/items:100:00")).toBeUndefined();
        clock.mockReturnValue(111);
        if (method === "get") manager.get("/items");
        else manager[method]();
        expect(manager.get("GET:/items")).toBeUndefined();
        expect(manager.get("/items")).toBeUndefined();
        expect(manager.get("GET:/items:100:0")).toBeUndefined();
        expect(manager.getAll()).toEqual([]);
      } finally {
        clock.mockRestore();
      }
    },
  );

  it("keeps FIFO and TTL behavior", () => {
    const clock = vi.spyOn(Date, "now");
    try {
      clock
        .mockReturnValueOnce(100)
        .mockReturnValueOnce(101)
        .mockReturnValueOnce(102)
        .mockReturnValue(103);
      const manager = new MetricsManager({ maxHistory: 2, ttl: 10 });
      const metric = { duration: 1, outcome: "success", stages: {} } as CollectedRequestMetrics;

      manager.record({ ...metric, operationKey: "first" });
      manager.record({ ...metric, operationKey: "second" });
      manager.record({ ...metric, operationKey: "third" });

      expect(manager.getAll().map(({ operationKey }) => operationKey)).toEqual(["second", "third"]);
    } finally {
      clock.mockRestore();
    }
  });
});
