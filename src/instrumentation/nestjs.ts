/**
 * NestJS Core Instrumentation — auto-instrumentation for @nestjs/core.
 */

import { NestInstrumentation as OTelNestInstrumentation } from '@opentelemetry/instrumentation-nestjs-core'

export function createNestJSInstrumentation(
  enabled: boolean,
): OTelNestInstrumentation | null {
  if (!enabled) return null

  try {
    return new OTelNestInstrumentation()
  } catch {
    return null
  }
}

export { OTelNestInstrumentation, OTelNestInstrumentation as NestInstrumentation }
