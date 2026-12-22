import http from 'node:http'
import https from 'node:https'
import type { EnterpriseRoute } from './route-registry.js'
import { createRequire } from 'node:module'
import type { Agent, Dispatcher, Pool } from 'undici'

let transportClient: typeof import('undici') | undefined

// Load the implementation once, without opening sockets or creating pools.
// On hosts without undici the ordinary fetch path remains available.
export function loadTransportClient(): typeof import('undici') | undefined {
  try {
    return transportClient ??= createRequire(import.meta.url)('undici') as typeof import('undici')
  } catch {
    return undefined
  }
}

interface ManagedDispatcher {
  dispatcher: Agent
  createdAt: number
  pools: Set<Dispatcher>
}

export interface ConnectionManagerOptions {
  readonly maxTotalConnections: number
  readonly maxConnectionsPerRoute: Readonly<Record<EnterpriseRoute, number>>
  readonly connectionTimeoutMs: number
  readonly socketTimeoutMs: number
  readonly connectionTTLMs: number
  readonly idleConnectionTimeoutMs: number
}

export interface ConnectionLease {
  readonly route: EnterpriseRoute
  readonly acquiredAt: number
  release(healthy?: boolean): void
}

export interface ConnectionPoolStats {
  readonly maxTotalConnections: number
  readonly totalInUse: number
  readonly routeInUse: Readonly<Record<EnterpriseRoute, number>>
  readonly routeLimits: Readonly<Record<EnterpriseRoute, number>>
}

export class Semaphore {
  private available: number
  private disposed = false
  private readonly waiters = new Set<() => void>()
  private readonly cancelWaiters = new Set<() => void>()

  constructor(private readonly capacity: number) {
    this.available = capacity
  }

  async acquire(timeoutMs: number): Promise<boolean> {
    if (this.disposed) return false
    if (this.available > 0) {
      this.available--
      return true
    }
    if (timeoutMs <= 0) return false

    return new Promise(resolve => {
      let settled = false
      const cleanup = () => {
        clearTimeout(timer)
        this.waiters.delete(wake)
        this.cancelWaiters.delete(cancel)
      }
      const wake = () => {
        if (settled) return
        settled = true
        cleanup()
        resolve(!this.disposed)
      }
      const cancel = () => {
        if (settled) return
        settled = true
        cleanup()
        resolve(false)
      }
      const timer = setTimeout(cancel, timeoutMs)

      this.waiters.add(wake)
      this.cancelWaiters.add(cancel)
    })
  }

  release(): void {
    const first = this.waiters.values().next()
    if (!first.done) {
      this.waiters.delete(first.value)
      first.value()
      return
    }
    this.available = Math.min(this.capacity, this.available + 1)
  }

  dispose(): void {
    this.disposed = true
    for (const cancel of [...this.cancelWaiters]) cancel()
    this.waiters.clear()
    this.cancelWaiters.clear()
  }

  inUse(): number {
    return this.capacity - this.available
  }
}

export class ConnectionManager {
  private readonly globalSemaphore: Semaphore
  private readonly routeSemaphores: Map<EnterpriseRoute, Semaphore>
  private readonly routeInUse: Record<EnterpriseRoute, number> = {
    errors: 0,
    events: 0,
    traces: 0,
    spans: 0,
    metrics: 0,
    logs: 0,
    profiles: 0,
    crons: 0,
    requests: 0,
  }
  private totalInUse = 0
  private readonly dispatchers = new Map<EnterpriseRoute, ManagedDispatcher>()
  private readonly closingDispatchers = new Map<Promise<void>, ManagedDispatcher>()
  private nodeHttpAgent: http.Agent | undefined
  private nodeHttpsAgent: https.Agent | undefined
  private destroyed = false

  constructor(private readonly options: ConnectionManagerOptions) {
    this.globalSemaphore = new Semaphore(options.maxTotalConnections)
    this.routeSemaphores = new Map(
      (Object.entries(options.maxConnectionsPerRoute) as [EnterpriseRoute, number][])
        .map(([route, limit]) => [route, new Semaphore(limit)])
    )
  }

  async acquire(route: EnterpriseRoute): Promise<ConnectionLease | null> {
    if (this.destroyed) return null
    const routeSemaphore = this.routeSemaphores.get(route)
    if (!routeSemaphore) return null

    const deadline = Date.now() + this.options.connectionTimeoutMs
    const routeAcquired = await routeSemaphore.acquire(this.options.connectionTimeoutMs)
    if (!routeAcquired) return null

    const remainingMs = Math.max(0, deadline - Date.now())
    const globalAcquired = await this.globalSemaphore.acquire(remainingMs)
    if (!globalAcquired) {
      routeSemaphore.release()
      return null
    }
    if (this.destroyed) {
      routeSemaphore.release()
      this.globalSemaphore.release()
      return null
    }

    this.routeInUse[route]++
    this.totalInUse++
    let released = false

    return {
      route,
      acquiredAt: Date.now(),
      release: (_healthy = true) => {
        if (released) return
        released = true
        this.routeInUse[route] = Math.max(0, this.routeInUse[route] - 1)
        this.totalInUse = Math.max(0, this.totalInUse - 1)
        routeSemaphore.release()
        this.globalSemaphore.release()
      },
    }
  }

