import { Worker } from 'node:worker_threads'

console.log('node version:', process.version, 'execPath:', process.execPath)
console.log('typeof process.threadCpuUsage:', typeof process.threadCpuUsage)
console.log('typeof process.cpuUsage:', typeof process.cpuUsage)

const workerCode = `
const { parentPort } = require('node:worker_threads');
const p0 = process.cpuUsage();
const t0 = typeof process.threadCpuUsage === 'function' ? process.threadCpuUsage() : null;
const end = Date.now() + 300;
let x = 0;
while (Date.now() < end) x += Math.sqrt(end);
parentPort.postMessage({
  x,
  hasThreadCpuUsage: typeof process.threadCpuUsage,
  workerProcCpuUs: process.cpuUsage(p0),
  workerThreadCpuUs: t0 ? process.threadCpuUsage(t0) : null,
});
`
const m0 = process.cpuUsage()
const mt0 = typeof process.threadCpuUsage === 'function' ? process.threadCpuUsage() : null
const w = new Worker(workerCode, { eval: true })
w.on('message', async (msg) => {
  const mDelta = process.cpuUsage(m0)
  const mtDelta = mt0 ? process.threadCpuUsage(mt0) : null
  console.log('After ~300ms pure worker spin (main idle):')
  console.log('  main process.cpuUsage delta (us):', mDelta)
  console.log('  main process.threadCpuUsage delta (us):', mtDelta)
  console.log('  worker:', msg)
  console.log('  CONCLUSION process.cpuUsage includes worker?:', (mDelta.user + mDelta.system) > 150_000)
  await w.terminate()
})
