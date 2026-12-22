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
var ring_buffer_exports = {};
__export(ring_buffer_exports, {
  RingBuffer: () => RingBuffer
});
module.exports = __toCommonJS(ring_buffer_exports);
class RingBuffer {
  buffer;
  capacity;
  head = 0;
  count = 0;
  constructor(capacity) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new RangeError(`RingBuffer capacity must be a positive integer, got ${capacity}`);
    }
    this.capacity = capacity;
    this.buffer = new Array(capacity).fill(void 0);
  }
  /** Push an item. If at capacity, the oldest item is evicted. */
  push(item) {
    const index = (this.head + this.count) % this.capacity;
    if (this.count === this.capacity) {
      this.buffer[this.head] = item;
      this.head = (this.head + 1) % this.capacity;
    } else {
      this.buffer[index] = item;
      this.count += 1;
    }
  }
  /** Returns all items in insertion order (oldest first). */
  toArray() {
    const result = [];
    for (let i = 0; i < this.count; i++) {
      const index = (this.head + i) % this.capacity;
      result.push(this.buffer[index]);
    }
    return result;
  }
  /** Number of items currently in the buffer. */
  get size() {
    return this.count;
  }
  /** Maximum capacity of the buffer. */
  get maxSize() {
    return this.capacity;
  }
  /** Clear all items from the buffer. */
  clear() {
    this.buffer.fill(void 0);
    this.head = 0;
    this.count = 0;
  }
  /** Returns the most recently pushed item, or undefined if empty. */
  peek() {
    if (this.count === 0) return void 0;
    const index = (this.head + this.count - 1) % this.capacity;
    return this.buffer[index];
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  RingBuffer
});
