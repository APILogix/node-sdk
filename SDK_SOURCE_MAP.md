# SDK source inventory

Scanned 169 source files and 172 TypeScript test and fixture files. Regenerate with node scripts/sdk-source-map.mjs.

Names are directly exported declarations. The test column counts static relative imports and re-exports from the test tree. It excludes indirect coverage. Selected calls and constructors show where to review allocation, serialization, timers, listeners, synchronous I/O and cleanup. A match alone does not imply a defect.

|Source|Declarations|Direct test files|Selected operations and line numbers|
|---|---|---:|---|
|[src/capture/captureCronCheckIn.ts](src/capture/captureCronCheckIn.ts)|CronCheckInOptions, captureCronCheckIn|0||
|[src/capture/captureEvent.ts](src/capture/captureEvent.ts)|captureEvent|0||
|[src/capture/captureException.ts](src/capture/captureException.ts)|CaptureExceptionOptions, captureException|13||
|[src/capture/captureLog.ts](src/capture/captureLog.ts)|CaptureLogLevel, captureLog|1||
|[src/capture/captureMessage.ts](src/capture/captureMessage.ts)|captureMessage|7||
|[src/capture/captureMetric.ts](src/capture/captureMetric.ts)|captureMetric, incrementCounter, setGauge, recordHistogram, addUpDownCounter|8||
|[src/capture/captureProfile.ts](src/capture/captureProfile.ts)|startProfile, stopProfile, startHeapProfile, stopHeapProfile|0||
|[src/capture/captureRequest.ts](src/capture/captureRequest.ts)|captureRequest|1||
|[src/constants/defaults.ts](src/constants/defaults.ts)|BACKEND_BASE_URL, resolveApiBaseUrl, DEFAULT_API_BASE_URL, DEFAULT_SDK_IDENTITY, DEFAULT_FEATURES, DEFAULT_SAMPLING, DEFAULT_TRANSPORT_ROUTES, DEFAULT_TRANSPORT, DEFAULT_OFFLINE_QUEUE, DEFAULT_PROFILING, DEFAULT_ERRORS, DEFAULT_TRACING, DEFAULT_METRICS, DEFAULT_LOGS, DEFAULT_CRONS, DEFAULT_LIMITS, DEFAULT_KILLSWITCHES, IMMUTABLE_FLOOR_HEADERS, IMMUTABLE_FLOOR_FIELDS, DEFAULT_PRIVACY, DEFAULT_INSTRUMENTATION, DEFAULT_ENTITLEMENTS, DEFAULT_META, DEFAULT_REMOTE_CONFIG, SAFE_CONFIG_DEFAULTS|12||
|[src/constants/internal-defaults.ts](src/constants/internal-defaults.ts)|ERROR_DEFAULTS, LOGGING_DEFAULTS, PROFILING_DEFAULTS, TRACING_DEFAULTS|0||
|[src/constants/limits.ts](src/constants/limits.ts)|SAFETY_CEILINGS, SafetyCeilings|1||
|[src/constants/version.ts](src/constants/version.ts)|SDK_NAME, SDK_VERSION|2||
|[src/core/api-key.ts](src/core/api-key.ts)|validateApiKey|0||
|[src/core/client.ts](src/core/client.ts)|client|21|structuredClone 168<br>push 247, 256<br>stringify 297|
|[src/core/config-applier.ts](src/core/config-applier.ts)|ConfigApplyContext, ConfigApplyHandlers, ConfigApplier|2||
|[src/core/config-differ.ts](src/core/config-differ.ts)|diffConfigs, deepEqual|3|Map 18, 200<br>push 246, 247, 263, 264, 288, 290, 291, 292<br>Set 299|
|[src/core/config-manager.ts](src/core/config-manager.ts)|ConfigState, ConfigManager, inspectTelemetryResponse, inspectTelemetryPayload|12|Set 31, 46<br>clearTimeout 150, 169<br>destroy 163<br>setTimeout 180<br>parse 300, 301|
|[src/core/config-validator.ts](src/core/config-validator.ts)|ValidationResult, validateRemoteConfig, assertRemoteConfig, isRemoteConfigResponse, isNormalizedRemoteConfig, deepFreeze, normalizeRemoteConfig|5|push 62, 185, 196, 201, 204, 209, 211, 228, 241, 323, 358, 366, 372, 396, 400, 402, 411, 417, 421, 425, 431, 434, 541, 549, 556, 567, 572, 597, 608, 615, 619, 633, 641, 646, 651, 658<br>structuredClone 139<br>parse 548<br>stringify 687, 694|
|[src/core/config.ts](src/core/config.ts)|getConfig|0||
|[src/core/context.ts](src/core/context.ts)|ContextStore, LYNKTRACE_CONTEXT_ATTRIBUTES, PULSE_CONTEXT_ATTRIBUTES, getRequestContext, getRequestContextFromOtelContext, getTraceId, getSpanId, attachRequestContextToActiveSpan, addBreadcrumb, getBreadcrumbs, createContextStore, withContext, bindContext|12|push 208|
|[src/core/entitlement-gate.ts](src/core/entitlement-gate.ts)|EntitlementGate|5|destroy 44, 110|
|[src/core/error-classifier.ts](src/core/error-classifier.ts)|classifyError|2||
|[src/core/errors.ts](src/core/errors.ts)|SDKError, toError, extractErrorCauseChain|2|stringify 21<br>push 39|
|[src/core/event-pipeline.ts](src/core/event-pipeline.ts)|enqueueEvent, processTraceDocument, processFinishedSpan, processEvent, drainPendingEventProcessing, resetEventPipeline, processEventAsync|8|Set 104<br>push 873<br>setTimeout 1078<br>clearTimeout 1083|
|[src/core/event-receipt.ts](src/core/event-receipt.ts)|EventReceipt, acceptedReceipt, acceptedSyncReceipt, rejectedReceipt|0||
|[src/core/feature-controller.ts](src/core/feature-controller.ts)|FeatureController|5|Map 29<br>destroy 38, 169<br>push 133|
|[src/core/init.ts](src/core/init.ts)|init, activateSDK, cleanupFailedInitialization|26|setImmediate 160, 205, 653, 770, 808<br>setTimeout 228<br>clearTimeout 259<br>register 399, 430, 439, 455, 476, 502<br>shutdown 428|
|[src/core/killswitch-engine.ts](src/core/killswitch-engine.ts)|KillswitchEngine|3|Map 32<br>destroy 43, 160<br>shutdown 69, 125|
|[src/core/lifecycle.ts](src/core/lifecycle.ts)|ShutdownStepError, ShutdownResult, isSDKShuttingDown, onBeforeShutdown, registerExitPersistenceHandler, shutdown, waitForShutdownCompletion, flush, emergencyFlush, registerSignalHandlers, resetSignalHandlers|28|push 120, 427, 703, 712<br>flushSync 134, 139, 140, 297, 478, 479<br>on 143, 375, 376<br>removeListener 148, 388, 392<br>setTimeout 214, 270, 339, 416, 726<br>clearTimeout 219, 288, 355, 450, 731<br>flush 239, 248, 509, 542, 551, 614<br>shutdown 351, 543, 599, 619, 634, 663, 664, 670<br>runSync 640, 641, 642, 643, 644, 645, 646, 647, 648, 649, 650, 651, 652, 653, 654, 655, 656, 657, 658, 659, 663, 664, 667, 669, 670, 671, 672, 673, 674, 675, 676, 677, 678, 679, 689|
|[src/core/limits-engine.ts](src/core/limits-engine.ts)|LimitsEngine|2|destroy 35, 166|
|[src/core/plan-gate.ts](src/core/plan-gate.ts)||0||
|[src/core/quota-controller.ts](src/core/quota-controller.ts)|QuotaStatusSnapshot, QuotaControllerOptions, RouteQuotaBucket, QuotaController, quotaController|4|Map 59<br>clearTimeout 249, 298, 341, 367<br>setTimeout 346, 358<br>parse 388|
|[src/core/recovery-worker.ts](src/core/recovery-worker.ts)|RecoveryWorkerOptions, getDefaultBaseDelayMs, BackgroundRecoveryWorker|4|clearTimeout 106<br>abort 109<br>setTimeout 135|
|[src/core/remote-config-client.ts](src/core/remote-config-client.ts)|InitResponse, RemoteConfigClient|6|setTimeout 214, 381<br>abort 216<br>stringify 222<br>parse 294, 374<br>clearTimeout 313|
|[src/core/retry-classifier.ts](src/core/retry-classifier.ts)|RetryDecision, classifyError, isRetryableError, isPermanentError|1||
|[src/core/ring-buffer.ts](src/core/ring-buffer.ts)|RingBuffer|0|push 41|
|[src/core/sampling-engine.ts](src/core/sampling-engine.ts)|SamplingEventType, SamplingEngineOptions, SamplingDecision, SamplingEngine|6|destroy 65, 255|
|[src/core/scope.ts](src/core/scope.ts)|User, ScopeData, ScopeManager, scopeManager, setUser, setTag, setTags, removeTag, setExtra, setExtras, removeExtra, setContext, getScopeData, clearScope, withScope, applyScopeToEvent|4|Set 525|
|[src/core/single-flight.ts](src/core/single-flight.ts)|SingleFlight|1||
|[src/core/state.ts](src/core/state.ts)|SDKState, LifecycleStateMachine|1|Set 13, 14, 15, 16, 17, 18, 19|
|[src/core/tenant-isolation.ts](src/core/tenant-isolation.ts)|TenantStats, TenantGovernor, tenantGovernor|2|Map 52<br>shutdown 67<br>setInterval 135<br>clearInterval 142|
|[src/core/version-policy.ts](src/core/version-policy.ts)||0||
|[src/core/worker-context.ts](src/core/worker-context.ts)|SerializedContext, serializeContext, createWorkerData, extractWorkerContext|0||
|[src/index.ts](src/index.ts)|getResourceContext, createGraphQLInstrumentation, createPrismaInstrumentation, lynktracePrismaExtension, instrumentPrismaClientInstance, createMongoDBInstrumentation, createMongooseInstrumentation, MongooseInstrumentation, LynkTraceMongooseInstrumentation, createRedisInstrumentation, createBullMQInstrumentation, createAxiosInstrumentation, createPgInstrumentation, patchPgPoolConnectOnce, createMySQLInstrumentation, getHealth, LynkTrace|32||
|[src/instrumentation/amqplib.ts](src/instrumentation/amqplib.ts)|AMQPInstrumentationOptions, createAMQPInstrumentation|1||
|[src/instrumentation/auto-instrument.ts](src/instrumentation/auto-instrument.ts)|waitForPendingInstrumentations, prepareBootstrap, registerAutoInstrumentations, registerBootstrapAutoInstrumentations, resetAutoInstrumentations, GraphQLInstrumentation, MongoDBInstrumentation, RedisInstrumentation, PrismaInstrumentation, BullMQInstrumentation|8|Set 355<br>setImmediate 563, 577, 583<br>push 847, 901, 967, 1153|
|[src/instrumentation/axios.ts](src/instrumentation/axios.ts)|SUPPRESS_INNER_HTTP_LYNKTRACE, SUPPRESS_INNER_HTTP, AxiosInstrumentationOptions, createAxiosInstrumentation, AxiosSpanAttributes|4|Set 125<br>push 132, 136, 294, 351, 362, 373|
|[src/instrumentation/bullmq.ts](src/instrumentation/bullmq.ts)|BullMQInstrumentationOptions, createBullMQInstrumentation, BullMQSpanAttributes|1||
|[src/instrumentation/cassandra.ts](src/instrumentation/cassandra.ts)|CassandraInstrumentationOptions, createCassandraInstrumentation|2|unpatch 266|
|[src/instrumentation/dns.ts](src/instrumentation/dns.ts)|createDNSInstrumentation|2|Set 33<br>push 70, 87<br>unpatch 100|
|[src/instrumentation/drizzle.ts](src/instrumentation/drizzle.ts)|DrizzleInstrumentationOptions, LynkTraceDrizzleLogger, createDrizzleInstrumentation|2|stringify 56|
|[src/instrumentation/dynamodb.ts](src/instrumentation/dynamodb.ts)|DynamoDBInstrumentationOptions, createDynamoDBInstrumentation|2|stringify 75<br>unpatch 147|
|[src/instrumentation/elasticsearch.ts](src/instrumentation/elasticsearch.ts)|ElasticsearchInstrumentationOptions, createElasticsearchInstrumentation|2|stringify 144<br>unpatch 175|
|[src/instrumentation/esm-loader.ts](src/instrumentation/esm-loader.ts)|registerEsmLoaderHooks, isEsmLoaderHookRegistered|0|register 51|
|[src/instrumentation/event-emitter-patch.ts](src/instrumentation/event-emitter-patch.ts)|patchEventEmitter, unpatchEventEmitter|1|removeListener 134|
|[src/instrumentation/express.ts](src/instrumentation/express.ts)|LynkTraceExpressOptions, ensureExpressLayersInstrumented, instrumentExpress, lynktraceMiddleware, expressErrorHandler, lynktraceExpressErrorHandler|9|push 236<br>setImmediate 493<br>once 536, 537, 538|
|[src/instrumentation/fastify.ts](src/instrumentation/fastify.ts)|LynkTraceFastifyOptions, LynkTraceFastifyState, lynktraceFastifyPlugin|4|parse 434<br>setImmediate 559|
|[src/instrumentation/global-errors.ts](src/instrumentation/global-errors.ts)|CAPTURED_ERROR_MARKER, isProcessCrashing, setupGlobalErrorHandlers, resetGlobalErrorHandlers, writeCrashDumpSync|4|writeCrashDumpSync 137<br>setTimeout 165, 195<br>clearTimeout 187<br>on 204, 237<br>setImmediate 230<br>parse 286, 290<br>stringify 376, 495, 499<br>removeListener 443, 447<br>flushSync 484<br>writeFileSync 495, 499|
|[src/instrumentation/graphql.ts](src/instrumentation/graphql.ts)|GraphQLInstrumentationOptions, createGraphQLInstrumentation|2||
|[src/instrumentation/grpc.ts](src/instrumentation/grpc.ts)|createGrpcInstrumentation|2|shift 51<br>push 65, 80, 130<br>once 72, 73, 115, 116, 118, 119<br>unpatch 142|
|[src/instrumentation/http-lifecycle-guard.ts](src/instrumentation/http-lifecycle-guard.ts)|isOtelInstrumentationError, installHttpLifecycleGuard, uninstallHttpLifecycleGuard|1||
|[src/instrumentation/http.ts](src/instrumentation/http.ts)||0||
|[src/instrumentation/index.ts](src/instrumentation/index.ts)||0||
|[src/instrumentation/kafka.ts](src/instrumentation/kafka.ts)|KafkaInstrumentationOptions, createKafkaInstrumentation|2|push 128, 173, 268<br>Set 158<br>unpatch 287|
|[src/instrumentation/knex.ts](src/instrumentation/knex.ts)|createKnexInstrumentation|1|unpatch 103|
|[src/instrumentation/mikro-orm.ts](src/instrumentation/mikro-orm.ts)|createMikroORMInstrumentation|1|unpatch 102|
|[src/instrumentation/mongodb.ts](src/instrumentation/mongodb.ts)|SUPPRESS_MONGODB_DRIVER_SPANS, SUPPRESS_MONGODB_DRIVER_SPANS_LEGACY, MongoDBInstrumentationOptions, createMongoDBInstrumentation, MongoDBSpanAttributes|7|stringify 59|
|[src/instrumentation/mongoose.ts](src/instrumentation/mongoose.ts)|MongooseInstrumentationOptions, MongooseInstrumentation, createMongooseInstrumentation|3|stringify 316|
|[src/instrumentation/mssql.ts](src/instrumentation/mssql.ts)|MSSQLInstrumentationOptions, createMSSQLInstrumentation|2|unpatch 117|
|[src/instrumentation/mysql.ts](src/instrumentation/mysql.ts)|MySQLInstrumentationOptions, createMySQLInstrumentation, MySQLSpanAttributes|3||
|[src/instrumentation/nestjs.ts](src/instrumentation/nestjs.ts)|createNestJSInstrumentation|2||
|[src/instrumentation/nodemailer.ts](src/instrumentation/nodemailer.ts)|NodemailerInstrumentationOptions, NodemailerInstrumentation, createNodemailerInstrumentation|2||
|[src/instrumentation/pg.ts](src/instrumentation/pg.ts)|PgInstrumentationOptions, patchPgPoolConnectOnce, createPgInstrumentation, PgSpanAttributes|4||
|[src/instrumentation/pino.ts](src/instrumentation/pino.ts)|LynkTracePinoOptions, pinoTraceMixin, LynkTracePinoHooks, createPinoHooks, LynkTracePinoStream, createPinoStream|2|parse 103, 108|
|[src/instrumentation/prisma.ts](src/instrumentation/prisma.ts)|PrismaInstrumentationOptions, resolvePrismaDbSystem, lynktracePrismaExtension, instrumentPrismaClientInstance, LynkTracePrismaInstrumentation, createPrismaInstrumentation|4||
|[src/instrumentation/pubsub.ts](src/instrumentation/pubsub.ts)|createPubSubInstrumentation|1||
|[src/instrumentation/redis.ts](src/instrumentation/redis.ts)|RedisKeyVisibilityPolicy, RedisInstrumentationOptions, isSensitiveRedisKey, createRedisStatementSerializer, createRedisInstrumentation, createIORedisInstrumentation, RedisSpanAttributes|6|Set 45|
|[src/instrumentation/request-capture-utils.ts](src/instrumentation/request-capture-utils.ts)|CaptureGateInput, CaptureGateDecision, evaluateCaptureGate, scrubHeaders, scrubQuery, captureBodySnapshot, headerString, resolveClientIp, matchesIgnoredPath|2|push 226, 232|
|[src/instrumentation/safe-wrapper.ts](src/instrumentation/safe-wrapper.ts)|deferModuleInstrumentation, resolveModuleSafe, applyIdempotentPatch, sanitizeQueryStatement, withSafeSpan|2|Map 22, 58<br>Set 23, 65<br>push 77, 176|
|[src/instrumentation/sequelize.ts](src/instrumentation/sequelize.ts)|createSequelizeInstrumentation|1|unpatch 103|
|[src/instrumentation/sqlite.ts](src/instrumentation/sqlite.ts)|SQLiteInstrumentationOptions, createSQLiteInstrumentation|2|Set 21<br>register 33<br>unpatch 116|
|[src/instrumentation/sqs-sns.ts](src/instrumentation/sqs-sns.ts)|createSqsSnsInstrumentation|2|push 77<br>patch 81, 82, 92, 93<br>unpatch 95|
|[src/instrumentation/typeorm.ts](src/instrumentation/typeorm.ts)|TypeORMInstrumentationOptions, createTypeORMInstrumentation|1|push 104<br>unpatch 125|
|[src/instrumentation/winston.ts](src/instrumentation/winston.ts)|LynkTraceWinstonOptions, LynkTraceWinstonTransport, createWinstonTransport|1||
|[src/internals.ts](src/internals.ts)||0||
|[src/metrics/otel-adapter.ts](src/metrics/otel-adapter.ts)|OtelMetricsConfig, otelMetrics|3|Map 67, 68, 69, 70<br>setInterval 148<br>flush 150<br>clearInterval 283<br>shutdown 288|
|[src/metrics/pulse-metric-reader.ts](src/metrics/pulse-metric-reader.ts)|AggregatedHistogramPoint, LynkTraceMetricReader, extractLabels|1|push 149, 182, 207, 231|
|[src/metrics/registry.ts](src/metrics/registry.ts)|MetricLabels, MetricOptions, HistogramOptions, CounterOptions, MetricRegistryOptions, AggregatedMetric, serializeLabels, metricsRegistry|4|Set 86<br>flush 207|
|[src/plugins/index.ts](src/plugins/index.ts)|initializePlugins, teardownPlugins|0|setTimeout 98<br>clearTimeout 130|
|[src/plugins/types.ts](src/plugins/types.ts)||0||
|[src/processors/deduplicator.ts](src/processors/deduplicator.ts)|errorDeduplicator, traceDeduplicator|2|Map 25<br>setInterval 76<br>clearInterval 82|
|[src/processors/fingerprint.ts](src/processors/fingerprint.ts)|generateFingerprint, resetFingerprintCache|1|Map 25<br>push 88, 94, 99|
|[src/processors/normalizer.ts](src/processors/normalizer.ts)|getNormalizationStats, normalizeOwnedSpan, normalizeEvent, normalizeContextValue, normalizeContextRecord, snapshotEvent|8|Set 28, 29, 30, 31, 32, 33, 34, 35, 36<br>push 321|
|[src/processors/pipeline-dispatch.ts](src/processors/pipeline-dispatch.ts)|pipelineStats, closePipelineWorker, dispatchPipeline|1|Map 9<br>clearTimeout 54<br>Worker 60<br>on 66, 68<br>once 67<br>setTimeout 80<br>setImmediate 115<br>push 124, 125, 126|
|[src/processors/pipeline-worker.ts](src/processors/pipeline-worker.ts)|PipelineBatch|0|on 17<br>stringify 26|
|[src/processors/sanitizer.ts](src/processors/sanitizer.ts)|MAX_SCRUB_STRING_LENGTH, ScrubberConfig, apiPayloadScrubber, sanitizeEvent, sanitizeHeaders|3|Set 94, 101, 106<br>push 244, 250, 258, 261, 269, 272|
|[src/processors/security-scrubber.ts](src/processors/security-scrubber.ts)|SecurityScrubber|15|Set 44, 146, 150, 154, 155, 308, 414, 505, 509, 513, 514, 529<br>Map 101<br>destroy 178, 733<br>parse 373<br>stringify 375<br>push 443, 445|
|[src/processors/slow-request-detector.ts](src/processors/slow-request-detector.ts)|SlowRequestOptions, slowRequestDetector|0||
|[src/processors/source-context.ts](src/processors/source-context.ts)|registerTrustedStackFile, isTrustedSourceContextFile, attachSourceContext, resetSourceContextCache|2|Set 44, 54, 89, 144<br>Map 102, 147<br>push 196, 202, 208, 215, 223, 236, 239<br>setTimeout 361<br>clearTimeout 368|
|[src/processors/source-map-resolver.ts](src/processors/source-map-resolver.ts)|isPublicSourceMapAddress, createSourceMapLookup, sourceMapResolver|1|Map 126, 127, 128, 129<br>push 167<br>close 317, 459<br>parse 426<br>setTimeout 501<br>abort 501, 505<br>clearTimeout 504<br>destroy 506<br>Set 585|
|[src/processors/stack-parser.ts](src/processors/stack-parser.ts)|parseStack|3||
|[src/register.ts](src/register.ts)||1||
|[src/serverless/handler.ts](src/serverless/handler.ts)|ServerlessHandlerOptions, ServerlessHandler, wrapHandler, invocationFlushBudget|4|setTimeout 178<br>flush 181<br>clearTimeout 185|
|[src/serverless/index.ts](src/serverless/index.ts)||0||
|[src/session/session-manager.ts](src/session/session-manager.ts)|Session, SessionManagerOptions, SessionManager, getSessionManager, peekSessionManager, resetSessionManager|1||
|[src/storage/config-cache.ts](src/storage/config-cache.ts)|CachedConfigPayload, saveConfigCache, loadConfigCache, clearConfigCache|0|existsSync 24, 25<br>stringify 74<br>parse 97|
|[src/storage/persistence-governor.ts](src/storage/persistence-governor.ts)|DurabilityTier, PersistenceGovernorOptions, PersistenceStats, PersistenceGovernor, persistenceGovernor|1|push 299|
|[src/storage/persistent-storage.ts](src/storage/persistent-storage.ts)|persistentStorage|10|Set 142, 580<br>clearInterval 189, 1036<br>setInterval 229<br>abort 320<br>push 346, 392, 439, 440, 489, 490, 717, 824, 894, 1105, 1156<br>flush 349, 396, 1049, 1079<br>clearTimeout 409, 455, 992, 1044, 1287<br>appendFileSync 424<br>setImmediate 496, 661, 902<br>existsSync 615, 690, 723, 732, 784, 1001, 1004, 1145<br>on 628, 629<br>parse 638, 871<br>removeListener 650, 651<br>once 655, 656, 665<br>destroy 681, 682, 863<br>close 862<br>unlinkSync 1002, 1008<br>readdirSync 1005<br>setTimeout 1078, 1278, 1311<br>shift 1161|
|[src/storage/volume.ts](src/storage/volume.ts)|VolumeWriter|0|setInterval 24<br>clearInterval 43<br>Set 50|
|[src/subsystems/cron-subsystem.ts](src/subsystems/cron-subsystem.ts)|CronSubsystem|2|Map 42<br>destroy 53, 203<br>clearTimeout 93, 140, 189<br>setTimeout 96|
|[src/subsystems/logging-subsystem.ts](src/subsystems/logging-subsystem.ts)|LogRateLimiter, LoggingSubsystem|2|Map 95, 96<br>destroy 113, 314<br>push 341, 343, 345, 349, 351, 354<br>stringify 348|
|[src/subsystems/profiling-subsystem.ts](src/subsystems/profiling-subsystem.ts)|ProfilingSubsystem|3|Map 42<br>Set 56<br>destroy 69, 630<br>clearTimeout 188, 231, 282, 286, 409, 517, 575, 576, 589<br>setTimeout 189, 232, 379, 487, 578|
|[src/subsystems/runtime-metrics-subsystem.ts](src/subsystems/runtime-metrics-subsystem.ts)|RUNTIME_METRIC_NAMES, RuntimeMetricsOptions, decodeGcKind, RuntimeMetricsSubsystem|3|clearInterval 201, 326<br>setInterval 204, 315|
|[src/tracing/context-propagation.ts](src/tracing/context-propagation.ts)|headerGetter, headerSetter, extractTraceContext, injectTraceContext, TRACE_HEADERS|2||
|[src/tracing/db-span.ts](src/tracing/db-span.ts)|DbSystem, DbSpanOptions, startDbSpan, withDbSpan, withDbSpanSync|0|withSpanSync 65|
|[src/tracing/remote-config-sampler.ts](src/tracing/remote-config-sampler.ts)|RemoteConfigSampler, LocalRecordSampler|1||
|[src/tracing/span-duration.ts](src/tracing/span-duration.ts)|SpanInterval, DurationBreakdown, computeExclusiveDuration, SpanDurationTracker, spanDurationTracker|2|push 117, 139, 234<br>Map 192, 219|
|[src/tracing/span.ts](src/tracing/span.ts)|boundSpanAttributes, SpanStatus, SpanKindName, SpanOptions, SpanLink, LynkTraceSpan|0|push 77, 80<br>Set 183|
|[src/tracing/trace-aggregator.ts](src/tracing/trace-aggregator.ts)|AggregatedSpan, TraceDocument, TraceState, TraceAggregatorConfig, TraceAggregator, getTraceAggregator, resetTraceAggregator|8|Map 160, 516, 583<br>Set 161, 597, 714<br>setInterval 190<br>clearInterval 199<br>push 210, 368, 589, 604, 748, 749, 751, 753, 781<br>shift 212<br>clearTimeout 249, 288, 360, 441, 460, 534, 538, 804, 808<br>setTimeout 276, 290, 370, 430, 443, 461<br>setImmediate 301, 341|
|[src/tracing/tracer.ts](src/tracing/tracer.ts)|initTracer, startSpan, withSpan, withSpanSync, trace, wrap, MAX_CONCURRENT_BACKGROUND_SPANS, getActiveBackgroundSpanCount, BackgroundSpanOptions, withBackgroundSpan, startBackgroundSpan, getActiveSpan, getTracer, withOtelContext, shutdownTracer, flushTracer|17|push 398, 477, 1111, 1122, 1294, 1305<br>register 481<br>setTimeout 661, 1165, 1341<br>clearTimeout 699, 1220, 1353, 1364<br>shutdown 1439, 1485|
|[src/transport/batch-manager.ts](src/transport/batch-manager.ts)|BatchManagerOptions, BatchManagerStats, BatchManager|6|Set 72, 73, 74, 78, 216, 461<br>Map 79, 80, 81<br>abort 179, 501, 504<br>push 211, 214, 425, 837<br>setTimeout 503, 851, 958, 1006<br>clearTimeout 703, 866, 969, 1010<br>flush 890<br>parse 1048|
|[src/transport/batcher.ts](src/transport/batcher.ts)||0||
|[src/transport/connection-manager.ts](src/transport/connection-manager.ts)|ConnectionManagerOptions, ConnectionLease, ConnectionPoolStats, Semaphore, ConnectionManager|7|Set 36, 37, 183<br>clearTimeout 54, 226<br>setTimeout 70, 216<br>Map 115, 116, 121<br>destroy 221, 222<br>close 231|
|[src/transport/failover.ts](src/transport/failover.ts)|validFallback, sendWithFallback|1|setTimeout 21<br>abort 21<br>clearTimeout 28|
|[src/transport/health-monitor.ts](src/transport/health-monitor.ts)|RouteHealthState, CircuitState, RouteHealthSnapshot, HealthMonitor|9|push 78, 140<br>shift 145, 172<br>Map 178|
|[src/transport/http.ts](src/transport/http.ts)|PostJsonOptions, HttpResponse, postJson|0|setTimeout 41<br>abort 41<br>clearTimeout 163<br>parse 189|
|[src/transport/load-shedder.ts](src/transport/load-shedder.ts)|LoadShedderStats, CorrelationGroupTracker, PressureInputState, LoadShedder, loadShedder|4|Map 39, 105|
|[src/transport/multiplexed-transport.ts](src/transport/multiplexed-transport.ts)||0||
|[src/transport/queue.ts](src/transport/queue.ts)|EventPriority, QueueStats, EventQueue, getPriority, eventQueue|6|push 36, 76, 228, 241, 256, 266<br>shift 75, 419|
|[src/transport/retry.ts](src/transport/retry.ts)||0||
|[src/transport/route-registry.ts](src/transport/route-registry.ts)|EnterpriseRoute, RouteDefinition, TransportConfigurationError, RouteRegistry|7||
|[src/transport/sender.ts](src/transport/sender.ts)||0||
|[src/transport/serialization-pool.ts](src/transport/serialization-pool.ts)|SerializeBatchOptions, SerializeBatchResult, SerializationPool|7|Set 40<br>Map 42<br>Worker 102<br>once 105, 109, 110<br>push 112, 149<br>on 113, 139, 143<br>clearTimeout 116, 160, 241, 276, 353<br>setTimeout 237, 266, 348, 360, 377<br>shutdown 383|
|[src/transport/serialization-worker.ts](src/transport/serialization-worker.ts)||0|stringify 17<br>on 31<br>gzipSync 69<br>brotliCompressSync 73|
|[src/transport/transport-event-queue.ts](src/transport/transport-event-queue.ts)|QueuePriority, QueueDropReason, QueueOverflowStrategy, QueueDropInfo, TransportEventQueueOptions, MAX_BUFFERED_BYTES_PER_ROUTE, TransportEventQueue, estimateEventBytes|12|push 91, 401, 415|
|[src/transport/transport-router.ts](src/transport/transport-router.ts)|TransportRouter|11|shutdown 102, 210, 212, 350, 363, 380<br>push 195, 216, 222, 232, 318, 332, 356, 362, 498<br>Map 227, 396, 397<br>flush 297<br>Set 326<br>shift 499|
|[src/transport/wire-snapshot.ts](src/transport/wire-snapshot.ts)|receiveWorkerEvent, packForQueue, packedBytes, snapshotEventForExit, restoreEvent, rememberScrubbed, snapshotBytes, WireParts, prepareScrubbedBatch, assembleWire, encodeScrubbedBatch|3|parse 15, 40, 47<br>stringify 61, 85<br>push 82|
|[src/types/breadcrumb.ts](src/types/breadcrumb.ts)|Breadcrumb, BreadcrumbType, BreadcrumbHint, BreadcrumbInput|0||
|[src/types/config.ts](src/types/config.ts)|REMOTE_CONFIG_SCHEMA_VERSION, NormalizedRemoteConfig, RemoteConfigResponse, RawRemoteConfig, SdkIdentityConfig, FeaturesConfig, RouteSamplingRates, SamplingConfig, InstrumentationConfig, DetailedInstrumentationConfig, FastifyInstrumentationConfig, ExpressInstrumentationConfig, GraphQLInstrumentationConfig, PrismaInstrumentationConfig, BullMQInstrumentationConfig, PgInstrumentationConfig, MySQLInstrumentationConfig, RedisInstrumentationConfig, DynamoDBInstrumentationConfig, CassandraInstrumentationConfig, ElasticsearchInstrumentationConfig, MSSQLInstrumentationConfig, SQLiteInstrumentationConfig, TypeORMInstrumentationConfig, DrizzleInstrumentationConfig, KafkaInstrumentationConfig, AMQPInstrumentationConfig, DNSInstrumentationConfig, PrivacyConfig, PrivacyCaptureConfig, ScrubbingConfig, PiiDetectionConfig, MemoryLimit, TenantGovernanceConfig, PersistenceGovernanceConfig, LimitsConfig, KillswitchesConfig, EntitlementsConfig, OfflineQueueConfig, OfflineQueueInitOptions, ProfilingConfig, ErrorsConfig, TracingConfig, MetricsConfig, LogsConfig, CronsConfig, TransportRouteName, CompressionType, RoutePriority, OverflowStrategy, BackoffStrategy, ConfigState, TransportRouteConfig, TransportRemoteConfig, TransportConnectionConfig, TransportRetryConfig, TransportQueueConfig, ConfigMeta, RuntimeConfig, FieldChange, ConfigDiff, isNormalizedRemoteConfig, isRawRemoteConfig, isTransportRouteName, isCompressionType, isRoutePriority, isOverflowStrategy, isBackoffStrategy, isMemoryLimit, SDKInitOptions, sdkInitOptionsSchema|27|Set 659|
|[src/types/error.ts](src/types/error.ts)|ErrorSeverity, ErrorMechanism, ErrorClassification, ParsedError, ErrorGrouping|0||
|[src/types/event.ts](src/types/event.ts)|StackFrame, EventMetadata, RequestEvent, ErrorEvent, MessageEvent, MetricType, MetricEvent, SpanEventItem, SpanLink, SpanEvent, LogEvent, ProfileEvent, CronCheckInEvent, AggregatedSpanEvent, TraceEvent, SDKEvent, Event|34||
|[src/types/plugin.ts](src/types/plugin.ts)|EventProcessor, BreadcrumbProcessor, PluginMeta, PluginContext, SDKPlugin|0||
|[src/types/severity.ts](src/types/severity.ts)|Severity, SeverityLevel, severityFromString, isSeverityGte, doesSeverityMeetThreshold|4|Map 23|
|[src/types/telemetry-classes.ts](src/types/telemetry-classes.ts)|TelemetryPriority, PressureState, QuotaState, DegradationInfo, CorrelationGroupInfo, OperationalMetricsSnapshot|0||
|[src/types/transport.ts](src/types/transport.ts)|TransportResult, IngestPayload, TransportHealth, TransportAdapter, RouteTransportHealth, MultiRouteTransportHealth|0||
|[src/utils/adaptive-pressure.ts](src/utils/adaptive-pressure.ts)|CompositePressureLevel, PressureSnapshot, AdaptivePressureOptions, AdaptivePressureMonitor, adaptivePressure|2|setInterval 142<br>clearInterval 152<br>push 248|
|[src/utils/backpressure.ts](src/utils/backpressure.ts)|PressureLevel, MemoryPressureState, MemoryPressureOptions, MemoryPressureMonitor, EventPriority, getMemoryPressureLevel|2|setInterval 72<br>clearInterval 83<br>on 185|
|[src/utils/cardinality-governor.ts](src/utils/cardinality-governor.ts)|CardinalityGovernorOptions, CardinalityStats, CardinalityGovernor, cardinalityGovernor|3|Map 86, 190<br>Set 102<br>setInterval 283<br>clearInterval 294|
|[src/utils/compression.ts](src/utils/compression.ts)|CompressionAlgorithm, compressGzip, compressBrotli, compress, contentEncoding, getContentEncoding|1||
|[src/utils/console-debug.ts](src/utils/console-debug.ts)|sdkConsoleDebug|0||
|[src/utils/cost-governor.ts](src/utils/cost-governor.ts)|CostGovernorOptions, CostUtilization, CostStats, CostGovernor, costGovernor|2|Map 57, 58<br>setInterval 234<br>clearInterval 241|
|[src/utils/cpu-monitor.ts](src/utils/cpu-monitor.ts)|CpuUsageSnapshot, CpuMonitor, cpuMonitor|1|existsSync 148, 150<br>readFileSync 149, 151|
|[src/utils/event-loop-lag.ts](src/utils/event-loop-lag.ts)|EventLoopLagStats, EventLoopLagOptions, EventLoopLagMonitor|1|setInterval 89<br>clearInterval 106|
|[src/utils/gpu-monitor.ts](src/utils/gpu-monitor.ts)|GpuDeviceMetrics, GpuSnapshot, GpuMonitor, gpuMonitor|1|push 85|
|[src/utils/hash.ts](src/utils/hash.ts)|sha256, sha1, hmacSha256|0||
|[src/utils/lazy-require.ts](src/utils/lazy-require.ts)|isSupportedNodeRuntime, checkNodeRuntime, requireWithDiagnostics|2||
|[src/utils/logger.ts](src/utils/logger.ts)|Logger, setDebugMode, isDebugMode, setLogLevel, getLogLevel, setLogPrefix, getLogPrefix, NonBlockingStreamWriter, stdoutDrainer, stderrDrainer, getLoggerWriterStats, redact, consoleLogger, jsonLogger, LogFormat, setLogFormat, getLogFormat, setLogger, getLogger|8|removeListener 121, 138, 223, 253<br>on 128, 129<br>push 160, 164, 303<br>shift 163, 198, 226<br>once 184, 205<br>setImmediate 187, 207<br>writeSync 233<br>stringify 363, 520, 536|
|[src/utils/memory-detector.ts](src/utils/memory-detector.ts)|MemoryDetectionSource, MemoryDetectionResult, detectMemoryLimit, resolveMaxMemoryMb, clearMemoryDetectionCache|1|readFileSync 114, 144|
|[src/utils/observe-async-result.ts](src/utils/observe-async-result.ts)|invokeAsyncHook, getAsyncHookStats, resetAsyncHooks, observeAsyncResult|1|Map 21<br>push 46<br>shift 70|
|[src/utils/package-metadata.ts](src/utils/package-metadata.ts)|ApplicationPackageMetadata, resolveApplicationPackage|1|parse 35<br>readFileSync 35|
|[src/utils/proxy.ts](src/utils/proxy.ts)|getProxyDispatcher, resetProxyDispatcher|1|close 48, 56|
|[src/utils/resource-context.ts](src/utils/resource-context.ts)|ResourceValue, ResourceContext, sanitizeResourceAttributes, captureResourceOverrides, resolveResourceContext, removeResourceAuthValue|1|Set 9|
|[src/utils/resource-detector.ts](src/utils/resource-detector.ts)|ResourceAttributes, MetadataDetectionOptions, detectCloudProviderFromDmi, detectResourcesAsync, detectResources, resetResourceCache, detectOtelResource, detectContainerIdFromProc|5|close 117<br>parse 188, 198, 214<br>setTimeout 237<br>abort 237<br>clearTimeout 239<br>Set 409<br>readFileSync 458, 467<br>existsSync 590|
|[src/utils/safe-json.ts](src/utils/safe-json.ts)|safeJsonReplacer, safeJsonStringify|2|stringify 20, 25<br>push 40|
|[src/utils/sdk-console.ts](src/utils/sdk-console.ts)|SDK_CONSOLE_BYPASS, SDK_CONSOLE_BYPASS_LEGACY, isSdkConsoleBypass, sdkConsoleLog|0||
|[src/utils/span-tree.ts](src/utils/span-tree.ts)|mapSpanTree|0|push 16, 22|
|[src/utils/storage-detector.ts](src/utils/storage-detector.ts)|StorageSnapshot, StorageDetector|1|statfsSync 31|
|[src/utils/time.ts](src/utils/time.ts)|getHrtimeNs, hrtimeNs, getEpochMs, epochMs, getIsoNow, isoNow, computeDurationMs, durationMs, sleep|1|setTimeout 40|
|[src/utils/uuid.ts](src/utils/uuid.ts)|generateId, generateUuidV7, generateShortId, isValidUUID, isValidUUIDv7, extractTimestampFromUUIDv7|2|randomFillSync 22|
