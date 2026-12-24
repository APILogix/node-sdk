import { ExportResultCode } from '@opentelemetry/core';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { PeriodicExportingMetricReader } from '@opentelemetry/sdk-metrics';
import { ConfigManager } from '../core/config-manager.js';
import { EntitlementGate } from '../core/entitlement-gate.js';
import { SamplingEngine } from '../core/sampling-engine.js';
import { SecurityScrubber } from '../processors/security-scrubber.js';
import { LEGACY_TO_STABLE_ATTRIBUTE } from '../tracing/semantic-attributes.js';
export function createOtlpMetricReader(options) {
    const exporter = new OTLPMetricExporter({ url: options.url,
        ...(options.headers ? { headers: { ...options.headers } } : {}), timeoutMillis: 5000,
    });
    return new PeriodicExportingMetricReader({
        exportIntervalMillis: 10_000, exportTimeoutMillis: 5000,
        exporter: {
            selectAggregationTemporality: type => exporter.selectAggregationTemporality(type),
            selectAggregation: type => exporter.selectAggregation(type),
            forceFlush: () => exporter.forceFlush(),
            shutdown: () => exporter.shutdown(),
            export(data, callback) {
                const config = ConfigManager.getCurrent()?.getConfigOrNull();
                const policy = SecurityScrubber.getInstance();
                if (!config || !policy || !config.features.metrics || config.killswitches.disableSDK ||
                    config.killswitches.disableMetrics || !EntitlementGate.isAllowed('metrics')) {
                    callback({ code: ExportResultCode.SUCCESS });
                    return;
                }
                const sampling = SamplingEngine.getInstance();
                const scrub = (values) => {
                    const scrubbed = policy.scrubValue(values);
                    for (const key in scrubbed) {
                        const stable = LEGACY_TO_STABLE_ATTRIBUTE[key];
                        if (stable && scrubbed[stable] === undefined)
                            scrubbed[stable] = scrubbed[key];
                    }
                    return scrubbed;
                };
                const scopeMetrics = data.scopeMetrics.flatMap(({ scope, metrics }) => {
                    const allowed = metrics.filter(metric => sampling?.shouldSampleMetric(metric.descriptor.name).sampled ?? false)
                        .map(metric => ({ ...metric, dataPoints: metric.dataPoints.map(point => ({
                            ...point, attributes: scrub(point.attributes),
                        })) }));
                    return allowed.length ? [{ scope, metrics: allowed }] : [];
                });
                if (!scopeMetrics.length) {
                    callback({ code: ExportResultCode.SUCCESS });
                    return;
                }
                exporter.export({ resource: resourceFromAttributes(scrub(data.resource.attributes)), scopeMetrics }, callback);
            },
        },
    });
}
