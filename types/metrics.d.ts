import type { IHyperCore, RequestContext, RequestMetrics, SendRequest, UniversalResponse } from "@hyperttp/types";
import type { MetricsManager } from "../utils/MetricsManager.js";
/**
 * @ru Скалярное значение метки запроса.
 * @en Scalar request label value.
 */
export type MetricLabelValue = string | number | boolean;
/**
 * @ru Метки запроса; пользовательские значения сохраняются без очистки секретов.
 * @en Request labels; custom values are stored without secret redaction.
 */
export type RequestMetricLabels = Readonly<Record<string, MetricLabelValue>>;
/**
 * @ru Классификация успешного или неуспешного исхода запроса.
 * @en Request success or failure classification.
 */
export type MetricOutcome = "success" | "failure";
/**
 * @ru Числовой HTTP-статус или строковый статус произвольного протокола.
 * @en Numeric HTTP status or a string status for a custom protocol.
 */
export type MetricStatus = string | number;
/**
 * @ru Контекст, передаваемый extractors при завершении запроса.
 * @en Context passed to extractors when a request completes.
 */
export interface MetricsExtractionContext {
    /**
     * @ru Наблюдаемый запрос.
     * @en Observed request.
     */
    request: SendRequest;
    /**
     * @ru Общий контекст запроса.
     * @en Shared request context.
     */
    requestContext: RequestContext;
    /**
     * @ru Ответ или null при ошибке.
     * @en Response, or null on failure.
     */
    response: UniversalResponse | null;
    /**
     * @ru Ошибка или null при обработке ответа.
     * @en Error, or null on a response path.
     */
    error: unknown;
}
/**
 * @ru Переопределения извлечения метрик; пользователь сам удаляет credentials и секреты.
 * Заданный extractor не заменяется стандартным, даже если вернул undefined.
 * @en Metric extraction overrides; custom extractors must redact credentials and secrets.
 * A supplied extractor never falls back to the default, even when it returns undefined.
 * @remarks Undefined byte counts become zero; undefined cached becomes false.
 * Thrown errors cause the plugin to skip the record without failing the request.
 */
export interface MetricsExtractors {
    /**
     * @ru Ключ группировки, сохраняемый без очистки и кэширования.
     * @en Grouping key stored without sanitization or memoization.
     */
    operationKey?: (context: MetricsExtractionContext) => string | undefined;
    /**
     * @ru Метки запроса, сохраняемые по ссылке без очистки.
     * @en Request labels retained by reference without sanitization.
     */
    requestLabels?: (context: MetricsExtractionContext) => RequestMetricLabels | undefined;
    /**
     * @ru Успешность запроса.
     * @en Request success classification.
     */
    outcome?: (context: MetricsExtractionContext) => MetricOutcome | undefined;
    /**
     * @ru Статус протокола; числовой также заполняет statusCode.
     * @en Protocol status; numeric values also populate statusCode.
     */
    status?: (context: MetricsExtractionContext) => MetricStatus | undefined;
    /**
     * @ru Отправленные байты; отрицательные значения ограничиваются нулём.
     * @en Sent bytes; negative values are clamped to zero.
     */
    bytesSent?: (context: MetricsExtractionContext) => number | undefined;
    /**
     * @ru Полученные байты; отрицательные значения ограничиваются нулём.
     * @en Received bytes; negative values are clamped to zero.
     */
    bytesReceived?: (context: MetricsExtractionContext) => number | undefined;
    /**
     * @ru Признак ответа из кэша.
     * @en Whether the response came from cache.
     */
    cached?: (context: MetricsExtractionContext) => boolean | undefined;
}
declare module "@hyperttp/types" {
    interface RequestMetrics {
        /**
         * @ru Протокол наблюдаемого запроса.
         * @en Observed request protocol.
         */
        protocol?: string;
        /**
         * @ru Ключ группировки операции; стандартный REST-ключ содержит метод и очищенный URL.
         * @en Operation grouping key; the default REST key contains the method and sanitized URL.
         */
        operationKey?: string;
        /**
         * @ru Метки запроса; пользовательский объект сохраняется без клонирования.
         * @en Request labels; custom label objects are retained without cloning.
         */
        requestLabels?: RequestMetricLabels;
        /**
         * @ru Явная классификация исхода, приоритетная при расчёте сводки.
         * @en Explicit outcome classification, taking precedence in summary calculations.
         */
        outcome?: MetricOutcome;
        /**
         * @ru Статус протокола; числовое значение также записывается в statusCode.
         * @en Protocol status; a numeric value is also recorded as statusCode.
         */
        status?: MetricStatus;
    }
}
/**
 * @ru Метрика с необязательными протокол-независимыми полями; REST-поля сохранены.
 * @en Metric with optional protocol-neutral fields; legacy REST fields remain available.
 */
