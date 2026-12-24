/**
 * Resource Detector — automatically discovers runtime, host, and container
 * metadata for attaching to telemetry events.
 *
 * Detects:
 * - Node.js runtime version
 * - OS type, platform, architecture
 * - Hostname and process info
 * - Container ID (Docker/K8s via /proc/self/cgroup)
 * - Kubernetes metadata (via environment variables)
 * - Cloud provider hints (via well-known env vars)
 *
 * The SDK selects safe host/process fields and parses OTel environment labels
 * without logging raw input. OTel supplies OS and service-instance detection.
 */

import { hostname, platform, arch, release, cpus, totalmem } from 'os'
import { existsSync, readFileSync } from 'node:fs'
import { open as openFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { SDK_NAME } from '../constants/version.js'
import { sanitizeResourceAttributes } from './resource-context.js'
import { hasProxyForTarget } from './proxy.js'
import { nodeHttpFetch } from '../transport/node-http-client.js'

const NATIVE_FETCH = globalThis.fetch
const ATTR_SERVICE_NAME = 'service.name'
const ATTR_SERVICE_VERSION = 'service.version'
const ATTR_DEPLOYMENT_ENVIRONMENT_NAME = 'deployment.environment.name'
const _resourceReq = createRequire(import.meta.url)

function loadOtelResources(): typeof import('@opentelemetry/resources') {
  return _resourceReq('@opentelemetry/resources') as typeof import('@opentelemetry/resources')
}

type Resource = import('@opentelemetry/resources').Resource

export interface ResourceAttributes {
  /** SDK telemetry source */
  readonly 'telemetry.sdk.name': string
  readonly 'telemetry.sdk.version': string
  readonly 'telemetry.sdk.language': string

  /** Process info */
  readonly 'process.runtime.name': string
  readonly 'process.runtime.version': string
  readonly 'process.pid': number

  /** Host info */
  readonly 'host.name': string
  readonly 'host.arch': string
  readonly 'os.type': string
  readonly 'os.platform': string
  readonly 'os.version': string
  readonly 'host.cpu_count': number
  readonly 'host.total_memory_mb': number

  /** Container (optional) */
  readonly 'container.id'?: string

  /** Kubernetes (optional) */
  readonly 'k8s.pod.name'?: string
  readonly 'k8s.namespace.name'?: string
  readonly 'k8s.node.name'?: string
  readonly 'k8s.deployment.name'?: string

  /** Cloud (optional) */
  readonly 'cloud.provider'?: string
  readonly 'cloud.region'?: string
  readonly 'cloud.availability_zone'?: string
  readonly 'cloud.account.id'?: string
  readonly 'host.id'?: string
  readonly 'k8s.pod.uid'?: string
  readonly 'k8s.container.name'?: string
  readonly 'service.name'?: string
  readonly 'service.version'?: string
  readonly 'service.namespace'?: string
  readonly 'service.instance.id'?: string
  readonly 'deployment.environment.name'?: string

  /** Serverless & Container (optional) */
  readonly 'faas.name'?: string
  readonly 'cloud.platform'?: string
  readonly 'container.runtime'?: string
  readonly [key: string]: unknown
}

let cachedResource: ResourceAttributes | null = null
let cachedOtelResource: Resource | null = null
let cachedOtelResourceKey: string | null = null
let cacheGeneration = 0

export interface MetadataDetectionOptions {
  enabled?: boolean
  /** Explicit endpoint override for controlled deployments and metadata mocks. */
  metadataBaseUrl?: string
  /** VM provider hint when the environment does not advertise its provider. */
  provider?: 'aws' | 'gcp' | 'azure'
  /** Total lookup budget; capped at 300ms across all requests and body reads. */
  timeoutMs?: number
  /** Injectable local DMI boundary; values are bounded to 1KB before parsing. */
  readDmiFile?: (filename: string, signal: AbortSignal) => Promise<string>
  /** Skip loading @opentelemetry/resources (used by light mode). Default: true. */
  useOtelResources?: boolean
}

/** Recognize cloud VM firmware hints without classifying arbitrary Hyper-V as Azure. */
export function detectCloudProviderFromDmi(vendor: string, product: string, assetTag: string): 'aws' | 'gcp' | 'azure' | undefined {
  if (/\bAmazon\s+EC2\b/i.test(`${vendor} ${product}`)) return 'aws'
  if (/\bGoogle\s+Compute\s+Engine\b/i.test(`${vendor} ${product}`)) return 'gcp'
  if (assetTag.trim() === '7783-7084-3265-9085-8269-3286-77') return 'azure'
  return undefined
}

async function readDmiHint(filename: string, signal: AbortSignal): Promise<string> {
  if (signal.aborted) return ''
  const file = await openFile(filename, 'r')
  try {
    if (signal.aborted) return ''
    const buffer = Buffer.alloc(1024)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
    return buffer.subarray(0, bytesRead).toString('utf8')
  } finally { await file.close() }
}

/** Resolve VM/task metadata within one budget, without probing unhinted hosts or serverless runtimes. */
export async function detectResourcesAsync(
  sdkVersion: string,
  fetchImpl?: typeof fetch,
  options: MetadataDetectionOptions = {},
): Promise<ResourceAttributes> {
  const effectiveFetch: typeof fetch = fetchImpl ?? (
    globalThis.fetch !== NATIVE_FETCH
      ? globalThis.fetch
      : (input, reqInit) => hasProxyForTarget(String(input))
          ? globalThis.fetch(input, reqInit)
          : nodeHttpFetch(input, reqInit)
  )
  const resource = detectResources(sdkVersion, options.useOtelResources !== false)
  const serverless = detectServerlessEnvironment()
  const isCloudRun = Boolean(process.env.K_SERVICE)
  if (options.enabled === false || (serverless && !isCloudRun) || resource['cloud.region']) return resource
  let provider = options.provider ?? resource['cloud.provider']
  if (provider && provider !== 'aws' && provider !== 'gcp' && provider !== 'azure') return resource
  const generation = cacheGeneration
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const requestedBudget = options.timeoutMs ?? 300
  const budget = Number.isFinite(requestedBudget) ? Math.max(1, Math.min(300, requestedBudget)) : 300
  const endpoint = (path: string): string => {
    const base = options.metadataBaseUrl ?? (provider === 'gcp' ? 'http://metadata.google.internal' : 'http://169.254.169.254')
    const url = new URL(path, base.endsWith('/') ? base : base + '/')
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('Invalid metadata endpoint')
    return url.href
  }
  const requestText = async (url: string, init: RequestInit = {}, maxBytes = 65_536): Promise<string | null> => {
    if (controller.signal.aborted) return null
    const response = await effectiveFetch(url, { ...init, signal: controller.signal, redirect: 'error' })
    if (!response.ok || (provider === 'gcp' && response.headers.get('metadata-flavor') !== 'Google')) return null
    const reader = response.body?.getReader()
    if (!reader) return null
    const decoder = new TextDecoder()
    let body = ''
    let size = 0
    try {
      while (!controller.signal.aborted) {
        const { done, value } = await reader.read()
        if (done) return body + decoder.decode()
        size += value.byteLength
        if (size > maxBytes) return null
        body += decoder.decode(value, { stream: true })
      }
    } finally { void reader.cancel().catch(() => {}) }
    return null
  }
  const lookup = async (): Promise<ResourceAttributes> => {
    try {
      if (!provider) {
        const readHint = options.readDmiFile ?? readDmiHint
        const [vendor = '', product = '', assetTag = ''] = await Promise.all(['sys_vendor', 'product_name', 'chassis_asset_tag'].map(async name => {
          try { return (await readHint(`/sys/class/dmi/id/${name}`, controller.signal)).slice(0, 1024) } catch { return '' }
        }))
        provider = detectCloudProviderFromDmi(vendor, product, assetTag)
      }
      if (controller.signal.aborted || (provider !== 'aws' && provider !== 'gcp' && provider !== 'azure')) return resource
      const detected: Record<string, string> = { 'cloud.provider': provider }
      const assign = (key: string, value: unknown) => {
        if (typeof value === 'string' && value && value.length <= 1024) detected[key] = value
      }
      if (provider === 'gcp') {
        const zone = await requestText(endpoint(isCloudRun ? 'computeMetadata/v1/instance/region' : 'computeMetadata/v1/instance/zone'), { headers: { 'Metadata-Flavor': 'Google' } }, 1024)
        const match = isCloudRun ? zone?.trim().match(/^projects\/[^/]+\/regions\/([a-z0-9-]+)$/)
          : zone?.trim().match(/^projects\/[^/]+\/zones\/([a-z0-9-]+)-[a-z]$/)
        if (match) {
          assign('cloud.region', match[1])
          if (!isCloudRun) assign('cloud.availability_zone', zone!.trim().split('/').pop())
        }
      } else if (provider === 'azure') {
        const body = await requestText(endpoint('metadata/instance/compute?api-version=2021-02-01'), { headers: { Metadata: 'true' } })
        if (body) {
          const compute = JSON.parse(body) as Record<string, unknown>
          assign('cloud.region', compute.location)
          assign('cloud.account.id', compute.subscriptionId)
          assign('host.id', compute.vmId)
          assign('cloud.availability_zone', compute.zone)
        }
      } else if (process.env.AWS_CONTAINER_METADATA_URI_V4 || process.env.ECS_CONTAINER_METADATA_URI_V4) {
        const uri = process.env.AWS_CONTAINER_METADATA_URI_V4 ?? process.env.ECS_CONTAINER_METADATA_URI_V4!
        const body = await requestText(options.metadataBaseUrl ? endpoint('task') : uri.replace(/\/$/, '') + '/task')
        if (body) {
          const task = JSON.parse(body) as Record<string, unknown>
          const arnRegion = typeof task.TaskARN === 'string' ? task.TaskARN.split(':')[3] : undefined
          const zoneRegion = typeof task.AvailabilityZone === 'string' ? /^([a-z]+(?:-[a-z]+)+-\d+)[a-z]$/.exec(task.AvailabilityZone)?.[1] : undefined
          assign('cloud.region', arnRegion ?? zoneRegion)
          assign('cloud.availability_zone', task.AvailabilityZone)
          assign('cloud.platform', 'aws_ecs')
        }
      } else {
        const token = await requestText(endpoint('latest/api/token'), {
          method: 'PUT', headers: { 'X-aws-ec2-metadata-token-ttl-seconds': '21600' },
        }, 1024)
        if (token && !controller.signal.aborted) {
          const body = await requestText(endpoint('latest/dynamic/instance-identity/document'), {
            headers: { 'X-aws-ec2-metadata-token': token },
          })
          if (body) {
            const identity = JSON.parse(body) as Record<string, unknown>
            assign('cloud.region', identity.region)
            assign('cloud.availability_zone', identity.availabilityZone)
            assign('cloud.account.id', identity.accountId)
            assign('host.id', identity.instanceId)
          }
        }
      }
      if (detected['cloud.region'] && generation === cacheGeneration && !controller.signal.aborted) {
        cachedResource = { ...detected, ...resource, 'cloud.region': detected['cloud.region'] }
        // Explicit environment/OTel resource attributes remain authoritative.
        for (const [key, value] of Object.entries(resource)) {
          if (value !== undefined && value !== null && value !== '') (cachedResource as Record<string, unknown>)[key] = value
        }
        cachedOtelResource = null
        cachedResource = Object.freeze(sanitizeResourceAttributes(cachedResource)) as unknown as ResourceAttributes
        return cachedResource
      }
    } catch { /* Metadata is best-effort; initialization remains available offline. */ }
    return resource
  }
  try {
    return await Promise.race([lookup(), new Promise<ResourceAttributes>(resolve => {
      timer = setTimeout(() => { controller.abort(); resolve(resource) }, budget)
    })])
  } finally { if (timer) clearTimeout(timer) }
}

/**
 * Detect resource attributes. Results are cached — detection happens once.
 */
export function detectResources(sdkVersion: string, useOtelResources = true): ResourceAttributes {
  if (cachedResource) return cachedResource

  const otelAttributes = useOtelResources
    ? (detectBaseOtelResource().attributes as Record<string, unknown>)
    : { 'service.instance.id': randomUUID(), ...readOtelEnvironmentAttributes() }
  const containerId = detectContainerId()
  const serverlessEnv = detectServerlessEnvironment()
  const inDocker = isRunningInDocker()

  const resource: ResourceAttributes = {
    // SDK identity
    'telemetry.sdk.name': SDK_NAME,
    'telemetry.sdk.version': sdkVersion,
    'telemetry.sdk.language': 'nodejs',

    // Process runtime
    'process.runtime.name': 'nodejs',
    'process.runtime.version': process.version,
    'process.pid': process.pid,

    // Host
    'host.name': hostname(),
    'host.arch': arch(),
    'os.type': platform() === 'win32' ? 'windows' : platform() === 'sunos' ? 'solaris' : platform(),
    'os.platform': platform(),
    'os.version': release(),
    'host.cpu_count': cpus().length,
    'host.total_memory_mb': Math.round(totalmem() / (1024 * 1024)),

    // Container (best-effort)
    ...(containerId ? { 'container.id': containerId } : {}),

    // Kubernetes (from standard env vars)
    ...detectKubernetesMetadata(),

    // Cloud (from standard env vars)
    ...detectLocalDeployment(),
    ...detectCloudMetadata(),

    // Serverless (best-effort)
    ...(serverlessEnv ? {
      'faas.name': serverlessEnv.name,
      'cloud.platform': serverlessEnv.platform,
    } : {}),

    // Docker detection
    ...(inDocker ? { 'container.runtime': 'docker' } : {}),

    ...pickOtelResourceOverrides(otelAttributes),
  }

  cachedResource = Object.freeze(sanitizeResourceAttributes(resource)) as unknown as ResourceAttributes
  return cachedResource
}

/**
 * Reset cached resources — for testing or reinit.
 * @internal
 */
export function resetResourceCache(): void {
  cacheGeneration++
  cachedResource = null
  cachedOtelResource = null
  cachedOtelResourceKey = null
}

/**
 * Detect and create an OTel Resource with all available metadata.
 * Merges host, process, service, container, cloud, and K8s attributes.
 * Results are cached — detection happens once.
 *
 * @param service - Service name
 * @param version - Service version (release)
 * @param environment - Deployment environment
 * @param sdkVersion - SDK version string
 */
export function detectOtelResource(
  service: string,
  version: string,
  environment: string,
  sdkVersion: string,
): Resource {
  const cacheKey = `${service}\0${version}\0${environment}\0${sdkVersion}`
  if (cachedOtelResource && cachedOtelResourceKey === cacheKey) return cachedOtelResource

  const detected = detectResources(sdkVersion)

  const attributes: Record<string, string | number | boolean> = {
    // Service identity (OTel semantic conventions)
    [ATTR_SERVICE_NAME]: service,
    [ATTR_SERVICE_VERSION]: version,
    [ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: environment,

    // SDK identity
    'telemetry.sdk.name': detected['telemetry.sdk.name'],
    'telemetry.sdk.version': detected['telemetry.sdk.version'],
    'telemetry.sdk.language': detected['telemetry.sdk.language'],

    // Process runtime
    'process.runtime.name': detected['process.runtime.name'],
    'process.runtime.version': detected['process.runtime.version'],
    'process.pid': detected['process.pid'],

    // Host
    'host.name': detected['host.name'],
    'host.arch': detected['host.arch'],
    'os.type': detected['os.type'],
    'os.platform': detected['os.platform'],
    'os.version': detected['os.version'],
    'host.cpu_count': detected['host.cpu_count'],
    'host.total_memory_mb': detected['host.total_memory_mb'],
  }

  // Copy detected attributes that exist
  for (const [k, v] of Object.entries(detected)) {
    if (v !== undefined && typeof v !== 'object') {
      attributes[k] = v as string | number | boolean
    }
  }

  // Detection already contains the filtered OTel attributes. Merging the raw
  // detector again would reintroduce excluded credentials and command lines.
  attributes[ATTR_SERVICE_NAME] = service
  attributes[ATTR_SERVICE_VERSION] = version
  attributes[ATTR_DEPLOYMENT_ENVIRONMENT_NAME] = environment
  cachedOtelResource = loadOtelResources().resourceFromAttributes(sanitizeResourceAttributes(attributes))
  cachedOtelResourceKey = cacheKey
  return cachedOtelResource
}

function detectBaseOtelResource(): Resource {
  const { osDetector, serviceInstanceIdDetector, resourceFromAttributes } = loadOtelResources()
  const attributes: Record<string, unknown> = {}
  // The bulk OTel detector logs raw resources before we can filter them. Its
  // process detector also collects argv/executable/owner, which we never need.
  // Invoke only safe detectors directly, then apply environment overrides.
  for (const detector of [osDetector, serviceInstanceIdDetector]) {
    try { Object.assign(attributes, detector.detect().attributes) } catch { /* Detection must not prevent initialization. */ }
  }
  return resourceFromAttributes(sanitizeResourceAttributes({ ...attributes, ...readOtelEnvironmentAttributes() }))
}

function readOtelEnvironmentAttributes(): Record<string, string> {
  let attributes: Record<string, string> = Object.create(null)
  const raw = process.env.OTEL_RESOURCE_ATTRIBUTES
  // Bound parsing before splitting or decoding. Malformed input discards the
  // entire attribute list, as OTel requires, without logging the offending value.
  if (raw && raw.length <= 65_536) {
    try {
      let count = 0
      for (const entry of raw.split(',')) {
        if (!entry.trim()) continue
        const parts = entry.split('=')
        if (++count > 256 || parts.length !== 2) throw new Error('Invalid OTel resource attributes')
        const key = decodeURIComponent(parts[0]!.trim())
        const value = decodeURIComponent(parts[1]!.trim())
        if (!key || key.length > 255 || value.length > 255) throw new Error('Invalid OTel resource attributes')
        attributes[key] = value
      }
    } catch { attributes = Object.create(null) }
  }
  const serviceName = process.env.OTEL_SERVICE_NAME?.trim()
  if (serviceName) attributes[ATTR_SERVICE_NAME] = serviceName
  return attributes
}

const RESERVED_OTEL_KEYS = new Set([
  'telemetry.sdk.name',
  'telemetry.sdk.version',
  'telemetry.sdk.language',
])

function pickOtelResourceOverrides(attributes: Record<string, unknown>): Record<string, string | number | boolean> {
  const picked: Record<string, string | number | boolean> = {}
  for (const [key, value] of Object.entries(attributes)) {
    if (RESERVED_OTEL_KEYS.has(key)) continue
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      if (typeof value === 'number' && !Number.isFinite(value)) continue
      picked[key] = value
    }
  }
  if (!picked['deployment.environment.name'] && typeof picked['deployment.environment'] === 'string') {
    picked['deployment.environment.name'] = picked['deployment.environment']
  }
  delete picked['deployment.environment']
  if (process.env.LYNKTRACE_ENVIRONMENT) picked['deployment.environment.name'] = process.env.LYNKTRACE_ENVIRONMENT
  if (process.env.LYNKTRACE_REGION) picked['cloud.region'] = process.env.LYNKTRACE_REGION
  if (process.env.LYNKTRACE_SERVER_NAME) picked['host.name'] = process.env.LYNKTRACE_SERVER_NAME
  return picked
}

function detectLocalDeployment(): Record<string, string> {
  const attributes: Record<string, string> = {}
  const environment = process.env.NODE_ENV ?? process.env.ENVIRONMENT ?? process.env.ENV
  if (environment && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(environment)) attributes['deployment.environment.name'] = environment
  const region = process.env.LYNKTRACE_REGION ?? process.env.VERCEL_REGION ?? process.env.FLY_REGION ?? process.env.REGION
  if (region && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(region)) attributes['cloud.region'] = region
  return attributes
}

// ─── Container Detection ────────────────────────────────────────────────────

/**
 * Attempt to detect container ID from /proc/self/cgroup (Linux).
 * Returns undefined on non-Linux or non-container environments.
 */
function detectContainerId(): string | undefined {
  // Check environment variable first (most reliable)
  if (process.env.CONTAINER_ID) return process.env.CONTAINER_ID
  if (process.env.HOSTNAME && isContainerHostname(process.env.HOSTNAME)) {
    return process.env.HOSTNAME
  }

  // Try reading /proc/self/cgroup (Linux-only)
  try {
    const cgroup = readFileSync('/proc/self/cgroup', 'utf8')
    const id = detectContainerIdFromProc(cgroup)
    if (id) return id
  } catch {
    // Not Linux or not in a container — expected
  }

  // A cgroup-v2 namespace can expose only `0::/`; bind mounts still identify
  // the container in /proc/self/mountinfo (Docker/containerd/CRI-O).
  try { return detectContainerIdFromProc('', readFileSync('/proc/self/mountinfo', 'utf8')) } catch { return undefined }
}

/** Parse both cgroup generations and mountinfo without relying on the host OS in tests. */
export function detectContainerIdFromProc(cgroup: string, mountinfo = ''): string | undefined {
  for (const text of [cgroup, mountinfo]) {
    const full = text.match(/(?:^|[^0-9a-f])([0-9a-f]{64})(?![0-9a-f])/m)
    if (full?.[1]) return full[1]
    const scoped = text.match(/(?:docker[\/-]|cri-containerd-|crio-)([0-9a-f]{12,64})(?:\.scope|[\/\s]|$)/)
    if (scoped?.[1]) return scoped[1]
  }
  return undefined
}

/** Heuristic: container hostnames are typically 12+ hex chars. */
function isContainerHostname(name: string): boolean {
  return /^[0-9a-f]{12,64}$/.test(name)
}

// ─── Kubernetes Detection ───────────────────────────────────────────────────

function detectKubernetesMetadata(): Record<string, string> {
  const meta: Record<string, string> = {}
  const isK8s = Boolean(
    process.env.KUBERNETES_SERVICE_HOST ||
    process.env.KUBERNETES_PORT ||
    process.env.POD_NAME ||
    process.env.KUBERNETES_POD_NAME ||
    process.env.KUBERNETES_NAMESPACE ||
    process.env.POD_NAMESPACE
  )
  if (!isK8s) return meta

  // Standard K8s downward API environment variables
  const podName = process.env.POD_NAME ?? process.env.KUBERNETES_POD_NAME ?? process.env.HOSTNAME
  if (podName) {
    meta['k8s.pod.name'] = podName
  }
  const namespace = process.env.POD_NAMESPACE ?? process.env.KUBERNETES_NAMESPACE
  if (namespace) {
    meta['k8s.namespace.name'] = namespace
  }
  const nodeName = process.env.NODE_NAME ?? process.env.KUBERNETES_NODE_NAME
  if (nodeName) {
    meta['k8s.node.name'] = nodeName
  }
  if (process.env.KUBERNETES_DEPLOYMENT_NAME) {
    meta['k8s.deployment.name'] = process.env.KUBERNETES_DEPLOYMENT_NAME
  }
  if (process.env.POD_UID) {
    meta['k8s.pod.uid'] = process.env.POD_UID
  }
  if (process.env.CONTAINER_NAME) {
    meta['k8s.container.name'] = process.env.CONTAINER_NAME
  }

  return meta
}

// ─── Cloud Detection ────────────────────────────────────────────────────────

function detectCloudMetadata(): Record<string, string> {
  const meta: Record<string, string> = {}
  const awsRuntime = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.AWS_EXECUTION_ENV || process.env.AWS_CONTAINER_METADATA_URI_V4 || process.env.ECS_CONTAINER_METADATA_URI_V4)
  const gcpRuntime = Boolean(process.env.K_SERVICE || process.env.FUNCTION_NAME || process.env.FUNCTION_TARGET)
  const azureRuntime = Boolean(process.env.WEBSITE_SITE_NAME || process.env.FUNCTIONS_WORKER_RUNTIME)

  // AWS
  if (awsRuntime || (!gcpRuntime && !azureRuntime && (process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION))) {
    meta['cloud.provider'] = 'aws'
    const region = process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION
    if (region) meta['cloud.region'] = region
  }
  // GCP
  else if (gcpRuntime || (!azureRuntime && (process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_REGION || process.env.CLOUD_RUN_REGION))) {
    meta['cloud.provider'] = 'gcp'
    const region = process.env.GOOGLE_CLOUD_REGION ?? process.env.CLOUD_RUN_REGION
    if (region) meta['cloud.region'] = region
  }
  // Azure
  else if (process.env.AZURE_REGION || process.env.REGION_NAME || process.env.WEBSITE_SITE_NAME || process.env.FUNCTIONS_WORKER_RUNTIME) {
    meta['cloud.provider'] = 'azure'
    const region = process.env.REGION_NAME ?? process.env.AZURE_REGION
    if (region) meta['cloud.region'] = region
  }

  return meta
}

