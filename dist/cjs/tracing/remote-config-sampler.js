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
var remote_config_sampler_exports = {};
__export(remote_config_sampler_exports, {
  LocalRecordSampler: () => LocalRecordSampler,
  PressureAwareSampledSampler: () => PressureAwareSampledSampler,
  RemoteConfigSampler: () => RemoteConfigSampler
});
module.exports = __toCommonJS(remote_config_sampler_exports);
var import_sdk_trace_base = require("@opentelemetry/sdk-trace-base");
var import_sampling_engine = require("../core/sampling-engine.js");
var import_load_shedder = require("../transport/load-shedder.js");
class RemoteConfigSampler {
  constructor(recordUnsampled = true) {
    this.recordUnsampled = recordUnsampled;
  }
  recordUnsampled;
  shouldSample(_context, traceId, _spanName, _spanKind, attributes, _links) {
    if (import_load_shedder.loadShedder.shouldShedEarlySpan(traceId)) return { decision: import_sdk_trace_base.SamplingDecision.NOT_RECORD };
    const samplingEngine = import_sampling_engine.SamplingEngine.getInstance();
    if (!samplingEngine) {
      return { decision: this.recordUnsampled ? import_sdk_trace_base.SamplingDecision.RECORD : import_sdk_trace_base.SamplingDecision.NOT_RECORD };
    }
    const httpUrl = attributes["url.full"] ?? attributes["http.url"];
    const httpTarget = attributes["url.path"] ?? attributes["http.target"];
    const httpRoute = attributes["http.route"];
    const url = httpRoute ?? httpTarget ?? httpUrl ?? "";
    const decision = samplingEngine.shouldSampleTrace(traceId, url || void 0);
    return decision.sampled ? { decision: import_sdk_trace_base.SamplingDecision.RECORD_AND_SAMPLED } : { decision: this.recordUnsampled ? import_sdk_trace_base.SamplingDecision.RECORD : import_sdk_trace_base.SamplingDecision.NOT_RECORD };
  }
  toString() {
    return "RemoteConfigSampler";
  }
}
class LocalRecordSampler {
  shouldSample(_context, traceId, _spanName, _spanKind, _attributes, _links) {
    return { decision: import_load_shedder.loadShedder.shouldShedEarlySpan(traceId) ? import_sdk_trace_base.SamplingDecision.NOT_RECORD : import_sdk_trace_base.SamplingDecision.RECORD };
  }
  toString() {
    return "LocalRecordSampler";
  }
}
class PressureAwareSampledSampler {
  shouldSample(_context, traceId) {
    return { decision: import_load_shedder.loadShedder.shouldShedEarlySpan(traceId) ? import_sdk_trace_base.SamplingDecision.NOT_RECORD : import_sdk_trace_base.SamplingDecision.RECORD_AND_SAMPLED };
  }
  toString() {
    return "PressureAwareSampledSampler";
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  LocalRecordSampler,
  PressureAwareSampledSampler,
  RemoteConfigSampler
});
