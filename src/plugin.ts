import type {
  HyperClientOptions,
  HyperPlugin,
  RequestContext,
  RequestMetrics,
  SendRequest,
  UniversalResponse,
} from "@hyperttp/types";
import type {
  CollectedRequestMetrics,
  MetricStatus,
  MetricsExtractionContext,
  MetricsOptions,
  RequestMetricLabels,
} from "./types/metrics.js";
import { MetricsManager } from "./utils/MetricsManager.js";

declare module "@hyperttp/types" {
  interface HyperClientOptions {
    /**
     * @ru Настройки сбора и хранения метрик запросов.
     * @en Request metric collection and retention options.
     */
    metrics?: MetricsOptions;
  }
  interface IHyperCore {
    /**
     * @ru Возвращает метрику по точному ключу или последнюю по operationKey/URL.
     * @en Returns a metric by exact key or the latest metric by operationKey/URL.
     * @param key - Exact history key or operationKey/URL alias.
     * @returns The retained record, or undefined when absent or expired.
     * The array alternative is retained in the signature for compatibility.
     */
    getMetrics?: (key: string) => RequestMetrics | RequestMetrics[] | undefined;
    /**
     * @ru Возвращает новый массив актуальных метрик в порядке записи.
     * @en Returns a new array of non-expired metrics in insertion order.
     */
    getAllMetrics?: () => RequestMetrics[];
    /**
     * @ru Агрегирует актуальную историю; возвращает null для пустой истории.
     * @en Aggregates non-expired history; returns null when history is empty.
     */
    getMetricsSummary?: () => ReturnType<MetricsManager["getSummary"]> | null;
    /**
     * @ru Псевдоним getMetricsSummary без кэширования результата.
     * @en Alias for getMetricsSummary without result caching.
     */
    getStats?: () => ReturnType<MetricsManager["getSummary"]> | null;
    /**
     * @ru Очищает историю, счётчик байтов и кэши стандартных меток плагина.
     * @en Clears history, the byte counter and the plugin's default label caches.
     */
    resetMetrics?: () => void;
    /**
     * @ru Метод совместимости без действия: плагин не реализует circuit breaker.
     * @en Compatibility no-op: the plugin does not implement a circuit breaker.
     */
    resetCircuits?: () => void;
  }
}

/**
 * @ru Начало запроса: календарное время для отчёта и монотонное для длительности.
 * @en Request start: wall-clock time for reporting and monotonic time for duration.
 */
interface InflightTiming {
  /** @ru Календарное время начала в миллисекундах Unix-времени. @en Wall-clock start in Unix milliseconds. */
  wallClockStart: number;
  /** @ru Монотонная отметка начала для измерения длительности. @en Monotonic start marker for duration measurement. */
  hrStart: number;
}

/**
 * @ru REST-поля input, используемые стандартными extractors.
 * @en REST input fields used by the default extractors.
 */
interface RestInput {
  /** @ru HTTP-метод. @en HTTP method. */
  method?: string;
  /** @ru URL запроса. @en Request URL. */
  url?: string;
  /** @ru Заголовки запроса. @en Request headers. */
  headers?: Readonly<Record<string, unknown>>;
  /** @ru Тело запроса. @en Request payload. */
  body?: unknown;
}

const TIMING_KEY = "hyperttp.metrics.timing";
const hasOwnEnumerable = Object.prototype.propertyIsEnumerable;

/**
 * @ru Неизменяемая metadata, читаемая без наследуемых полей.
 * @en Readonly metadata inspected without inherited fields.
 */
type Metadata = Readonly<Record<string, unknown>>;

/**
 * @ru Безопасно приводит protocol-neutral input к поддерживаемым REST-полям.
 * @en Safely narrows protocol-neutral input to supported REST fields.
 * @param request - Request whose input is inspected.
 * @returns REST input fields, or an empty object for non-object input.
 */
function restInput(request: SendRequest): RestInput {
  return request.input !== null && typeof request.input === "object"
    ? (request.input as RestInput)
    : {};
}

/**
 * @ru Читает собственное перечисляемое поле metadata запроса, затем контекста.
 * Явное undefined в запросе перекрывает значение контекста.
 * @en Reads an own enumerable metadata field from the request, then the context.
 * An explicit request-side undefined overrides the context value.
 * @param request - Request whose metadata takes precedence.
 * @param context - Fallback request context.
 * @param key - Metadata field name.
 * @returns The selected value, or undefined when absent.
 */
