"use strict";
var import_esm_loader = require("./instrumentation/esm-loader.js");
var import_auto_instrument = require("./instrumentation/auto-instrument.js");
try {
  (0, import_esm_loader.registerEsmLoaderHooks)();
  (0, import_auto_instrument.registerBootstrapAutoInstrumentations)();
} catch {
}
