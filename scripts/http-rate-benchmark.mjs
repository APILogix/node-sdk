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
    Object.assign(c.sampling, { traces: Number(process.env.TRACE_RATE ?? 1), requests: Number(process.env.REQUEST_RATE ?? 1), errors: 1, metrics: 1, spans: Number(process.env.SPAN_RATE ?? 0) })
    if (process.env.ADAPTIVE === '1') {
        c.sampling.adaptive = true
        Object.assign(c.features, { adaptiveSampling: true, runtimeMetrics: true, eventLoopMonitoring: true, gcMonitoring: true })
        c.instrumentation.eventEmitterPatch = false
    }
    if (process.env.MEMORY_LIMIT_MB) c.limits.maxMemoryMb = Number(process.env.MEMORY_LIMIT_MB)
    if (process.env.COMPLEX_PAYLOAD === '1') c.privacy.capture.query = true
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
            if (req.url === '/v1/traces') {
                for (const resource of body.resourceSpans ?? []) for (const scope of resource.scopeSpans ?? [])
                    counts.otlpSpan = (counts.otlpSpan ?? 0) + (scope.spans?.length ?? 0)
                return res.end('{}')
            }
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
    const mode = process.argv[3]
    const rate = process.argv[4]
    const sdk = mode === 'on' || mode === 'otlp' ? await import('../dist/index.js') : mode === 'light' ? await import('../dist/light.js') : null
    let bareProvider, bareInstrumentations
    if (mode === 'otel') {
        const { NodeTracerProvider } = await import('@opentelemetry/sdk-trace-node')
        const { registerInstrumentations } = await import('@opentelemetry/instrumentation')
        const { HttpInstrumentation } = await import('@opentelemetry/instrumentation-http')
        const { ExpressInstrumentation } = await import('@opentelemetry/instrumentation-express')
        bareProvider = new NodeTracerProvider({ spanProcessors: [] })
        bareProvider.register()
        bareInstrumentations = registerInstrumentations({ instrumentations: [new HttpInstrumentation(), new ExpressInstrumentation()] })
    }
    if (sdk) {
        process.env.LYNKTRACE_ENDPOINT = 'http://127.0.0.1:19221'
        const config = await sdk.init({ apiKey: 'local-benchmark-synthetic', initTimeoutMs: 10000,
            ...(process.env.TAIL_SAMPLING && { tailSampling: process.env.TAIL_SAMPLING !== '0' }), resourceDetection: { cloudMetadata: false },
            ...(mode === 'otlp' && { otlpTraces: { url: 'http://127.0.0.1:19221/v1/traces' } }) })
        if (!config) throw Error('init failed')
    }
    const app = (await import('express')).default()
    if (mode === 'on' || mode === 'otlp') app.use((await import('../dist/instrumentation/express.js')).lynktraceMiddleware())
    app.get('/api/v1/test-workload', (_, res) => {
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ status: 'ok', time: Date.now() }))
    })
    const pipeline = sdk && (process.env.PIPE_STATS || process.env.PROFILE_DIR) ? await import('../dist/processors/pipeline-dispatch.js') : null
    const counters = pipeline?.pipelineStats
    const serialization = sdk && process.env.PROFILE_DIR ? await import('../dist/transport/serialization-pool.js') : null
    const compression = sdk && process.env.COMPRESSION_STATS ? await import('../dist/transport/compression-diagnostics.js') : null
    const diagnostics = sdk ? await import('../dist/internals.js').catch(() => null) : null
    let start, cpu, mainCpu, peak, initial, workers = [], rssAfterInitMiB = process.memoryUsage.rss() / 1048576
    let gcCount = 0, gcPauseMs = 0
    const { PerformanceObserver } = await import('node:perf_hooks')
    const gcObs = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
            gcCount++
            gcPauseMs += entry.duration
        }
    })
    try { gcObs.observe({ entryTypes: ['gc'] }) } catch {}
    const profile = process.env.PROFILE_DIR ? `${process.env.PROFILE_DIR}/${mode}-${rate}` : sdk && process.env.PROFILE
    const session = profile && new (await import('node:inspector/promises')).Session()
    if (session) session.connect()
    const lag = monitorEventLoopDelay({ resolution: 5 })
    setInterval(() => (peak = Math.max(peak, process.memoryUsage.rss())), 50)
    process.on('message', async (x) => {
        if (x === 'start') {
            compression?.startCompressionDiagnostics()
            initial = counters?.()
            const pipelineWorker = pipeline?.getPipelineWorkerForDiagnostics?.()
            const serializationWorkers = serialization?.SerializationPool.getInstance()?.getWorkersForDiagnostics?.() ?? []
            workers = [
                ...(pipelineWorker ? [{ kind: 'pipeline', worker: pipelineWorker }] : []),
                ...serializationWorkers.map((worker, index) => ({ kind: `serialization-${index}`, worker })),
            ]
            for (const entry of workers) {
                if (typeof entry.worker.cpuUsage === 'function') entry.cpu = await entry.worker.cpuUsage().catch(() => undefined)
                if (profile && typeof entry.worker.startCpuProfile === 'function') entry.profile = await entry.worker.startCpuProfile().catch(() => undefined)
            }
            if (session) {
                await session.post('Profiler.enable')
                await session.post('HeapProfiler.startSampling', {samplingInterval: 65536, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true})
                await session.post('Profiler.start')
            }
            peak = process.memoryUsage.rss()
            gcCount = 0
            gcPauseMs = 0
            lag.enable()
            start = now()
            cpu = process.cpuUsage()
            mainCpu = typeof process.threadCpuUsage === 'function' ? process.threadCpuUsage() : undefined
            send(true)
        }
        if (x === 'end') {
            const batchSerializationAndCompression = compression?.stopCompressionDiagnostics()
            const t = now() - start,
                u = process.cpuUsage(cpu)
            const memory = process.memoryUsage()
            const peakAtEnd = peak
            const mainUsage = mainCpu ? process.threadCpuUsage(mainCpu) : undefined
            lag.disable()
            const workerDiagnostics = []
            for (const entry of workers) {
                const usage = entry.cpu ? await entry.worker.cpuUsage(entry.cpu).catch(() => undefined) : undefined
                const heap = typeof entry.worker.getHeapStatistics === 'function' ? await entry.worker.getHeapStatistics().catch(() => undefined) : undefined
                workerDiagnostics.push({ kind: entry.kind, threadId: entry.worker.threadId,
                    ...(usage && { cpuPct: (usage.user + usage.system) / 10 / t }),
                    ...(heap && { heapMiB: heap.used_heap_size / 1048576, heapTotalMiB: heap.total_heap_size / 1048576 }) })
            }
            if (session) {
                const cpuData = await session.post('Profiler.stop')
                const allocations = await session.post('HeapProfiler.stopSampling')
                const {writeFileSync} = await import('node:fs')
                writeFileSync(profile+'.json', JSON.stringify([cpuData.profile, allocations.profile]))
                for (const entry of workers) {
                    if (!entry.profile) continue
                    const data = await entry.profile.stop().catch(() => undefined)
                    if (data) writeFileSync(`${profile}-${entry.kind}.cpuprofile`, typeof data === 'string' ? data : JSON.stringify(data))
                }
                if (process.env.HEAP_SNAPSHOT === '1') {
                    const { writeHeapSnapshot } = await import('node:v8')
                    writeHeapSnapshot(profile+'-main.heapsnapshot')
                    for (const entry of workers) {
                        const snapshot = await entry.worker.getHeapSnapshot().catch(() => undefined)
                        if (snapshot) {
                            const { createWriteStream } = await import('node:fs')
                            const { pipeline } = await import('node:stream/promises')
                            await pipeline(snapshot, createWriteStream(`${profile}-${entry.kind}.heapsnapshot`))
                        }
                    }
                }
                session.disconnect()
            }
            const totals = counters?.()
            const pressureSnap = diagnostics?.adaptivePressure?.getSnapshot?.()
            const shedSnap = diagnostics?.loadShedder?.getStats?.()
            send({ cpuPct: (u.user + u.system) / 10 / t, peakMiB: peakAtEnd / 1048576, rssAfterInitMiB, rssEndMiB: memory.rss / 1048576, heapMiB: memory.heapUsed / 1048576, heapTotalMiB: memory.heapTotal / 1048576, externalMiB: memory.external / 1048576, arrayBuffersMiB: memory.arrayBuffers / 1048576, loopP99: lag.percentile(99) / 1e6,
                gcCount, gcPauseMs,
                ...(pressureSnap && { pressureState: pressureSnap.state, pressureTransitions: pressureSnap.transitions }),
                ...(shedSnap && { totalShed: shedSnap.totalShed }),
                ...(mainUsage && {mainCpuPct: (mainUsage.user + mainUsage.system) / 10 / t}),
                ...(workerDiagnostics.length && {workerDiagnostics}),
                ...(batchSerializationAndCompression && {batchSerializationAndCompression}),
                ...(totals && {workerCompleted: totals.completed - initial.completed, localFallback: totals.local - initial.local, workerPending: totals.pending}) })
        }
        if (x === 'flush') {
            await sdk?.flush(8000)
            await wait(350)
            send(true)
        }
        if (x === 'stop') {
            await sdk?.shutdown()
            bareInstrumentations?.()
            await bareProvider?.shutdown()
            process.exit(0)
        }
    })
    app.listen(19222, host, () => send(true))
} else {
    const http = await import('node:http')
    const collector = await spawn('collector')
    const duration = Number(process.env.SECONDS_PER_RUN || 15)
    const modes = process.env.BENCH_MODES ? process.env.BENCH_MODES.split(',') : process.env.SDK_ONLY ? ['on'] : process.env.SDK_FIRST === '1' ? ['on', 'off'] : ['off', 'on']
    for (const rate of (process.env.RATES || '1000,5000,10000').split(',').map(Number))
        for (const mode of modes) {
            const app = await spawn('app', mode, String(rate))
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
                    const query = process.env.COMPLEX_PAYLOAD === '1' ? '?filter=' + 'jaipur'.repeat(Math.ceil(Number(process.env.PAYLOAD_CHARS ?? 768) / 6)) : ''
                    const req = http.get({ host, port: 19222, path: '/api/v1/test-workload' + query, agent }, (res) => {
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
