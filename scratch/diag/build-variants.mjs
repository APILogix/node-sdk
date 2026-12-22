// Builds isolated diagnostic dist/ copies under scratch/diag/variants/<name>/dist
// WITHOUT modifying src/ or any worktree's dist/. Also saves unified diffs to
// scratch/diag/variants/<name>.patch (Change #4) and validates each patch applied cleanly.
import { cpSync, readFileSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'

const wtRoot = path.resolve(process.argv[2] || 'C:/Users/vikas/AppData/Local/Temp/sdk-wt/be13483')
const srcDist = path.join(wtRoot, 'dist')
const variantsDir = path.resolve('scratch/diag/variants')
mkdirSync(variantsDir, { recursive: true })

function replaceOnce(content, search, replacement, label) {
  const idx = content.indexOf(search)
  if (idx === -1) throw new Error(`[${label}] pattern not found: ${search.slice(0, 120)}`)
  if (content.indexOf(search, idx + 1) !== -1) throw new Error(`[${label}] pattern matched multiple times: ${search.slice(0, 120)}`)
  return content.slice(0, idx) + replacement + content.slice(idx + search.length)
}

function makeVariant(name, edits) {
  const vDir = path.join(variantsDir, name)
  const vDist = path.join(vDir, 'dist')
  if (existsSync(vDir)) rmSync(vDir, { recursive: true, force: true })
  mkdirSync(vDir, { recursive: true })
  cpSync(srcDist, vDist, { recursive: true })

  const patchChunks = []
  for (const edit of edits) {
    const origPath = path.join(srcDist, edit.file)
    const dstPath = path.join(vDist, edit.file)
    const orig = readFileSync(origPath, 'utf8')
    const updated = edit.transform(orig)
    if (orig === updated) throw new Error(`[${name}] edit made no change to ${edit.file}`)
    writeFileSync(dstPath, updated, 'utf8')
    const diff = spawnSync('git', ['diff', '--no-index', '--', origPath, dstPath], { encoding: 'utf8' })
    patchChunks.push(diff.stdout || '')
  }
  const patchPath = path.join(variantsDir, `${name}.patch`)
  writeFileSync(patchPath, patchChunks.join('\n'), 'utf8')
  console.log(`Built variant "${name}" -> ${vDist} (patch: ${patchPath})`)
}

// 1) worker-stats: telemetry-only instrumentation (zero behavior change) for exact worker threadCpuUsage + ELU
makeVariant('worker-stats', [
  {
    file: 'processors/pipeline-worker.js',
    transform: (s) => replaceOnce(
      s,
      'let current;',
      `let current;
let __wElu0 = performance.eventLoopUtilization();
let __wCpu0 = typeof process.threadCpuUsage === 'function' ? process.threadCpuUsage() : null;
let __wProcessed = 0;`,
      'worker-stats.init',
    ).replace(
      'parentPort?.on(\'message\', ({ id, config, events, labels }) => {',
      `parentPort?.on('message', (msg) => {
    if (msg && msg.__diagStats) {
        const elu = performance.eventLoopUtilization(__wElu0);
        const cpu = __wCpu0 ? process.threadCpuUsage(__wCpu0) : null;
        parentPort.postMessage({ __diagStatsReply: true, reqId: msg.reqId, processed: __wProcessed, elu, threadCpuUs: cpu ? cpu.user + cpu.system : null });
        return;
    }
    const { id, config, events, labels } = msg;`,
    ).replace(
      'parentPort.postMessage({ id, results });',
      `__wProcessed += events.length;
    parentPort.postMessage({ id, results });`,
    ),
  },
  {
    file: 'processors/pipeline-dispatch.js',
    transform: (s) => {
      let out = replaceOnce(
        s,
        'export function pipelineStats() { return { pending, completed, local }; }',
        `let __diagReqSeq = 0;
const __diagWaiters = new Map();
export function pipelineStats() { return { pending, completed, local }; }
export function __diagWorkerStats() {
    if (!worker) return Promise.resolve({ processed: 0, elu: null, threadCpuUs: 0 });
    const reqId = ++__diagReqSeq;
    return new Promise((resolve) => {
        const timer = setTimeout(() => { __diagWaiters.delete(reqId); resolve({ processed: 0, elu: null, threadCpuUs: null }); }, 2000);
        __diagWaiters.set(reqId, (data) => { clearTimeout(timer); resolve(data); });
        try { worker.postMessage({ __diagStats: true, reqId }); } catch { clearTimeout(timer); __diagWaiters.delete(reqId); resolve({ processed: 0, elu: null, threadCpuUs: null }); }
    });
}`,
        'worker-stats.dispatch-export',
      )
      out = replaceOnce(
        out,
        "instance.on('message', ({ id, results }) => settle(id, results));",
        `instance.on('message', (msg) => {
        if (msg && msg.__diagStatsReply) {
            const fn = __diagWaiters.get(msg.reqId);
            if (fn) { __diagWaiters.delete(msg.reqId); fn(msg); }
            return;
        }
        settle(msg.id, msg.results);
    });`,
        'worker-stats.dispatch-msg',
      )
      return out
    },
  },
])

// 2) no-worker: forces clean inline processing without spawning worker or 30s retry timer
makeVariant('no-worker', [
  {
    file: 'processors/pipeline-dispatch.js',
    transform: (s) => replaceOnce(
      s,
      'export function dispatchPipeline(input, metadata, policy, smallOwnedSpan = false) {',
      `export function dispatchPipeline(input, metadata, policy, smallOwnedSpan = false) {
    local++;
    return undefined;`,
      'no-worker',
    ),
  },
])

// 3) no-scrubber: diagnostic identity scrub() (normalizer + worker + JSON.stringify + transport intact)
makeVariant('no-scrubber', [
  {
    file: 'processors/security-scrubber.js',
    transform: (s) => replaceOnce(
      s,
      'scrub(event) {\n        if (this.destroyed)\n            return event;',
      'scrub(event) { return event;',
      'no-scrubber.lf',
    ),
  },
])

// 4) no-normalizer: diagnostic identity normalizeEvent() (scrubber + worker + JSON.stringify + transport intact)
makeVariant('no-normalizer', [
  {
    file: 'processors/normalizer.js',
    transform: (s) => replaceOnce(
      s,
      'export function normalizeEvent(event, metadata) {',
      'export function normalizeEvent(event, metadata) { return event;',
      'no-normalizer',
    ),
  },
])

// 5) noop-sink: skips wire assembly, gzip, fetch, and socket writes in BatchManager.sendBatch
makeVariant('noop-sink', [
  {
    file: 'transport/batch-manager.js',
    transform: (s) => replaceOnce(
      s,
      "const isGzip = (this.options.compression ?? (this.options.route === 'crons' ? 'none' : 'gzip')) === 'gzip';",
      `this.options.healthMonitor.recordSuccess(this.options.route, 0);
            this.totalSent += events.length;
            this.totalRequests++;
            this.totalBatchEvents += events.length;
            return;
            const isGzip = (this.options.compression ?? (this.options.route === 'crons' ? 'none' : 'gzip')) === 'gzip';`,
      'noop-sink',
    ),
  },
])

// 6) single-als: collapses double ALS (contextStorage.run + otelContext.with) to a single contextStorage.run
makeVariant('single-als', [
  {
    file: 'core/context.js',
    transform: (s) => {
      const m = s.match(/export function withContext\(store, fn\) \{[\s\S]*?\n\}/)
      if (!m) throw new Error('[single-als] withContext function not found')
      const replacement = `export function withContext(store, fn) {
    if (contextStorage.getStore() === store) {
        return fn();
    }
    return contextStorage.run(store, fn);
}`
      return s.replace(m[0], replacement)
    },
  },
])
