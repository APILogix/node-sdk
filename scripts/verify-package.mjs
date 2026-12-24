// Prepack gate: npm publish/pack must never ship a package without runtime code.
// This guards against the 3.3.2 release failure (tarball contained only READMEs).
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const fail = (msg) => {
    console.error(`prepack check FAILED: ${msg}`)
    process.exit(1)
}

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))

// 1. ESM build artifacts (tsc) must exist and be non-trivial.
for (const rel of [
    'dist/index.js',
    'dist/index.d.ts',
    'dist/light.js',
    'dist/light.d.ts',
    'dist/profiling.js',
    'dist/profiling.d.ts',
    'dist/source-maps.js',
    'dist/source-maps.d.ts',
    'dist/register.js',
    'dist/register.d.ts',
    'dist/internals.js',
    'dist/internals.d.ts',
]) {
    const p = path.join(root, rel)
    if (!fs.existsSync(p)) fail(`missing ${rel} — run "npm run build" first`)
    if (fs.statSync(p).size < 100) fail(`${rel} is suspiciously small`)
}

// 2. CJS build artifacts (esbuild) must exist for every export condition.
for (const rel of [
    'dist/cjs/index.js',
    'dist/cjs/light.js',
    'dist/cjs/profiling.js',
    'dist/cjs/source-maps.js',
    'dist/cjs/register.js',
    'dist/cjs/internals.js',
    'dist/cjs/transport/serialization-worker.js',
]) {
    const p = path.join(root, rel)
    if (!fs.existsSync(p)) fail(`missing ${rel} — run "npm run build" first`)
}

const cjsPkg = path.join(root, 'dist', 'cjs', 'package.json')
if (!fs.existsSync(cjsPkg) || JSON.parse(fs.readFileSync(cjsPkg, 'utf8')).type !== 'commonjs') {
    fail('dist/cjs/package.json missing or not {"type":"commonjs"}')
}

// 3. Volume sanity: a real build emits the full source tree (171 modules).
let jsCount = 0
const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) walk(path.join(dir, entry.name))
        else if (entry.name.endsWith('.js')) jsCount++
    }
}
walk(path.join(root, 'dist'))
if (jsCount < 100) fail(`dist contains only ${jsCount} .js files — build is incomplete`)

// 4. Version consistency between package.json and src/constants/version.ts.
const versionTs = fs.readFileSync(path.join(root, 'src', 'constants', 'version.ts'), 'utf8')
    .match(/SDK_VERSION = '([^']+)'/)?.[1]
if (!versionTs || versionTs !== pkg.version) {
    fail(`version mismatch: package.json=${pkg.version} vs src/constants/version.ts=${versionTs}`)
}

console.log(`prepack check ok — @lynktrace/node@${pkg.version}, ${jsCount} .js files, ESM + CJS present`)
