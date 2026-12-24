import type { RemoteConfigResponse, SDKInitOptions } from '../types/config.js';
import { RemoteConfigClient, type InitResponse } from './remote-config-client.js';
export declare const DEFAULT_ACTIVATE_TIMEOUT_MS = 30000;
export declare const MIN_ACTIVATE_TIMEOUT_MS = 5000;
export declare const MAX_ACTIVATE_TIMEOUT_MS = 120000;
/** Resolve and clamp the local activateSDK() deadline (never reuses initTimeoutMs). */
export declare function resolveActivateTimeoutMs(value?: number): number;
/**
 * Initialize from exactly one complete remote snapshot returned by POST
 * /v1/init. Failure is fail-open to the host application but does not invent
 * a runtime configuration or start telemetry with defaults.
 */
export declare function init(options?: string | Partial<SDKInitOptions> | Record<string, unknown>): Promise<Readonly<RemoteConfigResponse> | undefined>;
export declare function activateSDK(remoteClient: RemoteConfigClient, response: InitResponse, options: SDKInitOptions, mode?: 'cold_start' | 'recovery' | 'manual', isCancelled?: () => boolean): Promise<Readonly<RemoteConfigResponse> | undefined>;
declare function enterDormantState(_error?: unknown, options?: SDKInitOptions): Promise<void>;
export declare const cleanupFailedInitialization: typeof enterDormantState;
export {};
