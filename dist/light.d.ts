import type { SDKInitOptions } from './types/config.js';
export declare function init(options?: string | Partial<SDKInitOptions>): Promise<Readonly<import("./types/config.js").NormalizedRemoteConfig> | undefined>;
export { captureException } from './capture/captureException.js';
export { captureMessage } from './capture/captureMessage.js';
export { captureLog } from './capture/captureLog.js';
export { captureMetric, incrementCounter, setGauge, recordHistogram, addUpDownCounter } from './capture/captureMetric.js';
export { createContextStore, withContext, getRequestContext, addBreadcrumb } from './core/context.js';
export { flush, shutdown } from './core/lifecycle.js';
export type { SDKInitOptions } from './types/config.js';
