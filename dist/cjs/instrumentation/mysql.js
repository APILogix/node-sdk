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
var mysql_exports = {};
__export(mysql_exports, {
  OTelMySQL2Instrumentation: () => import_instrumentation_mysql2.MySQL2Instrumentation,
  createMySQLInstrumentation: () => createMySQLInstrumentation,
  default: () => mysql_default
});
module.exports = __toCommonJS(mysql_exports);
var import_instrumentation_mysql2 = require("@opentelemetry/instrumentation-mysql2");
function createMySQLInstrumentation(enabled, mergedOptions, captureConfig) {
  if (!enabled) {
    return null;
  }
  const captureBody = captureConfig?.body ?? false;
  const instrumentationOptions = {
    enabled: true,
    // When captureQueries is false (default), mask query parameters for safety.
    // When captureQueries is true, disable masking to capture full SQL.
    maskStatement: !(mergedOptions?.captureQueries ?? captureBody),
    addSqlCommenterCommentToQueries: false
  };
  return new import_instrumentation_mysql2.MySQL2Instrumentation(instrumentationOptions);
}
var mysql_default = createMySQLInstrumentation;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  OTelMySQL2Instrumentation,
  createMySQLInstrumentation
});
