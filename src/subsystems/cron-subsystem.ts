/**
 * CronSubsystem — monitors cron/scheduled jobs via check-in events.
 *
 * Usage:
 *   const monitor = CronSubsystem.getInstance()
 *   monitor.checkIn('daily-cleanup', 'in_progress')
 *   // ... job runs ...
 *   monitor.checkIn('daily-cleanup', 'ok', { duration: 1234 })
 *
 * Behavior:
 * - Only active when features.crons = true.
 * - Emits CronCheckInEvent to the 'crons' transport route.
 * - Three check-in statuses: 'in_progress', 'ok', 'error'.
 * - Tracks in-flight monitors for timeout detection.
 * - Batching and flush timing come from the active `crons` transport route.
 */

import type { ConfigDiff, RemoteConfigResponse, CronsConfig } from '../types/config.js'
import type { CronCheckInEvent, EventMetadata } from '../types/event.js'
import { getLogger } from '../utils/logger.js'
import { withTracingSuppressed } from '../utils/otel-suppress.js'
import { EntitlementGate } from '../core/entitlement-gate.js'
import { runtimeModules } from '../core/runtime-modules.js'

type CronEmitter = (event: CronCheckInEvent) => void

interface InFlightMonitor {
  readonly monitorSlug: string
  readonly startedAt: number
  timeoutHandle: ReturnType<typeof setTimeout> | null
}

/** Default timeout for in-flight cron monitors (5 minutes). */
const MAX_IN_FLIGHT_MONITORS = 1024
const DEFAULT_MONITOR_TIMEOUT_MS = 5 * 60 * 1000

export class CronSubsystem {
  private static instance: CronSubsystem | null = null

  private emitter: CronEmitter
  private metadata: EventMetadata
  private inFlight: Map<string, InFlightMonitor> = new Map()
  private monitorTimeoutMs: number = DEFAULT_MONITOR_TIMEOUT_MS
  private destroyed: boolean = false

  private constructor(emitter: CronEmitter, metadata: EventMetadata) {
    this.emitter = emitter
    this.metadata = metadata
  }

  static initialize(emitter: CronEmitter, metadata: EventMetadata, cronsConfig?: CronsConfig): CronSubsystem {
    if (CronSubsystem.instance) {
      CronSubsystem.instance.destroy()
    }
    CronSubsystem.instance = new CronSubsystem(emitter, metadata)
    if (cronsConfig?.timeoutMs) {
      CronSubsystem.instance.monitorTimeoutMs = cronsConfig.timeoutMs
    }
    return CronSubsystem.instance
  }

  static getInstance(): CronSubsystem | null {
    return CronSubsystem.instance
  }

  updateMetadata(metadata: EventMetadata): void {
    this.metadata = metadata
  }

