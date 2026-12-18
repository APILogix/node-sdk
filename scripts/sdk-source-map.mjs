// Rebuild the audit appendix from the current sources, without importing the SDK.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import ts from 'typescript'

const files = dir => readdirSync(dir, { recursive: true })
  .filter(name => name.endsWith('.ts') && !name.endsWith('.d.ts'))
  .map(name => join(dir, name).split(sep).join('/')).sort()
const sources = files('src')
const tests = files('tests')
const callers = new Map(sources.map(name => [name, new Set()]))
const rows = []
const operations = new Set([
  'setTimeout', 'setInterval', 'setImmediate', 'addEventListener', 'on', 'once',
  'addListener', 'prependListener', 'clearInterval', 'clearTimeout', 'off', 'removeListener',
  'removeEventListener', 'push', 'shift', 'unshift', 'stringify', 'parse', 'structuredClone',
  'patch', 'unpatch', 'register', 'shutdown', 'destroy', 'flush', 'close', 'abort',
])
for (const path of [...sources, ...tests]) {
  const sf = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true)
  const names = new Set()
  const calls = new Map()
  const mark = (key, node) => {
    if (!calls.has(key)) calls.set(key, new Set())
    calls.get(key).add(sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1)
  }
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const spec = node.moduleSpecifier?.text
      if (spec?.startsWith('.')) {
        const target = relative('.', resolve(dirname(path), spec.replace(/\.js$/, '.ts'))).split(sep).join('/')
        callers.get(target)?.add(path)
      }
    }
    if (path.startsWith('src/')) {
      if (node.modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword)) {
        if (node.name) names.add(node.name.getText(sf))
        if (ts.isVariableStatement(node)) for (const decl of node.declarationList.declarations) names.add(decl.name.getText(sf))
      }
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        const expr = node.expression
        const name = ts.isPropertyAccessExpression(expr) ? expr.name.text : expr.text
        if (operations.has(name) || /Sync$/.test(name) || (ts.isNewExpression(node) && ['Map', 'Set', 'Worker'].includes(name))) {
          mark(name, node)
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  if (callers.has(path)) rows.push({ path, names, calls })
}
const lines = [
  '# SDK source inventory',
  '',
  `Scanned ${sources.length} source files and ${tests.length} TypeScript test and fixture files. Regenerate with node scripts/sdk-source-map.mjs.`,
  '',
  'Names are directly exported declarations. The test column counts static relative imports and re-exports from the test tree. It excludes indirect coverage. Selected calls and constructors show where to review allocation, serialization, timers, listeners, synchronous I/O and cleanup. A match alone does not imply a defect.',
  '',
  '|Source|Declarations|Direct test files|Selected operations and line numbers|',
  '|---|---|---:|---|',
]
for (const { path, names, calls } of rows) {
  const direct = [...callers.get(path)].filter(p => p.startsWith('tests/')).length
  const marks = [...calls].map(([name, lines]) => name + ' ' + [...lines].join(', ')).join('<br>')
  lines.push(`|[${path}](${path})|${[...names].join(', ')}|${direct}|${marks}|`)
}
writeFileSync('SDK_SOURCE_MAP.md', lines.join('\n') + '\n')
console.log(lines[2])
