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
var slow_request_detector_exports = {};
__export(slow_request_detector_exports, {
  SlowRequestDetector: () => SlowRequestDetector,
  slowRequestDetector: () => slowRequestDetector
});
module.exports = __toCommonJS(slow_request_detector_exports);
var import_logger = require("../utils/logger.js");
let deprecationWarned = false;
class SlowRequestDetector {
  configure(_options) {
    if (!deprecationWarned) {
      deprecationWarned = true;
      (0, import_logger.getLogger)().warn(
        "SlowRequestDetector is deprecated and has been removed in v3.0. Slow request detection is now handled by the backend using OTel http.server.duration latency histograms. This call is a no-op."
      );
    }
  }
  check(_options) {
    return false;
  }
  getStats() {
    return {
      initialized: false,
      totalChecked: 0,
      totalSlow: 0,
      slowRate: 0,
      trackedRoutes: 0,
      topSlowRoutes: []
    };
  }
  reset() {
  }
}
const slowRequestDetector = new SlowRequestDetector();
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  SlowRequestDetector,
  slowRequestDetector
});
