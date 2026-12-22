/** Visit hierarchy iteratively; attribute depth limits must not amputate spans. */
export declare function mapSpanTree<T>(root: T, map: (node: T) => T): T;