  /**
   * Send a cron check-in event.
   *
   * @param monitorSlug Unique identifier for this cron job (e.g., "daily-cleanup")
   * @param status Check-in status: 'in_progress', 'ok', or 'error'
   * @param options Optional: duration (ms), environment
   */
  checkIn(
    monitorSlug: string,
    status: 'ok' | 'error' | 'in_progress',
    options?: {
      duration?: number
      monitorName?: string
      startedAt?: string
      finishedAt?: string
      checkinType?: string
      scheduleType?: string
      environment?: string
    }
  ): void {
    if (this.destroyed || !EntitlementGate.isAllowed('crons')) return

    const logger = getLogger()
    let startedAtMs: number | undefined

    // Keep forwarding check-ins when the local watchdog budget is full.
    if (status === 'in_progress' && (this.inFlight.size < MAX_IN_FLIGHT_MONITORS || this.inFlight.has(monitorSlug))) {
      const timeoutMs = this.monitorTimeoutMs
      const environment = options?.environment ?? this.metadata.environment
      // Track in-flight monitor with timeout
      const existing = this.inFlight.get(monitorSlug)
      if (existing?.timeoutHandle) {
        clearTimeout(existing.timeoutHandle)
      }

      const timeoutHandle = setTimeout(() => {
        withTracingSuppressed(() => {
          if (!EntitlementGate.isAllowed('crons')) {
            this.inFlight.delete(monitorSlug)
            return
          }
          logger.warn(`[CronSubsystem] Monitor '${monitorSlug}' timed out after ${timeoutMs}ms`)
          this.inFlight.delete(monitorSlug)

          // Emit an error check-in for the timeout. Same environment
          // fallback as the completion path below — a timed-out monitor
          // must not lose its environment metadata.
          const now = Date.now()
          const iso = new Date(now).toISOString()
          const timeoutEvent: CronCheckInEvent = {
            type: 'cron_checkin',
            monitorSlug,
            status: 'error',
            timestamp: now,
            timestampIso: iso,
            clientTimestamp: iso,
            duration: timeoutMs,
            environment,
            metadata: this.metadata,
          }
          try {
            this.emitter(timeoutEvent)
          } catch {}
        })
      }, timeoutMs)

      if (typeof timeoutHandle === 'object' && 'unref' in timeoutHandle) {
        ;(timeoutHandle as NodeJS.Timeout).unref()
      }

      this.inFlight.set(monitorSlug, {
        monitorSlug,
        startedAt: Date.now(),
        timeoutHandle,
      })
    } else if (status !== 'in_progress') {
      // Completing a monitor — clear in-flight tracking
      const existing = this.inFlight.get(monitorSlug)
      if (existing) {
        startedAtMs = existing.startedAt
        if (existing.timeoutHandle) clearTimeout(existing.timeoutHandle)
        this.inFlight.delete(monitorSlug)
      }
    }

    const now = Date.now()
    const iso = new Date(now).toISOString()
    const resolvedStartedAt = options?.startedAt
      ?? (status === 'in_progress' ? iso : (startedAtMs !== undefined ? new Date(startedAtMs).toISOString() : undefined))
    const resolvedFinishedAt = options?.finishedAt ?? (status !== 'in_progress' ? iso : undefined)
    const resolvedDuration = options?.duration
      ?? (status !== 'in_progress' && startedAtMs !== undefined ? Math.max(0, now - startedAtMs) : undefined)
    const event: CronCheckInEvent = {
      type: 'cron_checkin',
      monitorSlug,
      status,
      timestamp: now,
      timestampIso: iso,
      clientTimestamp: iso,
      duration: resolvedDuration,
      ...(options?.monitorName ? { monitorName: options.monitorName } : {}),
      ...(resolvedStartedAt ? { startedAt: resolvedStartedAt } : {}),
      ...(resolvedFinishedAt ? { finishedAt: resolvedFinishedAt } : {}),
      ...(options?.checkinType ? { checkinType: options.checkinType } : {}),
      ...(options?.scheduleType ? { scheduleType: options.scheduleType } : {}),
      environment: options?.environment ?? this.metadata.environment,
      metadata: this.metadata,
    }

    try { this.emitter(event) } catch { logger.warn('[CronSubsystem] Check-in delivery failed') }
    logger.debug(`[CronSubsystem] Check-in: ${monitorSlug} → ${status}`)
  }

  /**
   * Handle config change.
   *
   * The crons feature toggle itself is owned by the FeatureController (it
   * initializes/resets this subsystem), but that flip travels an async void
   * path — if this instance is still alive when the diff lands, stop the
   * in-flight monitors immediately so no pending timeout can emit an error
   * check-in against a feature the control plane has already disabled.
   */
  handleConfigChange(diff: ConfigDiff, newConfig: Readonly<RemoteConfigResponse>): void {
    if (diff.featuresChanged && !newConfig.features.crons) {
      this.stop()
    }
    if (typeof newConfig.crons?.timeoutMs === 'number' && Number.isFinite(newConfig.crons.timeoutMs) && newConfig.crons.timeoutMs > 0) {
      this.monitorTimeoutMs = newConfig.crons.timeoutMs
    }
  }

  /** Get list of in-flight monitors. */
  getInFlightMonitors(): string[] {
    return Array.from(this.inFlight.keys())
  }

  /** Stop and clean up all in-flight monitors. */
  stop(): void {
    for (const [, monitor] of this.inFlight) {
      if (monitor.timeoutHandle) clearTimeout(monitor.timeoutHandle)
    }
    this.inFlight.clear()
    getLogger().debug('[CronSubsystem] Stopped')
  }

  destroy(): void {
    this.stop()
    this.destroyed = true
    CronSubsystem.instance = null
  }

  static reset(): void {
    if (CronSubsystem.instance) {
      CronSubsystem.instance.destroy()
    }
  }
}

runtimeModules.cron = {
  getInstance: () => CronSubsystem.getInstance(),
  reset: () => CronSubsystem.reset(),
}
