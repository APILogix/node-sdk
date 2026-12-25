"use strict";
const { pathToFileURL } = require('node:url');
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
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
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var auto_instrument_exports = {};
__export(auto_instrument_exports, {
  BullMQInstrumentation: () => BullMQInstrumentation,
  GraphQLInstrumentation: () => GraphQLInstrumentation,
  MongoDBInstrumentation: () => MongoDBInstrumentation,
  PrismaInstrumentation: () => PrismaInstrumentation,
  RedisInstrumentation: () => RedisInstrumentation,
  SUPPRESS_INNER_HTTP: () => import_axios2.SUPPRESS_INNER_HTTP,
  SUPPRESS_INNER_HTTP_LYNKTRACE: () => import_axios2.SUPPRESS_INNER_HTTP_LYNKTRACE,
  prepareBootstrap: () => prepareBootstrap,
  registerAutoInstrumentations: () => registerAutoInstrumentations,
  registerBootstrapAutoInstrumentations: () => registerBootstrapAutoInstrumentations,
  resetAutoInstrumentations: () => resetAutoInstrumentations,
  waitForPendingInstrumentations: () => waitForPendingInstrumentations
});
module.exports = __toCommonJS(auto_instrument_exports);
var import_node_module = require("node:module");
var import_lazy_require = require("../utils/lazy-require.js");
var import_runtime_modules = require("../core/runtime-modules.js");
var import_safe_wrapper = require("./safe-wrapper.js");
var import_client = require("../core/client.js");
var import_logger = require("../utils/logger.js");
var import_config_manager = require("../core/config-manager.js");
var import_entitlement_gate = require("../core/entitlement-gate.js");
var import_event_emitter_patch = require("./event-emitter-patch.js");
var import_http_lifecycle_guard = require("./http-lifecycle-guard.js");
var import_esm_loader = require("./esm-loader.js");
var import_api = require("@opentelemetry/api");
var import_axios = require("./axios.js");
var import_axios2 = require("./axios.js");
const import_meta = { url: pathToFileURL(__filename).href };
const _req = (0, import_node_module.createRequire)(import_meta.url);
function lazyRequire(specifier) {
  return (0, import_lazy_require.requireWithDiagnostics)(_req, specifier);
}
function getRegisterInstrumentations() {
  return lazyRequire("@opentelemetry/instrumentation").registerInstrumentations;
}
function getHttpInstrumentation() {
  return lazyRequire("@opentelemetry/instrumentation-http").HttpInstrumentation;
}
const SDK_IGNORED_EXPRESS_LAYERS = [
  "middleware - lynktraceExpressMiddleware",
  "middleware - pulseExpressMiddleware"
];
function getExpressInstrumentation() {
  return lazyRequire("@opentelemetry/instrumentation-express").ExpressInstrumentation;
}
function getFastifyOtelInstrumentation() {
  return lazyRequire("@fastify/otel").FastifyOtelInstrumentation;
}
function getUndiciInstrumentation() {
  return lazyRequire("@opentelemetry/instrumentation-undici").UndiciInstrumentation;
}
function getMongoDBInstrumentation() {
  return lazyRequire("@opentelemetry/instrumentation-mongodb").MongoDBInstrumentation;
}
function getRedisInstrumentation() {
  return lazyRequire("@opentelemetry/instrumentation-redis").RedisInstrumentation;
}
function getPrismaInstrumentation() {
  return lazyRequire("@prisma/instrumentation").PrismaInstrumentation;
}
function getBullMQInstrumentation() {
  return lazyRequire("opentelemetry-instrumentation-bullmq").BullMQInstrumentation;
}
let _axiosMod = null;
function getAxiosMod() {
  if (!_axiosMod) _axiosMod = lazyRequire("./axios.js");
  return _axiosMod;
}
let _pgMod = null;
function getPgMod() {
  if (!_pgMod) _pgMod = lazyRequire("./pg.js");
  return _pgMod;
}
let _mysqlMod = null;
function getMysqlMod() {
  if (!_mysqlMod) _mysqlMod = lazyRequire("./mysql.js");
  return _mysqlMod;
}
let _mongodbMod = null;
function getMongodbMod() {
  if (!_mongodbMod) _mongodbMod = lazyRequire("./mongodb.js");
  return _mongodbMod;
}
let _mongooseMod = null;
function getMongooseMod() {
  if (!_mongooseMod) _mongooseMod = lazyRequire("./mongoose.js");
  return _mongooseMod;
}
let _redisMod = null;
function getRedisMod() {
  if (!_redisMod) _redisMod = lazyRequire("./redis.js");
  return _redisMod;
}
let _bullmqMod = null;
function getBullmqMod() {
  if (!_bullmqMod) _bullmqMod = lazyRequire("./bullmq.js");
  return _bullmqMod;
}
let _graphqlMod = null;
function getGraphqlMod() {
  if (!_graphqlMod) _graphqlMod = lazyRequire("./graphql.js");
  return _graphqlMod;
}
let _prismaMod = null;
function getPrismaMod() {
  if (!_prismaMod) _prismaMod = lazyRequire("./prisma.js");
  return _prismaMod;
}
let _nodemailerMod = null;
function getNodemailerMod() {
  if (!_nodemailerMod) _nodemailerMod = lazyRequire("./nodemailer.js");
  return _nodemailerMod;
}
let _dynamodbMod = null;
function getDynamodbMod() {
  if (!_dynamodbMod) _dynamodbMod = lazyRequire("./dynamodb.js");
  return _dynamodbMod;
}
let _cassandraMod = null;
function getCassandraMod() {
  if (!_cassandraMod) _cassandraMod = lazyRequire("./cassandra.js");
  return _cassandraMod;
}
let _elasticsearchMod = null;
function getElasticsearchMod() {
  if (!_elasticsearchMod) _elasticsearchMod = lazyRequire("./elasticsearch.js");
  return _elasticsearchMod;
}
let _mssqlMod = null;
function getMssqlMod() {
  if (!_mssqlMod) _mssqlMod = lazyRequire("./mssql.js");
  return _mssqlMod;
}
let _sqliteMod = null;
function getSqliteMod() {
  if (!_sqliteMod) _sqliteMod = lazyRequire("./sqlite.js");
  return _sqliteMod;
}
let _typeormMod = null;
function getTypeormMod() {
  if (!_typeormMod) _typeormMod = lazyRequire("./typeorm.js");
  return _typeormMod;
}
let _drizzleMod = null;
function getDrizzleMod() {
  if (!_drizzleMod) _drizzleMod = lazyRequire("./drizzle.js");
  return _drizzleMod;
}
let _mikroOrmMod = null;
function getMikroOrmMod() {
  if (!_mikroOrmMod) _mikroOrmMod = lazyRequire("./mikro-orm.js");
  return _mikroOrmMod;
}
let _sequelizeMod = null;
function getSequelizeMod() {
  if (!_sequelizeMod) _sequelizeMod = lazyRequire("./sequelize.js");
  return _sequelizeMod;
}
let _knexMod = null;
function getKnexMod() {
  if (!_knexMod) _knexMod = lazyRequire("./knex.js");
  return _knexMod;
}
let _kafkaMod = null;
function getKafkaMod() {
  if (!_kafkaMod) _kafkaMod = lazyRequire("./kafka.js");
  return _kafkaMod;
}
let _amqplibMod = null;
function getAmqplibMod() {
  if (!_amqplibMod) _amqplibMod = lazyRequire("./amqplib.js");
  return _amqplibMod;
}
let _sqsSnsMod = null;
function getSqsSnsMod() {
  if (!_sqsSnsMod) _sqsSnsMod = lazyRequire("./sqs-sns.js");
  return _sqsSnsMod;
}
let _pubsubMod = null;
function getPubsubMod() {
  if (!_pubsubMod) _pubsubMod = lazyRequire("./pubsub.js");
  return _pubsubMod;
}
let _grpcMod = null;
function getGrpcMod() {
  if (!_grpcMod) _grpcMod = lazyRequire("./grpc.js");
  return _grpcMod;
}
let _nestjsMod = null;
function getNestjsMod() {
  if (!_nestjsMod) _nestjsMod = lazyRequire("./nestjs.js");
  return _nestjsMod;
}
let _dnsMod = null;
function getDnsMod() {
  if (!_dnsMod) _dnsMod = lazyRequire("./dns.js");
  return _dnsMod;
}
let _traceAggregatorMod = null;
function getTraceAggregator() {
  if (!_traceAggregatorMod) _traceAggregatorMod = lazyRequire("../tracing/trace-aggregator.js");
  return _traceAggregatorMod.getTraceAggregator();
}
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
  const nodemailerEnabled = isPluginActive("nodemailer");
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
    nodemailer: nodemailerEnabled && automaticTracingAllowed,
    eventEmitterPatch: eventEmitterPatchEnabled && contextBindingAllowed,
    fastifyConfig: {
      captureHooks: fastifyConfig.captureHooks,
      captureValidationErrors: fastifyConfig.captureValidationErrors
    },
    captureConfig
  };
}
const BOOTSTRAP_TARGETS = {
  express: ["express"],
  fastify: ["fastify"],
  axios: ["axios"],
  graphql: ["graphql"],
  prisma: ["@prisma/client"],
  mongodb: ["mongodb"],
  mongoose: ["mongoose"],
  redis: ["redis"],
  ioredis: ["ioredis"],
  redisAny: ["redis", "ioredis"],
  bullmq: ["bullmq"],
  pg: ["pg"],
  mysql2: ["mysql2"],
  nodemailer: ["nodemailer"],
  nestjs: ["@nestjs/core"],
  dynamodb: ["@aws-sdk/client-dynamodb"],
  cassandra: ["cassandra-driver"],
  elasticsearch: ["@elastic/elasticsearch", "@opensearch-project/opensearch"],
  mssql: ["mssql"],
  sqlite: ["better-sqlite3", "sqlite3"],
  typeorm: ["typeorm"],
  drizzle: ["drizzle-orm"],
  mikroorm: ["@mikro-orm/core"],
  sequelize: ["sequelize"],
  knex: ["knex"],
  kafkajs: ["kafkajs"],
  amqplib: ["amqplib"],
  sqs_sns: ["@aws-sdk/client-sqs", "@aws-sdk/client-sns"],
  pubsub: ["@google-cloud/pubsub"],
  grpc: ["@grpc/grpc-js"]
};
function isTargetPackagePresent(candidates, globalName) {
  if (globalName && globalThis[globalName]) return true;
  let cwdReq = null;
  try {
    cwdReq = (0, import_node_module.createRequire)(process.cwd() + "/package.json");
  } catch {
  }
  const requirements = cwdReq ? [cwdReq, _req] : [_req];
  for (const moduleName of candidates) {
    for (const req of requirements) {
      try {
        req.resolve(moduleName);
        return true;
      } catch (error) {
        if (error?.code === "ERR_PACKAGE_PATH_NOT_EXPORTED") return true;
      }
    }
  }
  return false;
}
let adaptersLoaded = false;
async function prepareBootstrap(cancelled) {
  const g = getGlobalState();
  if (adaptersLoaded || !(0, import_lazy_require.checkNodeRuntime)() || g[INSTRUMENTATION_GUARD] || g[INSTRUMENTATION_GUARD_LEGACY]) return false;
  if (isTargetPackagePresent(BOOTSTRAP_TARGETS.pg)) {
    try {
      _pgMod ??= await import("./pg.js");
    } catch {
    }
    await new Promise((resolve) => setImmediate(resolve));
  }
  const loaders = [
    { load: getRegisterInstrumentations },
    { load: getHttpInstrumentation },
    { load: getExpressInstrumentation, targets: BOOTSTRAP_TARGETS.express },
    { load: getFastifyOtelInstrumentation, targets: BOOTSTRAP_TARGETS.fastify },
    { load: getUndiciInstrumentation },
    { load: getGraphqlMod, targets: BOOTSTRAP_TARGETS.graphql },
    { load: getPrismaMod, targets: BOOTSTRAP_TARGETS.prisma },
    { load: getMongodbMod, targets: BOOTSTRAP_TARGETS.mongodb },
    { load: getMongooseMod, targets: BOOTSTRAP_TARGETS.mongoose, globalName: "mongoose" },
    { load: getRedisMod, targets: BOOTSTRAP_TARGETS.redisAny },
    { load: getBullmqMod, targets: BOOTSTRAP_TARGETS.bullmq },
    { load: getMysqlMod, targets: BOOTSTRAP_TARGETS.mysql2 },
    { load: getNodemailerMod, targets: BOOTSTRAP_TARGETS.nodemailer },
    { load: getNestjsMod, targets: BOOTSTRAP_TARGETS.nestjs },
    { load: getDynamodbMod, targets: BOOTSTRAP_TARGETS.dynamodb },
    { load: getCassandraMod, targets: BOOTSTRAP_TARGETS.cassandra },
    { load: getElasticsearchMod, targets: BOOTSTRAP_TARGETS.elasticsearch },
    { load: getMssqlMod, targets: BOOTSTRAP_TARGETS.mssql },
    { load: getSqliteMod, targets: BOOTSTRAP_TARGETS.sqlite },
    { load: getTypeormMod, targets: BOOTSTRAP_TARGETS.typeorm },
    { load: getDrizzleMod, targets: BOOTSTRAP_TARGETS.drizzle },
    { load: getMikroOrmMod, targets: BOOTSTRAP_TARGETS.mikroorm },
    { load: getSequelizeMod, targets: BOOTSTRAP_TARGETS.sequelize },
    { load: getKnexMod, targets: BOOTSTRAP_TARGETS.knex },
    { load: getKafkaMod, targets: BOOTSTRAP_TARGETS.kafkajs },
    { load: getAmqplibMod, targets: BOOTSTRAP_TARGETS.amqplib },
    { load: getSqsSnsMod, targets: BOOTSTRAP_TARGETS.sqs_sns },
    { load: getPubsubMod, targets: BOOTSTRAP_TARGETS.pubsub },
    { load: getGrpcMod, targets: BOOTSTRAP_TARGETS.grpc }
  ];
  let slice = performance.now();
  for (const entry of loaders) {
    if (cancelled()) return false;
    if (entry.targets && !isTargetPackagePresent(entry.targets, entry.globalName)) continue;
    try {
      entry.load();
    } catch {
    }
    if (performance.now() - slice >= 8) {
      await new Promise((resolve) => setImmediate(resolve));
      slice = performance.now();
    }
  }
  if (cancelled()) return false;
  try {
    (0, import_esm_loader.registerEsmLoaderHooks)();
  } catch {
  }
  await new Promise((resolve) => setImmediate(resolve));
  adaptersLoaded = true;
  return true;
}
const LYNKTRACE_INSTRUMENTED = /* @__PURE__ */ Symbol.for("lynktrace.instrumented");
const instrumentedTargets = /* @__PURE__ */ new Set();
const sdkOwnedModules = /* @__PURE__ */ new Set();
const sdkResetFunctions = /* @__PURE__ */ new Map();
function getWrappableFunctions(name) {
  const fns = [];
  try {
    if (name === "http") {
      const httpMod = _req("node:http");
      const httpsMod = _req("node:https");
      if (httpMod?.request) fns.push(httpMod.request);
      if (httpMod?.get) fns.push(httpMod.get);
      if (httpsMod?.request) fns.push(httpsMod.request);
    } else if (name === "express" && typeof require !== "undefined" && require.cache) {
      const expPath = Object.keys(require.cache).find((k) => k.replace(/\\/g, "/").includes("express/lib/application.js"));
      const app = expPath ? require.cache[expPath]?.exports : void 0;
      if (app?.use) fns.push(app.use);
      if (app?.handle) fns.push(app.handle);
    }
  } catch {
  }
  return fns;
}
function getMarkerTargets(name) {
  const targets = [];
  try {
    if (name === "http") {
      const httpMod = _req("node:http");
      const httpsMod = _req("node:https");
      if (httpMod && typeof httpMod === "object") targets.push(httpMod);
      if (httpsMod && typeof httpsMod === "object") targets.push(httpsMod);
    } else if (name === "express" && typeof require !== "undefined" && require.cache) {
      const expPath = Object.keys(require.cache).find((k) => k.replace(/\\/g, "/").includes("express/lib/application.js"));
      const app = expPath ? require.cache[expPath]?.exports : void 0;
      if (app && typeof app === "object") targets.push(app);
    } else if (name === "undici") {
      const dc = _req("node:diagnostics_channel");
      const ch = dc?.channel?.("undici:request:create");
      if (ch && typeof ch === "object") targets.push(ch);
    }
  } catch {
  }
  return targets;
}
function markModuleInstrumented(name) {
  sdkOwnedModules.add(name);
  sdkResetFunctions.delete(name);
  for (const target of getMarkerTargets(name)) {
    try {
      ;
      target[LYNKTRACE_INSTRUMENTED] = true;
      instrumentedTargets.add(target);
    } catch {
    }
  }
}
function clearInstrumentedMarkers() {
  for (const name of sdkOwnedModules) {
    if (name === "http" || name === "express") {
      sdkResetFunctions.set(name, new Set(getWrappableFunctions(name)));
    }
  }
  sdkOwnedModules.clear();
  for (const target of instrumentedTargets) {
    try {
      delete target[LYNKTRACE_INSTRUMENTED];
    } catch {
    }
  }
  instrumentedTargets.clear();
  for (const name of ["http", "express", "undici"]) {
    for (const target of getMarkerTargets(name)) {
      try {
        delete target[LYNKTRACE_INSTRUMENTED];
      } catch {
      }
    }
  }
}
function isModuleAlreadyInstrumented(name) {
  try {
    if (name === "http" || name === "express" || name === "undici") {
      if (getMarkerTargets(name).some(
        (target) => Boolean(target[LYNKTRACE_INSTRUMENTED])
      )) {
        return true;
      }
      if (name === "http" || name === "express") {
        const allowStale = sdkResetFunctions.get(name);
        return getWrappableFunctions(name).some(
          (fn) => Boolean(fn?.__wrapped) && !allowStale?.has(fn)
        );
      }
    }
  } catch {
  }
  return false;
}
function createHttpInstrumentationInstance(httpEnabled, httpsEnabled) {
  const HttpInstrumentation = getHttpInstrumentation();
  return new HttpInstrumentation({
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
  const UndiciInstrumentation = getUndiciInstrumentation();
  return new UndiciInstrumentation({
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
  if (!(0, import_lazy_require.checkNodeRuntime)()) return;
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
      const isEnabled = name === "http" ? Boolean(resolved.http || resolved.https) : name === "mongoose" ? Boolean(resolved.mongodb) : name === "ioredis" ? Boolean(resolved.redis) : name === "sqs_sns" ? Boolean(resolved.sqs || resolved.sns) : Boolean(resolved[name]);
      if (name === "sqs_sns" && typeof inst.updateConfig === "function") {
        try {
          inst.updateConfig(resolved.sqs, resolved.sns);
        } catch {
        }
      }
      if (!isEnabled) {
        if (typeof inst.disable === "function") {
          try {
            ;
            inst.disable();
          } catch {
          }
        }
      } else {
        if (typeof inst.enable === "function" && (typeof inst.isEnabled !== "function" || !inst.isEnabled())) {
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
    if (resolved.axios && !registry2.axios && isTargetPackagePresent(BOOTSTRAP_TARGETS.axios)) {
      const axiosInstrumentation = getAxiosMod().createAxiosInstrumentation(true, {
        captureRequestData: resolved.captureConfig.body,
        captureResponseData: resolved.captureConfig.response
      }, resolved.captureConfig);
      if (axiosInstrumentation) {
        if (!Array.isArray(g[TEARDOWN_REGISTRY])) {
          g[TEARDOWN_REGISTRY] = Array.isArray(g[TEARDOWN_REGISTRY_LEGACY]) ? g[TEARDOWN_REGISTRY_LEGACY] : [];
        }
        g[TEARDOWN_REGISTRY_LEGACY] = g[TEARDOWN_REGISTRY];
        g[TEARDOWN_REGISTRY].push(axiosInstrumentation.teardown);
        registry2.axios = axiosInstrumentation;
        pendingAsyncSetup = axiosInstrumentation.setup().catch((err) => {
          logger.warn("Axios instrumentation setup failed", { error: String(err) });
        });
      }
    }
    if (resolved.eventEmitterPatch) {
      try {
        (0, import_event_emitter_patch.patchEventEmitter)();
      } catch {
      }
    }
    try {
      (0, import_http_lifecycle_guard.installHttpLifecycleGuard)();
    } catch {
    }
    logger.debug("Auto-instrumentations upgraded from bootstrap with remote config", {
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
  const existingTeardowns = [
    ...Array.isArray(g[TEARDOWN_REGISTRY]) ? g[TEARDOWN_REGISTRY] : [],
    ...Array.isArray(g[TEARDOWN_REGISTRY_LEGACY]) && g[TEARDOWN_REGISTRY_LEGACY] !== g[TEARDOWN_REGISTRY] ? g[TEARDOWN_REGISTRY_LEGACY] : []
  ];
  g[TEARDOWN_REGISTRY] = existingTeardowns;
  g[TEARDOWN_REGISTRY_LEGACY] = existingTeardowns;
  try {
    (0, import_esm_loader.registerEsmLoaderHooks)();
  } catch (err) {
    logger.debug("ESM loader hooks registration failed", { error: String(err) });
  }
  const registry = {};
  const safeRegister = (name, factory) => {
    if (isModuleAlreadyInstrumented(name)) {
      logger.debug(`Auto-instrumentation skipped for ${name}: already instrumented by host`);
      return;
    }
    try {
      const inst = factory();
      if (inst) {
        registry[name] = inst;
        markModuleInstrumented(name);
      } else {
        const stop = (0, import_safe_wrapper.deferModuleInstrumentation)(name, factory, () => {
        });
        g[TEARDOWN_REGISTRY].push(stop);
        if (stop.isEnabled) {
          registry[name] = stop;
          markModuleInstrumented(name);
        }
      }
    } catch (err) {
      logger.error(`[AutoInstrument] Failed to register auto-instrumentation '${name}': ${err?.message}`, { instrumentation: name, error: err, nodeVersion: process.version });
    }
  };
  if (resolved.http || resolved.https) {
    safeRegister("http", () => createHttpInstrumentationInstance(resolved.http, resolved.https));
  }
  if (resolved.express && isTargetPackagePresent(BOOTSTRAP_TARGETS.express)) {
    safeRegister("express", () => {
      const ExpressInstrumentation = getExpressInstrumentation();
      return new ExpressInstrumentation({ ignoreLayers: SDK_IGNORED_EXPRESS_LAYERS });
    });
  }
  if (resolved.fastify && isTargetPackagePresent(BOOTSTRAP_TARGETS.fastify)) {
    safeRegister("fastify", () => {
      const FastifyOtelInstrumentation = getFastifyOtelInstrumentation();
      return new FastifyOtelInstrumentation({
        registerOnInitialization: true,
        instrumentHooks: resolved.fastifyConfig.captureHooks
      });
    });
  }
  if (resolved.undici) {
    safeRegister("undici", () => createUndiciInstrumentationInstance());
  }
  if (resolved.graphql && isTargetPackagePresent(BOOTSTRAP_TARGETS.graphql)) {
    safeRegister("graphql", () => getGraphqlMod().createGraphQLInstrumentation(resolved.graphqlConfig, resolved.graphqlConfig));
  }
  if (resolved.prisma && isTargetPackagePresent(BOOTSTRAP_TARGETS.prisma)) {
    safeRegister("prisma", () => getPrismaMod().createPrismaInstrumentation(resolved.prismaConfig, resolved.prismaConfig));
  }
  if (resolved.mongodb) {
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.mongodb)) {
      safeRegister("mongodb", () => getMongodbMod().createMongoDBInstrumentation(
        true,
        { enhancedDatabaseReporting: resolved.captureConfig.body, requireParentSpan: false },
        resolved.captureConfig
      ));
    }
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.mongoose, "mongoose")) {
      safeRegister("mongoose", () => getMongooseMod().createMongooseInstrumentation(true, resolved.captureConfig));
    }
  }
  if (resolved.redis) {
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.redis)) {
      safeRegister("redis", () => getRedisMod().createRedisInstrumentation(true, resolved.redisConfig, resolved.captureConfig));
    }
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.ioredis)) {
      safeRegister("ioredis", () => getRedisMod().createIORedisInstrumentation(true, resolved.redisConfig, resolved.captureConfig));
    }
  }
  if (resolved.bullmq && isTargetPackagePresent(BOOTSTRAP_TARGETS.bullmq)) {
    safeRegister("bullmq", () => getBullmqMod().createBullMQInstrumentation(true, resolved.bullmqConfig, resolved.captureConfig));
  }
  if (resolved.axios && isTargetPackagePresent(BOOTSTRAP_TARGETS.axios)) {
    try {
      const axiosInstrumentation = getAxiosMod().createAxiosInstrumentation(true, {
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
  if (resolved.pg && isTargetPackagePresent(BOOTSTRAP_TARGETS.pg)) {
    safeRegister("pg", () => getPgMod().createPgInstrumentation(
      true,
      { captureQueries: resolved.pgConfig.captureQueries, captureParams: resolved.pgConfig.captureParams, requireParentSpan: false },
      resolved.captureConfig
    ));
  }
  if (resolved.mysql2 && isTargetPackagePresent(BOOTSTRAP_TARGETS.mysql2)) {
    safeRegister("mysql2", () => getMysqlMod().createMySQLInstrumentation(
      true,
      { captureQueries: resolved.mysql2Config.captureQueries },
      resolved.captureConfig
    ));
  }
  if (resolved.nodemailer && isTargetPackagePresent(BOOTSTRAP_TARGETS.nodemailer)) {
    safeRegister("nodemailer", () => getNodemailerMod().createNodemailerInstrumentation(
      true,
      {},
      resolved.captureConfig
    ));
  }
  if (resolved.dynamodb && isTargetPackagePresent(BOOTSTRAP_TARGETS.dynamodb)) {
    safeRegister("dynamodb", () => getDynamodbMod().createDynamoDBInstrumentation(true, resolved.dynamodbConfig, resolved.captureConfig));
  }
  if (resolved.cassandra && isTargetPackagePresent(BOOTSTRAP_TARGETS.cassandra)) {
    safeRegister("cassandra", () => getCassandraMod().createCassandraInstrumentation(true, resolved.cassandraConfig, resolved.captureConfig));
  }
  if (resolved.elasticsearch && isTargetPackagePresent(BOOTSTRAP_TARGETS.elasticsearch)) {
    safeRegister("elasticsearch", () => getElasticsearchMod().createElasticsearchInstrumentation(true, resolved.elasticsearchConfig, resolved.captureConfig));
  }
  if (resolved.mssql && isTargetPackagePresent(BOOTSTRAP_TARGETS.mssql)) {
    safeRegister("mssql", () => getMssqlMod().createMSSQLInstrumentation(true, resolved.mssqlConfig, resolved.captureConfig));
  }
  if (resolved.sqlite && isTargetPackagePresent(BOOTSTRAP_TARGETS.sqlite)) {
    safeRegister("sqlite", () => getSqliteMod().createSQLiteInstrumentation(true, resolved.sqliteConfig, resolved.captureConfig));
  }
  if (resolved.typeorm && isTargetPackagePresent(BOOTSTRAP_TARGETS.typeorm)) {
    safeRegister("typeorm", () => getTypeormMod().createTypeORMInstrumentation(true, resolved.typeormConfig, resolved.captureConfig));
  }
  if (resolved.drizzle && isTargetPackagePresent(BOOTSTRAP_TARGETS.drizzle)) {
    safeRegister("drizzle", () => getDrizzleMod().createDrizzleInstrumentation(true, resolved.drizzleConfig, resolved.captureConfig));
  }
  if (resolved.mikroorm && isTargetPackagePresent(BOOTSTRAP_TARGETS.mikroorm)) {
    safeRegister("mikroorm", () => getMikroOrmMod().createMikroORMInstrumentation(true));
  }
  if (resolved.sequelize && isTargetPackagePresent(BOOTSTRAP_TARGETS.sequelize)) {
    safeRegister("sequelize", () => getSequelizeMod().createSequelizeInstrumentation(true));
  }
  if (resolved.knex && isTargetPackagePresent(BOOTSTRAP_TARGETS.knex)) {
    safeRegister("knex", () => getKnexMod().createKnexInstrumentation(true));
  }
  if (resolved.kafkajs && isTargetPackagePresent(BOOTSTRAP_TARGETS.kafkajs)) {
    safeRegister("kafkajs", () => getKafkaMod().createKafkaInstrumentation(true, resolved.kafkaConfig, resolved.captureConfig));
  }
  if (resolved.amqplib && isTargetPackagePresent(BOOTSTRAP_TARGETS.amqplib)) {
    safeRegister("amqplib", () => getAmqplibMod().createAMQPInstrumentation(true, resolved.amqpConfig, resolved.captureConfig));
  }
  if (resolved.sqs || resolved.sns) {
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.sqs_sns)) {
      safeRegister("sqs_sns", () => getSqsSnsMod().createSqsSnsInstrumentation(resolved.sqs, resolved.sns));
    }
  }
  if (resolved.pubsub && isTargetPackagePresent(BOOTSTRAP_TARGETS.pubsub)) {
    safeRegister("pubsub", () => getPubsubMod().createPubSubInstrumentation(true));
  }
  if (resolved.grpc && isTargetPackagePresent(BOOTSTRAP_TARGETS.grpc)) {
    safeRegister("grpc", () => getGrpcMod().createGrpcInstrumentation(true));
  }
  if (resolved.nestjs && isTargetPackagePresent(BOOTSTRAP_TARGETS.nestjs)) {
    safeRegister("nestjs", () => getNestjsMod().createNestJSInstrumentation(true));
  }
  if (resolved.dns) {
    safeRegister("dns", () => getDnsMod().createDNSInstrumentation(true));
  }
  g[ACTIVE_REGISTRY] = registry;
  g[ACTIVE_REGISTRY_LEGACY] = registry;
  const otelInstrumentations = Object.values(registry).filter(
    (inst) => Boolean(inst && typeof inst.setTracerProvider === "function")
  );
  if (otelInstrumentations.length > 0) {
    try {
      const registerInstrumentations = getRegisterInstrumentations();
      const unreg = registerInstrumentations({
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
  logger.debug("Auto-instrumentations registered (remote-config-driven)", {
    count: otelInstrumentations.length,
    mongodb: resolved.mongodb,
    pg: resolved.pg,
    prisma: resolved.prisma
  });
}
function registerBootstrapAutoInstrumentations() {
  if (!(0, import_lazy_require.checkNodeRuntime)()) return;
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
      if (isModuleAlreadyInstrumented(name)) {
        logger.debug(`Bootstrap auto-instrumentation skipped for ${name}: already instrumented by host`);
        return;
      }
      try {
        const inst = factory();
        if (inst) {
          registry[name] = inst;
          markModuleInstrumented(name);
        } else {
          const stop = (0, import_safe_wrapper.deferModuleInstrumentation)(name, factory, () => {
          });
          g[TEARDOWN_REGISTRY].push(stop);
          if (stop.isEnabled) {
            registry[name] = stop;
            markModuleInstrumented(name);
          }
        }
      } catch (err) {
        logger.error(`[AutoInstrument] Failed to register bootstrap auto-instrumentation '${name}': ${err?.message}`, { instrumentation: name, error: err, nodeVersion: process.version });
      }
    };
    safeRegister("http", () => createHttpInstrumentationInstance(true, true));
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.express)) {
      safeRegister("express", () => {
        const ExpressInstrumentation = getExpressInstrumentation();
        return new ExpressInstrumentation({ ignoreLayers: SDK_IGNORED_EXPRESS_LAYERS });
      });
    }
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.fastify)) {
      safeRegister("fastify", () => {
        const FastifyOtelInstrumentation = getFastifyOtelInstrumentation();
        return new FastifyOtelInstrumentation({
          registerOnInitialization: true,
          instrumentHooks: true
        });
      });
    }
    safeRegister("undici", () => createUndiciInstrumentationInstance());
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.graphql)) {
      safeRegister("graphql", () => getGraphqlMod().createGraphQLInstrumentation(true, { enabled: true, captureResolvers: true }));
    }
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.prisma)) {
      safeRegister("prisma", () => getPrismaMod().createPrismaInstrumentation(true, { enabled: true, captureQueries: true, captureParams: false }));
    }
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.mongodb)) {
      safeRegister("mongodb", () => getMongodbMod().createMongoDBInstrumentation(true, { enhancedDatabaseReporting: false, requireParentSpan: false }, captureConfig));
    }
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.mongoose, "mongoose")) {
      safeRegister("mongoose", () => getMongooseMod().createMongooseInstrumentation(true, captureConfig));
    }
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.redis)) {
      safeRegister("redis", () => getRedisMod().createRedisInstrumentation(true, {}, captureConfig));
    }
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.ioredis)) {
      safeRegister("ioredis", () => getRedisMod().createIORedisInstrumentation(true, {}, captureConfig));
    }
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.bullmq)) {
      safeRegister("bullmq", () => getBullmqMod().createBullMQInstrumentation(
        true,
        {
          enabled: true,
          emitCreateSpansForBulk: true,
          emitCreateSpansForFlow: true,
          requireParentSpanForPublish: false
        },
        captureConfig
      ));
    }
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.pg)) {
      safeRegister("pg", () => getPgMod().createPgInstrumentation(true, { captureQueries: false, captureParams: false, requireParentSpan: false }, captureConfig));
    }
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.mysql2)) {
      safeRegister("mysql2", () => getMysqlMod().createMySQLInstrumentation(true, { captureQueries: false }, captureConfig));
    }
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.nodemailer)) {
      safeRegister("nodemailer", () => getNodemailerMod().createNodemailerInstrumentation(true, {}, captureConfig));
    }
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.dynamodb)) {
      safeRegister("dynamodb", () => getDynamodbMod().createDynamoDBInstrumentation(true, { captureQueries: false, captureParams: false }, captureConfig));
    }
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.cassandra)) {
      safeRegister("cassandra", () => getCassandraMod().createCassandraInstrumentation(true, { captureQueries: false, captureParams: false }, captureConfig));
    }
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.elasticsearch)) {
      safeRegister("elasticsearch", () => getElasticsearchMod().createElasticsearchInstrumentation(true, { captureQueries: false }, captureConfig));
    }
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.mssql)) {
      safeRegister("mssql", () => getMssqlMod().createMSSQLInstrumentation(true, { captureQueries: false, captureParams: false }, captureConfig));
    }
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.sqlite)) {
      safeRegister("sqlite", () => getSqliteMod().createSQLiteInstrumentation(true, { captureQueries: false, captureParams: false }, captureConfig));
    }
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.typeorm)) {
      safeRegister("typeorm", () => getTypeormMod().createTypeORMInstrumentation(true, { captureQueries: false, captureParams: false }, captureConfig));
    }
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.drizzle)) {
      safeRegister("drizzle", () => getDrizzleMod().createDrizzleInstrumentation(true, { captureQueries: false, captureParams: false }, captureConfig));
    }
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.mikroorm)) {
      safeRegister("mikroorm", () => getMikroOrmMod().createMikroORMInstrumentation(true));
    }
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.sequelize)) {
      safeRegister("sequelize", () => getSequelizeMod().createSequelizeInstrumentation(true));
    }
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.knex)) {
      safeRegister("knex", () => getKnexMod().createKnexInstrumentation(true));
    }
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.kafkajs)) {
      safeRegister("kafkajs", () => getKafkaMod().createKafkaInstrumentation(true, { emitConsumerBatchSpans: true, captureMessageKey: false }, captureConfig));
    }
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.amqplib)) {
      safeRegister("amqplib", () => getAmqplibMod().createAMQPInstrumentation(true, { captureMessageData: false }, captureConfig));
    }
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.sqs_sns)) {
      safeRegister("sqs_sns", () => getSqsSnsMod().createSqsSnsInstrumentation(true, true));
    }
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.pubsub)) {
      safeRegister("pubsub", () => getPubsubMod().createPubSubInstrumentation(true));
    }
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.grpc)) {
      safeRegister("grpc", () => getGrpcMod().createGrpcInstrumentation(true));
    }
    if (isTargetPackagePresent(BOOTSTRAP_TARGETS.nestjs)) {
      safeRegister("nestjs", () => getNestjsMod().createNestJSInstrumentation(true));
    }
    const instrumentations = Object.values(registry).filter(
      (inst) => Boolean(inst && typeof inst.setTracerProvider === "function")
    );
    if (instrumentations.length > 0) {
      try {
        const registerInstrumentations = getRegisterInstrumentations();
        const unreg = registerInstrumentations({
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
  clearInstrumentedMarkers();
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
const GraphQLInstrumentation = new Proxy({}, { get: (_, p) => getGraphqlMod().GraphQLInstrumentation?.[p] });
const MongoDBInstrumentation = new Proxy({}, { get: (_, p) => getMongoDBInstrumentation()?.[p] });
const RedisInstrumentation = new Proxy({}, { get: (_, p) => getRedisInstrumentation()?.[p] });
const PrismaInstrumentation = new Proxy({}, { get: (_, p) => getPrismaInstrumentation()?.[p] });
const BullMQInstrumentation = new Proxy({}, { get: (_, p) => getBullMQInstrumentation()?.[p] });
import_runtime_modules.runtimeModules.autoInstrument = { resetAutoInstrumentations };
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  BullMQInstrumentation,
  GraphQLInstrumentation,
  MongoDBInstrumentation,
  PrismaInstrumentation,
  RedisInstrumentation,
  SUPPRESS_INNER_HTTP,
  SUPPRESS_INNER_HTTP_LYNKTRACE,
  prepareBootstrap,
  registerAutoInstrumentations,
  registerBootstrapAutoInstrumentations,
  resetAutoInstrumentations,
  waitForPendingInstrumentations
});
