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
var semantic_attributes_exports = {};
__export(semantic_attributes_exports, {
  LEGACY_TO_STABLE_ATTRIBUTE: () => LEGACY_TO_STABLE_ATTRIBUTE,
  STABLE_ATTRIBUTE_ALIASES: () => STABLE_ATTRIBUTE_ALIASES
});
module.exports = __toCommonJS(semantic_attributes_exports);
const STABLE_ATTRIBUTE_ALIASES = [
  ["http.method", "http.request.method"],
  ["http.status_code", "http.response.status_code"],
  ["http.url", "url.full"],
  ["http.target", "url.path"],
  ["http.scheme", "url.scheme"],
  ["http.host", "server.address"],
  ["http.user_agent", "user_agent.original"],
  ["http.client_ip", "client.address"],
  ["db.system", "db.system.name"],
  ["db.name", "db.namespace"],
  ["db.operation", "db.operation.name"],
  ["db.statement", "db.query.text"],
  ["db.sql.table", "db.collection.name"]
];
const LEGACY_TO_STABLE_ATTRIBUTE = Object.freeze(
  Object.fromEntries(STABLE_ATTRIBUTE_ALIASES)
);
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  LEGACY_TO_STABLE_ATTRIBUTE,
  STABLE_ATTRIBUTE_ALIASES
});
