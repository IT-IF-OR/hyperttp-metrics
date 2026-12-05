import type { CollectedRequestMetrics, MetricsOptions } from "../types/metrics.js";

/**
 * @ru Переиспользуемая внутренняя запись; публичный объект data не изменяется при вытеснении.
 * @en Reusable internal entry; eviction does not mutate the previously exposed data object.
 */
interface InternalMetricsEntry {
  /** @ru Числовой ключ FIFO-хранилища. @en Numeric FIFO storage key. */
  id: number;
  /** @ru Сохранённая публичная метрика. @en Retained public metric. */
  data: CollectedRequestMetrics;
  /** @ru Unix-время истечения записи. @en Entry expiration time in Unix milliseconds. */
  expiresAt: number;
  /** @ru Unix-время вставки для точного key. @en Insertion time in Unix milliseconds for the exact key. */
  timestamp: number;
  /** @ru Канонический ключ exact-lookup. @en Canonical key for exact lookup. */
  operationKey: string;
  /** @ru Необязательный alias operationKey. @en Optional operation-key alias. */
  alias: string | undefined;
  /** @ru Необязательный URL alias. @en Optional URL alias. */
  url: string | undefined;
}

/**
 * @ru Хранит FIFO-историю метрик и индексы последних записей по operationKey и URL.
 * TTL проверяется лениво; чтение не меняет порядок вытеснения.
 * @en Stores FIFO metric history and latest-entry indexes by operationKey and URL.
 * TTL is checked lazily; reads do not change eviction order.
 */
export class MetricsManager {
  private readonly storage = new Map<number, InternalMetricsEntry>();
  private readonly latestByKey = new Map<string, InternalMetricsEntry>();

  private readonly maxSize: number;
  private readonly ttl: number;

  private _totalBytesAccumulator = 0;
  private _recordId = 0;
  private summaryDurations: number[] | undefined;
  private summaryGeneration = 0;

  /**
   * @ru Создаёт историю с лимитом 1000 записей и TTL один час по умолчанию.
   * @en Creates history with a default limit of 1000 entries and a one-hour TTL.
   * @param config - History capacity and retention options; TTL is in milliseconds.
   */
  constructor(config?: MetricsOptions) {
    this.maxSize = config?.maxHistory ?? 1000;
    this.ttl = config?.ttl ?? 1000 * 60 * 60; // 1 час по умолчанию
  }

  /**
   * @ru Записывает метрику запроса в историю.
   * @en Stores request metrics inside the telemetry history.
   * @param metrics - Record retained by reference, not cloned; insertion does not update byte totals.
   */
  record(metrics: CollectedRequestMetrics): void {
    this.storeMetrics(metrics);
  }

