import { it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'

it('native ESM SQS, late SNS, and TypeORM drivers emit spans, respect controls, and reinitialize', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'lynktrace-esm-remaining-'))
  const sourceUrl = (file: string) => JSON.stringify(new URL(`../../src/${file}`, import.meta.url).href)
  const dependencyUrl = (name: string) => JSON.stringify(pathToFileURL(createRequire(import.meta.url).resolve(name)).href)
  const fixtureUrl = JSON.stringify(new URL('../fixtures/remote-config.js', import.meta.url).href)
  try {
    const modules = {
      '@aws-sdk/client-sqs': `await Promise.resolve(); export class SQSClient { async send(command) { return 'sent' } }; export class SendMessageCommand { constructor(input) { this.input = input } }; export const originalSend = SQSClient.prototype.send`,
      '@aws-sdk/client-sns': `await Promise.resolve(); export class SNSClient { async send(command) { return 'published' } }; export class PublishCommand { constructor(input) { this.input = input } }; export const originalSend = SNSClient.prototype.send`,
      typeorm: `await Promise.resolve(); export class Repository { async find() { return ['found'] } }; export const originalFind = Repository.prototype.find`,
    }
    for (const [name, source] of Object.entries(modules)) {
      const target = join(directory, 'node_modules', name)
      mkdirSync(target, { recursive: true })
      writeFileSync(join(target, 'package.json'), JSON.stringify({ name, type: 'module', exports: './index.js' }))
      writeFileSync(join(target, 'index.js'), source)
    }
    writeFileSync(join(directory, 'package.json'), '{"type":"module"}')
    writeFileSync(join(directory, 'run.mjs'), `
      import assert from 'node:assert/strict'
      import { registerEsmLoaderHooks } from ${sourceUrl('instrumentation/esm-loader.js')}
      import { deferModuleInstrumentation } from ${sourceUrl('instrumentation/safe-wrapper.js')}
      import { createSqsSnsInstrumentation } from ${sourceUrl('instrumentation/sqs-sns.js')}
      import { createTypeORMInstrumentation } from ${sourceUrl('instrumentation/typeorm.js')}
      import { registerBootstrapAutoInstrumentations, registerAutoInstrumentations, resetAutoInstrumentations } from ${sourceUrl('instrumentation/auto-instrument.js')}
      import { ConfigManager } from ${sourceUrl('core/config-manager.js')}
      import { TEST_REMOTE_CONFIG } from ${fixtureUrl}
      import { NodeTracerProvider } from ${dependencyUrl('@opentelemetry/sdk-trace-node')}
      import { SimpleSpanProcessor, InMemorySpanExporter } from ${dependencyUrl('@opentelemetry/sdk-trace-base')}
      const exporter = new InMemorySpanExporter()
      const provider = new NodeTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] })
      provider.register()
      assert.equal(registerEsmLoaderHooks(), true)
      let activations = 0
      const stopAws = deferModuleInstrumentation('sqs_sns', () => createSqsSnsInstrumentation(true, true), () => { activations++ })
      const stopOrm = deferModuleInstrumentation('typeorm', () => createTypeORMInstrumentation(true), () => {})
      const sqs = await import('@aws-sdk/client-sqs')
      const orm = await import('typeorm')
      assert.equal(activations, 1)
      assert.equal(await new sqs.SQSClient().send(new sqs.SendMessageCommand({ QueueUrl: 'test', MessageBody: 'value' })), 'sent')
      assert.deepEqual(await new orm.Repository().find(), ['found'])
      stopAws.disable()
      const sns = await import('@aws-sdk/client-sns')
      const before = exporter.getFinishedSpans().length
      await new sns.SNSClient().send(new sns.PublishCommand({ TopicArn: 'test', Message: 'value' }))
      assert.equal(exporter.getFinishedSpans().length, before)
      assert.equal(activations, 1)
      stopAws.enable()
      assert.equal(activations, 2, 'a later namespace must activate even when the first driver was already patched')
      assert.equal(await new sns.SNSClient().send(new sns.PublishCommand({ TopicArn: 'test', Message: 'value' })), 'published')
      stopOrm.disable()
      const disabledCount = exporter.getFinishedSpans().length
      await new orm.Repository().find()
      assert.equal(exporter.getFinishedSpans().length, disabledCount)
      stopOrm.enable()
      await new orm.Repository().find()
      await provider.forceFlush()
      const names = exporter.getFinishedSpans().map(span => span.name)
      for (const name of ['SQS.SendMessage', 'SNS.Publish', 'typeorm.find']) assert.ok(names.includes(name), names.join(','))
      stopAws(); stopOrm()
      assert.equal(sqs.SQSClient.prototype.send, sqs.originalSend)
      assert.equal(sns.SNSClient.prototype.send, sns.originalSend)
      assert.equal(orm.Repository.prototype.find, orm.originalFind)
      const oldCount = exporter.getFinishedSpans().length
      await new sqs.SQSClient().send(new sqs.SendMessageCommand({ QueueUrl: 'disabled' }))
      await new orm.Repository().find()
      assert.equal(exporter.getFinishedSpans().length, oldCount)
      const againAws = deferModuleInstrumentation('sqs_sns', () => createSqsSnsInstrumentation(true, true), () => {})
      const againOrm = deferModuleInstrumentation('typeorm', () => createTypeORMInstrumentation(true), () => {})
      await new sqs.SQSClient().send(new sqs.SendMessageCommand({ QueueUrl: 'again' }))
      await new sns.SNSClient().send(new sns.PublishCommand({ TopicArn: 'again' }))
      await new orm.Repository().find()
      assert.equal(exporter.getFinishedSpans().length, oldCount + 3, 'replayed ESM namespaces must instrument on a fresh lifecycle')
      againAws(); againOrm()
      for (const [allowSqs, allowSns] of [[false, true], [true, false]]) {
        resetAutoInstrumentations()
        ConfigManager.reset()
        registerBootstrapAutoInstrumentations()
        const config = structuredClone(TEST_REMOTE_CONFIG)
        config.instrumentation.sqs = allowSqs
        config.instrumentation.sns = allowSns
        ConfigManager.getInstance().initialize({}, config)
        registerAutoInstrumentations()
        exporter.reset()
        await new sqs.SQSClient().send(new sqs.SendMessageCommand({ QueueUrl: 'remote' }))
        await new sns.SNSClient().send(new sns.PublishCommand({ TopicArn: 'remote' }))
        const emitted = exporter.getFinishedSpans().map(span => span.name)
        assert.equal(emitted.includes('SQS.SendMessage'), allowSqs, emitted.join(','))
        assert.equal(emitted.includes('SNS.Publish'), allowSns, emitted.join(','))
        resetAutoInstrumentations()
        ConfigManager.reset()
      }
      await provider.shutdown()
      console.log('ESM_REMAINING_OK')
    `)
    const result = await new Promise<{ code: number | null; output: string }>((resolve, reject) => {
      const child = spawn(process.execPath, ['run.mjs'], { cwd: directory, env: { ...process.env, NODE_ENV: 'test' } })
      let output = ''
      child.stdout.on('data', chunk => { output += chunk })
      child.stderr.on('data', chunk => { output += chunk })
      let timedOut = false
      const timer = setTimeout(() => { timedOut = true; child.kill() }, 20000)
      child.once('error', error => { clearTimeout(timer); reject(error) })
      child.once('close', code => {
        clearTimeout(timer)
        if (timedOut) return reject(new Error(`ESM fixture timed out: ${output}`))
        resolve({ code, output })
      })
    })
    assert.equal(result.code, 0, result.output)
    assert.match(result.output, /ESM_REMAINING_OK/)
  } finally { rmSync(directory, { recursive: true, force: true, maxRetries: 3 }) }
})
