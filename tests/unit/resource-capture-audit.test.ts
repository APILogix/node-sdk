/**
 * AUDIT (Phase 1/3) — Resource / region capture verification.
 *
 * Documents the ACTUAL behavior of src/utils/resource-detector.ts:
 * env-var-only detection, no IMDS/network probes, and the known gaps
 * (GCP region env var is non-standard, OTEL_RESOURCE_ATTRIBUTES cloud.*
 * not honored, no host.id / cloud.account.id / availability_zone / pod.uid).
 *
 * All assertions below pass against the current implementation; gap rows
 * are asserted as absence so a future fix flips them intentionally.
 */

import { afterEach, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import https from 'node:https'

import { detectResources, resetResourceCache } from '../../src/utils/resource-detector.js'

const AUDIT_ENV_KEYS = [
  'AWS_REGION', 'AWS_DEFAULT_REGION', 'AWS_LAMBDA_FUNCTION_NAME', 'AWS_EXECUTION_ENV',
  'AWS_CONTAINER_METADATA_URI_V4', 'AWS_CONTAINER_METADATA_URI',
  'GOOGLE_CLOUD_PROJECT', 'GCLOUD_PROJECT', 'GOOGLE_CLOUD_REGION',
  'K_SERVICE', 'K_REVISION', 'K_CONFIGURATION',
  'AZURE_REGION', 'WEBSITE_SITE_NAME', 'FUNCTIONS_WORKER_RUNTIME', 'REGION_NAME',
  'KUBERNETES_SERVICE_HOST', 'KUBERNETES_PORT', 'KUBERNETES_POD_NAME',
  'KUBERNETES_NAMESPACE', 'KUBERNETES_NODE_NAME', 'KUBERNETES_DEPLOYMENT_NAME',
  'POD_NAME', 'POD_NAMESPACE', 'NODE_NAME',
  'CONTAINER_ID', 'HOSTNAME',
  'OTEL_RESOURCE_ATTRIBUTES', 'OTEL_SERVICE_NAME',
  'FLY_REGION', 'VERCEL_REGION', 'RAILWAY_ENVIRONMENT', 'DYNO', 'REGION',
] as const

let saved: Record<string, string | undefined> = {}

beforeEach(() => {
  saved = {}
  for (const key of AUDIT_ENV_KEYS) {
    saved[key] = process.env[key]
    delete process.env[key]
  }
  resetResourceCache()
})

afterEach(() => {
  for (const key of AUDIT_ENV_KEYS) {
    const value = saved[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  resetResourceCache()
})

describe('resource-capture audit: env-var matrix', () => {
  it('AWS_REGION → cloud.provider=aws + cloud.region', () => {
    process.env.AWS_REGION = 'ap-south-1'
    const r = detectResources('3.3.3')
    assert.equal(r['cloud.provider'], 'aws')
    assert.equal(r['cloud.region'], 'ap-south-1')
  })

  it('AWS_DEFAULT_REGION fallback when AWS_REGION absent', () => {
    process.env.AWS_DEFAULT_REGION = 'eu-west-2'
    const r = detectResources('3.3.3')
    assert.equal(r['cloud.provider'], 'aws')
    assert.equal(r['cloud.region'], 'eu-west-2')
  })

  it('AWS_REGION wins over AWS_DEFAULT_REGION', () => {
    process.env.AWS_REGION = 'us-east-1'
    process.env.AWS_DEFAULT_REGION = 'eu-west-2'
    assert.equal(detectResources('3.3.3')['cloud.region'], 'us-east-1')
  })

  it('Lambda: region from AWS_REGION, zero metadata network calls', () => {
    process.env.AWS_LAMBDA_FUNCTION_NAME = 'audit-fn'
    process.env.AWS_REGION = 'us-west-2'

    let networkCalls = 0
    const origHttpRequest = http.request
    const origHttpsRequest = https.request
    const origFetch = globalThis.fetch
    http.request = ((...args: unknown[]) => { networkCalls++; return (origHttpRequest as (...a: unknown[]) => unknown)(...args) }) as typeof http.request
    https.request = ((...args: unknown[]) => { networkCalls++; return (origHttpsRequest as (...a: unknown[]) => unknown)(...args) }) as typeof https.request
    globalThis.fetch = ((...args: Parameters<typeof fetch>) => { networkCalls++; return origFetch(...args) }) as typeof fetch
    try {
      const r = detectResources('3.3.3')
      assert.equal(r['cloud.region'], 'us-west-2')
      assert.equal(networkCalls, 0, 'detection must not touch the network (serverless-safe)')
    } finally {
      http.request = origHttpRequest
      https.request = origHttpsRequest
      globalThis.fetch = origFetch
    }
  })

  it('GAP R-2: GCP project env sets provider but region is undefined (GOOGLE_CLOUD_REGION is not a real GCP runtime env var)', () => {
    process.env.GOOGLE_CLOUD_PROJECT = 'audit-project'
    const r = detectResources('3.3.3')
    assert.equal(r['cloud.provider'], 'gcp')
    assert.equal(r['cloud.region'], undefined, 'Cloud Run/GCE do not expose GOOGLE_CLOUD_REGION; no IMDS fallback exists')
  })

  it('GAP R-2: Azure App Service (WEBSITE_SITE_NAME) sets provider but region undefined without AZURE_REGION', () => {
    process.env.WEBSITE_SITE_NAME = 'audit-app'
    const r = detectResources('3.3.3')
    assert.equal(r['cloud.provider'], 'azure')
    assert.equal(r['cloud.region'], undefined, 'App Service exposes REGION_NAME, not AZURE_REGION; REGION_NAME is not read')
  })

  it('Azure with explicit AZURE_REGION', () => {
    process.env.AZURE_REGION = 'westeurope'
    const r = detectResources('3.3.3')
    assert.equal(r['cloud.provider'], 'azure')
    assert.equal(r['cloud.region'], 'westeurope')
  })

  it('GAP R-3: bare metal / local dev → no cloud fields, graceful host info', () => {
    const r = detectResources('3.3.3')
    assert.equal(r['cloud.provider'], undefined)
    assert.equal(r['cloud.region'], undefined)
    assert.equal(typeof r['host.name'], 'string')
    assert.ok(r['host.name'].length > 0)
    assert.equal(r['telemetry.sdk.language'], 'nodejs')
    assert.equal(r['process.runtime.name'], 'nodejs')
    assert.equal(typeof r['process.pid'], 'number')
  })

  it('platform region hints are captured without guessing an underlying cloud provider', () => {
    process.env.FLY_REGION = 'iad'
    process.env.VERCEL_REGION = 'fra1'
    process.env.DYNO = 'web.1'
    process.env.REGION = 'apac'
    const r = detectResources('3.3.3')
    assert.equal(r['cloud.provider'], undefined)
    assert.equal(r['cloud.region'], 'fra1')
  })
})

describe('resource-capture audit: Kubernetes', () => {
  it('Downward-API-style env populates pod/namespace/node/deployment', () => {
    process.env.KUBERNETES_SERVICE_HOST = '10.0.0.1'
    process.env.KUBERNETES_POD_NAME = 'audit-pod-abc'
    process.env.KUBERNETES_NAMESPACE = 'audit-ns'
    process.env.KUBERNETES_NODE_NAME = 'node-1'
    process.env.KUBERNETES_DEPLOYMENT_NAME = 'audit-deploy'
    const r = detectResources('3.3.3')
    assert.equal(r['k8s.pod.name'], 'audit-pod-abc')
    assert.equal(r['k8s.namespace.name'], 'audit-ns')
    assert.equal(r['k8s.node.name'], 'node-1')
    assert.equal(r['k8s.deployment.name'], 'audit-deploy')
  })

  it('POD_NAMESPACE fallback works; absent env → graceful degradation', () => {
    process.env.KUBERNETES_SERVICE_HOST = '10.0.0.1'
    process.env.POD_NAMESPACE = 'fallback-ns'
    const r = detectResources('3.3.3')
    assert.equal(r['k8s.namespace.name'], 'fallback-ns')

    resetResourceCache()
    delete process.env.KUBERNETES_SERVICE_HOST
    delete process.env.POD_NAMESPACE
    const r2 = detectResources('3.3.3')
    assert.equal(r2['k8s.namespace.name'], undefined)
    assert.equal(r2['k8s.pod.name'], undefined)
  })

  it('GAP R-5: k8s.pod.uid and k8s.container.name are never captured (no interface fields)', () => {
    process.env.KUBERNETES_SERVICE_HOST = '10.0.0.1'
    process.env.KUBERNETES_POD_UID = 'uid-123'
    process.env.KUBERNETES_CONTAINER_NAME = 'main'
    const r = detectResources('3.3.3') as unknown as Record<string, unknown>
    assert.equal(r['k8s.pod.uid'], undefined)
    assert.equal(r['k8s.container.name'], undefined)
  })
})

describe('resource-capture audit: precedence & OTel env', () => {
  it('GAP R-6 RESOLVED: OTEL_RESOURCE_ATTRIBUTES cloud.region/cloud.provider are surfaced by detectResources', () => {
    process.env.OTEL_RESOURCE_ATTRIBUTES = 'cloud.region=eu-central-1,cloud.provider=aws,service.name=otel-svc'
    process.env.OTEL_SERVICE_NAME = 'otel-svc'
    const r = detectResources('3.3.3') as unknown as Record<string, unknown>
    assert.equal(r['cloud.region'], 'eu-central-1')
    assert.equal(r['cloud.provider'], 'aws')
  })

  it('OTEL_RESOURCE_ATTRIBUTES host.name IS honored (override path exists for host/os/process only)', () => {
    process.env.OTEL_RESOURCE_ATTRIBUTES = 'host.name=otel-host'
    const r = detectResources('3.3.3')
    assert.equal(r['host.name'], 'otel-host')
  })

  it('detection is synchronous, cached, and sub-50ms (no startup stall)', () => {
    const t0 = performance.now()
    const r1 = detectResources('3.3.3')
    const elapsed = performance.now() - t0
    const r2 = detectResources('3.3.3')
    assert.ok(elapsed < 50, `detection took ${elapsed.toFixed(1)}ms`)
    assert.equal(r1, r2, 'second call must return the cached object')
  })

  it('GAP R-7: host.id, cloud.account.id, cloud.availability_zone, service.namespace have no capture path', () => {
    process.env.AWS_REGION = 'us-east-1'
    const r = detectResources('3.3.3') as unknown as Record<string, unknown>
    assert.equal(r['host.id'], undefined)
    assert.equal(r['cloud.account.id'], undefined)
    assert.equal(r['cloud.availability_zone'], undefined)
    assert.equal(r['service.namespace'], undefined)
    assert.ok(r['service.instance.id'], 'service.instance.id must be populated')
  })
})
