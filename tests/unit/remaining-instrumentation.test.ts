import { it, before, after, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import dns from 'node:dns'
import { trace, context, ROOT_CONTEXT, createTraceState, SpanStatusCode, diag, DiagLogLevel } from '@opentelemetry/api'
import { suppressTracing, W3CTraceContextPropagator } from '@opentelemetry/core'
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node'
import { SimpleSpanProcessor, InMemorySpanExporter } from '@opentelemetry/sdk-trace-base'
import { createKafkaInstrumentation } from '../../src/instrumentation/kafka.js'
import { createSqsSnsInstrumentation } from '../../src/instrumentation/sqs-sns.js'
import { createSQLiteInstrumentation } from '../../src/instrumentation/sqlite.js'
import { createCassandraInstrumentation } from '../../src/instrumentation/cassandra.js'
import { createDynamoDBInstrumentation } from '../../src/instrumentation/dynamodb.js'
import { createMSSQLInstrumentation } from '../../src/instrumentation/mssql.js'
import { createElasticsearchInstrumentation } from '../../src/instrumentation/elasticsearch.js'
import { createGrpcInstrumentation } from '../../src/instrumentation/grpc.js'
import { createDNSInstrumentation } from '../../src/instrumentation/dns.js'
import { MongooseInstrumentation } from '../../src/instrumentation/mongoose.js'
import { createPinoHooks, pinoTraceMixin } from '../../src/instrumentation/pino.js'
import { createContextStore, withContext } from '../../src/core/context.js'
import { LoggingSubsystem } from '../../src/subsystems/logging-subsystem.js'
import { EntitlementGate } from '../../src/core/entitlement-gate.js'
import { ConfigManager } from '../../src/core/config-manager.js'
import { registerBootstrapAutoInstrumentations, registerAutoInstrumentations, resetAutoInstrumentations } from '../../src/instrumentation/auto-instrument.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'

const exporter = new InMemorySpanExporter()
const provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] })
before(() => provider.register({ propagator: new W3CTraceContextPropagator() }))
after(() => provider.shutdown())
afterEach(() => { exporter.reset(); LoggingSubsystem.reset() })

async function withModules(modules: Record<string, any>, run: () => unknown | Promise<unknown>) {
  const oldDirectory = process.cwd()
  const directory = mkdtempSync(join(tmpdir(), 'lynktrace-instrumentation-'))
  const key = Symbol.for(`lynktrace-test-modules-${directory}`)
  ;(globalThis as any)[key] = modules
  const request = createRequire(join(directory, 'package.json'))
  try {
    for (const name of Object.keys(modules)) {
      const target = join(directory, 'node_modules', name)
      mkdirSync(target, { recursive: true })
      writeFileSync(join(target, 'package.json'), JSON.stringify({ name, main: 'index.cjs' }))
      writeFileSync(join(target, 'index.cjs'), `module.exports = globalThis[Symbol.for(${JSON.stringify(Symbol.keyFor(key))})][${JSON.stringify(name)}]`)
    }
    process.chdir(directory)
    return await run()
  } finally {
    for (const name of Object.keys(modules)) { try { delete request.cache[request.resolve(name)] } catch {} }
    process.chdir(oldDirectory)
    delete (globalThis as any)[key]
    rmSync(directory, { recursive: true, force: true })
  }
}

it('Kafka mixed-parent batches link every source trace and teardown restores creation hooks', async () => {
  class Kafka {
    consumer() { return { configuration: null as any, run(configuration: any) { this.configuration = configuration } } }
  }
  const original = Kafka.prototype.consumer
  await withModules({ kafkajs: { Kafka } }, async () => {
    const instrumentation = createKafkaInstrumentation(true)!
    try {
      const consumer = new Kafka().consumer()
      let activeTrace: string | undefined
      consumer.run({ eachBatch: async () => { activeTrace = trace.getActiveSpan()?.spanContext().traceId; return 'done' } })
      const first = '1'.repeat(32)
      const second = '2'.repeat(32)
      const payload = { batch: { topic: 'orders', partition: 3, messages: [
        { headers: { traceparent: `00-${first}-${'a'.repeat(16)}-01` } },
        { headers: { traceparent: `00-${second}-${'b'.repeat(16)}-01` } },
      ] } }
      assert.equal(await consumer.configuration.eachBatch(payload), 'done')
      await provider.forceFlush()
      const span = exporter.getFinishedSpans()[0]!
      assert.equal(span.parentSpanContext, undefined)
      assert.deepEqual(span.links.map(link => link.context.traceId), [first, second])
      assert.notEqual(activeTrace, first)
      assert.notEqual(activeTrace, second)
      instrumentation.disable()
      await consumer.configuration.eachBatch(payload)
      assert.equal(exporter.getFinishedSpans().length, 1)
      instrumentation.enable()
      await consumer.configuration.eachBatch(payload)
      assert.equal(exporter.getFinishedSpans().length, 2)
    } finally { instrumentation.teardown() }
    assert.equal(Kafka.prototype.consumer, original)
    const again = createKafkaInstrumentation(true)
    assert.ok(again)
    again.teardown()
  })
})

