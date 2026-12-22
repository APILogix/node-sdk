import { parentPort } from 'worker_threads'
import { gzipSync, brotliCompressSync, constants as zlibConstants } from 'zlib'
import { SecurityScrubber } from '../processors/security-scrubber.js'
import { sanitizeEvent } from '../processors/sanitizer.js'
import type { PrivacyConfig } from '../types/config.js'
import type { SDKEvent } from '../types/event.js'
import { safeJsonStringify } from '../utils/safe-json.js'
import { sanitizeResourceAttributes } from '../utils/resource-context.js'
import { encodeWire } from './wire-snapshot.js'

let workerScrubber: SecurityScrubber | null = null
let currentPrivacyConfigJson = ''

function getOrCreateScrubber(config?: PrivacyConfig): SecurityScrubber | null {
  if (!config) return workerScrubber
  try {
    const configJson = JSON.stringify(config)
    if (!workerScrubber || configJson !== currentPrivacyConfigJson) {
      currentPrivacyConfigJson = configJson
      workerScrubber = SecurityScrubber.initialize(config)
    }
  } catch {
    if (!workerScrubber) {
      workerScrubber = SecurityScrubber.getInstance()
    }
  }
  return workerScrubber
}

if (parentPort) {
  parentPort.on('message', (message) => {
    if (message?.type === 'close') {
      process.exit(0)
      return
    }

    const { id, events, route, timestamp, privacyConfig, compression, maxPayloadBytes, resource } = message
    try {
      let safeEvents = events
      if (Array.isArray(events)) {
        const scrubber = getOrCreateScrubber(privacyConfig)
        if (scrubber) {
          safeEvents = scrubber.scrubBatch(events as SDKEvent[])
        } else {
          safeEvents = (events as SDKEvent[]).map(e => sanitizeEvent(e))
        }
      }

      const payload = route
        ? { events: safeEvents, route, timestamp: timestamp ?? Date.now(), ...(resource ? { resource: sanitizeResourceAttributes(resource, workerScrubber) } : {}) }
        : safeEvents

      const encoded = message.type === 'prepared' ? encodeWire(message.prepared) : safeJsonStringify(payload)
      const originalSize = Buffer.byteLength(encoded)

      if (typeof maxPayloadBytes === 'number' && maxPayloadBytes > 0 && originalSize > maxPayloadBytes) {
        try {
          parentPort!.postMessage({ id, tooLarge: true, originalSize })
        } catch {}
        return
      }

      let buffer: Buffer = typeof encoded === 'string' ? Buffer.from(encoded, 'utf8') : encoded

      let algorithm = 'none'
      let compressedSize = originalSize

      if (compression === 'gzip') {
        buffer = gzipSync(buffer, { level: 1 })
        algorithm = 'gzip'
        compressedSize = buffer.length
      } else if (compression === 'brotli') {
        buffer = brotliCompressSync(buffer, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 1 } })
        algorithm = 'brotli'
        compressedSize = buffer.length
      }

      // Copy exactly the encoded range, never transfer a shared Buffer slab.
      const ab = Uint8Array.from(buffer).buffer
      try {
        parentPort!.postMessage(
          { id, buffer: Buffer.from(ab), algorithm, originalSize, compressedSize },
          [ab]
        )
      } catch (postErr) {
        try {
          parentPort!.postMessage({ id, error: postErr instanceof Error ? postErr.message : String(postErr) })
        } catch {}
      }
    } catch (err) {
      try {
        parentPort!.postMessage({ id, error: err instanceof Error ? err.message : String(err) })
      } catch {}
    }
  })
}
