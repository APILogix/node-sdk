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
var resource_detector_exports = {};
__export(resource_detector_exports, {
  detectOtelResource: () => detectOtelResource,
  detectResources: () => detectResources,
  resetResourceCache: () => resetResourceCache
});
module.exports = __toCommonJS(resource_detector_exports);
var import_os = require("os");
var import_node_fs = require("node:fs");
var import_version = require("../constants/version.js");
var import_resources = require("@opentelemetry/resources");
var import_semantic_conventions = require("@opentelemetry/semantic-conventions");
let cachedResource = null;
let cachedOtelResource = null;
let cachedOtelResourceKey = null;
function detectResources(sdkVersion) {
  if (cachedResource) return cachedResource;
  const otelAttributes = detectBaseOtelResource().attributes;
  const containerId = detectContainerId();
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
    "os.type": (0, import_os.type)(),
    "os.platform": (0, import_os.platform)(),
    "os.release": (0, import_os.release)(),
    "host.cpu_count": (0, import_os.cpus)().length,
    "host.total_memory_mb": Math.round((0, import_os.totalmem)() / (1024 * 1024)),
    // Container (best-effort)
    ...containerId ? { "container.id": containerId } : {},
    // Kubernetes (from standard env vars)
    ...detectKubernetesMetadata(),
    // Cloud (from standard env vars)
    ...detectCloudMetadata(),
    ...pickOtelResourceOverrides(otelAttributes)
  };
  cachedResource = resource;
  return resource;
}
function resetResourceCache() {
  cachedResource = null;
  cachedOtelResource = null;
  cachedOtelResourceKey = null;
}
function detectOtelResource(service, version, environment, sdkVersion) {
  const cacheKey = `${service}\0${version}\0${environment}\0${sdkVersion}`;
  if (cachedOtelResource && cachedOtelResourceKey === cacheKey) return cachedOtelResource;
  const detected = detectResources(sdkVersion);
  const otelDetected = detectBaseOtelResource();
  const attributes = {
    // Service identity (OTel semantic conventions)
    [import_semantic_conventions.ATTR_SERVICE_NAME]: service,
    [import_semantic_conventions.ATTR_SERVICE_VERSION]: version,
    [import_semantic_conventions.ATTR_DEPLOYMENT_ENVIRONMENT_NAME]: environment,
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
    "os.release": detected["os.release"],
    "host.cpu_count": detected["host.cpu_count"],
    "host.total_memory_mb": detected["host.total_memory_mb"]
  };
  if (detected["container.id"]) {
    attributes["container.id"] = detected["container.id"];
  }
  if (detected["k8s.pod.name"]) {
    attributes["k8s.pod.name"] = detected["k8s.pod.name"];
  }
  if (detected["k8s.namespace.name"]) {
    attributes["k8s.namespace.name"] = detected["k8s.namespace.name"];
  }
  if (detected["k8s.node.name"]) {
    attributes["k8s.node.name"] = detected["k8s.node.name"];
  }
  if (detected["k8s.deployment.name"]) {
    attributes["k8s.deployment.name"] = detected["k8s.deployment.name"];
  }
  if (detected["cloud.provider"]) {
    attributes["cloud.provider"] = detected["cloud.provider"];
  }
  if (detected["cloud.region"]) {
    attributes["cloud.region"] = detected["cloud.region"];
  }
  const serverlessEnv = detectServerlessEnvironment();
  if (serverlessEnv) {
    attributes["faas.name"] = serverlessEnv.name;
    attributes["cloud.platform"] = serverlessEnv.platform;
  }
  if (isRunningInDocker()) {
    attributes["container.runtime"] = "docker";
  }
  cachedOtelResource = otelDetected.merge((0, import_resources.resourceFromAttributes)(attributes));
  cachedOtelResourceKey = cacheKey;
  return cachedOtelResource;
}
function detectBaseOtelResource() {
  try {
    return (0, import_resources.detectResources)({
      detectors: [
        import_resources.envDetector,
        import_resources.processDetector,
        import_resources.osDetector,
        import_resources.serviceInstanceIdDetector
      ]
    });
  } catch {
    return (0, import_resources.resourceFromAttributes)({});
  }
}
function pickOtelResourceOverrides(attributes) {
  const picked = {};
  copyString(attributes, picked, "host.name");
  copyString(attributes, picked, "host.arch");
  copyString(attributes, picked, "os.type");
  copyString(attributes, picked, "os.platform");
  copyString(attributes, picked, "os.release");
  copyString(attributes, picked, "process.runtime.name");
  copyString(attributes, picked, "process.runtime.version");
  copyNumber(attributes, picked, "process.pid");
  return picked;
}
function copyString(source, target, key) {
  const value = source[key];
  if (typeof value === "string" && value) {
    ;
    target[key] = value;
  }
}
function copyNumber(source, target, key) {
  const value = source[key];
  if (typeof value === "number" && Number.isFinite(value)) {
    ;
    target[key] = value;
  }
}
function detectContainerId() {
  if (process.env.CONTAINER_ID) return process.env.CONTAINER_ID;
  if (process.env.HOSTNAME && isContainerHostname(process.env.HOSTNAME)) {
    return process.env.HOSTNAME;
  }
  try {
    const cgroup = (0, import_node_fs.readFileSync)("/proc/self/cgroup", "utf8");
    const match = cgroup.match(/[0-9a-f]{64}/);
    if (match) return match[0];
    const shortMatch = cgroup.match(/docker\/([0-9a-f]{12,})/);
    if (shortMatch) return shortMatch[1];
  } catch {
  }
  return void 0;
}
function isContainerHostname(name) {
  return /^[0-9a-f]{12,64}$/.test(name);
}
function detectKubernetesMetadata() {
  const meta = {};
  const isK8s = Boolean(
    process.env.KUBERNETES_SERVICE_HOST || process.env.KUBERNETES_PORT || process.env.KUBERNETES_POD_NAME || process.env.KUBERNETES_NAMESPACE || process.env.POD_NAMESPACE
  );
  if (!isK8s) return meta;
  if (process.env.KUBERNETES_POD_NAME || process.env.HOSTNAME) {
    meta["k8s.pod.name"] = process.env.KUBERNETES_POD_NAME ?? process.env.HOSTNAME;
  }
  if (process.env.KUBERNETES_NAMESPACE || process.env.POD_NAMESPACE) {
    meta["k8s.namespace.name"] = process.env.KUBERNETES_NAMESPACE ?? process.env.POD_NAMESPACE;
  }
  if (process.env.KUBERNETES_NODE_NAME || process.env.NODE_NAME) {
    meta["k8s.node.name"] = process.env.KUBERNETES_NODE_NAME ?? process.env.NODE_NAME;
  }
  if (process.env.KUBERNETES_DEPLOYMENT_NAME) {
    meta["k8s.deployment.name"] = process.env.KUBERNETES_DEPLOYMENT_NAME;
  }
  return meta;
}
function detectCloudMetadata() {
  const meta = {};
  if (process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION) {
    meta["cloud.provider"] = "aws";
    meta["cloud.region"] = process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION;
  } else if (process.env.GOOGLE_CLOUD_PROJECT || process.env.GCLOUD_PROJECT) {
    meta["cloud.provider"] = "gcp";
    meta["cloud.region"] = process.env.GOOGLE_CLOUD_REGION;
  } else if (process.env.AZURE_REGION || process.env.WEBSITE_SITE_NAME) {
    meta["cloud.provider"] = "azure";
    meta["cloud.region"] = process.env.AZURE_REGION;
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
      platform: process.env.K_REVISION ? "gcp_cloud_run" : "gcp_cloud_functions"
    };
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
  detectOtelResource,
  detectResources,
  resetResourceCache
});
