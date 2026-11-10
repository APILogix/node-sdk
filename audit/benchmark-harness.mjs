/**
 * Benchmark Harness for per-event capture latency.
 *
 * Measures:
 * 1. captureError (captureException)
 * 2. captureRequest
 * 3. captureCustomEvent (captureEvent)
 *
 * Scenarios:
 * (a) SDK uninitialized (baseline cost of SDK being linked into app)
 * (b) SDK initialized, remote config dormant (features disabled)
 * (c) SDK initialized, all features on, local mock server draining batches with 0ms delay
 *
 * Iterations: 10,000 per scenario. First 1,000 dropped for JIT warmup.
 * Reports p50, p90, p99, p99.9 in microseconds.
 * Output saved to: audit/per-event-latency.json
 */

import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { fork } from 'node:child_process'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const OUTPUT_FILE = path.join(__dirname, 'per-event-latency.json')

function calculatePercentiles(latenciesUs) {
  latenciesUs.sort((a, b) => a - b)
  const n = latenciesUs.length
  const p50 = latenciesUs[Math.floor(n * 0.50)]
  const p90 = latenciesUs[Math.floor(n * 0.90)]
  const p99 = latenciesUs[Math.floor(n * 0.99)]
  const p99_9 = latenciesUs[Math.floor(n * 0.999)]
  const mean = latenciesUs.reduce((acc, v) => acc + v, 0) / n

  return {
    count: n,
    meanUs: Math.round(mean * 100) / 100,
    p50Us: Math.round(p50 * 100) / 100,
    p90Us: Math.round(p90 * 100) / 100,
    p99Us: Math.round(p99 * 100) / 100,
    p99_9Us: Math.round(p99_9 * 100) / 100,
  }
}

