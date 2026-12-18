import fs from 'node:fs'
import path from 'node:path'

const sdkNodeDir = path.resolve('sdk-node')
const parentDir = path.resolve('.')
const targetFile = path.join(parentDir, 'temp_sdk_node_core_codebase.md')

console.log(`Scanning SDK codebase in: ${sdkNodeDir}`)
console.log(`Target markdown output: ${targetFile}`)

// Define categories and file matchers
const CATEGORIES = [
  {
    id: 'config-build',
    title: '1. Project Configuration & Build System',
    description: 'Package definitions, TypeScript compiler configs, CJS bundling scripts, and release integrity gates.',
    match: (rel) => rel.startsWith('scripts/') || ['package.json', 'tsconfig.json', 'tsconfig.test.json'].includes(rel)
  },
  {
    id: 'entrypoints',
    title: '2. SDK Entry Points & Public Interfaces',
    description: 'Root modules, public exports, CJS/ESM interop shims, early registration hook, and internal symbols.',
    match: (rel) => ['src/index.ts', 'src/register.ts', 'src/internals.ts', 'src/index.html'].includes(rel)
  },
  {
    id: 'core',
    title: '3. Core Engine, Lifecycle & Initialization',
    description: 'Client state machine, remote config loading, adaptive rate limiting, shutdown coordination, and fail-open guarantees.',
    match: (rel) => rel.startsWith('src/core/')
  },
  {
    id: 'capture',
    title: '4. Public Capture APIs',
    description: 'Manual telemetry ingestion APIs for exceptions, requests, messages, metrics, cron check-ins, profiles, and custom events.',
    match: (rel) => rel.startsWith('src/capture/')
  },
  {
    id: 'tracing',
    title: '5. Tracing, Spans & OpenTelemetry Engine',
    description: 'W3C trace context propagation, distributed tracing, database child spans, trace aggregators, and OTel provider integration.',
    match: (rel) => rel.startsWith('src/tracing/')
  },
  {
    id: 'subsystems',
    title: '6. Telemetry Subsystems',
    description: 'Independent subsystems for error tracking, tracing, logging, metrics, profiling, crons, and runtime health.',
    match: (rel) => rel.startsWith('src/subsystems/')
  },
  {
    id: 'transport',
    title: '7. Transport, Batching & Quota Management',
    description: 'Multi-route multiplexed HTTP transport, worker serialization pool, connection manager, retry backoff, and circuit breakers.',
    match: (rel) => rel.startsWith('src/transport/')
  },
  {
    id: 'storage',
    title: '8. Persistence, Disk Spooling & Offline Queuing',
    description: 'Durable event spools, crash dump writers, synchronous exit flushes, read-only degradation, and restart replay.',
    match: (rel) => rel.startsWith('src/storage/')
  },
  {
    id: 'processors',
    title: '9. Processors, Scrubbers & Data Sanitization',
    description: 'PII scrubbing with immutable floor protections, breadcrumbs ring buffers, source-context extractors, and stack-trace normalizers.',
    match: (rel) => rel.startsWith('src/processors/')
  },
  {
    id: 'instrumentation',
    title: '10. Auto-Instrumentation & Framework Integrations',
    description: 'Automatic patching for HTTP, Express, Fastify, NestJS, databases (Postgres, MySQL, Mongo, Redis, DynamoDB), ORMs, and message queues.',
    match: (rel) => rel.startsWith('src/instrumentation/')
  },
  {
    id: 'metrics',
    title: '11. Metrics Aggregation & Export',
    description: 'Metrics collectors, cardinality governors, percentiles calculation, and OpenTelemetry Metrics integration.',
    match: (rel) => rel.startsWith('src/metrics/')
  },
  {
    id: 'plugins',
    title: '12. SDK Plugins & Lifecycle Hooks',
    description: 'Plugin manager and default plugins for console interception, uncaught exceptions, and unhandled rejections.',
    match: (rel) => rel.startsWith('src/plugins/')
  },
  {
    id: 'serverless',
    title: '13. Serverless & Cloud Function Handlers',
    description: 'Adapters for AWS Lambda, Google Cloud Functions, Azure Functions, and Cloudflare Workers.',
    match: (rel) => rel.startsWith('src/serverless/')
  },
  {
    id: 'session',
    title: '14. Session & User Context Management',
    description: 'User context isolation, session tracking, and tenant attribution.',
    match: (rel) => rel.startsWith('src/session/')
  },
  {
    id: 'analysis',
    title: '15. Runtime Analysis & Profiling Reports',
    description: 'Static and runtime analysis coordinator, health metrics, and automated performance reports.',
    match: (rel) => rel.startsWith('src/analysis/')
  },
  {
    id: 'utils',
    title: '16. Utilities & Hardware Detectors',
    description: 'cgroup v1/v2 memory limit detectors, CPU/GPU monitors, adaptive pressure state machines, UUIDv7 generators, and logging.',
    match: (rel) => rel.startsWith('src/utils/')
  },
  {
    id: 'constants',
    title: '17. Constants & Configuration Limits',
    description: 'Default configurations, immutable security floors, SDK version constants, and buffer capacity limits.',
    match: (rel) => rel.startsWith('src/constants/')
  },
  {
    id: 'types',
    title: '18. Type Definitions & Schemas',
    description: 'TypeScript interfaces, Zod schemas, event payloads, severity enums, and configuration contracts.',
    match: (rel) => rel.startsWith('src/types/')
  }
]

