import { randomFillSync } from 'crypto'

/**
 * Pre-computed lookup table for 2-character hex strings [00..ff].
 * Significantly outperforms `toString(16).padStart(2, '0')` on hot paths.
 */
const BYTE_TO_HEX: string[] = new Array(256)
const hex = Uint8Array.from('0123456789abcdef', digit => digit.charCodeAt(0))
for (let i = 0; i < 256; i++) {
  BYTE_TO_HEX[i] = i.toString(16).padStart(2, '0')
}

/**
 * 4KB CSPRNG entropy pool buffer.
 * Batching random bytes via `randomFillSync` amortizes the V8/Node C++ crypto
 * binding boundary crossing overhead by >90% compared to per-call invocations.
 */
const POOL_SIZE = 4096
const pool = new Uint8Array(POOL_SIZE)
let poolOffset = POOL_SIZE
let entropyFillerOverride: ((target: Uint8Array<ArrayBuffer>) => void) | null = null

/**
 * Fill `target` with entropy using Node's `crypto.randomFillSync`, falling back
 * to Web Crypto (`globalThis.crypto.getRandomValues`) and finally a fail-open
 * `Math.random()` fill for non-cryptographic observability IDs so a CSPRNG
 * fault never crashes the host application.
 */
export function fillEntropyWithFallback(
  target: Uint8Array<ArrayBuffer>,
  primary: (buf: Uint8Array<ArrayBuffer>) => unknown = randomFillSync,
  webCrypto: ((buf: Uint8Array<ArrayBuffer>) => unknown) | undefined =
    typeof globalThis !== 'undefined' && typeof globalThis.crypto?.getRandomValues === 'function'
      ? (buf) => globalThis.crypto.getRandomValues(buf)
      : undefined,
): 'node-crypto' | 'web-crypto' | 'math-random' {
  try {
    primary(target)
    return 'node-crypto'
  } catch {
    if (webCrypto) {
      try {
        webCrypto(target)
        return 'web-crypto'
      } catch {
        // Fall through to fail-open non-cryptographic fallback
      }
    }
    for (let i = 0; i < target.length; i++) {
      target[i] = (Math.random() * 256) | 0
    }
    return 'math-random'
  }
}

/** @internal Test hook to force crypto fallback paths or deterministic entropy. */
export function _setEntropyFillerForTesting(fn: ((target: Uint8Array<ArrayBuffer>) => void) | null): void {
  entropyFillerOverride = fn
  poolOffset = POOL_SIZE
}

function refillPool(): void {
  if (entropyFillerOverride) {
    entropyFillerOverride(pool)
  } else {
    fillEntropyWithFallback(pool)
  }
  poolOffset = 0
}

/**
 * Monotonic state tracking per RFC 9562 Section 6.2 (Method 1).
 * Guarantees strict monotonicity across multiple UUIDs generated within the
 * same millisecond or during sub-millisecond clock jitter.
 */
let lastTimestamp = -1
let sequenceCounter = 0

/**
 * Generates an RFC 9562 compliant UUIDv7 string.
 *
 * Layout:
 * - 48 bits: Unix timestamp in milliseconds (`Date.now()`).
 * -  4 bits: Version `0b0111` (`7`).
 * - 12 bits: Intra-millisecond sequence counter (`rand_a`) for monotonic ordering.
 * -  2 bits: Variant `0b10` (RFC 9562 / RFC 4122).
 * - 62 bits: Cryptographically secure pseudorandom entropy (`rand_b`).
 *
 * Optimizations:
 * 1. 4096-byte batched entropy pool via `randomFillSync` avoids per-call CSPRNG syscalls.
 * 2. 256-entry lookup table for instant byte-to-hex formatting without allocations.
 * 3. Monotonic sub-millisecond sequence tracking ensures optimal PostgreSQL B-tree locality.
 */