it('SQS/SNS single and batch propagation retain app attributes and never exceed ten', async () => {
  class SQSClient { send(command: any) { return Promise.resolve(command.input) } }
  class SNSClient { send(command: any) { return Promise.resolve(command.input) } }
  class SendMessageCommand { constructor(public input: any) {} }
  class SendMessageBatchCommand { constructor(public input: any) {} }
  class PublishCommand { constructor(public input: any) {} }
  class PublishBatchCommand { constructor(public input: any) {} }
  const originalSqs = SQSClient.prototype.send
  const originalSns = SNSClient.prototype.send
  const attributes = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, index) => [`app${index}`, { DataType: 'String', StringValue: 'kept' }]))
  await withModules({ '@aws-sdk/client-sqs': { SQSClient }, '@aws-sdk/client-sns': { SNSClient } }, async () => {
    const instrumentation = createSqsSnsInstrumentation(true, true)!
    const parent = trace.setSpanContext(ROOT_CONTEXT, { traceId: '1'.repeat(32), spanId: '2'.repeat(16), traceFlags: 1, traceState: createTraceState('vendor=sample') })
    try {
      for (const count of [8, 9, 10]) {
        const command = new SendMessageCommand({ QueueUrl: 'queue', MessageAttributes: attributes(count) })
        await context.with(parent, () => new SQSClient().send(command))
        assert.ok(Object.keys(command.input.MessageAttributes).length <= 10)
        for (let index = 0; index < count; index++) assert.equal(command.input.MessageAttributes[`app${index}`].StringValue, 'kept')
        if (count < 10) assert.match(command.input.MessageAttributes.traceparent.StringValue, /^00-/)
      }
      const batch = new SendMessageBatchCommand({ Entries: [{ Id: 'one', MessageAttributes: attributes(9) }, { Id: 'two', MessageAttributes: attributes(10) }] })
      await context.with(parent, () => new SQSClient().send(batch))
      assert.equal(batch.input.MessageAttributes, undefined, 'SQS batch attributes belong to each entry')
      assert.equal(Object.keys(batch.input.Entries[0].MessageAttributes).length, 10)
      assert.equal(Object.keys(batch.input.Entries[1].MessageAttributes).length, 10)
      const sns = new PublishCommand({ TopicArn: 'topic', MessageAttributes: attributes(10) })
      await context.with(parent, () => new SNSClient().send(sns))
      assert.equal(Object.keys(sns.input.MessageAttributes).length, 10)
      const snsBatch = new PublishBatchCommand({ PublishBatchRequestEntries: [{ Id: 'one', MessageAttributes: attributes(9) }] })
      await context.with(parent, () => new SNSClient().send(snsBatch))
      assert.equal(Object.keys(snsBatch.input.PublishBatchRequestEntries[0].MessageAttributes).length, 10)
      instrumentation.disable()
      const count = exporter.getFinishedSpans().length
      await new SQSClient().send(new SendMessageCommand({ QueueUrl: 'queue' }))
      assert.equal(exporter.getFinishedSpans().length, count)
    } finally { instrumentation.teardown() }
    assert.equal(SQSClient.prototype.send, originalSqs)
    assert.equal(SNSClient.prototype.send, originalSns)
  })
})

