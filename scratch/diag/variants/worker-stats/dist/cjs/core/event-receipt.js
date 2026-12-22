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
var event_receipt_exports = {};
__export(event_receipt_exports, {
  acceptedReceipt: () => acceptedReceipt,
  acceptedSyncReceipt: () => acceptedSyncReceipt,
  rejectedReceipt: () => rejectedReceipt
});
module.exports = __toCommonJS(event_receipt_exports);
const REJECTED_PROMISE = Promise.resolve(false);
const ACCEPTED_SYNC_PROMISE = Promise.resolve(true);
function acceptedReceipt(eventId, processed) {
  return { accepted: true, eventId, processed };
}
function acceptedSyncReceipt(eventId) {
  return { accepted: true, eventId, processed: ACCEPTED_SYNC_PROMISE };
}
function rejectedReceipt(eventId, reason) {
  return { accepted: false, eventId, reason, processed: REJECTED_PROMISE };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  acceptedReceipt,
  acceptedSyncReceipt,
  rejectedReceipt
});
