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
var volume_exports = {};
__export(volume_exports, {
  VolumeWriter: () => VolumeWriter
});
module.exports = __toCommonJS(volume_exports);
var import_node_crypto = require("node:crypto");
var import_node_path = require("node:path");
var import_promises = require("node:fs/promises");
const STALE_MS = 12e4;
const HEARTBEAT_MS = 3e4;
const slot = /^(writer|ready)-[a-f0-9-]{36}$/;
class VolumeWriter {
  constructor(root) {
    this.root = root;
    this.directory = (0, import_node_path.join)(root, "writer-" + (0, import_node_crypto.randomUUID)());
  }
  root;
  directory;
  timer;
  stopped = false;
  busy = false;
  start() {
    if (this.stopped || this.timer) return;
    this.timer = setInterval(() => {
      if (this.busy || this.stopped) return;
      this.busy = true;
      const now = /* @__PURE__ */ new Date();
      void (0, import_promises.utimes)(this.directory, now, now).catch(() => {
      }).finally(() => {
        this.busy = false;
      });
    }, HEARTBEAT_MS);
    this.timer.unref();
  }
  /** A frozen execution environment may resume after another writer adopted its files. */
  async resume() {
    if (this.stopped) throw new Error("Volume writer stopped");
    try {
      await (0, import_promises.mkdir)(this.directory, { mode: 448 });
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
  async release() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    try {
      await (0, import_promises.rmdir)(this.directory);
      return;
    } catch {
    }
    await (0, import_promises.rename)(this.directory, (0, import_node_path.join)(this.root, "ready-" + (0, import_node_crypto.randomUUID)())).catch(() => {
    });
  }
  /** Atomically take abandoned generations. A failed move leaves a recoverable slot. */
  async collect(deadline) {
    const moved = /* @__PURE__ */ new Set();
    for (const name of await (0, import_promises.readdir)(this.directory)) {
      if (/-\d{20,}\.ndjson$/.test(name)) moved.add(name);
      if (moved.size >= 16) return moved;
    }
    const entries = await (0, import_promises.readdir)(this.root, { withFileTypes: true });
    for (const entry of entries) {
      if (this.stopped || Date.now() >= deadline || moved.size >= 16) break;
      if (!entry.isDirectory() || !slot.test(entry.name)) continue;
      const source = (0, import_node_path.join)(this.root, entry.name);
      if (source === this.directory) continue;
      try {
        if (entry.name.startsWith("writer-") && Date.now() - (await (0, import_promises.stat)(source)).mtimeMs < STALE_MS) continue;
        const claimed = (0, import_node_path.join)(this.root, "writer-" + (0, import_node_crypto.randomUUID)());
        await (0, import_promises.rename)(source, claimed);
        const now = /* @__PURE__ */ new Date();
        await (0, import_promises.utimes)(claimed, now, now);
        for (const file of await (0, import_promises.readdir)(claimed, { withFileTypes: true })) {
          if (this.stopped || Date.now() >= deadline || moved.size >= 16) break;
          if (!file.isFile() || !/^\.?lynktrace-events-[a-f0-9]{8}-\d+\.ndjson(?:\.\d+\.bak)?(?:\.claim-\d+-\d+-[a-z0-9]+\.tmp)?$/i.test(file.name)) continue;
          const prefix = file.name.replace(/^\./, "").split(".ndjson")[0].replace(/-\d+$/, "");
          const name = prefix + "-" + BigInt("0x" + (0, import_node_crypto.randomUUID)().replace(/-/g, "")).toString() + ".ndjson";
          await (0, import_promises.rename)((0, import_node_path.join)(claimed, file.name), (0, import_node_path.join)(this.directory, name));
          moved.add(name);
        }
        await (0, import_promises.rmdir)(claimed).catch(() => {
        });
      } catch {
      }
    }
    return moved;
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  VolumeWriter
});
