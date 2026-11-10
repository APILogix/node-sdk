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
var auto_instrument_exports = {};
__export(auto_instrument_exports, {
  BullMQInstrumentation: () => import_opentelemetry_instrumentation_bullmq.BullMQInstrumentation,
  GraphQLInstrumentation: () => import_instrumentation_graphql.GraphQLInstrumentation,
  MongoDBInstrumentation: () => import_instrumentation_mongodb.MongoDBInstrumentation,
  PrismaInstrumentation: () => import_instrumentation2.PrismaInstrumentation,
  RedisInstrumentation: () => import_instrumentation_redis.RedisInstrumentation,
  registerAutoInstrumentations: () => registerAutoInstrumentations,
  registerBootstrapAutoInstrumentations: () => registerBootstrapAutoInstrumentations,
  resetAutoInstrumentations: () => resetAutoInstrumentations,
  waitForPendingInstrumentations: () => waitForPendingInstrumentations
});
module.exports = __toCommonJS(auto_instrument_exports);
var import_api = require("@opentelemetry/api");
var import_trace_aggregator = require("../tracing/trace-aggregator.js");
var import_instrumentation = require("@opentelemetry/instrumentation");
var import_instrumentation_http = require("@opentelemetry/instrumentation-http");
var import_instrumentation_express = require("@opentelemetry/instrumentation-express");
var import_otel = require("@fastify/otel");
var import_instrumentation_undici = require("@opentelemetry/instrumentation-undici");
var import_instrumentation_graphql = require("@opentelemetry/instrumentation-graphql");
var import_instrumentation_mongodb = require("@opentelemetry/instrumentation-mongodb");
var import_instrumentation_redis = require("@opentelemetry/instrumentation-redis");
var import_instrumentation2 = require("@prisma/instrumentation");
var import_opentelemetry_instrumentation_bullmq = require("opentelemetry-instrumentation-bullmq");
var import_client = require("../core/client.js");
var import_logger = require("../utils/logger.js");
var import_config_manager = require("../core/config-manager.js");
var import_entitlement_gate = require("../core/entitlement-gate.js");
var import_axios = require("./axios.js");
var import_pg = require("./pg.js");
var import_mysql = require("./mysql.js");
var import_mongodb = require("./mongodb.js");
var import_mongoose = require("./mongoose.js");
var import_redis = require("./redis.js");
var import_bullmq = require("./bullmq.js");
var import_graphql = require("./graphql.js");
var import_prisma = require("./prisma.js");
var import_nodemailer = require("./nodemailer.js");
var import_dynamodb = require("./dynamodb.js");
var import_cassandra = require("./cassandra.js");
var import_elasticsearch = require("./elasticsearch.js");
var import_mssql = require("./mssql.js");
var import_sqlite = require("./sqlite.js");
var import_typeorm = require("./typeorm.js");
var import_drizzle = require("./drizzle.js");
var import_mikro_orm = require("./mikro-orm.js");
var import_sequelize = require("./sequelize.js");
var import_knex = require("./knex.js");
var import_kafka = require("./kafka.js");
var import_amqplib = require("./amqplib.js");
var import_sqs_sns = require("./sqs-sns.js");
var import_pubsub = require("./pubsub.js");
var import_grpc = require("./grpc.js");
var import_nestjs = require("./nestjs.js");
var import_dns = require("./dns.js");
var import_event_emitter_patch = require("./event-emitter-patch.js");
var import_http_lifecycle_guard = require("./http-lifecycle-guard.js");
var import_esm_loader = require("./esm-loader.js");
const INSTRUMENTATION_GUARD = /* @__PURE__ */ Symbol.for("lynktrace.auto-instrumentation.registered");
const INSTRUMENTATION_GUARD_LEGACY = /* @__PURE__ */ Symbol.for("pulse-sdk.auto-instrumentation.registered");
const TEARDOWN_REGISTRY = /* @__PURE__ */ Symbol.for("lynktrace.auto-instrumentation.teardowns");
const TEARDOWN_REGISTRY_LEGACY = /* @__PURE__ */ Symbol.for("pulse-sdk.auto-instrumentation.teardowns");
const UNREGISTER_FN = /* @__PURE__ */ Symbol.for("lynktrace.auto-instrumentation.unregister");
const UNREGISTER_FN_LEGACY = /* @__PURE__ */ Symbol.for("pulse-sdk.auto-instrumentation.unregister");
const BOOTSTRAP_GUARD = /* @__PURE__ */ Symbol.for("lynktrace.auto-instrumentation.bootstrap");
const BOOTSTRAP_GUARD_LEGACY = /* @__PURE__ */ Symbol.for("pulse-sdk.auto-instrumentation.bootstrap");
const ACTIVE_REGISTRY = /* @__PURE__ */ Symbol.for("lynktrace.auto-instrumentation.registry");
const ACTIVE_REGISTRY_LEGACY = /* @__PURE__ */ Symbol.for("pulse-sdk.auto-instrumentation.registry");
function getGlobalState() {
  return globalThis;
}
let pendingAsyncSetup = null;
async function waitForPendingInstrumentations() {
  if (pendingAsyncSetup) {
    try {
      await pendingAsyncSetup;
    } catch {
    }
  }
}
function resolveInstrumentationOptions() {
  const configManager = import_config_manager.ConfigManager.getInstance();
  const config = configManager.getConfig();
  const instr = config.instrumentation;
  const captureConfig = config.privacy.capture;
  const isMasterEnabled = typeof instr === "boolean" ? instr : Boolean(instr.enabled ?? true);
  const disabledSet = new Set(
    typeof instr === "object" && instr !== null && Array.isArray(instr.disabled) ? instr.disabled.map((s) => String(s).toLowerCase().trim()) : []
  );
  function isPluginActive(name, defaultWhenNotSpecified = true) {
    if (!isMasterEnabled) return false;
    if (disabledSet.has(name.toLowerCase())) return false;
    if (typeof instr === "object" && instr !== null) {
      const val = instr[name];
      if (typeof val === "boolean") return val;
      if (typeof val === "object" && val !== null && "enabled" in val) {
        return Boolean(val["enabled"]);
      }
    }
    return defaultWhenNotSpecified;
  }
  const httpEnabled = isPluginActive("http");
  const httpsEnabled = isPluginActive("https");
  const expressEnabled = isPluginActive("express");
  const fastifyEnabled = isPluginActive("fastify");
  const fastifyConfig = typeof instr === "object" && instr !== null && typeof instr.fastify === "object" ? instr.fastify : { enabled: fastifyEnabled, captureHooks: true, captureValidationErrors: true };
  const fetchEnabled = isPluginActive("fetch");
  const graphqlEnabled = isPluginActive("graphql");
  const graphqlConfig = typeof instr === "object" && instr !== null && typeof instr.graphql === "object" ? { enabled: graphqlEnabled, captureResolvers: instr.graphql.captureResolvers } : { enabled: graphqlEnabled, captureResolvers: true };
  const prismaEnabled = isPluginActive("prisma");
  const prismaConfig = typeof instr === "object" && instr !== null && typeof instr.prisma === "object" ? { enabled: prismaEnabled, captureQueries: instr.prisma.captureQueries, captureParams: instr.prisma.captureParams } : { enabled: prismaEnabled, captureQueries: true, captureParams: false };
  const mongodbEnabled = isPluginActive("mongodb");
  const redisEnabled = isPluginActive("redis");
  const redisConfig = typeof instr === "object" && instr !== null && typeof instr.redis === "object" ? instr.redis : { enabled: redisEnabled, keyPolicy: "sanitized-key" };
  const axiosEnabled = isPluginActive("axios");
  const bullmqEnabled = isPluginActive("bullmq");
  const bullmqRemote = typeof instr === "object" && instr !== null && typeof instr.bullmq === "object" ? instr.bullmq : void 0;
  const bullmqConfig = {
    enabled: bullmqEnabled,
    emitCreateSpansForBulk: bullmqRemote?.emitCreateSpansForBulk ?? true,
    emitCreateSpansForFlow: bullmqRemote?.emitCreateSpansForFlow ?? true,
    requireParentSpanForPublish: bullmqRemote?.requireParentSpanForPublish ?? false
  };
  const pgEnabled = isPluginActive("pg");
  const pgConfig = typeof instr === "object" && instr !== null && typeof instr.pg === "object" ? {
    enabled: pgEnabled,
    captureQueries: instr.pg.captureQueries,
    captureParams: instr.pg.captureParams
  } : { enabled: pgEnabled, captureQueries: false, captureParams: false };
  const mysql2Enabled = isPluginActive("mysql2");
  const mysql2Config = typeof instr === "object" && instr !== null && typeof instr.mysql2 === "object" ? { enabled: mysql2Enabled, captureQueries: instr.mysql2.captureQueries } : { enabled: mysql2Enabled, captureQueries: false };
  const eventEmitterPatchEnabled = isPluginActive("eventEmitterPatch");
  const automaticTracingAllowed = import_entitlement_gate.EntitlementGate.isAllowed("tracing");
  const contextBindingAllowed = automaticTracingAllowed || import_entitlement_gate.EntitlementGate.isAllowed("customSpans");
  const dynamodbEnabled = isPluginActive("dynamodb");
  const dynamodbConfig = typeof instr === "object" && instr !== null && typeof instr.dynamodb === "object" ? { enabled: dynamodbEnabled, captureQueries: instr.dynamodb.captureQueries ?? true, captureParams: instr.dynamodb.captureParams ?? false } : { enabled: dynamodbEnabled, captureQueries: true, captureParams: false };
  const cassandraEnabled = isPluginActive("cassandra");
  const cassandraConfig = typeof instr === "object" && instr !== null && typeof instr.cassandra === "object" ? { enabled: cassandraEnabled, captureQueries: instr.cassandra.captureQueries ?? true, captureParams: instr.cassandra.captureParams ?? false } : { enabled: cassandraEnabled, captureQueries: true, captureParams: false };
  const elasticsearchEnabled = isPluginActive("elasticsearch");
  const elasticsearchConfig = typeof instr === "object" && instr !== null && typeof instr.elasticsearch === "object" ? { enabled: elasticsearchEnabled, captureQueries: instr.elasticsearch.captureQueries ?? true } : { enabled: elasticsearchEnabled, captureQueries: true };
  const mssqlEnabled = isPluginActive("mssql");
  const mssqlConfig = typeof instr === "object" && instr !== null && typeof instr.mssql === "object" ? { enabled: mssqlEnabled, captureQueries: instr.mssql.captureQueries ?? true, captureParams: instr.mssql.captureParams ?? false } : { enabled: mssqlEnabled, captureQueries: true, captureParams: false };
  const sqliteEnabled = isPluginActive("sqlite");
  const sqliteConfig = typeof instr === "object" && instr !== null && typeof instr.sqlite === "object" ? { enabled: sqliteEnabled, captureQueries: instr.sqlite.captureQueries ?? true, captureParams: instr.sqlite.captureParams ?? false } : { enabled: sqliteEnabled, captureQueries: true, captureParams: false };
  const typeormEnabled = isPluginActive("typeorm");
  const typeormConfig = typeof instr === "object" && instr !== null && typeof instr.typeorm === "object" ? { enabled: typeormEnabled, captureQueries: instr.typeorm.captureQueries ?? true, captureParams: instr.typeorm.captureParams ?? false } : { enabled: typeormEnabled, captureQueries: true, captureParams: false };
  const drizzleEnabled = isPluginActive("drizzle");
  const drizzleConfig = typeof instr === "object" && instr !== null && typeof instr.drizzle === "object" ? { enabled: drizzleEnabled, captureQueries: instr.drizzle.captureQueries ?? true, captureParams: instr.drizzle.captureParams ?? false } : { enabled: drizzleEnabled, captureQueries: true, captureParams: false };
  const mikroormEnabled = isPluginActive("mikroorm");
  const sequelizeEnabled = isPluginActive("sequelize");
  const knexEnabled = isPluginActive("knex");
  const kafkaEnabled = isPluginActive("kafkajs");
  const kafkaConfig = typeof instr === "object" && instr !== null && typeof instr.kafkajs === "object" ? { enabled: kafkaEnabled, emitConsumerBatchSpans: instr.kafkajs.emitConsumerBatchSpans ?? true, captureMessageKey: instr.kafkajs.captureMessageKey ?? false } : { enabled: kafkaEnabled, emitConsumerBatchSpans: true, captureMessageKey: false };
  const amqpEnabled = isPluginActive("amqplib");
  const amqpConfig = typeof instr === "object" && instr !== null && typeof instr.amqplib === "object" ? { enabled: amqpEnabled, captureMessageData: instr.amqplib.captureMessageData ?? false } : { enabled: amqpEnabled, captureMessageData: false };
  const sqsEnabled = isPluginActive("sqs");
  const snsEnabled = isPluginActive("sns");
  const pubsubEnabled = isPluginActive("pubsub");
  const grpcEnabled = isPluginActive("grpc");
  const nestjsEnabled = isPluginActive("nestjs");
  const dnsEnabled = isPluginActive("dns", false);
  return {
    http: httpEnabled && automaticTracingAllowed,
    https: httpsEnabled && automaticTracingAllowed,
    express: expressEnabled && automaticTracingAllowed,
    fastify: fastifyConfig.enabled && automaticTracingAllowed,
    undici: fetchEnabled && automaticTracingAllowed,
    graphql: graphqlConfig.enabled && automaticTracingAllowed,
    graphqlConfig,
    prisma: prismaConfig.enabled && automaticTracingAllowed,
    prismaConfig,
    mongodb: mongodbEnabled && automaticTracingAllowed,
    mongoose: mongodbEnabled && automaticTracingAllowed,
    redis: redisEnabled && automaticTracingAllowed,
    ioredis: redisEnabled && automaticTracingAllowed,
    redisConfig,
    bullmq: bullmqConfig.enabled && automaticTracingAllowed,
    bullmqConfig,
    axios: axiosEnabled && automaticTracingAllowed,
    pg: pgConfig.enabled && automaticTracingAllowed,
    pgConfig,
    mysql2: mysql2Config.enabled && automaticTracingAllowed,
    mysql2Config,
    dynamodb: dynamodbConfig.enabled && automaticTracingAllowed,
    dynamodbConfig,
    cassandra: cassandraConfig.enabled && automaticTracingAllowed,
    cassandraConfig,
    elasticsearch: elasticsearchConfig.enabled && automaticTracingAllowed,
    elasticsearchConfig,
    mssql: mssqlConfig.enabled && automaticTracingAllowed,
    mssqlConfig,
    sqlite: sqliteConfig.enabled && automaticTracingAllowed,
    sqliteConfig,
    typeorm: typeormConfig.enabled && automaticTracingAllowed,
    typeormConfig,
    drizzle: drizzleConfig.enabled && automaticTracingAllowed,
    drizzleConfig,
    mikroorm: mikroormEnabled && automaticTracingAllowed,
    sequelize: sequelizeEnabled && automaticTracingAllowed,
    knex: knexEnabled && automaticTracingAllowed,
    kafkajs: kafkaConfig.enabled && automaticTracingAllowed,
    kafkaConfig,
    amqplib: amqpConfig.enabled && automaticTracingAllowed,
    amqpConfig,
    sqs: sqsEnabled && automaticTracingAllowed,
    sns: snsEnabled && automaticTracingAllowed,
    pubsub: pubsubEnabled && automaticTracingAllowed,
    grpc: grpcEnabled && automaticTracingAllowed,
    nestjs: nestjsEnabled && automaticTracingAllowed,
    dns: dnsEnabled && automaticTracingAllowed,
    eventEmitterPatch: eventEmitterPatchEnabled && contextBindingAllowed,
    fastifyConfig: {
      captureHooks: fastifyConfig.captureHooks,
      captureValidationErrors: fastifyConfig.captureValidationErrors
    },
    captureConfig
  };
}
function createHttpInstrumentationInstance(httpEnabled, httpsEnabled) {
  return new import_instrumentation_http.HttpInstrumentation({
    ignoreOutgoingRequestHook: (request) => {
      const activeCtx = import_api.context.active();
      if (activeCtx.getValue(import_axios.SUPPRESS_INNER_HTTP_LYNKTRACE) === true || activeCtx.getValue(import_axios.SUPPRESS_INNER_HTTP) === true) return true;
      if (!import_client.client.initialized) return false;
      try {
        if (!isRequestProtocolEnabled(request, httpEnabled, httpsEnabled)) return true;
        const reqCheck = request;
        if (typeof reqCheck.getHeader === "function") {
          const internalVal = reqCheck.getHeader("x-lynktrace-internal") ?? reqCheck.getHeader("x-pulse-internal");
          if (internalVal === "1" || internalVal === 1) return true;
        }
        if (reqCheck.headers) {
          if (reqCheck.headers["x-lynktrace-internal"] === "1" || reqCheck.headers["x-pulse-internal"] === "1") {
            return true;
          }
        }
        let target = null;
        if (typeof request === "string") {
          try {
            target = new URL(request);
          } catch {
          }
        } else if (request && typeof request === "object") {
          const req = request;
          const candidate = String(req.href ?? req.url ?? "");
          if (candidate.startsWith("http://") || candidate.startsWith("https://")) {
            try {
              target = new URL(candidate);
            } catch {
            }
          } else {
            const host = String(req.host ?? req.hostname ?? "localhost");
            const protocol = String(req.protocol ?? "http:");
            const path = String(req.path ?? req.pathname ?? "/");
            try {
              target = new URL(`${protocol.endsWith(":") ? protocol : protocol + ":"}//${host}${path}`);
            } catch {
            }
          }
        }
        if (!target) return false;
        const configMgr = import_config_manager.ConfigManager.getCurrent();
        if (configMgr?.isInternalEndpoint(target)) return true;
        const routes = configMgr?.getConfigOrNull()?.transport?.routes;
        if (!routes) return false;
        return Object.values(routes).some((route) => isInternalSdkUrl(target, new URL(route.url)));
      } catch {
        return false;
      }
    },
    ignoreIncomingRequestHook: (request) => !isRequestProtocolEnabled(request, httpEnabled, httpsEnabled),
    // ─── Defensive Lifecycle Hooks ───────────────────────────────
    // Guard against socket destruction race conditions in OTel's HTTP instrumentation.
    requestHook: (span, request) => {
      try {
        const req = request;
        req.__lynktraceServerSpan = span;
        req.__pulseServerSpan = span;
        const socket = req.socket;
        if (socket && (socket.destroyed === true || socket.writable === false)) {
          span.setAttribute("lynktrace.http.socket_state", "destroyed");
          span.setAttribute("pulse.http.socket_state", "destroyed");
        }
        const spanAny = span;
        const isServerSpan = spanAny["kind"] === import_api.SpanKind.SERVER || !("getHeader" in request) && "socket" in request;
        if (isServerSpan && typeof span.end === "function") {
          const ctx = span.spanContext();
          const traceId = ctx?.traceId;
          if (traceId) {
            const originalEnd = span.end.bind(span);
            let ended = false;
            span.end = function lynktraceInterceptedRootSpanEnd(...args) {
              if (ended) return;
              const aggregator = (0, import_trace_aggregator.getTraceAggregator)();
              const activeCount = aggregator.getActiveSpanCount(traceId);
              const executeEnd = (delayed = false) => {
                if (ended) return;
                ended = true;
                if (delayed) {
                  originalEnd.apply(this);
                } else {
                  originalEnd.apply(this, args.length > 0 ? args : void 0);
                }
              };
              if (activeCount > 1) {
                aggregator.waitForActiveChildren(traceId, () => executeEnd(true), 1e4);
              } else {
                executeEnd(false);
              }
            };
          }
        }
      } catch {
      }
    },
    responseHook: (span, response) => {
      try {
        const res = response;
        if (res.statusCode == null) {
          span.setAttribute("lynktrace.http.incomplete_response", true);
          span.setAttribute("pulse.http.incomplete_response", true);
        }
      } catch {
      }
    }
  });
}
function createUndiciInstrumentationInstance() {
  return new import_instrumentation_undici.UndiciInstrumentation({
    ignoreRequestHook: (request) => {
      const activeCtx = import_api.context.active();
      if (activeCtx.getValue(import_axios.SUPPRESS_INNER_HTTP_LYNKTRACE) === true || activeCtx.getValue(import_axios.SUPPRESS_INNER_HTTP) === true) return true;
      if (!import_client.client.initialized) return false;
      try {
        const reqCheck = request;
        if (reqCheck.headers) {
          if (Array.isArray(reqCheck.headers)) {
            for (let i = 0; i < reqCheck.headers.length; i += 2) {
              const h = reqCheck.headers[i]?.toLowerCase();
              if ((h === "x-lynktrace-internal" || h === "x-pulse-internal") && reqCheck.headers[i + 1] === "1") {
                return true;
              }
            }
          } else if (reqCheck.headers["x-lynktrace-internal"] === "1" || reqCheck.headers["x-pulse-internal"] === "1") {
            return true;
          }
        }
        const req = request;
        const rawOrigin = req.origin ?? req["origin"];
        const rawPath = req.path ?? req["path"] ?? req.pathname;
        const url = rawOrigin ? new URL(String(rawPath ?? "/"), String(rawOrigin)) : new URL(String(req.url ?? ""));
        const configMgr = import_config_manager.ConfigManager.getCurrent();
        if (configMgr?.isInternalEndpoint(url)) return true;
        const routes = configMgr?.getConfigOrNull()?.transport?.routes;
        if (!routes) return false;
        return Object.values(routes).some((route) => isInternalSdkUrl(url, new URL(route.url)));
      } catch {
        return false;
      }
    }
  });
}
function registerAutoInstrumentations() {
  const g = getGlobalState();
  const isGuarded = (g[INSTRUMENTATION_GUARD] || g[INSTRUMENTATION_GUARD_LEGACY]) && !(g[BOOTSTRAP_GUARD] || g[BOOTSTRAP_GUARD_LEGACY]);
  if (isGuarded) return;
  const logger = (0, import_logger.getLogger)();
  const resolved = resolveInstrumentationOptions();
  const activeTracerProvider = import_api.trace.getTracerProvider();
  const isBootstrap = (g[BOOTSTRAP_GUARD] || g[BOOTSTRAP_GUARD_LEGACY]) && (g[ACTIVE_REGISTRY] || g[ACTIVE_REGISTRY_LEGACY]);
  if (isBootstrap) {
    delete g[BOOTSTRAP_GUARD];
    delete g[BOOTSTRAP_GUARD_LEGACY];
    g[INSTRUMENTATION_GUARD] = true;
    g[INSTRUMENTATION_GUARD_LEGACY] = true;
    const registry2 = g[ACTIVE_REGISTRY] ?? g[ACTIVE_REGISTRY_LEGACY];
    for (const [name, inst] of Object.entries(registry2)) {
      if (!inst) continue;
      if (typeof inst.setTracerProvider === "function") {
        try {
          ;
          inst.setTracerProvider(activeTracerProvider);
        } catch {
        }
      }
      const isEnabled = name === "mongoose" ? Boolean(resolved.mongodb) : name === "ioredis" ? Boolean(resolved.redis) : Boolean(resolved[name]);
      if (!isEnabled) {
        if (typeof inst.disable === "function") {
          try {
            ;
            inst.disable();
          } catch {
          }
        }
      } else {
        if (typeof inst.enable === "function" && typeof inst.isEnabled === "function" && !inst.isEnabled()) {
          try {
            ;
            inst.enable();
          } catch {
          }
        }
        if (typeof inst.setConfig === "function") {
          try {
            if (name === "mongodb") {
              ;
              inst.setConfig({
                enabled: true,
                enhancedDatabaseReporting: resolved.captureConfig.body,
                requireParentSpan: false
              });
            } else if (name === "pg") {
              ;
              inst.setConfig({
                enabled: true,
                enhancedDatabaseReporting: resolved.pgConfig.captureParams || resolved.pgConfig.captureQueries || resolved.captureConfig.body,
                requireParentSpan: false
              });
            } else if (name === "prisma") {
              ;
              inst.setConfig({
                enabled: true,
                ...resolved.prismaConfig.captureQueries ? {} : { ignoreSpanTypes: [/^prisma:engine:/] }
              });
            }
          } catch {
          }
        }
        if (name === "mongoose" && typeof inst.updateCaptureConfig === "function") {
          try {
            ;
            inst.updateCaptureConfig(resolved.captureConfig);
          } catch {
          }
        }
      }
    }
    if (resolved.axios && !registry2.axios) {
      const axiosInstrumentation = (0, import_axios.createAxiosInstrumentation)(true, {
        captureRequestData: resolved.captureConfig.body,
        captureResponseData: resolved.captureConfig.response
      }, resolved.captureConfig);
      if (axiosInstrumentation) {
        g[TEARDOWN_REGISTRY].push(axiosInstrumentation.teardown);
        registry2.axios = axiosInstrumentation;
        pendingAsyncSetup = axiosInstrumentation.setup().catch((err) => {
          logger.warn("Axios instrumentation setup failed", { error: String(err) });
        });
      }
    }
    if (resolved.eventEmitterPatch) {
      (0, import_event_emitter_patch.patchEventEmitter)();
    }
    (0, import_http_lifecycle_guard.installHttpLifecycleGuard)();
    logger.info("Auto-instrumentations upgraded from bootstrap with remote config", {
      count: Object.keys(registry2).length,
      mongodb: resolved.mongodb,
      pg: resolved.pg,
      prisma: resolved.prisma
    });
    return;
  }
  g[INSTRUMENTATION_GUARD] = true;
  g[INSTRUMENTATION_GUARD_LEGACY] = true;
  delete g[BOOTSTRAP_GUARD];
  delete g[BOOTSTRAP_GUARD_LEGACY];
  g[TEARDOWN_REGISTRY] = [];
  g[TEARDOWN_REGISTRY_LEGACY] = g[TEARDOWN_REGISTRY];
  try {
    (0, import_esm_loader.registerEsmLoaderHooks)();
  } catch (err) {
    logger.debug("ESM loader hooks registration failed", { error: String(err) });
  }
  const registry = {};
  const safeRegister = (name, factory) => {
    try {
      const inst = factory();
      if (inst) registry[name] = inst;
    } catch (err) {
      logger.debug(`Auto-instrumentation creation skipped for ${name}`, { error: String(err) });
    }
  };
  if (resolved.http || resolved.https) {
    safeRegister("http", () => createHttpInstrumentationInstance(resolved.http, resolved.https));
  }
  if (resolved.express) {
    safeRegister("express", () => new import_instrumentation_express.ExpressInstrumentation());
  }
  if (resolved.fastify) {
    safeRegister("fastify", () => new import_otel.FastifyOtelInstrumentation({
      registerOnInitialization: true,
      instrumentHooks: resolved.fastifyConfig.captureHooks
    }));
  }
  if (resolved.undici) {
    safeRegister("undici", () => createUndiciInstrumentationInstance());
  }
  if (resolved.graphql) {
    safeRegister("graphql", () => (0, import_graphql.createGraphQLInstrumentation)(resolved.graphqlConfig, resolved.graphqlConfig));
  }
  if (resolved.prisma) {
    safeRegister("prisma", () => (0, import_prisma.createPrismaInstrumentation)(resolved.prismaConfig, resolved.prismaConfig));
  }
  if (resolved.mongodb) {
    safeRegister("mongodb", () => (0, import_mongodb.createMongoDBInstrumentation)(
      true,
      { enhancedDatabaseReporting: resolved.captureConfig.body, requireParentSpan: false },
      resolved.captureConfig
    ));
    safeRegister("mongoose", () => (0, import_mongoose.createMongooseInstrumentation)(true, resolved.captureConfig));
  }
  if (resolved.redis) {
    safeRegister("redis", () => (0, import_redis.createRedisInstrumentation)(true, resolved.redisConfig, resolved.captureConfig));
    safeRegister("ioredis", () => (0, import_redis.createIORedisInstrumentation)(true, resolved.redisConfig, resolved.captureConfig));
  }
  if (resolved.bullmq) {
    safeRegister("bullmq", () => (0, import_bullmq.createBullMQInstrumentation)(true, resolved.bullmqConfig, resolved.captureConfig));
  }
  if (resolved.axios) {
    try {
      const axiosInstrumentation = (0, import_axios.createAxiosInstrumentation)(true, {
        captureRequestData: resolved.captureConfig.body,
        captureResponseData: resolved.captureConfig.response
      }, resolved.captureConfig);
      if (axiosInstrumentation) {
        g[TEARDOWN_REGISTRY].push(axiosInstrumentation.teardown);
        registry.axios = axiosInstrumentation;
        pendingAsyncSetup = axiosInstrumentation.setup().catch((err) => {
          logger.warn("Axios instrumentation setup failed", { error: String(err) });
        });
      }
    } catch (err) {
      logger.debug("Axios instrumentation creation skipped", { error: String(err) });
    }
  }
  if (resolved.pg) {
    safeRegister("pg", () => (0, import_pg.createPgInstrumentation)(
      true,
      { captureQueries: resolved.pgConfig.captureQueries, captureParams: resolved.pgConfig.captureParams, requireParentSpan: false },
      resolved.captureConfig
    ));
  }
  if (resolved.mysql2) {
    safeRegister("mysql2", () => (0, import_mysql.createMySQLInstrumentation)(
      true,
      { captureQueries: resolved.mysql2Config.captureQueries },
      resolved.captureConfig
    ));
  }
  safeRegister("nodemailer", () => (0, import_nodemailer.createNodemailerInstrumentation)(
    true,
    {},
    resolved.captureConfig
  ));
  if (resolved.dynamodb) {
    safeRegister("dynamodb", () => (0, import_dynamodb.createDynamoDBInstrumentation)(true, resolved.dynamodbConfig, resolved.captureConfig));
  }
  if (resolved.cassandra) {
    safeRegister("cassandra", () => (0, import_cassandra.createCassandraInstrumentation)(true, resolved.cassandraConfig, resolved.captureConfig));
  }
  if (resolved.elasticsearch) {
    safeRegister("elasticsearch", () => (0, import_elasticsearch.createElasticsearchInstrumentation)(true, resolved.elasticsearchConfig, resolved.captureConfig));
  }
  if (resolved.mssql) {
    safeRegister("mssql", () => (0, import_mssql.createMSSQLInstrumentation)(true, resolved.mssqlConfig, resolved.captureConfig));
  }
  if (resolved.sqlite) {
    safeRegister("sqlite", () => (0, import_sqlite.createSQLiteInstrumentation)(true, resolved.sqliteConfig, resolved.captureConfig));
  }
  if (resolved.typeorm) {
    safeRegister("typeorm", () => (0, import_typeorm.createTypeORMInstrumentation)(true, resolved.typeormConfig, resolved.captureConfig));
  }
  if (resolved.drizzle) {
    safeRegister("drizzle", () => (0, import_drizzle.createDrizzleInstrumentation)(true, resolved.drizzleConfig, resolved.captureConfig));
  }
  if (resolved.mikroorm) {
    safeRegister("mikroorm", () => (0, import_mikro_orm.createMikroORMInstrumentation)(true));
  }
  if (resolved.sequelize) {
    safeRegister("sequelize", () => (0, import_sequelize.createSequelizeInstrumentation)(true));
  }
  if (resolved.knex) {
    safeRegister("knex", () => (0, import_knex.createKnexInstrumentation)(true));
  }
  if (resolved.kafkajs) {
    safeRegister("kafkajs", () => (0, import_kafka.createKafkaInstrumentation)(true, resolved.kafkaConfig, resolved.captureConfig));
  }
  if (resolved.amqplib) {
    safeRegister("amqplib", () => (0, import_amqplib.createAMQPInstrumentation)(true, resolved.amqpConfig, resolved.captureConfig));
  }
  if (resolved.sqs || resolved.sns) {
    safeRegister("sqs_sns", () => (0, import_sqs_sns.createSqsSnsInstrumentation)(resolved.sqs, resolved.sns));
  }
  if (resolved.pubsub) {
    safeRegister("pubsub", () => (0, import_pubsub.createPubSubInstrumentation)(true));
  }
  if (resolved.grpc) {
    safeRegister("grpc", () => (0, import_grpc.createGrpcInstrumentation)(true));
  }
  if (resolved.nestjs) {
    safeRegister("nestjs", () => (0, import_nestjs.createNestJSInstrumentation)(true));
  }
  if (resolved.dns) {
    safeRegister("dns", () => (0, import_dns.createDNSInstrumentation)(true));
  }
  g[ACTIVE_REGISTRY] = registry;
  g[ACTIVE_REGISTRY_LEGACY] = registry;
  const otelInstrumentations = Object.values(registry).filter(
    (inst) => Boolean(inst && typeof inst.setTracerProvider === "function")
  );
  if (otelInstrumentations.length > 0) {
    try {
      const unreg = (0, import_instrumentation.registerInstrumentations)({
        instrumentations: otelInstrumentations,
        tracerProvider: activeTracerProvider
      });
      g[UNREGISTER_FN] = unreg;
      g[UNREGISTER_FN_LEGACY] = unreg;
    } catch (err) {
      logger.debug("registerInstrumentations threw during auto-instrumentation", { error: String(err) });
    }
  }
  if (resolved.eventEmitterPatch) {
    try {
      (0, import_event_emitter_patch.patchEventEmitter)();
    } catch (err) {
      logger.debug("patchEventEmitter threw during auto-instrumentation", { error: String(err) });
    }
  }
  try {
    (0, import_http_lifecycle_guard.installHttpLifecycleGuard)();
  } catch (err) {
    logger.debug("installHttpLifecycleGuard threw during auto-instrumentation", { error: String(err) });
  }
  logger.info("Auto-instrumentations registered (remote-config-driven)", {
    count: otelInstrumentations.length,
    mongodb: resolved.mongodb,
    pg: resolved.pg,
    prisma: resolved.prisma
  });
}
function registerBootstrapAutoInstrumentations() {
  const g = getGlobalState();
  if (g[INSTRUMENTATION_GUARD] || g[INSTRUMENTATION_GUARD_LEGACY]) return;
  const logger = (0, import_logger.getLogger)();
  try {
    g[INSTRUMENTATION_GUARD] = true;
    g[INSTRUMENTATION_GUARD_LEGACY] = true;
    g[BOOTSTRAP_GUARD] = true;
    g[BOOTSTRAP_GUARD_LEGACY] = true;
    g[TEARDOWN_REGISTRY] = [];
    g[TEARDOWN_REGISTRY_LEGACY] = g[TEARDOWN_REGISTRY];
    try {
      (0, import_esm_loader.registerEsmLoaderHooks)();
    } catch (err) {
      logger.debug("ESM loader hooks registration failed during bootstrap", { error: String(err) });
    }
    const captureConfig = {
      headers: false,
      body: false,
      response: false,
      query: false,
      cookies: false
    };
    const registry = {};
    const safeRegister = (name, factory) => {
      try {
        const inst = factory();
        if (inst) registry[name] = inst;
      } catch (err) {
        logger.debug(`Bootstrap auto-instrumentation skipped for ${name}`, { error: String(err) });
      }
    };
    safeRegister("http", () => createHttpInstrumentationInstance(true, true));
    safeRegister("express", () => new import_instrumentation_express.ExpressInstrumentation());
    safeRegister("fastify", () => new import_otel.FastifyOtelInstrumentation({
      registerOnInitialization: true,
      instrumentHooks: true
    }));
    safeRegister("undici", () => createUndiciInstrumentationInstance());
    safeRegister("graphql", () => (0, import_graphql.createGraphQLInstrumentation)(true, { enabled: true, captureResolvers: true }));
    safeRegister("prisma", () => (0, import_prisma.createPrismaInstrumentation)(true, { enabled: true, captureQueries: true, captureParams: false }));
    safeRegister("mongodb", () => (0, import_mongodb.createMongoDBInstrumentation)(true, { enhancedDatabaseReporting: false, requireParentSpan: false }, captureConfig));
    safeRegister("mongoose", () => (0, import_mongoose.createMongooseInstrumentation)(true, captureConfig));
    safeRegister("redis", () => (0, import_redis.createRedisInstrumentation)(true, {}, captureConfig));
    safeRegister("ioredis", () => (0, import_redis.createIORedisInstrumentation)(true, {}, captureConfig));
    safeRegister("bullmq", () => (0, import_bullmq.createBullMQInstrumentation)(
      true,
      {
        enabled: true,
        emitCreateSpansForBulk: true,
        emitCreateSpansForFlow: true,
        requireParentSpanForPublish: false
      },
      captureConfig
    ));
    safeRegister("pg", () => (0, import_pg.createPgInstrumentation)(true, { captureQueries: false, captureParams: false, requireParentSpan: false }, captureConfig));
    safeRegister("mysql2", () => (0, import_mysql.createMySQLInstrumentation)(true, { captureQueries: false }, captureConfig));
    safeRegister("nodemailer", () => (0, import_nodemailer.createNodemailerInstrumentation)(true, {}, captureConfig));
    safeRegister("dynamodb", () => (0, import_dynamodb.createDynamoDBInstrumentation)(true, { captureQueries: false, captureParams: false }, captureConfig));
    safeRegister("cassandra", () => (0, import_cassandra.createCassandraInstrumentation)(true, { captureQueries: false, captureParams: false }, captureConfig));
    safeRegister("elasticsearch", () => (0, import_elasticsearch.createElasticsearchInstrumentation)(true, { captureQueries: false }, captureConfig));
    safeRegister("mssql", () => (0, import_mssql.createMSSQLInstrumentation)(true, { captureQueries: false, captureParams: false }, captureConfig));
    safeRegister("sqlite", () => (0, import_sqlite.createSQLiteInstrumentation)(true, { captureQueries: false, captureParams: false }, captureConfig));
    safeRegister("typeorm", () => (0, import_typeorm.createTypeORMInstrumentation)(true, { captureQueries: false, captureParams: false }, captureConfig));
    safeRegister("drizzle", () => (0, import_drizzle.createDrizzleInstrumentation)(true, { captureQueries: false, captureParams: false }, captureConfig));
    safeRegister("mikroorm", () => (0, import_mikro_orm.createMikroORMInstrumentation)(true));
    safeRegister("sequelize", () => (0, import_sequelize.createSequelizeInstrumentation)(true));
    safeRegister("knex", () => (0, import_knex.createKnexInstrumentation)(true));
    safeRegister("kafkajs", () => (0, import_kafka.createKafkaInstrumentation)(true, { emitConsumerBatchSpans: true, captureMessageKey: false }, captureConfig));
    safeRegister("amqplib", () => (0, import_amqplib.createAMQPInstrumentation)(true, { captureMessageData: false }, captureConfig));
    safeRegister("sqs_sns", () => (0, import_sqs_sns.createSqsSnsInstrumentation)(true, true));
    safeRegister("pubsub", () => (0, import_pubsub.createPubSubInstrumentation)(true));
    safeRegister("grpc", () => (0, import_grpc.createGrpcInstrumentation)(true));
    safeRegister("nestjs", () => (0, import_nestjs.createNestJSInstrumentation)(true));
    safeRegister("dns", () => (0, import_dns.createDNSInstrumentation)(false));
    const instrumentations = Object.values(registry).filter(
      (inst) => Boolean(inst && typeof inst.setTracerProvider === "function")
    );
    if (instrumentations.length > 0) {
      try {
        const unreg = (0, import_instrumentation.registerInstrumentations)({
          instrumentations
        });
        g[UNREGISTER_FN] = unreg;
        g[UNREGISTER_FN_LEGACY] = unreg;
      } catch (err) {
        logger.debug("registerInstrumentations threw during bootstrap", { error: String(err) });
      }
    }
    g[ACTIVE_REGISTRY] = registry;
    g[ACTIVE_REGISTRY_LEGACY] = registry;
    try {
      (0, import_http_lifecycle_guard.installHttpLifecycleGuard)();
    } catch (err) {
      logger.debug("installHttpLifecycleGuard threw during bootstrap", { error: String(err) });
    }
    logger.debug("Bootstrap auto-instrumentation hooks registered before remote config", {
      count: instrumentations.length
    });
  } catch (outerErr) {
    delete g[INSTRUMENTATION_GUARD];
    delete g[INSTRUMENTATION_GUARD_LEGACY];
    delete g[BOOTSTRAP_GUARD];
    delete g[BOOTSTRAP_GUARD_LEGACY];
    logger.debug("Bootstrap auto-instrumentation failed open", { error: String(outerErr) });
  }
}
function resetAutoInstrumentations() {
  const g = getGlobalState();
  const logger = (0, import_logger.getLogger)();
  const teardowns = g[TEARDOWN_REGISTRY] ?? g[TEARDOWN_REGISTRY_LEGACY] ?? [];
  for (const teardown of teardowns) {
    try {
      const result = teardown();
      if (result && typeof result.catch === "function") {
        ;
        result.catch((err) => {
          logger.warn("Auto-instrumentation teardown rejected", { error: err });
        });
      }
    } catch (err) {
      logger.warn("Auto-instrumentation teardown threw", { error: err });
    }
  }
  const unregister = g[UNREGISTER_FN] ?? g[UNREGISTER_FN_LEGACY];
  if (typeof unregister === "function") {
    try {
      unregister();
    } catch (err) {
      logger.warn("Auto-instrumentation unregister threw", { error: err });
    }
  }
  delete g[INSTRUMENTATION_GUARD];
  delete g[INSTRUMENTATION_GUARD_LEGACY];
  delete g[BOOTSTRAP_GUARD];
  delete g[BOOTSTRAP_GUARD_LEGACY];
  delete g[TEARDOWN_REGISTRY];
  delete g[TEARDOWN_REGISTRY_LEGACY];
  delete g[UNREGISTER_FN];
  delete g[UNREGISTER_FN_LEGACY];
  delete g[ACTIVE_REGISTRY];
  delete g[ACTIVE_REGISTRY_LEGACY];
  pendingAsyncSetup = null;
  try {
    (0, import_event_emitter_patch.unpatchEventEmitter)();
  } catch (err) {
    logger.warn("EventEmitter unpatch threw", { error: err });
  }
  try {
    (0, import_http_lifecycle_guard.uninstallHttpLifecycleGuard)();
  } catch (err) {
    logger.warn("HTTP lifecycle guard uninstall threw", { error: err });
  }
}
function isRequestProtocolEnabled(request, httpEnabled, httpsEnabled) {
  let https = false;
  try {
    if (typeof request === "string" || request instanceof URL) {
      https = new URL(String(request)).protocol === "https:";
    } else if (request && typeof request === "object") {
      const value = request;
      const socket = value.socket;
      const agent = value.agent;
      const protocol = value.protocol ?? agent?.protocol;
      if (typeof protocol === "string") https = protocol.toLowerCase() === "https:";
      else if (socket?.encrypted === true) https = true;
      else {
        const candidate = value.href ?? value.origin;
        if (typeof candidate === "string") https = new URL(candidate).protocol === "https:";
      }
    }
  } catch {
  }
  return https ? httpsEnabled : httpEnabled;
}
function isInternalSdkUrl(target, ingest) {
  return target.origin === ingest.origin && target.pathname === ingest.pathname;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  BullMQInstrumentation,
  GraphQLInstrumentation,
  MongoDBInstrumentation,
  PrismaInstrumentation,
  RedisInstrumentation,
  registerAutoInstrumentations,
  registerBootstrapAutoInstrumentations,
  resetAutoInstrumentations,
  waitForPendingInstrumentations
});
