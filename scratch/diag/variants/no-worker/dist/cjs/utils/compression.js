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
var compression_exports = {};
__export(compression_exports, {
  compress: () => compress,
  compressBrotli: () => compressBrotli,
  compressGzip: () => compressGzip,
  contentEncoding: () => contentEncoding,
  getContentEncoding: () => getContentEncoding
});
module.exports = __toCommonJS(compression_exports);
var import_util = require("util");
var import_zlib = require("zlib");
const gzipAsync = (0, import_util.promisify)(import_zlib.gzip);
const brotliAsync = (0, import_util.promisify)(import_zlib.brotliCompress);
async function compressGzip(data) {
  return gzipAsync(data, { level: import_zlib.constants.Z_BEST_SPEED });
}
async function compressBrotli(data) {
  return brotliAsync(data, {
    params: {
      [import_zlib.constants.BROTLI_PARAM_QUALITY]: 1
    }
  });
}
const MIN_COMPRESSION_BYTES = 1024;
async function compress(data, algorithm) {
  let fallbackStr = "";
  if (data != null && typeof data !== "string" && !Buffer.isBuffer(data) && !(data instanceof Uint8Array)) {
    try {
      fallbackStr = String(data);
    } catch {
      fallbackStr = "";
    }
  }
  const buf = Buffer.isBuffer(data) ? data : typeof data === "string" ? Buffer.from(data, "utf8") : data instanceof Uint8Array ? Buffer.from(data.buffer, data.byteOffset, data.byteLength) : data == null ? Buffer.alloc(0) : Buffer.from(fallbackStr, "utf8");
  const originalSize = buf.length;
  if (algorithm === "none" || originalSize < MIN_COMPRESSION_BYTES) {
    return { buffer: buf, algorithm: "none", originalSize, compressedSize: originalSize };
  }
  const compressor = algorithm === "brotli" ? compressBrotli : compressGzip;
  const buffer = await compressor(buf);
  if (buffer.length >= originalSize) {
    return { buffer: buf, algorithm: "none", originalSize, compressedSize: originalSize };
  }
  return { buffer, algorithm, originalSize, compressedSize: buffer.length };
}
function contentEncoding(algorithm) {
  switch (algorithm) {
    case "gzip":
      return "gzip";
    case "brotli":
      return "br";
    case "none":
      return void 0;
  }
}
const getContentEncoding = contentEncoding;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  compress,
  compressBrotli,
  compressGzip,
  contentEncoding,
  getContentEncoding
});
