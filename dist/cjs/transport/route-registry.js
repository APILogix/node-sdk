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
var route_registry_exports = {};
__export(route_registry_exports, {
  RouteRegistry: () => RouteRegistry,
  TransportConfigurationError: () => TransportConfigurationError
});
module.exports = __toCommonJS(route_registry_exports);
class TransportConfigurationError extends Error {
  constructor(message, context = {}) {
    super(message);
    this.context = context;
    this.name = "TransportConfigurationError";
  }
  context;
  code = "TRANSPORT_CONFIGURATION_ERROR";
}
const EVENT_TYPE_TO_ROUTE = Object.freeze({
  error: "errors",
  message: "events",
  event: "events",
  span: "spans",
  trace: "traces",
  request: "requests",
  metric: "metrics",
  log: "logs",
  profile: "profiles",
  cron_checkin: "crons"
});
class RouteRegistry {
  definitions;
  constructor(config) {
    this.definitions = Object.freeze({
      errors: createDefinition("errors", config),
      events: createDefinition("events", config),
      traces: createDefinition("traces", config),
      spans: createDefinition("spans", config),
      metrics: createDefinition("metrics", config),
      logs: createDefinition("logs", config),
      profiles: createDefinition("profiles", config),
      crons: createDefinition("crons", config),
      requests: createDefinition("requests", config)
    });
  }
  isCanonicalType(type) {
    return Object.prototype.hasOwnProperty.call(EVENT_TYPE_TO_ROUTE, type);
  }
  resolve(event) {
    const eventType = event && typeof event === "object" && typeof event.type === "string" ? event.type : "message";
    const route = EVENT_TYPE_TO_ROUTE[eventType] ?? "events";
    return this.definitions[route];
  }
  get(route) {
    return this.definitions[route];
  }
  getRoutes() {
    return this.routes();
  }
  routes() {
    return ["errors", "events", "traces", "spans", "metrics", "logs", "profiles", "crons", "requests"];
  }
}
function createDefinition(route, config) {
  return {
    route,
    method: "POST",
    contentType: "application/json",
    url: config.routes[route].url,
    ...config.routes[route].fallbackUrl ? { fallbackUrl: config.routes[route].fallbackUrl } : {}
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  RouteRegistry,
  TransportConfigurationError
});
