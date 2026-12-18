import { createRequire } from 'node:module';
export class Semaphore {
    capacity;
    available;
    disposed = false;
    waiters = new Set();
    cancelWaiters = new Set();
    constructor(capacity) {
        this.capacity = capacity;
        this.available = capacity;
    }
    async acquire(timeoutMs) {
        if (this.disposed)
            return false;
        if (this.available > 0) {
            this.available--;
            return true;
        }
        if (timeoutMs <= 0)
            return false;
        return new Promise(resolve => {
            let settled = false;
            const cleanup = () => {
                clearTimeout(timer);
                this.waiters.delete(wake);
                this.cancelWaiters.delete(cancel);
            };
            const wake = () => {
                if (settled)
                    return;
                settled = true;
                cleanup();
                resolve(!this.disposed);
            };
            const cancel = () => {
                if (settled)
                    return;
                settled = true;
                cleanup();
                resolve(false);
            };
            const timer = setTimeout(cancel, timeoutMs);
            timer.unref?.();
            this.waiters.add(wake);
            this.cancelWaiters.add(cancel);
        });
    }
    release() {
        const first = this.waiters.values().next();
        if (!first.done) {
            this.waiters.delete(first.value);
            first.value();
            return;
        }
        this.available = Math.min(this.capacity, this.available + 1);
    }
    dispose() {
        this.disposed = true;
        for (const cancel of [...this.cancelWaiters])
            cancel();
        this.waiters.clear();
        this.cancelWaiters.clear();
    }
    inUse() {
        return this.capacity - this.available;
    }
}
export class ConnectionManager {
    options;
    globalSemaphore;
    routeSemaphores;
    routeInUse = {
        errors: 0,
        events: 0,
        traces: 0,
        spans: 0,
        metrics: 0,
        logs: 0,
        profiles: 0,
        crons: 0,
        requests: 0,
    };
    totalInUse = 0;
    dispatchers = new Map();
    closingDispatchers = new Map();
    destroyed = false;
    constructor(options) {
        this.options = options;
        this.globalSemaphore = new Semaphore(options.maxTotalConnections);
        this.routeSemaphores = new Map(Object.entries(options.maxConnectionsPerRoute)
            .map(([route, limit]) => [route, new Semaphore(limit)]));
    }
    async acquire(route) {
        if (this.destroyed)
            return null;
        const routeSemaphore = this.routeSemaphores.get(route);
        if (!routeSemaphore)
            return null;
        const deadline = Date.now() + this.options.connectionTimeoutMs;
        const routeAcquired = await routeSemaphore.acquire(this.options.connectionTimeoutMs);
        if (!routeAcquired)
            return null;
        const remainingMs = Math.max(0, deadline - Date.now());
        const globalAcquired = await this.globalSemaphore.acquire(remainingMs);
        if (!globalAcquired) {
            routeSemaphore.release();
            return null;
        }
        if (this.destroyed) {
            routeSemaphore.release();
            this.globalSemaphore.release();
            return null;
        }
        this.routeInUse[route]++;
        this.totalInUse++;
        let released = false;
        return {
            route,
            acquiredAt: Date.now(),
            release: (_healthy = true) => {
                if (released)
                    return;
                released = true;
                this.routeInUse[route] = Math.max(0, this.routeInUse[route] - 1);
                this.totalInUse = Math.max(0, this.totalInUse - 1);
                routeSemaphore.release();
                this.globalSemaphore.release();
            },
        };
    }
    /** Lazily construct the real HTTP pool only when an outbound batch needs it. */
    getDispatcher(route) {
        if (this.destroyed)
            return undefined;
        const now = Date.now();
        const previous = this.dispatchers.get(route);
        if (previous && now - previous.createdAt < this.options.connectionTTLMs)
            return previous.dispatcher;
        let undiciMod;
        try {
            undiciMod = createRequire(import.meta.url)('undici');
        }
        catch {
            return undefined;
        }
        const { Agent, Pool } = undiciMod;
        // Agent.close() may detach its origin pools while waiting for their active
        // requests. Keep the public pool objects so a later deadline can still abort
        // both current and TTL-retired requests through Pool.destroy().
        const pools = new Set();
        const dispatcher = new Agent({
            factory(origin, poolOptions) {
                const pool = new Pool(origin, poolOptions);
                pools.add(pool);
                return pool;
            },
            connections: Math.max(1, this.options.maxConnectionsPerRoute[route]),
            connectTimeout: this.options.connectionTimeoutMs,
            headersTimeout: this.options.socketTimeoutMs,
            bodyTimeout: this.options.socketTimeoutMs,
            keepAliveTimeout: this.options.idleConnectionTimeoutMs,
            keepAliveMaxTimeout: this.options.idleConnectionTimeoutMs,
            keepAliveTimeoutThreshold: 0,
        });
        this.dispatchers.set(route, { dispatcher, createdAt: now, pools });
        // Expired pools accept no more work; already-dispatched requests can finish.
        if (previous)
            this.closeDispatcher(previous);
        return dispatcher;
    }
    /** Stop the pools after the transport has drained its in-flight sends. */
    async shutdown(timeoutMs = 4000) {
        this.destroyed = true;
        this.globalSemaphore.dispose();
        for (const sem of this.routeSemaphores.values())
            sem.dispose();
        for (const managed of this.dispatchers.values())
            this.closeDispatcher(managed);
        this.dispatchers.clear();
        if (this.closingDispatchers.size === 0)
            return;
        let timer;
        try {
            const complete = await Promise.race([
                Promise.all([...this.closingDispatchers.keys()]).then(() => true),
                new Promise(resolve => { timer = setTimeout(() => resolve(false), Math.max(0, timeoutMs)); }),
            ]);
            if (!complete) {
                const error = new Error('Transport connection shutdown deadline reached');
                for (const managed of this.closingDispatchers.values()) {
                    for (const pool of managed.pools)
                        void pool.destroy(error).catch(() => undefined);
                    void managed.dispatcher.destroy(error).catch(() => undefined);
                }
            }
        }
        finally {
            if (timer)
                clearTimeout(timer);
        }
    }
    closeDispatcher(managed) {
        const operation = managed.dispatcher.close().catch(() => undefined);
        this.closingDispatchers.set(operation, managed);
        void operation.finally(() => {
            managed.pools.clear();
            this.closingDispatchers.delete(operation);
        });
    }
    getStats() {
        return {
            maxTotalConnections: this.options.maxTotalConnections,
            totalInUse: this.totalInUse,
            routeInUse: { ...this.routeInUse },
            routeLimits: { ...this.options.maxConnectionsPerRoute },
        };
    }
    stats() {
        return this.getStats();
    }
    getMaxForRoute(route) {
        return this.options.maxConnectionsPerRoute[route];
    }
    maxForRoute(route) {
        return this.getMaxForRoute(route);
    }
}