export type CollectedRequestMetrics = RequestMetrics;
/**
 * @ru Настройки истории и извлечения метрик; параметры circuit breaker сохранены для совместимости.
 * @en History and extraction options; circuit-breaker settings are retained for compatibility.
 * @remarks This plugin collects telemetry only; it does not enforce circuit-breaker policies.
 */
export interface MetricsOptions {
    /**
     * @ru Включить сбор метрик
     * @en Enable metrics collection
     */
    enabled?: boolean;
    /**
     * @ru Переопределения извлечения метрик для произвольного протокола.
     * @en Protocol-specific metric extraction overrides.
     */
    extractors?: MetricsExtractors;
    /**
     * @ru Максимальное количество записей в истории.
     * @en Maximum number of entries in history.
     * @defaultValue 1000
     */
    maxHistory?: number;
    /**
     * @ru Время хранения метрик в миллисекундах.
     * @en Time to keep metrics in milliseconds.
     * @defaultValue 3600000
     */
    ttl?: number;
    /**
     * @ru Совместимость: глубина области circuit breaker; текущим плагином не используется.
     * @en Compatibility: circuit-breaker scope depth; unused by the current plugin.
     */
    scopeDepth?: number;
    /**
     * @ru Совместимость: порог оценки отказов; текущим плагином не используется.
     * @en Compatibility: failure-score threshold; unused by the current plugin.
     */
    failureThreshold?: number;
    /**
     * @ru Совместимость: время охлаждения в миллисекундах; текущим плагином не используется.
     * @en Compatibility: cooldown in milliseconds; unused by the current plugin.
     */
    resetTimeout?: number;
    /**
     * @ru Совместимость: порог медленного запроса в миллисекундах; не используется.
     * @en Compatibility: slow-request threshold in milliseconds; unused by the current plugin.
     */
    slowRequestMs?: number;
    /**
     * @ru Параметр совместимости; текущий плагин не реализует circuit breaker.
     * @en Compatibility option; the current plugin does not implement a circuit breaker.
     */
    skipCircuitBreaker?: boolean;
    /**
     * @ru Совместимость: веса классов отказов; текущим плагином не используются.
     * @en Compatibility: failure-class weights; unused by the current plugin.
     */
    weights?: {
        /** @ru Вес timeout-отказа. @en Timeout failure weight. */
        timeout?: number;
        /** @ru Вес server-error отказа. @en Server-error failure weight. */
        serverError?: number;
        /** @ru Вес rate-limit отказа. @en Rate-limit failure weight. */
        rateLimit?: number;
        /** @ru Вес медленного запроса. @en Slow-request failure weight. */
        slowRequest?: number;
        /** @ru Вес прочего отказа. @en Other failure weight. */
        other?: number;
    };
}
/**
 * @ru Названия состояний circuit breaker для совместимости; плагин ими не управляет.
 * @en Compatibility circuit-breaker state names; the plugin does not manage these states.
 */
export type CircuitStateName = "CLOSED" | "OPEN" | "HALF_OPEN";
/**
 * @ru Структура состояния circuit breaker для совместимости; плагин её не создаёт.
 * @en Compatibility circuit-breaker state shape; the plugin does not create it.
 */
