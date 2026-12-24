import { pathToFileURL } from 'node:url'
import fs from 'node:fs'
import path from 'node:path'

import esbuild from 'esbuild'

const root = process.cwd()
const outdir = path.join(root, 'dist', 'cjs')
const srcdir = path.join(root, 'src')

fs.rmSync(outdir, { recursive: true, force: true })

// Non-bundling transform: every source module becomes its own CJS file,
// mirroring the tsc ESM output structure one-to-one.
const entryPoints = []
const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(full)
        else if (entry.name.endsWith('.ts')) entryPoints.push(full)
    }
}
walk(srcdir)

await esbuild.build({
    entryPoints,
    outbase: srcdir,
    outdir,
    format: 'cjs',
    platform: 'node',
    target: 'node18.19',
    packages: 'external',
    sourcemap: false,
    logLevel: 'warning',
})

// Node treats files under the root package ("type": "module") as ESM;
// this marker makes require() load dist/cjs as CommonJS.
fs.writeFileSync(
    path.join(outdir, 'package.json'),
    JSON.stringify({ type: 'commonjs' }, null, 4) + '\n',
)

const emitted = fs
    .readdirSync(outdir, { recursive: true })
    .filter((f) => f.endsWith('.js'))

function safeWriteFileSync(filepath, content) {
    for (let i = 0; i < 10; i++) {
        try {
            fs.writeFileSync(filepath, content)
            return
        } catch (err) {
            if (i === 9) throw err
            const delay = (i + 1) * 50
            const start = Date.now()
            while (Date.now() - start < delay) { /* Bounded retry for transient OneDrive/AV file locks. */ }
        }
    }
}

// esbuild cannot translate import.meta into CJS (emits `const import_meta = {}`,
// making import.meta.url undefined). In CJS the module URL is __filename.
const emptyImportMeta = 'const import_meta = {};'
const shimmedImportMeta =
    "const import_meta = { url: pathToFileURL(__filename).href };"
let shimmed = 0
for (const file of emitted) {
    const p = path.join(outdir, file)
    let code = fs.readFileSync(p, 'utf8')
    if (!code.includes(emptyImportMeta)) continue
    code = code.split(emptyImportMeta).join(shimmedImportMeta)
    const strictMatch = code.match(/^(?:'use strict'|"use strict");?\r?\n/)
    if (strictMatch) {
        code = `${strictMatch[0]}const { pathToFileURL } = require('node:url');\n` + code.slice(strictMatch[0].length)
    } else {
        code = `const { pathToFileURL } = require('node:url');\n` + code
    }
    safeWriteFileSync(p, code)
    shimmed++
}
if (shimmed === 0) {
    console.error('CJS build violation: expected import.meta shims were not applied')
    process.exit(1)
}

// Sanity: CJS output must not contain ESM export syntax (esbuild contract).
for (const file of emitted) {
    const code = fs.readFileSync(path.join(outdir, file), 'utf8')
    if (/^export (default |const |let |var |function |class |\{)/m.test(code)) {
        console.error(`CJS build violation: ESM export syntax in dist/cjs/${file}`)
        process.exit(1)
    }
}

const count = emitted.length
const entryOk =
    fs.existsSync(path.join(outdir, 'index.js')) &&
    fs.existsSync(path.join(outdir, 'light.js')) &&
    fs.existsSync(path.join(outdir, 'profiling.js')) &&
    fs.existsSync(path.join(outdir, 'source-maps.js')) &&
    fs.existsSync(path.join(outdir, 'register.js')) &&
    fs.existsSync(path.join(outdir, 'internals.js')) &&
    fs.existsSync(path.join(outdir, 'transport', 'serialization-worker.js'))
if (!entryOk || count < 50) {
    console.error(`CJS build incomplete: ${count} files, entries ok=${entryOk}`)
    process.exit(1)
}

console.log(`build:cjs ok — ${count} files → ${pathToFileURL(outdir).href}`)