// Collect all relevant files
const filesToProcess = []

function addFile(relPath) {
  const fullPath = path.join(sdkNodeDir, relPath)
  if (!fs.existsSync(fullPath)) return
  const stat = fs.statSync(fullPath)
  if (!stat.isFile()) return
  const content = fs.readFileSync(fullPath, 'utf8')
  const lines = content.split('\n').length

  // Categorize
  let category = CATEGORIES.find(c => c.match(relPath))
  if (!category) {
    category = { id: 'other', title: '19. Miscellaneous Modules', description: 'Additional modules and helpers.', match: () => true }
  }

  // Extract a 1-line description if available
  let description = ''
  const docMatch = content.match(/\/\*\*[\s\S]*?\*\//)
  if (docMatch) {
    const cleanDoc = docMatch[0]
      .replace(/\/\*\*|\*\/|\*/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (cleanDoc.length > 5 && !cleanDoc.startsWith('@')) {
      description = cleanDoc.slice(0, 160)
    }
  }
  if (!description) {
    if (relPath.endsWith('.d.ts')) description = 'TypeScript type declarations.'
    else if (relPath.endsWith('.json')) description = 'Configuration and dependency manifest.'
    else if (relPath.endsWith('.html')) description = 'HTML dashboard/profiler view.'
    else if (relPath.includes('test')) description = 'Test configuration/harness.'
    else description = `Core module implementing ${path.basename(relPath, path.extname(relPath))} capabilities.`
  }

  // Language for fenced code block
  let lang = 'typescript'
  if (relPath.endsWith('.json')) lang = 'json'
  else if (relPath.endsWith('.mjs') || relPath.endsWith('.js')) lang = 'javascript'
  else if (relPath.endsWith('.html')) lang = 'html'

  filesToProcess.push({
    relPath,
    fullPath,
    size: stat.size,
    lines,
    category,
    description,
    lang,
    content
  })
}

// 1. Configs & Build scripts
const configFiles = [
  'package.json',
  'tsconfig.json',
  'tsconfig.test.json',
  'scripts/build-cjs.mjs',
  'scripts/verify-package.mjs',
  'scripts/verify-release-config.mjs'
]
for (const cfg of configFiles) addFile(cfg)

// 2. All src files
function walk(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true })
  // Sort alphabetically
  entries.sort((a, b) => a.name.localeCompare(b.name))
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      walk(full)
    } else if (entry.isFile()) {
      const rel = path.relative(sdkNodeDir, full).replace(/\\/g, '/')
      addFile(rel)
    }
  }
}
walk(path.join(sdkNodeDir, 'src'))

console.log(`Total files collected: ${filesToProcess.length}`)

// Calculate totals
const totalSize = filesToProcess.reduce((sum, f) => sum + f.size, 0)
const totalLines = filesToProcess.reduce((sum, f) => sum + f.lines, 0)
const totalKB = (totalSize / 1024).toFixed(1)

// Open write stream for markdown output
const outStream = fs.createWriteStream(targetFile, { encoding: 'utf8' })

// Helper to write
const write = (str) => outStream.write(str)