function metadataValue(request: SendRequest, context: RequestContext, key: string): unknown {
  const requestMetadata = request.metadata as Metadata | undefined;
  if (requestMetadata && hasOwnEnumerable.call(requestMetadata, key)) return requestMetadata[key];

  const contextMetadata = context.meta as Metadata | undefined;
  return contextMetadata && hasOwnEnumerable.call(contextMetadata, key)
    ? contextMetadata[key]
    : undefined;
}

/**
 * @ru Сравнивает имя заголовка с Content-Length без выделений и без учёта регистра.
 * @en Compares a header name with Content-Length without allocation and case-insensitively.
 * @param key - Header field name.
 * @returns True when the key is Content-Length.
 */
function isContentLengthHeader(key: string): boolean {
  return (
    key.length === 14 &&
    (key.charCodeAt(0) | 32) === 99 &&
    (key.charCodeAt(1) | 32) === 111 &&
    (key.charCodeAt(2) | 32) === 110 &&
    (key.charCodeAt(3) | 32) === 116 &&
    (key.charCodeAt(4) | 32) === 101 &&
    (key.charCodeAt(5) | 32) === 110 &&
    (key.charCodeAt(6) | 32) === 116 &&
    key.charCodeAt(7) === 45 &&
    (key.charCodeAt(8) | 32) === 108 &&
    (key.charCodeAt(9) | 32) === 101 &&
    (key.charCodeAt(10) | 32) === 110 &&
    (key.charCodeAt(11) | 32) === 103 &&
    (key.charCodeAt(12) | 32) === 116 &&
    (key.charCodeAt(13) | 32) === 104
  );
}

/**
 * @ru Читает первый Content-Length без учёта регистра, сохраняя обход getter-полей.
 * @en Reads the first case-insensitive Content-Length while preserving getter traversal.
 * @param headers - Header record; only own enumerable string keys are visited.
 * @returns A finite non-negative number, or undefined if absent or invalid.
 * @throws If reading or converting a header value throws.
 */
function headerNumber(headers: Readonly<Record<string, unknown>> | undefined): number | undefined {
  if (!headers) return undefined;
  let found = false;
  let selected: unknown;
  for (const key of Object.keys(headers)) {
    if (!hasOwnEnumerable.call(headers, key)) continue;
    const value = headers[key];
    if (!found && isContentLengthHeader(key)) {
      selected = value;
      found = true;
    }
  }
  if (!found) return undefined;
  const parsed = Number(Array.isArray(selected) ? selected[0] : selected);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

/**
 * @ru Считает байты UTF-8 без создания буфера; одиночные суррогаты занимают три байта.
 * @en Counts UTF-8 bytes without a buffer; lone surrogates count as three bytes.
 * @param value - Text to measure using TextEncoder-compatible replacement semantics.
 * @returns Encoded byte length.
 */
function utf8ByteLength(value: string): number {
  let byteLength = 0;
  for (let index = 0; index < value.length; index++) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit < 0x80) {
      byteLength++;
    } else if (codeUnit < 0x800) {
      byteLength += 2;
    } else if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const nextCodeUnit = value.charCodeAt(index + 1);
      if (nextCodeUnit >= 0xdc00 && nextCodeUnit <= 0xdfff) {
        byteLength += 4;
        index++;
      } else {
        byteLength += 3;
      }
    } else {
      byteLength += 3;
    }
  }
  return byteLength;
}

/**
 * @ru Измеряет строку, Uint8Array, ArrayBuffer или Blob без сериализации объектов.
 * @en Measures a string, Uint8Array, ArrayBuffer or Blob without serializing objects.
 * @param payload - Payload to inspect; streams are not consumed.
 * @returns Known byte length, or zero for unsupported payloads.
 */
function payloadBytes(payload: unknown): number {
  if (typeof payload === "string") return utf8ByteLength(payload);
  if (payload instanceof Uint8Array || payload instanceof ArrayBuffer) return payload.byteLength;
  if (typeof Blob !== "undefined" && payload instanceof Blob) return payload.size;
  return 0;
}

