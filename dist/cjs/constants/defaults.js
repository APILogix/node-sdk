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
var defaults_exports = {};
__export(defaults_exports, {
  BACKEND_BASE_URL: () => BACKEND_BASE_URL,
  DEFAULT_API_BASE_URL: () => DEFAULT_API_BASE_URL,
  DEFAULT_CRONS: () => DEFAULT_CRONS,
  DEFAULT_ENTITLEMENTS: () => DEFAULT_ENTITLEMENTS,
  DEFAULT_ERRORS: () => DEFAULT_ERRORS,
  DEFAULT_FEATURES: () => DEFAULT_FEATURES,
  DEFAULT_INSTRUMENTATION: () => DEFAULT_INSTRUMENTATION,
  DEFAULT_KILLSWITCHES: () => DEFAULT_KILLSWITCHES,
  DEFAULT_LIMITS: () => DEFAULT_LIMITS,
  DEFAULT_LOGS: () => DEFAULT_LOGS,
  DEFAULT_META: () => DEFAULT_META,
  DEFAULT_METRICS: () => DEFAULT_METRICS,
  DEFAULT_OFFLINE_QUEUE: () => DEFAULT_OFFLINE_QUEUE,
  DEFAULT_PRIVACY: () => DEFAULT_PRIVACY,
  DEFAULT_PROFILING: () => DEFAULT_PROFILING,
  DEFAULT_REMOTE_CONFIG: () => DEFAULT_REMOTE_CONFIG,
  DEFAULT_SAMPLING: () => DEFAULT_SAMPLING,
  DEFAULT_SDK_IDENTITY: () => DEFAULT_SDK_IDENTITY,
  DEFAULT_TRACING: () => DEFAULT_TRACING,
  DEFAULT_TRANSPORT: () => DEFAULT_TRANSPORT,
  DEFAULT_TRANSPORT_ROUTES: () => DEFAULT_TRANSPORT_ROUTES,
  IMMUTABLE_FLOOR_FIELDS: () => IMMUTABLE_FLOOR_FIELDS,
  IMMUTABLE_FLOOR_HEADERS: () => IMMUTABLE_FLOOR_HEADERS,
  PRODUCTION_INGEST_ORIGIN: () => PRODUCTION_INGEST_ORIGIN,
  SAFETY_CEILINGS: () => import_limits.SAFETY_CEILINGS,
  SAFE_CONFIG_DEFAULTS: () => SAFE_CONFIG_DEFAULTS,
  logMissingIngestOriginOnce: () => logMissingIngestOriginOnce,
  resetMissingIngestOriginLog: () => resetMissingIngestOriginLog,
  resolveApiBaseUrl: () => resolveApiBaseUrl
});
module.exports = __toCommonJS(defaults_exports);
var import_limits = require("./limits.js");
const PRODUCTION_INGEST_ORIGIN = "";
const BACKEND_BASE_URL = PRODUCTION_INGEST_ORIGIN;
let missingIngestOriginLogged = false;
function logMissingIngestOriginOnce(logError) {
  if (missingIngestOriginLogged) return;
  missingIngestOriginLogged = true;
  logError("no ingest origin configured; transport disabled");
}
function resetMissingIngestOriginLog() {
  missingIngestOriginLogged = false;
}
function resolveApiBaseUrl() {
  if (typeof process !== "undefined" && process.env) {
    const customUrl = process.env["LYNKTRACE_ENDPOINT"] || process.env["LYNKTRACE_API_URL"] || process.env["LYNKTRACE_BASE_URL"] || process.env["PULSE_ENDPOINT"] || process.env["PULSE_API_URL"] || process.env["PULSE_BASE_URL"] || process.env["SDK_ENDPOINT"] || process.env["API_BASE_URL"] || // Legacy SDK integration tests and deployed applications use this
    // scoped alias. Keep generic BACKEND_URL intentionally unsupported to
    // avoid accidentally routing telemetry through a host application's
    // unrelated backend.
    process.env["SDK_BASE_URL"];
    if (customUrl && typeof customUrl === "string" && customUrl.trim().length > 0) {
      let resolved = customUrl.trim();
      if (resolved.endsWith("/")) resolved = resolved.slice(0, -1);
      resolved = resolved.replace(/\/api$/i, "");
      return resolved;
    }
  }
  return PRODUCTION_INGEST_ORIGIN;
}
const DEFAULT_API_BASE_URL = resolveApiBaseUrl();
const DEFAULT_SDK_IDENTITY = Object.freeze({
  projectId: "default-project",
  service: "default-service",
  environment: "production",
  release: "0.0.0"
});
const DEFAULT_FEATURES = Object.freeze({
  tracing: true,
  requestCapture: true,
  errors: true,
  metrics: true,
  logging: true,
  profiling: false,
  crons: true,
  runtimeMetrics: true,
  eventLoopMonitoring: true,
  gcMonitoring: true,
  adaptiveSampling: true
});
const DEFAULT_SAMPLING = Object.freeze({
  traces: 0.1,
  requests: 0.1,
  spans: 0,
  errors: 1,
  messages: 1,
  profiles: 0,
  metrics: 1,
  logs: 1,
  events: 1,
  crons: 1,
  routes: Object.freeze({}),
  adaptive: true
});
const DEFAULT_TRANSPORT_ROUTES = Object.freeze({
  traces: Object.freeze({ url: `${DEFAULT_API_BASE_URL}/api/v1/traces`, batchSize: 2e3, flushIntervalMs: 5e3, timeoutMs: 5e3, compression: "gzip", priority: "high" }),
  requests: Object.freeze({ url: `${DEFAULT_API_BASE_URL}/api/v1/requests`, batchSize: 2e3, flushIntervalMs: 5e3, timeoutMs: 3e3, compression: "gzip", priority: "high" }),
  spans: Object.freeze({ url: `${DEFAULT_API_BASE_URL}/api/v1/spans`, batchSize: 2e3, flushIntervalMs: 5e3, timeoutMs: 5e3, compression: "gzip", priority: "high" }),
  errors: Object.freeze({ url: `${DEFAULT_API_BASE_URL}/api/v1/errors`, batchSize: 100, flushIntervalMs: 1e3, timeoutMs: 3e3, compression: "gzip", priority: "critical" }),
  metrics: Object.freeze({ url: `${DEFAULT_API_BASE_URL}/api/v1/metrics`, batchSize: 1e3, flushIntervalMs: 1e4, timeoutMs: 5e3, compression: "gzip", priority: "normal" }),
  logs: Object.freeze({ url: `${DEFAULT_API_BASE_URL}/api/v1/logs`, batchSize: 200, flushIntervalMs: 1e4, timeoutMs: 5e3, compression: "gzip", priority: "normal" }),
  profiles: Object.freeze({ url: `${DEFAULT_API_BASE_URL}/api/v1/profiles`, batchSize: 5, flushIntervalMs: 3e4, timeoutMs: 15e3, compression: "gzip", priority: "low" }),
  events: Object.freeze({ url: `${DEFAULT_API_BASE_URL}/api/v1/events`, batchSize: 50, flushIntervalMs: 5e3, timeoutMs: 5e3, compression: "gzip", priority: "normal" }),
  crons: Object.freeze({ url: `${DEFAULT_API_BASE_URL}/api/v1/checkins`, batchSize: 1, flushIntervalMs: 0, timeoutMs: 5e3, compression: "none", priority: "high" })
});
const DEFAULT_TRANSPORT = Object.freeze({
  retry: Object.freeze({ enabled: true, maxRetries: 3, backoff: "exponential", baseDelayMs: 500 }),
  queue: Object.freeze({ overflowStrategy: "drop_oldest", maxSize: 1e4, criticalReserve: 100 }),
  connections: Object.freeze({
    maxTotalConnections: 50,
    maxConnectionsPerRoute: Object.freeze({
      errors: 10,
      events: 10,
      traces: 20,
      spans: 20,
      metrics: 10,
      logs: 10,
      profiles: 5,
      crons: 5,
      requests: 20
    }),
    acquireTimeoutMs: 5e3
  }),
  keepAlive: true,
  routes: DEFAULT_TRANSPORT_ROUTES,
  workerOffloadThresholdBytes: 50 * 1024
});
const DEFAULT_OFFLINE_QUEUE = Object.freeze({
  enabled: false,
  maxFileSizeBytes: 10 * 1024 * 1024,
  maxEvents: 1e4,
  eventTtlMs: 24 * 60 * 60 * 1e3,
  ioTimeoutMs: 5e3,
  flushDebounceMs: 1e3
});
const DEFAULT_PROFILING = Object.freeze({
  enabled: false,
  cpu: true,
  heap: true,
  sampleRate: 1,
  maxDurationMs: 3e4
});
const DEFAULT_ERRORS = Object.freeze({
  captureUnhandledRejections: true,
  captureUncaughtExceptions: true,
  captureConsoleErrors: true,
  stackTraceLimit: 50,
  attachSourceContext: false,
  contextLines: 5,
  maxCachedFiles: 50,
  grouping: Object.freeze({
    enabled: true,
    normalizePaths: true
  })
});
const DEFAULT_TRACING = Object.freeze({
  maxSpansPerTrace: 5e3,
  maxSpanAttributes: 200,
  maxTraceDurationMs: 5 * 60 * 1e3,
  slowQueryThresholdMs: 100,
  propagation: Object.freeze({
    w3c: true,
    baggage: true,
    b3: false
  })
});
const DEFAULT_METRICS = Object.freeze({
  runtimeMetrics: true,
  eventLoopMonitoring: true,
  gcMonitoring: true,
  pushIntervalMs: 1e4,
  cardinalityLimit: 2e3,
  maxDimensionsPerMetric: 10,
  maxSeriesPerMetric: 1e3,
  eventLoopResolutionMs: 20
});
const DEFAULT_LOGS = Object.freeze({
  enabled: true,
  captureConsole: true,
  levels: Object.freeze(["debug", "info", "warning", "warn", "error", "fatal"]),
  maxLogSize: 32 * 1024
});
const DEFAULT_CRONS = Object.freeze({
  enabled: true,
  checkInMarginMs: 6e4,
  timeoutMs: 3e5
});
const DEFAULT_LIMITS = Object.freeze({
  maxSpansPerTrace: 5e3,
  maxSpanAttributes: 200,
  maxAttributeLength: 8192,
  maxPayloadSize: 4194304,
  maxQueueSize: 1e5,
  maxMemoryMb: 256,
  tenantGovernance: Object.freeze({
    enabled: false,
    maxTenantsTracked: 1e3,
    quotaPerWindow: 1e4,
    windowDurationMs: 6e4,
    criticalReserve: 100
  }),
  persistenceGovernance: Object.freeze({
    maxPersistPerMinute: 1e5,
    adaptive: true,
    budgetExceededLogIntervalMs: 6e4
  })
});
const DEFAULT_KILLSWITCHES = Object.freeze({
  disableSDK: false,
  disableTracing: false,
  disableMetrics: false,
  disableTransport: false,
  disableProfiling: false,
  disableErrors: false,
  disableLogs: false
});
const IMMUTABLE_FLOOR_HEADERS = Object.freeze([
  "authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "x-auth-token"
]);
const IMMUTABLE_FLOOR_FIELDS = Object.freeze([
  "password",
  "token",
  "secret",
  "creditcard",
  "ssn",
  "nationalid",
  "apikey",
  "id_token",
  "access_token",
  "refresh_token",
  "client_secret",
  "assertion"
]);
const DEFAULT_PRIVACY = Object.freeze({
  capture: Object.freeze({
    headers: false,
    body: false,
    response: false,
    query: false,
    cookies: false
  }),
  scrubbing: Object.freeze({
    enabled: true,
    headers: Object.freeze(["authorization", "cookie", "set-cookie", "x-api-key", "x-auth-token"]),
    fields: Object.freeze([
      "password",
      "token",
      "secret",
      "creditCard",
      "ssn",
      "nationalId",
      "apiKey",
      "id_token",
      "access_token",
      "refresh_token",
      "client_secret",
      "assertion"
    ]),
    maxDepth: 10
  }),
  piiDetection: Object.freeze({
    enabled: true,
    maskEmails: true,
    maskPhones: true,
    maskIPs: true,
    maskCreditCards: true,
    maskSSNs: true
  })
});
const DEFAULT_INSTRUMENTATION = Object.freeze({
  http: true,
  https: true,
  fetch: true,
  axios: true,
  fastify: Object.freeze({ enabled: true, captureHooks: true, captureValidationErrors: true }),
  express: Object.freeze({ enabled: true }),
  graphql: Object.freeze({ enabled: true, captureResolvers: true }),
  prisma: Object.freeze({ enabled: true, captureQueries: true, captureParams: false }),
  mongodb: true,
  redis: true,
  bullmq: true,
  pg: true,
  mysql2: true,
  eventEmitterPatch: false,
  // Cloud & NoSQL Databases
  dynamodb: Object.freeze({ enabled: true, captureQueries: true, captureParams: false }),
  cassandra: Object.freeze({ enabled: true, captureQueries: true, captureParams: false }),
  elasticsearch: Object.freeze({ enabled: true, captureQueries: true }),
  mssql: Object.freeze({ enabled: true, captureQueries: true, captureParams: false }),
  sqlite: Object.freeze({ enabled: true, captureQueries: true, captureParams: false }),
  // ORMs & Query Builders
  typeorm: Object.freeze({ enabled: true, captureQueries: true, captureParams: false }),
  drizzle: Object.freeze({ enabled: true, captureQueries: true, captureParams: false }),
  mikroorm: true,
  sequelize: true,
  knex: true,
  // Distributed Messaging & Streaming
  kafkajs: Object.freeze({ enabled: true, emitConsumerBatchSpans: true, captureMessageKey: false }),
  amqplib: Object.freeze({ enabled: true, captureMessageData: false }),
  sqs: true,
  sns: true,
  pubsub: true,
  // RPC & Infrastructure
  grpc: true,
  nestjs: true,
  dns: false
});
const DEFAULT_ENTITLEMENTS = Object.freeze({
  customSpans: true,
  customMetrics: true,
  profiling: true,
  logging: true,
  crons: true,
  requestCapture: true,
  tracing: true,
  errors: true,
  metrics: true
});
const DEFAULT_META = Object.freeze({
  generatedAt: "1970-01-01T00:00:00.000Z",
  generatedBy: "sdk-safe-defaults",
  configHash: "sha256:0000000000000000000000000000000000000000000000000000000000000000"
});
const DEFAULT_REMOTE_CONFIG = Object.freeze({
  schemaVersion: 1,
  sdk: DEFAULT_SDK_IDENTITY,
  features: DEFAULT_FEATURES,
  sampling: DEFAULT_SAMPLING,
  transport: DEFAULT_TRANSPORT,
  offlineQueue: DEFAULT_OFFLINE_QUEUE,
  profiling: DEFAULT_PROFILING,
  errors: DEFAULT_ERRORS,
  tracing: DEFAULT_TRACING,
  metrics: DEFAULT_METRICS,
  logs: DEFAULT_LOGS,
  crons: DEFAULT_CRONS,
  limits: DEFAULT_LIMITS,
  killswitches: DEFAULT_KILLSWITCHES,
  privacy: DEFAULT_PRIVACY,
  instrumentation: DEFAULT_INSTRUMENTATION,
  entitlements: DEFAULT_ENTITLEMENTS,
  meta: DEFAULT_META
});
const SAFE_CONFIG_DEFAULTS = DEFAULT_REMOTE_CONFIG;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  BACKEND_BASE_URL,
  DEFAULT_API_BASE_URL,
  DEFAULT_CRONS,
  DEFAULT_ENTITLEMENTS,
  DEFAULT_ERRORS,
  DEFAULT_FEATURES,
  DEFAULT_INSTRUMENTATION,
  DEFAULT_KILLSWITCHES,
  DEFAULT_LIMITS,
  DEFAULT_LOGS,
  DEFAULT_META,
  DEFAULT_METRICS,
  DEFAULT_OFFLINE_QUEUE,
  DEFAULT_PRIVACY,
  DEFAULT_PROFILING,
  DEFAULT_REMOTE_CONFIG,
  DEFAULT_SAMPLING,
  DEFAULT_SDK_IDENTITY,
  DEFAULT_TRACING,
  DEFAULT_TRANSPORT,
  DEFAULT_TRANSPORT_ROUTES,
  IMMUTABLE_FLOOR_FIELDS,
  IMMUTABLE_FLOOR_HEADERS,
  PRODUCTION_INGEST_ORIGIN,
  SAFETY_CEILINGS,
  SAFE_CONFIG_DEFAULTS,
  logMissingIngestOriginOnce,
  resetMissingIngestOriginLog,
  resolveApiBaseUrl
});
