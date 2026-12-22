import { Worker } from 'node:worker_threads';
const inflight = new Map();
let sent;
let queued;
let scheduled;
let worker;
let sequence = 0;
let retryAt = 0;
let pending = 0;
let reserved = 0;
const MAX_GENERAL_JOBS = 1024;
const MAX_SMALL_SPANS = 512;
let completed = 0;
let local = 0;
let __diagReqSeq = 0;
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
}
export function closePipelineWorker() {
    const current = worker;
    worker = undefined;
    sent = undefined;
    if (current)
        void current.terminate().catch(() => { });
    const group = queued;
    queued = undefined;
    if (scheduled)
        clearImmediate(scheduled);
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
        worker?.unref();
}
function settle(id, results) {
    const batch = inflight.get(id);
    if (!batch)
        return;
    clearTimeout(batch.timer);
    inflight.delete(id);
    finish(batch, results);
}
function start() {
    const instance = new Worker(new URL('./pipeline-worker.js', import.meta.url), { execArgv: [] });
    const fail = () => {
        if (instance !== worker)
            return;
        retryAt = Date.now() + 30000;
        closePipelineWorker();
    };
    instance.on('error', fail);
    instance.once('exit', fail);
    instance.on('message', (msg) => {
        if (msg && msg.__diagStatsReply) {
            const fn = __diagWaiters.get(msg.reqId);
            if (fn) { __diagWaiters.delete(msg.reqId); fn(msg); }
            return;
        }
        settle(msg.id, msg.results);
    });
    return instance;
}
function send(group) {
    if (queued !== group)
        return;
    queued = undefined;
    if (scheduled)
        clearImmediate(scheduled);
    scheduled = undefined;
    const { policy, revision, metadata, events, labels, callbacks } = group;
    if (policy.policyRevision !== revision)
        return finish(group);
    const id = ++sequence;
    const timer = setTimeout(() => {
        retryAt = Date.now() + 30000;
        closePipelineWorker();
    }, 5000);
    inflight.set(id, { callbacks, timer, reserved: group.reserved });
    try {
        worker ??= start();
        worker.ref();
        const config = sent?.policy === policy && sent.revision === revision && sent.metadata === metadata &&
            Object.isFrozen(metadata) ? undefined : { privacy: policy.getPrivacyConfig(), metadata };
        worker.postMessage({ id, config, events, labels });
        if (config)
            sent = { policy, revision, metadata };
    }
    catch {
        if (!worker)
            retryAt = Date.now() + 30000;
        settle(id);
    }
}
// Leave capacity for ordinary admission and fall back locally under pressure.
// The caller retains the bounded input until the job has settled.
export function dispatchPipeline(input, metadata, policy, smallOwnedSpan = false) {
    // Standalone span bursts otherwise consume every dispatch slot before the
    // corresponding requests and trace trees arrive. Keep the original limit
    // for all general payloads, including all caller-supplied spans.
    const useReserve = smallOwnedSpan && input.event.type === 'span' && reserved < MAX_SMALL_SPANS;
    if ((!useReserve && pending - reserved >= MAX_GENERAL_JOBS) || Date.now() < retryAt) {
        local++;
        return;
    }
    if (queued && (queued.policy !== policy || queued.revision !== policy.policyRevision ||
        queued.metadata !== metadata))
        send(queued);
    if (!queued) {
        const group = { policy, revision: policy.policyRevision, metadata, events: [], labels: [], callbacks: [], reserved: 0 };
        queued = group;
        scheduled = setImmediate(() => send(group));
    }
    const group = queued;
    pending++;
    if (useReserve) {
        reserved++;
        group.reserved++;
    }
    return new Promise(resolve => {
        group.events.push(input.event);
        group.labels.push(input.labels);
        group.callbacks.push(resolve);
        if (group.events.length === 64)
            send(group);
    });
}