/**
 * @ru Удаляет credentials, query и fragment; относительные URL превращает в pathname.
 * @en Strips credentials, query and fragment; relative URLs become pathnames.
 * @param value - Raw URL, resolved against a synthetic base when relative.
 * @returns Origin plus pathname for absolute network URLs, pathname for relative
 * URLs, or undefined for empty, invalid or unsupported URLs. Never returns raw input on failure.
 */
function safeUrlLabel(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value, "https://metrics.invalid/");
    switch (url.protocol) {
      case "http:":
      case "https:":
      case "ftp:":
      case "ws:":
      case "wss:":
        break;
      default:
        return undefined;
    }
    const absolute = /^[a-z][a-z\d+.-]*:/i.test(value.trim()) || /^[\\/]{2}/.test(value.trim());
    return absolute ? `${url.origin}${url.pathname}` : url.pathname;
  } catch {
    return undefined;
  }
}

/**
 * @ru Очищает URL и переиспользует последний стандартный ключ операции.
 * Кэш хранит только очищенный URL и строковый метод; custom extractors не кэшируются.
 * @en Sanitizes URLs and reuses the last default operation key.
 * The cache retains only a sanitized URL and primitive method; custom extractors are not cached.
 */
interface UrlLabelResolver {
  /**
   * @ru Очищает URL для безопасной метки.
   * @en Sanitizes a URL for a safe label.
   * @param value - Raw URL to sanitize; an already retained canonical string skips parsing.
   * @returns Sanitized URL, or undefined when no safe label is available.
   */
  (value: string | undefined): string | undefined;
  /**
   * @ru Создаёт либо переиспользует стандартный ключ операции.
   * @en Creates or reuses the default operation key.
   * @param method - Current method; non-string runtime values are coerced on each call.
   * @param url - Already sanitized URL, never the raw request URL.
   * @returns Method plus URL, either available component, or undefined when both are absent.
   */
  operationKey(method: string | undefined, url: string | undefined): string | undefined;
}

/**
 * @ru Создаёт стандартные method и очищенную URL-метку.
 * @en Creates default method and sanitized URL labels.
 * @param context - Completed request extraction context.
 * @param resolveUrl - Per-plugin URL sanitizer.
 * @returns Default labels, or undefined when neither label is available.
 */
function defaultLabels(
  context: MetricsExtractionContext,
  resolveUrl: UrlLabelResolver,
): RequestMetricLabels | undefined {
  const input = restInput(context.request);
  const labels: Record<string, string> = {};
  if (input.method) labels.method = input.method;
  const url = resolveUrl(input.url);
  if (url) labels.url = url;
  return labels.method !== undefined || labels.url !== undefined ? labels : undefined;
}

/**
 * @ru Создаёт стандартный ключ операции из method и очищенного URL.
 * @en Creates the default operation key from method and sanitized URL.
 * @param context - Completed request extraction context.
 * @param resolveUrl - Per-plugin URL sanitizer and key cache.
 * @returns Default operation key, or undefined when both components are absent.
 */
function defaultOperationKey(
  context: MetricsExtractionContext,
  resolveUrl: UrlLabelResolver,
): string | undefined {
  const input = restInput(context.request);
  const url = resolveUrl(input.url);
  return resolveUrl.operationKey(input.method, url);
}

/**
 * @ru Выводит protocol status из ответа либо ошибки.
 * @en Derives a protocol status from a response or error.
 * @param context - Completed request extraction context.
 * @returns Response or error status, with 500 as the failure fallback.
 */
function defaultStatus(context: MetricsExtractionContext): MetricStatus {
  if (context.response) return context.response.status;
  const error = context.error as Record<string, unknown> | null;
  if (typeof error?.status === "number" || typeof error?.status === "string") return error.status;
  if (typeof error?.statusCode === "number" || typeof error?.statusCode === "string")
    return error.statusCode;
  return 500;
}

/**
 * @ru Определяет, получен ли ответ из кэша по metadata ответа, запроса или context.
 * @en Determines whether a response came from cache using response, request, or context metadata.
 * @param context - Completed request extraction context.
 * @returns Whether the request was served from cache.
 */
function defaultCached(context: MetricsExtractionContext): boolean {
  const responseMetadata = context.response?.metadata as Metadata | undefined;
  return Boolean(
    responseMetadata?.cached ??
    responseMetadata?.fromCache ??
    metadataValue(context.request, context.requestContext, "cached") ??
    metadataValue(context.request, context.requestContext, "fromCache") ??
    false,
  );
}

