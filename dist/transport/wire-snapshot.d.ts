import type { EventMetadata, SDKEvent } from '../types/event.js';
import type { SecurityScrubber } from '../processors/security-scrubber.js';
export type WireFragment = string | Uint8Array;
export declare function receiveWorkerEvent(source: SDKEvent, policy: SecurityScrubber, json: WireFragment): SDKEvent;
export declare function packForQueue(event: SDKEvent): SDKEvent;
export declare function packedBytes(event: SDKEvent): number;
export declare function snapshotEventForExit(event: SDKEvent): SDKEvent;
export declare function restoreEvent(event: SDKEvent): SDKEvent;
export declare function canCompactEnvelope(envelopeResource?: Readonly<Record<string, unknown>>): boolean;
/**
 * Strip per-event `metadata` and `resource` fields that are already carried
 * losslessly by the batch envelope `resource`, keeping true per-event overrides.
 * Never mutates the input event object.
 */
export declare function compactEventForWire<T>(event: T, envelopeResource?: Readonly<Record<string, unknown>>, canonicalMetadata?: Readonly<EventMetadata>): T;
export declare function rememberScrubbed(event: SDKEvent, policy: SecurityScrubber, envelopeResource?: Readonly<Record<string, unknown>>, canonicalMetadata?: Readonly<EventMetadata>): void;
export declare function snapshotBytes(event: SDKEvent): number;
export declare function snapshotJsonLength(event: SDKEvent): number;
export interface WireParts {
    parts: WireFragment[];
    envelope: string;
    chars: number;
}
export declare function prepareScrubbedBatch(events: readonly SDKEvent[], policy: SecurityScrubber, route: string, resource: object): WireParts | undefined;
export declare function assembleWire({ parts, envelope }: WireParts): string;
export declare function encodeWire(batch: WireParts): Buffer;
export declare function encodeScrubbedBatch(events: readonly SDKEvent[], policy: SecurityScrubber, route: string, resource: object): Buffer | undefined;