export type CircuitState = {
    /** @ru Текущее состояние. @en Current state. */
    state: CircuitStateName;
    /** @ru Накопленная оценка отказов. @en Accumulated failure score. */
    failureScore: number;
    /** @ru Число последовательных отказов. @en Number of consecutive failures. */
    consecutiveFailures: number;
    /** @ru Unix-время последнего отказа. @en Unix time of the latest failure. */
    lastFailureTime: number;
    /** @ru Unix-время последней смены состояния. @en Unix time of the latest state transition. */
    lastTransitionTime: number;
    /** @ru Признак выполняющегося probe. @en Whether a probe is in flight. */
    probeInFlight: boolean;
};
/**
 * @ru Снимок памяти процесса в байтах; плагин не выполняет его сбор автоматически.
 * @en Process memory snapshot in bytes; the plugin does not collect it automatically.
 */
export interface MemoryUsageSnapshot {
    /** @ru Размер resident set в байтах. @en Resident-set size in bytes. */
    rss: number;
    /** @ru Всего выделено heap в байтах. @en Total allocated heap in bytes. */
    heapTotal: number;
    /** @ru Использовано heap в байтах. @en Used heap in bytes. */
    heapUsed: number;
    /** @ru Внешняя память в байтах. @en External memory in bytes. */
    external: number;
    /** @ru Память ArrayBuffer в байтах. @en ArrayBuffer memory in bytes. */
    arrayBuffers: number;
}
/**
 * @ru Совместимый формат профиля запроса; плагин не собирает CPU и память автоматически.
 * @en Compatibility request profile shape; the plugin does not collect CPU or memory automatically.
 */
export interface RequestPerformanceProfile {
    /**
     * @ru Начало запроса в миллисекундах Unix-времени.
     * @en Request start in milliseconds since the Unix epoch.
     */
    wallClockStart: number;
    /**
     * @ru Завершение запроса в миллисекундах Unix-времени.
     * @en Request completion in milliseconds since the Unix epoch.
     */
    wallClockEnd: number;
    /**
     * @ru Длительность запроса в миллисекундах.
     * @en Request duration in milliseconds.
     */
    durationMs: number;
    /**
     * @ru CPU-время в миллисекундах и процент загрузки по методике источника профиля.
     * @en CPU time in milliseconds and utilization percentage as defined by the profile producer.
     */
    cpu: {
        userMs: number;
        systemMs: number;
        totalMs: number;
        percent: number;
    };
    /**
     * @ru Снимки памяти до и после запроса и их разность в байтах.
     * @en Memory snapshots before and after the request and their difference in bytes.
     */
    memory: {
        before: MemoryUsageSnapshot;
        after: MemoryUsageSnapshot;
        delta: MemoryUsageSnapshot;
    };
}
/**
 * @ru Метаданные повторов и длительности этапов, читаемые сборщиком метрик.
 * @en Retry and stage-duration metadata read by the metrics collector.
 */
export interface MetaWithTimings {
    /**
     * @ru Количество повторных попыток запроса.
     * @en Number of request retries.
     */
    retryCount?: number;
    /**
     * @ru Длительности этапов в миллисекундах; стандартная сводка учитывает serializationMs и networkMs.
     * @en Stage durations in milliseconds; the default summary uses serializationMs and networkMs.
     */
    timings?: {
        serializationMs?: number;
        networkMs?: number;
        [key: string]: number | undefined;
    };
}
/**
 * @ru Совместимая форма признака кэша; стандартный extractor читает его из metadata.
 * @en Compatibility cache-flag shape; the default extractor reads it from metadata.
 */
export interface ResponseWithCacheFlags {
    /**
     * @ru Признак ответа из кэша.
     * @en Whether the response came from cache.
     */
    fromCache?: boolean;
}
/**
 * @ru Ядро с обязательными методами чтения истории и сводки после установки плагина.
 * @en Core with required history and summary methods after plugin setup.
 */
export type MetricsCoreExtension = IHyperCore & {
    /**
     * @ru Возвращает новый массив актуальных метрик в порядке записи.
     * @en Returns a new array of non-expired metrics in insertion order.
     */
    getAllMetrics: () => RequestMetrics[];
    /**
     * @ru Возвращает сводку актуальной истории или null, если история пуста.
     * @en Returns a summary of non-expired history, or null when history is empty.
     */
    getMetricsSummary: () => ReturnType<MetricsManager["getSummary"]>;
};
//# sourceMappingURL=metrics.d.ts.map