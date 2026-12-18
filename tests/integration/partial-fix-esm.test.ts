import { it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'

it('F-07: native ESM Kafka and AMQP drivers with top-level await get real spans and teardown', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'lynktrace-esm-drivers-'))
  const sourceUrl = (file: string) => JSON.stringify(pathToFileURL(resolve('dist-tests', 'src', file)).href)
  const dependencyUrl = (name: string) => JSON.stringify(pathToFileURL(createRequire(import.meta.url).resolve(name)).href)
  try {
    for (const [name, source] of Object.entries({
      kafkajs: `await Promise.resolve(); export class Kafka { producer() { return { send: async () => 'sent' } } }`,
      amqplib: `await Promise.resolve(); export async function connect() { return { createChannel: async () => ({ publish() { return true } }) } }`
    })) {
      const target = join(directory, 'node_modules', name)
      mkdirSync(target, { recursive: true })
      writeFileSync(join(target, 'package.json'), JSON.stringify({ name, type: 'module', exports: './index.js' }))
      writeFileSync(join(target, 'index.js'), source)
    }
    writeFileSync(join(directory, 'package.json'), '{"type":"module"}')
    writeFileSync(
      join(directory, 'run.mjs'),
      `
      import assert from 'node:assert/strict'
      import { registerEsmLoaderHooks } from ${sourceUrl('instrumentation/esm-loader.js')}
      import { deferModuleInstrumentation, resolveModuleSafe } from ${sourceUrl('instrumentation/safe-wrapper.js')}
      import { createKafkaInstrumentation } from ${sourceUrl('instrumentation/kafka.js')}
      import { createAMQPInstrumentation } from ${sourceUrl('instrumentation/amqplib.js')}
      import { NodeTracerProvider } from ${dependencyUrl('@opentelemetry/sdk-trace-node')}
      import { SimpleSpanProcessor, InMemorySpanExporter } from ${dependencyUrl('@opentelemetry/sdk-trace-base')}
      const exporter = new InMemorySpanExporter()
      const provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] })
      provider.register()
      assert.equal(registerEsmLoaderHooks(), true)
      assert.equal(resolveModuleSafe('kafkajs'), null, 'top-level await cannot be synchronously required')
      let kafka, amqp
      const stopKafka = deferModuleInstrumentation('kafkajs', () => createKafkaInstrumentation(true), value => { kafka = value })
      const stopAmqp = deferModuleInstrumentation('amqplib', () => createAMQPInstrumentation(true), value => { amqp = value })
      stopKafka.disable()
      const { Kafka } = await import('kafkajs')
      const rabbit = await import('amqplib')
      assert.equal(kafka, undefined, 'a driver disabled by remote config must stay unpatched when it loads')
      stopKafka.enable()
      assert.ok(kafka); assert.ok(amqp)
      assert.equal(await new Kafka().producer().send({ topic: 'test', messages: [{ value: 'message' }] }), 'sent')
      const channel = await (await rabbit.connect()).createChannel()
      assert.equal(channel.publish('test', '', Buffer.from('message')), true)
      await provider.forceFlush()
      const spans = exporter.getFinishedSpans()
      assert.ok(spans.some(span => span.name === 'kafka.produce test'))
      assert.ok(spans.some(span => span.name === 'amqp.publish test'))
      stopKafka(); stopAmqp()
      const count = exporter.getFinishedSpans().length
      await new Kafka().producer().send({ topic: 'disabled', messages: [] })
      await provider.forceFlush()
      assert.equal(exporter.getFinishedSpans().length, count)
      await provider.shutdown()
      console.log('ESM_DRIVER_SPANS_OK')
    `
    )
    const result = await new Promise<{ code: number | null; output: string }>((resolveChild, reject) => {
      const child = spawn(process.execPath, ['run.mjs'], { cwd: directory, env: { ...process.env, NODE_ENV: 'test' } })
      let output = ''
      child.stdout.on('data', (chunk) => {
        output += chunk
      })
      child.stderr.on('data', (chunk) => {
        output += chunk
      })
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        child.kill()
      }, 20_000)
      child.once('error', error => { clearTimeout(timer); reject(error) })
      child.once('close', (code) => {
        clearTimeout(timer)
        // Windows holds the fixture directory until the child has closed.
        if (timedOut) return reject(new Error(`ESM fixture timed out: ${output}`))
        resolveChild({ code, output })
      })
    })
    assert.equal(result.code, 0, result.output)
    assert.match(result.output, /ESM_DRIVER_SPANS_OK/)
  } finally {
    rmSync(directory, { recursive: true, force: true, maxRetries: 3 })
  }
})
