import { describe, it, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_LIMITS, DEFAULT_REMOTE_CONFIG } from '../../src/constants/defaults.js'
import { SAFETY_CEILINGS } from '../../src/constants/limits.js'
import { validateRemoteConfig } from '../../src/core/config-validator.js'
import {
  clearMemoryDetectionCache,
  detectMemoryLimit,
  resolveMaxMemoryMb,
} from '../../src/utils/memory-detector.js'
import { MemoryPressureMonitor } from '../../src/utils/backpressure.js'
import { AdaptivePressureMonitor, adaptivePressure } from '../../src/utils/adaptive-pressure.js'
import { LoadShedder } from '../../src/transport/load-shedder.js'
import { setLogger } from '../../src/utils/logger.js'
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js'

const MB = 1024 * 1024
const GB = 1024 * MB

function cloneConfigWithMaxMemoryMb(maxMemoryMb: number | 'auto') {
  const cfg = JSON.parse(JSON.stringify(TEST_REMOTE_CONFIG))
  cfg.limits.maxMemoryMb = maxMemoryMb
  return cfg
}

function fakeMem(rssMb: number, heapUsedMb: number, heapTotalMb = Math.max(heapUsedMb, 64)): NodeJS.MemoryUsage {
  return {
    rss: rssMb * MB,
    heapUsed: heapUsedMb * MB,
    heapTotal: heapTotalMb * MB,
    external: 0,
    arrayBuffers: 0,
  }
}

