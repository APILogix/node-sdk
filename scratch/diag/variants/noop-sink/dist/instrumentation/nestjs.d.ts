/**
 * NestJS Core Instrumentation — auto-instrumentation for @nestjs/core.
 */
import { NestInstrumentation as OTelNestInstrumentation } from '@opentelemetry/instrumentation-nestjs-core';
export declare function createNestJSInstrumentation(enabled: boolean): OTelNestInstrumentation | null;
export { OTelNestInstrumentation, OTelNestInstrumentation as NestInstrumentation };