export function generateId(): string {
  // We need 10 bytes of entropy: 2 for sequence seeding + 8 for rand_b
  if (poolOffset > POOL_SIZE - 10) {
    refillPool()
  }

  let now = Date.now()
  if (!Number.isFinite(now) || now < 0) {
    now = 0
  }

  if (now > lastTimestamp) {
    lastTimestamp = now
    // Seed the 12-bit sequence counter with pseudo-random bits from the pool
    const r0 = pool[poolOffset++]!
    const r1 = pool[poolOffset++]!
    sequenceCounter = ((r0 << 8) | r1) & 0x0fff
  } else {
    // Same millisecond (or slight backward clock drift): increment counter
    sequenceCounter = (sequenceCounter + 1) & 0x0fff
    if (sequenceCounter === 0) {
      // 12-bit sequence rolled over within 1 ms; advance virtual clock
      lastTimestamp++
      now = lastTimestamp
    } else {
      now = lastTimestamp
    }
    // Advance pool offset by 2 bytes to maintain uniform alignment
    poolOffset += 2
  }

  // 48-bit timestamp split into high 16 bits and low 32 bits
  const timeHi = (now / 0x100000000) | 0
  const timeLo = (now >>> 0)

  const b0 = (timeHi >>> 8) & 0xff
  const b1 = timeHi & 0xff
  const b2 = (timeLo >>> 24) & 0xff
  const b3 = (timeLo >>> 16) & 0xff
  const b4 = (timeLo >>> 8) & 0xff
  const b5 = timeLo & 0xff

  // Byte 6: 4-bit version 7 (0x70) | top 4 bits of sequence
  const b6 = 0x70 | ((sequenceCounter >>> 8) & 0x0f)
  // Byte 7: low 8 bits of sequence
  const b7 = sequenceCounter & 0xff

  // Byte 8: 2-bit variant 1 (0x80) | top 6 bits of rand_b
  const b8 = 0x80 | (pool[poolOffset++]! & 0x3f)

  // Bytes 9..15: 7 random bytes
  const b9 = pool[poolOffset++]!
  const b10 = pool[poolOffset++]!
  const b11 = pool[poolOffset++]!
  const b12 = pool[poolOffset++]!
  const b13 = pool[poolOffset++]!
  const b14 = pool[poolOffset++]!
  const b15 = pool[poolOffset++]!

  // Emit a flat string directly. The old chain of short concatenations
  // allocated intermediate strings that were flattened for worker export.
  return String.fromCharCode(
    hex[b0 >>> 4]!, hex[b0 & 15]!, hex[b1 >>> 4]!, hex[b1 & 15]!,
    hex[b2 >>> 4]!, hex[b2 & 15]!, hex[b3 >>> 4]!, hex[b3 & 15]!, 45,
    hex[b4 >>> 4]!, hex[b4 & 15]!, hex[b5 >>> 4]!, hex[b5 & 15]!, 45,
    hex[b6 >>> 4]!, hex[b6 & 15]!, hex[b7 >>> 4]!, hex[b7 & 15]!, 45,
    hex[b8 >>> 4]!, hex[b8 & 15]!, hex[b9 >>> 4]!, hex[b9 & 15]!, 45,
    hex[b10 >>> 4]!, hex[b10 & 15]!, hex[b11 >>> 4]!, hex[b11 & 15]!,
    hex[b12 >>> 4]!, hex[b12 & 15]!, hex[b13 >>> 4]!, hex[b13 & 15]!,
    hex[b14 >>> 4]!, hex[b14 & 15]!, hex[b15 >>> 4]!, hex[b15 & 15]!,
  )
}

/**
 * Direct alias for generateId() adhering to RFC 9562 UUIDv7.
 */
export const generateUuidV7 = generateId

/**
 * Generates a compact 16-character hex ID (64-bit entropy).
 * Useful for span IDs and short correlation identifiers.
 * Reads directly from the pre-allocated entropy pool.
 */
export function generateShortId(): string {
  if (poolOffset > POOL_SIZE - 8) {
    refillPool()
  }
  return (
    BYTE_TO_HEX[pool[poolOffset++]!]! +
    BYTE_TO_HEX[pool[poolOffset++]!]! +
    BYTE_TO_HEX[pool[poolOffset++]!]! +
    BYTE_TO_HEX[pool[poolOffset++]!]! +
    BYTE_TO_HEX[pool[poolOffset++]!]! +
    BYTE_TO_HEX[pool[poolOffset++]!]! +
    BYTE_TO_HEX[pool[poolOffset++]!]! +
    BYTE_TO_HEX[pool[poolOffset++]!]!
  )
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/**
 * Validates a standard UUID string format (supporting RFC 9562 v7 and RFC 4122 v1-v5).
 */
export function isValidUUID(value: string): boolean {
  return typeof value === 'string' && value.length === 36 && UUID_REGEX.test(value)
}

/**
 * Validates specifically that a UUID is version 7 per RFC 9562.
 */
export function isValidUUIDv7(value: string): boolean {
  return typeof value === 'string' && value.length === 36 && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
}

/**
 * Extracts the 48-bit Unix epoch millisecond timestamp embedded in a UUIDv7.
 * Returns `null` if the provided string is not a valid RFC 9562 UUIDv7.
 */
export function extractTimestampFromUUIDv7(uuid: string): number | null {
  if (!isValidUUIDv7(uuid)) return null
  const clean = uuid.replace(/-/g, '')
  return parseInt(clean.slice(0, 12), 16)
}
