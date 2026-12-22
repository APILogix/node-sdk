// Private provenance, never a flag on caller-controlled events. The cached
// string is immutable even if a queue observer later changes the event.
const snapshots = new WeakMap();
const packed = new WeakSet();
const MAX_SNAPSHOT_CHARS = 16_384;
// The caller has validated the worker's policy and client generation. Only
// route identity is needed until a retry, inspection or policy refresh.
export function receiveWorkerEvent(source, policy, json) {
    if (!source.eventId || json.length > MAX_SNAPSHOT_CHARS ||
        (source.type !== 'request' && source.type !== 'span' && source.type !== 'trace')) {
        return JSON.parse(json);
    }
    const record = { type: source.type, eventId: source.eventId };
    snapshots.set(record, { policy, revision: policy.policyRevision, json });
    packed.add(record);
    return record;
}
// Only canonical events already serialized by the private scrubbed path
// qualify. The ring retains one representation, with just enough identity
// for route accounting, retries and ACKs. No user-defined flags are trusted.
export function packForQueue(event) {
    const snapshot = snapshots.get(event);
    if (!snapshot || !event.eventId || packed.has(event))
        return event;
    const record = { type: event.type, eventId: event.eventId };
    snapshots.set(record, snapshot);
    packed.add(record);
    return record;
}
export function packedBytes(event) {
    return packed.has(event) ? 256 + snapshotBytes(event) + 2 * (event.eventId?.length ?? 0) : 0;
}
export function snapshotEventForExit(event) {
    return packed.has(event) ? JSON.parse(snapshots.get(event).json) : event;
}
// Rebuild in place to preserve WeakSet identity across interrupted sends,
// failed persistence, cancellation and retries. Data is SDK-generated JSON.
export function restoreEvent(event) {
    if (packed.has(event)) {
        const value = JSON.parse(snapshots.get(event).json);
        for (const key of Object.keys(value)) {
            if (key !== '__proto__' && key !== 'constructor' && key !== 'prototype') {
                ;
                event[key] = value[key];
            }
        }
        packed.delete(event);
    }
    return event;
}
export function rememberScrubbed(event, policy) {
    if (event.type !== 'request' && event.type !== 'trace' && event.type !== 'span')
        return;
    try {
        const json = JSON.stringify(event);
        if (json && json.length <= MAX_SNAPSHOT_CHARS)
            snapshots.set(event, { policy, revision: policy.policyRevision, json });
    }
    catch { /* Non-JSON data uses the regular bounded serializer. */ }
}
export function snapshotBytes(event) {
    return (snapshots.get(event)?.json.length ?? 0) * 2;
}
export function snapshotJsonLength(event) {
    return snapshots.get(event)?.json.length ?? 0;
}
export function prepareScrubbedBatch(events, policy, route, resource) {
    const parts = [];
    let chars = 0;
    for (const event of events) {
        const snapshot = snapshots.get(event);
        if (!snapshot || snapshot.policy !== policy || snapshot.revision !== policy.policyRevision)
            return;
        parts.push(snapshot.json);
        chars += snapshot.json.length;
    }
    const envelope = JSON.stringify({ route, timestamp: Date.now(), resource });
    return { parts, envelope, chars };
}
export function assembleWire({ parts, envelope }) {
    return '{"events":[' + parts.join(',') + '],' + envelope.slice(1);
}
export function encodeScrubbedBatch(events, policy, route, resource) {
    const prepared = prepareScrubbedBatch(events, policy, route, resource);
    return prepared && Buffer.from(assembleWire(prepared));
}
