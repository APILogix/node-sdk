import { describe, it, beforeEach } from 'node:test'
import assert from 'node:assert/strict'

import {
  detectMemoryLimit,
  detectProcessMemoryLimits,
  resolveMaxMemoryMb,
  clearMemoryDetectionCache,
} from '../../src/utils/memory-detector.js'
import { SAFETY_CEILINGS } from '../../src/constants/limits.js'
import { DEFAULT_LIMITS } from '../../src/constants/defaults.js'

const VALID_SOURCES = [
  'cgroup-v2',
  'cgroup-v1',
  'windows-os',
  'os-totalmem',
  'v8-heap',
  'fallback',
] as const
const VALID_CONFIDENCES = ['high', 'medium', 'low'] as const

const MB = 1024 * 1024
const GB = 1024 * MB

describe('memory-detector', () => {
  beforeEach(() => {
    clearMemoryDetectionCache()
  })

  describe('resolveMaxMemoryMb with explicit numbers', () => {
    it('returns 256 for input 256', () => {
      assert.equal(resolveMaxMemoryMb(256), 256)
    })

    it('returns SAFETY_CEILINGS.minMemoryMb (16) at min boundary', () => {
      assert.equal(resolveMaxMemoryMb(SAFETY_CEILINGS.minMemoryMb), SAFETY_CEILINGS.minMemoryMb)
      assert.equal(resolveMaxMemoryMb(16), 16)
    })

    it('returns SAFETY_CEILINGS.maxMemoryMb (1024) at max boundary', () => {
      assert.equal(resolveMaxMemoryMb(SAFETY_CEILINGS.maxMemoryMb), SAFETY_CEILINGS.maxMemoryMb)
      assert.equal(resolveMaxMemoryMb(1024), 1024)
    })

    it('clamps values below minMemoryMb (16) to 16', () => {
      assert.equal(resolveMaxMemoryMb(15), 16)
      assert.equal(resolveMaxMemoryMb(10), 16)
      assert.equal(resolveMaxMemoryMb(0), 16)
      assert.equal(resolveMaxMemoryMb(1), 16)
    })

    it('clamps values above maxMemoryMb (1024) to 1024', () => {
      assert.equal(resolveMaxMemoryMb(1025), 1024)
      assert.equal(resolveMaxMemoryMb(2048), 1024)
      assert.equal(resolveMaxMemoryMb(99999), 1024)
    })
  })

  describe('resolveMaxMemoryMb with auto', () => {
    it('returns DEFAULT_LIMITS.maxMemoryMb (64) for auto', () => {
      assert.equal(resolveMaxMemoryMb('auto'), DEFAULT_LIMITS.maxMemoryMb)
      assert.equal(resolveMaxMemoryMb('auto'), 64)
    })
  })

  describe('detectMemoryLimit', () => {
    it('returns full limit with no 0.5 factor or 1024 MB cap', () => {
      const result = detectMemoryLimit()

      assert.ok(result.detectedLimitMb > 0, `detectedLimitMb should be > 0, got ${result.detectedLimitMb}`)
      assert.equal(result.effectiveLimitMb, result.detectedLimitMb)
      assert.ok((VALID_SOURCES as readonly string[]).includes(result.source))
      assert.ok((VALID_CONFIDENCES as readonly string[]).includes(result.confidence))
    })

    it('returns expected source for current platform', () => {
      const result = detectMemoryLimit()

      if (process.platform === 'win32') {
        assert.equal(result.source, 'windows-os')
      } else if (process.platform === 'linux') {
        assert.ok(
          result.source === 'cgroup-v2' ||
            result.source === 'cgroup-v1' ||
            result.source === 'os-totalmem',
          `on Linux, unexpected source '${result.source}'`,
        )
      }
    })
  })

  describe('cgroup unlimited handling & fallbacks', () => {
    const noFiles = () => {
      throw new Error('ENOENT')
    }

    it('uses full cgroup v2 limit without 0.5 factor or 1024 MB cap', () => {
      const res512 = detectMemoryLimit({
        readFileSync: path => (path.includes('memory.max') ? String(512 * MB) : (() => { throw new Error('ENOENT') })()),
        totalmem: () => 16 * GB,
        platform: () => 'linux',
        heapSizeLimit: () => 4096 * MB,
      })
      assert.equal(res512.source, 'cgroup-v2')
      assert.equal(res512.detectedLimitMb, 512)
      assert.equal(res512.effectiveLimitMb, 512)
      assert.equal(res512.confidence, 'high')

      const res4096 = detectMemoryLimit({
        readFileSync: path => (path.includes('memory.max') ? String(4096 * MB) : (() => { throw new Error('ENOENT') })()),
        totalmem: () => 16 * GB,
        platform: () => 'linux',
        heapSizeLimit: () => 4096 * MB,
      })
      assert.equal(res4096.source, 'cgroup-v2')
      assert.equal(res4096.detectedLimitMb, 4096)
      assert.equal(res4096.effectiveLimitMb, 4096)
    })

    it('treats unlimited/sentinel/malformed cgroup v2 and v1 values as unconstrained and falls through', () => {
      const unlimitedV2 = ['max', '', '-1', 'abc', '0', String(16 * GB), String(32 * GB)]
      for (const raw of unlimitedV2) {
        const res = detectMemoryLimit({
          readFileSync: path => {
            if (path.includes('memory.max')) return raw
            throw new Error('ENOENT')
          },
          totalmem: () => 8 * GB,
          platform: () => 'linux',
          heapSizeLimit: () => 4096 * MB,
        })
        assert.equal(res.source, 'os-totalmem', `cgroup v2 raw=${JSON.stringify(raw)} should fall through`)
        assert.equal(res.detectedLimitMb, 8192)
      }

      // Exact 64-bit sentinels that lose precision in IEEE-754 float64
      const unlimitedV1 = [
        '9223372036854771712',
        '9223372036854775807',
        '18446744073709551615',
        '',
        '-1',
        '0',
        String(16 * GB),
      ]
      for (const raw of unlimitedV1) {
        const res = detectMemoryLimit({
          readFileSync: path => {
            if (path.includes('memory.limit_in_bytes')) return raw
            throw new Error('ENOENT')
          },
          totalmem: () => 8 * GB,
          platform: () => 'linux',
          heapSizeLimit: () => 4096 * MB,
        })
        assert.equal(res.source, 'os-totalmem', `cgroup v1 raw=${JSON.stringify(raw)} should fall through`)
        assert.equal(res.detectedLimitMb, 8192)
      }
    })

    it('reaches windows-os, v8-heap, and fallback sources when higher probes fail', () => {
      const win = detectMemoryLimit({
        readFileSync: noFiles,
        totalmem: () => 16 * GB,
        platform: () => 'win32',
        heapSizeLimit: () => 4096 * MB,
      })
      assert.equal(win.source, 'windows-os')
      assert.equal(win.detectedLimitMb, 16384)
      assert.equal(win.effectiveLimitMb, 16384)

      const heap = detectMemoryLimit({
        readFileSync: noFiles,
        totalmem: () => 0,
        platform: () => 'linux',
        heapSizeLimit: () => 4096 * MB,
      })
      assert.equal(heap.source, 'v8-heap')
      assert.equal(heap.detectedLimitMb, 4096)

      const fb = detectMemoryLimit({
        readFileSync: noFiles,
        totalmem: () => 0,
        platform: () => 'linux',
        heapSizeLimit: () => 0,
      })
      assert.equal(fb.source, 'fallback')
      assert.equal(fb.detectedLimitMb, 1024)
      assert.equal(fb.confidence, 'low')
    })

    it('detectProcessMemoryLimits keeps processLimitMb null when cgroup and OS fail instead of using V8 heap for RSS', () => {
      const limits = detectProcessMemoryLimits({
        readFileSync: noFiles,
        totalmem: () => 0,
        platform: () => 'linux',
        heapSizeLimit: () => 2048 * MB,
      })
      assert.equal(limits.processLimitMb, null)
      assert.equal(limits.processLimitSource, null)
      assert.equal(limits.v8HeapLimitMb, 2048)
    })
  })

  describe('cache behavior', () => {
    it('two consecutive calls return the same object reference', () => {
      const first = detectMemoryLimit()
      const second = detectMemoryLimit()
      assert.strictEqual(first, second)
    })

    it('after clearMemoryDetectionCache(), next call returns a fresh result', () => {
      const first = detectMemoryLimit()
      clearMemoryDetectionCache()
      const second = detectMemoryLimit()
      assert.notStrictEqual(first, second)
    })
  })
})