it('SQLite teardown restores existing statement methods and permits a fresh instrumentation cycle', async () => {
  class Statement { run() { return 1 }; get() { return { id: 1 } }; all() { return [{ id: 1 }] } }
  class Database { prepare(_source: string) { return new Statement() } }
  const original = Database.prototype.prepare
  await withModules({ 'better-sqlite3': Database }, async () => {
    const instrumentation = createSQLiteInstrumentation(true)!
    const statement = new Database().prepare("SELECT 'private'")
    try {
      assert.notEqual(statement.run, Statement.prototype.run)
      assert.equal(statement.run(), 1)
      assert.equal(exporter.getFinishedSpans()[0]!.attributes['db.statement'], "SELECT '?'")
      instrumentation.disable()
      statement.get()
      assert.equal(exporter.getFinishedSpans().length, 1)
      instrumentation.enable()
      statement.all()
      assert.equal(exporter.getFinishedSpans().length, 2)
    } finally { instrumentation.teardown() }
    assert.equal(Database.prototype.prepare, original)
    for (const key of ['run', 'get', 'all'] as const) {
      assert.equal(statement[key], Statement.prototype[key])
      assert.equal(Object.hasOwn(statement, key), false)
    }
    const again = createSQLiteInstrumentation(true, { captureQueries: false })!
    try {
      new Database().prepare('SELECT secret').run()
      assert.equal(exporter.getFinishedSpans().at(-1)!.attributes['db.statement'], undefined)
    } finally { again.teardown() }
  })
})

it('gRPC instruments all client modes, optional argument overloads, and host-visible stream errors', async () => {
  class Metadata { values: Record<string, string> = {}; set(key: string, value: string) { this.values[key] = value }; get(key: string) { return [this.values[key]] }; getMap() { return this.values }; clone() { return Object.assign(new Metadata(), { values: { ...this.values } }) } }
  class Client {
    calls: Array<{ args: any[]; result: EventEmitter }> = []
    invoke(args: any[]) { const result = new EventEmitter(); this.calls.push({ args, result }); return result }
    makeUnaryRequest(...args: any[]) { return this.invoke(args) }
    makeClientStreamRequest(...args: any[]) { return this.invoke(args) }
    makeServerStreamRequest(...args: any[]) { return this.invoke(args) }
    makeBidiStreamRequest(...args: any[]) { return this.invoke(args) }
  }
  const originals = { unary: Client.prototype.makeUnaryRequest, bidi: Client.prototype.makeBidiStreamRequest }
  await withModules({ '@grpc/grpc-js': { Client, Metadata } }, async () => {
    const instrumentation = createGrpcInstrumentation(true)!
    try {
      const client = new Client()
      const serializer = (value: any) => value
      let response: any
      const unary = client.makeUnaryRequest('/Orders/Get', serializer, serializer, {}, (error: any, value: any) => { assert.equal(error, null); response = value })
      const first = client.calls[0]!
      assert.equal(first.result, unary)
      assert.ok(first.args[4] instanceof Metadata)
      assert.match(first.args[4].get('traceparent')[0]!, /^00-/)
      first.args[6](null, 'received')
      assert.equal(response, 'received')
      const upload = client.makeClientStreamRequest('/Orders/Upload', serializer, serializer, { deadline: 42 }, () => {})
      const second = client.calls[1]!
      assert.equal(second.args[4].deadline, 42)
      second.args[5](null, {})
      assert.equal(upload, second.result)
      const download = client.makeServerStreamRequest('/Orders/Watch', serializer, serializer, {}, new Metadata())
      download.emit('status', { code: 0 })
      const bidi = client.makeBidiStreamRequest('/Orders/Chat', serializer, serializer, { deadline: 99 })
      assert.equal(client.calls[3]!.args[4].deadline, 99)
      assert.throws(() => bidi.emit('error', new Error('stream failure')), /stream failure/)
      await provider.forceFlush()
      assert.equal(exporter.getFinishedSpans().length, 4)
      assert.equal(exporter.getFinishedSpans().at(-1)!.status.code, SpanStatusCode.ERROR)
    } finally { instrumentation.teardown() }
    assert.equal(Client.prototype.makeUnaryRequest, originals.unary)
    assert.equal(Client.prototype.makeBidiStreamRequest, originals.bidi)
  })
})

