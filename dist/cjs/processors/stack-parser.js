"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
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
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var stack_parser_exports = {};
__export(stack_parser_exports, {
  parseStack: () => parseStack
});
module.exports = __toCommonJS(stack_parser_exports);
var import_source_context = require("./source-context.js");
function extractCallSites(error) {
  if (typeof Error.prepareStackTrace !== "function" && Error.prepareStackTrace !== void 0) {
    return null;
  }
  const originalPrepare = Error.prepareStackTrace;
  let callSites = null;
  try {
    Error.prepareStackTrace = (err, sites) => {
      callSites = sites;
      return `${err?.name || "Error"}: ${err?.message || ""}
` + sites.map((s) => `    at ${s}`).join("\n");
    };
    void error.stack;
  } finally {
    Error.prepareStackTrace = originalPrepare;
  }
  return callSites;
}
function callSiteToFrame(site) {
  const filename = resolveCallSiteFilename(site);
  const fn = resolveCallSiteFunctionName(site);
  const lineno = site.getLineNumber();
  const colno = site.getColumnNumber();
  return {
    function: fn,
    filename: normalizeFilename(filename),
    lineno: lineno != null && lineno > 0 ? lineno : void 0,
    colno: colno != null && colno > 0 ? colno : void 0,
    inApp: isInAppFrame(filename),
    module: extractModule(filename)
  };
}
function resolveCallSiteFilename(site) {
  if (site.isEval()) {
    const evalOrigin = site.getEvalOrigin();
    if (evalOrigin) {
      const match = /\((.+?):\d+:\d+\)/.exec(evalOrigin);
      if (match && match[1]) return match[1];
      return evalOrigin;
    }
  }
  return site.getFileName() ?? "<unknown>";
}
function resolveCallSiteFunctionName(site) {
  const fnName = site.getFunctionName();
  if (fnName) return fnName;
  const methodName = site.getMethodName();
  const typeName = site.getTypeName();
  if (typeName && methodName) {
    return `${typeName}.${methodName}`;
  }
  if (methodName) return methodName;
  if (typeName) return typeName;
  return "<anonymous>";
}
const V8_FRAME_WITH_PARENS = /^\s*at\s+(.+?)\s+\((.+?):(\d+):(\d+)\)$/;
const V8_FRAME_ANONYMOUS = /^\s*at\s+(.+?):(\d+):(\d+)$/;
const V8_EVAL_FRAME = /^\s*at\s+eval\s+\(eval\s+at\s+(.+?)\s+\((.+?):(\d+):(\d+)\)/;
const V8_ASYNC_FRAME = /^\s*at\s+async\s+(.+?)\s+\((.+?):(\d+):(\d+)\)$/;
function parseLineRegex(line) {
  const evalMatch = V8_EVAL_FRAME.exec(line);
  if (evalMatch) {
    return createFrame(
      evalMatch[1] ?? "<eval>",
      evalMatch[2] ?? "<unknown>",
      parseInt(evalMatch[3] ?? "0", 10),
      parseInt(evalMatch[4] ?? "0", 10)
    );
  }
  const asyncMatch = V8_ASYNC_FRAME.exec(line);
  if (asyncMatch) {
    return createFrame(
      `async ${asyncMatch[1] ?? "<anonymous>"}`,
      asyncMatch[2] ?? "<unknown>",
      parseInt(asyncMatch[3] ?? "0", 10),
      parseInt(asyncMatch[4] ?? "0", 10)
    );
  }
  const standardMatch = V8_FRAME_WITH_PARENS.exec(line);
  if (standardMatch) {
    return createFrame(
      standardMatch[1] ?? "<anonymous>",
      standardMatch[2] ?? "<unknown>",
      parseInt(standardMatch[3] ?? "0", 10),
      parseInt(standardMatch[4] ?? "0", 10)
    );
  }
  const anonMatch = V8_FRAME_ANONYMOUS.exec(line);
  if (anonMatch) {
    return createFrame(
      "<anonymous>",
      anonMatch[1] ?? "<unknown>",
      parseInt(anonMatch[2] ?? "0", 10),
      parseInt(anonMatch[3] ?? "0", 10)
    );
  }
  return null;
}
function parseStackString(stack, error) {
  const MAX_STACK_CHARS = 64e3;
  const MAX_STACK_LINES = 500;
  if (stack.length > MAX_STACK_CHARS) {
    stack = stack.slice(0, MAX_STACK_CHARS);
  }
  let stackBody = stack;
  if (error) {
    const errorPrefix = error.message ? `${error.name || "Error"}: ${error.message}` : error.name || "Error";
    if (!stackBody.startsWith(errorPrefix)) return [];
    stackBody = stackBody.slice(errorPrefix.length);
  }
  const lines = stackBody.split("\n");
  const bounded = lines.length > MAX_STACK_LINES ? lines.slice(0, MAX_STACK_LINES) : lines;
  return bounded.filter((_, idx) => !error || typeof error.message !== "string" ? idx > 0 : true).map((line) => line.trim()).filter((line) => line.startsWith("at ")).map(parseLineRegex).filter((frame) => frame !== null).filter((frame) => !isInternalFrame(frame.filename));
}
const INTERNAL_FRAME_PATTERNS = [
  /^node:/,
  /^internal\//,
  /\bbootstrap_node\b/,
  /\bmodule\.js\b/
];
function parseStack(stack, error) {
  if (error) {
    const callSites = extractCallSites(error);
    if (callSites && callSites.length > 0) {
      const frames = callSites.filter((site) => !site.isNative()).map(callSiteToFrame).filter((frame) => !isInternalFrame(frame.filename));
      for (const frame of frames) {
        if (frame.filename) (0, import_source_context.registerTrustedStackFile)(frame.filename);
      }
      return frames;
    }
    if (stack === void 0) stack = error.stack;
  }
  if (!stack) return [];
  return parseStackString(stack, error);
}
function createFrame(fn, filename, lineno, colno) {
  return {
    function: fn,
    filename: normalizeFilename(filename),
    lineno: lineno > 0 ? lineno : void 0,
    colno: colno > 0 ? colno : void 0,
    inApp: isInAppFrame(filename),
    module: extractModule(filename)
  };
}
function isInAppFrame(filename) {
  if (filename.includes("node_modules")) return false;
  if (filename.startsWith("node:")) return false;
  if (filename.startsWith("internal/")) return false;
  if (filename.includes("<anonymous>")) return false;
  if (filename.includes("<unknown>")) return false;
  return true;
}
function isInternalFrame(filename) {
  return INTERNAL_FRAME_PATTERNS.some((pattern) => pattern.test(filename));
}
function normalizeFilename(filename) {
  let normalized = filename.replace(/^file:\/\//, "");
  normalized = normalized.replace(/\\/g, "/");
  return normalized;
}
function extractModule(filename) {
  const normalized = normalizeFilename(filename);
  const withoutExt = normalized.replace(/\.(ts|js|mjs|cjs|tsx|jsx)$/, "");
  const srcIndex = withoutExt.indexOf("/src/");
  if (srcIndex !== -1) {
    return withoutExt.slice(srcIndex + 5);
  }
  const lastSlash = withoutExt.lastIndexOf("/");
  return lastSlash !== -1 ? withoutExt.slice(lastSlash + 1) : void 0;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  parseStack
});
