import http from 'node:http';
import https from 'node:https';
import type { EnterpriseRoute } from './route-registry.js';
import type { Dispatcher } from 'undici';
export declare function loadTransportClient(): typeof import('undici') | undefined;
export interface ConnectionManagerOptions {
    readonly maxTotalConnections: number;
    readonly maxConnectionsPerRoute: Readonly<Record<EnterpriseRoute, number>>;
    readonly connectionTimeoutMs: number;
    readonly socketTimeoutMs: number;
    readonly connectionTTLMs: number;
    readonly idleConnectionTimeoutMs: number;
}
export interface ConnectionLease {
    readonly route: EnterpriseRoute;
    readonly acquiredAt: number;
    release(healthy?: boolean): void;
}
export interface ConnectionPoolStats {
    readonly maxTotalConnections: number;
    readonly totalInUse: number;
    readonly routeInUse: Readonly<Record<EnterpriseRoute, number>>;
    readonly routeLimits: Readonly<Record<EnterpriseRoute, number>>;
}
export declare class Semaphore {
    private readonly capacity;
    private available;
    private disposed;
    private readonly waiters;
    private readonly cancelWaiters;
    constructor(capacity: number);
    acquire(timeoutMs: number): Promise<boolean>;
    release(): void;
    dispose(): void;
    inUse(): number;
}
export declare class ConnectionManager {
    private readonly options;
    private readonly globalSemaphore;
    private readonly routeSemaphores;
    private readonly routeInUse;
    private totalInUse;
    private readonly dispatchers;
    private readonly closingDispatchers;
    private nodeHttpAgent;
    private nodeHttpsAgent;
    private destroyed;
    constructor(options: ConnectionManagerOptions);
    acquire(route: EnterpriseRoute): Promise<ConnectionLease | null>;
    /** Lazily construct the real HTTP pool only when an outbound batch needs it. */
    getDispatcher(route: EnterpriseRoute): Dispatcher | undefined;
    /** Lazily construct dedicated node:http / node:https agents (never mutates globalAgent). */
    getNodeAgents(): {
        http: http.Agent;
        https: https.Agent;
    } | undefined;
    /** Stop the pools after the transport has drained its in-flight sends. */
    shutdown(timeoutMs?: number): Promise<void>;
    private closeDispatcher;
    getStats(): ConnectionPoolStats;
    stats(): ConnectionPoolStats;
    getMaxForRoute(route: EnterpriseRoute): number;
    maxForRoute(route: EnterpriseRoute): number;
}
