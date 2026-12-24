/** CPU and Heap profiling subsystem driven by the authoritative remote snapshot. */
import { PROFILING_DEFAULTS } from '../constants/internal-defaults.js';
import { runtimeModules } from '../core/runtime-modules.js';
import { getRequestContext } from '../core/context.js';
import { getLogger } from '../utils/logger.js';
import { SecurityScrubber } from '../processors/security-scrubber.js';
import { EntitlementGate } from '../core/entitlement-gate.js';
import { trace } from '@opentelemetry/api';
export class ProfilingSubsystem {
    static instance = null;
    config;
    emitter;
    metadata;
    activeProfiles = new Map();
    activeCpuProfileKey = null;
    activeHeapProfileKey = null;
    inspectorSession = null;
    inspectorAvailable = false;
    inspectorInitPromise = null;
    destroyed = false;
    // Continuous wall-clock profiling state
    continuousTimer = null;
    coolingTimer = null;
    continuousChunkStartTime = 0;
    isContinuousRunning = false;
    continuousStart = null;
    isCooling = false;
    activeTracesInChunk = new Set();
    constructor(config, emitter, metadata) {
        this.config = resolveProfilingConfig(config);
        this.emitter = emitter;
        this.metadata = metadata;
    }
    static initialize(config, emitter, metadata) {
        ProfilingSubsystem.instance?.destroy();
        ProfilingSubsystem.instance = new ProfilingSubsystem(config, emitter, metadata);
        return ProfilingSubsystem.instance;
    }
    static getInstance() {
        return ProfilingSubsystem.instance;
    }
    updateMetadata(metadata) {
        this.metadata = metadata;
    }
    async start() {
        if (this.destroyed || !this.config.enabled)
            return;
        // Defer inspector.Session().connect() until profiling actually captures or
        // continuous profiling starts, avoiding eager V8 inspector overhead when idle.
        if (this.config.continuous && this.isProfilingAllowed('cpu')) {
            if (await this.ensureInspectorSession()) {
                await this.startContinuousProfiling();
            }
        }
    }
    ensureInspectorSession() {
        if (this.destroyed || !this.config.enabled)
            return Promise.resolve(false);
        if (this.inspectorAvailable && this.inspectorSession)
            return Promise.resolve(true);
        if (this.inspectorInitPromise)
            return this.inspectorInitPromise;
        const ref = { p: null };
        const promise = (async () => {
            const logger = getLogger();
            try {
                let session = null;
                try {
                    const inspectorPromises = await import('node:inspector/promises');
                    const s = new inspectorPromises.Session();
                    s.connect();
                    session = s;
                }
                catch {
                    const inspector = await import('node:inspector');
                    const rawSession = new inspector.Session();
                    rawSession.connect();
                    session = {
                        post: (method, params) => new Promise((resolve, reject) => {
                            if (typeof params === 'object' && params !== null) {
                                rawSession.post(method, params, (err, res) => {
                                    if (err)
                                        reject(err);
                                    else
                                        resolve(res);
                                });
                            }
                            else {
                                rawSession.post(method, (err, res) => {
                                    if (err)
                                        reject(err);
                                    else
                                        resolve(res);
                                });
                            }
                        }),
                        disconnect: () => rawSession.disconnect(),
                    };
                }
                if (this.destroyed) {
                    try {
                        session.disconnect();
                    }
                    catch { }
                    return false;
                }
                this.inspectorSession = session;
                this.inspectorAvailable = true;
                logger.info('[ProfilingSubsystem] Inspector session connected');
                return true;
            }
            catch (error) {
                logger.warn('[ProfilingSubsystem] Failed to initialize inspector', { error });
                this.inspectorAvailable = false;
                return false;
            }
            finally {
                if (this.inspectorInitPromise === ref.p)
                    this.inspectorInitPromise = null;
            }
        })();
        ref.p = promise;
        this.inspectorInitPromise = promise;
        return promise;
    }
    /**
     * Starts continuous wall-clock CPU sampling driven by remote config.
     * Periodically flushes chunked profiles to the backend ingestion queue.
     */
    async startContinuousProfiling() {
        if (!this.isProfilingAllowed('cpu'))
            return false;
        if (this.isContinuousRunning)
            return true;
        if (this.continuousStart || this.activeCpuProfileKey !== null)
            return false;
        if (!this.inspectorAvailable) {
            if (!(await this.ensureInspectorSession()))
                return false;
            if (this.isContinuousRunning)
                return true;
            if (this.continuousStart || this.activeCpuProfileKey !== null)
                return false;
        }
        const session = this.inspectorSession;
        if (!session)
            return false;
        const attempt = {};
        this.continuousStart = attempt;
        const cancelled = () => this.continuousStart !== attempt || session !== this.inspectorSession || this.destroyed;
        try {
            await session.post('Profiler.enable');
            if (cancelled())
                return false;
            if (this.config.sampleIntervalMicroseconds > 0) {
                await session.post('Profiler.setSamplingInterval', { interval: this.config.sampleIntervalMicroseconds });
            }
            if (cancelled())
                return false;
            await session.post('Profiler.start');
            if (cancelled())
                return false;
            this.isContinuousRunning = true;
            this.isCooling = false;
            this.continuousChunkStartTime = Date.now();
            this.activeTracesInChunk.clear();
            this.scheduleNextContinuousChunk();
            getLogger().info('[ProfilingSubsystem] Continuous wall-clock CPU profiling started', {
                intervalMs: this.config.continuousIntervalMs,
                coolingIntervalMs: this.config.coolingIntervalMs,
                sampleRateHz: this.config.sampleRateHz,
            });
            return true;
        }
        catch (error) {
            if (cancelled())
                return false;
            getLogger().warn('[ProfilingSubsystem] Failed to start continuous CPU profiling', { error });
            this.isContinuousRunning = false;
            this.isCooling = false;
            return false;
        }
        finally {
            if (this.continuousStart === attempt)
                this.continuousStart = null;
        }
    }
    scheduleNextContinuousChunk() {
        if (this.continuousTimer)
            clearTimeout(this.continuousTimer);
        this.continuousTimer = setTimeout(() => {
            void this.flushContinuousChunk();
        }, this.config.continuousIntervalMs);
        this.continuousTimer.unref?.();
    }
    /**
     * Stops the current continuous profiling chunk, emits the profile event,
     * and restarts the next chunk after any enforced cooling interval.
     */
    async flushContinuousChunk() {
        if (!this.isContinuousRunning)
            return;
        const session = this.inspectorSession;
        if (!session)
            return;
        if (this.isCooling)
            return;
        try {
            const result = await session.post('Profiler.stop');
            if (this.destroyed || !this.isContinuousRunning)
                return;
            const endTime = Date.now();
            const chunkDuration = endTime - this.continuousChunkStartTime;
            const traceIds = Array.from(this.activeTracesInChunk);
            this.activeTracesInChunk.clear();
            this.continuousChunkStartTime = endTime;
            const restartContinuousProfiler = async () => {
                if (this.destroyed || !this.isContinuousRunning)
                    return;
                this.isCooling = false;
                this.continuousChunkStartTime = Date.now();
                try {
                    await session.post('Profiler.start');
                }
                catch (startErr) {
                    getLogger().debug('[ProfilingSubsystem] Failed to restart continuous profiler chunk', { error: startErr });
                }
                if (!this.destroyed && this.isContinuousRunning) {
                    this.scheduleNextContinuousChunk();
                }
            };
            // Enforce cooling duty cycle if configured
            if (this.config.coolingIntervalMs > 0) {
                this.isCooling = true;
                if (this.coolingTimer)
                    clearTimeout(this.coolingTimer);
                this.coolingTimer = setTimeout(() => {
                    this.coolingTimer = null;
                    void restartContinuousProfiler();
                }, this.config.coolingIntervalMs);
                this.coolingTimer.unref?.();
            }
            else {
                await restartContinuousProfiler();
            }
            if (this.destroyed)
                return;
            const scrubber = SecurityScrubber.getInstance();
            const profile = scrubber ? scrubber.scrubValue(result?.profile) : result?.profile;
            const event = {
                type: 'profile',
                profileType: 'cpu',
                startTime: endTime - chunkDuration,
                endTime,
                duration: chunkDuration,
                profile,
                timestamp: endTime,
                metadata: this.metadata,
                isContinuous: true,
                sampleRateHz: this.config.sampleRateHz,
                activeTraceIds: traceIds.length > 0 ? traceIds : undefined,
            };
            this.emitter(event);
        }
        catch (error) {
            if (isNoRecordingProfilesError(error)) {
                getLogger().debug('[ProfilingSubsystem] Continuous chunk was already stopped', { error });
                if (!this.destroyed && this.isContinuousRunning && !this.isCooling) {
                    try {
                        await session.post('Profiler.start');
                    }
                    catch { }
                    this.scheduleNextContinuousChunk();
                }
            }
            else {
                getLogger().warn('[ProfilingSubsystem] Failed to flush continuous CPU profile chunk', { error });
                if (!this.destroyed && this.isContinuousRunning && !this.isCooling) {
                    this.scheduleNextContinuousChunk();
                }
            }
        }
    }
    /**
     * Stops the continuous profiling loop and shuts down the V8 profiler.
     */
    async stopContinuousProfiling() {
        const starting = this.continuousStart !== null;
        this.continuousStart = null;
        if (this.continuousTimer) {
            clearTimeout(this.continuousTimer);
            this.continuousTimer = null;
        }
        if (this.coolingTimer) {
            clearTimeout(this.coolingTimer);
            this.coolingTimer = null;
        }
        if (!this.isContinuousRunning && !starting)
            return;
        const wasCooling = this.isCooling;
        this.isContinuousRunning = false;
        this.isCooling = false;
        const session = this.inspectorSession;
        if (session && !wasCooling) {
            try {
                await session.post('Profiler.stop');
            }
            catch (error) {
                if (!isNoRecordingProfilesError(error)) {
                    getLogger().debug('[ProfilingSubsystem] Profiler.stop error during continuous teardown', { error });
                }
            }
        }
        this.activeTracesInChunk.clear();
    }
    /**
     * Correlates an active traceId with the current continuous profiling chunk.
     */
    recordActiveTrace(traceId) {
        // Match the normalizer's wire limits before retaining IDs for a whole chunk.
        if (this.isContinuousRunning && traceId && this.activeTracesInChunk.size < 100) {
            this.activeTracesInChunk.add(traceId.slice(0, 256));
        }
    }
    /**
     * Returns whether continuous wall-clock profiling is currently running.
     */
    isContinuousActive() {
        return this.isContinuousRunning;
    }
    /**
     * Returns whether continuous profiling is currently in a cooling-off interval.
     */
    isContinuousCooling() {
        return this.isCooling;
    }
    /**
     * Returns current continuous profiling configuration.
     */
    getContinuousConfig() {
        return {
            continuous: this.config.continuous,
            intervalMs: this.config.continuousIntervalMs,
            sampleRateHz: this.config.sampleRateHz,
            coolingIntervalMs: this.config.coolingIntervalMs,
        };
    }
    async startCpuProfile(traceId, spanId) {
        if (!this.isProfilingAllowed('cpu'))
            return false;
        const activeSpan = trace.getActiveSpan();
        const activeSpanContext = activeSpan?.spanContext();
        const resolvedTraceId = traceId ?? activeSpanContext?.traceId;
        if (!resolvedTraceId || !this.shouldProfile(resolvedTraceId))
            return false;
        const resolvedSpanId = spanId ?? activeSpanContext?.spanId;
        const requestId = getRequestContext()?.requestId;
        const key = `cpu:${resolvedTraceId}`;
        if (this.activeCpuProfileKey !== null || this.continuousStart)
            return false;
        if (this.activeProfiles.has(key))
            return false;
        if (!this.inspectorAvailable) {
            if (!(await this.ensureInspectorSession()))
                return false;
            if (this.activeCpuProfileKey !== null || this.continuousStart || this.activeProfiles.has(key))
                return false;
        }
        const session = this.inspectorSession;
        if (!session)
            return false;
        // If continuous profiling is active, record the trace association and let continuous profiling track it
        if (this.isContinuousRunning) {
            this.recordActiveTrace(resolvedTraceId);
            activeSpan?.addEvent('lynktrace.profile.continuous', { 'profile.type': 'cpu', 'profile.id': key });
            activeSpan?.addEvent('pulse.profile.continuous', { 'profile.type': 'cpu', 'profile.id': key });
            activeSpan?.setAttribute('lynktrace.profile.active', true);
            activeSpan?.setAttribute('pulse.profile.active', true);
            activeSpan?.setAttribute('lynktrace.profile.continuous', true);
            activeSpan?.setAttribute('pulse.profile.continuous', true);
            return true;
        }
        this.activeCpuProfileKey = key;
        try {
            await session.post('Profiler.enable');
            if (this.destroyed || session !== this.inspectorSession)
                return false;
            await session.post('Profiler.start');
            if (this.destroyed || session !== this.inspectorSession)
                return false;
            const startTime = Date.now();
            const timeoutHandle = setTimeout(() => void this.stopCpuProfile(resolvedTraceId), this.config.maxDurationMs);
            timeoutHandle.unref?.();
            this.activeProfiles.set(key, {
                traceId: resolvedTraceId,
                spanId: resolvedSpanId,
                requestId,
                profileType: 'cpu',
                startTime,
                timeoutHandle,
            });
            activeSpan?.addEvent('lynktrace.profile.start', { 'profile.type': 'cpu', 'profile.id': key });
            activeSpan?.addEvent('pulse.profile.start', { 'profile.type': 'cpu', 'profile.id': key });
            activeSpan?.setAttribute('lynktrace.profile.active', true);
            activeSpan?.setAttribute('pulse.profile.active', true);
            return true;
        }
        catch (error) {
            if (session === this.inspectorSession && !this.activeProfiles.has(key))
                this.activeCpuProfileKey = null;
            getLogger().warn('[ProfilingSubsystem] Failed to start CPU profile', { error });
            return false;
        }
    }
    async stopCpuProfile(traceId) {
        const key = `cpu:${traceId}`;
        const active = this.activeProfiles.get(key);
        if (!active)
            return;
        if (this.activeCpuProfileKey !== key)
            return;
        this.activeProfiles.delete(key);
        if (active.timeoutHandle)
            clearTimeout(active.timeoutHandle);
        const session = this.inspectorSession;
        if (!session) {
            this.activeCpuProfileKey = null;
            return;
        }
        try {
            const result = await session.post('Profiler.stop');
            const endTime = Date.now();
            const scrubber = SecurityScrubber.getInstance();
            const profile = scrubber ? scrubber.scrubValue(result.profile) : result.profile;
            const event = {
                type: 'profile',
                profileType: 'cpu',
                traceId: active.traceId,
                spanId: active.spanId,
                requestId: active.requestId,
                startTime: active.startTime,
                endTime,
                duration: endTime - active.startTime,
                profile,
                timestamp: endTime,
                metadata: this.metadata,
            };
            this.emitter(event);
            const activeSpan = trace.getActiveSpan();
            if (activeSpan?.spanContext().traceId === active.traceId) {
                activeSpan.addEvent('lynktrace.profile.stop', {
                    'profile.type': 'cpu',
                    'profile.duration_ms': endTime - active.startTime,
                });
                activeSpan.addEvent('pulse.profile.stop', {
                    'profile.type': 'cpu',
                    'profile.duration_ms': endTime - active.startTime,
                });
                activeSpan.setAttribute('lynktrace.profile.active', false);
                activeSpan.setAttribute('pulse.profile.active', false);
            }
        }
        catch (error) {
            const logger = getLogger();
            if (isNoRecordingProfilesError(error)) {
                logger.debug('[ProfilingSubsystem] CPU profile was already stopped', { error });
            }
            else {
                logger.warn('[ProfilingSubsystem] Failed to stop CPU profile', { error });
            }
        }
        finally {
            this.activeCpuProfileKey = null;
        }
    }
    /**
     * Starts a heap allocation profile using the V8 SamplingHeapProfiler.
     */
    async startHeapProfile(traceId, spanId) {
        if (!this.isProfilingAllowed('heap'))
            return false;
        const activeSpan = trace.getActiveSpan();
        const activeSpanContext = activeSpan?.spanContext();
        const resolvedTraceId = traceId ?? activeSpanContext?.traceId;
        if (!resolvedTraceId || !this.shouldProfile(resolvedTraceId))
            return false;
        const resolvedSpanId = spanId ?? activeSpanContext?.spanId;
        const requestId = getRequestContext()?.requestId;
        const key = `heap:${resolvedTraceId}`;
        if (this.activeHeapProfileKey !== null)
            return false;
        if (this.activeProfiles.has(key))
            return false;
        if (!this.inspectorAvailable) {
            if (!(await this.ensureInspectorSession()))
                return false;
            if (this.activeHeapProfileKey !== null || this.activeProfiles.has(key))
                return false;
        }
        const session = this.inspectorSession;
        if (!session)
            return false;
        this.activeHeapProfileKey = key;
        try {
            await session.post('HeapProfiler.enable');
            if (this.destroyed || session !== this.inspectorSession)
                return false;
            await session.post('HeapProfiler.startSampling', { samplingInterval: 524288 });
            if (this.destroyed || session !== this.inspectorSession)
                return false;
            const startTime = Date.now();
            const timeoutHandle = setTimeout(() => void this.stopHeapProfile(resolvedTraceId), this.config.maxDurationMs);
            timeoutHandle.unref?.();
            this.activeProfiles.set(key, {
                traceId: resolvedTraceId,
                spanId: resolvedSpanId,
                requestId,
                profileType: 'heap',
                startTime,
                timeoutHandle,
            });
            activeSpan?.addEvent('pulse.profile.heap.start', { 'profile.type': 'heap', 'profile.id': key });
            return true;
        }
        catch (error) {
            if (session === this.inspectorSession && !this.activeProfiles.has(key))
                this.activeHeapProfileKey = null;
            getLogger().warn('[ProfilingSubsystem] Failed to start heap profile', { error });
            return false;
        }
    }
    /**
     * Stops a heap allocation profile and emits the profile event.
     */
    async stopHeapProfile(traceId) {
        const key = `heap:${traceId}`;
        const active = this.activeProfiles.get(key);
        if (!active)
            return;
        if (this.activeHeapProfileKey !== key)
            return;
        this.activeProfiles.delete(key);
        if (active.timeoutHandle)
            clearTimeout(active.timeoutHandle);
        const session = this.inspectorSession;
        if (!session) {
            this.activeHeapProfileKey = null;
            return;
        }
        try {
            const result = await session.post('HeapProfiler.stopSampling');
            const endTime = Date.now();
            const scrubber = SecurityScrubber.getInstance();
            const profile = scrubber ? scrubber.scrubValue(result.profile) : result.profile;
            const event = {
                type: 'profile',
                profileType: 'heap',
                traceId: active.traceId,
                spanId: active.spanId,
                requestId: active.requestId,
                startTime: active.startTime,
                endTime,
                duration: endTime - active.startTime,
                profile,
                timestamp: endTime,
                metadata: this.metadata,
            };
            this.emitter(event);
            const activeSpan = trace.getActiveSpan();
            if (activeSpan?.spanContext().traceId === active.traceId) {
                activeSpan.addEvent('pulse.profile.heap.stop', {
                    'profile.type': 'heap',
                    'profile.duration_ms': endTime - active.startTime,
                });
            }
        }
        catch (error) {
            getLogger().warn('[ProfilingSubsystem] Failed to stop heap profile', { error });
        }
        finally {
            this.activeHeapProfileKey = null;
        }
    }
    /** Apply a validated complete snapshot selected by ConfigManager. */
    handleConfigChange(config) {
        if (this.destroyed)
            return;
        const prevContinuous = this.config.continuous;
        const prevInterval = this.config.continuousIntervalMs;
        const prevCooling = this.config.coolingIntervalMs;
        this.config = resolveProfilingConfig(config);
        // Dynamic continuous profiling transition driven by remote config
        if (!prevContinuous && this.config.continuous) {
            if (this.isProfilingAllowed('cpu')) {
                void this.startContinuousProfiling();
            }
        }
        else if (prevContinuous && !this.config.continuous) {
            void this.stopContinuousProfiling();
        }
        else if (this.isContinuousRunning && (prevInterval !== this.config.continuousIntervalMs || prevCooling !== this.config.coolingIntervalMs)) {
            // Re-arm timer with updated interval/cooling from remote config
            if (this.continuousTimer)
                clearTimeout(this.continuousTimer);
            if (this.coolingTimer)
                clearTimeout(this.coolingTimer);
            this.isCooling = false;
            this.continuousTimer = setTimeout(() => {
                void this.flushContinuousChunk();
            }, this.config.continuousIntervalMs);
            this.continuousTimer.unref?.();
        }
    }
    async stop() {
        await this.stopContinuousProfiling();
        for (const active of this.activeProfiles.values()) {
            if (active.timeoutHandle)
                clearTimeout(active.timeoutHandle);
        }
        this.activeProfiles.clear();
        this.activeCpuProfileKey = null;
        this.activeHeapProfileKey = null;
        if (this.inspectorSession && this.inspectorAvailable) {
            try {
                ;
                this.inspectorSession.disconnect();
            }
            catch {
                // Best-effort teardown.
            }
        }
        this.inspectorSession = null;
        this.inspectorAvailable = false;
        this.inspectorInitPromise = null;
        getLogger().info('[ProfilingSubsystem] Stopped');
    }
    isProfilingAllowed(type) {
        if (this.destroyed || !this.config.enabled || !EntitlementGate.isAllowed('profiling'))
            return false;
        return type === 'cpu' ? this.config.cpu : this.config.heap;
    }
    canProfile(type) {
        return this.isProfilingAllowed(type) && this.inspectorAvailable;
    }
    shouldProfile(traceId) {
        if (this.config.sampleRate >= 1)
            return true;
        if (this.config.sampleRate <= 0)
            return false;
        let hash = 2166136261;
        for (let index = 0; index < traceId.length; index++) {
            hash ^= traceId.charCodeAt(index);
            hash = Math.imul(hash, 16777619);
        }
        return (hash >>> 0) / 0x100000000 < this.config.sampleRate;
    }
    destroy() {
        this.destroyed = true;
        void this.stop();
        if (ProfilingSubsystem.instance === this)
            ProfilingSubsystem.instance = null;
    }
    static reset() {
        ProfilingSubsystem.instance?.destroy();
    }
}
function isNoRecordingProfilesError(error) {
    const message = error instanceof Error ? error.message : String(error);
    return message.includes('No recording profiles found');
}
function resolveProfilingConfig(config) {
    const continuous = Boolean(config.profiling?.continuous ?? config.features?.continuousProfiling ?? false);
    const sampleRateHz = config.profiling?.sampleRateHz ?? PROFILING_DEFAULTS.continuousSampleRateHz;
    const sampleIntervalMicroseconds = config.profiling?.sampleIntervalMicroseconds ??
        (sampleRateHz > 0 ? Math.round(1_000_000 / sampleRateHz) : PROFILING_DEFAULTS.sampleIntervalMicroseconds);
    const coolingIntervalMs = Math.max(0, config.profiling?.coolingIntervalMs ??
        config.profiling?.continuousCoolingMs ??
        config.features?.continuousCoolingMs ??
        PROFILING_DEFAULTS.coolingIntervalMs);
    return {
        enabled: config.features.profiling,
        cpu: PROFILING_DEFAULTS.cpu,
        heap: PROFILING_DEFAULTS.heap,
        sampleRate: config.sampling.profiles,
        maxDurationMs: config.profiling?.maxDurationMs ?? PROFILING_DEFAULTS.maxDurationMs,
        continuous,
        continuousIntervalMs: config.profiling?.continuousIntervalMs ?? PROFILING_DEFAULTS.continuousIntervalMs,
        coolingIntervalMs,
        sampleIntervalMicroseconds,
        sampleRateHz,
    };
}
runtimeModules.profiling = {
    getInstance: () => ProfilingSubsystem.getInstance(),
    reset: () => ProfilingSubsystem.reset(),
    stopAndReset: async () => {
        await ProfilingSubsystem.getInstance()?.stop();
        ProfilingSubsystem.reset();
    },
};
