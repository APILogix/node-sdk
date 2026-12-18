/** SQLite spans for synchronous better-sqlite3 and callback sqlite3 operations. */
import { trace, SpanKind, SpanStatusCode } from '@opentelemetry/api'
import { resolveModuleSafe, applyIdempotentPatch, sanitizeQueryStatement, withSafeSpan } from './safe-wrapper.js'
import type { PrivacyCaptureConfig } from '../types/config.js'

const SQLITE_GUARD = Symbol.for('pulse-sdk.patch.sqlite')
export interface SQLiteInstrumentationOptions { enabled: boolean; captureQueries?: boolean; captureParams?: boolean }

type SavedMethod = { target: WeakRef<object>; key: string; descriptor: PropertyDescriptor | undefined; wrapped: any }

export function createSQLiteInstrumentation(enabled: boolean, options?: Partial<SQLiteInstrumentationOptions>,
  captureConfig?: PrivacyCaptureConfig,
): { enable: () => void; disable: () => void; teardown: () => void } | null {
  if (!enabled) return null
  const betterSqlite = resolveModuleSafe('better-sqlite3')
  const sqlite3 = resolveModuleSafe('sqlite3')
  if (!betterSqlite && !sqlite3) return null
  let active = true
  let unpatch = () => {}
  const applied = applyIdempotentPatch(SQLITE_GUARD, () => {
    const saved = new Set<SavedMethod>()
    const cleanup = new FinalizationRegistry<SavedMethod>(entry => saved.delete(entry))
    const statements = new WeakSet<object>()
    const save = (target: any, key: string, wrapped: any) => {
      if (!target || (typeof target !== 'object' && typeof target !== 'function')) return
      const desc = Object.getOwnPropertyDescriptor(target, key)
      if (desc && desc.writable === false && !desc.set) return
      if (!desc && !Object.isExtensible(target)) return
      const entry = { target: new WeakRef<object>(target), key, descriptor: desc, wrapped }
      try {
        target[key] = wrapped
        saved.add(entry)
        cleanup.register(target, entry, entry)
      } catch {}
    }
    const attrs = (method: string, source: unknown) => ({
      'db.system': 'sqlite', 'db.operation': method,
      ...(options?.captureQueries !== false && (captureConfig?.body ?? true) && typeof source === 'string'
        ? { 'db.statement': sanitizeQueryStatement(source, 2048) } : {}),
    })
    const Database = typeof betterSqlite === 'function' ? betterSqlite : betterSqlite?.default
    if (typeof Database?.prototype?.prepare === 'function') {
      const original = Database.prototype.prepare
      save(Database.prototype, 'prepare', function(this: any, source: string, ...args: any[]) {
        const statement = original.apply(this, [source, ...args])
        if (!active || !statement || statements.has(statement)) return statement
        statements.add(statement)
        for (const method of ['run', 'get', 'all']) {
          const execute = statement[method]
          if (typeof execute !== 'function') continue
          save(statement, method, function(this: any, ...parameters: any[]) {
            if (!active) return execute.apply(this, parameters)
            const started = process.hrtime.bigint()
            return withSafeSpan(trace.getTracer('@lynktrace/node-sqlite'), `sqlite.${method}`,
              { kind: SpanKind.CLIENT, attributes: attrs(method, source) }, span => {
                try { return execute.apply(this, parameters) }
                finally {
                  try { span.setAttribute('db.sqlite.duration_ms', Number(process.hrtime.bigint() - started) / 1e6) } catch {}
                }
              })
          })
        }
        return statement
      })
    }
    const nativeSqlite = sqlite3?.default ?? sqlite3
    for (const prototype of [nativeSqlite?.Database?.prototype, nativeSqlite?.Statement?.prototype]) {
      if (!prototype) continue
      for (const method of ['run', 'get', 'all', 'exec']) {
        const original = prototype[method]
        if (typeof original !== 'function') continue
        save(prototype, method, function(this: any, ...args: any[]) {
          const callback = args[args.length - 1]
          // Without a callback sqlite3 uses its own error-event behavior. Preserve it.
          if (!active || typeof callback !== 'function') return original.apply(this, args)
          const span = trace.getTracer('@lynktrace/node-sqlite').startSpan(`sqlite.${method}`, {
            kind: SpanKind.CLIENT, attributes: attrs(method, typeof args[0] === 'string' ? args[0] : this.sql),
          })
          const started = process.hrtime.bigint()
          const finish = (error: any) => {
            try {
              span.setAttribute('db.sqlite.duration_ms', Number(process.hrtime.bigint() - started) / 1e6)
              if (error) {
                span.recordException(error instanceof Error ? error : new Error(String(error)))
                span.setStatus({ code: SpanStatusCode.ERROR, message: error?.message ?? String(error) })
              } else span.setStatus({ code: SpanStatusCode.OK })
              span.end()
            } catch {}
          }
          args[args.length - 1] = function(this: any, error: any, ...values: any[]) {
            finish(error)
            return callback.apply(this, [error, ...values])
          }
          try { return original.apply(this, args) } catch (error) { finish(error); throw error }
        })
      }
    }
    let removed = false
    unpatch = () => {
      if (removed) return
      removed = true
      for (const entry of saved) {
        const target = entry.target.deref() as any
        if (target && target[entry.key] === entry.wrapped) {
          if (entry.descriptor) Object.defineProperty(target, entry.key, entry.descriptor)
          else delete target[entry.key]
        }
        cleanup.unregister(entry)
      }
      saved.clear()
      delete (globalThis as Record<symbol, unknown>)[SQLITE_GUARD]
    }
    return unpatch
  })
  if (!applied) return null
  return { enable: () => { active = true }, disable: () => { active = false }, teardown: () => { active = false; unpatch() } }
}
