import type { SDKEvent } from '../types/event.js';
import type { SecurityScrubber } from '../processors/security-scrubber.js';
export type WireFragment = string | Uint8Array;
export declare function receiveWorkerEvent(source: SDKEvent, policy: SecurityScrubber, json: WireFragment): SDKEvent;
export declare function packForQueue(event: SDKEvent): SDKEvent;
export declare function packedBytes(event: SDKEvent): number;
export declare function snapshotEventForExit(event: SDKEvent): SDKEvent;
export declare function restoreEvent(event: SDKEvent): SDKEvent;
export declare function rememberScrubbed(event: SDKEvent, policy: SecurityScrubber): void;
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
