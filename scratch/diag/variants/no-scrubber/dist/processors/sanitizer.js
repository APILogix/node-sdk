/**
 * API Payload Scrubber — enterprise-grade PII and sensitive data redaction.
 *
 * Provides configurable redaction for:
 * - Specific API payload fields (headers, query parameters, request/response bodies)
 * - Deep object scrubbing via recursive property traversal
 * - String sanitization using PII detection patterns
 */
import { IMMUTABLE_FLOOR_FIELDS } from '../constants/defaults.js';
const DEFAULT_SENSITIVE_KEYS_PATTERN = /(?:password|passwd|secret|token|api[-_]?key|api[-_]?secret|authorization|cookie|session[-_]?id|credential|private[-_]?key|access[-_]?token|refresh[-_]?token|x-api-key|x-auth-token)/i;
const DEFAULT_SENSITIVE_HEADERS = ['authorization', 'cookie', 'set-cookie', 'x-api-key', 'proxy-authorization'];
/**
 * PII detection patterns. Constructed once at module load and frozen so
 * every call to `sanitizeString` reuses the same compiled regex objects
 * — rebuilding them per call (the previous behaviour) was a measurable
 * hot-path cost when scrubbing breadcrumb / context strings on error
 * events.
 *
 * Each pattern is written to avoid catastrophic backtracking:
 *   - bounded character classes (no `.+` followed by another quantifier),
 *   - anchored on both sides where the input is a known shape,
 *   - lazy quantifiers only when paired with literal terminators.
 *
 * Replacement order matters slightly: more-specific patterns (Bearer,
 * JWT, vendor tokens, PEM) run BEFORE the broad `key=value` rule so a
 * `Authorization=Bearer eyJ...` query value gets replaced once with
 * `Authorization=[REDACTED]` instead of being partially redacted.
 */