function buildConfig(type, port) {
  const isDormant = type === 'dormant'
  return {
    success: true,
    projectId: 'test-project',
    organizationId: 'test-org',
    environmentId: 'test-env',
    environment: 'benchmark',
    release: '1.0.0',
    configRevision: 1,
    configHash: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
    config: {
      schemaVersion: 1,
      sdk: {
        projectId: 'test-project',
        environment: 'benchmark',
        release: '1.0.0',
        service: 'test-service',
      },
      features: {
        tracing: !isDormant,
        requestCapture: !isDormant,
        errors: !isDormant,
        metrics: !isDormant,
        logging: !isDormant,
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
        disableSDK: isDormant,
        disableErrors: isDormant,
        disableTracing: isDormant,
        disableMetrics: isDormant,
        disableLogs: isDormant,
        disableTransport: false,
        disableProfiling: true,
      },
      transport: {
        retry: { enabled: true, maxRetries: 3, backoff: 'exponential', baseDelayMs: 500 },
        queue: { overflowStrategy: 'drop_oldest', maxSize: 10000, criticalReserve: 100 },
        connections: {
          maxTotalConnections: 50,
          maxConnectionsPerRoute: { errors: 10, events: 10, traces: 20, spans: 20, metrics: 10, logs: 10, profiles: 5, crons: 5, requests: 20 },
          acquireTimeoutMs: 5000,
        },
        keepAlive: true,
        routes: {
          traces: { url: `http://127.0.0.1:${port}/v1/traces`, batchSize: 500, flushIntervalMs: 5000, timeoutMs: 5000, compression: 'none', priority: 'high' },
          requests: { url: `http://127.0.0.1:${port}/v1/requests`, batchSize: 500, flushIntervalMs: 5000, timeoutMs: 3000, compression: 'none', priority: 'high' },
          spans: { url: `http://127.0.0.1:${port}/v1/spans`, batchSize: 500, flushIntervalMs: 5000, timeoutMs: 5000, compression: 'none', priority: 'high' },
          errors: { url: `http://127.0.0.1:${port}/v1/errors`, batchSize: 100, flushIntervalMs: 1000, timeoutMs: 3000, compression: 'none', priority: 'critical' },
          metrics: { url: `http://127.0.0.1:${port}/v1/metrics`, batchSize: 1000, flushIntervalMs: 10000, timeoutMs: 5000, compression: 'none', priority: 'normal' },
          logs: { url: `http://127.0.0.1:${port}/v1/logs`, batchSize: 200, flushIntervalMs: 10000, timeoutMs: 5000, compression: 'none', priority: 'normal' },
          profiles: { url: `http://127.0.0.1:${port}/v1/profiles`, batchSize: 5, flushIntervalMs: 30000, timeoutMs: 15000, compression: 'none', priority: 'low' },
          events: { url: `http://127.0.0.1:${port}/v1/events`, batchSize: 50, flushIntervalMs: 5000, timeoutMs: 5000, compression: 'none', priority: 'normal' },
          crons: { url: `http://127.0.0.1:${port}/v1/crons`, batchSize: 1, flushIntervalMs: 0, timeoutMs: 5000, compression: 'none', priority: 'high' },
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
        piiDetection: { enabled: true, maskEmails: true, maskPhones: true, maskIPs: false, maskCreditCards: true, maskSSNs: true },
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
        generatedBy: 'benchmark-mock-server',
        configHash: 'sha256:0000000000000000000000000000000000000000000000000000000000000000',
      },
    },
  }
}

// Subprocess runner mode
if (process.argv[2] === '--run-scenario') {
  const scenario = process.argv[3]
  const mockPort = process.argv[4] ? parseInt(process.argv[4], 10) : 0

  if (mockPort > 0) {
    process.env['LYNKTRACE_ENDPOINT'] = `http://127.0.0.1:${mockPort}`
    process.env['PULSE_ENDPOINT'] = `http://127.0.0.1:${mockPort}`
  }

  const {
    init,
    shutdown,
    captureException,
    captureRequest,
    captureEvent,
  } = await import('../dist/index.js')

  const captureError = captureException
  const captureCustomEvent = captureEvent

  if (scenario === 'dormant' || scenario === 'active') {
    await init({
      apiKey: 'test-api-key-benchmark',
      offlineQueue: false,
      initRetries: 0,
      initTimeoutMs: 5000,
    })
  }

  const TOTAL_RUNS = 10_000
  const WARMUP_RUNS = 1_000

  // 1. Measure captureError
  const errorLatencies = []
  const testError = new Error('Benchmark test error')
  for (let i = 0; i < TOTAL_RUNS; i++) {
    const start = process.hrtime.bigint()
    captureError(testError)
    const end = process.hrtime.bigint()
    if (i >= WARMUP_RUNS) {
      errorLatencies.push(Number(end - start) / 1000) // microsecond
    }
  }

  // 2. Measure captureRequest
  const requestLatencies = []
  const reqSample = {
    method: 'GET',
    url: 'https://api.example.com/v1/items?page=1',
    statusCode: 200,
    duration: 35,
    timestamp: Date.now(),
    headers: { 'user-agent': 'BenchmarkClient/1.0', 'content-type': 'application/json' },
  }
  for (let i = 0; i < TOTAL_RUNS; i++) {
    const start = process.hrtime.bigint()
    captureRequest(reqSample)
    const end = process.hrtime.bigint()
    if (i >= WARMUP_RUNS) {
      requestLatencies.push(Number(end - start) / 1000)
    }
  }

  // 3. Measure captureCustomEvent
  const eventLatencies = []
  const customEvt = {
    type: 'custom',
    name: 'order_checkout_completed',
    timestamp: Date.now(),
    attributes: { cartId: 'c_9921', totalUsd: 149.99, itemCount: 3 },
  }
  for (let i = 0; i < TOTAL_RUNS; i++) {
    const start = process.hrtime.bigint()
    captureCustomEvent(customEvt)
    const end = process.hrtime.bigint()
    if (i >= WARMUP_RUNS) {
      eventLatencies.push(Number(end - start) / 1000)
    }
  }

  const results = {
    scenario,
    captureError: calculatePercentiles(errorLatencies),
    captureRequest: calculatePercentiles(requestLatencies),
    captureCustomEvent: calculatePercentiles(eventLatencies),
    rssMb: Math.round((process.memoryUsage().rss / 1024 / 1024) * 100) / 100,
    heapUsedMb: Math.round((process.memoryUsage().heapUsed / 1024 / 1024) * 100) / 100,
  }

  await shutdown(1000).catch(() => {})
  process.send(results)
  await new Promise(r => setTimeout(r, 100))
  process.exit(0)
} else {
  // Master coordinator
async function runSubprocess(scenario, port = 0) {
  return new Promise((resolve, reject) => {
    const child = fork(fileURLToPath(import.meta.url), [
      '--run-scenario',
      scenario,
      String(port),
    ])

    let result = null
    child.on('message', msg => {
      result = msg
    })

    child.on('exit', code => {
      if (code === 0 && result) {
        resolve(result)
      } else {
        reject(new Error(`Scenario ${scenario} exited with code ${code}`))
      }
    })

    child.on('error', reject)
  })
}

function startMockServer(type) {
  return new Promise((resolve) => {
    let port = 0
    const server = http.createServer((req, res) => {
      req.on('data', () => {})
      req.on('end', () => {
        if (req.url === '/v1/init') {
          const config = buildConfig(type, port)
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(config))
        } else {
          // Instant 0ms 200 OK for batch ingest
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ success: true, processed: 1 }))
        }
      })
    })

    server.listen(0, '127.0.0.1', () => {
      port = server.address().port
      resolve({ server, port })
    })
  })
}

