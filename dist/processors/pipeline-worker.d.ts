import type { SDKEvent, EventMetadata } from '../types/event.js';
import type { PrivacyConfig } from '../types/config.js';
export interface PipelineBatch {
    id: number;
    config?: {
        privacy: PrivacyConfig;
        metadata: EventMetadata;
    } | undefined;
    events: SDKEvent[];
    labels?: (object | undefined)[] | undefined;
    sharedLabel?: object | undefined;
}