it('gRPC server handlers extract incoming context for unary and streaming RPCs', async () => {
  class Metadata { value = `00-${'3'.repeat(32)}-${'4'.repeat(16)}-01`; set() {}; getMap() { return { traceparent: this.value } }; get() { return [this.value] } }
  class Client { makeUnaryRequest() {} }
  class Server { handlers: any; addService(_service: any, implementation: any) { this.handlers = implementation } }
  const original = Server.prototype.addService
  await withModules({ '@grpc/grpc-js': { Client, Server, Metadata } }, async () => {
    const instrumentation = createGrpcInstrumentation(true)!
    try {
      const server = new Server()
      const definitions: any = {}
      const handlers: any = {}
      const seen: string[] = []
      for (const [name, requestStream, responseStream] of [['Unary', false, false], ['Upload', true, false], ['Watch', false, true], ['Chat', true, true]] as const) {
        definitions[name] = { path: `/Orders/${name}`, requestStream, responseStream }
        handlers[name] = (call: any, callback?: any) => {
          seen.push(trace.getActiveSpan()!.spanContext().traceId)
          if (callback) callback(null, {})
          else call.emit('finish')
        }
      }
      server.addService(definitions, handlers)
      for (const name of Object.keys(definitions)) {
        const call = Object.assign(new EventEmitter(), { metadata: new Metadata() })
        server.handlers[name](call, definitions[name].responseStream ? undefined : () => {})
      }
      assert.deepEqual(seen, Array(4).fill('3'.repeat(32)))
      assert.equal(exporter.getFinishedSpans().length, 4)
      assert.ok(exporter.getFinishedSpans().every(span => span.parentSpanContext?.isRemote))
    } finally { instrumentation.teardown() }
    assert.equal(Server.prototype.addService, original)
  })
})

it('DNS formats all:true results, supports promises/resolve, and excludes internal or suppressed queries', async () => {
  const originalLookup = dns.lookup
  const originalResolve = dns.resolve4
  const promiseOriginal = dns.promises.lookup
  const oldEndpoint = process.env.SDK_BASE_URL
  const values = [{ address: '192.0.2.1', family: 4 }, { address: '2001:db8::1', family: 6 }]
  dns.lookup = ((_host: string, ...args: any[]) => args.at(-1)(null, values)) as any
  dns.resolve4 = ((_host: string, ...args: any[]) => args.at(-1)(null, ['192.0.2.1'])) as any
  dns.promises.lookup = (async () => values) as any
  process.env.SDK_BASE_URL = 'https://ingest.test/api'
  const stubLookup = dns.lookup
  const instrumentation = createDNSInstrumentation(true)!
  try {
    await new Promise<void>(resolve => dns.lookup('application.test', { all: true }, (error, value) => { assert.equal(error, null); assert.equal(value, values); resolve() }))
    await dns.promises.lookup('application.test', { all: true })
    await new Promise<void>(resolve => dns.resolve4('application.test', () => resolve()))
    const spans = exporter.getFinishedSpans()
    assert.equal(spans.length, 3)
    assert.equal(spans[0]!.attributes['dns.address'], '192.0.2.1,2001:db8::1')
    assert.deepEqual(spans[0]!.attributes['dns.family'], [4, 6])
    await dns.promises.lookup('ingest.test')
    await context.with(suppressTracing(ROOT_CONTEXT), () => dns.promises.lookup('application.test'))
    assert.equal(exporter.getFinishedSpans().length, 3)
    instrumentation.teardown()
    assert.equal(dns.lookup, stubLookup)
  } finally {
    instrumentation.teardown()
    dns.lookup = originalLookup; dns.resolve4 = originalResolve; dns.promises.lookup = promiseOriginal
    if (oldEndpoint === undefined) delete process.env.SDK_BASE_URL; else process.env.SDK_BASE_URL = oldEndpoint
  }
})

it('Mongoose discovery never invokes arbitrary matching global accessors', () => {
  let reads = 0
  const names = ['mongo_connection_test', 'db_accessor_test', 'mongoose']
  const descriptors = names.map(name => Object.getOwnPropertyDescriptor(globalThis, name))
  try {
    for (const name of names) Object.defineProperty(globalThis, name, { configurable: true, enumerable: true, get() { reads++; throw new Error('host getter must not run') } })
    const instrumentation = new MongooseInstrumentation({ enabled: false })
    assert.doesNotThrow(() => instrumentation._checkExistingModule())
    instrumentation.disable()
    assert.equal(reads, 0)
  } finally {
    names.forEach((name, index) => { if (descriptors[index]) Object.defineProperty(globalThis, name, descriptors[index]!); else delete (globalThis as any)[name] })
  }
})