// ─── Serverless Detection ───────────────────────────────────────────────────

function detectServerlessEnvironment(): { name: string; platform: string } | null {
  // AWS Lambda
  if (process.env.AWS_LAMBDA_FUNCTION_NAME) {
    return {
      name: process.env.AWS_LAMBDA_FUNCTION_NAME,
      platform: 'aws_lambda',
    }
  }
  // Google Cloud Functions / Cloud Run
  if (process.env.K_SERVICE) {
    return {
      name: process.env.K_SERVICE,
      platform: process.env.FUNCTION_NAME || process.env.FUNCTION_TARGET ? 'gcp_cloud_functions' : 'gcp_cloud_run',
    }
  }
  if (process.env.FUNCTION_NAME || process.env.FUNCTION_TARGET) {
    return { name: process.env.FUNCTION_NAME ?? process.env.FUNCTION_TARGET!, platform: 'gcp_cloud_functions' }
  }
  // Azure Functions
  if (process.env.FUNCTIONS_WORKER_RUNTIME) {
    return {
      name: process.env.WEBSITE_SITE_NAME ?? 'unknown',
      platform: 'azure_functions',
    }
  }
  return null
}

// ─── Docker Detection ───────────────────────────────────────────────────────

function isRunningInDocker(): boolean {
  try {
    return existsSync('/.dockerenv')
  } catch {
    return false
  }
}
