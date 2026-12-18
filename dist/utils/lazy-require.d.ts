export declare function isSupportedNodeRuntime(version?: string): boolean;
/** An explicit guard also diagnoses runtimes where require(ESM) silently skips hooks. */
export declare function checkNodeRuntime(version?: string): boolean;
/** Keep lazy public factories and auto-instrumentation diagnostics consistent. */
export declare function requireWithDiagnostics<T = any>(requireModule: (id: string) => any, specifier: string): T;
