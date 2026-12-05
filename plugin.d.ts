import type { HyperPlugin } from "@hyperttp/types";
import type { MetricsOptions } from "./types/metrics.js";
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
 * @ru Создаёт плагин сбора метрик с ограниченной FIFO-историей и ленивым TTL.
 * При наличии onSettled записывает окончательный исход, иначе использует response/error hooks.
 * Setup и resetMetrics очищают кэши URL и ключа операции размером в одну запись каждый.
 * @en Creates a metrics plugin with bounded FIFO history and lazy TTL expiration.
 * Uses onSettled for the final outcome when available, otherwise response/error hooks.
 * Setup and resetMetrics clear the URL and operation-key caches, each limited to one entry.
 * @param options - Overrides for client metrics configuration; custom extractors must redact secrets.
 * @returns A plugin exposing history, summary and reset methods on the core during setup.
 */
export declare function withMetrics(options?: Partial<MetricsOptions>): HyperPlugin;
//# sourceMappingURL=plugin.d.ts.map