import { MessageChannel, receiveMessageOnPort, Worker, type MessagePort } from 'node:worker_threads'
import type { PipelineBatch } from './pipeline-worker.js'
import type { SecurityScrubber } from './security-scrubber.js'

type Finish = (value?: string) => void
type Settings = { policy: SecurityScrubber; revision: number; metadata: NonNullable<PipelineBatch['config']>['metadata'] }
type Waiters = { callbacks: Finish[]; reserved: number }
type Group = Settings & Pick<PipelineBatch, 'events' | 'labels'> & Waiters
const inflight = new Map<number, Waiters & { timer: NodeJS.Timeout }>()
let sent: Settings | undefined
let queued: Group | undefined
let scheduled: NodeJS.Timeout | undefined
let worker: Worker | undefined
let replies: MessagePort | undefined
let sequence = 0
let retryAt = 0
let pending = 0
let reserved = 0
const MAX_GENERAL_JOBS = 1024
const MAX_SMALL_SPANS = 512
// Let adjacent requests share a message, even when they arrive on separate
// loop turns. The event limit and policy changes still force immediate send.
const COALESCE_MS = 4
let completed = 0
let local = 0

export function pipelineStats() { return { pending, completed, local } }

export function closePipelineWorker(): void {
  const current = worker
  worker = undefined
  replies?.close()
  replies = undefined
  sent = undefined
  if (current) void current.terminate().catch(() => {})
  const group = queued
  queued = undefined
  if (scheduled) clearTimeout(scheduled)
  scheduled = undefined
  if (group) finish(group)
  for (const id of inflight.keys()) settle(id)
}

function finish(batch: Waiters, results?: (string | null)[]) {
  const { callbacks } = batch
  reserved -= batch.reserved
  pending -= callbacks.length
  for (let i = 0; i < callbacks.length; i++) {
    const result = results?.[i] ?? undefined
    if (result) completed++
    else local++
    callbacks[i]!(result)
  }
  if (!pending) worker?.unref()
}

function settle(id: number, results?: (string | null)[]) {
  const batch = inflight.get(id)
  if (!batch) return
  clearTimeout(batch.timer)
  inflight.delete(id)
  finish(batch, results)
}

type Reply = { id: number; results?: (string | null)[]; bytes?: Uint8Array }

function receive({ id, results, bytes }: Reply): void {
  if (!bytes) return settle(id, results)
  const batch = inflight.get(id)
  if (!batch) return
  const lines = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8').split('\n')
  settle(id, lines.length === batch.callbacks.length ? lines.map(line => line || null) : undefined)
}

// Under continuous HTTP load a completed worker batch can sit behind an
// entire poll phase. Reclaim one ready batch before falling back to local
// scrubbing. Never wait for the worker or drain an unbounded number here.
function collectReadyBatch(): void {
  if (!replies) return
  const ready = receiveMessageOnPort(replies)
  if (ready) receive(ready.message as Reply)
}

function start(): Worker {
  const { port1, port2 } = new MessageChannel()
  let instance: Worker
  try {
    instance = new Worker(new URL('./pipeline-worker.js', import.meta.url), {
      execArgv: [], workerData: { replies: port2 }, transferList: [port2],
    })
  } catch (err) {
    port1.close()
    port2.close()
    throw err
  }
  replies = port1
  port1.on('message', receive)
  port1.unref()
  const fail = () => {
    if (instance !== worker) return
    retryAt = Date.now() + 30000
    closePipelineWorker()
  }
  instance.on('error', fail)
  instance.once('exit', fail)
  return instance
}

function send(group: Group) {
  if (queued !== group) return
  queued = undefined
  if (scheduled) clearTimeout(scheduled)
  scheduled = undefined
  const { policy, revision, metadata, events, labels, callbacks } = group
  if (policy.policyRevision !== revision) return finish(group)
  const id = ++sequence
  const timer = setTimeout(() => {
    retryAt = Date.now() + 30000
    closePipelineWorker()
  }, 5000)
  inflight.set(id, { callbacks, timer, reserved: group.reserved })
  try {
    worker ??= start()
    worker.ref()
    const config = sent?.policy === policy && sent.revision === revision && sent.metadata === metadata &&
      Object.isFrozen(metadata) ? undefined : { privacy: policy.getPrivacyConfig(), metadata }
    worker.postMessage({ id, config, events, labels } satisfies PipelineBatch)
    if (config) sent = { policy, revision, metadata }
  } catch {
    if (!worker) retryAt = Date.now() + 30000
    settle(id)
  }
}

// Leave capacity for ordinary admission and fall back locally under pressure.
// The caller retains the bounded input until the job has settled.
export function dispatchPipeline(input: { event: PipelineBatch['events'][number]; labels?: object | undefined }, metadata: Settings['metadata'],
  policy: SecurityScrubber, smallOwnedSpan = false): Promise<string | undefined> | undefined {
  if (pending >= 256 && (!queued || pending - reserved >= MAX_GENERAL_JOBS)) collectReadyBatch()
  // Standalone span bursts otherwise consume every dispatch slot before the
  // corresponding requests and trace trees arrive. Keep the original limit
  // for all general payloads, including all caller-supplied spans.
  const useReserve = smallOwnedSpan && input.event.type === 'span' && reserved < MAX_SMALL_SPANS
  if ((!useReserve && pending - reserved >= MAX_GENERAL_JOBS) || Date.now() < retryAt) {
    local++
    return
  }
  if (queued && (queued.policy !== policy || queued.revision !== policy.policyRevision ||
    queued.metadata !== metadata)) send(queued)
  if (!queued) {
    const group: Group = { policy, revision: policy.policyRevision, metadata, events: [], labels: [], callbacks: [], reserved: 0 }
    queued = group
    scheduled = setTimeout(() => send(group), COALESCE_MS)
  }
  const group = queued
  pending++
  if (useReserve) {
    reserved++
    group.reserved++
  }
  return new Promise<string | undefined>(resolve => {
    group.events.push(input.event)
    group.labels.push(input.labels)
    group.callbacks.push(resolve)
    if (group.events.length === 64) send(group)
  })
}
