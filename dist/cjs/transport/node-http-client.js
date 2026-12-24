"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var node_http_client_exports = {};
__export(node_http_client_exports, {
  nodeHttpFetch: () => nodeHttpFetch,
  sendNodeHttpRequest: () => sendNodeHttpRequest
});
module.exports = __toCommonJS(node_http_client_exports);
var import_node_http = __toESM(require("node:http"), 1);
var import_node_https = __toESM(require("node:https"), 1);
var import_otel_suppress = require("../utils/otel-suppress.js");
const MAX_RESPONSE_BODY_BYTES = 256 * 1024;
const NULL_BODY_STATUSES = /* @__PURE__ */ new Set([101, 204, 205, 304]);
function toAbortError(reason) {
  if (reason instanceof Error) return reason;
  const err = new Error(typeof reason === "string" ? reason : "The operation was aborted");
  err.name = "AbortError";
  return err;
}
function createTimeoutError(timeoutMs) {
  const err = new Error(`Transport request timed out after ${timeoutMs}ms`);
  err.name = "AbortError";
  return err;
}
function toHeaders(raw) {
  const headers = new Headers();
  for (const [key, value] of Object.entries(raw)) {
    if (value === void 0) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else {
      headers.append(key, value);
    }
  }
  return headers;
}
function executeOnce(parsed, init, agents, timeoutMs) {
  return new Promise((resolve, reject) => {
    const signal = init.signal;
    if (signal?.aborted) {
      reject(toAbortError(signal.reason));
      return;
    }
    const isHttps = parsed.protocol === "https:";
    const requester = isHttps ? import_node_https.default.request : import_node_http.default.request;
    const agent = init.keepAlive === false ? false : (isHttps ? agents?.https : agents?.http) ?? false;
    const method = (init.method || "GET").toUpperCase();
    const hasBody = init.body !== void 0 && init.body.byteLength > 0;
    const headers = { ...init.headers };
    const hasContentLength = Object.keys(headers).some((k) => k.toLowerCase() === "content-length");
    if (hasBody) {
      if (!hasContentLength) headers["Content-Length"] = String(init.body.byteLength);
    } else if (method !== "GET" && method !== "HEAD") {
      if (!hasContentLength) headers["Content-Length"] = "0";
    }
    let settled = false;
    let timedOut = false;
    const reqRef = {};
    const cleanup = () => {
      if (signal) signal.removeEventListener("abort", onAbort);
      reqRef.current?.setTimeout(0);
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    const onAbort = () => {
      const err = toAbortError(signal?.reason);
      reqRef.current?.destroy(err);
      fail(err);
    };
    const req = requester(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || void 0,
        path: `${parsed.pathname}${parsed.search}`,
        method,
        headers,
        agent
      },
      (res) => {
        const status = res.statusCode ?? 500;
        const chunks = [];
        let totalBytes = 0;
        let overflowed = false;
        res.on("data", (chunk) => {
          if (overflowed) return;
          totalBytes += chunk.byteLength;
          if (totalBytes > MAX_RESPONSE_BODY_BYTES) {
            overflowed = true;
            chunks.length = 0;
            res.resume();
            return;
          }
          chunks.push(chunk);
        });
        res.on("error", (err) => {
          res.resume();
          if (settled) return;
          if (timedOut) {
            fail(createTimeoutError(timeoutMs));
          } else {
            fail(err);
          }
        });
        res.on("end", () => {
          if (settled) return;
          settled = true;
          cleanup();
          const merged = overflowed || NULL_BODY_STATUSES.has(status) ? null : Buffer.concat(chunks, totalBytes);
          const body = merged ? new Uint8Array(merged.buffer, merged.byteOffset, merged.byteLength) : null;
          resolve({
            response: new Response(body, {
              status,
              statusText: res.statusMessage ?? "",
              headers: toHeaders(res.headers)
            }),
            reusedSocket: Boolean(req?.reusedSocket)
          });
        });
      }
    );
    reqRef.current = req;
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
      req.setTimeout(timeoutMs, () => {
        timedOut = true;
        const err = createTimeoutError(timeoutMs);
        req?.destroy(err);
        fail(err);
      });
    }
    req.on("error", (err) => {
      if (timedOut) {
        fail(createTimeoutError(timeoutMs));
        return;
      }
      const wrapped = err;
      if (req?.reusedSocket) wrapped.__reusedSocket = true;
      fail(wrapped);
    });
    if (hasBody) {
      req.end(init.body);
    } else {
      req.end();
    }
  });
}
function sendNodeHttpRequest(url, init, agents, timeoutMs) {
  const parsed = new URL(url);
  return (0, import_otel_suppress.withTracingSuppressed)(async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const { response } = await executeOnce(parsed, init, agents, timeoutMs);
        return response;
      } catch (err) {
        const nodeErr = err;
        const canRetryStaleSocket = attempt === 0 && !init.signal?.aborted && nodeErr?.code === "ECONNRESET" && Boolean(nodeErr.__reusedSocket);
        if (!canRetryStaleSocket) throw err;
      }
    }
    throw new Error("Unreachable transport retry state");
  });
}
function toHeaderRecord(input) {
  const out = {};
  if (!input) return out;
  if (input instanceof Headers) {
    input.forEach((value, key) => {
      out[key] = value;
    });
    return out;
  }
  if (Array.isArray(input)) {
    for (const pair of input) {
      const [key, value] = pair;
      if (key !== void 0 && value !== void 0) out[String(key)] = String(value);
    }
    return out;
  }
  for (const [key, value] of Object.entries(input)) {
    if (value !== void 0) out[key] = String(value);
  }
  return out;
}
function toBodyBytes(body) {
  if (body === void 0 || body === null) return void 0;
  if (typeof body === "string") return Buffer.from(body, "utf8");
  if (body instanceof Uint8Array) return body;
  if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  throw new TypeError("Unsupported request body type for node:http fetch adapter");
}
async function nodeHttpFetch(input, init) {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  const headers = toHeaderRecord(init?.headers ?? (input instanceof Request ? input.headers : void 0));
  const body = toBodyBytes(init?.body);
  const signal = init?.signal ?? void 0;
  const response = await sendNodeHttpRequest(
    url,
    {
      method,
      headers,
      body,
      signal,
      keepAlive: false
    },
    void 0,
    0
  );
  if (init?.redirect === "error" && response.status >= 300 && response.status < 400) {
    void response.body?.cancel().catch(() => {
    });
    throw new TypeError(`Unexpected redirect response (${response.status})`);
  }
  return response;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  nodeHttpFetch,
  sendNodeHttpRequest
});