  /**
   * @ru Возвращает сохранённую метрику по точному ключу, operationKey или URL с проверкой TTL.
   * @en Returns a retained metric by exact key, operationKey or URL, checking its TTL.
   * @param key - Exact `operationKey:timestamp:id` key or latest operationKey/URL alias.
   * @returns The original metric object, or undefined when absent or expired.
   * @remarks Expiration uses `Date.now() > expiresAt`. Aliases do not fall back to older records.
   */
  get(key: string): CollectedRequestMetrics | undefined {
    const separator = key.lastIndexOf(":");
    const id = Number(key.slice(separator + 1));
    const candidate = separator >= 0 ? this.storage.get(id) : undefined;
    const exact =
      candidate && `${candidate.operationKey}:${candidate.timestamp}:${id}` === key
        ? candidate
        : undefined;
    const entry = exact ?? this.latestByKey.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expiresAt) {
      this.storage.delete(entry.id);
      this.removeAliases(entry);
      return undefined;
    }
    return entry.data;
  }

  /**
   * @ru Возвращает все валидные (не протухшие) метрики и лениво очищает старые.
   * @en Returns all non-expired metrics and lazily purges expired ones.
   * @returns A new array in insertion order containing the original metric objects.
   */
  getAll(): CollectedRequestMetrics[] {
    const now = Date.now();
    const result: CollectedRequestMetrics[] = [];

    for (const [key, entry] of this.storage.entries()) {
      if (now > entry.expiresAt) {
        this.storage.delete(key);
        this.removeAliases(entry);
      } else {
        result.push(entry.data);
      }
    }

    return result;
  }

  /**
   * @ru Регистрирует объем полученных байтов.
   * @en Records incoming transferred bytes.
   * @param bytes - Bytes to add to the cumulative counter; negative values contribute zero.
   * @remarks The counter is independent of history eviction and expiration and resets on clear.
   */
  recordBytes(bytes: number): void {
    this._totalBytesAccumulator += Math.max(0, bytes);
  }

  /**
   * @ru Возвращает сводку актуальной истории; суммарные байты считаются с последнего clear.
   * Переиспользует числовой буфер, изолируя вложенные вызовы; результат не кэшируется.
   * @en Summarizes retained history; cumulative bytes cover the period since the last clear.
   * Reuses a numeric buffer while isolating nested calls; the result is not cached.
   * @returns Current aggregates with exact interpolated p99, or null for empty history.
   * Average duration is rounded; interpolated p99 is rounded unless its rank is integral.
   */
  getSummary() {
    const now = Date.now();
    let total = 0;
    let successful = 0;
    let totalDuration = 0;
    let maxDuration = 0;
    let totalSerialization = 0;
    let totalNetwork = 0;

    const generation = this.summaryGeneration;
    const durations = this.summaryDurations ?? [];
    this.summaryDurations = undefined;
    try {
      durations.length = this.storage.size;

      for (const entry of this.storage.values()) {
        if (now > entry.expiresAt) {
          this.storage.delete(entry.id);
          this.removeAliases(entry);
          continue;
        }
        const metric = entry.data;
        const status = metric.statusCode ?? (typeof metric.status === "number" ? metric.status : 0);
        const succeeded = metric.outcome
          ? metric.outcome === "success"
          : status >= 100 && status < 400;

        if (succeeded) {
          successful++;
        }

        totalDuration += metric.duration;

        if (metric.duration > maxDuration) {
          maxDuration = metric.duration;
        }

        durations[total++] = metric.duration;

        totalSerialization += metric.stages?.serializationMs ?? 0;
        totalNetwork += metric.stages?.networkMs ?? 0;
      }

      if (total === 0) return null;
      durations.length = total;

      return {
        totalRequests: total,
        successRate: (successful / total) * 100,
        avgDurationMs: Math.round(totalDuration / total),
        totalBytesReceived: this._totalBytesAccumulator,
        errorCount: total - successful,
        maxDurationMs: maxDuration,
        p99DurationMs: this.percentile(durations, 99),
        bottlenecks: {
          serialization: (totalSerialization / total).toFixed(2) + "ms",
          network: (totalNetwork / total).toFixed(2) + "ms",
        },
      };
    } finally {
      durations.length = Math.min(durations.length, this.storage.size);
      if (generation === this.summaryGeneration) this.summaryDurations = durations;
    }
  }

  /**
   * @ru Очищает историю, aliases, счётчик байтов и сохранённый буфер сводки.
   * @en Clears history, aliases, the byte counter and retained summary buffer.
   */
  clear(): void {
    this.storage.clear();
    this.latestByKey.clear();
    this.summaryGeneration++;
    this.summaryDurations = undefined;

    this._totalBytesAccumulator = 0;
    this._recordId = 0;
  }

  /**
   * @private
   * @ru Сохраняет запись метрики в FIFO-историю на основе Map.
   * @en Persists a metric in the Map-based FIFO history.
   * @param metrics - Record to retain; a full history reuses its oldest internal entry.
   */
  private storeMetrics(metrics: CollectedRequestMetrics): void {
    const now = Date.now();
    const operationKey =
      metrics.operationKey ??
      `${metrics.method ?? "unknown"}:${metrics.url ?? metrics.protocol ?? "unknown"}`;
    const id = this._recordId++;
    let entry: InternalMetricsEntry | undefined;
    if (this.storage.size >= this.maxSize) {
      const oldestId = this.storage.keys().next().value;
      if (oldestId !== undefined) {
        entry = this.storage.get(oldestId)!;
        this.storage.delete(oldestId);
        this.removeAliases(entry, metrics);
      }
    }
    if (entry) {
      entry.id = id;
      entry.data = metrics;
      entry.expiresAt = now + this.ttl;
      entry.timestamp = now;
      entry.operationKey = operationKey;
      entry.alias = metrics.operationKey;
      entry.url = metrics.url;
    } else {
      entry = {
        id,
        data: metrics,
        expiresAt: now + this.ttl,
        timestamp: now,
        operationKey,
        alias: metrics.operationKey,
        url: metrics.url,
      };
    }
    this.storage.set(id, entry);
    if (entry.alias) this.latestByKey.set(entry.alias, entry);
    if (entry.url) this.latestByKey.set(entry.url, entry);

    if (this._recordId > 1_000_000_000) {
      this._recordId = 0;
    }
  }

  /**
   * @ru Удаляет aliases только если они всё ещё указывают на удаляемую запись.
   * @en Removes aliases only when they still point to the removed entry.
   * @param entry - Expired or evicted entry.
   * @param replacement - Replacement record whose aliases will be overwritten synchronously.
   */
  private removeAliases(entry: InternalMetricsEntry, replacement?: CollectedRequestMetrics): void {
    if (
      entry.alias &&
      entry.alias !== replacement?.operationKey &&
      entry.alias !== replacement?.url &&
      this.latestByKey.get(entry.alias) === entry
    ) {
      this.latestByKey.delete(entry.alias);
    }
    if (
      entry.url &&
      entry.url !== replacement?.operationKey &&
      entry.url !== replacement?.url &&
      this.latestByKey.get(entry.url) === entry
    ) {
      this.latestByKey.delete(entry.url);
    }
  }

  /**
   * @private
   * @ru Вычисляет точный процентиль выборкой порядковых статистик на месте.
   * @en Calculates an exact percentile using in-place order-statistic selection.
   * @param sorted - Mutable scratch array; need not be sorted. Non-finite values use numeric sort.
   * @param p - Percentile from 0 to 100; internal callers supply a valid value.
   * @returns Zero for empty input, the selected value for an integral rank, or rounded interpolation.
   */
  private percentile(sorted: number[], p: number): number {
    if (sorted.length === 0) {
      return 0;
    }

    const rank = (p / 100) * (sorted.length - 1);
    const low = Math.floor(rank);
    const high = Math.ceil(rank);

    if (sorted.some((value) => !Number.isFinite(value))) {
      sorted.sort((a, b) => a - b);
    } else {
      this.select(sorted, low);
      if (high !== low) {
        let next = sorted[high];
        for (let i = high + 1; i < sorted.length; i++) {
          if (sorted[i] < next) next = sorted[i];
        }
        sorted[high] = next;
      }
    }

    if (low === high) {
      return sorted[low];
    }

    const weight = rank - low;
    return Math.round(sorted[low] * (1 - weight) + sorted[high] * weight);
  }

  /**
   * @ru Размещает порядковую статистику на нужном индексе, меняя массив на месте.
   * При исчерпании бюджета разбиений использует числовую сортировку.
   * @en Places the order statistic at its index by mutating the array in place.
   * Falls back to numeric sorting when the partition budget is exhausted.
   * @param values - Finite numeric scratch values; ordering is not preserved.
   * @param rank - Zero-based order-statistic index within the array.
   */
  private select(values: number[], rank: number): void {
    let left = 0;
    let right = values.length - 1;
    let budget = 2 * Math.ceil(Math.log2(values.length + 1));
    while (left < right) {
      if (budget-- === 0) {
        values.sort((a, b) => a - b);
        return;
      }
      const a = values[left];
      const b = values[(left + right) >>> 1];
      const c = values[right];
      const pivot = a < b ? (b < c ? b : a < c ? c : a) : a < c ? a : b < c ? c : b;
      let i = left;
      let j = right;
      while (i <= j) {
        while (values[i] < pivot) i++;
        while (values[j] > pivot) j--;
        if (i <= j) {
          const value = values[i];
          values[i++] = values[j];
          values[j--] = value;
        }
      }
      if (rank <= j) right = j;
      else if (rank >= i) left = i;
      else return;
    }
  }
}