/**
 * @ru Извлекает метрики, сохраняя порядок вызовов пользовательских extractors.
 * @en Extracts metrics while preserving custom extractor invocation order.
 * @param options - Resolved plugin options.
 * @param context - Request and terminal response or error.
 * @param timing - Wall-clock and monotonic request start times.
 * @param metadata - Shallow metadata snapshot taken before extractors run.
 * @param timings - Stage timing reference captured before extractors run; not cloned.
 * @param resolveUrl - Per-plugin URL sanitizer and default operation-key cache.
 * @returns A new metric record with independently allocated default labels and stages.
 */
function extractMetrics(
  options: MetricsOptions,
  context: MetricsExtractionContext,
  timing: InflightTiming,
  metadata: Record<string, unknown>,
  timings: { serializationMs?: number; networkMs?: number } | undefined,
  resolveUrl: UrlLabelResolver,
): CollectedRequestMetrics {
  const { extractors = {} } = options;
  const input = restInput(context.request);
  let labels: RequestMetricLabels | undefined;
  let operationKey: string | undefined;
  if (!extractors.requestLabels && !extractors.operationKey) {
    labels = defaultLabels(context, resolveUrl);
    const method = input.method;
    const url = labels?.url;
    operationKey = resolveUrl.operationKey(method, typeof url === "string" ? url : undefined);
  } else {
    labels = extractors.requestLabels
      ? extractors.requestLabels(context)
      : defaultLabels(context, resolveUrl);
    operationKey = extractors.operationKey
      ? extractors.operationKey(context)
      : defaultOperationKey(context, resolveUrl);
  }
  const status = extractors.status ? extractors.status(context) : defaultStatus(context);
  const outcome = extractors.outcome
    ? extractors.outcome(context)
    : context.error
      ? "failure"
      : context.response?.ok
        ? "success"
        : "failure";
  const bytesSent = Math.max(
    0,
    extractors.bytesSent
      ? (extractors.bytesSent(context) ?? 0)
      : (headerNumber(input.headers) ?? payloadBytes(input.body)),
  );
  const bytesReceived = Math.max(
    0,
    extractors.bytesReceived
      ? (extractors.bytesReceived(context) ?? 0)
      : (headerNumber(context.response?.headers) ??
          payloadBytes(context.response?.raw ?? context.response?.data)),
  );
  const cached = extractors.cached ? (extractors.cached(context) ?? false) : defaultCached(context);

  return {
    protocol: context.request.protocol,
    operationKey,
    requestLabels: labels,
    outcome,
    status,
    statusCode: typeof status === "number" ? status : undefined,
    method: typeof labels?.method === "string" ? labels.method : undefined,
    url: typeof labels?.url === "string" ? labels.url : undefined,
    bytesSent,
    bytesReceived,
    cached,
    duration: performance.now() - timing.hrStart,
    startTime: timing.wallClockStart,
    endTime: Date.now(),
    retries: typeof metadata.retryCount === "number" ? metadata.retryCount : 0,
    stages: {
      serializationMs: timings?.serializationMs ?? 0,
      networkMs: timings?.networkMs ?? 0,
    },
  };
}

/**
 * @ru Однократно потребляет timing-состояние и записывает итог запроса.
 * Ошибки извлечения и записи подавляются, чтобы телеметрия не влияла на запрос.
 * @en Consumes timing state once and records the request outcome.
 * Extraction and recording errors are suppressed so telemetry does not affect the request.
 * @param metrics - History receiving the completed record.
 * @param options - Resolved extraction options.
 * @param request - Observed request; missing requests are ignored.
 * @param requestContext - Context holding timing state; missing timing is ignored.
 * @param response - Terminal response, or null on failure.
 * @param error - Terminal error, or null on a response path.
 * @param resolveUrl - Per-plugin URL sanitizer and default operation-key cache.
 */
