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
  RemoteConfigSampler: () => RemoteConfigSampler
});
module.exports = __toCommonJS(remote_config_sampler_exports);
var import_sdk_trace_base = require("@opentelemetry/sdk-trace-base");
var import_sampling_engine = require("../core/sampling-engine.js");
class RemoteConfigSampler {
  shouldSample(_context, traceId, _spanName, _spanKind, attributes, _links) {
    const samplingEngine = import_sampling_engine.SamplingEngine.getInstance();
    if (!samplingEngine) {
      return { decision: import_sdk_trace_base.SamplingDecision.RECORD };
    }
    const httpUrl = attributes["http.url"];
    const httpTarget = attributes["http.target"];
    const httpRoute = attributes["http.route"];
    const url = httpRoute ?? httpTarget ?? httpUrl ?? "";
    const decision = samplingEngine.shouldSampleTrace(traceId, url || void 0);
    return decision.sampled ? { decision: import_sdk_trace_base.SamplingDecision.RECORD_AND_SAMPLED } : { decision: import_sdk_trace_base.SamplingDecision.RECORD };
  }
  toString() {
    return "RemoteConfigSampler";
  }
}
class LocalRecordSampler {
  shouldSample(_context, _traceId, _spanName, _spanKind, _attributes, _links) {
    return { decision: import_sdk_trace_base.SamplingDecision.RECORD };
  }
  toString() {
    return "LocalRecordSampler";
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  LocalRecordSampler,
  RemoteConfigSampler
});
