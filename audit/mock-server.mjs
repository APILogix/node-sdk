/**
 * Mock control-plane server for baseline measurements.
 * Usage: node audit/mock-server.mjs [delayMs] [hang]
 *   node audit/mock-server.mjs 0        # instant response
 *   node audit/mock-server.mjs 200      # 200ms latency
 *   node audit/mock-server.mjs 2000     # 2s latency
 *   node audit/mock-server.mjs 0 hang   # never respond
 */
import http from 'http'

const delay = parseInt(process.argv[2] ?? '0', 10)
const hang = process.argv[3] === 'hang'

const FULL_CONFIG = {
  success: true,
  projectId: 'test-project',
  organizationId: 'test-org',
  environmentId: 'test-env',
  environment: 'test',
  release: '1.0.0',
  configRevision: 1,
  configHash: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
  config: {
    schemaVersion: 1,
    sdk: {
      projectId: 'test-project',
      environment: 'test',
      release: '1.0.0',
      service: 'test-service',
    },
    features: {
      tracing: true,
      requestCapture: true,
      errors: true,
      metrics: true,
      logging: true,
      profiling: false,
      crons: false,
      runtimeMetrics: false,
      eventLoopMonitoring: false,
      gcMonitoring: false,
      adaptiveSampling: false,
    },
    sampling: {
      traces: 1, requests: 1, spans: 1, errors: 1,
      messages: 1, profiles: 1, metrics: 1, logs: 1,
      events: 1, crons: 1, routes: {}, adaptive: false,
    },
    killswitches: {
      disableSDK: false,
      disableErrors: false,
      disableTracing: false,
      disableMetrics: false,
      disableLogs: false,
      disableTransport: false,
      disableProfiling: false,
    },
    transport: {
      retry: { enabled: true, maxRetries: 3, backoff: 'exponential', baseDelayMs: 500 },
      queue: { overflowStrategy: 'drop_oldest', maxSize: 10000, criticalReserve: 100 },
      connections: { maxTotalConnections: 50, maxConnectionsPerRoute: { errors: 10, events: 10, traces: 20, spans: 20, metrics: 10, logs: 10, profiles: 5, crons: 5, requests: 20 }, acquireTimeoutMs: 5000 },
      keepAlive: true,
      routes: {
        traces: { url: 'http://127.0.0.1:9999/v1/traces', batchSize: 500, flushIntervalMs: 5000, timeoutMs: 5000, compression: 'gzip', priority: 'high' },
        requests: { url: 'http://127.0.0.1:9999/v1/requests', batchSize: 500, flushIntervalMs: 5000, timeoutMs: 3000, compression: 'gzip', priority: 'high' },
        spans: { url: 'http://127.0.0.1:9999/v1/spans', batchSize: 500, flushIntervalMs: 5000, timeoutMs: 5000, compression: 'gzip', priority: 'high' },
        errors: { url: 'http://127.0.0.1:9999/v1/errors', batchSize: 100, flushIntervalMs: 1000, timeoutMs: 3000, compression: 'gzip', priority: 'critical' },
        metrics: { url: 'http://127.0.0.1:9999/v1/metrics', batchSize: 1000, flushIntervalMs: 10000, timeoutMs: 5000, compression: 'gzip', priority: 'normal' },
        logs: { url: 'http://127.0.0.1:9999/v1/logs', batchSize: 200, flushIntervalMs: 10000, timeoutMs: 5000, compression: 'gzip', priority: 'normal' },
        profiles: { url: 'http://127.0.0.1:9999/v1/profiles', batchSize: 5, flushIntervalMs: 30000, timeoutMs: 15000, compression: 'gzip', priority: 'low' },
        events: { url: 'http://127.0.0.1:9999/v1/events', batchSize: 50, flushIntervalMs: 5000, timeoutMs: 5000, compression: 'gzip', priority: 'normal' },
        crons: { url: 'http://127.0.0.1:9999/v1/crons', batchSize: 1, flushIntervalMs: 0, timeoutMs: 5000, compression: 'none', priority: 'high' },
      },
      workerOffloadThresholdBytes: 51200,
    },
    offlineQueue: {
      enabled: false,
      maxFileSizeBytes: 10485760,
      maxEvents: 10000,
      eventTtlMs: 86400000,
      ioTimeoutMs: 5000,
      flushDebounceMs: 1000,
    },
    limits: {
      maxSpansPerTrace: 5000,
      maxSpanAttributes: 200,
      maxAttributeLength: 8192,
      maxPayloadSize: 4194304,
      maxQueueSize: 100000,
      maxMemoryMb: 256,
      tenantGovernance: { enabled: false, maxTenantsTracked: 1000, quotaPerWindow: 10000, windowDurationMs: 60000, criticalReserve: 100 },
      persistenceGovernance: { maxPersistPerMinute: 100000, adaptive: true, budgetExceededLogIntervalMs: 60000 },
    },
    privacy: {
      capture: { headers: false, body: false, response: false, query: false, cookies: false },
      scrubbing: {
        enabled: true,
        headers: ['authorization', 'cookie', 'set-cookie', 'x-api-key', 'x-auth-token'],
        fields: ['password', 'token', 'secret', 'creditCard', 'ssn', 'nationalId', 'apiKey', 'code', 'id_token', 'access_token', 'refresh_token', 'client_secret', 'assertion'],
        maxDepth: 10,
      },
      piiDetection: { enabled: true, maskEmails: true, maskPhones: true, maskIPs: true, maskCreditCards: true, maskSSNs: true },
    },
    instrumentation: {
      http: true, https: true, fetch: true, axios: true,
      fastify: { enabled: false, captureHooks: true, captureValidationErrors: true },
      express: { enabled: false },
      graphql: { enabled: false, captureResolvers: true },
      prisma: { enabled: false, captureQueries: true, captureParams: false },
      mongodb: false, redis: false, bullmq: false, pg: false, mysql2: false,
      eventEmitterPatch: false,
      dynamodb: { enabled: false, captureQueries: true, captureParams: false },
      cassandra: { enabled: false, captureQueries: true, captureParams: false },
      elasticsearch: { enabled: false, captureQueries: true },
      mssql: { enabled: false, captureQueries: true, captureParams: false },
      sqlite: { enabled: false, captureQueries: true, captureParams: false },
      typeorm: { enabled: false, captureQueries: true, captureParams: false },
      drizzle: { enabled: false, captureQueries: true, captureParams: false },
      mikroorm: false, sequelize: false, knex: false,
      kafkajs: { enabled: false, emitConsumerBatchSpans: true, captureMessageKey: false },
      amqplib: { enabled: false, captureMessageData: false },
      sqs: false, sns: false, pubsub: false, grpc: false, nestjs: false, dns: false,
    },
    entitlements: {
      customSpans: true, customMetrics: true, profiling: true,
      logging: true, crons: true, requestCapture: true,
      tracing: true, errors: true, metrics: true,
    },
    profiling: { enabled: false, cpu: false, heap: false, sampleRate: 1, maxDurationMs: 30000 },
    errors: {
      captureUnhandledRejections: true, captureUncaughtExceptions: true,
      captureConsoleErrors: false, stackTraceLimit: 50, attachSourceContext: true,
      contextLines: 5, maxCachedFiles: 50,
      grouping: { enabled: true, normalizePaths: true },
    },
    tracing: {
      maxSpansPerTrace: 5000, maxSpanAttributes: 200, maxTraceDurationMs: 300000,
      slowQueryThresholdMs: 100,
      propagation: { w3c: true, baggage: true, b3: false },
    },
    metrics: {
      runtimeMetrics: false, eventLoopMonitoring: false, gcMonitoring: false,
      pushIntervalMs: 10000, cardinalityLimit: 2000, maxDimensionsPerMetric: 10,
      maxSeriesPerMetric: 1000, eventLoopResolutionMs: 20,
    },
    logs: {
      enabled: true, captureConsole: true,
      levels: ['debug', 'info', 'warning', 'warn', 'error', 'fatal'],
      maxLogSize: 32768,
    },
    crons: { enabled: false, checkInMarginMs: 60000, timeoutMs: 300000 },
    meta: {
      generatedAt: new Date().toISOString(),
      generatedBy: 'mock-server',
      configHash: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
    },
  },
}

const server = http.createServer((req, res) => {
  if (hang) {
    // Never respond — simulates a server that accepts connections but hangs
    return
  }

  const respond = () => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(FULL_CONFIG))
  }

  if (delay > 0) {
    setTimeout(respond, delay)
  } else {
    respond()
  }
})

function getConfig() {
  return Object.assign({}, FULL_CONFIG, { config: Object.assign({}, FULL_CONFIG.config, { meta: Object.assign({}, FULL_CONFIG.config.meta, { generatedAt: new Date().toISOString() }) }) })
}

server.listen(5000, '127.0.0.1', () => {
  const mode = hang ? 'HANG (never respond)' : `${delay}ms delay`
  process.stdout.write(`Mock server on 127.0.0.1:5000 [${mode}]\n`)
})

process.on('SIGTERM', () => {
  server.close(() => process.exit(0))
})
