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
var instrumentation_exports = {};
__export(instrumentation_exports, {
  LynkTraceDrizzleLogger: () => import_drizzle.LynkTraceDrizzleLogger,
  LynkTraceMongooseInstrumentation: () => import_mongoose.LynkTraceMongooseInstrumentation,
  LynkTraceNodemailerInstrumentation: () => import_nodemailer.LynkTraceNodemailerInstrumentation,
  MongooseInstrumentation: () => import_mongoose.MongooseInstrumentation,
  NodemailerInstrumentation: () => import_nodemailer.NodemailerInstrumentation,
  applyIdempotentPatch: () => import_safe_wrapper.applyIdempotentPatch,
  createAMQPInstrumentation: () => import_amqplib.createAMQPInstrumentation,
  createAxiosInstrumentation: () => import_axios.createAxiosInstrumentation,
  createBullMQInstrumentation: () => import_bullmq.createBullMQInstrumentation,
  createCassandraInstrumentation: () => import_cassandra.createCassandraInstrumentation,
  createDNSInstrumentation: () => import_dns.createDNSInstrumentation,
  createDrizzleInstrumentation: () => import_drizzle.createDrizzleInstrumentation,
  createDynamoDBInstrumentation: () => import_dynamodb.createDynamoDBInstrumentation,
  createElasticsearchInstrumentation: () => import_elasticsearch.createElasticsearchInstrumentation,
  createGraphQLInstrumentation: () => import_graphql.createGraphQLInstrumentation,
  createGrpcInstrumentation: () => import_grpc.createGrpcInstrumentation,
  createIORedisInstrumentation: () => import_redis.createIORedisInstrumentation,
  createKafkaInstrumentation: () => import_kafka.createKafkaInstrumentation,
  createKnexInstrumentation: () => import_knex.createKnexInstrumentation,
  createMSSQLInstrumentation: () => import_mssql.createMSSQLInstrumentation,
  createMikroORMInstrumentation: () => import_mikro_orm.createMikroORMInstrumentation,
  createMongoDBInstrumentation: () => import_mongodb.createMongoDBInstrumentation,
  createMongooseInstrumentation: () => import_mongoose.createMongooseInstrumentation,
  createNestJSInstrumentation: () => import_nestjs.createNestJSInstrumentation,
  createNodemailerInstrumentation: () => import_nodemailer.createNodemailerInstrumentation,
  createPrismaInstrumentation: () => import_prisma.createPrismaInstrumentation,
  createPubSubInstrumentation: () => import_pubsub.createPubSubInstrumentation,
  createRedisInstrumentation: () => import_redis.createRedisInstrumentation,
  createRedisStatementSerializer: () => import_redis.createRedisStatementSerializer,
  createSQLiteInstrumentation: () => import_sqlite.createSQLiteInstrumentation,
  createSequelizeInstrumentation: () => import_sequelize.createSequelizeInstrumentation,
  createSqsSnsInstrumentation: () => import_sqs_sns.createSqsSnsInstrumentation,
  createTypeORMInstrumentation: () => import_typeorm.createTypeORMInstrumentation,
  expressErrorHandler: () => import_express.expressErrorHandler,
  instrumentPrismaClientInstance: () => import_prisma.instrumentPrismaClientInstance,
  lynktraceExpressErrorHandler: () => import_express.lynktraceExpressErrorHandler,
  lynktraceMiddleware: () => import_express.lynktraceMiddleware,
  lynktracePrismaExtension: () => import_prisma.lynktracePrismaExtension,
  registerAutoInstrumentations: () => import_auto_instrument.registerAutoInstrumentations,
  resetAutoInstrumentations: () => import_auto_instrument.resetAutoInstrumentations,
  resolveModuleSafe: () => import_safe_wrapper.resolveModuleSafe,
  sanitizeQueryStatement: () => import_safe_wrapper.sanitizeQueryStatement,
  withSafeSpan: () => import_safe_wrapper.withSafeSpan
});
module.exports = __toCommonJS(instrumentation_exports);
var import_auto_instrument = require("./auto-instrument.js");
var import_express = require("./express.js");
var import_graphql = require("./graphql.js");
var import_prisma = require("./prisma.js");
var import_mongodb = require("./mongodb.js");
var import_mongoose = require("./mongoose.js");
var import_redis = require("./redis.js");
var import_bullmq = require("./bullmq.js");
var import_axios = require("./axios.js");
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
var import_safe_wrapper = require("./safe-wrapper.js");
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  LynkTraceDrizzleLogger,
  LynkTraceMongooseInstrumentation,
  LynkTraceNodemailerInstrumentation,
  MongooseInstrumentation,
  NodemailerInstrumentation,
  applyIdempotentPatch,
  createAMQPInstrumentation,
  createAxiosInstrumentation,
  createBullMQInstrumentation,
  createCassandraInstrumentation,
  createDNSInstrumentation,
  createDrizzleInstrumentation,
  createDynamoDBInstrumentation,
  createElasticsearchInstrumentation,
  createGraphQLInstrumentation,
  createGrpcInstrumentation,
  createIORedisInstrumentation,
  createKafkaInstrumentation,
  createKnexInstrumentation,
  createMSSQLInstrumentation,
  createMikroORMInstrumentation,
  createMongoDBInstrumentation,
  createMongooseInstrumentation,
  createNestJSInstrumentation,
  createNodemailerInstrumentation,
  createPrismaInstrumentation,
  createPubSubInstrumentation,
  createRedisInstrumentation,
  createRedisStatementSerializer,
  createSQLiteInstrumentation,
  createSequelizeInstrumentation,
  createSqsSnsInstrumentation,
  createTypeORMInstrumentation,
  expressErrorHandler,
  instrumentPrismaClientInstance,
  lynktraceExpressErrorHandler,
  lynktraceMiddleware,
  lynktracePrismaExtension,
  registerAutoInstrumentations,
  resetAutoInstrumentations,
  resolveModuleSafe,
  sanitizeQueryStatement,
  withSafeSpan
});
