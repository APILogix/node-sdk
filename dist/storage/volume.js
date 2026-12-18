import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { mkdir, readdir, rename, rmdir, stat, utimes } from 'node:fs/promises';
// A mounted, trusted POSIX volume. PIDs are not unique across containers.
// Every generation has a new path, so even a paused writer cannot overwrite
// another generation's files after recovery.
const STALE_MS = 120_000;
const HEARTBEAT_MS = 30_000;
const slot = /^(writer|ready)-[a-f0-9-]{36}$/;
export class VolumeWriter {
    root;
    directory;
    timer;
    stopped = false;
    busy = false;
    constructor(root) {
        this.root = root;
        this.directory = join(root, 'writer-' + randomUUID());
    }
    start() {
        if (this.stopped || this.timer)
            return;
        this.timer = setInterval(() => {
            if (this.busy || this.stopped)
                return;
            this.busy = true;
            const now = new Date();
            void utimes(this.directory, now, now).catch(() => { }).finally(() => { this.busy = false; });
        }, HEARTBEAT_MS);
        this.timer.unref();
    }
    /** A frozen execution environment may resume after another writer adopted its files. */
    async resume() {
        if (this.stopped)
            throw new Error('Volume writer stopped');
        try {
            await mkdir(this.directory, { mode: 0o700 });
        }
        catch (error) {
            if (error.code !== 'EEXIST')
                throw error;
        }
    }
    async release() {
        this.stopped = true;
        if (this.timer)
            clearInterval(this.timer);
        try {
            await rmdir(this.directory);
            return;
        }
        catch { }
        await rename(this.directory, join(this.root, 'ready-' + randomUUID())).catch(() => { });
    }
    /** Atomically take abandoned generations. A failed move leaves a recoverable slot. */
    async collect(deadline) {
        const moved = new Set();
        // Revisit unacknowledged imports after a bounded replay or a full route.
        // Imported segments have 128-bit numeric names, separate from local PIDs.
        for (const name of await readdir(this.directory)) {
            if (/-\d{20,}\.ndjson$/.test(name))
                moved.add(name);
            if (moved.size >= 16)
                return moved;
        }
        const entries = await readdir(this.root, { withFileTypes: true });
        for (const entry of entries) {
            if (this.stopped || Date.now() >= deadline || moved.size >= 16)
                break;
            if (!entry.isDirectory() || !slot.test(entry.name))
                continue;
            const source = join(this.root, entry.name);
            if (source === this.directory)
                continue;
            try {
                if (entry.name.startsWith('writer-') && Date.now() - (await stat(source)).mtimeMs < STALE_MS)
                    continue;
                const claimed = join(this.root, 'writer-' + randomUUID());
                await rename(source, claimed);
                const now = new Date();
                await utimes(claimed, now, now);
                for (const file of await readdir(claimed, { withFileTypes: true })) {
                    if (this.stopped || Date.now() >= deadline || moved.size >= 16)
                        break;
                    if (!file.isFile() || !/^\.?lynktrace-events-[a-f0-9]{8}-\d+\.ndjson(?:\.\d+\.bak)?(?:\.claim-\d+-\d+-[a-z0-9]+\.tmp)?$/i.test(file.name))
                        continue;
                    const prefix = file.name.replace(/^\./, '').split('.ndjson')[0].replace(/-\d+$/, '');
                    const name = prefix + '-' + BigInt('0x' + randomUUID().replace(/-/g, '')).toString() + '.ndjson';
                    await rename(join(claimed, file.name), join(this.directory, name));
                    moved.add(name);
                }
                await rmdir(claimed).catch(() => { });
            }
            catch { /* Another reader won, or an unavailable mount will be retried. */ }
        }
        return moved;
    }
}
