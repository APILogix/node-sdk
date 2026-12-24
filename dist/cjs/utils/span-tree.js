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
var span_tree_exports = {};
__export(span_tree_exports, {
  mapSpanTree: () => mapSpanTree
});
module.exports = __toCommonJS(span_tree_exports);
function mapSpanTree(root, map) {
  if (!root || typeof root !== "object") return root;
  const rootChildren = root.children;
  if (!Array.isArray(rootChildren) || rootChildren.length === 0) {
    const mapped = map(root);
    mapped.children = [];
    return mapped;
  }
  const seen = /* @__PURE__ */ new WeakSet();
  const result = [];
  const pending = [{ node: root, target: result }];
  let count = 0;
  let scheduled = 1;
  while (pending.length) {
    const { node, target } = pending.pop();
    if (!node || typeof node !== "object" || seen.has(node) || ++count > 1e4) continue;
    seen.add(node);
    const children = node.children;
    const mapped = map(node);
    const output = [];
    mapped.children = output;
    target.push(mapped);
    if (Array.isArray(children)) {
      const limit = Math.min(children.length, 1e4 - scheduled);
      scheduled += limit;
      for (let i = limit - 1; i >= 0; i--) {
        pending.push({ node: children[i], target: output });
      }
    }
  }
  return result[0];
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  mapSpanTree
});
