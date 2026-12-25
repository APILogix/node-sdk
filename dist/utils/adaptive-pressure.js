/**
 * Adaptive Pressure Monitor — Unified Runtime Protection & 5-State Pressure Engine.
 *
 * Combines multiple pressure signals with hysteresis to prevent oscillation:
 * - Memory pressure (effective heap utilization ratio)
 * - Event loop lag (perf_hooks monitorEventLoopDelay p99)
 * - Queue depth (% of max capacity)
 * - GC pressure (PerformanceObserver GC duration tracking)
 *
 * 5-State State Machine:
 * - HEALTHY: Full admission of all telemetry.
 * - ELEVATED: Warning state; minor reduction of low-value P3 debug telemetry.
 * - PRESSURED: Aggressive P3 shedding, reduce optional metadata. Preserve P0/P1/P2 groups.
 * - CRITICAL: Protect the host application first. Preserve P0 and P1 diagnostic groups.
 * - RECOVERING: Smooth stepped recovery preventing backlog/replay storms.
 */
import { MemoryPressureMonitor } from './backpressure.js';
import { EventLoopLagMonitor } from './event-loop-lag.js';
import { getLogger } from './logger.js';
import { performance } from 'node:perf_hooks';
export const DEFAULT_POLL_INTERVAL_MS = 1_000;
export const DEFAULT_WARMUP_MS = 5_000;
export const DEFAULT_REQUIRED_CONSECUTIVE_BAD_SAMPLES = 3;
/** Merge overlapping GC intervals and clip them to [windowStart, windowEnd]. */
export function mergeAndClipGcIntervals(intervals, windowStart, windowEnd) {
    if (intervals.length === 0 || windowEnd <= windowStart)
        return 0;
    const clipped = [];
    for (const iv of intervals) {
        const start = Math.max(windowStart, iv.start);
        const end = Math.min(windowEnd, iv.end);
        if (end > start)
            clipped.push({ start, end });
    }
    if (clipped.length === 0)
        return 0;
    clipped.sort((a, b) => a.start - b.start);
    let mergedMs = 0;
    let curStart = clipped[0].start;
    let curEnd = clipped[0].end;
    for (let i = 1; i < clipped.length; i++) {
        const next = clipped[i];
        if (next.start <= curEnd) {
            if (next.end > curEnd)
                curEnd = next.end;
        }
        else {
            mergedMs += curEnd - curStart;
            curStart = next.start;
            curEnd = next.end;
        }
    }
    mergedMs += curEnd - curStart;
    return mergedMs;
}
// ─── Hysteresis Thresholds ──────────────────────────────────────────────────
const ENTER_ELEVATED_SCORE = 35;
const EXIT_ELEVATED_SCORE = 22;
const ENTER_PRESSURE_SCORE = 55;
const EXIT_PRESSURE_SCORE = 42;
const ENTER_CRITICAL_SCORE = 78;
const EXIT_CRITICAL_SCORE = 60;
// ─── Implementation ─────────────────────────────────────────────────────────
export class AdaptivePressureMonitor {
    pollIntervalMs;
    getQueueUtilization;
    memoryMonitor;
    options;
    timer = null;
    currentState = 'HEALTHY';
    recoveryCycles = 0;
    transitionCount = 0;
    recoveryTransitionCount = 0;
    lastSnapshot;
    levelChangeCallbacks = [];
    // High-precision event loop lag via perf_hooks histogram
    lagMonitor;
    previousElu;
    lastEluAt = 0;
    consecutiveHighElu = 0;
    consecutiveBadRuntimeSamples = 0;
    warmupMs;
    requiredConsecutiveBadSamples;
    warmupUntilMs = 0;
    // GC tracking (monotonic performance.now() clock, merged & clipped to poll window)
    gcObserver = null;
    gcIntervals = [];
    gcWindowStart = 0;
    constructor(options = {}) {
        this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
        this.warmupMs = options.warmupMs ?? DEFAULT_WARMUP_MS;
        this.requiredConsecutiveBadSamples = Math.max(1, options.requiredConsecutiveBadSamples ?? DEFAULT_REQUIRED_CONSECUTIVE_BAD_SAMPLES);
        this.getQueueUtilization = options.getQueueUtilization ?? (() => 0);
        this.options = {
            runtimeMetrics: options.runtimeMetrics ?? true,
            eventLoopMonitoring: options.eventLoopMonitoring ?? true,
            gcMonitoring: options.gcMonitoring ?? true,
            protectApplication: options.protectApplication ?? false,
        };
        this.memoryMonitor = new MemoryPressureMonitor({
            pollIntervalMs: this.pollIntervalMs,
            sdkBufferBudgetMb: options.sdkBufferBudgetMb ?? options.maxMemoryMb,
            getSdkBufferedBytes: options.getSdkBufferedBytes,
            processMemoryLimitMb: options.processMemoryLimitMb,
        });
        // AdaptivePressureMonitor is the sole owner that reads and resets the lag histogram.
        this.lagMonitor = new EventLoopLagMonitor({ emitIntervalMs: this.pollIntervalMs, autoEmit: false });
        this.lastSnapshot = {
            level: 'normal',
            state: 'HEALTHY',
            memoryLevel: 'normal',
            effectiveMemoryUtilization: 0,
            sdkBufferUtilization: 0,
            eventLoopLagMs: null,
            eventLoopUtilization: 0,
            queueUtilization: 0,
            gcPressure: 0,
            score: 0,
            transitions: 0,
        };
    }
    start() {
        if (this.timer)
            return;
        if (this.options.runtimeMetrics) {
            this.memoryMonitor.start();
        }
        if (this.options.eventLoopMonitoring) {
            this.lagMonitor.start();
        }
        if (this.options.gcMonitoring) {
            this.startGCTracking();
        }
        const nowPerf = performance.now();
        this.gcWindowStart = nowPerf;
        this.gcIntervals = [];
        this.warmupUntilMs = nowPerf + this.warmupMs;
        this.previousElu = performance.eventLoopUtilization();
        this.lastEluAt = nowPerf;
        this.consecutiveHighElu = 0;
        this.consecutiveBadRuntimeSamples = 0;
        this.timer = setInterval(() => {
            try {
                this.poll();
            }
            catch { }
        }, this.pollIntervalMs);
        this.timer.unref();
    }
    stop() {
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
        this.memoryMonitor.stop();
        this.lagMonitor.stop();
        this.stopGCTracking();
        this.previousElu = undefined;
        this.lastEluAt = 0;
        this.consecutiveHighElu = 0;
        this.consecutiveBadRuntimeSamples = 0;
        this.gcIntervals = [];
        this.levelChangeCallbacks = [];
    }
    /** Reset all monitoring state (useful after init warmup). */
    resetWarmup() {
        const nowPerf = performance.now();
        this.lagMonitor.reset();
        this.gcIntervals = [];
        this.gcWindowStart = nowPerf;
        this.warmupUntilMs = nowPerf + this.warmupMs;
        this.currentState = 'HEALTHY';
        this.recoveryCycles = 0;
        this.previousElu = this.timer ? performance.eventLoopUtilization() : undefined;
        this.lastEluAt = this.timer ? nowPerf : 0;
        this.consecutiveHighElu = 0;
        this.consecutiveBadRuntimeSamples = 0;
        this.lastSnapshot = { ...this.lastSnapshot, level: 'normal', state: 'HEALTHY',
            eventLoopLagMs: null, eventLoopUtilization: 0, gcPressure: 0, score: 0 };
    }
    configure(options) {
        if (options.getQueueUtilization !== undefined) {
            this.getQueueUtilization = options.getQueueUtilization;
        }
        if (options.runtimeMetrics !== undefined) {
            this.options.runtimeMetrics = options.runtimeMetrics;
        }
        if (options.eventLoopMonitoring !== undefined) {
            this.options.eventLoopMonitoring = options.eventLoopMonitoring;
        }
        if (options.gcMonitoring !== undefined) {
            this.options.gcMonitoring = options.gcMonitoring;
        }
        if (options.protectApplication !== undefined)
            this.options.protectApplication = options.protectApplication;
        if (options.sdkBufferBudgetMb !== undefined ||
            options.maxMemoryMb !== undefined ||
            options.getSdkBufferedBytes !== undefined ||
            options.processMemoryLimitMb !== undefined) {
            this.memoryMonitor.configure({
                ...(options.sdkBufferBudgetMb !== undefined ? { sdkBufferBudgetMb: options.sdkBufferBudgetMb } : {}),
                ...(options.maxMemoryMb !== undefined ? { maxMemoryMb: options.maxMemoryMb } : {}),
                ...(options.getSdkBufferedBytes !== undefined ? { getSdkBufferedBytes: options.getSdkBufferedBytes } : {}),
                ...(options.processMemoryLimitMb !== undefined ? { processMemoryLimitMb: options.processMemoryLimitMb } : {}),
            });
        }
        if (this.timer) {
            if (this.options.runtimeMetrics) {
                this.memoryMonitor.start();
            }
            else {
                this.memoryMonitor.stop();
            }
            if (this.options.eventLoopMonitoring) {
                this.lagMonitor.start();
            }
            else {
                this.lagMonitor.stop();
            }
            if (this.options.gcMonitoring) {
                this.startGCTracking();
            }
            else {
                this.stopGCTracking();
            }
        }
    }
    getSnapshot() {
        return this.lastSnapshot;
    }
    getState() {
        return this.currentState;
    }
    /** Backward-compatible level getter returning 'normal' | 'elevated' | 'high' | 'critical'. */
    getLevel() {
        switch (this.currentState) {
            case 'HEALTHY': return 'normal';
            case 'ELEVATED': return 'elevated';
            case 'PRESSURED': return 'high';
            case 'CRITICAL': return 'critical';
            case 'RECOVERING': return 'elevated';
        }
    }
    setMaxMemoryMb(maxMemoryMb) {
        this.memoryMonitor.setMaxMemoryMb(maxMemoryMb);
    }
    /**
     * Determine if an event should be shed based on current pressure state.
     */
    shouldShed(priority) {
        switch (this.currentState) {
            case 'HEALTHY':
                return false;
            case 'ELEVATED':
                return false;
            case 'PRESSURED':
                return priority === 'normal';
            case 'CRITICAL':
                return priority !== 'critical';
            case 'RECOVERING':
                return priority === 'normal';
        }
    }
    onLevelChange(callback) {
        this.levelChangeCallbacks.push(callback);
    }
    // ─── Internal Engine ──────────────────────────────────────────────────────
    poll() {
        const nowPerf = performance.now();
        const inWarmup = nowPerf < this.warmupUntilMs;
        const lagStats = this.options.eventLoopMonitoring
            ? (typeof this.lagMonitor.readAndReset === 'function'
                ? this.lagMonitor.readAndReset()
                : this.lagMonitor.getStats())
            : null;
        const currentLagMs = lagStats ? lagStats.p99 : null;
        const eventLoopUtilization = this.readEventLoopUtilization();
        let gcPressure = 0;
        if (this.options.gcMonitoring) {
            const windowStart = this.gcWindowStart > 0 ? this.gcWindowStart : nowPerf - this.pollIntervalMs;
            const gcWindowDuration = Math.max(1, nowPerf - windowStart);
            const mergedGcMs = mergeAndClipGcIntervals(this.gcIntervals, windowStart, nowPerf);
            gcPressure = Math.min(100, (mergedGcMs / gcWindowDuration) * 100);
            this.gcIntervals = [];
            this.gcWindowStart = nowPerf;
        }
        else {
            this.gcIntervals = [];
            this.gcWindowStart = nowPerf;
        }
        const memoryState = this.options.runtimeMetrics || this.options.protectApplication
            ? this.memoryMonitor.getState()
            : {
                level: 'normal',
                heapUsedMb: 0,
                heapTotalMb: 0,
                rssMb: 0,
                heapUtilization: 0,
                effectiveLimitMb: 0,
                effectiveUtilization: 0,
                rssLimitMb: null,
                v8HeapLimitMb: null,
                rssUtilization: 0,
                heapLimitUtilization: 0,
                limitSource: null,
                sdkBufferUsedMb: 0,
                sdkBufferBudgetMb: null,
                sdkBufferUtilization: 0,
            };
        let queueUtil = 0;
        try {
            queueUtil = this.getQueueUtilization();
        }
        catch {
            queueUtil = 0;
        }
        // Safety signals (process memory, SDK buffer budget, & queue) ALWAYS bypass warmup and consecutive-sample rules.
        const memoryScore = scoreMemory(memoryState.effectiveUtilization, memoryState.level);
        const sdkBufferScore = scoreSdkBuffer(memoryState.sdkBufferUtilization);
        const queueScore = scoreQueue(queueUtil);
        const safetyScore = Math.max(memoryScore, sdkBufferScore, queueScore);
        // Event-loop and GC signals are ignored during warmup and require
        // `requiredConsecutiveBadSamples` consecutive bad polls before escalating.
        // Unknown lag (null / no samples) is neither a good nor a bad sample.
        let runtimeScore = 0;
        if (!inWarmup) {
            const lagKnown = this.options.eventLoopMonitoring && currentLagMs !== null;
            const eluKnown = this.options.protectApplication && eventLoopUtilization > 0;
            const gcKnown = this.options.gcMonitoring;
            if (eluKnown) {
                if (eventLoopUtilization >= 0.97)
                    this.consecutiveHighElu++;
                else
                    this.consecutiveHighElu = 0;
            }
            const lagScore = lagKnown ? scoreLag(currentLagMs) : 0;
            const eluScore = eluKnown ? scoreEventLoopUtilization(eventLoopUtilization, this.consecutiveHighElu) : 0;
            const gcScore = gcKnown ? scoreGC(gcPressure) : 0;
            const rawRuntimeScore = Math.max(lagScore, eluScore, gcScore);
            if (lagKnown || eluKnown || gcKnown) {
                if (rawRuntimeScore >= ENTER_ELEVATED_SCORE) {
                    this.consecutiveBadRuntimeSamples++;
                }
                else {
                    this.consecutiveBadRuntimeSamples = 0;
                }
                if (this.consecutiveBadRuntimeSamples >= this.requiredConsecutiveBadSamples) {
                    runtimeScore = rawRuntimeScore;
                }
            }
            // If all monitored runtime signals are unknown (e.g. lag === null and no ELU/GC),
            // leave consecutiveBadRuntimeSamples unchanged.
        }
        else {
            this.consecutiveHighElu = 0;
            this.consecutiveBadRuntimeSamples = 0;
        }
        const compositeScore = Math.max(safetyScore, runtimeScore);
        // Transition state machine with hysteresis
        const nextState = this.evaluateStateWithHysteresis(compositeScore);
        const stateChanged = nextState !== this.currentState;
        if (stateChanged) {
            const previousState = this.currentState;
            this.currentState = nextState;
            this.transitionCount++;
            if (nextState === 'RECOVERING')
                this.recoveryTransitionCount++;
            getLogger().debug('[AdaptivePressure] Pressure state changed', {
                from: previousState,
                to: nextState,
                score: compositeScore,
                memoryUtil: `${(memoryState.effectiveUtilization * 100).toFixed(1)}%`,
                sdkBufferUtil: `${(memoryState.sdkBufferUtilization * 100).toFixed(1)}%`,
                lagMs: currentLagMs,
                eventLoopUtilization: `${(eventLoopUtilization * 100).toFixed(1)}%`,
                queueUtil: `${(queueUtil * 100).toFixed(1)}%`,
                gcPressure: `${gcPressure.toFixed(1)}%`,
            });
        }
        this.lastSnapshot = {
            level: this.getLevel(),
            state: this.currentState,
            memoryLevel: memoryState.level,
            effectiveMemoryUtilization: memoryState.effectiveUtilization,
            sdkBufferUtilization: memoryState.sdkBufferUtilization,
            eventLoopLagMs: currentLagMs,
            eventLoopUtilization,
            queueUtilization: queueUtil,
            gcPressure,
            score: compositeScore,
            transitions: this.transitionCount,
        };
        if (stateChanged) {
            for (const callback of this.levelChangeCallbacks) {
                try {
                    callback(this.lastSnapshot);
                }
                catch {
                    // Never throw from listener callbacks
                }
            }
        }
    }
    readEventLoopUtilization() {
        if (!this.options.protectApplication || !this.previousElu)
            return 0;
        const now = performance.now();
        const minWindowMs = Math.min(500, this.pollIntervalMs * 0.5);
        if (now - this.lastEluAt < minWindowMs)
            return 0;
        const current = performance.eventLoopUtilization();
        const delta = performance.eventLoopUtilization(current, this.previousElu);
        this.previousElu = current;
        this.lastEluAt = now;
        return delta.utilization;
    }
    evaluateStateWithHysteresis(score) {
        const current = this.currentState;
        switch (current) {
            case 'HEALTHY':
                if (score >= ENTER_CRITICAL_SCORE)
                    return 'CRITICAL';
                if (score >= ENTER_PRESSURE_SCORE)
                    return 'PRESSURED';
                if (score >= ENTER_ELEVATED_SCORE)
                    return 'ELEVATED';
                return 'HEALTHY';
            case 'ELEVATED':
                if (score >= ENTER_CRITICAL_SCORE)
                    return 'CRITICAL';
                if (score >= ENTER_PRESSURE_SCORE)
                    return 'PRESSURED';
                if (score < EXIT_ELEVATED_SCORE)
                    return 'HEALTHY';
                return 'ELEVATED';
            case 'PRESSURED':
                if (score >= ENTER_CRITICAL_SCORE)
                    return 'CRITICAL';
                if (score < EXIT_PRESSURE_SCORE) {
                    return 'RECOVERING';
                }
                return 'PRESSURED';
            case 'CRITICAL':
                if (score < EXIT_CRITICAL_SCORE) {
                    this.recoveryCycles = 0;
                    return 'RECOVERING';
                }
                return 'CRITICAL';
            case 'RECOVERING':
                // If pressure re-spikes during recovery, reset stability counter and return immediately.
                if (score >= ENTER_CRITICAL_SCORE) {
                    this.recoveryCycles = 0;
                    return 'CRITICAL';
                }
                if (score >= ENTER_PRESSURE_SCORE) {
                    this.recoveryCycles = 0;
                    return 'PRESSURED';
                }
                this.recoveryCycles++;
                // Hold RECOVERING state for at least 2 consecutive polls below ENTER_PRESSURE_SCORE (55).
                if (score < EXIT_ELEVATED_SCORE && this.recoveryCycles >= 2) {
                    this.recoveryCycles = 0;
                    return 'HEALTHY';
                }
                if (this.recoveryCycles >= 2) {
                    this.recoveryCycles = 0;
                    return 'ELEVATED';
                }
                return 'RECOVERING';
        }
    }
    startGCTracking() {
        if (this.gcObserver)
            return;
        try {
            this.gcObserver = new PerformanceObserver(list => {
                for (const entry of list.getEntries()) {
                    if (entry.duration > 0) {
                        this.gcIntervals.push({ start: entry.startTime, end: entry.startTime + entry.duration });
                    }
                }
            });
            this.gcObserver.observe({ entryTypes: ['gc'] });
        }
        catch {
            // GC observation not supported in all Node.js environments
        }
    }
    stopGCTracking() {
        if (this.gcObserver) {
            this.gcObserver.disconnect();
            this.gcObserver = null;
        }
    }
}
// ─── Scoring Functions ──────────────────────────────────────────────────────
function scoreMemory(effectiveUtil, level) {
    if (level === 'critical' || effectiveUtil >= 0.88)
        return 85;
    if (level === 'elevated' || effectiveUtil >= 0.70)
        return 60;
    if (effectiveUtil >= 0.55)
        return 30;
    return 0;
}
function scoreSdkBuffer(bufferUtil) {
    if (bufferUtil >= 0.88)
        return 85;
    if (bufferUtil >= 0.70)
        return 60;
    if (bufferUtil >= 0.55)
        return 30;
    return 0;
}
function scoreLag(lagMs) {
    if (lagMs < 50)
        return 0;
    if (lagMs < 100)
        return 20;
    if (lagMs < 150)
        return 60;
    return 85;
}
function scoreEventLoopUtilization(utilization, consecutiveHigh) {
    if (utilization >= 0.97 && consecutiveHigh >= 2)
        return 85;
    if (utilization >= 0.97)
        return 60;
    if (utilization >= 0.90)
        return 55;
    if (utilization >= 0.80)
        return 35;
    return 0;
}
function scoreQueue(utilization) {
    if (utilization < 0.50)
        return 0;
    if (utilization < 0.75)
        return 25;
    if (utilization < 0.90)
        return 50;
    return 80;
}
function scoreGC(gcPercent) {
    if (gcPercent < 10)
        return 0;
    if (gcPercent < 25)
        return 25;
    return 50;
}
// ─── Singleton ──────────────────────────────────────────────────────────────
export const adaptivePressure = new AdaptivePressureMonitor();
