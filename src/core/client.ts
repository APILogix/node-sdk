import { createHash } from 'node:crypto'
import { hostname } from 'node:os'
import { captureResourceOverrides, removeResourceAuthValue, resolveResourceContext, type ResourceContext } from '../utils/resource-context.js'
import type { RemoteConfigResponse, SDKInitOptions } from '../types/config.js'
import type { SDKPlugin, EventProcessor } from '../types/plugin.js'
import type { EventMetadata } from '../types/event.js'
import type { Breadcrumb } from '../types/breadcrumb.js'
import type { InitResponse } from './remote-config-client.js'
import { RingBuffer } from './ring-buffer.js'
import { SDKError } from './errors.js'
import { ConfigManager } from './config-manager.js'
import { SDK_NAME, SDK_VERSION } from '../constants/version.js'
import { resolveApplicationPackage } from '../utils/package-metadata.js'
import { LifecycleStateMachine, type SDKState } from './state.js'
import { SingleFlight } from './single-flight.js'

class SDKClient {
  private static instance: SDKClient

  private readonly stateMachine = new LifecycleStateMachine()
  private readonly singleFlight = new SingleFlight<Readonly<RemoteConfigResponse> | undefined>()
  private initMetadataValue: Omit<InitResponse, 'config'> | null = null
  private apiKeyValue: string | null = null
  private initIdentityValue: string | null = null
  private pendingInitIdentityValue: string | null = null
  private optionsValue: SDKInitOptions | null = null

  private readonly pluginRegistry: SDKPlugin[] = []
  private readonly eventProcessorRegistry: EventProcessor[] = []
  private disabledBeforeSendHooksUntil = new WeakMap<Function, number>()
  private beforeSendTimeoutCount = 0
  private disabledReasonValue: string | null = null
  private detectedResource: ResourceContext = Object.freeze({})
  private localResource: ResourceContext = Object.freeze({})
  private resourceValue: ResourceContext | null = null

  private metadataValue: EventMetadata = Object.freeze({
    sdkName: SDK_NAME,
    sdkVersion: SDK_VERSION,
    applicationName: 'unknown-application',
    applicationVersion: '0.0.0-unknown',
    // Bootstrap-only placeholder. The authoritative value is applied by
    // `applyRemoteIdentity()` from `config.sdk.projectId` before the SDK
    // is marked initialized — no event can transport with this placeholder.
    projectId: 'unknown-project',
    environment: 'production',
    release: '0.0.0-unknown',
    serverName: hostname(),
  })

  private breadcrumbBuffer: RingBuffer<Breadcrumb> = new RingBuffer<Breadcrumb>(100)

  private constructor() {}

  static getInstance(): SDKClient {
    if (!SDKClient.instance) SDKClient.instance = new SDKClient()
    return SDKClient.instance
  }

  get initialized(): boolean {
    const state = this.stateMachine.getState()
    return (state === 'initialized' || state === 'stopping') && ConfigManager.getCurrent()?.isLive() === true
  }

  getState(): SDKState {
    return this.stateMachine.getState()
  }

  setState(nextState: SDKState): void {
    this.stateMachine.transition(nextState)
    if (nextState === 'initializing' || nextState === 'initialized') {
      this.disabledReasonValue = null
    }
  }

  getDisabledReason(): string | null {
    return this.disabledReasonValue
  }

  setDisabledReason(reason: string | null): void {
    this.disabledReasonValue = reason
  }

  clearExtensions(): void {
    this.pluginRegistry.length = 0
    this.eventProcessorRegistry.length = 0
  }

  get remoteConfig(): Readonly<RemoteConfigResponse> | null {
    return ConfigManager.getCurrent()?.getConfigOrNull() ?? null
  }

  get initResponse(): Readonly<InitResponse> | null {
    const config = this.remoteConfig
    if (!this.initMetadataValue || !config) return null
    return Object.freeze({ ...this.initMetadataValue, config })
  }

  get projectId(): string | null {
    return this.remoteConfig?.sdk.projectId ?? null
  }

  get options(): Readonly<SDKInitOptions> | null {
    return this.optionsValue
  }

  get metadata(): Readonly<EventMetadata> {
    return this.metadataValue
  }

  get resource(): ResourceContext | null { return this.resourceValue }

