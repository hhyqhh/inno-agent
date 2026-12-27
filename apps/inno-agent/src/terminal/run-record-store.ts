import { appendFile, mkdir, open, readdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { randomUUID } from "node:crypto";
import { readJsonAsync, writeJsonAsync } from "../storage/file-store.js";
import { resolveContainedPathAsync } from "../utils/path-safety.js";
import type { RunRecord } from "../shared/terminal-types.js";
import { logger } from "../logger.js";

const RUN_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

/** Cap how much of a log file we'll slurp into memory when building a tail. */
const MAX_TAIL_BYTES = 256 * 1024;
/** Cap each run's raw `.log` file so runaway terminal output cannot fill disk. */
export const MAX_RUN_LOG_BYTES = 16 * 1024 * 1024;
/** Retain daily run directories for 14 days (matches `get()` scan window). */
export const MAX_RUN_RETENTION_DAYS = 14;

export interface RunRecordStoreOptions {
	maxLogBytes?: number;
	retentionDays?: number;
}

async function readTailBytes(path: string, maxBytes: number): Promise<string> {
	const handle = await open(path, "r");
	try {
		const { size } = await handle.stat();
		const length = Math.min(size, maxBytes);
		const buf = Buffer.alloc(length);
		const { bytesRead } = await handle.read(buf, 0, length, size - length);
		return buf.toString("utf-8", 0, bytesRead);
	} finally {
		await handle.close();
	}
}

/**
 * Strip the most common terminal control sequences so archived logs and
 * agent-context injections read as plain text. Covers:
 * - CSI sequences (ESC [ ... letter)
 * - OSC sequences (ESC ] ... BEL or ESC \)
 * - Single-char ESC controls (ESC =, ESC >, ESC (B, etc.)
 * - Bracketed paste markers leftover in stream
 */
function stripAnsi(value: string): string {
	return value
		.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
		.replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
		.replace(/\x1b[=>]/g, "")
		.replace(/\x1b\([AB012]/g, "")
		.replace(/\x1b\[200~|\x1b\[201~/g, "")
		.replace(/\r(?!\n)/g, "");
}

function utcDateKey(date = new Date()): string {
	const y = date.getUTCFullYear();
	const m = String(date.getUTCMonth() + 1).padStart(2, "0");
	const d = String(date.getUTCDate()).padStart(2, "0");
	return `${y}-${m}-${d}`;
}

export interface StartRunInput {
	sessionId: string;
	workspaceId: string;
	command: string;
	cwd: string;
	sourceFile?: string;
}

export interface FinishRunInput {
	exitCode: number | null;
	signal?: string;
}

/**
 * Persist a JSON metadata file + matching `.log` for each terminal "Run".
 *
 * Layout:
 *   <dataDir>/runs/YYYY-MM-DD/<runId>.json
 *   <dataDir>/runs/YYYY-MM-DD/<runId>.log
 *
 * Synchronous callers (`start`, `appendOutput`, `finish`) enqueue serialized
 * async writes per run so PTY output never blocks the event loop; readers
 * (`get`, `getOutputTail`, `listForSession`) and `flush()` await pending writes.
 */
export class RunRecordStore {
	private readonly maxLogBytes: number;
	private readonly retentionDays: number;
	private readonly writeChains = new Map<string, Promise<void>>();
	private readonly pendingBuffers = new Map<string, { logPath: string; chunks: string[] }>();
	private readonly flushScheduled = new Set<string>();
	private readonly cappedRuns = new Set<string>();
	private readonly activeRuns = new Set<string>();
	private readonly prunePromise: Promise<number>;

	constructor(private readonly runsDir: string, options: RunRecordStoreOptions = {}) {
		this.maxLogBytes = Math.max(0, options.maxLogBytes ?? MAX_RUN_LOG_BYTES);
		this.retentionDays = Math.max(1, options.retentionDays ?? MAX_RUN_RETENTION_DAYS);
		this.prunePromise = this.pruneExpiredDirs().catch((err) => {
			logger.warn({ err }, "failed to prune expired terminal run dirs");
			return 0;
		});
	}

	private dateDir(date = new Date()): string {
		return join(this.runsDir, utcDateKey(date));
	}

	private metaPath(record: { id: string; logPath: string }): string {
		return record.logPath.replace(/\.log$/, ".json");
	}

	private enqueueWrite(runId: string, op: () => Promise<void>): Promise<void> {
		const prev = this.writeChains.get(runId) ?? Promise.resolve();
		const next = prev.then(op).catch((err) => {
			logger.warn({ err, runId }, "terminal run record async write failed");
		});
		this.writeChains.set(runId, next);
		void next.finally(() => {
			if (this.writeChains.get(runId) === next && !this.pendingBuffers.has(runId)) {
				this.writeChains.delete(runId);
				if (!this.activeRuns.has(runId)) this.cappedRuns.delete(runId);
			}
		});
		return next;
	}

	private drainRunBuffer(runId: string): void {
		this.flushScheduled.delete(runId);
		const pending = this.pendingBuffers.get(runId);
		if (!pending || pending.chunks.length === 0) return;
		this.pendingBuffers.delete(runId);
		const payload = pending.chunks.join("");
		const logPath = pending.logPath;
		this.enqueueWrite(runId, async () => {
			await mkdir(join(logPath, ".."), { recursive: true });
			await appendFile(logPath, payload, "utf-8");
		});
	}

	start(input: StartRunInput): RunRecord {
		const id = `run_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
		const dir = this.dateDir();
		const logPath = join(dir, `${id}.log`);
		const record: RunRecord = {
			id,
			sessionId: input.sessionId,
			workspaceId: input.workspaceId,
			command: input.command,
			cwd: input.cwd,
			sourceFile: input.sourceFile,
			startedAt: new Date().toISOString(),
			logPath,
			outputBytes: 0,
		};
		this.activeRuns.add(id);
		const snapshot = { ...record };
		const metaPath = this.metaPath(record);
		this.enqueueWrite(id, async () => {
			await mkdir(dir, { recursive: true });
			await appendFile(logPath, "", "utf-8");
			await writeJsonAsync(metaPath, snapshot);
		});
		return record;
	}

	appendOutput(record: RunRecord, chunk: string): void {
		if (!chunk || this.cappedRuns.has(record.id)) return;
		const chunkBytes = Buffer.byteLength(chunk, "utf-8");
		if (record.outputBytes + chunkBytes > this.maxLogBytes) {
			this.cappedRuns.add(record.id);
			logger.warn(
				{ runId: record.id, outputBytes: record.outputBytes, maxLogBytes: this.maxLogBytes },
				"terminal run log reached byte cap; dropping subsequent output",
			);
			return;
		}
		record.outputBytes += chunkBytes;
		let pending = this.pendingBuffers.get(record.id);
		if (!pending) {
			pending = { logPath: record.logPath, chunks: [] };
			this.pendingBuffers.set(record.id, pending);
		}
		pending.chunks.push(chunk);
		if (!this.flushScheduled.has(record.id)) {
			this.flushScheduled.add(record.id);
			queueMicrotask(() => this.drainRunBuffer(record.id));
		}
	}

	finish(record: RunRecord, result: FinishRunInput): RunRecord {
		record.endedAt = new Date().toISOString();
		record.exitCode = result.exitCode;
		record.signal = result.signal;
		this.activeRuns.delete(record.id);
		this.drainRunBuffer(record.id);
		const snapshot = { ...record };
		const metaPath = this.metaPath(record);
		this.enqueueWrite(record.id, async () => {
			await mkdir(join(metaPath, ".."), { recursive: true });
			await writeJsonAsync(metaPath, snapshot);
		});
		return record;
	}

	/** Wait for buffered and in-flight writes (all runs when `runId` is omitted). */
	async flush(runId?: string): Promise<void> {
		if (runId) {
			this.drainRunBuffer(runId);
			await this.writeChains.get(runId);
			return;
		}
		for (const id of [...this.pendingBuffers.keys()]) {
			this.drainRunBuffer(id);
		}
		while (true) {
			for (const id of [...this.pendingBuffers.keys()]) {
				this.drainRunBuffer(id);
			}
			const chains = [...this.writeChains.values()];
			if (chains.length === 0) break;
			await Promise.allSettled(chains);
			if (this.pendingBuffers.size === 0 && this.writeChains.size === 0) break;
			const current = [...this.writeChains.values()];
			if (this.pendingBuffers.size === 0 && current.length === chains.length && current.every((p, i) => p === chains[i])) {
				break;
			}
		}
	}

	async pruneExpiredDirs(now = new Date()): Promise<number> {
		const cutoff = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
		cutoff.setUTCDate(cutoff.getUTCDate() - (this.retentionDays - 1));
		const cutoffKey = utcDateKey(cutoff);
		let removed = 0;
		for (const dir of await this.listDateDirs()) {
			if (basename(dir) < cutoffKey) {
				await rm(dir, { recursive: true, force: true }).catch(() => undefined);
				removed += 1;
			}
		}
		return removed;
	}

	async get(runId: string): Promise<RunRecord | null> {
		if (!RUN_ID_RE.test(runId)) return null;
		await this.prunePromise;
		await this.flush(runId);
		const dirs = (await this.listDateDirs()).slice(0, this.retentionDays);
		for (const dir of dirs) {
			const meta = await resolveContainedPathAsync(dir, `${runId}.json`);
			if (!meta) continue;
			const record = await readJsonAsync<RunRecord | null>(meta, null);
			if (record) return record;
		}
		return null;
	}

	async getOutputTail(record: RunRecord, lines = 80, opts: { raw?: boolean } = {}): Promise<string> {
		try {
			await this.flush(record.id);
			const logPath = await resolveContainedPathAsync(this.runsDir, record.logPath);
			if (!logPath) return "";
			const raw = await readTailBytes(logPath, MAX_TAIL_BYTES);
			if (!raw) return "";
			const text = opts.raw ? raw : stripAnsi(raw);
			const allLines = text.split("\n")
				// Drop the echoed wrapper line: even after stripping ANSI, it
				// still contains the sentinel tag as plain text.
				.filter((line) => !line.includes("__INNO_RUN_DONE_"));
			const collapsed: string[] = [];
			for (const line of allLines) {
				const trimmed = line.replace(/\s+$/, "");
				if (trimmed === "" && collapsed[collapsed.length - 1] === "") continue;
				collapsed.push(trimmed);
			}
			return collapsed.slice(Math.max(0, collapsed.length - lines)).join("\n");
		} catch (err) {
			logger.warn({ err, logPath: record.logPath }, "failed to read run output log");
			return "";
		}
	}

	async listForSession(sessionId: string, limit = 20): Promise<RunRecord[]> {
		await this.prunePromise;
		await this.flush();
		const results: RunRecord[] = [];
		for (const dir of await this.listDateDirs()) {
			for (const file of await readdir(dir)) {
				if (!file.endsWith(".json")) continue;
				const path = await resolveContainedPathAsync(dir, file);
				if (!path) continue;
				const meta = await readJsonAsync<RunRecord | null>(path, null);
				if (!meta) continue;
				if (meta.sessionId !== sessionId) continue;
				results.push(meta);
				if (results.length >= limit * 2) break;
			}
			if (results.length >= limit * 2) break;
		}
		results.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
		return results.slice(0, limit);
	}

	async getLatestForSession(sessionId: string): Promise<RunRecord | null> {
		const list = await this.listForSession(sessionId, 1);
		return list[0] ?? null;
	}

	private async listDateDirs(): Promise<string[]> {
		try {
			const entries = await readdir(this.runsDir, { withFileTypes: true });
			const dirs: string[] = [];
			for (const entry of entries) {
				if (!entry.isDirectory() || !/^\d{4}-\d{2}-\d{2}$/.test(entry.name)) continue;
				const dir = await resolveContainedPathAsync(this.runsDir, entry.name);
				if (dir) dirs.push(dir);
			}
			return dirs.sort((a, b) => basename(b).localeCompare(basename(a)));
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
			throw err;
		}
	}
}
