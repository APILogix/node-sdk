import { getLogger } from './logger.js'

export function isSupportedNodeRuntime(version = process.versions.node): boolean {
  const [major = 0, minor = 0] = version.replace(/^v/, '').split('.').map(Number)
  return (major === 20 && minor >= 19) || (major === 22 && minor >= 12) || major > 22
}

/** An explicit guard also diagnoses runtimes where require(ESM) silently skips hooks. */
export function checkNodeRuntime(version = process.versions.node): boolean {
  if (isSupportedNodeRuntime(version)) return true
  getLogger().error(`Unsupported Node.js ${version}. LynkTrace requires Node.js >=20.19.0 <21 or >=22.12.0.`, {
    nodeVersion: version, code: 'ERR_UNSUPPORTED_NODE_VERSION',
  })
  return false
}

/** Keep lazy public factories and auto-instrumentation diagnostics consistent. */
export function requireWithDiagnostics<T = any>(requireModule: (id: string) => any, specifier: string): T {
  if (!checkNodeRuntime()) {
    throw Object.assign(new Error('LynkTrace requires Node.js >=20.19.0 <21 or >=22.12.0'), {
      code: 'ERR_UNSUPPORTED_NODE_VERSION',
    })
  }
  try {
    return requireModule(specifier) as T
  } catch (error: any) {
    if (error?.code === 'ERR_REQUIRE_ESM' || error?.code === 'ERR_REQUIRE_ASYNC_MODULE') {
      getLogger().error(
        `Cannot synchronously load instrumentation '${specifier}' on Node.js ${process.version}. ` +
          'Use Node.js >=20.19.0 <21 or >=22.12.0; modules using top-level await require ESM loader hooks.',
        { specifier, nodeVersion: process.version, error: error.message }
      )
    }
    throw error
  }
}