  /** Lazily construct the real HTTP pool only when an outbound batch needs it. */
  getDispatcher(route: EnterpriseRoute): Dispatcher | undefined {
    if (this.destroyed) return undefined
    const now = Date.now()
    const previous = this.dispatchers.get(route)
    if (previous && now - previous.createdAt < this.options.connectionTTLMs) return previous.dispatcher

    const undiciMod = loadTransportClient()
    if (!undiciMod) return undefined
    const { Agent, Pool } = undiciMod
    // Agent.close() may detach its origin pools while waiting for their active
    // requests. Keep the public pool objects so a later deadline can still abort
    // both current and TTL-retired requests through Pool.destroy().
    const pools = new Set<Dispatcher>()
    const dispatcher = new Agent({
      factory(origin, poolOptions) {
        const pool = new Pool(origin, poolOptions as Pool.Options)
        pools.add(pool)
        return pool
      },
      connections: Math.max(1, this.options.maxConnectionsPerRoute[route]),
      connectTimeout: this.options.connectionTimeoutMs,
      headersTimeout: this.options.socketTimeoutMs,
      bodyTimeout: this.options.socketTimeoutMs,
      keepAliveTimeout: this.options.idleConnectionTimeoutMs,
      keepAliveMaxTimeout: this.options.idleConnectionTimeoutMs,
      // Leave undici's safety margin intact. Reuse up to the server's
      // advertised expiry races the peer closing the idle connection.
    })
    this.dispatchers.set(route, { dispatcher, createdAt: now, pools })
    // Expired pools accept no more work; already-dispatched requests can finish.
    if (previous) this.closeDispatcher(previous)
    return dispatcher
  }

  /** Lazily construct dedicated node:http / node:https agents (never mutates globalAgent). */
  getNodeAgents(): { http: http.Agent; https: https.Agent } | undefined {
    if (this.destroyed) return undefined
    if (!this.nodeHttpAgent || !this.nodeHttpsAgent) {
      const maxSockets = Math.max(1, this.options.maxTotalConnections)
      const maxFreeSockets = Math.max(1, Math.min(maxSockets, 32))
      const timeout = Math.max(1_000, this.options.idleConnectionTimeoutMs)
      const agentOptions: http.AgentOptions = {
        keepAlive: true,
        scheduling: 'lifo',
        maxSockets,
        maxFreeSockets,
        timeout,
        agentKeepAliveTimeoutBuffer: 1_000,
      }
      this.nodeHttpAgent = new http.Agent(agentOptions)
      this.nodeHttpsAgent = new https.Agent(agentOptions)
    }
    return { http: this.nodeHttpAgent, https: this.nodeHttpsAgent }
  }

  /** Stop the pools after the transport has drained its in-flight sends. */
  async shutdown(timeoutMs = 4000): Promise<void> {
    this.destroyed = true
    this.globalSemaphore.dispose()
    for (const sem of this.routeSemaphores.values()) sem.dispose()
    this.nodeHttpAgent?.destroy()
    this.nodeHttpsAgent?.destroy()
    this.nodeHttpAgent = undefined
    this.nodeHttpsAgent = undefined
    for (const managed of this.dispatchers.values()) this.closeDispatcher(managed)
    this.dispatchers.clear()
    if (this.closingDispatchers.size === 0) return
    let timer: NodeJS.Timeout | undefined
    try {
      const complete = await Promise.race([
        Promise.all([...this.closingDispatchers.keys()]).then(() => true),
        new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), Math.max(0, timeoutMs)) }),
      ])
      if (!complete) {
        const error = new Error('Transport connection shutdown deadline reached')
        for (const managed of this.closingDispatchers.values()) {
          for (const pool of managed.pools) void pool.destroy(error).catch(() => undefined)
          void managed.dispatcher.destroy(error).catch(() => undefined)
        }
      }
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  private closeDispatcher(managed: ManagedDispatcher): void {
    const operation = managed.dispatcher.close().catch(() => undefined)
    this.closingDispatchers.set(operation, managed)
    void operation.finally(() => {
      managed.pools.clear()
      this.closingDispatchers.delete(operation)
    })
  }

  getStats(): ConnectionPoolStats {
    return {
      maxTotalConnections: this.options.maxTotalConnections,
      totalInUse: this.totalInUse,
      routeInUse: { ...this.routeInUse },
      routeLimits: { ...this.options.maxConnectionsPerRoute },
    }
  }

  stats(): ConnectionPoolStats {
    return this.getStats()
  }

  getMaxForRoute(route: EnterpriseRoute): number {
    return this.options.maxConnectionsPerRoute[route]
  }

  maxForRoute(route: EnterpriseRoute): number {
    return this.getMaxForRoute(route)
  }
}
