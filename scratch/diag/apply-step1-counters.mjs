// Adds ONLY flush-reason counters + resolved config debug state to clean be13483 worktree
// (zero behavioral change) so Step 1 baseline measures unmodified be13483 with counters.
import fs from 'node:fs'
import path from 'node:path'

const wtRoot = path.resolve(process.argv[2] || 'C:/Users/vikas/AppData/Local/Temp/sdk-wt/be13483')
const bmPath = path.join(wtRoot, 'src/transport/batch-manager.ts')
const trPath = path.join(wtRoot, 'src/transport/transport-router.ts')

let bm = fs.readFileSync(bmPath, 'utf8')
if (!bm.includes('__STEP1_COUNTERS__')) {
  const nl = bm.includes('\r\n') ? '\r\n' : '\n'
  bm = bm.replace(
    '  readonly avgBatchSize: number',
    `  readonly avgBatchSize: number${nl}  readonly flushReasons?: Readonly<Record<string, number>> // __STEP1_COUNTERS__`,
  )
  bm = bm.replace(
    '  private totalBatchEvents = 0',
    `  private totalBatchEvents = 0${nl}  private readonly flushReasons = { size: 0, bytes: 0, timer: 0, shutdown: 0, immediate: 0, other: 0 }`,
  )
  bm = bm.replace(
    '      avgBatchSize: this.totalRequests > 0 ? this.totalBatchEvents / this.totalRequests : 0,',
    `      avgBatchSize: this.totalRequests > 0 ? this.totalBatchEvents / this.totalRequests : 0,${nl}      flushReasons: { ...this.flushReasons },`,
  )
  bm = bm.replace(
    '    if (this.options.queue.size() >= this.getEffectiveMaxBatchSize()) {\n      this.pump()\n    }'.replace(/\n/g, nl),
    `    if (this.options.queue.size() >= this.getEffectiveMaxBatchSize()) {${nl}      this.pump(false, undefined, 'size')${nl}    }`,
  )
  bm = bm.replace(
    '  async flush(timeoutMs = 4_000): Promise<void> {',
    `  async flush(timeoutMs = 4_000, reason = 'other'): Promise<void> {`,
  )
  bm = bm.replace(
    '      this.pump(true, deadline)',
    `      this.pump(true, deadline, reason)`,
  )
  bm = bm.replace(
    '  private pump(force = false, deadline?: number): void {',
    `  private pump(force = false, deadline?: number, reason = 'other'): void {`,
  )
  bm = bm.replace(
    '        if (!force && this.options.queue.size() < this.options.minBatchSize && !this.hasMaxWaitElapsed()) {',
    `        const __trig = force ? reason : (this.options.queue.size() >= this.getEffectiveMaxBatchSize() ? 'size' : (this.options.queue.size() >= this.options.minBatchSize ? 'other' : (this.hasMaxWaitElapsed() ? 'timer' : 'other')))${nl}        if (!force && this.options.queue.size() < this.options.minBatchSize && !this.hasMaxWaitElapsed()) {`,
  )
  bm = bm.replace(
    '        batchesSent++',
    `        this.flushReasons[(__trig in this.flushReasons ? __trig : 'other') as keyof typeof this.flushReasons]++${nl}        batchesSent++`,
  )
  bm = bm.replace(
    '        this.pump(true)',
    `        this.pump(true, undefined, 'timer')`,
  )
  fs.writeFileSync(bmPath, bm, 'utf8')
}

let tr = fs.readFileSync(trPath, 'utf8')
if (!tr.includes('__STEP1_COUNTERS__')) {
  const nl = tr.includes('\r\n') ? '\r\n' : '\n'
  tr = tr.replace(
    '    droppedEvents: readonly QueueDropInfo[]',
    `    droppedEvents: readonly QueueDropInfo[]${nl}    flushReasons?: Readonly<Record<EnterpriseRoute, Readonly<Record<string, number>>>> // __STEP1_COUNTERS__${nl}    resolvedRoutes?: Readonly<Record<string, unknown>>`,
  )
  tr = tr.replace(
    '    return {\r\n      inFlightSends,'.replace(/\r\n/g, nl),
    `    const flushReasons: Record<string, Readonly<Record<string, number>>> = {}${nl}    const resolvedRoutes: Record<string, unknown> = {}${nl}    for (const route of this.registry.routes()) {${nl}      const st = this.batchManagers.get(route)?.stats()${nl}      flushReasons[route] = st?.flushReasons ?? { size: 0, bytes: 0, timer: 0, shutdown: 0, immediate: 0, other: 0 }${nl}      const rr = this.transportConfig.routes[route]${nl}      resolvedRoutes[route] = { route, batchSize: rr.batchSize, minBatchSize: Math.min(MIN_BATCH_SIZE[route], rr.batchSize), flushIntervalMs: rr.flushIntervalMs, maxPayloadBytes: (this as any).__limitsMaxPayload ?? null }${nl}    }${nl}    return {${nl}      inFlightSends,`,
  )
  tr = tr.replace(
    '      droppedEvents: [...this.dropped],',
    `      droppedEvents: [...this.dropped],${nl}      flushReasons: flushReasons as any,${nl}      resolvedRoutes,`,
  )
  tr = tr.replace(
    '      const manager = new BatchManager({',
    `      ;(this as any).__limitsMaxPayload = limits.maxPayloadSize${nl}      const manager = new BatchManager({`,
  )
  fs.writeFileSync(trPath, tr, 'utf8')
}
console.log('Applied Step 1 counter-only patch to', wtRoot)
