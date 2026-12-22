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
var uuid_exports = {};
__export(uuid_exports, {
  extractTimestampFromUUIDv7: () => extractTimestampFromUUIDv7,
  generateId: () => generateId,
  generateShortId: () => generateShortId,
  generateUuidV7: () => generateUuidV7,
  isValidUUID: () => isValidUUID,
  isValidUUIDv7: () => isValidUUIDv7
});
module.exports = __toCommonJS(uuid_exports);
var import_crypto = require("crypto");
const BYTE_TO_HEX = new Array(256);
for (let i = 0; i < 256; i++) {
  BYTE_TO_HEX[i] = i.toString(16).padStart(2, "0");
}
const POOL_SIZE = 4096;
const pool = new Uint8Array(POOL_SIZE);
let poolOffset = POOL_SIZE;
function refillPool() {
  (0, import_crypto.randomFillSync)(pool);
  poolOffset = 0;
}
let lastTimestamp = -1;
let sequenceCounter = 0;
function generateId() {
  if (poolOffset > POOL_SIZE - 10) {
    refillPool();
  }
  let now = Date.now();
  if (now > lastTimestamp) {
    lastTimestamp = now;
    const r0 = pool[poolOffset++];
    const r1 = pool[poolOffset++];
    sequenceCounter = (r0 << 8 | r1) & 4095;
  } else {
    sequenceCounter = sequenceCounter + 1 & 4095;
    if (sequenceCounter === 0) {
      lastTimestamp++;
      now = lastTimestamp;
    } else {
      now = lastTimestamp;
    }
    poolOffset += 2;
  }
  const timeHi = now / 4294967296 | 0;
  const timeLo = now >>> 0;
  const b0 = timeHi >>> 8 & 255;
  const b1 = timeHi & 255;
  const b2 = timeLo >>> 24 & 255;
  const b3 = timeLo >>> 16 & 255;
  const b4 = timeLo >>> 8 & 255;
  const b5 = timeLo & 255;
  const b6 = 112 | sequenceCounter >>> 8 & 15;
  const b7 = sequenceCounter & 255;
  const b8 = 128 | pool[poolOffset++] & 63;
  const b9 = pool[poolOffset++];
  const b10 = pool[poolOffset++];
  const b11 = pool[poolOffset++];
  const b12 = pool[poolOffset++];
  const b13 = pool[poolOffset++];
  const b14 = pool[poolOffset++];
  const b15 = pool[poolOffset++];
  return BYTE_TO_HEX[b0] + BYTE_TO_HEX[b1] + BYTE_TO_HEX[b2] + BYTE_TO_HEX[b3] + "-" + BYTE_TO_HEX[b4] + BYTE_TO_HEX[b5] + "-" + BYTE_TO_HEX[b6] + BYTE_TO_HEX[b7] + "-" + BYTE_TO_HEX[b8] + BYTE_TO_HEX[b9] + "-" + BYTE_TO_HEX[b10] + BYTE_TO_HEX[b11] + BYTE_TO_HEX[b12] + BYTE_TO_HEX[b13] + BYTE_TO_HEX[b14] + BYTE_TO_HEX[b15];
}
const generateUuidV7 = generateId;
function generateShortId() {
  if (poolOffset > POOL_SIZE - 8) {
    refillPool();
  }
  return BYTE_TO_HEX[pool[poolOffset++]] + BYTE_TO_HEX[pool[poolOffset++]] + BYTE_TO_HEX[pool[poolOffset++]] + BYTE_TO_HEX[pool[poolOffset++]] + BYTE_TO_HEX[pool[poolOffset++]] + BYTE_TO_HEX[pool[poolOffset++]] + BYTE_TO_HEX[pool[poolOffset++]] + BYTE_TO_HEX[pool[poolOffset++]];
}
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function isValidUUID(value) {
  return typeof value === "string" && value.length === 36 && UUID_REGEX.test(value);
}
function isValidUUIDv7(value) {
  return typeof value === "string" && value.length === 36 && /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
function extractTimestampFromUUIDv7(uuid) {
  if (!isValidUUIDv7(uuid)) return null;
  const clean = uuid.replace(/-/g, "");
  return parseInt(clean.slice(0, 12), 16);
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  extractTimestampFromUUIDv7,
  generateId,
  generateShortId,
  generateUuidV7,
  isValidUUID,
  isValidUUIDv7
});
