import { spawn } from 'node:child_process'
import { once } from 'node:events'

async function test(label, code) {
  const c = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: 'inherit' })
  const [exitCode, signal] = await once(c, 'exit')
  console.log(label, { exitCode, signal })
}

await test('re-raise-SIGTERM', `
  const k = setInterval(() => {}, 1000)
  process.on('SIGTERM', () => {
    process.removeAllListeners('SIGTERM')
    process.kill(process.pid, 'SIGTERM')
  })
  setTimeout(() => process.emit('SIGTERM', 'SIGTERM'), 50)
`)
await test('re-raise-SIGINT', `
  const k = setInterval(() => {}, 1000)
  process.on('SIGINT', () => {
    process.removeAllListeners('SIGINT')
    process.kill(process.pid, 'SIGINT')
  })
  setTimeout(() => process.emit('SIGINT', 'SIGINT'), 50)
`)
