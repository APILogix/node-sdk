"use strict";
const { pathToFileURL } = require('node:url');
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
var resource_detector_exports = {};
__export(resource_detector_exports, {
  detectCloudProviderFromDmi: () => detectCloudProviderFromDmi,
  detectContainerIdFromProc: () => detectContainerIdFromProc,
  detectOtelResource: () => detectOtelResource,
  detectResources: () => detectResources,
  detectResourcesAsync: () => detectResourcesAsync,
  resetResourceCache: () => resetResourceCache
});
module.exports = __toCommonJS(resource_detector_exports);
var import_os = require("os");
var import_node_fs = require("node:fs");
var import_promises = require("node:fs/promises");
var import_node_module = require("node:module");
var import_node_crypto = require("node:crypto");
var import_version = require("../constants/version.js");
var import_resource_context = require("./resource-context.js");
var import_proxy = require("./proxy.js");
var import_node_http_client = require("../transport/node-http-client.js");
const import_meta = { url: pathToFileURL(__filename).href };
const NATIVE_FETCH = globalThis.fetch;
const ATTR_SERVICE_NAME = "service.name";
const ATTR_SERVICE_VERSION = "service.version";
const ATTR_DEPLOYMENT_ENVIRONMENT_NAME = "deployment.environment.name";
const _resourceReq = (0, import_node_module.createRequire)(import_meta.url);
function loadOtelResources() {
  return _resourceReq("@opentelemetry/resources");
}
let cachedResource = null;
let cachedOtelResource = null;
let cachedOtelResourceKey = null;
let cacheGeneration = 0;
function detectCloudProviderFromDmi(vendor, product, assetTag) {
  if (/\bAmazon\s+EC2\b/i.test(`${vendor} ${product}`)) return "aws";
  if (/\bGoogle\s+Compute\s+Engine\b/i.test(`${vendor} ${product}`)) return "gcp";
  if (assetTag.trim() === "7783-7084-3265-9085-8269-3286-77") return "azure";
  return void 0;
}
async function readDmiHint(filename, signal) {
  if (signal.aborted) return "";
  const file = await (0, import_promises.open)(filename, "r");
  try {
    if (signal.aborted) return "";
    const buffer = Buffer.alloc(1024);
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } finally {
    await file.close();
  }
}
async function detectResourcesAsync(sdkVersion, fetchImpl, options = {}) {
  const effectiveFetch = fetchImpl ?? (globalThis.fetch !== NATIVE_FETCH ? globalThis.fetch : (input, reqInit) => (0, import_proxy.hasProxyForTarget)(String(input)) ? globalThis.fetch(input, reqInit) : (0, import_node_http_client.nodeHttpFetch)(input, reqInit));
  const resource = detectResources(sdkVersion, options.useOtelResources !== false);
  const serverless = detectServerlessEnvironment();
  const isCloudRun = Boolean(process.env.K_SERVICE);
  if (options.enabled === false || serverless && !isCloudRun || resource["cloud.region"]) return resource;
  let provider = options.provider ?? resource["cloud.provider"];
  if (provider && provider !== "aws" && provider !== "gcp" && provider !== "azure") return resource;
  const generation = cacheGeneration;
  const controller = new AbortController();
  let timer;
  const requestedBudget = options.timeoutMs ?? 300;
  const budget = Number.isFinite(requestedBudget) ? Math.max(1, Math.min(300, requestedBudget)) : 300;
  const endpoint = (path) => {
    const base = options.metadataBaseUrl ?? (provider === "gcp" ? "http://metadata.google.internal" : "http://169.254.169.254");
    const url = new URL(path, base.endsWith("/") ? base : base + "/");
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("Invalid metadata endpoint");
    return url.href;
  };
  const requestText = async (url, init = {}, maxBytes = 65536) => {
    if (controller.signal.aborted) return null;
    const response = await effectiveFetch(url, { ...init, signal: controller.signal, redirect: "error" });
    if (!response.ok || provider === "gcp" && response.headers.get("metadata-flavor") !== "Google") return null;
    const reader = response.body?.getReader();
    if (!reader) return null;
    const decoder = new TextDecoder();
    let body = "";
    let size = 0;
    try {
      while (!controller.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) return body + decoder.decode();
        size += value.byteLength;
        if (size > maxBytes) return null;
        body += decoder.decode(value, { stream: true });
      }
    } finally {
      void reader.cancel().catch(() => {
      });
    }
    return null;
  };
  const lookup = async () => {
    try {
      if (!provider) {
        const readHint = options.readDmiFile ?? readDmiHint;
        const [vendor = "", product = "", assetTag = ""] = await Promise.all(["sys_vendor", "product_name", "chassis_asset_tag"].map(async (name) => {
          try {
            return (await readHint(`/sys/class/dmi/id/${name}`, controller.signal)).slice(0, 1024);
          } catch {
            return "";
          }
        }));
        provider = detectCloudProviderFromDmi(vendor, product, assetTag);
      }
      if (controller.signal.aborted || provider !== "aws" && provider !== "gcp" && provider !== "azure") return resource;
      const detected = { "cloud.provider": provider };
      const assign = (key, value) => {
        if (typeof value === "string" && value && value.length <= 1024) detected[key] = value;
      };
      if (provider === "gcp") {
        const zone = await requestText(endpoint(isCloudRun ? "computeMetadata/v1/instance/region" : "computeMetadata/v1/instance/zone"), { headers: { "Metadata-Flavor": "Google" } }, 1024);
        const match = isCloudRun ? zone?.trim().match(/^projects\/[^/]+\/regions\/([a-z0-9-]+)$/) : zone?.trim().match(/^projects\/[^/]+\/zones\/([a-z0-9-]+)-[a-z]$/);
        if (match) {
          assign("cloud.region", match[1]);
          if (!isCloudRun) assign("cloud.availability_zone", zone.trim().split("/").pop());
        }
      } else if (provider === "azure") {
        const body = await requestText(endpoint("metadata/instance/compute?api-version=2021-02-01"), { headers: { Metadata: "true" } });
        if (body) {
          const compute = JSON.parse(body);
          assign("cloud.region", compute.location);
          assign("cloud.account.id", compute.subscriptionId);
          assign("host.id", compute.vmId);
          assign("cloud.availability_zone", compute.zone);
        }
      } else if (process.env.AWS_CONTAINER_METADATA_URI_V4 || process.env.ECS_CONTAINER_METADATA_URI_V4) {
        const uri = process.env.AWS_CONTAINER_METADATA_URI_V4 ?? process.env.ECS_CONTAINER_METADATA_URI_V4;
        const body = await requestText(options.metadataBaseUrl ? endpoint("task") : uri.replace(/\/$/, "") + "/task");
        if (body) {
          const task = JSON.parse(body);
          const arnRegion = typeof task.TaskARN === "string" ? task.TaskARN.split(":")[3] : void 0;
          const zoneRegion = typeof task.AvailabilityZone === "string" ? /^([a-z]+(?:-[a-z]+)+-\d+)[a-z]$/.exec(task.AvailabilityZone)?.[1] : void 0;
          assign("cloud.region", arnRegion ?? zoneRegion);
          assign("cloud.availability_zone", task.AvailabilityZone);
          assign("cloud.platform", "aws_ecs");
        }
      } else {
        const token = await requestText(endpoint("latest/api/token"), {
          method: "PUT",
          headers: { "X-aws-ec2-metadata-token-ttl-seconds": "21600" }
        }, 1024);
        if (token && !controller.signal.aborted) {
          const body = await requestText(endpoint("latest/dynamic/instance-identity/document"), {
            headers: { "X-aws-ec2-metadata-token": token }
          });
          if (body) {
            const identity = JSON.parse(body);
            assign("cloud.region", identity.region);
            assign("cloud.availability_zone", identity.availabilityZone);
            assign("cloud.account.id", identity.accountId);
            assign("host.id", identity.instanceId);
          }
        }
      }
      if (detected["cloud.region"] && generation === cacheGeneration && !controller.signal.aborted) {
        cachedResource = { ...detected, ...resource, "cloud.region": detected["cloud.region"] };
        for (const [key, value] of Object.entries(resource)) {
          if (value !== void 0 && value !== null && value !== "") cachedResource[key] = value;
        }
        cachedOtelResource = null;
        cachedResource = Object.freeze((0, import_resource_context.sanitizeResourceAttributes)(cachedResource));
        return cachedResource;
      }
    } catch {
    }
    return resource;
  };
  try {
    return await Promise.race([lookup(), new Promise((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(resource);
      }, budget);
    })]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
