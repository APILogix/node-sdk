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
var source_maps_exports = {};
__export(source_maps_exports, {
  SourceMapResolver: () => import_source_map_resolver.SourceMapResolver,
  attachSourceContext: () => import_source_context.attachSourceContext,
  createSourceMapLookup: () => import_source_map_resolver.createSourceMapLookup,
  isPublicSourceMapAddress: () => import_source_map_resolver.isPublicSourceMapAddress,
  isTrustedSourceContextFile: () => import_source_context.isTrustedSourceContextFile,
  registerTrustedStackFile: () => import_source_context.registerTrustedStackFile,
  resetSourceContextCache: () => import_source_context.resetSourceContextCache,
  sourceMapResolver: () => import_source_map_resolver.sourceMapResolver
});
module.exports = __toCommonJS(source_maps_exports);
var import_source_map_resolver = require("./processors/source-map-resolver.js");
var import_source_context = require("./processors/source-context.js");
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  SourceMapResolver,
  attachSourceContext,
  createSourceMapLookup,
  isPublicSourceMapAddress,
  isTrustedSourceContextFile,
  registerTrustedStackFile,
  resetSourceContextCache,
  sourceMapResolver
});
