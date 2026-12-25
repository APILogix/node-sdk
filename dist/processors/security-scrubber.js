import { mapSpanTree } from '../utils/span-tree.js';
import { getLogger } from '../utils/logger.js';
import { isIP } from 'node:net';
import { MAX_SCRUB_STRING_LENGTH } from './sanitizer.js';
import { IMMUTABLE_FLOOR_HEADERS, IMMUTABLE_FLOOR_FIELDS } from '../constants/defaults.js';
const REDACTED = '[Redacted]';
const TRUNCATED = '[Truncated]';
const MAX_SCRUB_NODES_PER_EVENT = 2_000;
const MAX_SCRUB_COLLECTION_ITEMS = 500;
const MAX_SCRUB_TOTAL_STRING_CHARS = 512 * 1024;
const EXACT_ONLY_SENSITIVE_FIELDS = new Set(['card', 'pan']);
const NON_SECRET_TOKEN_INDICATORS = new Set([
    'count', 'total', 'usage', 'prompt', 'completion', 'consumed', 'balance', 'remaining',
]);
const COMMON_TOKEN_WORDS = new Set([
    'expired', 'invalid', 'missing', 'revoked', 'required', 'rejected',
    'failed', 'not', 'found', 'cannot', 'could', 'should', 'would',
    'error', 'format', 'length', 'expected', 'provided',
]);
const BEARER_TEST = /bearer/i;
const BASIC_TEST = /basic/i;
const SECRET_WORD_TEST = /(?:api[-_]?key|secret|password|token|auth)/i;
const ALPHA_ONLY = /^[a-z]+$/i;
const DIGIT_TEST = /\d/;
const TIME_PATTERN = /^\d{1,2}:\d{2}:\d{2}$/;
const MAC_PATTERN = /^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i;
function safeSlice(str, maxLen) {
    let len = Math.min(str.length, maxLen);
    if (len > 0 && len < str.length) {
        const code = str.charCodeAt(len - 1);
        if (code >= 0xd800 && code <= 0xdbff) {
            len -= 1;
        }
    }
    return str.slice(0, len);
}
const SYSTEM_ID_KEYS = new Set([
    'type',
    'eventId',
    'traceId',
    'spanId',
    'parentSpanId',
    'requestId',
    'sessionId',
    'userId',
    'fingerprint',
    'timestamp',
    'startTime',
    'endTime',
    'duration',
    'exclusiveDuration',
    'latency',
    'statusCode',
    'status',
    'http.status_code',
    'http.response.status_code',
    'http.request.method',
    'url.scheme',
    'server.port',
    'status_code',
    'error.code',
    'code',
    'errorCode',
    'error_code',
    'kind',
    'method',
    'severity',
    'level',
    'metricName',
    'metricType',
    'profileType',
    'monitorSlug',
    'handled',
    'classification',
    'mechanism',
]);
export { IMMUTABLE_FLOOR_HEADERS, IMMUTABLE_FLOOR_FIELDS };
export class SecurityScrubber {
    static instance = null;
    captureConfig;
    scrubbingConfig;
    piiConfig;
    destroyed = false;
    revision = 0;
    get policyRevision() { return this.revision; }
    // Pre-compiled sets for O(1) lookups. Headers and the unified `fields`
    // list each get their own lowercased Set so callers can avoid recomputing
    // them on every event.
    sensitiveHeaders;
    sensitiveFields;
    normalizedHeaders;
    normalizedFields;
    maxDepth = 10;
    keySensitivityCache = new Map();
    cleanStrings = new Set();
    static MAX_CACHE_SIZE = 2000;
    static MAX_CLEAN_STRING_CACHE = 1024;
    static MAX_CLEAN_STRING_LEN = 128;
    // PII patterns
    static EMAIL_PATTERN = /(?<![a-zA-Z0-9._%+-])[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
    // Delimiters are optional but bounded; an unbounded whitespace quantifier
    // here allowed a hostile run of spaces to trigger catastrophic backtracking.
    static PHONE_PATTERN = /(?<![a-zA-Z0-9])((?:\+?1[-. ]?)?\(?\d{3}\)?[-. ]?\d{3}[-. ]?\d{4})(?![a-zA-Z0-9])/g;
    static IPV4_PATTERN = /\b(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\b/g;
    static BRACKETED_IPV6_PATTERN = /\[([0-9A-Fa-f:.]+)(%[0-9A-Za-z_.-]+)?\](?::\d{1,5})?/g;
    static IPV6_CANDIDATE_PATTERN = /(?<![0-9A-Za-z])([0-9A-Fa-f:.]+(?:%[0-9A-Za-z_.-]+)?)(?![0-9A-Za-z])/g;
    // Credit Card Primary Account Numbers: 13-19 digits, formatted (4-4-4-4, 4-6-5) or contiguous
    static CREDIT_CARD_PATTERN = /(?<!\d)(?:\d{4}[-\s]\d{4}[-\s]\d{4}[-\s]\d{1,4}|\d{4}[-\s]\d{6}[-\s]\d{4,5}|\d{13,19})(?!\d)/g;
    // US Social Security Numbers (Area != 000, 666, 900-999; Group != 00; Serial != 0000)
    static SSN_PATTERN = /(?<!\d)(?!000|666|9\d{2})(\d{3})[- ](?!00)(\d{2})[- ](?!0000)(\d{4})(?!\d)/g;
    /**
     * Validate a credit card Primary Account Number (PAN) using the Luhn mod-10 algorithm.
     */
    static isValidLuhn(digits) {
        if (digits.length < 13 || digits.length > 19)
            return false;
        let sum = 0;
        let shouldDouble = false;
        for (let i = digits.length - 1; i >= 0; i--) {
            let digit = parseInt(digits.charAt(i), 10);
            if (Number.isNaN(digit))
                return false;
            if (shouldDouble) {
                digit *= 2;
                if (digit > 9)
                    digit -= 9;
            }
            sum += digit;
            shouldDouble = !shouldDouble;
        }
        return sum % 10 === 0;
    }
    constructor(config) {
        this.captureConfig = { ...(config?.capture ?? {}) };
        this.scrubbingConfig = { ...(config?.scrubbing ?? {}) };
        this.piiConfig = { ...(config?.piiDetection ?? {}) };
        this.maxDepth = config?.scrubbing?.maxDepth ?? 10;
        const userHeaders = Array.isArray(config?.scrubbing?.headers) ? config.scrubbing.headers : [];
        const userFields = Array.isArray(config?.scrubbing?.fields) ? config.scrubbing.fields : [];
        this.sensitiveHeaders = new Set([
            ...IMMUTABLE_FLOOR_HEADERS,
            ...userHeaders.map((h) => String(h).toLowerCase()),
        ]);
        this.sensitiveFields = new Set([
            ...IMMUTABLE_FLOOR_FIELDS,
            ...userFields.map((f) => String(f).toLowerCase()),
        ]);
        this.normalizedHeaders = new Set([...this.sensitiveHeaders].map(h => h.replace(/[-_]/g, '')));
        this.normalizedFields = new Set([...this.sensitiveFields].map(f => f.replace(/[-_]/g, '')));
    }
    /** Independent scrubber for resource snapshots; does not replace the event policy. */
    static createIsolated(config) {
        return new SecurityScrubber(config);
    }
    getPrivacyConfig() {
        return {
            capture: { ...this.captureConfig },
            scrubbing: {
                enabled: this.scrubbingConfig.enabled,
                headers: [...this.sensitiveHeaders],
                fields: [...this.sensitiveFields],
                maxDepth: this.maxDepth,
            },
            piiDetection: { ...this.piiConfig },
        };
    }
    static initialize(config) {
        if (SecurityScrubber.instance) {
            SecurityScrubber.instance.destroy();
        }
        SecurityScrubber.instance = new SecurityScrubber(config);
        return SecurityScrubber.instance;
    }
    static getInstance() {
        return SecurityScrubber.instance;
    }
    /**
     * Scrub an event. Returns a new event with sensitive data redacted.
     * Never mutates the original event. Never throws.
     */
    scrub(event) {
        if (this.destroyed)
            return event;
        try {
            const clone = { ...event };
            const isTrace = event.type === 'trace';
            const budget = {
                remainingNodes: isTrace ? 250_000 : MAX_SCRUB_NODES_PER_EVENT,
                remainingStringChars: isTrace ? 4 * 1024 * 1024 : MAX_SCRUB_TOTAL_STRING_CHARS,
            };
            const hasHeaderRules = this.scrubbingConfig.enabled && this.sensitiveHeaders.size > 0;
            const hasFieldRules = this.scrubbingConfig.enabled && this.sensitiveFields.size > 0;
            // Scrub headers
            if (hasHeaderRules && 'headers' in clone && typeof clone['headers'] === 'object' && clone['headers'] !== null) {
                clone['headers'] = this.scrubHeaders(clone['headers'], budget);
            }
            // Scrub query params
            if (hasFieldRules && 'query' in clone && typeof clone['query'] === 'object' && clone['query'] !== null) {
                clone['query'] = this.scrubQueryParams(clone['query'], budget);
            }
            // Scrub URL query string
            if (hasFieldRules && 'url' in clone && typeof clone['url'] === 'string') {
                const url = clone['url'];
                clone['url'] = url.length > MAX_SCRUB_STRING_LENGTH
                    ? TRUNCATED
                    : this.scrubUrlQueryString(url);
            }
            // Deep-copy and scrub every payload section, including scope-provided
            // `extra`, `contexts`, `rootSpan`, and embedded `spans`. This prevents sensitive keys from escaping
            // merely because a new event field was added, and preserves caller
            // immutability for nested objects/arrays.
            for (const key of Object.keys(clone)) {
                const value = clone[key];
                if (key === 'metadata' ||
                    (key === 'headers' && hasHeaderRules) ||
                    (key === 'query' && hasFieldRules) ||
                    (key === 'url' && hasFieldRules) ||
                    SYSTEM_ID_KEYS.has(key) ||
                    SecurityScrubber.DANGEROUS_KEYS.has(key)) {
                    if (SecurityScrubber.DANGEROUS_KEYS.has(key))
                        delete clone[key];
                    continue;
                }
                try {
                    if (clone['type'] === 'trace' && key === 'rootSpan') {
                        clone[key] = mapSpanTree(value, node => {
                            const fields = {};
                            const isNullProto = Object.getPrototypeOf(node) === null;
                            for (const nodeKey in node) {
                                if (nodeKey === 'children' || (!isNullProto && !Object.prototype.hasOwnProperty.call(node, nodeKey)))
                                    continue;
                                if (SecurityScrubber.DANGEROUS_KEYS.has(nodeKey))
                                    continue;
                                fields[nodeKey] = node[nodeKey];
                            }
                            return this.scrubValueWithBudget(fields, 0, undefined, budget, true);
                        });
                    }
                    else {
                        clone[key] = this.scrubValueWithBudget(value, 0, undefined, budget, true);
                    }
                }
                catch (err) {
                    // Fail closed: drop an unreadable section rather than emit a placeholder
                    // that could stand in for a partially scrubbed payload.
                    getLogger().warn(`[SecurityScrubber] Dropping unreadable event section "${key}": ${err instanceof Error ? err.message : String(err)}`);
                    delete clone[key];
                }
            }
            return clone;
        }
        catch (err) {
            getLogger().warn(`[SecurityScrubber] Error during scrubbing: ${err instanceof Error ? err.message : String(err)}`);
            return stripSensitiveSections(event);
        }
    }
    scrubBatch(events) {
        if (this.destroyed)
            return events;
        return events.map(e => this.scrub(e));
    }
    /**
     * Determine if a field or attribute key matches sensitive field/header rules.
     * Checks full key as well as trailing component (e.g. `http.request.header.authorization` -> `authorization`).
     */
    isKeySensitive(rawKey) {
        if (!this.scrubbingConfig.enabled)
            return false;
        const cached = this.keySensitivityCache.get(rawKey);
        if (cached !== undefined)
            return cached;
        const key = rawKey.toLowerCase();
        // Explicitly exclude error.code and status codes from secret scrubbing
        if (key === 'code' || key === 'errorcode' || key === 'error_code' || key === 'error.code' || key === 'statuscode' || key === 'status_code') {
            if (this.keySensitivityCache.size >= SecurityScrubber.MAX_CACHE_SIZE) {
                const oldestKey = this.keySensitivityCache.keys().next().value;
                if (oldestKey !== undefined)
                    this.keySensitivityCache.delete(oldestKey);
            }
            this.keySensitivityCache.set(rawKey, false);
            return false;
        }
        let isSensitive = false;
        if (this.sensitiveFields.has(key) || this.sensitiveHeaders.has(key)) {
            isSensitive = true;
        }
        else {
            const normalized = key.replace(/[-_]/g, '');
            if (this.normalizedFields.has(normalized) || this.normalizedHeaders.has(normalized)) {
                isSensitive = true;
            }
            else {
                const parts = key.split(/[\.:]/);
                const lastPart = parts[parts.length - 1];
                if (lastPart && (this.sensitiveFields.has(lastPart) || this.sensitiveHeaders.has(lastPart))) {
                    isSensitive = true;
                }
                else {
                    // Check compound names (camelCase, snake_case, etc.)
                    const wordTokens = rawKey
                        .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
                        .toLowerCase()
                        .split(/[^a-z0-9]+/)
                        .filter(Boolean);
                    const hasCountIndicator = wordTokens.some(w => NON_SECRET_TOKEN_INDICATORS.has(w));
                    for (const w of wordTokens) {
                        if (EXACT_ONLY_SENSITIVE_FIELDS.has(w)) {
                            continue;
                        }
                        if (this.sensitiveFields.has(w) || this.sensitiveHeaders.has(w)) {
                            if (w === 'token' && hasCountIndicator) {
                                continue;
                            }
                            isSensitive = true;
                            break;
                        }
                    }
                }
            }
        }
        if (this.keySensitivityCache.size >= SecurityScrubber.MAX_CACHE_SIZE) {
            const oldestKey = this.keySensitivityCache.keys().next().value;
            if (oldestKey !== undefined)
                this.keySensitivityCache.delete(oldestKey);
        }
        this.keySensitivityCache.set(rawKey, isSensitive);
        return isSensitive;
    }
    /**
     * Scrub an arbitrary value (object, array, or string) with the active
     * field-redaction and PII rules. Used for payload sections that are not
     * part of the fixed event shape — e.g. `LogEvent.args`,
     * profile payloads, aggregated trace spans. Returns a new value; never
     * mutates the input. Never throws.
     */
    isSystemIdKey(key) {
        return SYSTEM_ID_KEYS.has(key);
    }
    scrubUrlString(url) {
        if (this.destroyed)
            return url;
        if (url.length > MAX_SCRUB_STRING_LENGTH)
            url = safeSlice(url, MAX_SCRUB_STRING_LENGTH);
        return this.scrubUrlQueryString(url);
    }
    /** Fast single-string scrubber without WeakSet or ScrubBudget allocations. */
    scrubString(value, maxLength = MAX_SCRUB_STRING_LENGTH) {
        if (this.destroyed)
            return value;
        const allowed = Math.min(maxLength, MAX_SCRUB_STRING_LENGTH);
        const truncated = value.length > allowed;
        const str = truncated ? safeSlice(value, allowed) : value;
        if (!truncated && str.length <= SecurityScrubber.MAX_CLEAN_STRING_LEN && this.cleanStrings.has(str)) {
            return str;
        }
        const cleaned = this.scrubStringCore(str, 0, undefined, undefined, truncated);
        return cleaned;
    }
    scrubValue(value, depth = 0, seen) {
        if (typeof value === 'string') {
            if (this.destroyed)
                return value;
            return this.scrubString(value);
        }
        if (value === null || typeof value !== 'object') {
            if (this.destroyed)
                return value;
            if (typeof value === 'bigint')
                return value.toString();
            if (typeof value === 'function' || typeof value === 'symbol')
                return '[Unserializable]';
            return value;
        }
        return this.scrubValueWithBudget(value, depth, seen, {
            remainingNodes: MAX_SCRUB_NODES_PER_EVENT,
            remainingStringChars: MAX_SCRUB_TOTAL_STRING_CHARS,
        });
    }
    scrubStringCore(value, depth, seen, budget, truncated) {
        let str = value;
        let isJsonCandidate = false;
        if (this.scrubbingConfig.enabled && str.length >= 2 && str.length <= 64 * 1024) {
            const c0 = str.charCodeAt(0);
            const cEnd = str.charCodeAt(str.length - 1);
            if ((c0 === 123 && cEnd === 125 && str.includes(':')) ||
                (c0 === 91 && cEnd === 93 && (str.includes(',') || str.includes('"') || DIGIT_TEST.test(str)))) {
                isJsonCandidate = true;
                try {
                    const parsed = JSON.parse(str);
                    if (typeof parsed === 'object' && parsed !== null) {
                        const activeBudget = budget ?? {
                            remainingNodes: MAX_SCRUB_NODES_PER_EVENT,
                            remainingStringChars: MAX_SCRUB_TOTAL_STRING_CHARS,
                        };
                        return JSON.stringify(this.scrubValueWithBudget(parsed, depth + 1, seen, activeBudget));
                    }
                }
                catch {
                    // Not valid JSON, continue with string pattern scrubbing
                }
            }
        }
        // Single ASCII pre-scan gates both PII regexes and secret/token regexes with zero false negatives.
        let digitCount = 0;
        let colonCount = 0;
        let hasAt = false;
        let hasDot = false;
        let hasBracket = false;
        let hasB = false;
        let hasE = false;
        let hasUnderscore = false;
        let hasA = false;
        let hasSecretLead = false;
        let hasEqOrColon = false;
        let hasSpace = false;
        for (let i = 0; i < str.length; i++) {
            const ch = str.charCodeAt(i);
            if (ch >= 48 && ch <= 57) {
                if (digitCount < 13)
                    digitCount++;
            }
            else if (ch === 58) {
                if (colonCount < 2)
                    colonCount++;
                hasEqOrColon = true;
            }
            else if (ch === 61) {
                hasEqOrColon = true;
            }
            else if (ch === 32 || ch === 9 || ch === 10 || ch === 11 || ch === 12 || ch === 13 || ch > 127) {
                hasSpace = true;
            }
            else if (ch === 64) {
                hasAt = true;
            }
            else if (ch === 46) {
                hasDot = true;
            }
            else if (ch === 91) {
                hasBracket = true;
            }
            else if (ch === 66 || ch === 98) {
                hasB = true;
            }
            else if (ch === 101) {
                hasE = true;
            }
            else if (ch === 95) {
                hasUnderscore = true;
            }
            else if (ch === 65) {
                hasA = true;
                hasSecretLead = true;
            }
            else if (ch === 97 || ch === 83 || ch === 115 || ch === 80 || ch === 112 || ch === 84 || ch === 116) {
                hasSecretLead = true;
            }
        }
        if (this.piiConfig.enabled && (digitCount >= 4 || hasAt || colonCount >= 2)) {
            str = this.scrubPiiWithHints(str, digitCount, colonCount, hasAt, hasDot, hasBracket);
        }
        if (this.scrubbingConfig.enabled && str.length >= 3) {
            if (hasB && BEARER_TEST.test(str)) {
                str = str.replace(/Bearer\s+[A-Za-z0-9_\-\.]+/gi, 'Bearer [Redacted]');
                str = str.replace(/\b(bearer[-_]token|token[-_]bearer|bearer)[-_][A-Za-z0-9_\-\.]+\b/gi, '[Redacted]');
            }
            if (hasB && BASIC_TEST.test(str)) {
                str = str.replace(/Basic\s+[A-Za-z0-9+/=]{10,}/gi, 'Basic [Redacted]');
            }
            if (hasE && str.includes('eyJ')) {
                str = replaceJwtTokens(str);
            }
            if (hasUnderscore && str.includes('_live_')) {
                str = str.replace(/\b(sk_live_[0-9a-zA-Z]{24,}|pk_live_[0-9a-zA-Z]{24,}|rk_live_[0-9a-zA-Z]{24,})\b/g, '[Redacted]');
            }
            if (hasA && str.includes('AKIA')) {
                str = str.replace(/\b(AKIA[0-9A-Z]{16})\b/g, '[Redacted]');
            }
            if (hasSecretLead && (hasEqOrColon || hasSpace) && SECRET_WORD_TEST.test(str)) {
                str = str.replace(/\b(api[-_]?key|api[-_]?secret|access[-_]?token|refresh[-_]?token|client[-_]?secret|password|secret|token|authorization|x-api-key|x-auth-token)\s*([:=])\s*([^\s&,;"']+)/gi, '$1$2[Redacted]');
                str = str.replace(/\b(token|secret|password|api[-_]?key)\s+([A-Za-z0-9_\-\.]{8,})/gi, (match, prefix, tokenVal) => {
                    if (COMMON_TOKEN_WORDS.has(tokenVal.toLowerCase()) && ALPHA_ONLY.test(tokenVal)) {
                        return match;
                    }
                    return `${prefix} [Redacted]`;
                });
            }
        }
        if (!truncated && !isJsonCandidate && str === value && str.length <= SecurityScrubber.MAX_CLEAN_STRING_LEN) {
            if (this.cleanStrings.size >= SecurityScrubber.MAX_CLEAN_STRING_CACHE) {
                const oldest = this.cleanStrings.values().next().value;
                if (oldest !== undefined)
                    this.cleanStrings.delete(oldest);
            }
            this.cleanStrings.add(str);
        }
        if (truncated && this.piiConfig.enabled && this.piiConfig.maskCreditCards !== false) {
            // Never leak a partial PAN prefix straddling the string/budget truncation cut.
            str = str.replace(/(?<!\d)\d(?:[\d -]{2,22})$/, match => {
                const digits = match.replace(/[\s-]/g, '');
                return digits.length >= 4 && digits.length <= 19 ? REDACTED : match;
            });
        }
        return truncated ? `${str}…[truncated]` : str;
    }
    scrubValueWithBudget(value, depth, seen, budget, failClosed = false) {
        if (this.destroyed)
            return value;
        if (depth > this.maxDepth)
            return this.scrubbingConfig.enabled ? REDACTED : TRUNCATED;
        if (budget.remainingNodes <= 0)
            return TRUNCATED;
        budget.remainingNodes--;
        try {
            if (typeof value === 'string') {
                const allowedChars = Math.min(MAX_SCRUB_STRING_LENGTH, budget.remainingStringChars);
                const truncated = value.length > allowedChars;
                const str = truncated ? safeSlice(value, allowedChars) : value;
                budget.remainingStringChars -= str.length;
                // Proven-clean short strings never retain PII/secrets and bypass all regex/parser scans.
                if (!truncated && str.length <= SecurityScrubber.MAX_CLEAN_STRING_LEN && this.cleanStrings.has(str)) {
                    return str;
                }
                return this.scrubStringCore(str, depth, seen, budget, truncated);
            }
            if (typeof value === 'bigint')
                return value.toString();
            if (typeof value === 'function' || typeof value === 'symbol')
                return '[Unserializable]';
            if (typeof value !== 'object' || value === null)
                return value;
            if (value instanceof Date)
                return value.toISOString();
            if (value instanceof RegExp)
                return value.toString();
            if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
                return `[Binary:${value.byteLength}b]`;
            }
            if (seen?.has(value))
                return '[Circular]';
            const hadSeen = seen !== undefined;
            if (hadSeen)
                seen.add(value);
            try {
                if (Array.isArray(value)) {
                    const limit = Math.min(value.length, MAX_SCRUB_COLLECTION_ITEMS);
                    const result = [];
                    for (let index = 0; index < limit && budget.remainingNodes > 0; index++) {
                        const item = value[index];
                        if (item !== null && typeof item === 'object' && !seen) {
                            seen = new WeakSet();
                            seen.add(value);
                        }
                        result.push(this.scrubValueWithBudget(item, depth + 1, seen, budget));
                    }
                    if (result.length < value.length)
                        result.push(TRUNCATED);
                    return result;
                }
                const result = {};
                let processed = 0;
                let truncated = false;
                const record = value;
                const isNullProto = Object.getPrototypeOf(record) === null;
                for (const key in record) {
                    if (!isNullProto && !Object.prototype.hasOwnProperty.call(record, key))
                        continue;
                    if (processed >= MAX_SCRUB_COLLECTION_ITEMS || budget.remainingNodes <= 0) {
                        truncated = true;
                        break;
                    }
                    processed++;
                    const v = record[key];
                    if (SecurityScrubber.DANGEROUS_KEYS.has(key))
                        continue;
                    if (SYSTEM_ID_KEYS.has(key)) {
                        if (typeof v === 'string') {
                            const allowedChars = Math.min(MAX_SCRUB_STRING_LENGTH, budget.remainingStringChars);
                            result[key] = v.length > allowedChars ? `${safeSlice(v, allowedChars)}…[truncated]` : v;
                            budget.remainingStringChars -= Math.min(v.length, allowedChars);
                        }
                        else if (typeof v === 'bigint') {
                            result[key] = v.toString().slice(0, MAX_SCRUB_STRING_LENGTH);
                        }
                        else if (typeof v === 'function' || typeof v === 'symbol') {
                            result[key] = '[Unserializable]';
                        }
                        else if (v !== null && typeof v === 'object') {
                            if (!seen) {
                                seen = new WeakSet();
                                seen.add(value);
                            }
                            result[key] = this.scrubValueWithBudget(v, depth + 1, seen, budget);
                        }
                        else {
                            result[key] = v;
                        }
                    }
                    else if (this.isKeySensitive(key)) {
                        result[key] = REDACTED;
                    }
                    else if (v === null || typeof v === 'number' || typeof v === 'boolean' || v === undefined) {
                        if (depth + 1 > this.maxDepth)
                            result[key] = this.scrubbingConfig.enabled ? REDACTED : TRUNCATED;
                        else if (budget.remainingNodes <= 0)
                            result[key] = TRUNCATED;
                        else {
                            budget.remainingNodes--;
                            result[key] = v;
                        }
                    }
                    else if (typeof v === 'object') {
                        if (!seen) {
                            seen = new WeakSet();
                            seen.add(value);
                        }
                        result[key] = this.scrubValueWithBudget(v, depth + 1, seen, budget);
                    }
                    else {
                        result[key] = this.scrubValueWithBudget(v, depth + 1, seen, budget);
                    }
                }
                if (truncated)
                    result['[Truncated]'] = TRUNCATED;
                return result;
            }
            finally {
                if (hadSeen || seen !== undefined)
                    seen?.delete(value);
            }
        }
        catch (err) {
            if (failClosed)
                throw err;
            return REDACTED;
        }
    }
    /** Handle config change — hot-swap privacy config. */
    handleConfigChange(_diff, newConfig) {
        if (this.destroyed)
            return;
        const newPrivacy = newConfig.privacy;
        this.revision++;
        this.captureConfig = { ...(newPrivacy?.capture ?? {}) };
        this.scrubbingConfig = { ...(newPrivacy?.scrubbing ?? {}) };
        this.piiConfig = { ...(newPrivacy?.piiDetection ?? {}) };
        this.maxDepth = newPrivacy?.scrubbing?.maxDepth ?? 10;
        const userHeaders = Array.isArray(newPrivacy?.scrubbing?.headers) ? newPrivacy.scrubbing.headers : [];
        const userFields = Array.isArray(newPrivacy?.scrubbing?.fields) ? newPrivacy.scrubbing.fields : [];
        this.sensitiveHeaders = new Set([
            ...IMMUTABLE_FLOOR_HEADERS,
            ...userHeaders.map((h) => String(h).toLowerCase()),
        ]);
        this.sensitiveFields = new Set([
            ...IMMUTABLE_FLOOR_FIELDS,
            ...userFields.map((f) => String(f).toLowerCase()),
        ]);
        this.normalizedHeaders = new Set([...this.sensitiveHeaders].map(h => h.replace(/[-_]/g, '')));
        this.normalizedFields = new Set([...this.sensitiveFields].map(f => f.replace(/[-_]/g, '')));
        this.keySensitivityCache.clear();
        this.cleanStrings.clear();
        getLogger().info('[SecurityScrubber] Config updated');
    }
    // ─── Private Scrubbing Methods ────────────────────────────────────────────
    /**
     * Object keys we refuse to copy to scrubbed output. Even though the input
     * arrives via structuredClone (which doesn't preserve the magic
     * `__proto__` accessor), defense-in-depth: a future serialization
     * format change or a hand-crafted payload could include these as plain
     * own properties. Skipping them prevents prototype pollution from
     * downstream consumers that re-merge our output via Object.assign.
     */
    static DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
    scrubHeaders(headers, budget) {
        const result = {};
        let processed = 0;
        for (const key in headers) {
            if (!Object.prototype.hasOwnProperty.call(headers, key))
                continue;
            if (processed >= MAX_SCRUB_COLLECTION_ITEMS || budget.remainingNodes <= 0) {
                result['[Truncated]'] = TRUNCATED;
                break;
            }
            processed++;
            const value = headers[key];
            if (SecurityScrubber.DANGEROUS_KEYS.has(key))
                continue;
            result[key] = this.sensitiveHeaders.has(key.toLowerCase())
                ? REDACTED
                : this.scrubValueWithBudget(value, 0, undefined, budget);
        }
        return result;
    }
    scrubQueryParams(query, budget) {
        const result = {};
        let processed = 0;
        for (const key in query) {
            if (!Object.prototype.hasOwnProperty.call(query, key))
                continue;
            if (processed >= MAX_SCRUB_COLLECTION_ITEMS || budget.remainingNodes <= 0) {
                result['[Truncated]'] = TRUNCATED;
                break;
            }
            processed++;
            const value = query[key];
            if (SecurityScrubber.DANGEROUS_KEYS.has(key))
                continue;
            result[key] = this.sensitiveFields.has(key.toLowerCase())
                ? REDACTED
                : this.scrubValueWithBudget(value, 0, undefined, budget);
        }
        return result;
    }
    scrubUrlQueryString(url) {
        if (!url.includes('?') && !url.includes('@')) {
            return this.piiConfig.enabled ? this.scrubPiiInString(url) : url;
        }
        try {
            const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url);
            const isProtocolRelative = !hasScheme && url.startsWith('//');
            const parsed = hasScheme ? new URL(url) : new URL(url, 'http://localhost');
            let changed = false;
            if (parsed.username || parsed.password) {
                if (parsed.username)
                    parsed.username = REDACTED;
                if (parsed.password)
                    parsed.password = REDACTED;
                changed = true;
            }
            for (const [param] of Array.from(parsed.searchParams.entries())) {
                if (this.isKeySensitive(param)) {
                    parsed.searchParams.set(param, REDACTED);
                    changed = true;
                }
            }
            let res;
            if (!changed) {
                res = url;
            }
            else if (hasScheme) {
                res = parsed.toString();
            }
            else if (isProtocolRelative) {
                res = parsed.toString().slice(parsed.protocol.length);
            }
            else {
                const relative = `${parsed.pathname}${parsed.search}${parsed.hash}`;
                res = url.startsWith('/') || !relative.startsWith('/') ? relative : relative.slice(1);
            }
            if (changed)
                res = res.replace(/%5BRedacted%5D/gi, REDACTED);
            if (this.piiConfig.enabled) {
                res = this.scrubPiiInString(res);
            }
            return res;
        }
        catch {
            return this.piiConfig.enabled ? this.scrubPiiInString(url) : url;
        }
    }
    scrubBodyFields(obj, depth = 0) {
        if (depth > this.maxDepth)
            return obj; // Prevent infinite recursion
        const result = Object.create(null);
        for (const [key, value] of Object.entries(obj)) {
            if (SecurityScrubber.DANGEROUS_KEYS.has(key))
                continue;
            if (this.sensitiveFields.has(key.toLowerCase())) {
                result[key] = REDACTED;
            }
            else if (typeof value === 'object' && value !== null) {
                // Arrays (e.g. LogEvent.args, profile nodes)
                // are traversed item-by-item; objects inside arrays are scrubbed
                // recursively. Scalars pass through untouched.
                result[key] = Array.isArray(value)
                    ? value.map(item => typeof item === 'object' && item !== null
                        ? Array.isArray(item)
                            ? this.scrubValue(item, depth + 1)
                            : this.scrubBodyFields(item, depth + 1)
                        : item)
                    : this.scrubBodyFields(value, depth + 1);
            }
            else {
                result[key] = value;
            }
        }
        return result;
    }
    scrubPiiInObject(obj, depth = 0) {
        if (depth > this.maxDepth)
            return;
        for (const key of Object.keys(obj)) {
            if (SecurityScrubber.DANGEROUS_KEYS.has(key))
                continue;
            const value = obj[key];
            if (typeof value === 'string') {
                obj[key] = this.scrubPiiInString(value);
            }
            else if (typeof value === 'object' && value !== null) {
                if (Array.isArray(value)) {
                    // Copy-on-write: arrays live on a shallow clone, so scrubbing in
                    // place would mutate the caller's original event. Produce a new
                    // array (and shallow copies of object items) instead.
                    obj[key] = this.scrubPiiInArray(value, depth + 1);
                }
                else {
                    this.scrubPiiInObject(value, depth + 1);
                }
            }
        }
    }
    scrubPiiInArray(arr, depth = 0) {
        if (depth > this.maxDepth)
            return arr;
        return arr.map(item => {
            if (typeof item === 'string') {
                return this.scrubPiiInString(item);
            }
            if (Array.isArray(item)) {
                return this.scrubPiiInArray(item, depth + 1);
            }
            if (typeof item === 'object' && item !== null) {
                const copy = { ...item };
                this.scrubPiiInObject(copy, depth + 1);
                return copy;
            }
            return item;
        });
    }
    scrubPiiInString(str) {
        let digitCount = 0;
        let colonCount = 0;
        let hasAt = false;
        let hasDot = false;
        let hasBracket = false;
        for (let i = 0; i < str.length; i++) {
            const ch = str.charCodeAt(i);
            if (ch >= 48 && ch <= 57) {
                if (digitCount < 13)
                    digitCount++;
            }
            else if (ch === 58) {
                if (colonCount < 2)
                    colonCount++;
            }
            else if (ch === 64) {
                hasAt = true;
            }
            else if (ch === 46) {
                hasDot = true;
            }
            else if (ch === 91) {
                hasBracket = true;
            }
        }
        if (digitCount < 4 && !hasAt && colonCount < 2)
            return str;
        return this.scrubPiiWithHints(str, digitCount, colonCount, hasAt, hasDot, hasBracket);
    }
    scrubPiiWithHints(str, digitCount, colonCount, hasAt, hasDot, hasBracket) {
        let result = str;
        if (digitCount > 0) {
            // Credit Card Primary Account Number (PAN) scrubbing with Luhn validation
            if (digitCount >= 13 && this.piiConfig.maskCreditCards !== false) {
                result = result.replace(SecurityScrubber.CREDIT_CARD_PATTERN, (match) => {
                    const raw = match.replace(/[-\s]/g, '');
                    if (raw.length >= 13 && raw.length <= 19 && SecurityScrubber.isValidLuhn(raw)) {
                        return REDACTED;
                    }
                    return match;
                });
            }
            // US Social Security Number (SSN) scrubbing
            if (digitCount >= 9 && this.piiConfig.maskSSNs !== false) {
                result = result.replace(SecurityScrubber.SSN_PATTERN, REDACTED);
            }
            if (digitCount >= 10 && this.piiConfig.maskPhones) {
                result = result.replace(SecurityScrubber.PHONE_PATTERN, '[phone]');
            }
        }
        if (hasAt && this.piiConfig.maskEmails) {
            result = result.replace(SecurityScrubber.EMAIL_PATTERN, '[email]');
        }
        if (this.piiConfig.maskIPs) {
            if (colonCount >= 2) {
                if (hasBracket) {
                    result = result.replace(SecurityScrubber.BRACKETED_IPV6_PATTERN, (candidate, address) => isIP(address) === 6 ? '[ip]' : candidate);
                }
                result = result.replace(SecurityScrubber.IPV6_CANDIDATE_PATTERN, (candidate) => {
                    const firstColon = candidate.indexOf(':');
                    if (firstColon < 0 || candidate.indexOf(':', firstColon + 1) < 0)
                        return candidate;
                    const address = candidate.includes('%') ? candidate.slice(0, candidate.indexOf('%')) : candidate;
                    // Colon-delimited times and MAC addresses are not treated as IPs,
                    // even where a permissive parser might consider them abbreviated IPv6.
                    if (TIME_PATTERN.test(address) || MAC_PATTERN.test(address)) {
                        return candidate;
                    }
                    return isIP(address) === 6 ? '[ip]' : candidate;
                });
            }
            if (hasDot && digitCount >= 4) {
                result = result.replace(SecurityScrubber.IPV4_PATTERN, '[ip]');
            }
        }
        return result;
    }
    destroy() {
        this.destroyed = true;
        this.keySensitivityCache.clear();
        this.cleanStrings.clear();
        SecurityScrubber.instance = null;
    }
    static reset() {
        if (SecurityScrubber.instance) {
            SecurityScrubber.instance.destroy();
        }
    }
}
/** Match complete JWT-shaped tokens in one linear scan. */
function replaceJwtTokens(value) {
    return value.replace(/[A-Za-z0-9_.-]+/g, token => {
        const firstDot = token.indexOf('.');
        const secondDot = firstDot < 0 ? -1 : token.indexOf('.', firstDot + 1);
        if (firstDot < 11 || secondDot < 0 || secondDot === token.length - 1)
            return token;
        const header = token.slice(0, firstDot);
        const payload = token.slice(firstDot + 1, secondDot);
        const signature = token.slice(secondDot + 1);
        return header.startsWith('eyJ') && payload.startsWith('eyJ')
            && header.length >= 11 && payload.length >= 11 && signature.length >= 10
            && /^[A-Za-z0-9_-]+$/.test(header)
            && /^[A-Za-z0-9_-]+$/.test(payload)
            && /^[A-Za-z0-9_-]+$/.test(signature)
            ? '[Redacted]'
            : token;
    });
}
function stripSensitiveSections(event) {
    const clone = { ...event };
    for (const key of [
        'headers', 'query', 'body', 'response', 'cookies', 'context', 'attributes',
        'tags', 'extra', 'contexts', 'user', 'breadcrumbs',
    ]) {
        delete clone[key];
    }
    if ('args' in clone)
        clone['args'] = [];
    if ('events' in clone)
        clone['events'] = [];
    if ('profile' in clone)
        clone['profile'] = REDACTED;
    if ('stack' in clone)
        clone['stack'] = [];
    if (typeof clone['message'] === 'string')
        clone['message'] = REDACTED;
    if (typeof clone['url'] === 'string')
        clone['url'] = clone['url'].split('?')[0] ?? '';
    return clone;
}
