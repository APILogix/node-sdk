import type { SDKInitOptions, SdkIdentityConfig } from '../types/config.js';
import { SecurityScrubber } from '../processors/security-scrubber.js';
export type ResourceValue = string | number | boolean;
export type ResourceContext = Readonly<Record<string, ResourceValue>>;
/** Scalar, bounded, getter-free context. Environment secrets and command lines are never collected. */
export declare function sanitizeResourceAttributes(input: unknown, scrubber?: SecurityScrubber | null): Record<string, ResourceValue>;
/** Capture explicit deployment labels once per initialization, not per event. */
export declare function captureResourceOverrides(options: SDKInitOptions): ResourceContext;
export declare function resolveResourceContext(detected: ResourceContext, overrides: ResourceContext, identity: SdkIdentityConfig, application?: {
    readonly name?: string;
    readonly version?: string;
}): ResourceContext;
export declare function removeResourceAuthValue(resource: ResourceContext, apiKey: string): ResourceContext;
