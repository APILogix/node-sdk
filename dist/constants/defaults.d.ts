import { SAFETY_CEILINGS } from './limits.js';
import type { NormalizedRemoteConfig, SdkIdentityConfig, FeaturesConfig, SamplingConfig, TransportRemoteConfig, LimitsConfig, KillswitchesConfig, PrivacyConfig, InstrumentationConfig, EntitlementsConfig, ConfigMeta, OfflineQueueConfig, ProfilingConfig, ErrorsConfig, TracingConfig, MetricsConfig, LogsConfig, CronsConfig, TransportRouteName, TransportRouteConfig } from '../types/config.js';
/** Set before release; verify-release-config.mjs must fail until this is a valid production HTTPS origin. */
export declare const PRODUCTION_INGEST_ORIGIN = "";
/** Default backend origin resolved from PRODUCTION_INGEST_ORIGIN (empty until configured). */
export declare const BACKEND_BASE_URL = "";
/** Log the missing ingest origin error at most once per process (unless reset in tests). */
export declare function logMissingIngestOriginOnce(logError: (message: string) => void): void;
/** @internal */
export declare function resetMissingIngestOriginLog(): void;
/** Resolve the control-plane origin with support for environment overrides. */
export declare function resolveApiBaseUrl(): string;
/** Resolved API origin shared by startup, refresh, and default ingestion routes. */
export declare const DEFAULT_API_BASE_URL: string;
export { SAFETY_CEILINGS };
export declare const DEFAULT_SDK_IDENTITY: Readonly<SdkIdentityConfig>;
export declare const DEFAULT_FEATURES: Readonly<FeaturesConfig>;
export declare const DEFAULT_SAMPLING: Readonly<SamplingConfig>;
export declare const DEFAULT_TRANSPORT_ROUTES: Readonly<Record<TransportRouteName, TransportRouteConfig>>;
export declare const DEFAULT_TRANSPORT: Readonly<TransportRemoteConfig>;
export declare const DEFAULT_OFFLINE_QUEUE: Readonly<OfflineQueueConfig>;
export declare const DEFAULT_PROFILING: Readonly<ProfilingConfig>;
export declare const DEFAULT_ERRORS: Readonly<ErrorsConfig>;
export declare const DEFAULT_TRACING: Readonly<TracingConfig>;
export declare const DEFAULT_METRICS: Readonly<MetricsConfig>;
export declare const DEFAULT_LOGS: Readonly<LogsConfig>;
export declare const DEFAULT_CRONS: Readonly<CronsConfig>;
export declare const DEFAULT_LIMITS: Readonly<LimitsConfig>;
export declare const DEFAULT_KILLSWITCHES: Readonly<KillswitchesConfig>;
export declare const IMMUTABLE_FLOOR_HEADERS: readonly string[];
export declare const IMMUTABLE_FLOOR_FIELDS: readonly string[];
export declare const DEFAULT_PRIVACY: Readonly<PrivacyConfig>;
export declare const DEFAULT_INSTRUMENTATION: Readonly<InstrumentationConfig>;
export declare const DEFAULT_ENTITLEMENTS: Readonly<EntitlementsConfig>;
export declare const DEFAULT_META: Readonly<ConfigMeta>;
/**
 * Single authoritative immutable composite default snapshot.
 * Deep frozen at process initialization.
 */
export declare const DEFAULT_REMOTE_CONFIG: Readonly<NormalizedRemoteConfig>;
/** Safe defaults alias */
export declare const SAFE_CONFIG_DEFAULTS: Readonly<NormalizedRemoteConfig>;
