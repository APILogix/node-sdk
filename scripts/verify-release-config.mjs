// Release gate: npm publish must never ship an SDK whose production ingest
// origin is empty, non-HTTPS, loopback/localhost, port 0, or includes a path.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const EXPECTED_ROUTE_PATHS = Object.freeze({
    traces: '/api/v1/traces',
    requests: '/api/v1/requests',
    spans: '/api/v1/spans',
    errors: '/api/v1/errors',
    metrics: '/api/v1/metrics',
    logs: '/api/v1/logs',
    profiles: '/api/v1/profiles',
    events: '/api/v1/events',
    crons: '/api/v1/checkins',
})

function isDisallowedHost(hostname) {
    const host = hostname.toLowerCase()
    return (
        host === 'localhost' ||
        host.endsWith('.localhost') ||
        host === '[::1]' ||
        host === '0.0.0.0' ||
        host.startsWith('127.')
    )
}

/** Validate a bare production HTTPS origin (no path, trailing slash, query, hash, creds, localhost, or port 0). */
export function assertReleaseOrigin(label, value) {
    if (typeof value !== 'string' || value.trim().length === 0) {
        throw new Error(`${label} must be set to a valid production HTTPS origin (currently empty)`)
    }
    if (value !== value.trim()) {
        throw new Error(`${label} must not have leading or trailing whitespace: '${value}'`)
    }
    let url
    try { url = new URL(value) } catch { throw new Error(`${label} is not an absolute URL: '${value}'`) }
    if (
        url.protocol !== 'https:' ||
        url.port === '0' ||
        /^https:\/\/[^/?#]+:0+$/i.test(value) ||
        url.username ||
        url.password ||
        isDisallowedHost(url.hostname)
    ) {
        throw new Error(`${label} must use a production HTTPS origin without loopback or port 0: '${value}'`)
    }
    if (url.pathname !== '/' || url.search || url.hash || value !== url.origin) {
        throw new Error(`${label} must be a bare origin with no path, trailing slash, query, or fragment: '${value}'`)
    }
    return url
}

/** Validate a resolved route URL against the verified production origin. */
export function assertReleaseRouteUrl(label, value, expectedOrigin, expectedPath) {
    if (typeof value !== 'string' || value.trim().length === 0) {
        throw new Error(`${label} must be a non-empty HTTPS URL: '${value}'`)
    }
    let url
    try { url = new URL(value) } catch { throw new Error(`${label} is not an absolute URL: '${value}'`) }
    if (
        url.protocol !== 'https:' ||
        url.port === '0' ||
        /^https:\/\/[^/?#]+:0+/i.test(value) ||
        url.username ||
        url.password ||
        isDisallowedHost(url.hostname)
    ) {
        throw new Error(`${label} must use a production HTTPS origin without loopback or port 0: '${value}'`)
    }
    if (url.search || url.hash || url.origin !== expectedOrigin || url.pathname !== expectedPath) {
        throw new Error(`${label} does not match expected origin ${expectedOrigin}${expectedPath}: '${value}'`)
    }
    return url
}

/** Validate source and built defaults together. Throws Error on any violation. */
export function validateReleaseConfig(defaultsTs, built) {
    const match = defaultsTs.match(/PRODUCTION_INGEST_ORIGIN = '([^']*)'/)
    if (!match) {
        throw new Error('could not read PRODUCTION_INGEST_ORIGIN from src/constants/defaults.ts')
    }
    const prodOrigin = match[1]
    const verified = assertReleaseOrigin('PRODUCTION_INGEST_ORIGIN', prodOrigin)

    const routeMatches = defaultsTs.matchAll(/url:\s*(?:`([^`]+)`|'([^']+)')/g)
    for (const routeMatch of routeMatches) {
        const url = routeMatch[1] || routeMatch[2]
        if (/localhost|127\.0\.0\.1|:0\b/.test(url)) {
            throw new Error(`Found prohibited release URL in route config: '${url}'`)
        }
    }
    if (built.PRODUCTION_INGEST_ORIGIN !== prodOrigin) {
        throw new Error('built and source PRODUCTION_INGEST_ORIGIN disagree; rebuild first')
    }
    if (built.BACKEND_BASE_URL !== prodOrigin) {
        throw new Error('built BACKEND_BASE_URL does not match PRODUCTION_INGEST_ORIGIN; rebuild first')
    }
    const routes = Object.entries(EXPECTED_ROUTE_PATHS)
    for (const [route, routePath] of routes) {
        assertReleaseRouteUrl(
            `DEFAULT_TRANSPORT_ROUTES.${route}`,
            built.DEFAULT_TRANSPORT_ROUTES?.[route]?.url,
            verified.origin,
            routePath,
        )
    }
    return { prodOrigin, routeCount: routes.length }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
    const root = process.cwd()
    try {
        const defaultsTs = fs.readFileSync(path.join(root, 'src', 'constants', 'defaults.ts'), 'utf8')
        const built = await import(pathToFileURL(path.join(root, 'dist/constants/defaults.js')).href)
        const { prodOrigin, routeCount } = validateReleaseConfig(defaultsTs, built)
        console.log(`release check ok — PRODUCTION_INGEST_ORIGIN=${prodOrigin} and all ${routeCount} resolved routes verified`)
    } catch (err) {
        console.error(`release check FAILED: ${err instanceof Error ? err.message : String(err)}`)
        process.exit(1)
    }
}
