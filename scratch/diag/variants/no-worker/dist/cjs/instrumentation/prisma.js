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
var prisma_exports = {};
__export(prisma_exports, {
  LynkTracePrismaInstrumentation: () => LynkTracePrismaInstrumentation,
  OTelPrismaInstrumentation: () => import_instrumentation2.PrismaInstrumentation,
  createPrismaInstrumentation: () => createPrismaInstrumentation,
  default: () => prisma_default,
  instrumentPrismaClientInstance: () => instrumentPrismaClientInstance,
  lynktracePrismaExtension: () => lynktracePrismaExtension,
  resolvePrismaDbSystem: () => resolvePrismaDbSystem
});
module.exports = __toCommonJS(prisma_exports);
var import_api = require("@opentelemetry/api");
var import_instrumentation = require("@opentelemetry/instrumentation");
var import_instrumentation2 = require("@prisma/instrumentation");
var import_logger = require("../utils/logger.js");
const PRISMA_EXT_APPLIED = /* @__PURE__ */ Symbol.for("lynktrace.prisma.extension.applied");
const PRISMA_EXT_APPLIED_LEGACY = /* @__PURE__ */ Symbol.for("pulse-sdk.prisma.extension.applied");
const PRISMA_ORIGINAL_CLIENT = /* @__PURE__ */ Symbol.for("lynktrace.prisma.original-client");
const PRISMA_ORIGINAL_CLIENT_LEGACY = /* @__PURE__ */ Symbol.for("pulse-sdk.prisma.original-client");
function resolvePrismaDbSystem(prismaInstance) {
  const provider = prismaInstance?._engineConfig?.activeProvider ?? prismaInstance?._activeProvider;
  if (typeof provider === "string" && provider) {
    return provider === "postgres" ? "postgresql" : provider;
  }
  return "postgresql";
}
function lynktracePrismaExtension(dbSystem = "postgresql") {
  return {
    name: "lynktrace-prisma",
    query: {
      $allModels: {
        async $allOperations({ model, operation, args, query }) {
          const tracer = import_api.trace.getTracer("@lynktrace/prisma");
          const spanName = `prisma:${model}.${operation}`;
          return tracer.startActiveSpan(
            spanName,
            {
              kind: import_api.SpanKind.CLIENT,
              attributes: {
                "db.system": dbSystem,
                "db.operation": operation,
                "db.sql.table": model
              }
            },
            async (span) => {
              try {
                const result = await query(args);
                span.end();
                return result;
              } catch (err) {
                span.recordException(err);
                span.setStatus({ code: import_api.SpanStatusCode.ERROR, message: err?.message || String(err) });
                span.end();
                throw err;
              }
            }
          );
        }
      }
    }
  };
}
function instrumentPrismaClientInstance(prismaInstance) {
  if (!prismaInstance || prismaInstance[PRISMA_EXT_APPLIED] || prismaInstance[PRISMA_EXT_APPLIED_LEGACY]) return prismaInstance;
  const dbSystem = resolvePrismaDbSystem(prismaInstance);
  if (typeof prismaInstance.$use === "function") {
    ;
    prismaInstance[PRISMA_EXT_APPLIED] = true;
    prismaInstance[PRISMA_EXT_APPLIED_LEGACY] = true;
    prismaInstance.$use(async (params, next) => {
      const tracer = import_api.trace.getTracer("@lynktrace/prisma");
      const spanName = `prisma:${params.model || "raw"}.${params.action}`;
      return tracer.startActiveSpan(
        spanName,
        {
          kind: import_api.SpanKind.CLIENT,
          attributes: {
            "db.system": dbSystem,
            "db.operation": params.action,
            "db.sql.table": params.model || ""
          }
        },
        async (span) => {
          try {
            const result = await next(params);
            span.end();
            return result;
          } catch (err) {
            span.recordException(err);
            span.setStatus({ code: import_api.SpanStatusCode.ERROR, message: err?.message || String(err) });
            span.end();
            throw err;
          }
        }
      );
    });
    return prismaInstance;
  }
  if (typeof prismaInstance.$extends === "function") {
    try {
      const extended = prismaInstance.$extends(lynktracePrismaExtension(dbSystem));
      if (extended && typeof extended === "object") {
        ;
        extended[PRISMA_EXT_APPLIED] = true;
        extended[PRISMA_EXT_APPLIED_LEGACY] = true;
        prismaInstance[PRISMA_EXT_APPLIED] = true;
        prismaInstance[PRISMA_EXT_APPLIED_LEGACY] = true;
        return extended;
      }
    } catch (err) {
      (0, import_logger.getLogger)().debug("Prisma $extends instrumentation failed", { error: String(err) });
    }
  }
  return prismaInstance;
}
function copyStaticProperties(target, source) {
  for (const key of Reflect.ownKeys(source)) {
    if (key === "prototype" || key === "length" || key === "name") continue;
    const descriptor = Object.getOwnPropertyDescriptor(source, key);
    if (!descriptor) continue;
    try {
      Object.defineProperty(target, key, descriptor);
    } catch {
    }
  }
}
function patchPrismaClientExport(moduleExports) {
  const prismaModule = moduleExports?.default?.PrismaClient ? moduleExports.default : moduleExports;
  const OriginalPrismaClient = prismaModule?.PrismaClient;
  if (typeof OriginalPrismaClient !== "function" || OriginalPrismaClient[PRISMA_ORIGINAL_CLIENT] || OriginalPrismaClient[PRISMA_ORIGINAL_CLIENT_LEGACY]) {
    return moduleExports;
  }
  const LynkTracePrismaClient = function LynkTracePrismaClient2(...args) {
    const target = new.target || LynkTracePrismaClient2;
    const instance = Reflect.construct(OriginalPrismaClient, args, target);
    const instrumented = instrumentPrismaClientInstance(instance);
    if (target !== LynkTracePrismaClient2) {
      return instance;
    }
    return instrumented;
  };
  Object.setPrototypeOf(LynkTracePrismaClient, OriginalPrismaClient);
  LynkTracePrismaClient.prototype = OriginalPrismaClient.prototype;
  LynkTracePrismaClient[PRISMA_ORIGINAL_CLIENT] = OriginalPrismaClient;
  LynkTracePrismaClient[PRISMA_ORIGINAL_CLIENT_LEGACY] = OriginalPrismaClient;
  copyStaticProperties(LynkTracePrismaClient, OriginalPrismaClient);
  prismaModule.PrismaClient = LynkTracePrismaClient;
  if (moduleExports?.default?.PrismaClient) {
    moduleExports.default.PrismaClient = LynkTracePrismaClient;
  }
  (0, import_logger.getLogger)().debug("PrismaClient constructor auto-instrumentation attached");
  return moduleExports;
}
function unpatchPrismaClientExport(moduleExports) {
  const prismaModule = moduleExports?.default?.PrismaClient ? moduleExports.default : moduleExports;
  const current = prismaModule?.PrismaClient;
  const original = current?.[PRISMA_ORIGINAL_CLIENT] ?? current?.[PRISMA_ORIGINAL_CLIENT_LEGACY];
  if (original) {
    prismaModule.PrismaClient = original;
    if (moduleExports?.default?.PrismaClient) {
      moduleExports.default.PrismaClient = original;
    }
  }
}
class LynkTracePrismaInstrumentation extends import_instrumentation.InstrumentationBase {
  otelPrisma;
  constructor(config = {}) {
    super("@lynktrace/instrumentation-prisma", "1.0.0", { enabled: config.enabled ?? true });
    try {
      this.otelPrisma = new import_instrumentation2.PrismaInstrumentation({
        ...config.captureQueries === false ? { ignoreSpanTypes: [/^prisma:engine:/] } : {},
        ...config.ignoreSpanTypes ? { ignoreSpanTypes: config.ignoreSpanTypes } : {}
      });
      if (this.isEnabled() && typeof this.otelPrisma?.enable === "function") {
        ;
        this.otelPrisma.enable();
      }
    } catch {
    }
  }
  setTracerProvider(tracerProvider) {
    super.setTracerProvider(tracerProvider);
    if (this.otelPrisma && typeof this.otelPrisma.setTracerProvider === "function") {
      try {
        ;
        this.otelPrisma.setTracerProvider(tracerProvider);
      } catch {
      }
    }
  }
  init() {
    return [
      new import_instrumentation.InstrumentationNodeModuleDefinition(
        "@prisma/client",
        [">=4.0.0 <8"],
        (moduleExports) => patchPrismaClientExport(moduleExports),
        (moduleExports) => unpatchPrismaClientExport(moduleExports)
      )
    ];
  }
  enable() {
    super.enable();
    if (this.otelPrisma && typeof this.otelPrisma.enable === "function") {
      try {
        ;
        this.otelPrisma.enable();
      } catch (err) {
        (0, import_logger.getLogger)().debug("Prisma global tracing helper enable failed", { error: String(err) });
      }
    }
  }
  disable() {
    super.disable();
    if (this.otelPrisma && typeof this.otelPrisma.disable === "function") {
      try {
        ;
        this.otelPrisma.disable();
      } catch {
      }
    }
  }
}
function createPrismaInstrumentation(config, mergedOptions) {
  const enabled = typeof config === "object" ? config.enabled : config;
  if (!enabled) {
    return null;
  }
  const captureQueries = typeof config === "object" ? config.captureQueries ?? true : mergedOptions?.captureQueries ?? true;
  return new LynkTracePrismaInstrumentation({
    enabled: true,
    captureQueries,
    captureParams: typeof config === "object" ? config.captureParams ?? false : mergedOptions?.captureParams ?? false
  });
}
var prisma_default = createPrismaInstrumentation;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  LynkTracePrismaInstrumentation,
  OTelPrismaInstrumentation,
  createPrismaInstrumentation,
  instrumentPrismaClientInstance,
  lynktracePrismaExtension,
  resolvePrismaDbSystem
});
