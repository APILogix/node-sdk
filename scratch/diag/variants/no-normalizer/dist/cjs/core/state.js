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
var state_exports = {};
__export(state_exports, {
  LifecycleStateMachine: () => LifecycleStateMachine
});
module.exports = __toCommonJS(state_exports);
var import_errors = require("./errors.js");
const VALID_TRANSITIONS = {
  created: /* @__PURE__ */ new Set(["initializing", "stopping", "disabled"]),
  initializing: /* @__PURE__ */ new Set(["initialized", "recovering", "stopping", "disabled"]),
  initialized: /* @__PURE__ */ new Set(["initialized", "stopping"]),
  recovering: /* @__PURE__ */ new Set(["initializing", "initialized", "recovering", "stopping", "stopped", "disabled"]),
  stopping: /* @__PURE__ */ new Set(["stopped"]),
  stopped: /* @__PURE__ */ new Set(["created", "disabled"]),
  disabled: /* @__PURE__ */ new Set(["initializing", "stopping", "disabled"])
};
class LifecycleStateMachine {
  currentState = "created";
  getState() {
    return this.currentState;
  }
  canTransitionTo(nextState) {
    const allowed = VALID_TRANSITIONS[this.currentState];
    return allowed ? allowed.has(nextState) : false;
  }
  transition(nextState) {
    if (this.currentState === nextState && (nextState === "recovering" || nextState === "initialized" || nextState === "disabled")) {
      return this.currentState;
    }
    if (!this.canTransitionTo(nextState)) {
      throw new import_errors.SDKError(
        `Invalid SDK state transition from '${this.currentState}' to '${nextState}'`,
        "INVALID_STATE_TRANSITION",
        { from: this.currentState, to: nextState }
      );
    }
    this.currentState = nextState;
    return this.currentState;
  }
  reset() {
    this.currentState = "created";
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  LifecycleStateMachine
});
