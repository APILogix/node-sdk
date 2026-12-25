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
var resource_context_exports = {};
__export(resource_context_exports, {
  captureResourceOverrides: () => captureResourceOverrides,
  removeResourceAuthValue: () => removeResourceAuthValue,
  resolveResourceContext: () => resolveResourceContext,
  sanitizeResourceAttributes: () => sanitizeResourceAttributes
});
module.exports = __toCommonJS(resource_context_exports);
var import_defaults = require("../constants/defaults.js");
var import_security_scrubber = require("../processors/security-scrubber.js");
const FORBIDDEN_KEY = /(?:password|passwd|secret|token|authorization|cookie|credential|private.?key|api.?key|access.?key|connection.?string|^process\.(?:command|executable|owner)|(?:^|[_.-])(?:argv|env|command[_-]?(?:line|args)|exec[_-]?argv)(?:$|[_.-])|^project[._]?id$|^tenant[._]?id$|^organization[._]?id$)/i;
const CREDENTIAL_VALUE = /(?:\bBearer\s+\S+|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|-----BEGIN [^-]*PRIVATE KEY|\b(?:password|secret|token|api[_-]?key)\s*[:=]|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b|\b(?:sk-(?:proj-)?|gh[opsu]_)[A-Za-z0-9_-]{16,}|[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@)/i;
const PROTECTED_KEYS = /* @__PURE__ */ new Set(["__proto__", "constructor", "prototype", "telemetry.sdk.name", "telemetry.sdk.version", "telemetry.sdk.language"]);
let floorScrubber;
function sanitizeResourceAttributes(input, scrubber = import_security_scrubber.SecurityScrubber.getInstance()) {
  const output = {};
  if (!input || typeof input !== "object" || Array.isArray(input)) return output;
  let bytes = 0;
  let count = 0;
  try {
    const primary = ["telemetry.sdk.name", "telemetry.sdk.version", "telemetry.sdk.language", "deployment.environment.name", "cloud.region", "cloud.provider", "host.name", "service.name", "service.version", "service.instance.id"];
    const priority = (key) => primary.includes(key) ? 0 : /^(?:cloud|service|host|k8s|faas|container|os|process)\./.test(key) ? 1 : 2;
    const keys = Object.keys(input).slice(0, 256).sort((a, b) => priority(a) - priority(b) || a.localeCompare(b));
    for (const key of keys) {
      if (count >= 64) break;
      if (!/^[a-zA-Z][a-zA-Z0-9_.-]{0,127}$/.test(key) || FORBIDDEN_KEY.test(key)) continue;
      if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (!descriptor || !("value" in descriptor)) continue;
      let value = descriptor.value;
      if (/^(?:(?:cloud|service|k8s|faas|container|os|telemetry\.sdk|process\.runtime)\.|host\.(?:name|id|arch)$|deployment\.environment\.name$)/.test(key) && typeof value !== "string") continue;
      if (typeof value === "number" && !Number.isFinite(value)) continue;
      if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") continue;
      if (typeof value === "string") {
        if (!value || value.length > 1024 || /[\u0000-\u001f\u007f]/.test(value) || CREDENTIAL_VALUE.test(value)) continue;
        try {
          if (value.includes("%") && CREDENTIAL_VALUE.test(decodeURIComponent(value))) continue;
        } catch {
        }
        value = value.trim();
        if (!value) continue;
      }
      const size = Buffer.byteLength(key + String(value), "utf8");
      if (bytes + size > 16384) continue;
      bytes += size;
      output[key] = value;
      count++;
    }
    floorScrubber ??= import_security_scrubber.SecurityScrubber.createIsolated(import_defaults.DEFAULT_PRIVACY);
    return (scrubber ?? floorScrubber).scrubValue(output);
  } catch {
    return {};
  }
}
function captureResourceOverrides(options) {
  const attributes = sanitizeResourceAttributes(options.resourceAttributes);
  for (const key of PROTECTED_KEYS) delete attributes[key];
  const aliases = [
    ["deployment.environment.name", options.environment],
    ["cloud.region", options.region],
    ["host.name", options.serverName]
  ];
  for (const [key, value] of aliases) {
    if (value) {
      const safe = sanitizeResourceAttributes({ [key]: value })[key];
      if (safe !== void 0) attributes[key] = safe;
    }
  }
  return Object.freeze(attributes);
}
function resolveResourceContext(detected, overrides, identity, application) {
  const explicitService = typeof overrides["service.name"] === "string" && overrides["service.name"] ? overrides["service.name"] : typeof detected["service.name"] === "string" && detected["service.name"] ? detected["service.name"] : void 0;
  const backendService = typeof identity.service === "string" && identity.service.trim() && identity.service.trim() !== identity.projectId ? identity.service.trim() : void 0;
  const appName = typeof application?.name === "string" && application.name.trim() && application.name.trim() !== "unknown-application" ? application.name.trim() : void 0;
  const appVersion = typeof application?.version === "string" && application.version.trim() && application.version.trim() !== "0.0.0-unknown" ? application.version.trim() : void 0;
  const resolvedService = explicitService ?? backendService ?? appName ?? "unknown_service";
  return Object.freeze(sanitizeResourceAttributes({
    "service.name": resolvedService,
    "service.version": identity.release,
    ...appName && appName !== resolvedService ? { "application.name": appName } : {},
    ...appVersion && appVersion !== identity.release ? { "application.version": appVersion } : {},
    "deployment.environment.name": identity.environment,
    ...detected,
    ...overrides,
    ...!explicitService ? { "service.name": resolvedService } : {},
    // Authentication/project identity and SDK identity cannot be supplied as custom labels.
    "telemetry.sdk.name": detected["telemetry.sdk.name"],
    "telemetry.sdk.version": detected["telemetry.sdk.version"],
    "telemetry.sdk.language": detected["telemetry.sdk.language"]
  }));
}
function removeResourceAuthValue(resource, apiKey) {
  return Object.freeze(Object.fromEntries(Object.entries(resource).filter(([, value]) => typeof value !== "string" || value !== apiKey && !(apiKey.length >= 8 && value.includes(apiKey)))));
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  captureResourceOverrides,
  removeResourceAuthValue,
  resolveResourceContext,
  sanitizeResourceAttributes
});
