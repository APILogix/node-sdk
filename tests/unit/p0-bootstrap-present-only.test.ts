import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { afterEach, describe, it } from 'node:test'
import {
  prepareBootstrap,
  registerAutoInstrumentations,
  registerBootstrapAutoInstrumentations,
  resetAutoInstrumentations,
} from '../../src/instrumentation/auto-instrument.js'
import { ConfigManager } from '../../src/core/config-manager.js'
import { EntitlementGate } from '../../src/core/entitlement-gate.js'
import type { RemoteConfigResponse } from '../../src/types/config.js'

const ACTIVE_REGISTRY = Symbol.for('lynktrace.auto-instrumentation.registry')
const req = createRequire(import.meta.url)

describe('P1-6 / P0-2 present-only bootstrap adapters', () => {
  afterEach(() => {
    resetAutoInstrumentations()
  })

  it('skips missing optional packages during prepareBootstrap and registerBootstrapAutoInstrumentations', async () => {
    const loaded = await prepareBootstrap(() => false)
    assert.equal(loaded, true)

    registerBootstrapAutoInstrumentations()
    const registry = (globalThis as Record<symbol, Record<string, unknown> | undefined>)[ACTIVE_REGISTRY]
    assert.ok(registry)

    // Core + installed devDependency targets remain registered.
    assert.ok(registry.http, 'http must remain registered')
    assert.ok(registry.undici, 'undici must remain registered')
    assert.ok(registry.express, 'express is installed in this workspace')
    assert.ok(registry.fastify, 'fastify is installed in this workspace')
    assert.ok(registry.pg, 'pg is installed in this workspace')
    assert.ok(registry.redis, 'redis is installed in this workspace')
    assert.ok(registry.ioredis, 'ioredis is installed in this workspace')

    // Missing optional targets are skipped instead of eagerly loading OTel adapters.
    for (const missing of [
      'bullmq',
      'prisma',
      'graphql',
      'mongodb',
      'mongoose',
      'mysql2',
      'nestjs',
      'nodemailer',
      'dynamodb',
      'cassandra',
      'elasticsearch',
      'mssql',
      'sqlite',
      'typeorm',
      'drizzle',
      'mikroorm',
      'sequelize',
      'knex',
      'kafkajs',
      'amqplib',
      'sqs_sns',
      'pubsub',
      'grpc',
      'dns',
    ]) {
      assert.equal(registry[missing], undefined, `expected missing adapter '${missing}' to be skipped`)
    }

    for (const unusedOtelPkg of [
      'opentelemetry-instrumentation-bullmq',
      '@prisma/instrumentation',
      '@opentelemetry/instrumentation-graphql',
      '@opentelemetry/instrumentation-mongodb',
      '@opentelemetry/instrumentation-mysql2',
      '@opentelemetry/instrumentation-nestjs-core',
    ]) {
      const resolved = req.resolve(unusedOtelPkg)
      assert.equal(req.cache[resolved], undefined, `expected unused OTel package '${unusedOtelPkg}' not to be loaded`)
    }
  })

  it('keeps missing optional adapters skipped and unloaded after resetAutoInstrumentations -> registerAutoInstrumentations', () => {
    const prevGetConfig = ConfigManager.getInstance
    const fakeCfg = {
      instrumentation: true,
      privacy: {
        capture: { headers: false, query: false, body: false, response: false, cookies: false },
      },
    } as unknown as RemoteConfigResponse
    ;(ConfigManager as unknown as { getInstance: () => ConfigManager }).getInstance = () => ({ getConfig: () => fakeCfg } as unknown as ConfigManager)
    EntitlementGate.initialize({
      errors: true, tracing: true, requestCapture: true, logging: true, metrics: true,
      profiling: true, crons: true, customSpans: true, customMetrics: true,
    })

    try {
      registerBootstrapAutoInstrumentations()
      resetAutoInstrumentations()
      registerAutoInstrumentations()

      const registry = (globalThis as Record<symbol, Record<string, unknown> | undefined>)[ACTIVE_REGISTRY]
      assert.ok(registry)
      assert.ok(registry.http, 'http must remain registered')
      assert.ok(registry.undici, 'undici must remain registered')
      assert.ok(registry.express, 'express is installed in this workspace')
      assert.ok(registry.fastify, 'fastify is installed in this workspace')

      for (const missing of [
        'bullmq', 'prisma', 'graphql', 'mongodb', 'mongoose', 'mysql2',
        'nestjs', 'nodemailer', 'dynamodb', 'cassandra', 'elasticsearch',
        'mssql', 'sqlite', 'typeorm', 'drizzle', 'mikroorm', 'sequelize',
        'knex', 'kafkajs', 'amqplib', 'sqs_sns', 'pubsub', 'grpc',
      ]) {
        assert.equal(registry[missing], undefined, `expected missing adapter '${missing}' to be skipped in Case 2`)
      }

      for (const unusedOtelPkg of [
        'opentelemetry-instrumentation-bullmq',
        '@prisma/instrumentation',
        '@opentelemetry/instrumentation-graphql',
        '@opentelemetry/instrumentation-mongodb',
        '@opentelemetry/instrumentation-mysql2',
        '@opentelemetry/instrumentation-nestjs-core',
      ]) {
        const resolved = req.resolve(unusedOtelPkg)
        assert.equal(req.cache[resolved], undefined, `expected unused OTel package '${unusedOtelPkg}' not to be loaded after reset`)
      }
    } finally {
      ;(ConfigManager as unknown as { getInstance: typeof prevGetConfig }).getInstance = prevGetConfig
    }
  })
})
