import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { gunzipSync } from 'node:zlib';
import { init } from '../../src/core/init.js';
import { shutdown } from '../../src/core/lifecycle.js';
import { TEST_REMOTE_CONFIG } from '../fixtures/remote-config.js';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
describe('Crash Semantics & Process Termination Lifecycle', () => {
    // Allow cold bootstrap to finish so every crash scenario exercises an active SDK.
    let mockServer;
    let mockPort;
    const receivedBatches = [];
    before(async () => {
        mockServer = http.createServer((req, res) => {
            const chunks = [];
            req.on('data', chunk => chunks.push(chunk));
            req.on('end', () => {
                const raw = Buffer.concat(chunks);
                let body = null;
                try {
                    const text = req.headers['content-encoding'] === 'gzip' ? gunzipSync(raw).toString('utf-8') : raw.toString('utf-8');
                    body = JSON.parse(text);
                }
                catch {
                    // Plain text or uncompressed fallback
                }
                receivedBatches.push({ path: req.url ?? '', body });
                if (req.url?.includes('init') || req.url?.includes('config')) {
                    const port = mockServer.address().port;
                    const localUrl = `http://127.0.0.1:${port}`;
                    const paths = {
                        errors: '/api/v1/errors', events: '/api/v1/events', traces: '/api/v1/traces',
                        spans: '/api/v1/spans', requests: '/api/v1/requests', metrics: '/api/v1/metrics',
                        logs: '/api/v1/logs', profiles: '/api/v1/profiles', crons: '/api/v1/checkins',
                    };
                    const routes = Object.fromEntries(Object.entries(TEST_REMOTE_CONFIG.transport.routes).map(([name, route]) => [
                        name,
                        { ...route, url: `${localUrl}${paths[name]}`, batchSize: 50, flushIntervalMs: 250, timeoutMs: 2_000 },
                    ]));
                    res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
                    res.end(JSON.stringify({
                        success: true,
                        projectId: 'test-project',
                        environment: 'test',
                        release: '1.0.0',
                        config: {
                            ...TEST_REMOTE_CONFIG,
                            features: {
                                ...TEST_REMOTE_CONFIG.features,
                                errors: true,
                            },
                            sampling: {
                                ...TEST_REMOTE_CONFIG.sampling,
                                errors: 1,
                                messages: 1,
                            },
                            transport: {
                                ...TEST_REMOTE_CONFIG.transport,
                                routes,
                            },
                        },
                    }));
                    return;
                }
                res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' });
                res.end(JSON.stringify({ accepted: true }));
            });
        });
        await new Promise(resolve => {
            mockServer.listen(0, '127.0.0.1', () => {
                const addr = mockServer.address();
                if (addr && typeof addr === 'object') {
                    mockPort = addr.port;
                    process.env['PULSE_ENDPOINT'] = `http://127.0.0.1:${mockPort}`;
                }
                resolve();
            });
        });
    });
    after(async () => {
        delete process.env['PULSE_ENDPOINT'];
        await new Promise(resolve => mockServer.close(() => resolve()));
    });
    function runChildScript(scriptContent, timeoutMs = 8000, nodeArgs = []) {
        return new Promise((resolve, reject) => {
            const child = spawn(process.execPath, [...nodeArgs, '--input-type=module', '-e', scriptContent], {
                env: {
                    ...process.env,
                    LYNKTRACE_ENDPOINT: `http://127.0.0.1:${mockPort}`,
                    PULSE_ENDPOINT: `http://127.0.0.1:${mockPort}`,
                    NODE_ENV: 'production',
                },
            });
            let stdout = '';
            let stderr = '';
            child.stdout?.on('data', d => { stdout += d.toString(); });
            child.stderr?.on('data', d => { stderr += d.toString(); });
            const timer = setTimeout(() => {
                child.kill('SIGKILL');
                reject(new Error(`Child process timed out after ${timeoutMs}ms (zombie process). stdout: ${stdout}, stderr: ${stderr}`));
            }, timeoutMs);
            child.on('close', code => {
                clearTimeout(timer);
                resolve({ code, stdout, stderr });
            });
            child.on('error', err => {
                clearTimeout(timer);
                reject(err);
            });
        });
    }
    it('terminates process with exitCode 1 on uncaughtException even with active HTTP server sockets', async () => {
        const script = `
      import http from 'node:http'
      import { init } from './dist/index.js'

      const initialized = await init({
        apiKey: 'test-api-key',
        initTimeoutMs: 10000,
        crashTimeoutMs: 500,
        exitOnUncaughtException: true,
      })
      if (!initialized) process.exit(90)

      // Keep event loop alive indefinitely with open listening socket
      const server = http.createServer((req, res) => res.end('ok'))
      server.listen(0, '127.0.0.1', () => {
        // Trigger fatal uncaught exception
        setTimeout(() => {
          throw new Error('Fatal crash in HTTP worker')
        }, 50)
      })
    `;
        const start = Date.now();
        const result = await runChildScript(script, 15000);
        const duration = Date.now() - start;
        assert.strictEqual(result.code, 1, `Expected exit code 1, got ${result.code}. stderr: ${result.stderr}`);
        assert.ok(duration < 14500, `Process took too long to terminate (${duration}ms) — possible socket hang`);
    });
    it('respects exitOnUncaughtException: false opt-out allowing host to handle termination', async () => {
        const script = `
      import http from 'node:http'
      import { init } from './dist/index.js'

      const initialized = await init({
        apiKey: 'test-api-key',
        initTimeoutMs: 10000,
        crashTimeoutMs: 300,
        exitOnUncaughtException: false,
      })
      if (!initialized) process.exit(90)

      const server = http.createServer((req, res) => res.end('ok'))
      server.listen(0, '127.0.0.1', () => {
        // Custom application crash handler
        process.on('uncaughtException', (err) => {
          console.log('HOST_HANDLED_CRASH:' + err.message)
          setTimeout(() => {
            server.close(() => process.exit(42))
          }, 100)
        })

        setTimeout(() => {
          throw new Error('Application handled error')
        }, 50)
      })
    `;
        const result = await runChildScript(script, 15000);
        assert.strictEqual(result.code, 42, `Expected host exit code 42, got ${result.code}. stderr: ${result.stderr}`);
        assert.ok(result.stdout.includes('HOST_HANDLED_CRASH:Application handled error'));
    });
    it('leaves a host-owned uncaughtException recovery path with exit code 0', async () => {
        const script = `
      import { init } from './dist/index.js'
      if (!await init({ apiKey: 'test-api-key', initTimeoutMs: 10000 })) process.exit(90)
      process.on('uncaughtException', () => {
        setTimeout(() => console.log('HOST_RECOVERY_COMPLETE'), 100)
      })
      setTimeout(() => { throw new Error('host will recover') }, 50)
    `;
        const result = await runChildScript(script, 15000);
        assert.equal(result.code, 0, `SDK must not set the exit code for a recovering host: ${result.stderr}`);
        assert.ok(result.stdout.includes('HOST_RECOVERY_COMPLETE'));
    });
    it('F-13: continues exporting telemetry after an uncaught exception with exit disabled', async () => {
        // A decimal millisecond timestamp can pass the 13-digit PAN checksum.
        // Keep the delivery marker distinct from data the privacy scrubber masks.
        const marker = `after-crash-${Date.now().toString(36)}`;
        const result = await runChildScript(`
      import { init, captureMessage, flush, shutdown } from './dist/index.js'
      if (!await init({ apiKey: 'test-api-key', initTimeoutMs: 10000, exitOnUncaughtException: false, crashTimeoutMs: 100 })) process.exit(90)
      process.on('uncaughtException', () => {
        setTimeout(async () => {
          captureMessage(${JSON.stringify(marker)})
          await flush()
          await shutdown(2000)
        }, 250)
      })
      setTimeout(() => { throw new Error('recoverable crash') }, 20)
    `, 15000);
        assert.equal(result.code, 0, result.stderr);
        const events = receivedBatches.flatMap(batch => batch.body?.events ?? []);
        assert.ok(events.some(event => event.type === 'message' && event.message === marker), 'post-crash telemetry must reach the backend');
    });
    it('honors --unhandled-rejections=warn without crashing or setting an exit code', async () => {
        const script = `
      import { init, shutdown } from './dist/index.js'
      if (!await init({ apiKey: 'test-api-key', initTimeoutMs: 10000 })) process.exit(90)
      Promise.reject(new Error('warn mode rejection'))
      setTimeout(async () => {
        console.log('WARN_MODE_EXIT_CODE:' + String(process.exitCode))
        await shutdown(1000)
      }, 100)
    `;
        const result = await runChildScript(script, 15000, ['--unhandled-rejections=warn']);
        assert.equal(result.code, 0, `warn mode must not be overridden: ${result.stderr}`);
        assert.ok(result.stdout.includes('WARN_MODE_EXIT_CODE:undefined'));
    });
    it('persists queued telemetry when a host-owned SIGTERM handler calls process.exit', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'lynktrace-host-sigterm-'));
        try {
            const script = `
        import { init } from './dist/index.js'
        import { captureException } from './dist/capture/captureException.js'
        const initialized = await init({
          apiKey: 'test-api-key',
          initTimeoutMs: 10000,
          offlineQueue: { directory: ${JSON.stringify(directory)} },
        })
        if (!initialized) process.exit(90)
        captureException(new Error('host sigterm queued event'))
        process.on('SIGTERM', () => setTimeout(() => process.exit(0), 100))
        setTimeout(() => process.emit('SIGTERM', 'SIGTERM'), 50)
      `;
            const result = await runChildScript(script, 15000);
            assert.equal(result.code, 0, result.stderr);
            const queueFiles = (await readdir(directory)).filter(name => name.endsWith('.ndjson'));
            assert.ok(queueFiles.length > 0, 'process exit handler should persist queued events');
            const contents = await Promise.all(queueFiles.map(name => readFile(join(directory, name), 'utf8')));
            assert.ok(contents.join('\n').includes('host sigterm queued event'));
        }
        finally {
            await rm(directory, { recursive: true, force: true });
        }
    });
    it('invokes onFatalError callback prior to terminating process', async () => {
        const script = `
      import { init } from './dist/index.js'

      const initialized = await init({
        apiKey: 'test-api-key',
        initTimeoutMs: 10000,
        crashTimeoutMs: 300,
        exitOnUncaughtException: true,
        onFatalError: (err) => {
          console.log('ON_FATAL_ERROR_INVOKED:' + err.message)
        }
      })
      if (!initialized) process.exit(90)

      setTimeout(() => {
        throw new Error('Fatal hook verification')
      }, 50)
    `;
        const result = await runChildScript(script, 15000);
        assert.strictEqual(result.code, 1, `Expected exit code 1, got ${result.code}`);
        assert.ok(result.stdout.includes('ON_FATAL_ERROR_INVOKED:Fatal hook verification'), `Expected hook output in stdout: ${result.stdout}`);
    });
    it('handles crash storm / multiple re-entrant uncaught exceptions without deadlock', async () => {
        const script = `
      import { init } from './dist/index.js'

      const initialized = await init({
        apiKey: 'test-api-key',
        initTimeoutMs: 10000,
        crashTimeoutMs: 500,
        exitOnUncaughtException: true,
      })
      if (!initialized) process.exit(90)

      setTimeout(() => {
        setTimeout(() => { throw new Error('Secondary crash storm exception') }, 10)
        throw new Error('Primary crash exception')
      }, 50)
    `;
        const start = Date.now();
        const result = await runChildScript(script, 15000);
        const duration = Date.now() - start;
        assert.strictEqual(result.code, 1, `Expected exit code 1, got ${result.code}`);
        assert.ok(duration < 14500, `Crash storm took too long (${duration}ms)`);
    });
    it('preserves clean listener registration and leaves no leaks across repeated init/shutdown cycles', async () => {
        const baselineUncaught = process.listenerCount('uncaughtException');
        const baselineUnhandled = process.listenerCount('unhandledRejection');
        for (let i = 0; i < 5; i++) {
            const initialized = await init({
                apiKey: 'test-api-key',
                initTimeoutMs: 10000,
                exitOnUncaughtException: false,
            });
            assert.ok(initialized, 'listener lifecycle checks require successful initialization');
            // Inside initialized state, listener count must be exactly baseline + 1
            assert.strictEqual(process.listenerCount('uncaughtException'), baselineUncaught + 1);
            assert.strictEqual(process.listenerCount('unhandledRejection'), baselineUnhandled + 1);
            await shutdown(1000);
            // After shutdown, listener count must return to exact baseline
            assert.strictEqual(process.listenerCount('uncaughtException'), baselineUncaught, `Leaked uncaughtException at cycle ${i}`);
            assert.strictEqual(process.listenerCount('unhandledRejection'), baselineUnhandled, `Leaked unhandledRejection at cycle ${i}`);
        }
    });
    it('successfully delivers fatal crash error telemetry before process terminates', async () => {
        receivedBatches.length = 0;
        const script = `
      import { init } from './dist/index.js'

      const initialized = await init({
        apiKey: 'test-api-key',
        initTimeoutMs: 10000,
        crashTimeoutMs: 1500,
        exitOnUncaughtException: true,
      })
      if (!initialized) process.exit(90)

      setTimeout(() => {
        throw new Error('Fatal production crash telemetry test')
      }, 50)
    `;
        const result = await runChildScript(script, 15000);
        assert.strictEqual(result.code, 1, `Expected exit code 1, got ${result.code}`);
        // Verify received batches in mock server
        const errorBatch = receivedBatches.find(b => b.path.includes('errors'));
        assert.ok(errorBatch, 'Expected error batch to be delivered before process termination');
    });
});
