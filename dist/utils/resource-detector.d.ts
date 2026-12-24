/**
 * Resource Detector — automatically discovers runtime, host, and container
 * metadata for attaching to telemetry events.
 *
 * Detects:
 * - Node.js runtime version
 * - OS type, platform, architecture
 * - Hostname and process info
 * - Container ID (Docker/K8s via /proc/self/cgroup)
 * - Kubernetes metadata (via environment variables)
 * - Cloud provider hints (via well-known env vars)
 *
 * The SDK selects safe host/process fields and parses OTel environment labels
 * without logging raw input. OTel supplies OS and service-instance detection.
 */
type Resource = import('@opentelemetry/resources').Resource;
export interface ResourceAttributes {
    /** SDK telemetry source */
    readonly 'telemetry.sdk.name': string;
    readonly 'telemetry.sdk.version': string;
    readonly 'telemetry.sdk.language': string;
    /** Process info */
    readonly 'process.runtime.name': string;
    readonly 'process.runtime.version': string;
    readonly 'process.pid': number;
    /** Host info */
    readonly 'host.name': string;
    readonly 'host.arch': string;
    readonly 'os.type': string;
    readonly 'os.platform': string;
    readonly 'os.version': string;
    readonly 'host.cpu_count': number;
    readonly 'host.total_memory_mb': number;
    /** Container (optional) */
    readonly 'container.id'?: string;
    /** Kubernetes (optional) */
    readonly 'k8s.pod.name'?: string;
    readonly 'k8s.namespace.name'?: string;
    readonly 'k8s.node.name'?: string;
    readonly 'k8s.deployment.name'?: string;
    /** Cloud (optional) */
    readonly 'cloud.provider'?: string;
    readonly 'cloud.region'?: string;
    readonly 'cloud.availability_zone'?: string;
    readonly 'cloud.account.id'?: string;
    readonly 'host.id'?: string;
    readonly 'k8s.pod.uid'?: string;
    readonly 'k8s.container.name'?: string;
    readonly 'service.name'?: string;
    readonly 'service.version'?: string;
    readonly 'service.namespace'?: string;
    readonly 'service.instance.id'?: string;
    readonly 'deployment.environment.name'?: string;
    /** Serverless & Container (optional) */
    readonly 'faas.name'?: string;
    readonly 'cloud.platform'?: string;
    readonly 'container.runtime'?: string;
    readonly [key: string]: unknown;
}
export interface MetadataDetectionOptions {
    enabled?: boolean;
    /** Explicit endpoint override for controlled deployments and metadata mocks. */
    metadataBaseUrl?: string;
    /** VM provider hint when the environment does not advertise its provider. */
    provider?: 'aws' | 'gcp' | 'azure';
    /** Total lookup budget; capped at 300ms across all requests and body reads. */
    timeoutMs?: number;
    /** Injectable local DMI boundary; values are bounded to 1KB before parsing. */
    readDmiFile?: (filename: string, signal: AbortSignal) => Promise<string>;
    /** Skip loading @opentelemetry/resources (used by light mode). Default: true. */
    useOtelResources?: boolean;
}
/** Recognize cloud VM firmware hints without classifying arbitrary Hyper-V as Azure. */
export declare function detectCloudProviderFromDmi(vendor: string, product: string, assetTag: string): 'aws' | 'gcp' | 'azure' | undefined;
/** Resolve VM/task metadata within one budget, without probing unhinted hosts or serverless runtimes. */
export declare function detectResourcesAsync(sdkVersion: string, fetchImpl?: typeof fetch, options?: MetadataDetectionOptions): Promise<ResourceAttributes>;
/**
 * Detect resource attributes. Results are cached — detection happens once.
 */
export declare function detectResources(sdkVersion: string, useOtelResources?: boolean): ResourceAttributes;
/**
 * Reset cached resources — for testing or reinit.
 * @internal
 */
export declare function resetResourceCache(): void;
/**
 * Detect and create an OTel Resource with all available metadata.
 * Merges host, process, service, container, cloud, and K8s attributes.
 * Results are cached — detection happens once.
 *
 * @param service - Service name
 * @param version - Service version (release)
 * @param environment - Deployment environment
 * @param sdkVersion - SDK version string
 */
export declare function detectOtelResource(service: string, version: string, environment: string, sdkVersion: string): Resource;
/** Parse both cgroup generations and mountinfo without relying on the host OS in tests. */
export declare function detectContainerIdFromProc(cgroup: string, mountinfo?: string): string | undefined;
export {};
