import type { PrivacyCaptureConfig } from '../types/config.js';
export interface SQLiteInstrumentationOptions {
    enabled: boolean;
    captureQueries?: boolean;
    captureParams?: boolean;
}
export declare function createSQLiteInstrumentation(enabled: boolean, options?: Partial<SQLiteInstrumentationOptions>, captureConfig?: PrivacyCaptureConfig): {
    enable: () => void;
    disable: () => void;
    teardown: () => void;
} | null;