it('Pino uses canonical correlation fields and structured hooks capture without JSON.parse', t => {
  t.mock.method(EntitlementGate, 'isAllowed', () => true)
  const emitted: any[] = []
  LoggingSubsystem.initialize({ features: { logging: true }, killswitches: { disableLogs: false }, entitlements: { logging: true }, logs: { enabled: true, captureConsole: false, levels: ['info', 'error'], maxLogSize: 4096 }, sdk: {} } as any,
    event => emitted.push(event), { sdkName: 'test', sdkVersion: 'test' } as any)
  const parsing = t.mock.method(JSON, 'parse')
  const hooks = createPinoHooks({ level: 'info' })
  const data = { order: 42 }
  let writes = 0
  const receiver = {}
  withContext(createContextStore('pino-test', 1, { traceId: 'trace', spanId: 'span' }), () => {
    assert.deepEqual(pinoTraceMixin(), { trace_id: 'trace', span_id: 'span' })
    const value = hooks.logMethod.call(receiver, [data, 'order %s', 'received'], function(this: any, ...args: any[]) {
      assert.equal(this, receiver); assert.equal(args[0], data); writes++; return 'written'
    }, 30)
    assert.equal(value, 'written')
  })
  assert.equal(writes, 1)
  assert.equal(parsing.mock.callCount(), 0)
  assert.equal(emitted.length, 1)
  assert.equal(emitted[0].message, 'order received')
  assert.equal(emitted[0].traceId, 'trace')
})

it('database instrumentation omits absent initial and completion attributes without OTel warnings', async () => {
  class CassandraClient { execute() { return Promise.resolve({}) } }
  class DynamoDBClient { config = { region: async () => 'us-east-1' }; send() { return Promise.resolve({}) } }
  class Connection { execSql(request: any) { request.userCallback(null, undefined, []) } }
  class ElasticClient { search() { return Promise.resolve({}) }; index() { return Promise.resolve({}) }; bulk() { return Promise.resolve({}) } }
  const warnings: any[][] = []
  diag.setLogger({ error() {}, warn: (...args) => { warnings.push(args) }, info() {}, debug() {}, verbose() {} }, DiagLogLevel.WARN)
  try {
    await withModules({ 'cassandra-driver': { Client: CassandraClient }, '@aws-sdk/client-dynamodb': { DynamoDBClient }, tedious: { Connection }, '@elastic/elasticsearch': { Client: ElasticClient } }, async () => {
      const controls = [createCassandraInstrumentation(true, { captureQueries: false }), createDynamoDBInstrumentation(true), createMSSQLInstrumentation(true, { captureQueries: false }), createElasticsearchInstrumentation(true)]
      try {
        assert.ok(controls.every(Boolean))
        await new CassandraClient().execute()
        await new DynamoDBClient().send()
        new Connection().execSql({ sqlTextOrProcedure: 'SELECT private', userCallback() {} })
        await new ElasticClient().search()
        await new ElasticClient().index()
        await new ElasticClient().bulk()
        assert.equal(warnings.length, 0, JSON.stringify(warnings))
        assert.equal(exporter.getFinishedSpans().length, 6)
        assert.equal(exporter.getFinishedSpans().find(span => span.name.startsWith('DynamoDB'))!.attributes['aws.region'], undefined)
      } finally { for (const control of controls) control?.teardown() }
    })
  } finally { diag.disable() }
})

it('bootstrap upgrade enforces independent remote SQS/SNS enable flags on existing clients', async () => {
  class SQSClient { send(_command: any) { return Promise.resolve('sent') } }
  class SNSClient { send(_command: any) { return Promise.resolve('published') } }
  class SendMessageCommand { constructor(public input: any) {} }
  class PublishCommand { constructor(public input: any) {} }
  await withModules({ '@aws-sdk/client-sqs': { SQSClient }, '@aws-sdk/client-sns': { SNSClient } }, async () => {
    for (const [sqs, sns] of [[false, true], [true, false]]) {
      resetAutoInstrumentations()
      ConfigManager.reset()
      try {
        registerBootstrapAutoInstrumentations()
        const config = structuredClone(TEST_REMOTE_CONFIG) as any
        config.instrumentation = { ...config.instrumentation, sqs, sns }
        ConfigManager.getInstance().initialize({} as any, config)
        registerAutoInstrumentations()
        exporter.reset()
        await new SQSClient().send(new SendMessageCommand({ QueueUrl: 'remote-config' }))
        await new SNSClient().send(new PublishCommand({ TopicArn: 'remote-config' }))
        const names = exporter.getFinishedSpans().map(span => span.name)
        assert.equal(names.includes('SQS.SendMessage'), sqs, names.join(','))
        assert.equal(names.includes('SNS.Publish'), sns, names.join(','))
      } finally { resetAutoInstrumentations(); ConfigManager.reset() }
    }
  })
})
