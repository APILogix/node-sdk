// Release gate: npm publish must never ship an SDK whose control plane
// targets a local backend (localhost/127.0.0.1) or a plaintext http origin.
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const fail = (msg) => {
    console.error(`release check FAILED: ${msg}`)
    process.exit(1)
}

const defaultsTs = fs.readFileSync(path.join(root, 'src', 'constants', 'defaults.ts'), 'utf8')
const backendUrl = defaultsTs.match(/BACKEND_BASE_URL = '([^']+)'/)?.[1]
if (!backendUrl) fail('could not read BACKEND_BASE_URL from src/constants/defaults.ts')
if (!/^https:\/\/(?!localhost|127\.0\.0\.1)/.test(backendUrl)) {
    fail(
        `BACKEND_BASE_URL is '${backendUrl}' — releases must target the production https origin. ` +
        'Point it back at the production control plane before publishing.',
    )
}
console.log(`release check ok — BACKEND_BASE_URL=${backendUrl}`)
