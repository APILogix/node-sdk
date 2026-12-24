/**
 * Lightweight optional-module registry so `@lynktrace/node/light` never
 * statically imports OpenTelemetry SDKs, auto-instrumentation, profiling,
 * source maps, or source-context file reading.
 *
 * Full-mode `init()` registers all modules; standalone tests or callers that
 * import a heavy module directly automatically register it on load so
 * `flush()` / `shutdown()` always tear it down.
 */
export interface OptionalRuntimeModules {
    tracer?: {
        flushTracer: () => Promise<void>;
        shutdownTracer: () => Promise<void>;
    };
    autoInstrument?: {
        resetAutoInstrumentations: () => void;
    };
    otelMetrics?: {
        shutdown: () => Promise<void>;
    };
    otlpLogs?: {
        flush: () => Promise<void>;
        shutdown: () => Promise<void>;
    };
    profiling?: {
        getInstance: typeof import('../subsystems/profiling-subsystem.js').ProfilingSubsystem.getInstance;
        reset: () => void;
        stopAndReset: () => Promise<void>;
    };
    cron?: {
        getInstance: typeof import('../subsystems/cron-subsystem.js').CronSubsystem.getInstance;
        reset: () => void;
    };
    sourceMap?: {
        isInitialized: () => boolean;
        resolveStackFrames: (frames: import('../types/event.js').StackFrame[]) => Promise<import('../types/event.js').StackFrame[]>;
        reset: () => void;
    };
    sourceContext?: {
        attachSourceContext: (frames: import('../types/event.js').StackFrame[]) => Promise<import('../types/event.js').StackFrame[]>;
        reset: () => void;
    };
    spanDuration?: {
        reset: () => void;
    };
}
export declare const runtimeModules: OptionalRuntimeModules;
