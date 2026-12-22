import { parentPort } from 'node:worker_threads';
import { normalizeEvent } from './normalizer.js';
import { SecurityScrubber } from './security-scrubber.js';
// Messages on one port are FIFO. A replacement worker always receives
// configuration in its first batch. Never share a scrubber across revisions.
let current;
let __wElu0 = performance.eventLoopUtilization();
let __wCpu0 = typeof process.threadCpuUsage === 'function' ? process.threadCpuUsage() : null;
let __wProcessed = 0;
parentPort?.on('message', (msg) => {
    if (msg && msg.__diagStats) {
        const elu = performance.eventLoopUtilization(__wElu0);
        const cpu = __wCpu0 ? process.threadCpuUsage(__wCpu0) : null;
        parentPort.postMessage({ __diagStatsReply: true, reqId: msg.reqId, processed: __wProcessed, elu, threadCpuUs: cpu ? cpu.user + cpu.system : null });
        return;
    }
    const { id, config, events, labels } = msg;
    if (config)
        current = { policy: SecurityScrubber.createIsolated(config.privacy), metadata: config.metadata };
    if (!current)
        throw new Error('Missing pipeline worker configuration');
    const { policy, metadata } = current;
    const results = events.map((event, index) => {
        try {
            const clean = policy.scrub(normalizeEvent(event, metadata));
            const resource = labels[index];
            if (resource)
                Object.assign(clean, { resource });
            return JSON.stringify(clean);
        }
        catch {
            return null;
        }
    });
    __wProcessed += events.length;
    parentPort.postMessage({ id, results });
});