const PII_PATTERNS = Object.freeze([
    // ─── Identity / contact PII ─────────────────────────────────────────
    // Start only at the beginning of a local-part run. Retrying at every
    // character of a long non-email string otherwise takes quadratic time.
    { pattern: /(?<![a-zA-Z0-9._%+-])[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, replacement: '[email]' },
    { pattern: /\b(?:\d{4}[-\s]?){3}\d{4}\b/g, replacement: '[card]' },
    { pattern: /\b\d{3}-\d{2}-\d{4}\b/g, replacement: '[ssn]' },
    { pattern: /\b(?:\+1[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b/g, replacement: '[phone]' },
    // ─── Auth tokens (most common shapes) ───────────────────────────────
    { pattern: /Bearer\s+[A-Za-z0-9._~+/=-]+/g, replacement: 'Bearer [REDACTED]' },
    // JWT: three base64url segments separated by dots, header always eyJ.
    { pattern: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{0,}\b/g, replacement: '[jwt]' },
    // ─── Cloud / vendor credentials ────────────────────────────────────
    { pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, replacement: '[aws-access-key]' },
    { pattern: /\b(aws[_-]?secret[_-]?access[_-]?key|aws[_-]?secret)\b\s*[:=]\s*['"]?[A-Za-z0-9/+=]{40}['"]?/gi, replacement: '$1=[REDACTED]' },
    { pattern: /\bgh[posru]_[A-Za-z0-9]{36,}\b/g, replacement: '[gh-token]' },
    { pattern: /\bxox[bpaers]-[A-Za-z0-9-]{10,}\b/g, replacement: '[slack-token]' },
    { pattern: /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/g, replacement: '[stripe-key]' },
    { pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g, replacement: '[google-api-key]' },
    // ─── Database connection strings ───────────────────────────────────
    { pattern: /\b(?:postgres|postgresql|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqp|amqps|mssql|jdbc:[a-z]+):\/\/[^\s"'<>]+/gi, replacement: '[db-url]' },
    // ─── PEM-encoded keys / certificates ───────────────────────────────
    { pattern: /-----BEGIN [A-Z][A-Z0-9 ]+-----[\s\S]+?-----END [A-Z][A-Z0-9 ]+-----/g, replacement: '[pem]' },
    // ─── Generic key=value redaction (kept last; broadest pattern) ─────
    { pattern: /\b(api[-_]?key|api[-_]?secret|access[-_]?token|refresh[-_]?token|client[-_]?secret|password|secret|token|authorization|x-api-key|x-auth-token)=([^&\s]+)/gi, replacement: '$1=[REDACTED]' },
]);
const REDACTED = '[REDACTED]';
const TRUNCATED = '[TRUNCATED]';
/** Hard bound for synchronous text scrubbing across every fallback path. */
export const MAX_SCRUB_STRING_LENGTH = 8 * 1024;
const MAX_SANITIZE_DEPTH = 10;
const MAX_OBJECT_KEYS = 200;
const MAX_SANITIZE_NODES = 2_000;
const MAX_SANITIZE_TOTAL_STRING_CHARS = 512 * 1024;
function createSanitizeBudget() {
    return {
        remainingNodes: MAX_SANITIZE_NODES,
        remainingStringChars: MAX_SANITIZE_TOTAL_STRING_CHARS,
    };
}
class ApiPayloadScrubber {
    customHeaders = new Set();
    customKeysPattern = null;
    redactRequestBody = false;
    redactResponseBody = false;
    configure(config = {}) {
        const userHeaders = Array.isArray(config.sensitiveHeaders) ? config.sensitiveHeaders : [];
        this.customHeaders = new Set([
            ...DEFAULT_SENSITIVE_HEADERS,
            ...userHeaders.map(h => h.toLowerCase()),
        ]);
        const userKeys = Array.isArray(config.sensitiveKeys) ? config.sensitiveKeys : [];
        const allKeys = [...new Set([...IMMUTABLE_FLOOR_FIELDS, ...userKeys])];
        if (allKeys.length > 0) {
            const escapedKeys = allKeys.map(k => k.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&'));
            this.customKeysPattern = new RegExp(`(?:${escapedKeys.join('|')})`, 'i');
        }
        this.redactRequestBody = config.redactRequestBody ?? false;
        this.redactResponseBody = config.redactResponseBody ?? false;
    }
    /**
     * Main entry point for the event pipeline.
     * Deep-scrubs PII and explicitly governs API payloads (headers, query, bodies).
     */
    sanitizeEvent(event) {
        // 1. Explicit API Payload Governance
        if (event.type === 'request') {
            this.scrubRequestEvent(event, createSanitizeBudget());
        }
        else if (event.type === 'span') {
            this.scrubSpanEvent(event);
        }
        // 2. Deep Object Scrubbing (fallback for context/extra data)
        return this.sanitizeValue(event, 0, createSanitizeBudget());
    }
    scrubRequestEvent(event, budget) {
        if (event.headers) {
            event.headers = this.sanitizeHeaders(event.headers, budget);
        }
        if (this.redactRequestBody) {
            if (event.body) {
                event.body = REDACTED;
            }
            if (event.bodySize !== undefined) {
                // Redacting body content, but preserving bodySize metric is usually okay.
                // If compliance requires hiding the size of request payload, we would redact it too.
            }
        }
    }
    scrubSpanEvent(event) {
        if (!event.attributes)
            return;
        const attrs = event.attributes;
        // OTel HTTP semantic conventions
        if (this.redactRequestBody && attrs['http.request.body']) {
            attrs['http.request.body'] = REDACTED;
        }
        if (this.redactResponseBody && attrs['http.response.body']) {
            attrs['http.response.body'] = REDACTED;
        }
        // Scrub header attributes (e.g., http.request.header.authorization)
        let count = 0;
        for (const key in attrs) {
            if (!Object.prototype.hasOwnProperty.call(attrs, key))
                continue;
            if (count++ >= MAX_OBJECT_KEYS)
                break;
            if (key.startsWith('http.request.header.') || key.startsWith('http.response.header.')) {
                const headerName = key.split('.').pop() || '';
                if (this.isSensitiveHeader(headerName)) {
                    attrs[key] = REDACTED;
                }
            }
        }
    }
    /**
     * Sanitize HTTP headers explicitly.
     */
    sanitizeHeaders(headers, budget = createSanitizeBudget()) {
        const sanitized = Object.create(null);
        let count = 0;
        for (const key in headers) {
            if (!Object.prototype.hasOwnProperty.call(headers, key))
                continue;
            if (count >= MAX_OBJECT_KEYS || budget.remainingNodes <= 0) {
                sanitized['__truncated'] = 'additional headers omitted';
                break;
            }
            count++;
            budget.remainingNodes--;
            const value = headers[key];
            if (this.isSensitiveHeader(key) || this.isSensitiveKey(key)) {
                sanitized[key] = REDACTED;
            }
            else if (typeof value === 'string') {
                sanitized[key] = this.sanitizeString(value, budget);
            }
            else {
                sanitized[key] = this.sanitizeObject(value, 0, new WeakSet(), budget);
            }
        }
        return sanitized;
    }
    isSensitiveHeader(headerName) {
        const normalized = headerName.toLowerCase();
        return DEFAULT_SENSITIVE_HEADERS.includes(normalized) || this.customHeaders.has(normalized);
    }
    isSensitiveKey(key) {
        if (this.customKeysPattern && this.customKeysPattern.test(key))
            return true;
        return DEFAULT_SENSITIVE_KEYS_PATTERN.test(key);
    }
    sanitizeValue(root, depth, budget) {
        const seen = new WeakSet();
        return this.sanitizeObject(root, depth, seen, budget);
    }
    sanitizeObject(value, depth, seen, budget) {
        if (budget.remainingNodes <= 0)
            return TRUNCATED;
        budget.remainingNodes--;
        if (depth >= MAX_SANITIZE_DEPTH)
            return TRUNCATED;
        if (value === null || value === undefined)
            return value;
        if (typeof value === 'string')
            return this.sanitizeString(value, budget);
        if (typeof value === 'bigint')
            return value.toString();
        if (typeof value === 'function' || typeof value === 'symbol')
            return '[Unserializable]';
        if (typeof value !== 'object')
            return value;
        const obj = value;
        if (obj instanceof Date)
            return obj.toISOString();
        if (obj instanceof RegExp)
            return obj.toString();
        if (typeof Buffer !== 'undefined' && Buffer.isBuffer(obj)) {
            return `[Binary:${obj.byteLength}b]`;
        }
        if (obj instanceof Uint8Array) {
            return `[Binary:${obj.byteLength}b]`;
        }
        if (seen.has(obj))
            return '[Circular]';
        seen.add(obj);
        try {
            if (obj instanceof Map) {
                const result = [];
                let count = 0;
                for (const [key, nested] of obj) {
                    if (count >= MAX_OBJECT_KEYS || budget.remainingNodes <= 0)
                        break;
                    result.push([
                        this.sanitizeObject(key, depth + 1, seen, budget),
                        this.sanitizeObject(nested, depth + 1, seen, budget),
                    ]);
                    count++;
                }
                if (obj.size > count)
                    result.push(TRUNCATED);
                return result;
            }
            if (obj instanceof Set) {
                const result = [];
                let count = 0;
                for (const nested of obj) {
                    if (count >= MAX_OBJECT_KEYS || budget.remainingNodes <= 0)
                        break;
                    result.push(this.sanitizeObject(nested, depth + 1, seen, budget));
                    count++;
                }
                if (obj.size > count)
                    result.push(TRUNCATED);
                return result;
            }
            if (Array.isArray(value)) {
                const result = [];
                const limit = Math.min(value.length, MAX_OBJECT_KEYS);
                for (let i = 0; i < limit; i++) {
                    if (budget.remainingNodes <= 0)
                        break;
                    result.push(this.sanitizeObject(value[i], depth + 1, seen, budget));
                }
                if (value.length > result.length) {
                    result.push(TRUNCATED);
                }
                return result;
            }
            const result = Object.create(null);
            let count = 0;
            let truncated = false;
            for (const key in value) {
                if (!Object.prototype.hasOwnProperty.call(value, key))
                    continue;
                if (count >= MAX_OBJECT_KEYS || budget.remainingNodes <= 0) {
                    truncated = true;
                    break;
                }
                count++;
                if (!isSafeKey(key))
                    continue;
                const nested = value[key];
                if (this.isSensitiveKey(key)) {
                    result[key] = REDACTED;
                }
                else {
                    result[key] = this.sanitizeObject(nested, depth + 1, seen, budget);
                }
            }
            if (truncated)
                result['__truncated'] = 'additional keys omitted';
            return result;
        }
        finally {
            seen.delete(obj);
        }
    }
    sanitizeString(value, budget) {
        // Never run regexes against unbounded caller-controlled text. Discard the
        // suffix instead of forwarding it untouched; otherwise secrets beyond the
        // scan window could bypass redaction.
        const allowedChars = Math.min(MAX_SCRUB_STRING_LENGTH, budget.remainingStringChars);
        const truncated = value.length > allowedChars;
        let sanitized = truncated ? value.slice(0, allowedChars) : value;
        budget.remainingStringChars -= sanitized.length;
        // PII_PATTERNS is module-frozen — compiled once, reused across every
        // call. The previous implementation rebuilt the regex array per call
        // which was a measurable hot-path cost when scrubbing breadcrumbs and
        // context strings on error events.
        for (const { pattern, replacement } of PII_PATTERNS) {
            if (pattern.source.startsWith('\\beyJ')) {
                sanitized = replaceJwtTokens(sanitized);
            }
            else {
                sanitized = sanitized.replace(pattern, replacement);
            }
        }
        return truncated ? `${sanitized}…[truncated]` : sanitized;
    }
}
/** Linear token walk with an anchored JWT shape check. */
function replaceJwtTokens(value) {
    return value.replace(/[A-Za-z0-9_.-]+/g, token => {
        const firstDot = token.indexOf('.');
        const secondDot = firstDot < 0 ? -1 : token.indexOf('.', firstDot + 1);
        if (firstDot < 4 || secondDot < 0 || secondDot === token.length - 1)
            return token;
        const header = token.slice(0, firstDot);
        const payload = token.slice(firstDot + 1, secondDot);
        const signature = token.slice(secondDot + 1);
        return header.startsWith('eyJ') && header.length >= 11
            && payload.startsWith('eyJ') && payload.length >= 11
            && signature.length >= 8
            && /^[A-Za-z0-9_-]+$/.test(header)
            && /^[A-Za-z0-9_-]+$/.test(payload)
            && /^[A-Za-z0-9_-]+$/.test(signature)
            ? '[jwt]'
            : token;
    });
}
export const apiPayloadScrubber = new ApiPayloadScrubber();
// Backward compatibility exports
export function sanitizeEvent(event) {
    return apiPayloadScrubber.sanitizeEvent(event);
}
export function sanitizeHeaders(headers) {
    return apiPayloadScrubber.sanitizeHeaders(headers);
}
function isSafeKey(key) {
    return key !== '__proto__' && key !== 'constructor' && key !== 'prototype';
}