function detectResources(sdkVersion, useOtelResources = true) {
  if (cachedResource) return cachedResource;
  const otelAttributes = useOtelResources ? detectBaseOtelResource().attributes : { "service.instance.id": (0, import_node_crypto.randomUUID)(), ...readOtelEnvironmentAttributes() };
  const containerId = detectContainerId();
  const serverlessEnv = detectServerlessEnvironment();
  const inDocker = isRunningInDocker();
  const resource = {
    // SDK identity
    "telemetry.sdk.name": import_version.SDK_NAME,
    "telemetry.sdk.version": sdkVersion,
    "telemetry.sdk.language": "nodejs",
    // Process runtime
    "process.runtime.name": "nodejs",
    "process.runtime.version": process.version,
    "process.pid": process.pid,
    // Host
    "host.name": (0, import_os.hostname)(),
    "host.arch": (0, import_os.arch)(),
    "os.type": (0, import_os.platform)() === "win32" ? "windows" : (0, import_os.platform)() === "sunos" ? "solaris" : (0, import_os.platform)(),
    "os.platform": (0, import_os.platform)(),
    "os.version": (0, import_os.release)(),
    "host.cpu_count": (0, import_os.cpus)().length,
    "host.total_memory_mb": Math.round((0, import_os.totalmem)() / (1024 * 1024)),
    // Container (best-effort)
    ...containerId ? { "container.id": containerId } : {},
    // Kubernetes (from standard env vars)
    ...detectKubernetesMetadata(),
    // Cloud (from standard env vars)
    ...detectLocalDeployment(),
    ...detectCloudMetadata(),
    // Serverless (best-effort)
    ...serverlessEnv ? {
      "faas.name": serverlessEnv.name,
      "cloud.platform": serverlessEnv.platform
    } : {},
    // Docker detection
    ...inDocker ? { "container.runtime": "docker" } : {},
    ...pickOtelResourceOverrides(otelAttributes)
  };
  cachedResource = Object.freeze((0, import_resource_context.sanitizeResourceAttributes)(resource));
  return cachedResource;
}
function resetResourceCache() {
  cacheGeneration++;
  cachedResource = null;
  cachedOtelResource = null;
  cachedOtelResourceKey = null;
}
function detectOtelResource(service, version, environment, sdkVersion) {
  const cacheKey = `${service}\0${version}\0${environment}\0${sdkVersion}`;
  if (cachedOtelResource && cachedOtelResourceKey === cacheKey) return cachedOtelResource;
  const detected = detectResources(sdkVersion);
  const attributes = {
    // Service identity (OTel semantic conventions)
    [ATTR_SERVICE_NAME]: service,
    [ATTR_SERVICE_VERSION]: version,
    [ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: environment,
    // SDK identity
    "telemetry.sdk.name": detected["telemetry.sdk.name"],
    "telemetry.sdk.version": detected["telemetry.sdk.version"],
    "telemetry.sdk.language": detected["telemetry.sdk.language"],
    // Process runtime
    "process.runtime.name": detected["process.runtime.name"],
    "process.runtime.version": detected["process.runtime.version"],
    "process.pid": detected["process.pid"],
    // Host
    "host.name": detected["host.name"],
    "host.arch": detected["host.arch"],
    "os.type": detected["os.type"],
    "os.platform": detected["os.platform"],
    "os.version": detected["os.version"],
    "host.cpu_count": detected["host.cpu_count"],
    "host.total_memory_mb": detected["host.total_memory_mb"]
  };
  for (const [k, v] of Object.entries(detected)) {
    if (v !== void 0 && typeof v !== "object") {
      attributes[k] = v;
    }
  }
  attributes[ATTR_SERVICE_NAME] = service;
  attributes[ATTR_SERVICE_VERSION] = version;
  attributes[ATTR_DEPLOYMENT_ENVIRONMENT_NAME] = environment;
  cachedOtelResource = loadOtelResources().resourceFromAttributes((0, import_resource_context.sanitizeResourceAttributes)(attributes));
  cachedOtelResourceKey = cacheKey;
  return cachedOtelResource;
}
function detectBaseOtelResource() {
  const { osDetector, serviceInstanceIdDetector, resourceFromAttributes } = loadOtelResources();
  const attributes = {};
  for (const detector of [osDetector, serviceInstanceIdDetector]) {
    try {
      Object.assign(attributes, detector.detect().attributes);
    } catch {
    }
  }
  return resourceFromAttributes((0, import_resource_context.sanitizeResourceAttributes)({ ...attributes, ...readOtelEnvironmentAttributes() }));
}
function readOtelEnvironmentAttributes() {
  let attributes = /* @__PURE__ */ Object.create(null);
  const raw = process.env.OTEL_RESOURCE_ATTRIBUTES;
  if (raw && raw.length <= 65536) {
    try {
      let count = 0;
      for (const entry of raw.split(",")) {
        if (!entry.trim()) continue;
        const parts = entry.split("=");
        if (++count > 256 || parts.length !== 2) throw new Error("Invalid OTel resource attributes");
        const key = decodeURIComponent(parts[0].trim());
        const value = decodeURIComponent(parts[1].trim());
        if (!key || key.length > 255 || value.length > 255) throw new Error("Invalid OTel resource attributes");
        attributes[key] = value;
      }
    } catch {
      attributes = /* @__PURE__ */ Object.create(null);
    }
  }
  const serviceName = process.env.OTEL_SERVICE_NAME?.trim();
  if (serviceName) attributes[ATTR_SERVICE_NAME] = serviceName;
  return attributes;
}
const RESERVED_OTEL_KEYS = /* @__PURE__ */ new Set([
  "telemetry.sdk.name",
  "telemetry.sdk.version",
  "telemetry.sdk.language"
]);
function pickOtelResourceOverrides(attributes) {
  const picked = {};
  for (const [key, value] of Object.entries(attributes)) {
    if (RESERVED_OTEL_KEYS.has(key)) continue;
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      if (typeof value === "number" && !Number.isFinite(value)) continue;
      picked[key] = value;
    }
  }
  if (!picked["deployment.environment.name"] && typeof picked["deployment.environment"] === "string") {
    picked["deployment.environment.name"] = picked["deployment.environment"];
  }
  delete picked["deployment.environment"];
  if (process.env.LYNKTRACE_ENVIRONMENT) picked["deployment.environment.name"] = process.env.LYNKTRACE_ENVIRONMENT;
  if (process.env.LYNKTRACE_REGION) picked["cloud.region"] = process.env.LYNKTRACE_REGION;
  if (process.env.LYNKTRACE_SERVER_NAME) picked["host.name"] = process.env.LYNKTRACE_SERVER_NAME;
  return picked;
}
function detectLocalDeployment() {
  const attributes = {};
  const environment = process.env.NODE_ENV ?? process.env.ENVIRONMENT ?? process.env.ENV;
  if (environment && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(environment)) attributes["deployment.environment.name"] = environment;
  const region = process.env.LYNKTRACE_REGION ?? process.env.VERCEL_REGION ?? process.env.FLY_REGION ?? process.env.REGION;
  if (region && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(region)) attributes["cloud.region"] = region;
  return attributes;
}
function detectContainerId() {
  if (process.env.CONTAINER_ID) return process.env.CONTAINER_ID;
  if (process.env.HOSTNAME && isContainerHostname(process.env.HOSTNAME)) {
    return process.env.HOSTNAME;
  }
  try {
    const cgroup = (0, import_node_fs.readFileSync)("/proc/self/cgroup", "utf8");
    const id = detectContainerIdFromProc(cgroup);
    if (id) return id;
  } catch {
  }
  try {
    return detectContainerIdFromProc("", (0, import_node_fs.readFileSync)("/proc/self/mountinfo", "utf8"));
  } catch {
    return void 0;
  }
}
function detectContainerIdFromProc(cgroup, mountinfo = "") {
  for (const text of [cgroup, mountinfo]) {
    const full = text.match(/(?:^|[^0-9a-f])([0-9a-f]{64})(?![0-9a-f])/m);
    if (full?.[1]) return full[1];
    const scoped = text.match(/(?:docker[\/-]|cri-containerd-|crio-)([0-9a-f]{12,64})(?:\.scope|[\/\s]|$)/);
    if (scoped?.[1]) return scoped[1];
  }
  return void 0;
}
function isContainerHostname(name) {
  return /^[0-9a-f]{12,64}$/.test(name);
}
function detectKubernetesMetadata() {
  const meta = {};
  const isK8s = Boolean(
    process.env.KUBERNETES_SERVICE_HOST || process.env.KUBERNETES_PORT || process.env.POD_NAME || process.env.KUBERNETES_POD_NAME || process.env.KUBERNETES_NAMESPACE || process.env.POD_NAMESPACE
  );
  if (!isK8s) return meta;
  const podName = process.env.POD_NAME ?? process.env.KUBERNETES_POD_NAME ?? process.env.HOSTNAME;
  if (podName) {
    meta["k8s.pod.name"] = podName;
  }
  const namespace = process.env.POD_NAMESPACE ?? process.env.KUBERNETES_NAMESPACE;
  if (namespace) {
    meta["k8s.namespace.name"] = namespace;
  }
  const nodeName = process.env.NODE_NAME ?? process.env.KUBERNETES_NODE_NAME;
  if (nodeName) {
    meta["k8s.node.name"] = nodeName;
  }
  if (process.env.KUBERNETES_DEPLOYMENT_NAME) {
    meta["k8s.deployment.name"] = process.env.KUBERNETES_DEPLOYMENT_NAME;
  }
  if (process.env.POD_UID) {
    meta["k8s.pod.uid"] = process.env.POD_UID;
  }
  if (process.env.CONTAINER_NAME) {
    meta["k8s.container.name"] = process.env.CONTAINER_NAME;
  }
  return meta;
}
function detectCloudMetadata() {
  const meta = {};
  const awsRuntime = Boolean(process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.AWS_EXECUTION_ENV || process.env.AWS_CONTAINER_METADATA_URI_V4 || process.env.ECS_CONTAINER_METADATA_URI_V4);
  const gcpRuntime = Boolean(process.env.K_SERVICE || process.env.FUNCTION_NAME || process.env.FUNCTION_TARGET);
  const azureRuntime = Boolean(process.env.WEBSITE_SITE_NAME || process.env.FUNCTIONS_WORKER_RUNTIME);
  if (awsRuntime || !gcpRuntime && !azureRuntime && (process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION)) {
    meta["cloud.provider"] = "aws";
    const region = process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION;
    if (region) meta["cloud.region"] = region;
  } else if (gcpRuntime || !azureRuntime && (process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT || process.env.GOOGLE_CLOUD_REGION || process.env.CLOUD_RUN_REGION)) {
    meta["cloud.provider"] = "gcp";
    const region = process.env.GOOGLE_CLOUD_REGION ?? process.env.CLOUD_RUN_REGION;
    if (region) meta["cloud.region"] = region;
  } else if (process.env.AZURE_REGION || process.env.REGION_NAME || process.env.WEBSITE_SITE_NAME || process.env.FUNCTIONS_WORKER_RUNTIME) {
    meta["cloud.provider"] = "azure";
    const region = process.env.REGION_NAME ?? process.env.AZURE_REGION;
    if (region) meta["cloud.region"] = region;
  }
  return meta;
}
function detectServerlessEnvironment() {
  if (process.env.AWS_LAMBDA_FUNCTION_NAME) {
    return {
      name: process.env.AWS_LAMBDA_FUNCTION_NAME,
      platform: "aws_lambda"
    };
  }
  if (process.env.K_SERVICE) {
    return {
      name: process.env.K_SERVICE,
      platform: process.env.FUNCTION_NAME || process.env.FUNCTION_TARGET ? "gcp_cloud_functions" : "gcp_cloud_run"
    };
  }
  if (process.env.FUNCTION_NAME || process.env.FUNCTION_TARGET) {
    return { name: process.env.FUNCTION_NAME ?? process.env.FUNCTION_TARGET, platform: "gcp_cloud_functions" };
  }
  if (process.env.FUNCTIONS_WORKER_RUNTIME) {
    return {
      name: process.env.WEBSITE_SITE_NAME ?? "unknown",
      platform: "azure_functions"
    };
  }
  return null;
}
function isRunningInDocker() {
  try {
    return (0, import_node_fs.existsSync)("/.dockerenv");
  } catch {
    return false;
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  detectCloudProviderFromDmi,
  detectContainerIdFromProc,
  detectOtelResource,
  detectResources,
  detectResourcesAsync,
  resetResourceCache
});
