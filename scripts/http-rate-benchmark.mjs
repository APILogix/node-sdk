// Run from repo root after building dist and compiling tsconfig.test.json.
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { setTimeout as wait } from 'node:timers/promises'
import { gunzipSync } from 'node:zlib'
const now = () => performance.now()
if (process.send) process.on('disconnect', () => process.exit())
const role = process.argv[2]
const host = '127.0.0.1'
const send = (x) => process.send(x)
const ask = async (p, x) => {
    p.send(x)
    return (await once(p, 'message'))[0]
}
const spawn = async (...args) => {
    const p = fork(new URL(import.meta.url), args)
    p.on('exit', (code) => {
        if (code) process.exit(code)
    })
    await once(p, 'message')
    return p
}
if (role === 'collector') {
    const { TEST_REMOTE_CONFIG: c } = await import('../dist-tests/tests/fixtures/remote-config.js')
    Object.assign(c.features, { tracing: true, requestCapture: true, errors: true, metrics: true })
    Object.assign(c.sampling, { traces: 1, requests: 1, errors: 1, metrics: 1, spans: Number(process.env.SPAN_RATE ?? 0) })
    if (process.env.ADAPTIVE === '1') c.sampling.adaptive = true
    for (const [name, r] of Object.entries(c.transport.routes))
        Object.assign(r, { url: 'http://127.0.0.1:19221/api/v1/' + name, flushIntervalMs: 100 })
    let counts = {}
    const ids = new Set()
    const traces = new Map()
    const embedded = new Set()
    const standalone = new Set()
    process.on('message', () => {
        if (process.env.VERIFY_IDS) {
            counts.unpaired = [...traces.values()].filter(v => v !== 3).length
            counts.unique = ids.size
            counts.embedded = embedded.size
            if (c.sampling.spans === 1) {
                counts.missingSpans = [...embedded].filter(id => !standalone.has(id)).length
                counts.extraSpans = [...standalone].filter(id => !embedded.has(id)).length
            }
            embedded.clear()
            standalone.clear()
            ids.clear()
            traces.clear()
        }
        send(counts)
        counts = {}
    })
    ;(await import('node:http'))
        .createServer(async (req, res) => {
            const chunks = []
            for await (const chunk of req) chunks.push(chunk)
            res.setHeader('Content-Type', 'application/json')
            if (req.url === '/v1/init') return res.end(JSON.stringify({ success: true, ...c.sdk, config: c }))
            const b = Buffer.concat(chunks)
            const body = JSON.parse(b[0] === 31 ? gunzipSync(b) : b)
            for (const e of body.events ?? []) {
                counts[e.type] = (counts[e.type] ?? 0) + 1
                if (process.env.VERIFY_IDS) {
                    if (!e.eventId || ids.has(e.eventId)) counts.invalid = (counts.invalid ?? 0) + 1
                    ids.add(e.eventId)
                    if (e.type === 'span') standalone.add(e.traceId + ':' + e.spanId)
                    if (e.type === 'trace') {
                        const stack = [e.rootSpan]
                        while (stack.length) {
                            const node = stack.pop()
                            embedded.add(e.traceId + ':' + node.spanId)
                            stack.push(...node.children)
                        }
                    }
                    if (e.type === 'trace' || e.type === 'request') {
                        const bit = e.type === 'request' ? 1 : 2
                        const mask = traces.get(e.traceId) ?? 0
                        if (!e.traceId || (mask & bit)) counts.badTrace = (counts.badTrace ?? 0) + 1
                        traces.set(e.traceId, mask | bit)
                    }
                }
            }
            res.end('{"success":true}')
        })
        .listen(19221, host, () => send(true))
} else if (role === 'app') {
    const sdk = process.argv[3] === 'on' ? await import('../dist/index.js') : null
    if (sdk) {
        process.env.LYNKTRACE_ENDPOINT = 'http://127.0.0.1:19221'
        await sdk.init({ apiKey: 'local-benchmark-synthetic', initTimeoutMs: 10000 })
        if (!sdk.getHealth().initialized) throw Error('init failed')
    }
    const app = (await import('express')).default()
    if (sdk) app.use((await import('../dist/instrumentation/express.js')).lynktraceMiddleware())
    app.get('/api/v1/test-workload', (_, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ status: 'ok', time: Date.now() }))
    })
    const counters = sdk && process.env.PIPE_STATS ? (await import('../dist/processors/pipeline-dispatch.js')).pipelineStats : null
    let start, cpu, peak, initial
    const profile = sdk && process.env.PROFILE
    const session = profile && new (await import('node:inspector/promises')).Session()
    if (session) session.connect()
    const lag = monitorEventLoopDelay({ resolution: 5 })
    setInterval(() => (peak = Math.max(peak, process.memoryUsage.rss())), 50)
    process.on('message', async (x) => {
        if (x === 'start') {
            initial = counters?.()
            if (session) {
                await session.post('Profiler.enable')
                await session.post('HeapProfiler.startSampling', {samplingInterval: 65536, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true})
                await session.post('Profiler.start')
            }
            peak = process.memoryUsage.rss()
            lag.enable()
            start = now()
            cpu = process.cpuUsage()
            send(true)
        }
        if (x === 'end') {
            const t = now() - start,
                u = process.cpuUsage(cpu)
            lag.disable()
            if (session) {
                const cpuData = await session.post('Profiler.stop')
                const allocations = await session.post('HeapProfiler.stopSampling')
                const {writeFileSync} = await import('node:fs')
                writeFileSync(profile+'.json', JSON.stringify([cpuData.profile, allocations.profile]))
                session.disconnect()
            }
            const totals = counters?.()
            send({ cpuPct: (u.user + u.system) / 10 / t, peakMiB: peak / 1048576, loopP99: lag.percentile(99) / 1e6,
                ...(totals && {workerCompleted: totals.completed - initial.completed, localFallback: totals.local - initial.local, workerPending: totals.pending}) })
        }
        if (x === 'flush') {
            await sdk?.flush(8000)
            await wait(350)
            send(true)
        }
        if (x === 'stop') {
            await sdk?.shutdown()
            process.exit(0)
        }
    })
    app.listen(19222, host, () => send(true))
} else {
    const http = await import('node:http')
    const collector = await spawn('collector')
    const duration = Number(process.env.SECONDS_PER_RUN || 15)
    const modes = process.env.SDK_ONLY ? ['on'] : process.env.SDK_FIRST === '1' ? ['on', 'off'] : ['off', 'on']
    for (const rate of (process.env.RATES || '1000,5000,10000').split(',').map(Number))
        for (const mode of modes) {
            const app = await spawn('app', mode)
            const agent = new http.Agent({ keepAlive: true, maxSockets: 256, maxFreeSockets: 256 })
            async function load(r, seconds) {
                const lat = []
                let active = 0,
                    issued = 0,
                    failed = 0,
                    completed = 0,
                    missed = 0
                const start = now(),
                    end = start + seconds * 1000
                function request() {
                    active++
                    const at = now()
                    const req = http.get({ host, port: 19222, path: '/api/v1/test-workload', agent }, (res) => {
                        res.resume()
                        res.once('end', () => {
                            active--
                            if (res.statusCode !== 200) {
                                failed++
                                return
                            }
                            const time = now()
                            lat.push(time - at)
                            if (time <= end) completed++
                        })
                    })
                    req.on('error', () => {
                        active--
                        failed++
                    })
                    req.setTimeout(10000, () => req.destroy())
                }
                while (now() < end) {
                    const due = Math.floor(((now() - start) * r) / 1000)
                    while (issued < due && issued < r * seconds) {
                        issued++
                        if (active < 256) request()
                        else missed++
                    }
                    await wait(1)
                }
                missed += r * seconds - issued
                while (active) await wait(2)
                lat.sort((a, b) => a - b)
                const q = (p) => lat[Math.floor(lat.length * p)]
                return { rps: completed / seconds, ok: lat.length, failed, missed, p50: q(0.5), p95: q(0.95), p99: q(0.99) }
            }
            await load(1000, 3)
            await ask(app, 'flush')
            await ask(collector, 'reset')
            await ask(app, 'start')
            const result = await load(rate, duration)
            const stats = await ask(app, 'end')
            await ask(app, 'flush')
            const events = await ask(collector, 'counts')
            console.log('RESULT ' + JSON.stringify({ rate, mode, duration, ...result, ...stats, events }))
            agent.destroy()
            app.send('stop')
            await once(app, 'exit')
        }
    collector.kill()
}
