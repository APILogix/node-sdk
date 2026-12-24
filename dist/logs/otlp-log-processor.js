import { ExportResultCode } from '@opentelemetry/core';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchLogRecordProcessor, LoggerProvider } from '@opentelemetry/sdk-logs';
import { ConfigManager } from '../core/config-manager.js';
import { EntitlementGate } from '../core/entitlement-gate.js';
import { runtimeModules } from '../core/runtime-modules.js';
import { SamplingEngine } from '../core/sampling-engine.js';
import { SecurityScrubber } from '../processors/security-scrubber.js';
import { SDK_NAME, SDK_VERSION } from '../constants/version.js';
import { getLogger } from '../utils/logger.js';
export function createOtlpLogPipeline(options, resourceAttributes) {
    const exporter = new OTLPLogExporter({
        url: options.url,
        ...(options.headers ? { headers: { ...options.headers } } : {}),
        timeoutMillis: 5000,
        concurrencyLimit: 2,
    });
    const cachedResources = new WeakMap();
    const processor = new BatchLogRecordProcessor({
        exporter: {
            export(records, callback) {
                const config = ConfigManager.getCurrent()?.getConfigOrNull();
                const policy = SecurityScrubber.getInstance();
                if (!config ||
                    !policy ||
                    config.killswitches.disableSDK ||
                    config.killswitches.disableLogs ||
                    !config.features.logging ||
                    !EntitlementGate.isAllowed('logging')) {
                    callback({ code: ExportResultCode.SUCCESS });
                    return;
                }
                const sampling = SamplingEngine.getInstance();
                const safe = [];
                for (const record of records) {
                    const sampleKey = (typeof record.attributes['event.id'] === 'string' && record.attributes['event.id']) ||
                        `${record.severityText ?? 'info'}:${typeof record.body === 'string' ? record.body : ''}`;
                    if (sampling && !sampling.shouldSampleLog(sampleKey).sampled)
                        continue;
                    try {
                        let cached = cachedResources.get(record.resource);
                        if (!cached || cached.config !== config || cached.policy !== policy || cached.revision !== policy.policyRevision) {
                            const attrs = policy.scrubValue(record.resource.attributes);
                            cached = { config, policy, revision: policy.policyRevision, resource: resourceFromAttributes(attrs) };
                            cachedResources.set(record.resource, cached);
                        }
                        const scrubbedBody = typeof record.body === 'string'
                            ? policy.scrubString(record.body)
                            : record.body !== undefined
                                ? policy.scrubValue(record.body)
                                : undefined;
                        const scrubbedAttrs = policy.scrubValue(record.attributes);
                        safe.push({
                            hrTime: record.hrTime,
                            hrTimeObserved: record.hrTimeObserved,
                            ...(record.spanContext ? { spanContext: record.spanContext } : {}),
                            ...(record.severityText !== undefined ? { severityText: record.severityText } : {}),
                            ...(record.severityNumber !== undefined ? { severityNumber: record.severityNumber } : {}),
                            ...(scrubbedBody !== undefined ? { body: scrubbedBody } : {}),
                            ...(record.eventName !== undefined ? { eventName: record.eventName } : {}),
                            resource: cached.resource,
                            instrumentationScope: record.instrumentationScope,
                            attributes: scrubbedAttrs,
                            droppedAttributesCount: record.droppedAttributesCount,
                        });
                    }
                    catch {
                        /* discard if active privacy policy cannot be applied */
                    }
                }
                if (safe.length > 0)
                    exporter.export(safe, callback);
                else
                    callback({ code: ExportResultCode.SUCCESS });
            },
            shutdown: () => exporter.shutdown(),
            forceFlush: () => exporter.forceFlush(),
        },
        maxQueueSize: 512,
        maxExportBatchSize: 128,
        scheduledDelayMillis: 1000,
        exportTimeoutMillis: 5000,
    });
    const provider = new LoggerProvider({
        resource: resourceFromAttributes({ ...resourceAttributes }),
        processors: [processor],
    });
    const logger = provider.getLogger(SDK_NAME, SDK_VERSION);
    const pipeline = {
        emit(event) {
            try {
                const policy = SecurityScrubber.getInstance();
                const attributes = {};
                if (event.attributes)
                    Object.assign(attributes, event.attributes);
                if (event.eventId)
                    attributes['event.id'] = event.eventId;
                if (event.logger)
                    attributes['log.logger'] = event.logger;
                if (event.requestId)
                    attributes['http.request.id'] = event.requestId;
                if (event.traceId)
                    attributes['trace.id'] = event.traceId;
                if (event.spanId)
                    attributes['span.id'] = event.spanId;
                if (event.args && event.args.length > 0) {
                    attributes['log.args'] = JSON.stringify(policy ? policy.scrubValue(event.args) : event.args);
                }
                const body = policy ? policy.scrubString(event.message) : event.message;
                logger.emit({
                    timestamp: event.timestamp,
                    severityNumber: event.severityNumber,
                    severityText: event.level,
                    body,
                    attributes,
                });
            }
            catch (error) {
                getLogger().debug('OTLP log discarded during sanitization', { error: String(error) });
            }
        },
        forceFlush: () => provider.forceFlush(),
        async shutdown() {
            try {
                await provider.shutdown();
            }
            finally {
                if (runtimeModules.otlpLogs === handle)
                    delete runtimeModules.otlpLogs;
            }
        },
    };
    const handle = {
        flush: () => pipeline.forceFlush(),
        shutdown: () => pipeline.shutdown(),
    };
    runtimeModules.otlpLogs = handle;
    return pipeline;
}
