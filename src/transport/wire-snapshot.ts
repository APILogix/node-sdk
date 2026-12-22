import type { SDKEvent } from '../types/event.js'
import type { SecurityScrubber } from '../processors/security-scrubber.js'

// Only the private worker channel supplies byte fragments. Queue observers
// receive the reconstructed event, never the backing store.
export type WireFragment = string | Uint8Array
const snapshots = new WeakMap<SDKEvent, { policy: SecurityScrubber; revision: number; json: WireFragment }>()
const packed = new WeakSet<SDKEvent>()
const MAX_SNAPSHOT_CHARS = 16_384

// The caller has validated the worker's policy and client generation. Only
// route identity is needed until a retry, inspection or policy refresh.
function asText(value: WireFragment): string {
  return typeof value === 'string' ? value : Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('utf8')
}

export function receiveWorkerEvent(source: SDKEvent, policy: SecurityScrubber, json: WireFragment): SDKEvent {
  if (typeof json !== 'string' && json.length > MAX_SNAPSHOT_CHARS) json = asText(json)
  if (!source.eventId || json.length > MAX_SNAPSHOT_CHARS ||
      (source.type !== 'request' && source.type !== 'span' && source.type !== 'trace')) {
    return JSON.parse(asText(json)) as SDKEvent
  }
  const record = { type: source.type, eventId: source.eventId } as SDKEvent
  snapshots.set(record, { policy, revision: policy.policyRevision, json })
  packed.add(record)
  return record
}

// Only canonical events already serialized by the private scrubbed path
// qualify. The ring retains one representation, with just enough identity
// for route accounting, retries and ACKs. No user-defined flags are trusted.
export function packForQueue(event: SDKEvent): SDKEvent {
  const snapshot = snapshots.get(event)
  if (!snapshot || !event.eventId || packed.has(event)) return event
  const record = { type: event.type, eventId: event.eventId } as SDKEvent
  snapshots.set(record, snapshot)
  packed.add(record)
  return record
}

export function packedBytes(event: SDKEvent): number {
  return packed.has(event) ? 256 + snapshotBytes(event) + 2 * (event.eventId?.length ?? 0) : 0
}

export function snapshotEventForExit(event: SDKEvent): SDKEvent {
  return packed.has(event) ? JSON.parse(asText(snapshots.get(event)!.json)) as SDKEvent : event
}

// Rebuild in place to preserve WeakSet identity across interrupted sends,
// failed persistence, cancellation and retries. Data is SDK-generated JSON.
export function restoreEvent(event: SDKEvent): SDKEvent {
  if (packed.has(event)) {
    const value = JSON.parse(asText(snapshots.get(event)!.json))
    for (const key of Object.keys(value)) {
      if (key !== '__proto__' && key !== 'constructor' && key !== 'prototype') {
        ;(event as unknown as Record<string, unknown>)[key] = value[key]
      }
    }
    packed.delete(event)
  }
  return event
}

export function rememberScrubbed(event: SDKEvent, policy: SecurityScrubber): void {
  if (event.type !== 'request' && event.type !== 'trace' && event.type !== 'span') return
  try {
    const json = JSON.stringify(event)
    if (json && json.length <= MAX_SNAPSHOT_CHARS) snapshots.set(event, { policy, revision: policy.policyRevision, json })
  } catch { /* Non-JSON data uses the regular bounded serializer. */ }
}

export function snapshotBytes(event: SDKEvent): number {
  const json = snapshots.get(event)?.json
  return typeof json === 'string' ? json.length * 2 : json?.byteLength ?? 0
}

export function snapshotJsonLength(event: SDKEvent): number {
  return snapshots.get(event)?.json.length ?? 0
}

export interface WireParts {
  parts: WireFragment[]
  envelope: string
  chars: number
}

export function prepareScrubbedBatch(events: readonly SDKEvent[], policy: SecurityScrubber, route: string, resource: object): WireParts | undefined {
  const parts: WireFragment[] = []
  let chars = 0
  for (const event of events) {
    const snapshot = snapshots.get(event)
    if (!snapshot || snapshot.policy !== policy || snapshot.revision !== policy.policyRevision) return
    parts.push(snapshot.json)
    chars += snapshot.json.length
  }
  const envelope = JSON.stringify({ route, timestamp: Date.now(), resource })
  return { parts, envelope, chars }
}

export function assembleWire({ parts, envelope }: WireParts): string {
  return '{"events":[' + parts.map(asText).join(',') + '],' + envelope.slice(1)
}

// Encode each already-scrubbed JSON fragment directly into the outgoing
// buffer. Joining first creates a second batch-sized string and may widen
// the entire batch for a single Unicode field.
export function encodeWire(batch: WireParts): Buffer {
  const { parts, envelope } = batch
  if (parts.length < 2 || batch.chars < 8192) return Buffer.from(assembleWire(batch))
  const start = '{"events":['
  const end = '],' + envelope.slice(1)
  let size = start.length + parts.length - 1 + Buffer.byteLength(end)
  for (const part of parts) size += Buffer.byteLength(part)
  const bytes = Buffer.allocUnsafe(size)
  let offset = bytes.write(start)
  for (let i = 0; i < parts.length; i++) {
    if (i) bytes[offset++] = 44 // comma
    const part = parts[i]!
    if (typeof part === 'string') offset += bytes.write(part, offset)
    else {
      bytes.set(part, offset)
      offset += part.length
    }
  }
  offset += bytes.write(end, offset)
  if (offset !== size) throw new Error('Incomplete batch encoding')
  return bytes
}

export function encodeScrubbedBatch(events: readonly SDKEvent[], policy: SecurityScrubber, route: string, resource: object): Buffer | undefined {
  const prepared = prepareScrubbedBatch(events, policy, route, resource)
  return prepared && encodeWire(prepared)
}
