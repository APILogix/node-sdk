"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var pulse_metric_reader_exports = {};
__export(pulse_metric_reader_exports, {
  LynkTraceMetricReader: () => LynkTraceMetricReader,
  extractLabels: () => extractLabels
});
module.exports = __toCommonJS(pulse_metric_reader_exports);
var import_sdk_metrics = require("@opentelemetry/sdk-metrics");
var import_event_pipeline = require("../core/event-pipeline.js");
var import_logger = require("../utils/logger.js");
var import_resource_context = require("../utils/resource-context.js");
var import_time = require("../utils/time.js");
var import_uuid = require("../utils/uuid.js");
class LynkTraceMetricReader extends import_sdk_metrics.MetricReader {
  totalCollected = 0;
  totalDropped = 0;
  omitResource;
  constructor(options = {}) {
    super({
      aggregationTemporalitySelector: () => import_sdk_metrics.AggregationTemporality.DELTA
    });
    this.omitResource = options.omitResource === true;
  }
  async onForceFlush() {
    await this.collectAndExport();
  }
  async onShutdown() {
    await this.collectAndExport();
  }
  /**
   * Collect metrics from the SDK and export through the event pipeline.
   */
  async collectAndExport(internalTelemetry = false) {
    try {
      const result = await this.collect();
      if (!result) return;
      const rawResource = this.omitResource ? void 0 : result.resourceMetrics.resource?.attributes;
      const metricResource = rawResource ? (0, import_resource_context.sanitizeResourceAttributes)(rawResource) : void 0;
      const logger = (0, import_logger.getLogger)();
      let exportedCount = 0;
      for (const scopeMetrics of result.resourceMetrics.scopeMetrics) {
        for (const metric of scopeMetrics.metrics) {
          const dataPoints = this.processMetricData(metric, metricResource);
          for (const dp of dataPoints) {
            const event = this.dataPointToEvent(dp);
            if (event) {
              (0, import_event_pipeline.processEvent)(internalTelemetry ? { ...event, __lynktraceInternal: true, __pulseInternal: true } : event);
              exportedCount++;
            }
          }
        }
      }
      this.totalCollected += exportedCount;
      logger.debug("OTel metrics exported", {
        count: exportedCount,
        totalCollected: this.totalCollected
      });
    } catch (err) {
      (0, import_logger.getLogger)().error("OTel metric collection failed", { error: err });
    }
  }
  processMetricData(metricData, resource) {
    const points = [];
    const unit = metricData.descriptor.unit;
    const temporality = metricData.aggregationTemporality === import_sdk_metrics.AggregationTemporality.DELTA ? "delta" : "cumulative";
    if (metricData.dataPointType === import_sdk_metrics.DataPointType.EXPONENTIAL_HISTOGRAM) {
      for (const dataPoint of metricData.dataPoints) {
        const value = dataPoint.value;
        if (!value) continue;
        const labels = extractLabels(dataPoint.attributes);
        const expValue = value;
        const positive = expValue["positive"];
        const negative = expValue["negative"];
        const negativeCounts = negative?.bucketCounts;
        const buckets = {
          scale: expValue["scale"] ?? 0,
          offset: positive?.offset ?? 0,
          positiveCounts: positive?.bucketCounts ?? [],
          zeroCount: expValue["zeroCount"] ?? 0
        };
        if (negativeCounts) {
          buckets.negativeCounts = negativeCounts;
          buckets.negativeOffset = negative?.offset ?? 0;
        }
        if (typeof expValue["zeroThreshold"] === "number") buckets.zeroThreshold = expValue["zeroThreshold"];
        points.push({
          name: metricData.descriptor.name,
          metricType: "histogram",
          unit,
          labels,
          timestamp: (0, import_time.epochMs)(),
          temporality,
          resource,
          count: value.count ?? 0,
          sum: value.sum ?? 0,
          min: value.min ?? 0,
          max: value.max ?? 0,
          avg: value.count ? (value.sum ?? 0) / value.count : 0,
          buckets
        });
      }
    }
    if (metricData.dataPointType === import_sdk_metrics.DataPointType.HISTOGRAM) {
      for (const dataPoint of metricData.dataPoints) {
        const value = dataPoint.value;
        if (!value) continue;
        const labels = extractLabels(dataPoint.attributes);
        const histValue = value;
        const buckets = histValue.buckets ? {
          scale: 0,
          offset: 0,
          positiveCounts: histValue.buckets.counts,
          zeroCount: 0,
          boundaries: histValue.buckets.boundaries
        } : void 0;
        points.push({
          name: metricData.descriptor.name,
          metricType: "histogram",
          unit,
          labels,
          timestamp: (0, import_time.epochMs)(),
          temporality,
          resource,
          count: value.count ?? 0,
          sum: value.sum ?? 0,
          min: value.min ?? 0,
          max: value.max ?? 0,
          avg: value.count ? (value.sum ?? 0) / value.count : 0,
          buckets
        });
      }
    }
    if (metricData.dataPointType === import_sdk_metrics.DataPointType.SUM) {
      const isMonotonic = metricData.isMonotonic ?? true;
      for (const dataPoint of metricData.dataPoints) {
        const value = typeof dataPoint.value === "number" ? dataPoint.value : 0;
        const labels = extractLabels(dataPoint.attributes);
        points.push({
          name: metricData.descriptor.name,
          metricType: isMonotonic ? "counter" : "gauge",
          unit,
          labels,
          timestamp: (0, import_time.epochMs)(),
          temporality,
          isMonotonic,
          resource,
          count: 1,
          sum: value,
          min: value,
          max: value,
          avg: value
        });
      }
    }
    if (metricData.dataPointType === import_sdk_metrics.DataPointType.GAUGE) {
      for (const dataPoint of metricData.dataPoints) {
        const value = typeof dataPoint.value === "number" ? dataPoint.value : 0;
        const labels = extractLabels(dataPoint.attributes);
        points.push({
          name: metricData.descriptor.name,
          metricType: "gauge",
          unit,
          labels,
          timestamp: (0, import_time.epochMs)(),
          temporality,
          resource,
          count: 1,
          sum: value,
          min: value,
          max: value,
          avg: value
        });
      }
    }
    return points;
  }
  dataPointToEvent(point) {
    const event = {
      type: "metric",
      eventId: (0, import_uuid.generateId)(),
      metricName: point.name,
      metricType: point.metricType,
      value: point.avg,
      unit: point.unit || (point.metricType === "histogram" ? "ms" : "1"),
      timestamp: point.timestamp,
      tags: point.labels,
      temporality: point.temporality,
      isMonotonic: point.isMonotonic,
      ...point.resource ? { resource: point.resource } : {},
      count: point.count,
      sum: point.sum,
      min: point.min,
      max: point.max,
      avg: point.avg,
      rate: 0
    };
    if (point.buckets) {
      event["buckets"] = point.buckets;
    }
    return event;
  }
  getStats() {
    return { totalCollected: this.totalCollected, totalDropped: this.totalDropped };
  }
}
function extractLabels(attributes) {
  const labels = {};
  if (!attributes) return labels;
  for (const [key, val] of Object.entries(attributes)) {
    if (typeof val === "string") labels[key] = val;
    else if (typeof val === "number") labels[key] = String(val);
    else if (typeof val === "boolean") labels[key] = String(val);
  }
  return labels;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  LynkTraceMetricReader,
  extractLabels
});