// Write Document Header
write(`# LynkTrace Node.js SDK — Complete Unified Core Codebase

> **File:** \`temp_sdk_node_core_codebase.md\`  
> **Package:** \`@lynktrace/node\` (v3.3.3)  
> **Repository Root:** \`sdk-node/\`  
> **Generated:** ${new Date().toISOString()}  
> **Total Source Files:** ${filesToProcess.length} files  
> **Total Lines of Code:** ${totalLines.toLocaleString()} lines  
> **Total Uncompressed Size:** ${totalKB} KB (${totalSize.toLocaleString()} bytes)  

---

## Architectural Overview

The **LynkTrace Node.js SDK** is an enterprise-grade observability, APM, error-tracking, distributed tracing, metrics, and remote-controlled telemetry pipeline designed specifically for production Node.js applications.

### Core Architectural Pillars
1. **Side-Effect-Free Import & Fast Boot:** Module import produces zero premature auto-instrumentation loading. All auto-instrumentations are loaded strictly when \`init()\` is called or via the \`--import @lynktrace/node/register\` preload hook.
2. **Fail-Open Invariant:** The SDK strictly never throws into, blocks, deadlocks, or crashes the host application. Every network failure, timeout, 429 quota exhaustion, or corrupted data degrades gracefully to memory-only or dormant mode.
3. **Bounded Initialization:** Startup adheres to a strict 3-second default timeout (\`initTimeoutMs\`) and supports \`nonBlocking: true\` for instant non-blocking boot.
4. **Authoritative Distributed Tracing:** OpenTelemetry-compliant W3C trace context propagation (\`traceparent\`, \`tracestate\`), single client span guarantees on HTTP/Axios/Undici, and deep database instrumentation (Postgres, Redis, MongoDB, MySQL, Cassandra, DynamoDB).
5. **Durable Crash Durability & Offline Queuing:** Uncaught exceptions and unhandled rejections trigger a synchronous disk spool flush (\`fs.writeSync\`) before attempting emergency network delivery.
6. **Immutable Privacy Floor:** Hardcoded security floor constants (\`IMMUTABLE_FLOOR_HEADERS\` and \`IMMUTABLE_FLOOR_FIELDS\`) enforce strict redaction of credentials, cookies, tokens, and payment card numbers regardless of remote configuration.

\`\`\`mermaid
flowchart TD
    subgraph Host ["Host Application"]
        App["Node.js Application"] -->|calls init()| Init["SDK init() & Lifecycle"]
        App -->|HTTP / DB / Queue| Auto["Auto-Instrumentation Hooks"]
        App -->|Manual capture| Capture["captureException / captureRequest / startSpan"]
    end

    subgraph Pipeline ["Telemetry Pipeline"]
        Auto --> Scrubber["Security Scrubber & PII Masker"]
        Capture --> Scrubber
        Scrubber --> Processor["Breadcrumbs & Normalizer"]
        Processor --> Adaptive["Adaptive Pressure Controller"]
        Adaptive --> Router["Multiplexed TransportRouter"]
    end

    subgraph Storage ["Durable Offline Layer"]
        Adaptive -.->|Spool on crash / 429| DiskSpool["Disk Spool / Local Storage"]
        DiskSpool -.->|Replay on boot| Router
    end

    subgraph Backend ["Remote Control & Ingestion"]
        Router -->|HTTPS Batches| Ingestion["Ingestion Backend /api/v1/*"]
        Init <-->|Fetch Config & Killswitches| RemoteConfig["Remote Config Controller"]
    end
\`\`\`

---

<a id="table-of-contents"></a>
## Table of Contents

`)

// Write Category TOC
let globalIndex = 1
for (const cat of CATEGORIES) {
  const catFiles = filesToProcess.filter(f => f.category.id === cat.id)
  if (catFiles.length === 0) continue

  const catLines = catFiles.reduce((s, f) => s + f.lines, 0)
  const catKB = (catFiles.reduce((s, f) => s + f.size, 0) / 1024).toFixed(1)

  write(`### [${cat.title}](#category-${cat.id}) (${catFiles.length} files, ${catLines.toLocaleString()} lines, ${catKB} KB)\n\n`)
  write(`*${cat.description}*\n\n`)
  write(`| # | File Path | Size | Lines | Description |\n`)
  write(`| :--- | :--- | :--- | :--- | :--- |\n`)

  for (const f of catFiles) {
    const anchor = f.relPath.toLowerCase().replace(/[^a-z0-9_-]/g, '-')
    const sizeStr = f.size > 1024 ? `${(f.size / 1024).toFixed(1)} KB` : `${f.size} B`
    write(`| ${globalIndex++} | [\`${f.relPath}\`](#file-${anchor}) | ${sizeStr} | ${f.lines} | ${f.description} |\n`)
  }
  write(`\n`)
}

write(`---

## Full Source Code by Category

`)

// Write All Files
globalIndex = 1
for (const cat of CATEGORIES) {
  const catFiles = filesToProcess.filter(f => f.category.id === cat.id)
  if (catFiles.length === 0) continue

  write(`\n<a id="category-${cat.id}"></a>\n`)
  write(`\n## ${cat.title}\n\n`)
  write(`> **Category Overview:** ${cat.description}  \n`)
  write(`> **File Count:** ${catFiles.length} | **Category Lines:** ${catFiles.reduce((s, f) => s + f.lines, 0).toLocaleString()}\n\n`)

  for (const f of catFiles) {
    const anchor = f.relPath.toLowerCase().replace(/[^a-z0-9_-]/g, '-')
    const sizeStr = f.size > 1024 ? `${(f.size / 1024).toFixed(1)} KB` : `${f.size} bytes`

    write(`\n<a id="file-${anchor}"></a>\n`)
    write(`### ${globalIndex++}. \`${f.relPath}\`\n\n`)
    write(`- **Path:** \`sdk-node/${f.relPath}\`\n`)
    write(`- **Size:** ${sizeStr} (${f.size} bytes) | **Lines:** ${f.lines} lines\n`)
    write(`- **Description:** ${f.description}\n\n`)

    write(`\`\`\`\`${f.lang}\n`)
    write(f.content)
    if (!f.content.endsWith('\n')) write('\n')
    write(`\`\`\`\`\n\n`)
    write(`[Back to Top ↑](#table-of-contents)\n\n---\n`)
  }
}

outStream.end(() => {
  console.log(`Successfully generated: ${targetFile}`)
  const stat = fs.statSync(targetFile)
  console.log(`Generated file size: ${(stat.size / (1024 * 1024)).toFixed(2)} MB (${stat.size} bytes)`)
})
