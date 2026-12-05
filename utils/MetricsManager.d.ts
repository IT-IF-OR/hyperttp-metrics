import type { CollectedRequestMetrics, MetricsOptions } from "../types/metrics.js";
/**
 * @ru Хранит FIFO-историю метрик и индексы последних записей по operationKey и URL.
 * TTL проверяется лениво; чтение не меняет порядок вытеснения.
 * @en Stores FIFO metric history and latest-entry indexes by operationKey and URL.
 * TTL is checked lazily; reads do not change eviction order.
 */
export declare class MetricsManager {
    private readonly storage;
    private readonly latestByKey;
    private readonly maxSize;
    private readonly ttl;
    private _totalBytesAccumulator;
    private _recordId;
    private summaryDurations;
    private summaryGeneration;
    /**
     * @ru Создаёт историю с лимитом 1000 записей и TTL один час по умолчанию.
     * @en Creates history with a default limit of 1000 entries and a one-hour TTL.
     * @param config - History capacity and retention options; TTL is in milliseconds.
     */
    constructor(config?: MetricsOptions);
    /**
     * @ru Записывает метрику запроса в историю.
     * @en Stores request metrics inside the telemetry history.
     * @param metrics - Record retained by reference, not cloned; insertion does not update byte totals.
     */
    record(metrics: CollectedRequestMetrics): void;
    /**
     * @ru Возвращает сохранённую метрику по точному ключу, operationKey или URL с проверкой TTL.
     * @en Returns a retained metric by exact key, operationKey or URL, checking its TTL.
     * @param key - Exact `operationKey:timestamp:id` key or latest operationKey/URL alias.
     * @returns The original metric object, or undefined when absent or expired.
     * @remarks Expiration uses `Date.now() > expiresAt`. Aliases do not fall back to older records.
     */
    get(key: string): CollectedRequestMetrics | undefined;
    /**
     * @ru Возвращает все валидные (не протухшие) метрики и лениво очищает старые.
     * @en Returns all non-expired metrics and lazily purges expired ones.
     * @returns A new array in insertion order containing the original metric objects.
     */
    getAll(): CollectedRequestMetrics[];
    /**
     * @ru Регистрирует объем полученных байтов.
     * @en Records incoming transferred bytes.
     * @param bytes - Bytes to add to the cumulative counter; negative values contribute zero.
     * @remarks The counter is independent of history eviction and expiration and resets on clear.
     */
    recordBytes(bytes: number): void;
    /**
     * @ru Возвращает сводку актуальной истории; суммарные байты считаются с последнего clear.
     * Переиспользует числовой буфер, изолируя вложенные вызовы; результат не кэшируется.
     * @en Summarizes retained history; cumulative bytes cover the period since the last clear.
     * Reuses a numeric buffer while isolating nested calls; the result is not cached.
     * @returns Current aggregates with exact interpolated p99, or null for empty history.
     * Average duration is rounded; interpolated p99 is rounded unless its rank is integral.
     */
    getSummary(): {
        totalRequests: number;
        successRate: number;
        avgDurationMs: number;
        totalBytesReceived: number;
        errorCount: number;
        maxDurationMs: number;
        p99DurationMs: number;
        bottlenecks: {
            serialization: string;
            network: string;
        };
    } | null;
    /**
     * @ru Очищает историю, aliases, счётчик байтов и сохранённый буфер сводки.
     * @en Clears history, aliases, the byte counter and retained summary buffer.
     */
    clear(): void;
    /**
     * @private
     * @ru Сохраняет запись метрики в FIFO-историю на основе Map.
     * @en Persists a metric in the Map-based FIFO history.
     * @param metrics - Record to retain; a full history reuses its oldest internal entry.
     */
    private storeMetrics;
    /**
     * @ru Удаляет aliases только если они всё ещё указывают на удаляемую запись.
     * @en Removes aliases only when they still point to the removed entry.
     * @param entry - Expired or evicted entry.
     * @param replacement - Replacement record whose aliases will be overwritten synchronously.
     */
    private removeAliases;
    /**
     * @private
     * @ru Вычисляет точный процентиль выборкой порядковых статистик на месте.
     * @en Calculates an exact percentile using in-place order-statistic selection.
     * @param sorted - Mutable scratch array; need not be sorted. Non-finite values use numeric sort.
     * @param p - Percentile from 0 to 100; internal callers supply a valid value.
     * @returns Zero for empty input, the selected value for an integral rank, or rounded interpolation.
     */
    private percentile;
    /**
     * @ru Размещает порядковую статистику на нужном индексе, меняя массив на месте.
     * При исчерпании бюджета разбиений использует числовую сортировку.
     * @en Places the order statistic at its index by mutating the array in place.
     * Falls back to numeric sorting when the partition budget is exhausted.
     * @param values - Finite numeric scratch values; ordering is not preserved.
     * @param rank - Zero-based order-statistic index within the array.
     */
    private select;
}
//# sourceMappingURL=MetricsManager.d.ts.map