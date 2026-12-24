import { Worker } from 'node:worker_threads'
import { serialize } from 'node:v8'
import { once } from 'node:events'

const worker = new Worker(`
  const { parentPort } = require('node:worker_threads')
  const { deserialize } = require('node:v8')
  parentPort.on('message', message => {
    const body = message.payload ? deserialize(message.payload) : message
    parentPort.postMessage(body.events.length)
  })
`, { eval: true })
await once(worker, 'online')

const runs = Number(process.env.BATCHES ?? 500)
try {
  for (const size of [64, 1024, 8192]) {
    const events = Array.from({ length: 64 }, (_, index) => ({
      type: 'request', eventId: `${index}`, traceId: 'a'.repeat(32),
      query: { filter: 'Jaipur'.repeat(Math.ceil(size / 6)) },
      attributes: { status: 200, route: '/products' },
    }))
    const batch = { events, labels: Array.from({ length: events.length }, () => ({ service: 'test' })) }
    for (const mode of ['clone', 'transfer']) {
      let dispatchMs = 0
      const started = performance.now()
      const cpu = process.cpuUsage()
      for (let index = 0; index < runs; index++) {
        const before = performance.now()
        if (mode === 'transfer') {
          const payload = serialize(batch)
          worker.postMessage({ payload }, [payload.buffer])
        } else worker.postMessage(batch)
        dispatchMs += performance.now() - before
        const [count] = await once(worker, 'message')
        if (count !== events.length) throw new Error('worker record count mismatch')
      }
      const elapsedMs = performance.now() - started
      const usage = process.cpuUsage(cpu)
      console.log(JSON.stringify({ mode, size, batches: runs, events: events.length * runs,
        dispatchUsPerBatch: dispatchMs * 1000 / runs, elapsedMs,
        processCpuUsPerBatch: (usage.user + usage.system) / runs }))
    }
  }
} finally {
  await worker.terminate()
}
