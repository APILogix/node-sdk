import { describe, it, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { validateRemoteConfig, normalizeRemoteConfig } from '../../src/core/config-validator.js'
import { diffConfigs } from '../../src/core/config-differ.js'
import { ConfigManager } from '../../src/core/config-manager.js'
import { TransportRouter } from '../../src/transport/transport-router.js'
import { init, shutdown, getHealth, setLogger } from '../../src/index.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'

function withLegacyProfilingFields(origin: string, overrides: {
  featuresProfiling?: boolean
  disableProfiling?: boolean
  entitlementsProfiling?: boolean
  samplingProfiles?: number
  routeProfiles?: number
  profileBatchSize?: number
  maxProfilesConnections?: number
  includeProfilingSection?: boolean
} = {}) {
  const cfg = structuredClone(TEST_REMOTE_CONFIG) as Record<string, any>
  cfg.features = { ...cfg.features, profiling: overrides.featuresProfiling ?? true }
  cfg.killswitches = { ...cfg.killswitches, disableProfiling: overrides.disableProfiling ?? true }
  cfg.entitlements = { ...cfg.entitlements, profiling: overrides.entitlementsProfiling ?? false }
  cfg.sampling = {
    ...cfg.sampling,
    profiles: overrides.samplingProfiles ?? 0.75,
    routes: {
      ...cfg.sampling.routes,
      '/api/v1/orders': { traces: 1, profiles: overrides.routeProfiles ?? 0.5 },
    },
  }
  cfg.transport = {
    ...cfg.transport,
    connections: {
      ...cfg.transport.connections,
      maxConnectionsPerRoute: {
        ...cfg.transport.connections.maxConnectionsPerRoute,
        profiles: overrides.maxProfilesConnections ?? 5,
      },
    },
    routes: {
      ...Object.fromEntries(
        Object.entries(cfg.transport.routes as Record<string, any>).map(([name, route]) => [
          name,
          { ...route, url: `${origin}/api/v1/${name === 'crons' ? 'checkins' : name}` },
        ]),
      ),
      profiles: {
        url: `${origin}/api/v1/profiles`,
        batchSize: overrides.profileBatchSize ?? 5,
        flushIntervalMs: 30_000,
        timeoutMs: 15_000,
        compression: 'gzip',
        priority: 'low',
      },
    },
  }
  if (overrides.includeProfilingSection !== false) {
    cfg.profiling = {
      enabled: true,
      cpu: true,
      heap: true,
      sampleRate: 1,
      maxDurationMs: 30_000,
      continuous: true,
    }
  }
  return cfg
}

describe('Backward compatibility: silently ignore legacy profiling fields from pulse-go /v1/init', () => {
  afterEach(async () => {
    setLogger(undefined)
    await shutdown()
  })

  it('validates, strips, and produces zero diff when only profiling fields or routes change', () => {
    const first = withLegacyProfilingFields('https://ingest.example.test', {
      featuresProfiling: false,
      disableProfiling: false,
      entitlementsProfiling: true,
      samplingProfiles: 0,
      routeProfiles: 0,
      profileBatchSize: 5,
      maxProfilesConnections: 2,
    })
    const second = withLegacyProfilingFields('https://ingest.example.test', {
      featuresProfiling: true,
      disableProfiling: true,
      entitlementsProfiling: false,
      samplingProfiles: 1,
      routeProfiles: 1,
      profileBatchSize: 25,
      maxProfilesConnections: 10,
    })

    assert.deepEqual(validateRemoteConfig(first), { valid: true, errors: [] })
    assert.deepEqual(validateRemoteConfig(second), { valid: true, errors: [] })

    const rawDiff = diffConfigs(first as any, second as any)
    assert.equal(rawDiff.hasChanges, false)
    assert.equal(rawDiff.changes.size, 0)
    assert.equal(rawDiff.featuresChanged, false)
    assert.equal(rawDiff.killswitchesChanged, false)
    assert.equal(rawDiff.entitlementsChanged, false)
    assert.equal(rawDiff.samplingChanged, false)
    assert.equal(rawDiff.transportChanged, false)

    const normalized = normalizeRemoteConfig(second)
    assert.equal((normalized as any).profiling, undefined)
    assert.equal((normalized.features as any).profiling, undefined)
    assert.equal((normalized.killswitches as any).disableProfiling, undefined)
    assert.equal((normalized.entitlements as any).profiling, undefined)
    assert.equal((normalized.sampling as any).profiles, undefined)
    assert.equal((normalized.sampling.routes['/api/v1/orders'] as any).profiles, undefined)
    assert.equal((normalized.transport.routes as any).profiles, undefined)
    assert.equal((normalized.transport.connections.maxConnectionsPerRoute as any).profiles, undefined)
  })

  it('initializes and refreshes cleanly with zero warnings or profiling log noise', async () => {
    const logs: Array<{ level: string; message: string; meta?: unknown }> = []
    setLogger({
      debug(message, meta) { logs.push({ level: 'debug', message, meta }) },
      info(message, meta) { logs.push({ level: 'info', message, meta }) },
      warn(message, meta) { logs.push({ level: 'warn', message, meta }) },
      error(message, meta) { logs.push({ level: 'error', message, meta }) },
    })

    let origin = ''
    let refreshCount = 0
    const server = createServer((req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' })
      if (req.url === '/v1/init') {
        const config = withLegacyProfilingFields(origin, {
          featuresProfiling: true,
          disableProfiling: true,
          entitlementsProfiling: false,
          samplingProfiles: 1,
          routeProfiles: 1,
        })
        res.end(JSON.stringify({ success: true, ...config.sdk, config }))
        return
      }
      if (req.url === '/v1/sdk-config') {
        refreshCount++
        const config = withLegacyProfilingFields(origin, {
          featuresProfiling: false,
          disableProfiling: false,
          entitlementsProfiling: true,
          samplingProfiles: 0,
          routeProfiles: 0,
          profileBatchSize: 10,
        })
        config.meta = {
          generatedAt: new Date(Date.now() + 1_000).toISOString(),
          generatedBy: 'compat-test-refresh',
        }
        res.end(JSON.stringify({ config }))
        return
      }
      res.end('{"success":true}')
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`

    const prevEndpoint = process.env['LYNKTRACE_ENDPOINT']
    process.env['LYNKTRACE_ENDPOINT'] = origin
    try {
      const installed = await init({
        apiKey: 'profiling-compat-test-key',
        offlineQueue: false,
        resourceDetection: { cloudMetadata: false },
      })
      assert.ok(installed, 'init() must succeed with legacy profiling fields present')

      const router = TransportRouter.getInstance()
      assert.ok(router)
      const routerHealth = router.getHealth()
      assert.equal('profiles' in routerHealth.routes, false)
      assert.equal('profiles' in (getHealth().routeCircuits ?? {}), false)
      assert.equal(
        ConfigManager.getInstance().isInternalEndpoint(new URL(`${origin}/api/v1/profiles`)),
        false,
      )

      // Trigger a config refresh where only profiling fields flipped
      ConfigManager.getInstance().handleTelemetryResponse(202, { status: 202, change: true })
      await ConfigManager.getInstance().waitForRefresh()
      assert.equal(refreshCount, 1)

      const warningsOrErrors = logs.filter(entry => entry.level === 'warn' || entry.level === 'error')
      assert.deepEqual(warningsOrErrors, [], `unexpected warnings/errors: ${JSON.stringify(warningsOrErrors)}`)

      const profilingMentions = logs.filter(entry =>
        /profil/i.test(entry.message) || /"profiles"|"profiling"|"disableProfiling"/.test(JSON.stringify(entry.meta ?? {})),
      )
      assert.deepEqual(profilingMentions, [], `unexpected profiling log mentions: ${JSON.stringify(profilingMentions)}`)
    } finally {
      if (prevEndpoint === undefined) delete process.env['LYNKTRACE_ENDPOINT']
      else process.env['LYNKTRACE_ENDPOINT'] = prevEndpoint
      server.closeAllConnections()
      server.close()
    }
  })
})
