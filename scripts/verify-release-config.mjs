// Release gate: npm publish must never ship an SDK whose control plane
// targets a local backend (localhost/127.0.0.1) or a plaintext http origin.
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const root = process.cwd()
const fail = (msg) => {
    console.error(`release check FAILED: ${msg}`)
    process.exit(1)
}

const defaultsTs = fs.readFileSync(path.join(root, 'src', 'constants', 'defaults.ts'), 'utf8')
const backendUrl = defaultsTs.match(/BACKEND_BASE_URL = '([^']+)'/)?.[1]
if (!backendUrl) fail('could not read BACKEND_BASE_URL from src/constants/defaults.ts')
function assertReleaseUrl(label, value) {
    let url
    try { url = new URL(value) } catch { fail(`${label} is not an absolute URL: '${value}'`) }
    const host = url.hostname.toLowerCase()
    if (url.protocol !== 'https:' || url.port === '0' || url.username || url.password ||
        host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' ||
        host === '0.0.0.0' || host.startsWith('127.')) {
        fail(`${label} must use a production HTTPS origin without loopback or port 0: '${value}'`)
    }
    return url
}
const backend = assertReleaseUrl('BACKEND_BASE_URL', backendUrl)

const routeMatches = defaultsTs.matchAll(/url:\s*(?:`([^`]+)`|'([^']+)')/g)
for (const match of routeMatches) {
    const url = match[1] || match[2]
    if (/localhost|127\.0\.0\.1|:0\b/.test(url)) {
        fail(`Found prohibited release URL in route config: '${url}'`)
    }
}
const built = await import(pathToFileURL(path.join(root, 'dist/constants/defaults.js')).href)
if (built.BACKEND_BASE_URL !== backendUrl) fail('built and source control-plane origins disagree; rebuild first')
const expectedRoutes = ['traces', 'requests', 'spans', 'errors', 'metrics', 'logs', 'profiles', 'events', 'crons']
for (const route of expectedRoutes) {
    const url = assertReleaseUrl(`DEFAULT_TRANSPORT_ROUTES.${route}`, built.DEFAULT_TRANSPORT_ROUTES[route]?.url)
    if (url.origin !== backend.origin) fail(`default route ${route} does not target the production origin`)
}
console.log(`release check ok — BACKEND_BASE_URL=${backendUrl} and all ${expectedRoutes.length} resolved routes verified`)
