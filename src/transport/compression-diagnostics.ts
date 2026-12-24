import { createHistogram } from 'node:perf_hooks'

let histogram: ReturnType<typeof createHistogram> | undefined

export function startCompressionDiagnostics(): void {
  histogram = createHistogram()
}

export function compressionStarted(): number | undefined {
  return histogram ? performance.now() : undefined
}

export function compressionCompleted(start: number | undefined): void {
  if (start !== undefined) histogram?.record(Math.max(1, Math.round((performance.now() - start) * 1e6)))
}

export function stopCompressionDiagnostics() {
  const current = histogram
  histogram = undefined
  if (!current?.count) return undefined
  return { batches: current.count, p50Ms: current.percentile(50) / 1e6,
    p95Ms: current.percentile(95) / 1e6, p99Ms: current.percentile(99) / 1e6, maxMs: current.max / 1e6 }
}
