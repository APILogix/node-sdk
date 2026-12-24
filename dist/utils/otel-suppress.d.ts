/** Run `fn` with OpenTelemetry tracing suppressed outside light mode. */
export declare function withTracingSuppressed<T>(fn: () => T): T;
