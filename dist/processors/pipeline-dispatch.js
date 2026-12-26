import { MessageChannel, receiveMessageOnPort, Worker } from 'node:worker_threads';
const inflight = new Map();
let sent;
let queued;
let scheduled;
let worker;
let replies;
let sequence = 0;
let retryAt = 0;
let pending = 0;
let reserved = 0;
const MAX_GENERAL_JOBS = 1024;
const MAX_SMALL_SPANS = 512;
// Let adjacent requests share a message, even when they arrive on separate
// loop turns. The event limit and policy changes still force immediate send.
const COALESCE_MS = 4;
const IDLE_WORKER_TTL_MS = 30_000;
let idleTimer;
let completed = 0;
let local = 0;
export function pipelineStats() { return { pending, completed, local }; }
/** @internal Diagnostic access for the local benchmark harness. */
export function getPipelineWorkerForDiagnostics() { return worker; }
export function closePipelineWorker(preserveBackoff = false) {
    if (!preserveBackoff)
        retryAt = 0;
    clearIdleTimer();
    const current = worker;
    worker = undefined;
    replies?.close();
    replies = undefined;
    sent = undefined;
    if (current)
        void current.terminate().catch(() => { });
    const group = queued;
    queued = undefined;
    if (scheduled)
        clearTimeout(scheduled);
    scheduled = undefined;
    if (group)
        finish(group);
    for (const id of inflight.keys())
        settle(id);
}
function finish(batch, results) {
    const { callbacks } = batch;
    reserved -= batch.reserved;
    pending -= callbacks.length;
    for (let i = 0; i < callbacks.length; i++) {
        const result = results?.[i] ?? undefined;
        if (result)
            completed++;
        else
            local++;
        callbacks[i](result);
    }
    if (!pending)
        releaseIdleWorker();
}
function clearIdleTimer() {
    if (idleTimer)
        clearTimeout(idleTimer);
    idleTimer = undefined;
}
function releaseIdleWorker() {
    const idleWorker = worker;
    if (!idleWorker || idleTimer)
        return;
    idleWorker.unref();
    idleTimer = setTimeout(() => {
        idleTimer = undefined;
        if (worker === idleWorker && pending === 0)
            closePipelineWorker();
    }, IDLE_WORKER_TTL_MS);
    idleTimer.unref();
}
function settle(id, results) {
    const batch = inflight.get(id);
    if (!batch)
        return;
    clearTimeout(batch.timer);
    inflight.delete(id);
    finish(batch, results);
}
function receive({ id, results, bytes }) {
    if (!bytes)
        return settle(id, results);
    const batch = inflight.get(id);
    if (!batch)
        return;
    // JSON strings cannot contain an unescaped LF. Split on the wire bytes
    // and keep each record independent so one slow route cannot pin a whole
    // worker reply. Avoid decoding and re-encoding every successful event.
    const lines = [];
    let start = 0;
    for (let i = 0; i < batch.callbacks.length; i++) {
        const next = bytes.indexOf(10, start);
        if ((next === -1) !== (i === batch.callbacks.length - 1))
            return settle(id);
        const end = next === -1 ? bytes.length : next;
        lines.push(end === start ? null : bytes.slice(start, end));
        start = end + 1;
    }
    settle(id, lines);
}
// Under continuous HTTP load a completed worker batch can sit behind an
// entire poll phase. Reclaim one ready batch before falling back to local
// scrubbing. Never wait for the worker or drain an unbounded number here.
function collectReadyBatch() {
    if (!replies)
        return;
    const ready = receiveMessageOnPort(replies);
    if (ready)
        receive(ready.message);
}
function start() {
    const { port1, port2 } = new MessageChannel();
    let instance;
    try {
        instance = new Worker(new URL('./pipeline-worker.js', import.meta.url), {
            execArgv: [], workerData: { replies: port2 }, transferList: [port2],
        });
    }
    catch (err) {
        port1.close();
        port2.close();
        throw err;
    }
    replies = port1;
    port1.on('message', receive);
    port1.unref();
    const fail = () => {
        if (instance !== worker)
            return;
        retryAt = Date.now() + 30000;
        closePipelineWorker(true);
    };
    instance.on('error', fail);
    instance.once('exit', fail);
    return instance;
}
// Overlap module loading and privacy compilation with SDK activation. Never
// hold init open, reserve a dispatch slot, or send application data here.
// Real batches still validate configuration identity and revision.
export function warmPipelineWorker(policy, metadata) {
    if (worker || Date.now() < retryAt)
        return;
    try {
        worker = start();
        releaseIdleWorker();
        worker.postMessage({
            id: 0, config: { privacy: policy.getPrivacyConfig(), metadata }, events: [],
        });
        if (Object.isFrozen(metadata))
            sent = { policy, revision: policy.policyRevision, metadata };
    }
    catch {
        // Keep the normal lazy start and local fallback available.
        closePipelineWorker();
    }
}
function send(group) {
    if (queued !== group)
        return;
    queued = undefined;
    if (scheduled)
        clearTimeout(scheduled);
    scheduled = undefined;
    const { policy, revision, metadata, envelopeResource, events, labels, sharedLabel, callbacks } = group;
    if (policy.policyRevision !== revision)
        return finish(group);
    const id = ++sequence;
    const timer = setTimeout(() => {
        retryAt = Date.now() + 30000;
        closePipelineWorker(true);
    }, 5000);
    inflight.set(id, { callbacks, timer, reserved: group.reserved });
    try {
        worker ??= start();
        worker.ref();
        const config = sent?.policy === policy && sent.revision === revision && sent.metadata === metadata &&
            sent.envelopeResource === envelopeResource && Object.isFrozen(metadata)
            ? undefined
            : { privacy: policy.getPrivacyConfig(), metadata, ...(envelopeResource ? { envelopeResource } : {}) };
        const message = labels
            ? { id, config, events, labels }
            : sharedLabel
                ? { id, config, events, sharedLabel }
                : { id, config, events };
        worker.postMessage(message);
        if (config)
            sent = { policy, revision, metadata, envelopeResource };
    }
    catch {
        if (!worker)
            retryAt = Date.now() + 30000;
        settle(id);
    }
}
// Leave capacity for ordinary admission and fall back locally under pressure.
// The caller retains the bounded input until the job has settled.
export function dispatchWire(input, metadata, policy, smallOwnedSpan = false, envelopeResource) {
    if (pending >= 256 && (!queued || pending - reserved >= MAX_GENERAL_JOBS))
        collectReadyBatch();
    // Standalone span bursts otherwise consume every dispatch slot before the
    // corresponding requests and trace trees arrive. Keep the original limit
    // for all general payloads, including all caller-supplied spans.
    const useReserve = smallOwnedSpan && input.event.type === 'span' && reserved < MAX_SMALL_SPANS;
    if ((!useReserve && pending - reserved >= MAX_GENERAL_JOBS) || Date.now() < retryAt) {
        local++;
        return;
    }
    if (queued && (queued.policy !== policy || queued.revision !== policy.policyRevision ||
        queued.metadata !== metadata || queued.envelopeResource !== envelopeResource))
        send(queued);
    if (!queued) {
        const group = { policy, revision: policy.policyRevision, metadata, envelopeResource, events: [], labels: undefined, sharedLabel: undefined, hasLabels: false, callbacks: [], reserved: 0 };
        queued = group;
        scheduled = setTimeout(() => send(group), COALESCE_MS);
    }
    const group = queued;
    clearIdleTimer();
    pending++;
    if (useReserve) {
        reserved++;
        group.reserved++;
    }
    return new Promise(resolve => {
        const count = group.events.length;
        group.events.push(input.event);
        const label = input.labels;
        if (group.labels) {
            group.labels.push(label);
        }
        else if (count === 0) {
            if (label !== undefined) {
                group.hasLabels = true;
                group.sharedLabel = label;
            }
        }
        else if (label !== group.sharedLabel || (label !== undefined) !== group.hasLabels) {
            const mixed = new Array(count);
            if (group.hasLabels)
                mixed.fill(group.sharedLabel);
            mixed.push(label);
            group.labels = mixed;
            group.sharedLabel = undefined;
        }
        group.callbacks.push(resolve);
        if (group.events.length === 64)
            send(group);
    });
}
export function dispatchPipeline(...args) {
    return dispatchWire(...args)?.then(value => value instanceof Uint8Array ? Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('utf8') : value);
}
