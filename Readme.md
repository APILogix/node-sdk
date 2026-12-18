# LynkTrace for Node.js

Capture errors, requests, traces, logs and metrics. Choose the example for your runtime. Use Node.js 20.19+ on the 20.x line, or 22.12+.

## 1. Install

```sh
npm install @lynktrace/node
```

Set these environment variables in your server or function settings. Keep the API key private.

| Variable | Value |
| --- | --- |
| `LYNKTRACE_API_KEY` | Your project's API key |
| `LYNKTRACE_ENDPOINT` | Your LynkTrace API origin, such as `https://api.example.com`. Omit the path. The development default is `http://localhost:8000`. |

## 2. Choose one setup

### Node.js, Express or Docker on ECS

Save this as `telemetry.mjs` next to your server entry point.

```js
import { init } from '@lynktrace/node'

await init()
```

Start your existing server with the SDK loaded first. Replace `server.js` with your entry file. This works with ESM and CommonJS servers.

```sh
node --import @lynktrace/node/register --import ./telemetry.mjs server.js
```

In Docker, copy `telemetry.mjs` into your app directory and use the same command.

```dockerfile
CMD ["node", "--import", "@lynktrace/node/register", "--import", "./telemetry.mjs", "server.js"]
```

For Express request context, put `app.use(lynktraceMiddleware())` before your routes and `app.use(expressErrorHandler())` after them. Import both functions from `@lynktrace/node`.

### AWS Lambda, including container images

Save as `index.mjs` and set the handler to `index.handler`. Replace the example response with your application code.

```js
import { init, wrapHandler } from '@lynktrace/node'

await init()

export const handler = wrapHandler(async (event, context) => {
  return { statusCode: 200, body: JSON.stringify({ ok: true }) }
}, { flushTimeoutMs: 500 })
```

Initialize once outside the handler. The wrapper tries to flush before returning and reserves 100 ms of the remaining Lambda time. The example allows up to 500 ms for delivery. Avoid calling `shutdown()` on each invocation.

### Other serverless functions

Use `wrapHandler` for async event/context handlers. For HTTP functions, initialize once at module scope and call `await flush(500)` before sending the response. Import `flush` from `@lynktrace/node`.

## 3. Check delivery

Run this once in your initialized app. Check that `initialized` is true and look for the message in your project if message capture and sampling are enabled.

```js
import { captureMessage, flush, getHealth } from '@lynktrace/node'

console.log('LynkTrace ready', getHealth().initialized)
captureMessage('My first LynkTrace event')
await flush(1000)
```

If initialization fails, check the API key, endpoint and outbound HTTPS access. A completed flush only means the SDK finished waiting.

## Optional recovery settings

- **Temporary storage** buffers eligible failed sends when enabled. Lambda uses `/tmp`. AWS can discard this data when it replaces the environment. Use `await init({ offlineQueue: false })` to disable disk buffering.
- **Survive container replacement** by mounting the same writable persistent volume, such as Amazon EFS, in each replacement and setting `LYNKTRACE_STORAGE_DIR=/mnt/efs/lynktrace`. Use a private directory accessible only to your service. No mount is created automatically. Leave `offlineQueue.directory` unset for shared-volume recovery.
- **Secondary endpoint** comes from your LynkTrace backend when configured. If your operator also provides a backup API for cold starts, set `LYNKTRACE_FALLBACK_ENDPOINT` to its trusted HTTPS origin. Both endpoints receive your project key.

Delivery is best effort. A retry may arrive twice. If the network is down and local storage disappears before delivery, unsent events can be lost.

[Full SDK reference](./SDK_REFERENCE.md) · [Deployment metadata](./RESOURCE_CONTEXT.md)
