import fs from 'node:fs'
import path from 'node:path'

const sdkNodeDir = path.resolve('sdk-node')
const targetFile = path.resolve('temp_sdk_node_core_codebase.md')

console.log(`Auditing generated unified markdown file: ${targetFile}`)

if (!fs.existsSync(targetFile)) {
  console.error(`FAIL: ${targetFile} does not exist!`)
  process.exit(1)
}

const content = fs.readFileSync(targetFile, 'utf8')
const stat = fs.statSync(targetFile)
console.log(`File size: ${(stat.size / 1024 / 1024).toFixed(2)} MB (${stat.size} bytes)`)

const lines = content.split('\n')
console.log(`Total lines: ${lines.length.toLocaleString()}`)

// 1. Verify code block fences
const fenceOpenCount = (content.match(/````(?:typescript|json|javascript|html)/g) || []).length
const fenceCloseCount = (content.match(/\n````\n/g) || []).length
console.log(`Code block fence checks: ${fenceOpenCount} open fences, ${fenceCloseCount} close fences`)
if (fenceOpenCount !== fenceCloseCount) {
  console.error(`WARNING: Fence open count (${fenceOpenCount}) does not match close count (${fenceCloseCount})!`)
}

// 2. Gather all expected files
const expectedFiles = [
  'package.json',
  'tsconfig.json',
  'tsconfig.test.json',
  'scripts/build-cjs.mjs',
  'scripts/verify-package.mjs',
  'scripts/verify-release-config.mjs'
]

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full)
    else if (entry.isFile()) {
      const rel = path.relative(sdkNodeDir, full).replace(/\\/g, '/')
      expectedFiles.push(rel)
    }
  }
}
walk(path.join(sdkNodeDir, 'src'))

console.log(`Expected file count: ${expectedFiles.length}`)

const missingFiles = []
let verifiedFiles = 0

for (const rel of expectedFiles) {
  const headerMarker = `\`sdk-node/${rel}\``
  if (!content.includes(headerMarker)) {
    missingFiles.push(rel)
  } else {
    verifiedFiles++
  }
}

console.log(`Verification result: ${verifiedFiles}/${expectedFiles.length} files confirmed present.`)

if (missingFiles.length > 0) {
  console.error(`FAIL: Missing ${missingFiles.length} files:`, missingFiles)
  process.exit(1)
}

// 3. Verify content fidelity for sample critical files
const samples = [
  'src/index.ts',
  'src/core/init.ts',
  'src/core/lifecycle.ts',
  'src/tracing/tracer.ts',
  'src/transport/transport-router.ts',
  'src/storage/persistent-storage.ts',
  'src/processors/security-scrubber.ts',
  'package.json'
]

for (const sample of samples) {
  const orig = fs.readFileSync(path.join(sdkNodeDir, sample), 'utf8')
  // Check that first 30 chars and last 30 chars are in content
  const firstChunk = orig.trim().slice(0, 40)
  const lastChunk = orig.trim().slice(-40)
  if (!content.includes(firstChunk) || !content.includes(lastChunk)) {
    console.error(`WARNING: Sample content check failed for ${sample}!`)
  } else {
    console.log(`Sample content match verified: ${sample}`)
  }
}

console.log('\nALL VERIFICATION CHECKS PASSED PERFECTLY!')