  setDetectedResource(resource: ResourceContext): void {
    this.detectedResource = removeResourceAuthValue(resource, this.apiKeyValue ?? '')
    const config = this.remoteConfig
    if (config) this.applyRemoteIdentity(config)
  }

  get plugins(): readonly SDKPlugin[] {
    return this.pluginRegistry
  }

  get eventProcessors(): readonly EventProcessor[] {
    return this.eventProcessorRegistry
  }

  get breadcrumbs(): RingBuffer<Breadcrumb> {
    return this.breadcrumbBuffer
  }

  setOptions(options: SDKInitOptions): void {
    this.optionsValue = options
    this.apiKeyValue = options.apiKey
    this.initIdentityValue = createInitIdentity(options)
    this.localResource = removeResourceAuthValue(captureResourceOverrides(options), options.apiKey)
    this.detectedResource = Object.freeze({})
    this.resourceValue = null

    const applicationPackage = resolveApplicationPackage(options)
    this.metadataValue = Object.freeze({
      sdkName: SDK_NAME,
      sdkVersion: SDK_VERSION,
      applicationName: applicationPackage.name,
      applicationVersion: applicationPackage.version,
      // Bootstrap-only. The validated backend identity (including
      // projectId) is applied via applyRemoteIdentity() before the SDK is
      // marked initialized.
      projectId: this.metadataValue.projectId,
      environment: 'production',
      release: applicationPackage.version,
      serverName: hostname(),
    })
  }

  /**
   * Apply the authoritative identity fields from the active remote
   * configuration snapshot. `projectId` always comes exclusively from
   * `config.sdk.projectId` — never from init options, local config,
   * package.json, environment variables, or any other fallback.
   */
  applyRemoteIdentity(config: Readonly<RemoteConfigResponse>): void {
    this.resourceValue = removeResourceAuthValue(
      resolveResourceContext(this.detectedResource, this.localResource, config.sdk, {
        name: this.metadataValue.applicationName,
        version: this.metadataValue.applicationVersion,
      }),
      this.apiKeyValue ?? '',
    )
    const resource = this.resourceValue
    const stringValue = (key: string): string | undefined => typeof resource[key] === 'string' ? resource[key] as string : undefined
    const { region: _region, cloudProvider: _provider, serviceName: _service, serviceVersion: _version, ...previous } = this.metadataValue
    this.metadataValue = Object.freeze({
      ...previous,
      projectId: config.sdk.projectId,
      environment: stringValue('deployment.environment.name') ?? 'unknown',
      release: config.sdk.release,
      serverName: stringValue('host.name') ?? 'unknown',
      ...(stringValue('cloud.region') ? { region: stringValue('cloud.region') } : {}),
      ...(stringValue('cloud.provider') ? { cloudProvider: stringValue('cloud.provider') } : {}),
      ...(stringValue('service.name') ? { serviceName: stringValue('service.name') } : {}),
      ...(stringValue('service.version') ? { serviceVersion: stringValue('service.version') } : {}),
    })
  }

  markInitialized(): void {
    this.setState('initialized')
  }

  setInitResponse(response: InitResponse): void {
    const { config: _config, ...metadata } = response
    this.initMetadataValue = deepFreeze(structuredClone(metadata))
  }

  clearConfig(): void {
    if (this.stateMachine.canTransitionTo('recovering')) {
      this.setState('recovering')
    }
    this.initMetadataValue = null
  }

  clear(): void {
    if (this.stateMachine.getState() !== 'stopped') {
      this.stateMachine.reset()
    }
    this.initMetadataValue = null
    this.apiKeyValue = null
    this.initIdentityValue = null
    this.pendingInitIdentityValue = null
    this.optionsValue = null
    this.detectedResource = Object.freeze({})
    this.localResource = Object.freeze({})
    this.resourceValue = null
    this.singleFlight.reset()
    this.pluginRegistry.length = 0
    this.eventProcessorRegistry.length = 0
    this.disabledBeforeSendHooksUntil = new WeakMap<Function, number>()
    this.beforeSendTimeoutCount = 0
    this.disabledReasonValue = null
    this.breadcrumbBuffer.clear()
  }

  getApiKey(): string {
    if (!this.apiKeyValue) throw new SDKError('Telemetry API key missing', 'SDK_API_KEY_MISSING')
    return this.apiKeyValue
  }

