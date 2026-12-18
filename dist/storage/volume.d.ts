export declare class VolumeWriter {
    private readonly root;
    readonly directory: string;
    private timer?;
    private stopped;
    private busy;
    constructor(root: string);
    start(): void;
    /** A frozen execution environment may resume after another writer adopted its files. */
    resume(): Promise<void>;
    release(): Promise<void>;
    /** Atomically take abandoned generations. A failed move leaves a recoverable slot. */
    collect(deadline: number): Promise<Set<string>>;
}