async function main() {
  console.log('=== Starting LynkTrace SDK Per-Event Latency Benchmark ===')

  // Scenario (a): SDK uninitialized
  console.log('Running Scenario (a): SDK uninitialized (baseline cost)...')
  const scenarioA = await runSubprocess('uninitialized')
  console.log('  captureError p50:', scenarioA.captureError.p50Us, 'µs, p99:', scenarioA.captureError.p99Us, 'µs')
  console.log('  captureRequest p50:', scenarioA.captureRequest.p50Us, 'µs, p99:', scenarioA.captureRequest.p99Us, 'µs')
  console.log('  captureCustomEvent p50:', scenarioA.captureCustomEvent.p50Us, 'µs, p99:', scenarioA.captureCustomEvent.p99Us, 'µs')

  // Scenario (b): SDK initialized, dormant remote config
  console.log('\nRunning Scenario (b): SDK initialized, dormant remote config...')
  const dormantServer = await startMockServer('dormant')
  const scenarioB = await runSubprocess('dormant', dormantServer.port)
  dormantServer.server.close()
  console.log('  captureError p50:', scenarioB.captureError.p50Us, 'µs, p99:', scenarioB.captureError.p99Us, 'µs')
  console.log('  captureRequest p50:', scenarioB.captureRequest.p50Us, 'µs, p99:', scenarioB.captureRequest.p99Us, 'µs')
  console.log('  captureCustomEvent p50:', scenarioB.captureCustomEvent.p50Us, 'µs, p99:', scenarioB.captureCustomEvent.p99Us, 'µs')

  // Scenario (c): SDK initialized, all features on, local mock server draining batches with 0ms delay
  console.log('\nRunning Scenario (c): SDK initialized, all features active, 0ms mock server drain...')
  const activeServer = await startMockServer('active')
  const scenarioC = await runSubprocess('active', activeServer.port)
  activeServer.server.close()
  console.log('  captureError p50:', scenarioC.captureError.p50Us, 'µs, p99:', scenarioC.captureError.p99Us, 'µs')
  console.log('  captureRequest p50:', scenarioC.captureRequest.p50Us, 'µs, p99:', scenarioC.captureRequest.p99Us, 'µs')
  console.log('  captureCustomEvent p50:', scenarioC.captureCustomEvent.p50Us, 'µs, p99:', scenarioC.captureCustomEvent.p99Us, 'µs')

  const finalOutput = {
    timestamp: new Date().toISOString(),
    node_version: process.version,
    platform: process.platform,
    iterations_per_scenario: 10_000,
    warmup_dropped: 1_000,
    measured_iterations: 9_000,
    units: 'microseconds (µs)',
    scenarios: {
      uninitialized_baseline: scenarioA,
      initialized_dormant: scenarioB,
      initialized_all_features_active: scenarioC,
    },
  }

  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(finalOutput, null, 2), 'utf8')
  console.log(`\nBenchmark completed! Results written to ${OUTPUT_FILE}`)
}

  main().catch(err => {
    console.error('Benchmark failed:', err)
    process.exit(1)
  })
}