  hasSameIdentity(options: SDKInitOptions): boolean {
    return this.initIdentityValue === createInitIdentity(options)
  }

  setPendingIdentity(options: SDKInitOptions): void {
    this.pendingInitIdentityValue = createInitIdentity(options)
  }

  clearPendingIdentity(): void {
    this.pendingInitIdentityValue = null
  }

  hasSamePendingIdentity(options: SDKInitOptions): boolean {
    if (this.pendingInitIdentityValue !== null) {
      return this.pendingInitIdentityValue === createInitIdentity(options)
    }
    if (this.initIdentityValue !== null) {
      return this.initIdentityValue === createInitIdentity(options)
    }
    return false
  }

  get singleFlightCoordinator(): SingleFlight<Readonly<RemoteConfigResponse> | undefined> {
    return this.singleFlight
  }

  setInitPromise(promise: Promise<Readonly<RemoteConfigResponse> | undefined> | null): void {
    this.singleFlight.setPromise(promise)
  }

  getInitPromise(): Promise<Readonly<RemoteConfigResponse> | undefined> | null {
    return this.singleFlight.getPromise()
  }

  isInFlight(): boolean {
    return this.singleFlight.isInFlight()
  }

  registerPlugin(plugin: SDKPlugin): void {
    if (this.pluginRegistry.some(existing => existing.meta.name === plugin.meta.name)) {
      throw new SDKError(`Plugin "${plugin.meta.name}" is already registered`, 'DUPLICATE_PLUGIN', {
        pluginName: plugin.meta.name,
      })
    }
    this.pluginRegistry.push(plugin)
  }

  unregisterPlugin(plugin: SDKPlugin): void {
    const index = this.pluginRegistry.indexOf(plugin)
    if (index >= 0) this.pluginRegistry.splice(index, 1)
  }

  registerEventProcessor(processor: EventProcessor): void {
    this.eventProcessorRegistry.push(processor)
  }

  unregisterEventProcessor(processor: EventProcessor): void {
    const index = this.eventProcessorRegistry.indexOf(processor)
    if (index >= 0) this.eventProcessorRegistry.splice(index, 1)
  }

  isBeforeSendHookDisabled(hook: Function): boolean {
    const disabledUntil = this.disabledBeforeSendHooksUntil.get(hook)
    if (!disabledUntil) return false
    if (Date.now() >= disabledUntil) {
      this.disabledBeforeSendHooksUntil.delete(hook)
      return false
    }
    return true
  }

  disableBeforeSendHook(hook: Function, cooldownMs = 30_000): void {
    this.disabledBeforeSendHooksUntil.set(hook, Date.now() + cooldownMs)
    this.beforeSendTimeoutCount++
  }

  enableBeforeSendHook(hook: Function): void {
    this.disabledBeforeSendHooksUntil.delete(hook)
  }

  getBeforeSendTimeoutCount(): number {
    return this.beforeSendTimeoutCount
  }

  initBreadcrumbs(capacity: number): void {
    this.breadcrumbBuffer = new RingBuffer<Breadcrumb>(capacity)
  }
}

export const client = SDKClient.getInstance()

function createInitIdentity(options: SDKInitOptions): string {
  const attributes = options.resourceAttributes
    ? Object.fromEntries(Object.keys(options.resourceAttributes).sort().map(key => [key, options.resourceAttributes![key]])) : undefined
  return createHash('sha256').update(options.apiKey).update(JSON.stringify({
    mode: options.mode ?? 'full',
    tailSampling: options.tailSampling !== false,
    otlpTraces: options.otlpTraces,
    otlpMetrics: options.otlpMetrics,
    otlpLogs: options.otlpLogs,
    environment: options.environment, region: options.region, serverName: options.serverName,
    resourceAttributes: attributes, resourceDetection: {
      cloudMetadata: options.resourceDetection?.cloudMetadata !== false,
      timeoutMs: options.resourceDetection?.timeoutMs ?? 300,
    },
  })).digest('hex')
}

function deepFreeze<T>(value: T): Readonly<T> {
  if (value && typeof value === 'object') {
    for (const nested of Object.values(value as Record<string, unknown>)) deepFreeze(nested)
    Object.freeze(value)
  }
  return value as Readonly<T>
}
