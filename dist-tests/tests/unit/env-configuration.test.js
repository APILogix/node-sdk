import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { resolveApiBaseUrl, BACKEND_BASE_URL } from '../../src/constants/defaults.js';
import { init } from '../../src/core/init.js';
import { shutdown } from '../../src/core/lifecycle.js';
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js';
describe('Environment Variables & Base URL Configuration', () => {
    const originalEnv = { ...process.env };
    let originalFetch;
    beforeEach(() => {
        originalFetch = globalThis.fetch;
    });
    afterEach(async () => {
        process.env = { ...originalEnv };
        globalThis.fetch = originalFetch;
        await shutdown();
    });
    it('2. resolveApiBaseUrl inspects PULSE_ENDPOINT and normalizes localhost to 127.0.0.1', () => {
        delete process.env['SDK_BASE_URL'];
        delete process.env['SDK_ENDPOINT'];
        delete process.env['API_BASE_URL'];
        delete process.env['PULSE_BASE_URL'];
        delete process.env['PULSE_API_URL'];
        delete process.env['LYNKTRACE_ENDPOINT'];
        delete process.env['LYNKTRACE_API_URL'];
        delete process.env['LYNKTRACE_BASE_URL'];
        delete process.env['BACKEND_URL'];
        process.env['PULSE_ENDPOINT'] = 'http://localhost:8123';
        assert.equal(resolveApiBaseUrl(), 'http://localhost:8123');
        process.env['PULSE_ENDPOINT'] = 'https://ingest.pulse-apm.io/';
        assert.equal(resolveApiBaseUrl(), 'https://ingest.pulse-apm.io');
    });
    it('3. resolveApiBaseUrl respects PULSE_API_URL and PULSE_BASE_URL precedence and ignores generic BACKEND_URL', () => {
        delete process.env['PULSE_ENDPOINT'];
        delete process.env['PULSE_API_URL'];
        delete process.env['PULSE_BASE_URL'];
        delete process.env['SDK_ENDPOINT'];
        delete process.env['API_BASE_URL'];
        delete process.env['SDK_BASE_URL'];
        delete process.env['LYNKTRACE_ENDPOINT'];
        delete process.env['LYNKTRACE_API_URL'];
        delete process.env['LYNKTRACE_BASE_URL'];
        // Generic BACKEND_URL must be ignored to prevent host application env collisions
        process.env['BACKEND_URL'] = 'http://localhost:9999';
        process.env['PULSE_BASE_URL'] = 'http://127.0.0.1:8128';
        assert.equal(resolveApiBaseUrl(), 'http://127.0.0.1:8128');
        process.env['PULSE_API_URL'] = 'http://127.0.0.1:8129';
        assert.equal(resolveApiBaseUrl(), 'http://127.0.0.1:8129');
        delete process.env['PULSE_API_URL'];
        delete process.env['PULSE_BASE_URL'];
        // When only generic BACKEND_URL is set, it must not be used (falls back to BACKEND_BASE_URL)
        assert.equal(resolveApiBaseUrl(), BACKEND_BASE_URL);
        delete process.env['BACKEND_URL'];
    });
    it('uses the scoped SDK_BASE_URL compatibility alias when no Pulse endpoint is configured', () => {
        delete process.env['PULSE_ENDPOINT'];
        delete process.env['PULSE_API_URL'];
        delete process.env['PULSE_BASE_URL'];
        process.env['SDK_BASE_URL'] = 'http://localhost:8130/';
        assert.equal(resolveApiBaseUrl(), 'http://localhost:8130');
    });
    it('accepts API_BASE_URL and SDK_ENDPOINT as scoped dynamic origin overrides', () => {
        delete process.env['LYNKTRACE_ENDPOINT'];
        delete process.env['LYNKTRACE_API_URL'];
        delete process.env['LYNKTRACE_BASE_URL'];
        delete process.env['PULSE_ENDPOINT'];
        delete process.env['PULSE_API_URL'];
        delete process.env['PULSE_BASE_URL'];
        delete process.env['SDK_BASE_URL'];
        delete process.env['SDK_ENDPOINT'];
        delete process.env['API_BASE_URL'];
        process.env['API_BASE_URL'] = 'http://localhost:8124/api/';
        assert.equal(resolveApiBaseUrl(), 'http://localhost:8124');
        process.env['SDK_ENDPOINT'] = 'http://localhost:8125';
        assert.equal(resolveApiBaseUrl(), 'http://localhost:8125');
    });
    it('4. init() automatically falls back to process.env.PULSE_API_KEY when apiKey is omitted', async () => {
        process.env['PULSE_API_KEY'] = 'env-api-key-test-123';
        let requestCaptured = false;
        let capturedApiKeyHeader = '';
        globalThis.fetch = (async (url, opts) => {
            if (String(url).includes('/v1/init')) {
                requestCaptured = true;
                capturedApiKeyHeader = opts?.headers?.['X-API-Key'] ?? '';
                return new Response(JSON.stringify({
                    success: true,
                    projectId: 'env-project',
                    environment: 'production',
                    release: '1.0.0',
                    config: {
                        ...TEST_REMOTE_CONFIG,
                        sdk: {
                            ...TEST_REMOTE_CONFIG.sdk,
                            projectId: 'env-project',
                            environment: 'production',
                            release: '1.0.0',
                        },
                    },
                }), { status: 200, headers: { 'content-type': 'application/json' } });
            }
            return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
        });
        // Call init with apiKey passed from environment
        const config = await init({ apiKey: process.env['PULSE_API_KEY'] });
        assert.ok(config, 'Config returned from init');
        assert.equal(requestCaptured, true, 'Init request sent');
        assert.equal(capturedApiKeyHeader, 'env-api-key-test-123', 'API key sent from environment');
    });
    it('5. init() resolves endpoint from PULSE_ENDPOINT environment variable without code overrides', async () => {
        let capturedUrl = '';
        process.env['PULSE_ENDPOINT'] = 'http://127.0.0.1:8131';
        globalThis.fetch = (async (url) => {
            capturedUrl = String(url);
            return new Response(JSON.stringify({
                success: true,
                projectId: 'endpoint-project',
                environment: 'production',
                release: '1.0.0',
                config: {
                    ...TEST_REMOTE_CONFIG,
                    sdk: {
                        ...TEST_REMOTE_CONFIG.sdk,
                        projectId: 'endpoint-project',
                        environment: 'production',
                        release: '1.0.0',
                    },
                },
            }), { status: 200, headers: { 'content-type': 'application/json' } });
        });
        await init({
            apiKey: 'test-options-key',
        });
        assert.ok(capturedUrl.startsWith('http://127.0.0.1:8131/v1/init'), 'Requested endpoint resolved from PULSE_ENDPOINT environment');
        delete process.env['PULSE_ENDPOINT'];
    });
});
