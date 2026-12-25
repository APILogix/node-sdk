import type { SDKEvent } from '../types/event.js';
import type { EnterpriseRoute } from './route-registry.js';
import { SharedBufferBudget } from '../utils/buffer-budget.js';
export type QueuePriority = 'high' | 'normal' | 'low';
export type QueueDropReason = 'queue_full' | 'event_too_large' | 'serialization_failed' | 'transport_disabled' | 'route_unavailable' | 'route_unconfigured';
export type QueueOverflowStrategy = 'drop_oldest' | 'drop_newest';
export interface QueueDropInfo {
    readonly route: EnterpriseRoute;
    readonly reason: QueueDropReason;
    readonly count: number;
    readonly eventType?: string | undefined;
    readonly eventId?: string | undefined;
    readonly critical?: boolean | undefined;
}
export interface TransportEventQueueOptions {
    readonly route: EnterpriseRoute;
    readonly maxSize: number;
    /** Slots unavailable to ordinary telemetry and reserved for critical events. */
    readonly criticalReserve: number;
    readonly priority: QueuePriority;
    readonly onDrop?: (info: QueueDropInfo) => void;
    readonly overflowStrategy: QueueOverflowStrategy;
    /** Shared byte budget enforcing limits.maxMemoryMb across all queues and buffers. */
    readonly budget?: SharedBufferBudget | undefined;
}
export declare const MAX_BUFFERED_BYTES_PER_ROUTE: number;
/** Bounded O(1) dual-ring queue with backend-controlled critical capacity. */
export declare class TransportEventQueue {
    snapshot(): SDKEvent[];
    readonly route: EnterpriseRoute;
    readonly maxSize: number;
    readonly priority: QueuePriority;
    private readonly overflowStrategy;
    private readonly criticalReserve;
    private readonly capacity;
    private readonly criticalRing;
    private readonly ordinaryRing;
    private nextTailSeq;
    private nextHeadSeq;
    private bufferedBytes;
    private bufferedWireBytes;
    private highWaterMark;
    private readonly onDrop;
    private readonly budget;
    private readonly evictionRank;
    private readonly unregisterBudget;
    private dropped;
    constructor(options: TransportEventQueueOptions);
    private addBytes;
    private removeBytes;
    private reclaimOrdinary;
    detachBudget(): void;
    enqueue(event: SDKEvent): boolean;
    /** Internal wire path. Use drain() when returning events to other consumers. */
    drainForSend(maxEvents: number): SDKEvent[];
    /** Internal wire path capped by both event count and estimated buffered bytes. */
    drainForSendByBytes(maxEvents: number, maxBytes: number): SDKEvent[];
    getBufferedBytes(): number;
    getBufferedWireBytes(): number;
    hasCritical(): boolean;
    getHighWaterMark(): number;
    drain(maxEvents: number, forSend?: boolean): SDKEvent[];
    /**
     * Requeue failed events at the front while preserving critical reserve.
     * Strict O(k) time with zero full-buffer allocations or array shifts.
     */
    requeueFront(events: readonly SDKEvent[]): void;
    private notifyDrop;
    getSize(): number;
    size(): number;
    isEmpty(): boolean;
    clear(): void;
    droppedCount(): number;
}
export declare function routeEvictionRank(route: EnterpriseRoute): number;
export declare function estimateWireBytes(event: SDKEvent): number;
/** Conservative, traversal-bounded estimate used only for retained queue memory. */
export declare function estimateEventBytes(event: SDKEvent): number;