describe('Memory budget vs process pressure separation', () => {
  beforeEach(() => {
    clearMemoryDetectionCache()
  })

  afterEach(() => {
    setLogger(null)
    clearMemoryDetectionCache()
  })

  it('defaults SDK buffer budget (limits.maxMemoryMb) to 64 MB', () => {
    assert.equal(DEFAULT_LIMITS.maxMemoryMb, 64)
    assert.equal(DEFAULT_REMOTE_CONFIG.limits.maxMemoryMb, 64)
  })

  it('uses unified min/max bounds [16, 1024] in SAFETY_CEILINGS, validation, and runtime', () => {
    assert.equal(SAFETY_CEILINGS.minMemoryMb, 16)
    assert.equal(SAFETY_CEILINGS.maxMemoryMb, 1024)

    assert.equal(validateRemoteConfig(cloneConfigWithMaxMemoryMb(15)).valid, false)
    assert.equal(validateRemoteConfig(cloneConfigWithMaxMemoryMb(16)).valid, true)
    assert.equal(validateRemoteConfig(cloneConfigWithMaxMemoryMb(1024)).valid, true)
    assert.equal(validateRemoteConfig(cloneConfigWithMaxMemoryMb(1025)).valid, false)

    assert.equal(resolveMaxMemoryMb(16), 16)
    assert.equal(resolveMaxMemoryMb(1024), 1024)
    assert.equal(resolveMaxMemoryMb('auto'), 64)
  })

  it('clamps out-of-range maxMemoryMb to [16, 1024] and emits a warning', () => {
    const warnings: string[] = []
    setLogger({
      debug() {},
      info() {},
      warn(msg: string) { warnings.push(msg) },
      error() {},
    })

    assert.equal(resolveMaxMemoryMb(10), 16)
    assert.equal(resolveMaxMemoryMb(2048), 1024)
    assert.equal(resolveMaxMemoryMb(Number.NaN), 64)
    assert.equal(warnings.length, 3, `expected 3 warnings, got ${warnings.length}: ${JSON.stringify(warnings)}`)
    assert.match(warnings[0]!, /Clamped limits\.maxMemoryMb/i)
    assert.match(warnings[0]!, /10/)
    assert.match(warnings[0]!, /16/)
    assert.match(warnings[1]!, /Clamped limits\.maxMemoryMb/i)
    assert.match(warnings[1]!, /2048/)
    assert.match(warnings[1]!, /1024/)
    assert.match(warnings[2]!, /Invalid limits\.maxMemoryMb/i)
  })

  it('does not apply a 0.5 factor or 1024 MB cap to detected process memory limits', () => {
    const result = detectMemoryLimit()
    assert.equal(result.effectiveLimitMb, result.detectedLimitMb)
    if (process.platform === 'win32') {
      assert.equal(result.source, 'windows-os')
    }
  })

  it('stays normal/HEALTHY and sheds nothing when app holds 300 MB under default config with no SDK load', () => {
    const appBuffers: Buffer[] = []
    for (let i = 0; i < 30; i++) appBuffers.push(Buffer.alloc(10 * MB, 0xab))
    const origGetState = adaptivePressure.getState
    try {
      const resolvedBudget = resolveMaxMemoryMb(DEFAULT_LIMITS.maxMemoryMb)
      const memMonitor = new MemoryPressureMonitor({ maxMemoryMb: resolvedBudget })
      const memState = memMonitor.getState()
      assert.equal(memState.level, 'normal', `expected normal process pressure, got ${memState.level} (util=${memState.effectiveUtilization})`)
      assert.equal(memState.sdkBufferBudgetMb, 64)
      assert.equal(memState.sdkBufferUtilization, 0)

      const adaptive = new AdaptivePressureMonitor({
        maxMemoryMb: resolvedBudget,
        runtimeMetrics: true,
        eventLoopMonitoring: false,
        gcMonitoring: false,
        protectApplication: true,
      })
      adaptive.poll()
      assert.equal(adaptive.getState(), 'HEALTHY', `expected HEALTHY, got ${adaptive.getState()} (score=${adaptive.getSnapshot().score})`)
      assert.equal(adaptive.shouldShed('normal'), false)
      assert.equal(adaptive.shouldShed('high'), false)
      assert.equal(adaptive.shouldShed('critical'), false)

      adaptivePressure.getState = () => adaptive.getState()
      const shedder = new LoadShedder()
      let dropped = 0
      for (let i = 0; i < 100; i++) {
        if (shedder.shouldShed({ type: 'span', traceId: `t-${i}`, eventId: `s-${i}` })) dropped++
        if (shedder.shouldShed({ type: 'log', level: 'info', eventId: `l-${i}` })) dropped++
        if (shedder.shouldShed({ type: 'message', eventId: `m-${i}` })) dropped++
      }
      assert.equal(dropped, 0)
    } finally {
      adaptivePressure.getState = origGetState
      appBuffers.length = 0
    }
  })

  it('compares RSS against full container limit (no 0.5 factor, no 1024 cap) and heapUsed against V8 heap limit', () => {
    // 512 MB container with 300 MB RSS -> 58.6% (normal, NOT 300/256=117% critical)
    const c512 = new MemoryPressureMonitor({
      sdkBufferBudgetMb: 64,
      memoryUsage: () => fakeMem(300, 20),
      probes: {
        readFileSync: path => (path.includes('memory.max') ? String(512 * MB) : (() => { throw new Error('ENOENT') })()),
        totalmem: () => 16 * GB,
        platform: () => 'linux',
        heapSizeLimit: () => 4096 * MB,
      },
    })
    const s512 = c512.getState()
    assert.equal(s512.rssLimitMb, 512)
    assert.equal(s512.level, 'normal')
    assert.ok(s512.rssUtilization > 0.58 && s512.rssUtilization < 0.59)

    // 4096 MB container with 1500 MB RSS -> 36.6% (normal, NOT 1500/1024=146% critical)
    const c4096 = new MemoryPressureMonitor({
      sdkBufferBudgetMb: 64,
      memoryUsage: () => fakeMem(1500, 200),
      probes: {
        readFileSync: path => (path.includes('memory.max') ? String(4096 * MB) : (() => { throw new Error('ENOENT') })()),
        totalmem: () => 16 * GB,
        platform: () => 'linux',
        heapSizeLimit: () => 4096 * MB,
      },
    })
    const s4096 = c4096.getState()
    assert.equal(s4096.rssLimitMb, 4096)
    assert.equal(s4096.level, 'normal')
    assert.ok(s4096.rssUtilization > 0.36 && s4096.rssUtilization < 0.37)

    // Real container OOM risk: 470 MB RSS in 512 MB container -> critical
    const cOom = new MemoryPressureMonitor({
      memoryUsage: () => fakeMem(470, 20),
      probes: {
        readFileSync: path => (path.includes('memory.max') ? String(512 * MB) : (() => { throw new Error('ENOENT') })()),
        totalmem: () => 16 * GB,
        platform: () => 'linux',
        heapSizeLimit: () => 4096 * MB,
      },
    })
    assert.equal(cOom.getState().level, 'critical')

    // Real V8 heap exhaustion: 3800 MB heapUsed vs 4096 MB V8 heap limit -> critical
    const v8Oom = new MemoryPressureMonitor({
      memoryUsage: () => fakeMem(3900, 3800),
      probes: {
        readFileSync: () => { throw new Error('ENOENT') },
        totalmem: () => 64 * GB,
        platform: () => 'linux',
        heapSizeLimit: () => 4096 * MB,
      },
    })
    const sv8 = v8Oom.getState()
    assert.equal(sv8.level, 'critical')
    assert.equal(sv8.effectiveLimitMb, 4096)
  })

  it('tracks SDK buffer budget independently and escalates AdaptivePressureMonitor only when SDK buffers fill up', () => {
    let bufferedBytes = 0
    const memMonitor = new MemoryPressureMonitor({
      sdkBufferBudgetMb: 64,
      getSdkBufferedBytes: () => bufferedBytes,
      memoryUsage: () => fakeMem(300, 20),
      probes: {
        readFileSync: () => { throw new Error('ENOENT') },
        totalmem: () => 16 * GB,
        platform: () => 'win32',
        heapSizeLimit: () => 4096 * MB,
      },
    })

    // SDK buffer nearly full (60 MB / 64 MB) while process memory is healthy (300 MB / 16 GB)
    bufferedBytes = 60 * MB
    const memState = memMonitor.getState()
    assert.equal(memState.level, 'normal', 'SDK buffer fullness must not misreport host process memory pressure')
    assert.ok(memState.sdkBufferUtilization > 0.93 && memState.sdkBufferUtilization < 0.94)

    const adaptive = new AdaptivePressureMonitor({
      sdkBufferBudgetMb: 64,
      getSdkBufferedBytes: () => bufferedBytes,
      processMemoryLimitMb: 16384,
      runtimeMetrics: true,
      eventLoopMonitoring: false,
      gcMonitoring: false,
      protectApplication: true,
    })
    adaptive.poll()
    assert.equal(adaptive.getState(), 'CRITICAL')
    assert.ok(adaptive.getSnapshot().sdkBufferUtilization > 0.93)
  })
})
