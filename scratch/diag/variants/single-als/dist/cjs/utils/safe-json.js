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
var safe_json_exports = {};
__export(safe_json_exports, {
  safeJsonReplacer: () => safeJsonReplacer,
  safeJsonStringify: () => safeJsonStringify
});
module.exports = __toCommonJS(safe_json_exports);
function safeJsonReplacer(_key, value) {
  if (typeof value === "bigint") {
    return value.toString();
  }
  return value;
}
function safeJsonStringify(value, space) {
  try {
    const result = space !== void 0 ? JSON.stringify(value, void 0, space) : JSON.stringify(value);
    return result === void 0 ? "null" : result;
  } catch {
    try {
      const ancestors = [];
      const result = JSON.stringify(
        value,
        function(_key, val) {
          if (typeof val === "bigint") {
            return val.toString();
          }
          if (typeof val !== "object" || val === null) {
            return val;
          }
          while (ancestors.length > 0 && ancestors[ancestors.length - 1] !== this) {
            ancestors.pop();
          }
          if (ancestors.includes(val)) {
            return "[Circular]";
          }
          ancestors.push(val);
          return val;
        },
        space
      );
      return result === void 0 ? "null" : result;
    } catch {
      return '"[Unserializable]"';
    }
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  safeJsonReplacer,
  safeJsonStringify
});
