import { init as initSDK } from './core/init.js';
export function init(options) {
    const supplied = typeof options === 'string' ? { apiKey: options } : options;
    return initSDK({ offlineQueue: false, ...supplied, mode: 'light' });
}
export { captureException } from './capture/captureException.js';
export { captureMessage } from './capture/captureMessage.js';
export { captureLog } from './capture/captureLog.js';
export { captureMetric, incrementCounter, setGauge, recordHistogram, addUpDownCounter } from './capture/captureMetric.js';
export { createContextStore, withContext, getRequestContext, addBreadcrumb } from './core/context.js';
export { flush, shutdown } from './core/lifecycle.js';
