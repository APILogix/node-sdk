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
var graphql_exports = {};
__export(graphql_exports, {
  OTelGraphQLInstrumentation: () => import_instrumentation_graphql.GraphQLInstrumentation,
  createGraphQLInstrumentation: () => createGraphQLInstrumentation,
  default: () => graphql_default
});
module.exports = __toCommonJS(graphql_exports);
var import_instrumentation_graphql = require("@opentelemetry/instrumentation-graphql");
function createGraphQLInstrumentation(config, mergedOptions) {
  const enabled = typeof config === "object" ? config.enabled : config;
  if (!enabled) {
    return null;
  }
  const captureResolvers = typeof config === "object" ? config.captureResolvers ?? true : true;
  const instrumentationOptions = {
    ignoreResolveSpans: !captureResolvers
  };
  const depth = mergedOptions?.depthLimit ?? mergedOptions?.maxDepth;
  if (depth !== void 0) {
    instrumentationOptions.depth = depth;
  }
  return new import_instrumentation_graphql.GraphQLInstrumentation(instrumentationOptions);
}
var graphql_default = createGraphQLInstrumentation;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  OTelGraphQLInstrumentation,
  createGraphQLInstrumentation
});
