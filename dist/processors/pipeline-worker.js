import { parentPort, workerData } from 'node:worker_threads';
import { normalizeEvent } from './normalizer.js';
import { SecurityScrubber } from './security-scrubber.js';
import { compactEventForWire } from '../transport/wire-snapshot.js';
// Messages on one port are FIFO. A replacement worker always receives
// configuration in its first batch. Never share a scrubber across revisions.
let current;
const encoder = new TextEncoder();
const replies = workerData?.replies ?? parentPort;
parentPort?.on('message', ({ id, config, events, labels, sharedLabel }) => {
    if (config) {
        current = {
            policy: SecurityScrubber.createIsolated(config.privacy),
            metadata: config.metadata,
            envelopeResource: config.envelopeResource,
        };
    }
    if (!current)
        throw new Error('Missing pipeline worker configuration');
    const { policy, metadata, envelopeResource } = current;
    const results = events.map((event, index) => {
        try {
            const clean = policy.scrub(normalizeEvent(event, metadata));
            const resource = sharedLabel ?? labels?.[index];
            if (resource)
                Object.assign(clean, { resource });
            return JSON.stringify(envelopeResource ? compactEventForWire(clean, envelopeResource, metadata) : clean);
        }
        catch {
            return null;
        }
    });
    // Avoid copying large serialized replies through the structured cloner.
    // JSON escapes literal newlines. An empty line denotes local fallback.
    let length = 0;
    for (const result of results)
        length += result?.length ?? 0;
    if (length >= 65536) {
        const bytes = encoder.encode(results.join('\n'));
        replies.postMessage({ id, bytes }, [bytes.buffer]);
    }
    else {
        replies.postMessage({ id, results });
    }
});
