import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { PersistentStorage } from '../../src/storage/persistent-storage.js'
import { getLogger } from '../../src/utils/logger.js'

describe('P1-8: Read-only filesystem spool fallback', () => {
  it('falls back to /tmp with a warning when default directory is unwritable', async () => {
    const storage = new PersistentStorage()
    // Configure default directory (not custom)
    storage.configure()

    // Force primary ensureDirectory to fail
    let callCount = 0
    const origEnsure = (storage as any).ensureDirectory
    ;(storage as any).ensureDirectory = async function() {
      callCount++
      if (callCount === 1) {
        const err = new Error('EROFS: read-only file system') as NodeJS.ErrnoException
        err.code = 'EROFS'
        throw err
      }
      return origEnsure.call(this)
    }

    const logger = getLogger()
    const warnings: string[] = []
    const originalWarn = logger.warn
    logger.warn = (msg: string, ...args: any[]) => {
      warnings.push(msg)
      return originalWarn.call(logger, msg, ...args)
    }

    try {
      const replayed = await storage.init()
      assert.deepEqual(replayed, [], 'replayed events should be empty')
      assert.equal(storage.isInitialized, true, 'storage should be initialized using /tmp fallback')
      assert.ok(storage.directory.includes('telemetry-sdk'), 'should be using /tmp fallback directory')

      const fallbackWarning = warnings.find(w => w.includes('falling back to /tmp'))
      assert.ok(fallbackWarning, 'should log warning about falling back to /tmp')

      await storage.shutdown()
    } finally {
      ;(storage as any).ensureDirectory = origEnsure
      logger.warn = originalWarn
    }
  })

  it('gracefully degrades to memory-only spool when custom directory is unwritable', async () => {
    const storage = new PersistentStorage()
    const impossibleDir = process.platform === 'win32'
      ? 'Z:\\read-only-volume\\lynktrace'
      : '/proc/read-only-volume/lynktrace'

    storage.configure({ directory: impossibleDir })

    const logger = getLogger()
    const warnings: string[] = []
    const originalWarn = logger.warn
    logger.warn = (msg: string, ...args: any[]) => {
      warnings.push(msg)
      return originalWarn.call(logger, msg, ...args)
    }

    try {
      const replayed = await storage.init()
      assert.deepEqual(replayed, [], 'replayed events should be empty')
      assert.equal(storage.isInitialized, false, 'storage should degrade to in-memory only (isInitialized=false)')

      const degradationWarning = warnings.find(w => w.includes('degrading gracefully to memory-only spool'))
      assert.ok(degradationWarning, 'should log warning about memory-only degradation')

      // Events should still be handled safely in memory without throwing
      assert.doesNotThrow(() => {
        storage.persist({
          type: 'error',
          eventId: 'test-evt-1',
          timestamp: Date.now(),
        } as any)
      })

      assert.doesNotThrow(() => {
        storage.persistBatch([
          { type: 'error', eventId: 'test-evt-2', timestamp: Date.now() } as any,
          { type: 'error', eventId: 'test-evt-3', timestamp: Date.now() } as any,
        ])
      })

      // Flush and shutdown should be safe no-ops
      await assert.doesNotReject(async () => {
        await storage.flush()
        await storage.shutdown()
      })
    } finally {
      logger.warn = originalWarn
    }
  })
})