function recordMetrics(
  metrics: MetricsManager,
  options: MetricsOptions,
  request: SendRequest | undefined,
  requestContext: RequestContext | undefined,
  response: UniversalResponse | null,
  error: unknown,
  resolveUrl: UrlLabelResolver,
): void {
  if (!request || !requestContext) return;
  const timing = requestContext.state[TIMING_KEY] as InflightTiming | undefined;
  if (!timing) return;
  delete requestContext.state[TIMING_KEY];

  try {
    const metadata = { ...requestContext.meta, ...request.metadata };
    const timings = metadata.timings as
      | {
          serializationMs?: number;
          networkMs?: number;
        }
      | undefined;
    const record = extractMetrics(
      options,
      { request, requestContext, response, error },
      timing,
      metadata,
      timings,
      resolveUrl,
    );

    metrics.record(record);
    if (record.bytesReceived > 0) metrics.recordBytes(record.bytesReceived);
  } catch {
    //
  }
}

/**
 * @ru Создаёт плагин сбора метрик с ограниченной FIFO-историей и ленивым TTL.
 * При наличии onSettled записывает окончательный исход, иначе использует response/error hooks.
 * Setup и resetMetrics очищают кэши URL и ключа операции размером в одну запись каждый.
 * @en Creates a metrics plugin with bounded FIFO history and lazy TTL expiration.
 * Uses onSettled for the final outcome when available, otherwise response/error hooks.
 * Setup and resetMetrics clear the URL and operation-key caches, each limited to one entry.
 * @param options - Overrides for client metrics configuration; custom extractors must redact secrets.
 * @returns A plugin exposing history, summary and reset methods on the core during setup.
 */
export function withMetrics(options?: Partial<MetricsOptions>): HyperPlugin {
  let metrics: MetricsManager | undefined;
  let resolvedOptions: MetricsOptions = options ?? {};
  let lastCanonicalUrl: string | undefined;
  let lastMethod: string | undefined;
  let lastOperationUrl: string | undefined;
  let lastOperationKey: string | undefined;
  const resetLabels = () => {
    lastCanonicalUrl = undefined;
    lastMethod = undefined;
    lastOperationUrl = undefined;
    lastOperationKey = undefined;
  };
  const resolveUrl: UrlLabelResolver = (value) => {
    if (typeof value === "string" && value === lastCanonicalUrl) return value;
    const sanitized = safeUrlLabel(value);
    if (sanitized !== undefined && sanitized === value) lastCanonicalUrl = sanitized;
    return sanitized;
  };
  resolveUrl.operationKey = (method, url) => {
    if (!url) return method;
    if (!method) return url;
    if (typeof method !== "string") return `${method} ${url}`;
    if (method === lastMethod && url === lastOperationUrl) return lastOperationKey;
    lastMethod = method;
    lastOperationUrl = url;
    lastOperationKey = `${method} ${url}`;
    return lastOperationKey;
  };

  return {
    name: "hyperttp-metrics",
    enabled: (config: HyperClientOptions): boolean =>
      config.metrics?.enabled ?? config.trackMetrics !== false,
    setup(context) {
      resetLabels();
      resolvedOptions = { ...context.config.metrics, ...options };
      metrics = new MetricsManager(resolvedOptions);
      if (context.core) {
        context.core.getMetrics = (key) => metrics?.get(key);
        context.core.getAllMetrics = () => metrics?.getAll() ?? [];
        context.core.getMetricsSummary = () => metrics?.getSummary() ?? null;
        context.core.getStats = () => metrics?.getSummary() ?? null;
        context.core.resetMetrics = () => {
          resetLabels();
          metrics?.clear();
        };
        context.core.resetCircuits = () => {};
      }
    },
    onRequest(_request, _context, requestContext) {
      if (!requestContext) return;
      requestContext.state[TIMING_KEY] = {
        wallClockStart: Date.now(),
        hrStart: performance.now(),
      } satisfies InflightTiming;
      requestContext.onSettled?.((outcome) => {
        if (metrics)
          recordMetrics(
            metrics,
            resolvedOptions,
            _request,
            requestContext,
            outcome.ok ? outcome.response : null,
            outcome.ok ? null : outcome.error,
            resolveUrl,
          );
      });
    },
    onResponse(response, request, _context, requestContext) {
      if (metrics && !requestContext?.onSettled)
        recordMetrics(
          metrics,
          resolvedOptions,
          request,
          requestContext,
          response,
          null,
          resolveUrl,
        );
    },
    onError(error, request, _context, requestContext) {
      if (metrics && !requestContext?.onSettled)
        recordMetrics(metrics, resolvedOptions, request, requestContext, null, error, resolveUrl);
    },
  };
}
