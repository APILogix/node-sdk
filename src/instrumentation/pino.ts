/**
 * Pino Logging Integration for LynkTrace Telemetry.
 *
 * Provides:
 * 1. `createPinoHooks()`: Captures structured arguments before serialization.
 * 2. `createPinoStream()`: Compatibility destination for serialized Pino output.
 * 3. `pinoTraceMixin()`: Canonical trace and span ID correlation.
 *
 * Usage:
 *   import pino from 'pino'
 *   import { createPinoHooks, pinoTraceMixin } from '@lynktrace/node'
 *
 *   const logger = pino({
 *     mixin: pinoTraceMixin,
 *     hooks: createPinoHooks(),
 *   })
 *
 * Choose hooks or the telemetry destination for a logger to avoid double capture.
 */

import { Writable } from 'node:stream'
import { format } from 'node:util'
import { captureLog } from '../capture/captureLog.js'
import { getTraceId, getSpanId } from '../core/context.js'

const PINO_LEVEL_MAP: Readonly<Record<number, string>> = Object.freeze({
  10: 'trace',
  20: 'debug',
  30: 'info',
  40: 'warning',
  50: 'error',
  60: 'fatal',
})

export interface LynkTracePinoOptions {
  /** Minimum severity level to ingest */
  level?: string
}

/**
 * Pino mixin function for automatic trace correlation.
 * Injects `trace_id` and `span_id` directly into Pino structured log records.
 */
export function pinoTraceMixin(): Record<string, string> {
  const traceId = getTraceId()
  const spanId = getSpanId()
  const result: Record<string, string> = {}
  if (traceId) {
    result['trace_id'] = traceId
  }
  if (spanId) {
    result['span_id'] = spanId
  }
  return result
}

function minimumLevel(options: LynkTracePinoOptions): number {
  const level = options.level?.toLowerCase()
  return ({ trace: 10, debug: 20, info: 30, warn: 40, warning: 40, error: 50, fatal: 60 } as Record<string, number>)[level ?? 'trace'] ?? 10
}

export interface LynkTracePinoHooks {
  logMethod(this: any, args: any[], method: (...args: any[]) => any, level: number): any
}

/** Pino's supported logMethod hook avoids JSON serialization/reparse for SDK capture. */
export function createPinoHooks(options: LynkTracePinoOptions = {}): LynkTracePinoHooks {
  const minimum = minimumLevel(options)
  return {
    logMethod(this: any, args: any[], method: (...args: any[]) => any, level: number): any {
      try {
        if (level >= minimum) {
          const structured = args[0] != null && typeof args[0] === 'object'
          const data = structured ? args[0] : undefined
          const messageArgs = structured ? args.slice(1) : args
          const message = messageArgs.length ? format(...messageArgs)
            : data instanceof Error ? data.message : String(data?.msg ?? data?.message ?? '')
          const severity = PINO_LEVEL_MAP[level] ?? (level >= 50 ? 'error' : level >= 40 ? 'warning' : 'info')
          if (structured) captureLog(severity as any, message, data)
          else captureLog(severity as any, message)
        }
      } catch { /* SDK capture must not prevent Pino from writing the host log. */ }
      return method.apply(this, args)
    },
  }
}

export class LynkTracePinoStream extends Writable {
  private readonly minimum: number

  constructor(options: LynkTracePinoOptions = {}) {
    super({ objectMode: true })
    this.minimum = minimumLevel(options)
  }

  _write(chunk: any, _encoding: BufferEncoding, callback: (error?: Error | null) => void): void {
    try {
      let record: any = null

      if (typeof chunk === 'string') {
        const trimmed = chunk.trim()
        if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
          record = JSON.parse(trimmed)
        }
      } else if (Buffer.isBuffer(chunk)) {
        const str = chunk.toString('utf-8').trim()
        if (str.startsWith('{') && str.endsWith('}')) {
          record = JSON.parse(str)
        }
      } else if (typeof chunk === 'object' && chunk !== null) {
        record = chunk
      }

      if (record && typeof record === 'object') {
        const rawLevel = record.level
        if (typeof rawLevel === 'number' && rawLevel < this.minimum) { callback(); return }
        let levelStr = 'info'
        if (typeof rawLevel === 'number') {
          levelStr = PINO_LEVEL_MAP[rawLevel] || (rawLevel >= 50 ? 'error' : rawLevel >= 40 ? 'warning' : 'info')
        } else if (typeof rawLevel === 'string') {
          levelStr = rawLevel.toLowerCase() === 'warn' ? 'warning' : rawLevel.toLowerCase()
        }

        const message = String(record.msg || record.message || '')
        const { level: _l, msg: _m, message: _msg, time: _t, pid: _p, hostname: _h, ...meta } = record

        if (Object.keys(meta).length > 0) {
          captureLog(levelStr as any, message, meta)
        } else {
          captureLog(levelStr as any, message)
        }
      }
    } catch {
      // Best-effort ingestion: never break application log stream
    }

    callback()
  }
}

export function createPinoStream(options?: LynkTracePinoOptions): LynkTracePinoStream {
  return new LynkTracePinoStream(options)
}
