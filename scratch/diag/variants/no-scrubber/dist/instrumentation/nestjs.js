/**
 * NestJS Core Instrumentation — auto-instrumentation for @nestjs/core.
 */
import { NestInstrumentation as OTelNestInstrumentation } from '@opentelemetry/instrumentation-nestjs-core';
export function createNestJSInstrumentation(enabled) {
    if (!enabled)
        return null;
    try {
        return new OTelNestInstrumentation();
    }
    catch {
        return null;
    }
}
export { OTelNestInstrumentation, OTelNestInstrumentation as NestInstrumentation };
