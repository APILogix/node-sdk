/** Visit hierarchy iteratively; attribute depth limits must not amputate spans. */
export function mapSpanTree(root, map) {
    if (!root || typeof root !== 'object')
        return root;
    const rootChildren = root.children;
    if (!Array.isArray(rootChildren) || rootChildren.length === 0) {
        const mapped = map(root);
        mapped.children = [];
        return mapped;
    }
    const seen = new WeakSet();
    const result = [];
    const pending = [{ node: root, target: result }];
    let count = 0;
    let scheduled = 1;
    while (pending.length) {
        const { node, target } = pending.pop();
        if (!node || typeof node !== 'object' || seen.has(node) || ++count > 10_000)
            continue;
        seen.add(node);
        const children = node.children;
        const mapped = map(node);
        const output = [];
        mapped.children = output;
        target.push(mapped);
        if (Array.isArray(children)) {
            // Bound scheduling as well as traversal for hostile inputs.
            const limit = Math.min(children.length, 10_000 - scheduled);
            scheduled += limit;
            for (let i = limit - 1; i >= 0; i--) {
                pending.push({ node: children[i], target: output });
            }
        }
    }
    return result[0];
}
