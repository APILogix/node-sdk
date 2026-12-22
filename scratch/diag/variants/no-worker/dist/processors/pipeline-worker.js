import { parentPort } from 'node:worker_threads';
import { normalizeEvent } from './normalizer.js';
import { SecurityScrubber } from './security-scrubber.js';
// Messages on one port are FIFO. A replacement worker always receives
// configuration in its first batch. Never share a scrubber across revisions.
let current;
parentPort?.on('message', ({ id, config, events, labels }) => {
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
    parentPort.postMessage({ id, results });
});
