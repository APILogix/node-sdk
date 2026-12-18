import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import ts from 'typescript'

// Compile the exact data embedded in the offline inspector, including nested
// excess-property checks, without leaving a generated fixture in the checkout.
const html = readFileSync(new URL('../sdk-events.html', import.meta.url), 'utf8')
const json = html.match(/<script id="samples" type="application\/json">([\s\S]*?)<\/script>/)?.[1]
assert.ok(json, 'Missing sample events')
const samples = JSON.parse(json)
const types = samples.map(event => event.type)
assert.equal(new Set(types).size, samples.length)
const keys = Object.fromEntries(types.map(type => [type, true]))
const source = `import type { SDKEvent } from './src/types/event.js'
const events = ${json} satisfies SDKEvent[]
const coverage = ${JSON.stringify(keys)} satisfies Record<SDKEvent['type'], true>`
const file = resolve('sdk-events.audit.ts')
const options = {
  module: ts.ModuleKind.NodeNext, target: ts.ScriptTarget.ESNext, strict: true,
  exactOptionalPropertyTypes: true, noEmit: true, skipLibCheck: true, types: ['node'],
}
const host = ts.createCompilerHost(options)
const original = host.getSourceFile.bind(host)
host.getSourceFile = (path, ...args) => resolve(path) === file
  ? ts.createSourceFile(file, source, options.target, true)
  : original(path, ...args)
const program = ts.createProgram([file], options, host)
const diagnostics = ts.getPreEmitDiagnostics(program)
assert.equal(diagnostics.length, 0, ts.formatDiagnostics(diagnostics, host))
console.log('Schema coverage verified for', types.join(', '))
