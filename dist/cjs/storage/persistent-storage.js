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
var persistent_storage_exports = {};
__export(persistent_storage_exports, {
  PersistentStorage: () => PersistentStorage,
  persistentStorage: () => persistentStorage
});
module.exports = __toCommonJS(persistent_storage_exports);
var import_fs = require("fs");
var import_promises = require("fs/promises");
var import_readline = require("readline");
var import_path = require("path");
var import_os = require("os");
var import_crypto = require("crypto");
var import_logger = require("../utils/logger.js");
var import_time = require("../utils/time.js");
const DEFAULT_MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024;
const DEFAULT_MAX_EVENTS = 1e4;
const DEFAULT_EVENT_TTL_MS = 24 * 60 * 60 * 1e3;
const FLUSH_DEBOUNCE_MS = 1e3;
const FLUSH_STRINGIFY_CHUNK_SIZE = 200;
const DEFAULT_IO_TIMEOUT_MS = 5e3;
const MAX_BACKUP_FILES = 3;
class PersistentStorage {
  directoryPath = "";
  filePrefix = "lynktrace-events";
  dataFile = "";
  enabled = true;
  maxFileSizeBytes = DEFAULT_MAX_FILE_SIZE_BYTES;
  maxEvents = DEFAULT_MAX_EVENTS;
  eventTtlMs = DEFAULT_EVENT_TTL_MS;
  ioTimeoutMs = DEFAULT_IO_TIMEOUT_MS;
  buffer = [];
  bufferHead = 0;
  flushTimer = null;
  eventCount = 0;
  initialized = false;
  writeErrors = 0;
  totalPersisted = 0;
  totalReplayed = 0;
  totalExpired = 0;
  /** Events removed from disk after backend acknowledgement (successful send). */
  totalDiscarded = 0;
  /** Number of replay() calls completed (one per init). */
  replayCount = 0;
  /** Epoch ms of the most recent replay() completion. */
  lastReplayAt = 0;
  writeChain = Promise.resolve();
  persistedIds = /* @__PURE__ */ new Set();
  customDirectoryConfigured = false;
  /** Tracks the whole flush operation, including chunked serialization before disk enqueue. */
  flushChain = Promise.resolve();
  readOnlyWarned = false;
  get bufferLength() {
    return this.buffer.length - this.bufferHead;
  }
  bufferSnapshot() {
    return this.buffer.slice(this.bufferHead);
  }
  detachBuffer() {
    const events = this.bufferHead === 0 ? this.buffer : this.bufferSnapshot();
    this.clearBuffer();
    return events;
  }
  clearBuffer() {
    this.buffer = [];
    this.bufferHead = 0;
  }
  removeBufferFront(count) {
    this.bufferHead += Math.min(Math.max(0, Math.floor(count)), this.bufferLength);
    if (this.bufferHead >= this.buffer.length) {
      this.clearBuffer();
    } else if (this.bufferHead >= 1024 && this.bufferHead * 2 >= this.buffer.length) {
      this.buffer = this.buffer.slice(this.bufferHead);
      this.bufferHead = 0;
    }
  }
  prependBuffer(events) {
    if (events.length === 0) return;
    this.buffer = [...events, ...this.bufferSnapshot()];
    this.bufferHead = 0;
  }
  configure(options = {}) {
    if (options.enabled !== void 0) {
      this.enabled = options.enabled;
    }
    if (options.directory) {
      this.directoryPath = options.directory;
      this.customDirectoryConfigured = true;
    } else {
      this.directoryPath = this.resolveDefaultDirectory();
      this.customDirectoryConfigured = false;
    }
    this.maxFileSizeBytes = options.maxFileSizeBytes ?? DEFAULT_MAX_FILE_SIZE_BYTES;
    this.maxEvents = options.maxEvents ?? DEFAULT_MAX_EVENTS;
    this.eventTtlMs = options.eventTtlMs ?? DEFAULT_EVENT_TTL_MS;
    this.ioTimeoutMs = options.ioTimeoutMs ?? DEFAULT_IO_TIMEOUT_MS;
    this.readOnlyWarned = false;
    const suffix = options.apiKeyHash ? `-${options.apiKeyHash.slice(0, 8)}` : "";
    this.filePrefix = `lynktrace-events${suffix}`;
    this.dataFile = (0, import_path.join)(this.directoryPath, `${this.filePrefix}-${process.pid}.ndjson`);
  }
  createTempFilePath() {
    const randomSuffix = Math.random().toString(36).slice(2);
    return (0, import_path.join)(this.directoryPath, `.${this.filePrefix}-${process.pid}-${Date.now()}-${randomSuffix}.tmp`);
  }
  async init() {
    if (this.initialized) return [];
    if (!this.enabled) {
      this.initialized = false;
      return [];
    }
    const logger = (0, import_logger.getLogger)();
    try {
      await withIoTimeout(this.ensureDirectory(), this.ioTimeoutMs, "persistent-storage init");
    } catch (primaryError) {
      const primaryErr = primaryError;
      const tmpFallbackDir = (0, import_path.join)((0, import_os.tmpdir)(), "telemetry-sdk", "events");
      if (!this.customDirectoryConfigured && this.directoryPath !== tmpFallbackDir) {
        try {
          this.directoryPath = tmpFallbackDir;
          this.dataFile = (0, import_path.join)(this.directoryPath, `${this.filePrefix}-${process.pid}.ndjson`);
          await withIoTimeout(this.ensureDirectory(), this.ioTimeoutMs, "persistent-storage tmp-fallback");
          if (!this.readOnlyWarned) {
            this.readOnlyWarned = true;
            logger.warn("Persistent storage: primary directory is not writable; falling back to /tmp", {
              primaryError: primaryErr?.code ?? primaryErr?.message,
              fallbackDirectory: tmpFallbackDir
            });
          }
        } catch (fallbackError) {
          this.initialized = false;
          if (!this.readOnlyWarned) {
            this.readOnlyWarned = true;
            logger.warn("Persistent storage: filesystem is read-only (EROFS/EACCES/EPERM); degrading gracefully to memory-only spool", {
              directory: this.directoryPath,
              primaryCode: primaryErr?.code,
              fallbackCode: fallbackError?.code
            });
          }
          return [];
        }
      } else {
        this.initialized = false;
        if (!this.readOnlyWarned) {
          this.readOnlyWarned = true;
          logger.warn("Persistent storage: filesystem is read-only (EROFS/EACCES/EPERM); degrading gracefully to memory-only spool", {
            directory: this.directoryPath,
            code: primaryErr?.code
          });
        }
        return [];
      }
    }
    this.initialized = true;
    const replayController = new AbortController();
    const replayTimeoutMs = this.ioTimeoutMs * 2;
    const replayed = await withIoTimeout(
      this.replay(Date.now() + replayTimeoutMs, replayController.signal),
      replayTimeoutMs,
      "persistent-storage replay",
      () => replayController.abort()
    ).catch(() => []);
    this.totalReplayed = replayed.length;
    logger.info("Persistent storage initialized", {
      directory: this.directoryPath,
      replayedEvents: replayed.length,
      maxEvents: this.maxEvents,
      ttlHours: this.eventTtlMs / (60 * 60 * 1e3)
    });
    return replayed;
  }
  /**
   * Queue an event for persistence. Events are batched and flushed periodically.
   *
   * Callers can invoke this freely from any code path; it returns silently if
   * storage was never initialized, is disabled, or has already been shut down.
   */
  persist(event) {
    if (!this.initialized || !this.enabled) return;
    if (this.bufferLength >= this.maxEvents) {
      this.removeBufferFront(1);
    }
    this.buffer.push(event);
    if (this.bufferLength >= FLUSH_STRINGIFY_CHUNK_SIZE) {
      void this.flush();
    } else {
      this.scheduleFlush();
    }
  }
  /**
   * Whether persistent storage has been initialized and has not been shut
   * down or disabled. Callers (typically the transport layer) check this before
   * persisting on send failure so they can degrade gracefully when
   * persistence is unavailable (e.g., the SDK is being shut down or serverless).
   */
  get isInitialized() {
    return this.initialized && this.enabled;
  }
  /** The configured or resolved directory path where events are persisted. */
  get directory() {
    return this.directoryPath;
  }
  /** The path to the active events NDJSON data file. */
  get dataFilePath() {
    return this.dataFile;
  }
  /**
   * Persist a whole batch of events in one call.
   *
   * Equivalent to calling `persist(event)` for every event but avoids N
   * separate buffer pushes plus N separate `scheduleFlush` calls. Used by
   * the transport layer when an entire batch fails to send and must be
   * durably retained for replay.
   */
  persistBatch(events) {
    if (!this.initialized || !this.enabled || events.length === 0) return;
    const toAdd = events.length > this.maxEvents ? events.slice(-this.maxEvents) : events;
    const overflow = this.bufferLength + toAdd.length - this.maxEvents;
    if (overflow > 0) {
      this.removeBufferFront(overflow);
    }
    for (const event of toAdd) {
      this.buffer.push(event);
    }
    if (this.bufferLength >= FLUSH_STRINGIFY_CHUNK_SIZE) {
      void this.flush();
    } else {
      this.scheduleFlush();
    }
  }
  /**
   * Synchronous flush for crash paths (SIGKILL, uncaughtException).
   * Appends all buffered and extra events directly to disk using appendFileSync.
   */
  flushSync(extraEvents) {
    if (!this.initialized || !this.enabled) return;
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    const toFlush = [...this.bufferSnapshot(), ...extraEvents ?? []];
    this.clearBuffer();
    if (toFlush.length === 0) return;
    try {
      const entries = [];
      const now = (0, import_time.epochMs)();
      for (const event of toFlush) {
        entries.push(JSON.stringify({ event, persistedAt: now }));
      }
      const content = entries.join("\n") + "\n";
      (0, import_fs.appendFileSync)(this.dataFile, content, { encoding: "utf8", mode: 384 });
      this.totalPersisted += toFlush.length;
      this.eventCount += toFlush.length;
      for (const event of toFlush) {
        if (event.eventId) this.persistedIds.add(event.eventId);
      }
    } catch {
    }
  }
  /**
   * Force-flush all buffered events to disk immediately.
   */
  async flush() {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    const operation = this.flushChain.then(() => this.flushBuffer());
    this.flushChain = operation.catch(() => {
    });
    await operation;
  }
  async flushBuffer() {
    if (this.bufferLength === 0) return;
    const toFlush = this.detachBuffer();
    const logger = (0, import_logger.getLogger)();
    const entries = [];
    let processed = 0;
    for (const event of toFlush) {
      const entry = {
        event,
        persistedAt: (0, import_time.epochMs)()
      };
      entries.push(JSON.stringify(entry));
      processed++;
      if (processed % FLUSH_STRINGIFY_CHUNK_SIZE === 0) {
        await new Promise((resolve) => setImmediate(resolve));
      }
    }
    try {
      const content = entries.join("\n") + "\n";
      await this.enqueueWrite(async () => {
        if (this.eventCount + toFlush.length > this.maxEvents) {
          await this.rotate();
        } else {
          await this.checkAndRotate();
        }
        await (0, import_promises.appendFile)(this.dataFile, content, { encoding: "utf8", mode: 384 });
        this.eventCount += toFlush.length;
      });
      this.totalPersisted += toFlush.length;
      for (const event of toFlush) {
        if (event.eventId) {
          this.persistedIds.add(event.eventId);
        }
      }
      if (this.persistedIds.size > this.maxEvents * 2) {
        const excess = this.persistedIds.size - this.maxEvents * 2;
        let evicted = 0;
        for (const id of this.persistedIds.keys()) {
          this.persistedIds.delete(id);
          evicted++;
          if (evicted >= excess) break;
        }
      }
    } catch (error) {
      this.writeErrors++;
      const code = error?.code;
      if (code === "EROFS" || code === "ENOSPC" || code === "EACCES" || code === "EPERM" || code === "EISDIR" || this.writeErrors >= 10) {
        logger.warn("Persistent storage disabled due to non-recoverable write error; releasing buffer", {
          code,
          writeErrors: this.writeErrors
        });
        this.initialized = false;
        this.clearBuffer();
        this.persistedIds.clear();
        return;
      }
      const available = Math.max(0, this.maxEvents - this.bufferLength);
      if (available > 0) {
        this.prependBuffer(toFlush.slice(toFlush.length - available));
      }
      logger.warn("Persistent storage: write failed", {
        error,
        writeErrors: this.writeErrors,
        bufferedEvents: this.bufferLength
      });
    }
  }
  /**
   * Remove events that were successfully delivered.
   *
   * This is the ACK side of the persistence lifecycle. Called by the
   * transport layer ONLY after the backend returns 2xx for a batch.
   * Any events with matching `eventId` are stripped from both the
   * in-memory buffer and the on-disk NDJSON file so they cannot be
   * replayed on the next process start.
   *
   * The implementation reads, filters, and rewrites the data file
   * atomically (tmp file + rename). For very high event rates this is
   * O(N) per call, which is acceptable for batch ACKs (one call per
   * batch of ~100-500 events) but would be a problem if called per
   * event. The transport layer batches discards naturally.
   */
  async discard(events) {
    if (events.length === 0) return;
    const deliveredIds = new Set(
      events.map((event) => event.eventId).filter((eventId) => typeof eventId === "string" && eventId.length > 0)
    );
    if (deliveredIds.size === 0) return;
    const beforeBuffer = this.bufferLength;
    this.buffer = this.bufferSnapshot().filter((event) => !deliveredIds.has(event.eventId ?? ""));
    this.bufferHead = 0;
    const removedFromBuffer = beforeBuffer - this.bufferLength;
    let hasPersistedDelivered = false;
    for (const id of deliveredIds) {
      if (this.persistedIds.has(id)) {
        hasPersistedDelivered = true;
        break;
      }
    }
    if (!hasPersistedDelivered) {
      this.totalDiscarded += removedFromBuffer;
      return;
    }
    try {
      await this.enqueueWrite(async () => {
        const files = await this.listReplayableFiles();
        let removedFromDisk = 0;
        let activeFileRetained = null;
        for (const filePath of files) {
          if (!(0, import_fs.existsSync)(filePath)) continue;
          const tempFile = this.createTempFilePath();
          let retainedCount = 0;
          let removedInFile = 0;
          try {
            const readStream = (0, import_fs.createReadStream)(filePath, { encoding: "utf8", highWaterMark: 64 * 1024 });
            const writeStream = (0, import_fs.createWriteStream)(tempFile, { encoding: "utf8", mode: 384 });
            const rl = (0, import_readline.createInterface)({ input: readStream, crlfDelay: Infinity });
            let lineCounter = 0;
            for await (const line of rl) {
              const trimmed = line.trim();
              if (trimmed.length === 0) continue;
              let eventId;
              try {
                const entry = JSON.parse(trimmed);
                eventId = entry.event?.eventId;
              } catch {
                continue;
              }
              if (eventId && deliveredIds.has(eventId)) {
                removedInFile++;
              } else {
                writeStream.write(trimmed + "\n");
                retainedCount++;
              }
              if (++lineCounter % 250 === 0) await new Promise((resolve) => setImmediate(resolve));
            }
            await new Promise((resolve, reject) => {
              writeStream.once("error", reject);
              writeStream.end(resolve);
            });
            if (removedInFile > 0) {
              if (retainedCount === 0) {
                await (0, import_promises.unlink)(filePath).catch(() => {
                });
                await (0, import_promises.unlink)(tempFile).catch(() => {
                });
              } else {
                await safeAtomicRename(tempFile, filePath);
              }
              removedFromDisk += removedInFile;
            } else {
              await (0, import_promises.unlink)(tempFile).catch(() => {
              });
            }
            if (filePath === this.dataFile) activeFileRetained = retainedCount;
          } catch (streamErr) {
            await (0, import_promises.unlink)(tempFile).catch(() => {
            });
            throw streamErr;
          }
        }
        for (const id of deliveredIds) this.persistedIds.delete(id);
        if (activeFileRetained !== null) this.eventCount = activeFileRetained + this.bufferLength;
        else if (!(0, import_fs.existsSync)(this.dataFile)) this.eventCount = this.bufferLength;
        this.totalDiscarded += removedFromBuffer + removedFromDisk;
        if (this.persistedIds.size === 0) {
          this.persistedIds.clear();
        }
      });
    } catch (error) {
      (0, import_logger.getLogger)().warn("Persistent storage: discard failed", { error });
    }
  }
  /** List queue segments owned by this key, excluding live sibling writers. */
  async listReplayableFiles() {
    const names = await (0, import_promises.readdir)(this.directoryPath).catch(() => []);
    const legacyPrefix = `pulse-events${this.filePrefix.startsWith("lynktrace-events") ? this.filePrefix.slice("lynktrace-events".length) : ""}`;
    const filePattern = new RegExp(`^(?:${this.filePrefix}|${legacyPrefix})(?:-(\\d+))?\\.ndjson(?:\\.(\\d+)\\.bak)?$`);
    const files = [];
    for (const name of names) {
      const match = filePattern.exec(name);
      if (!match) continue;
      const pidText = match[1];
      if (pidText !== void 0) {
        const pid = Number.parseInt(pidText, 10);
        if (pid !== process.pid && isPidAlive(pid)) continue;
      }
      files.push((0, import_path.join)(this.directoryPath, name));
    }
    return files;
  }
  async restoreClaim(claimPath, originalPath) {
    if ((0, import_fs.existsSync)(originalPath)) {
      const contents = await (0, import_promises.readFile)(claimPath);
      await (0, import_promises.appendFile)(originalPath, contents);
      await (0, import_promises.unlink)(claimPath);
      return;
    }
    try {
      await safeAtomicRename(claimPath, originalPath);
    } catch (error) {
      if (!(0, import_fs.existsSync)(originalPath)) throw error;
      const contents = await (0, import_promises.readFile)(claimPath);
      await (0, import_promises.appendFile)(originalPath, contents);
      await (0, import_promises.unlink)(claimPath);
    }
  }
  async recoverOrphanedClaims(entries) {
    const legacyPrefix = `pulse-events${this.filePrefix.startsWith("lynktrace-events") ? this.filePrefix.slice("lynktrace-events".length) : ""}`;
    const claimPattern = /^\.(.+\.ndjson(?:\.\d+\.bak)?)\.claim-(\d+)-\d+-[a-z0-9]+\.tmp$/i;
    for (const name of entries) {
      const match = claimPattern.exec(name);
      if (!match || !match[1] || !match[2]) continue;
      const originalName = match[1];
      if (!originalName.startsWith(this.filePrefix) && !originalName.startsWith(legacyPrefix)) continue;
      const ownerPid = Number.parseInt(match[2], 10);
      if (ownerPid === process.pid || isPidAlive(ownerPid)) continue;
      const claimPath = (0, import_path.join)(this.directoryPath, name);
      const originalPath = (0, import_path.join)(this.directoryPath, originalName);
      try {
        await this.restoreClaim(claimPath, originalPath);
      } catch {
      }
    }
  }
  /**
   * Replay persisted events from disk.
   * Returns events that are still valid (within TTL).
   *
   * Multi-process / cluster safe:
   * 1. Inspects the directory for files belonging to this prefix (or legacy pulse-events).
   * 2. Replays legacy file (pulse-events.ndjson / pulse-events-<hash>.ndjson) if present.
   * 3. Replays files from dead processes (PIDs that are no longer alive).
   * 4. Exclusively claims candidate files via atomic rename before reading to
   *    prevent multiple workers from racing or duplicating replay batches.
   */
  async replay(deadlineMs, signal) {
    const logger = (0, import_logger.getLogger)();
    const now = (0, import_time.epochMs)();
    const validEvents = [];
    let totalLines = 0;
    if (!(0, import_fs.existsSync)(this.directoryPath)) {
      return [];
    }
    try {
      let dirEntries = await (0, import_promises.readdir)(this.directoryPath).catch(() => []);
      await this.recoverOrphanedClaims(dirEntries);
      dirEntries = await (0, import_promises.readdir)(this.directoryPath).catch(() => []);
      const prefix = this.filePrefix;
      const legacyPrefix = `pulse-events${this.filePrefix.startsWith("lynktrace-events") ? this.filePrefix.slice("lynktrace-events".length) : ""}`;
      const candidateList = [];
      const filePattern = new RegExp(`^(?:${prefix}|${legacyPrefix})(?:-(\\d+))?\\.ndjson(?:\\.(\\d+)\\.bak)?$`);
      for (const entry of dirEntries) {
        if (entry.startsWith(".")) continue;
        const match = entry.match(filePattern);
        if (!match) continue;
        const pidStr = match[1];
        const bakTimestampStr = match[2];
        if (pidStr !== void 0) {
          const filePid = parseInt(pidStr, 10);
          if (filePid !== process.pid && isPidAlive(filePid)) {
            continue;
          }
        }
        const orderTimestamp = bakTimestampStr !== void 0 ? parseInt(bakTimestampStr, 10) : Number.MAX_SAFE_INTEGER;
        candidateList.push({ name: entry, orderTimestamp });
      }
      candidateList.sort((a, b) => a.orderTimestamp - b.orderTimestamp);
      const candidateFiles = candidateList.map((c) => c.name);
      for (const fileName of candidateFiles) {
        if (signal?.aborted || deadlineMs !== void 0 && Date.now() >= deadlineMs) {
          logger.debug("Persistent storage: replay deadline reached, remaining files deferred to next startup");
          break;
        }
        const fullPath = (0, import_path.join)(this.directoryPath, fileName);
        const randomToken = Math.random().toString(36).slice(2);
        const claimPath = (0, import_path.join)(this.directoryPath, `.${fileName}.claim-${process.pid}-${Date.now()}-${randomToken}.tmp`);
        let claimed = false;
        try {
          await (0, import_promises.rename)(fullPath, claimPath);
          claimed = true;
        } catch {
          continue;
        }
        if (!claimed) continue;
        let completedFile = false;
        const firstEventIndex = validEvents.length;
        try {
          const readStream = (0, import_fs.createReadStream)(claimPath, { encoding: "utf8", highWaterMark: 64 * 1024 });
          const rl = (0, import_readline.createInterface)({ input: readStream, crlfDelay: Infinity });
          let lineCounter = 0;
          for await (const line of rl) {
            if (signal?.aborted || deadlineMs !== void 0 && Date.now() >= deadlineMs) {
              rl.close();
              readStream.destroy();
              throw new Error("Persistent storage replay aborted at deadline");
            }
            const trimmed = line.trim();
            if (trimmed.length === 0) continue;
            totalLines++;
            try {
              const entry = JSON.parse(trimmed);
              if (now - entry.persistedAt > this.eventTtlMs) {
                this.totalExpired++;
                continue;
              }
              validEvents.push(entry.event);
            } catch {
              continue;
            }
            lineCounter++;
            if (lineCounter % 250 === 0) {
              await new Promise((resolve) => setImmediate(resolve));
            }
          }
          completedFile = true;
        } finally {
          if (completedFile) {
            if (validEvents.length > firstEventIndex) {
              await this.restoreClaim(claimPath, fullPath);
              for (const event of validEvents.slice(firstEventIndex)) {
                if (event.eventId) this.persistedIds.add(event.eventId);
              }
            } else {
              await (0, import_promises.unlink)(claimPath).catch(() => {
              });
            }
          } else {
            await this.restoreClaim(claimPath, fullPath).catch(() => {
            });
          }
        }
      }
      this.replayCount++;
      this.lastReplayAt = (0, import_time.epochMs)();
      logger.info("Persistent storage: replay complete", {
        totalLines,
        validEvents: validEvents.length,
        expiredEvents: this.totalExpired,
        replayCount: this.replayCount,
        note: validEvents.length > 0 ? "Replayed events were undelivered at last shutdown \u2014 backend MUST dedupe by eventId" : "No undelivered events to replay"
      });
      return validEvents;
    } catch (error) {
      logger.warn("Persistent storage: replay failed", { error });
      return [];
    }
  }
  /**
   * Get storage statistics for operational dashboards / health endpoints.
   *
   * The `totalDiscarded` and `replayCount` counters are the key signals for
   * verifying the persistence lifecycle is working as designed:
   *
   *   - `totalDiscarded > 0` confirms the transport is ACKing successful
   *     batches — events ARE being removed from disk after delivery.
   *   - `replayCount` is the number of process restarts that found
   *     undelivered events (i.e. previous shutdowns that lost in-flight
   *     work). High values suggest unstable transport or aggressive process
   *     termination.
   */
  getStats() {
    let fileSizeBytes = 0;
    try {
      if ((0, import_fs.existsSync)(this.dataFile)) {
        fileSizeBytes = (0, import_fs.statSync)(this.dataFile).size;
      }
    } catch {
    }
    return {
      initialized: this.initialized,
      eventCount: this.eventCount,
      bufferedEvents: this.bufferLength,
      totalPersisted: this.totalPersisted,
      totalReplayed: this.totalReplayed,
      totalExpired: this.totalExpired,
      totalDiscarded: this.totalDiscarded,
      replayCount: this.replayCount,
      lastReplayAt: this.lastReplayAt,
      writeErrors: this.writeErrors,
      fileSizeBytes
    };
  }
  /**
   * Clear all persisted data.
   */
  clear() {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.clearBuffer();
    this.eventCount = 0;
    this.persistedIds.clear();
    try {
      if ((0, import_fs.existsSync)(this.dataFile)) {
        (0, import_fs.unlinkSync)(this.dataFile);
      }
      if ((0, import_fs.existsSync)(this.directoryPath)) {
        const files = (0, import_fs.readdirSync)(this.directoryPath);
        for (const f of files) {
          if (f.startsWith(this.filePrefix) || f.startsWith(`.${this.filePrefix}`)) {
            try {
              (0, import_fs.unlinkSync)((0, import_path.join)(this.directoryPath, f));
            } catch {
            }
          }
        }
      }
    } catch {
    }
  }
  /**
   * Shut down persistent storage.
   *
   * Sequence:
   *   1. Mark storage as not-initialized FIRST so concurrent persist()
   *      calls bail out and don't push events into a buffer that's about
   *      to be drained. This guarantees the final flush is monotonic.
   *   2. Cancel any debounced flush timer (we perform a final flush below).
   *   3. Flush the in-memory buffer.
   *   4. Await the serial write chain so every file write that was started
   *      before shutdown completes before the process exits. Without this
   *      step, an in-flight rename() can be interrupted mid-write and the
   *      data file is corrupted on the next replay.
   *   5. Re-arm the write chain so a subsequent init() does not chain new
   *      writes onto an old (possibly rejected) chain.
   */
  async shutdown() {
    this.initialized = false;
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    try {
      await this.flush();
    } catch (err) {
      (0, import_logger.getLogger)().warn("Persistent storage: final flush failed during shutdown", { error: err });
    }
    try {
      await this.flushChain;
      await this.writeChain;
    } catch (err) {
      (0, import_logger.getLogger)().warn("Persistent storage: write chain drain failed during shutdown", { error: err });
    }
    this.writeChain = Promise.resolve();
    this.flushChain = Promise.resolve();
  }
  // ─── Internal ─────────────────────────────────────────────────────────
  scheduleFlush() {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flush().catch((error) => {
        (0, import_logger.getLogger)().warn("Persistent storage: scheduled flush failed", { error });
      });
      this.flushTimer = null;
    }, FLUSH_DEBOUNCE_MS);
    if (this.flushTimer) {
      this.flushTimer.unref();
    }
  }
  async ensureDirectory() {
    if (!(0, import_fs.existsSync)(this.directoryPath)) {
      await (0, import_promises.mkdir)(this.directoryPath, { recursive: true, mode: 448 });
    }
    const probeFile = (0, import_path.join)(this.directoryPath, `.lynktrace-probe-${process.pid}-${Date.now()}.tmp`);
    await (0, import_promises.writeFile)(probeFile, "", { encoding: "utf8" });
    await (0, import_promises.unlink)(probeFile).catch(() => {
    });
  }
  async checkAndRotate() {
    try {
      if (this.eventCount >= this.maxEvents) {
        await this.rotate();
        return;
      }
      const stats = await (0, import_promises.stat)(this.dataFile);
      if (stats.size >= this.maxFileSizeBytes) {
        await this.rotate();
      }
    } catch {
    }
  }
  async rotate() {
    const logger = (0, import_logger.getLogger)();
    try {
      if ((0, import_fs.existsSync)(this.dataFile)) {
        const rotatedFile = `${this.dataFile}.${Date.now()}.bak`;
        await safeAtomicRename(this.dataFile, rotatedFile);
        logger.debug("Persistent storage: file rotated", { oldFile: rotatedFile });
        const entries = await (0, import_promises.readdir)(this.directoryPath).catch(() => []);
        const bakPattern = new RegExp(`^${this.filePrefix}(?:-\\d+)?\\.ndjson\\.(\\d+)\\.bak$`);
        const bakFiles = [];
        for (const f of entries) {
          const m = f.match(bakPattern);
          if (m && m[1]) {
            bakFiles.push({ name: f, ts: parseInt(m[1], 10) });
          }
        }
        bakFiles.sort((a, b) => a.ts - b.ts);
        while (bakFiles.length > MAX_BACKUP_FILES) {
          const oldest = bakFiles.shift();
          await (0, import_promises.unlink)((0, import_path.join)(this.directoryPath, oldest.name)).catch(() => {
          });
        }
      }
    } catch (error) {
      logger.warn("Persistent storage: rotation failed", { error });
    }
    this.eventCount = 0;
  }
  async rewriteFile(events) {
    try {
      await this.rewriteEntries(events.map((event) => ({ event, persistedAt: (0, import_time.epochMs)() })));
    } catch (error) {
      (0, import_logger.getLogger)().warn("Persistent storage: rewrite failed", { error });
    }
  }
  async rewriteEntries(entriesToWrite) {
    const content = entriesToWrite.length > 0 ? entriesToWrite.map((entry) => JSON.stringify(entry)).join("\n") + "\n" : "";
    await this.enqueueWrite(async () => {
      if (content.length === 0) {
        await (0, import_promises.unlink)(this.dataFile).catch((error) => {
          if (error.code !== "ENOENT") throw error;
        });
        return;
      }
      const tempFile = this.createTempFilePath();
      try {
        await (0, import_promises.writeFile)(tempFile, content, { encoding: "utf8", mode: 384 });
        await safeAtomicRename(tempFile, this.dataFile);
      } finally {
        await (0, import_promises.unlink)(tempFile).catch(() => {
        });
      }
    });
  }
  enqueueWrite(operation) {
    const timed = () => withIoTimeout(operation(), this.ioTimeoutMs, "persistent-storage write");
    this.writeChain = this.writeChain.then(timed, timed);
    return this.writeChain;
  }
  resolveDefaultDirectory() {
    const appName = "telemetry-sdk";
    const platform = process.platform;
    const fallbackDir = (0, import_path.join)((0, import_os.tmpdir)(), appName, "events");
    if (this.isServerlessEnvironment()) {
      return fallbackDir;
    }
    if (platform === "win32") {
      const localAppData = process.env.LOCALAPPDATA;
      if (localAppData) {
        return (0, import_path.join)(localAppData, appName, "events");
      }
      return fallbackDir;
    }
    if (platform === "darwin") {
      const home2 = process.env.HOME;
      if (home2) {
        return (0, import_path.join)(home2, "Library", "Caches", appName, "events");
      }
      return fallbackDir;
    }
    const xdgCache = process.env.XDG_CACHE_HOME;
    const home = process.env.HOME;
    if (xdgCache) {
      return (0, import_path.join)(xdgCache, appName, "events");
    }
    if (home && home !== "/var/task" && home !== "/root") {
      return (0, import_path.join)(home, ".cache", appName, "events");
    }
    return fallbackDir;
  }
  isServerlessEnvironment() {
    return Boolean(
      process.env.AWS_LAMBDA_FUNCTION_NAME || process.env.K_SERVICE || process.env.FUNCTIONS_WORKER_RUNTIME || process.env.VERCEL || process.env.NOW_REGION
    );
  }
}
const persistentStorage = new PersistentStorage();
function withIoTimeout(promise, timeoutMs, label, onTimeout) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      onTimeout?.();
      reject(new Error(`${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}
async function safeAtomicRename(source, target) {
  const isWindows = process.platform === "win32";
  const maxAttempts = isWindows ? 5 : 2;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      await (0, import_promises.rename)(source, target);
      return;
    } catch (err) {
      const code = err.code;
      if (code === "EPERM" || code === "EBUSY" || code === "EACCES" || code === "EEXIST") {
        if (attempt < maxAttempts - 1) {
          if (isWindows && (target.endsWith(".tmp") || target.includes(".claim"))) {
            await (0, import_promises.unlink)(target).catch(() => {
            });
          }
          await new Promise((r) => setTimeout(r, (attempt + 1) * 10));
          continue;
        }
        await (0, import_promises.copyFile)(source, target);
        await (0, import_promises.unlink)(source).catch(() => {
        });
        return;
      }
      throw err;
    }
  }
}
function isPidAlive(pid) {
  if (pid <= 0 || !Number.isInteger(pid)) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM";
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  PersistentStorage,
  persistentStorage
});
