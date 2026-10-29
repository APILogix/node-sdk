// Runs v01b at three sizes per input shape and prints the timing curve.
import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startMockBackend } from './mock-backend.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const backend = await startMockBackend()
backend.configure({})
const shapes = [['jwtTwoDots', '8000,16000,32000'], ['wsTenDigits', '8000,16000,32000'], ['sanitizerJwtDash', '8000,16000,32000']]
for (const [shape, sizes] of shapes) {
  const out = await new Promise(resolve => {
    const child = spawn(process.execPath, [join(here, 'scenarios', 'v01b-redos-scaling.mjs')], {
      cwd: join(here, '..', '..'),
      env: { ...process.env, NODE_ENV: 'production', LYNKTRACE_ENDPOINT: backend.origin, AUDIT_SHAPE: shape, AUDIT_SIZES: sizes },
    })
    let s = ''
    child.stdout.on('data', d => { s += d })
    const t = setTimeout(() => child.kill('SIGKILL'), 90_000)
    child.on('close', () => { clearTimeout(t); resolve(s) })
  })
  const lines = out.split('\n').filter(l => l.startsWith('RESULT:'))
  console.log(shape.padEnd(18), lines.at(-1) ?? '(no output)')
}
await backend.close()
