import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeFileSync, appendFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { appendFile, chmod, mkdir, open, readdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";

export const DEFAULT_MAX_JSONL_ARCHIVES = 5;

export interface JsonWriteOptions {
	mode?: number;
	/** Write minified single-line JSON (recommended for machine-owned sidecars). Defaults to pretty-printed (`false`). */
	compact?: boolean;
}

export interface AppendJsonlOptions {
	maxBytes?: number;
	/** Maximum number of rotated `.archive` siblings to retain when `maxBytes` is set (default `5`). */
	maxArchives?: number;
	/** Optional age limit (ms) for rotated `.archive` siblings. */
	maxArchiveAgeMs?: number;
}

function serializeJsonPayload(data: unknown, compact?: boolean): string {
	return (compact ? JSON.stringify(data) : JSON.stringify(data, null, 2)) + "\n";
}

function escapeRegExp(value: string): string {
	return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function archiveRegexFor(filePath: string): RegExp {
	return new RegExp(`^${escapeRegExp(basename(filePath))}\\..+\\.archive$`);
}

function pruneJsonlArchivesSync(filePath: string, options: AppendJsonlOptions): void {
	const maxArchives = options.maxArchives ?? DEFAULT_MAX_JSONL_ARCHIVES;
	const maxAgeMs = options.maxArchiveAgeMs;
	if (maxArchives < 0 && maxAgeMs === undefined) return;
	const dir = dirname(filePath);
	const matcher = archiveRegexFor(filePath);
	const now = Date.now();
	const archives: Array<{ path: string; name: string; mtimeMs: number }> = [];
	try {
		for (const name of readdirSync(dir)) {
			if (!matcher.test(name)) continue;
			const fullPath = join(dir, name);
			try {
				const info = statSync(fullPath);
				if (!info.isFile()) continue;
				archives.push({ path: fullPath, name, mtimeMs: info.mtimeMs });
			} catch {
				// Ignore vanished archives.
			}
		}
	} catch {
		return;
	}
	archives.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
	let kept = 0;
	for (const archive of archives) {
		const expired = maxAgeMs !== undefined && now - archive.mtimeMs > maxAgeMs;
		const overLimit = maxArchives >= 0 && kept >= maxArchives;
		if (expired || overLimit) {
			try {
				unlinkSync(archive.path);
			} catch {
				// Best-effort cleanup.
			}
			continue;
		}
		kept += 1;
	}
}

async function pruneJsonlArchivesAsync(filePath: string, options: AppendJsonlOptions): Promise<void> {
	const maxArchives = options.maxArchives ?? DEFAULT_MAX_JSONL_ARCHIVES;
	const maxAgeMs = options.maxArchiveAgeMs;
	if (maxArchives < 0 && maxAgeMs === undefined) return;
	const dir = dirname(filePath);
	const matcher = archiveRegexFor(filePath);
	const now = Date.now();
	const archives: Array<{ path: string; name: string; mtimeMs: number }> = [];
	try {
		for (const name of await readdir(dir)) {
			if (!matcher.test(name)) continue;
			const fullPath = join(dir, name);
			try {
				const info = await stat(fullPath);
				if (!info.isFile()) continue;
				archives.push({ path: fullPath, name, mtimeMs: info.mtimeMs });
			} catch {
				// Ignore vanished archives.
			}
		}
	} catch {
		return;
	}
	archives.sort((a, b) => b.mtimeMs - a.mtimeMs || b.name.localeCompare(a.name));
	let kept = 0;
	for (const archive of archives) {
		const expired = maxAgeMs !== undefined && now - archive.mtimeMs > maxAgeMs;
		const overLimit = maxArchives >= 0 && kept >= maxArchives;
		if (expired || overLimit) {
			await unlink(archive.path).catch(() => {});
			continue;
		}
		kept += 1;
	}
}

type FileStoreWarnLogger = (contextOrMessage: Record<string, unknown> | string, message?: string) => void;

let warnLogger: FileStoreWarnLogger = () => {};

/**
 * Inject a warning sink so `storage/` stays leaf-level with zero sibling/parent
 * module dependencies. Wired once from `src/logger.ts`.
 */
export function setFileStoreWarnLogger(fn: FileStoreWarnLogger): void {
	warnLogger = fn;
}

/**
 * Ensure a directory exists, creating it recursively if needed.
 */
export function ensureDir(dirPath: string): void {
	mkdirSync(dirPath, { recursive: true });
}

/**
 * Read and parse a JSON file. Returns defaultValue if file does not exist.
 */
export function readJson<T>(filePath: string, defaultValue: T): T {
	if (!existsSync(filePath)) {
		return defaultValue;
	}
	const raw = readFileSync(filePath, "utf-8");
	try {
		return JSON.parse(raw) as T;
	} catch (err) {
		warnLogger({ err }, `failed to parse JSON ${filePath}`);
		return defaultValue;
	}
}

function writeTextSyncAtomic(filePath: string, payload: string, mode?: number): void {
	ensureDir(dirname(filePath));
	// Unique tmp sibling prevents concurrent OS processes from clobbering each other's .tmp file.
	const tmp = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
	try {
		writeFileSync(tmp, payload, { encoding: "utf-8", ...(mode !== undefined ? { mode } : {}) });
		renameSync(tmp, filePath);
	} catch (err) {
		try {
			unlinkSync(tmp);
		} catch {
			// best-effort cleanup
		}
		throw err;
	}
	if (mode !== undefined) {
		// rename only helps if the tmp file got the right mode at creation;
		// chmod unconditionally so old 0644 files are fixed on next write too.
		try {
			chmodSync(filePath, mode);
		} catch (err) {
			warnLogger({ err, filePath }, "failed to chmod file");
		}
	}
}

/**
 * Write a JSON file atomically (write to unique .tmp then rename).
 *
 * `options.mode` (e.g. 0o600 for files containing secrets) is applied to the
 * final file — including pre-existing files left over from before the option
 * was introduced, whose permissions are corrected in place.
 */
export function writeJson<T>(filePath: string, data: T, options?: JsonWriteOptions): void {
	writeTextSyncAtomic(filePath, serializeJsonPayload(data, options?.compact), options?.mode);
}

/**
 * Write records as a JSONL file (one JSON line each), atomically
 * (unique tmp + rename). Used to compact live-state logs such as dedupe.jsonl,
 * where rotation is unsafe (it would drop still-live entries).
 */
export function writeJsonl<T>(filePath: string, records: T[]): void {
	writeTextSyncAtomic(filePath, records.map((r) => JSON.stringify(r)).join("\n") + (records.length > 0 ? "\n" : ""));
}

/**
 * Append a single JSON record as a line to a JSONL file.
 *
 * When `options.maxBytes` is set and the file already exceeds that size, the
 * current file is first rolled to a `<path>.<timestamp>.archive` sibling and a
 * fresh file is started. Append-only logs (runs, events, channel run-log) use
 * this to bound unbounded growth; live-state logs (e.g. dedupe) must NOT, since
 * rotation silently drops entries that are still meaningful.
 */
export function appendJsonl<T>(filePath: string, record: T, options?: AppendJsonlOptions): void {
	ensureDir(dirname(filePath));
	if (options?.maxBytes && existsSync(filePath)) {
		try {
			if (statSync(filePath).size >= options.maxBytes) {
				const stamp = new Date().toISOString().replace(/[:.]/g, "-");
				renameSync(filePath, `${filePath}.${stamp}-${randomUUID().slice(0, 6)}.archive`);
				pruneJsonlArchivesSync(filePath, options);
			}
		} catch (err) {
			// Rotation is best-effort: failing to archive must never drop the record.
			warnLogger({ err }, `failed to rotate JSONL ${filePath}`);
		}
	}
	appendFileSync(filePath, JSON.stringify(record) + "\n", "utf-8");
}

function parseJsonlLines<T>(raw: string): T[] {
	const records: T[] = [];
	for (const line of raw.split("\n")) {
		if (!line.trim()) continue;
		try {
			records.push(JSON.parse(line) as T);
		} catch {
			warnLogger("skipping malformed JSONL line");
		}
	}
	return records;
}

/**
 * Read all records from a JSONL file. Returns empty array if file does not exist.
 */
export function readJsonl<T>(filePath: string): T[] {
	if (!existsSync(filePath)) {
		return [];
	}
	return parseJsonlLines(readFileSync(filePath, "utf-8"));
}

/**
 * Read only the last `maxBytes` of a JSONL file. The first line of the window
 * may be truncated mid-record and is dropped. Use for append-only logs whose
 * consumers only need recent history.
 */
export function readJsonlTail<T>(filePath: string, maxBytes: number): T[] {
	if (!existsSync(filePath)) {
		return [];
	}
	const size = statSync(filePath).size;
	if (size <= maxBytes) {
		return parseJsonlLines(readFileSync(filePath, "utf-8"));
	}
	const start = size - maxBytes;
	const fd = openSync(filePath, "r");
	let raw: string;
	try {
		const buf = Buffer.alloc(maxBytes);
		readSync(fd, buf, 0, maxBytes, start);
		raw = buf.toString("utf-8");
	} finally {
		closeSync(fd);
	}
	const lines = raw.split("\n");
	lines.shift(); // drop the possibly-partial first line of the window
	return parseJsonlLines(lines.join("\n"));
}

export async function readJsonlTailAsync<T>(filePath: string, maxBytes: number): Promise<T[]> {
	let size: number;
	try {
		size = (await stat(filePath)).size;
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw err;
	}
	if (size <= maxBytes) {
		return parseJsonlLines(await readFile(filePath, "utf-8"));
	}
	const start = size - maxBytes;
	const handle = await open(filePath, "r");
	let raw: string;
	try {
		const buf = Buffer.alloc(maxBytes);
		await handle.read(buf, 0, maxBytes, start);
		raw = buf.toString("utf-8");
	} finally {
		await handle.close();
	}
	const lines = raw.split("\n");
	lines.shift();
	return parseJsonlLines(lines.join("\n"));
}

/** Non-blocking JSONL append with size-based archive rotation for async/locked writers. */
export async function appendJsonlAsync<T>(
	filePath: string,
	record: T,
	options?: AppendJsonlOptions,
): Promise<void> {
	await mkdir(dirname(filePath), { recursive: true });
	if (options?.maxBytes) {
		try {
			if ((await stat(filePath)).size >= options.maxBytes) {
				const stamp = new Date().toISOString().replace(/[:.]/g, "-");
				await rename(filePath, `${filePath}.${stamp}-${randomUUID().slice(0, 6)}.archive`);
				await pruneJsonlArchivesAsync(filePath, options);
			}
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
				warnLogger({ err }, `failed to rotate JSONL ${filePath}`);
			}
		}
	}
	await appendFile(filePath, JSON.stringify(record) + "\n", "utf-8");
}

/**
 * Write a text file atomically (write to unique .tmp then rename).
 */
export function writeText(filePath: string, content: string): void {
	writeTextSyncAtomic(filePath, content);
}

/** Lightweight revision stamp (`size:mtimeMs`) for cache invalidation across processes. */
export function getFileRevision(filePath: string): string {
	try {
		const info = statSync(filePath);
		return `${info.size}:${info.mtimeMs}`;
	} catch {
		return "missing";
	}
}

export async function getFileRevisionAsync(filePath: string): Promise<string> {
	try {
		const info = await stat(filePath);
		return `${info.size}:${info.mtimeMs}`;
	} catch {
		return "missing";
	}
}

/**
 * Read a text file. Returns defaultValue if file does not exist.
 */
export function readText(filePath: string, defaultValue: string = ""): string {
	if (!existsSync(filePath)) return defaultValue;
	return readFileSync(filePath, "utf-8");
}

/** Request paths must not block the event loop while reading persisted data. */
export async function readTextAsync(filePath: string, defaultValue = ""): Promise<string> {
	try {
		return await readFile(filePath, "utf-8");
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return defaultValue;
		throw err;
	}
}

export async function readJsonAsync<T>(filePath: string, defaultValue: T): Promise<T> {
	const raw = await readTextAsync(filePath);
	if (!raw) return defaultValue;
	try {
		return JSON.parse(raw) as T;
	} catch {
		warnLogger("failed to parse JSON file");
		return defaultValue;
	}
}

type PendingJsonWrite = {
	data: unknown;
	compact?: boolean;
};

type PendingJsonUpdate = {
	defaultValue: unknown;
	updater: (current: unknown) => unknown;
	onPersisted?: (next: unknown) => void;
	compact?: boolean;
};

const pendingJsonWrites = new Map<string, PendingJsonWrite>();
const pendingJsonUpdates = new Map<string, PendingJsonUpdate[]>();
const activeJsonWrites = new Map<string, Promise<void>>();

export interface FileLockOptions {
	/** Maximum time to wait for another process to release the lock (ms). */
	timeoutMs?: number;
	/** Age after which an existing lock file is considered orphaned and reclaimed (ms). */
	staleMs?: number;
	/** Initial retry delay (ms), doubled up to 100ms. */
	retryDelayMs?: number;
}

const DEFAULT_LOCK_TIMEOUT_MS = 10_000;
const DEFAULT_LOCK_STALE_MS = 15_000;
const DEFAULT_LOCK_RETRY_MS = 10;

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function tryReclaimStaleLockAsync(
	lockPath: string,
	staleMs: number,
	deadline: number,
): Promise<"reclaimed" | "missing" | "busy"> {
	try {
		const info = await stat(lockPath);
		if (Date.now() - info.mtimeMs < staleMs) return "busy";
	} catch (statErr) {
		return (statErr as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "busy";
	}

	const reclaimPath = `${lockPath}.reclaim`;
	while (true) {
		try {
			const guard = await open(reclaimPath, "wx");
			try {
				await guard.close();
				// Re-check mtime inside the exclusive reclaim guard so two waiters
				// seeing the same stale lock cannot unlink each other's fresh lock.
				const current = await stat(lockPath).catch(() => null);
				if (current && Date.now() - current.mtimeMs >= staleMs) {
					await unlink(lockPath).catch(() => {});
					return "reclaimed";
				}
				return "busy";
			} finally {
				await unlink(reclaimPath).catch(() => {});
			}
		} catch (guardErr) {
			if ((guardErr as NodeJS.ErrnoException).code !== "EEXIST") return "busy";
			const guardStat = await stat(reclaimPath).catch(() => null);
			if (!guardStat || Date.now() - guardStat.mtimeMs < staleMs) return "busy";
			await unlink(reclaimPath).catch(() => {});
			if (Date.now() >= deadline) return "busy";
		}
	}
}

/**
 * Cross-process cooperative lock using exclusive lockfile creation (`O_CREAT | O_EXCL`).
 * Prevents concurrent read-modify-write races when multiple processes (e.g. CLI + Server
 * or Electron + Server) share the same `INNO_HOME` / `dataDir`.
 */
export async function withFileLockAsync<T>(
	filePath: string,
	fn: () => Promise<T>,
	options?: FileLockOptions,
): Promise<T> {
	const timeoutMs = options?.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
	const staleMs = options?.staleMs ?? DEFAULT_LOCK_STALE_MS;
	let retryMs = options?.retryDelayMs ?? DEFAULT_LOCK_RETRY_MS;
	const lockPath = `${filePath}.lock`;
	const token = `${process.pid}:${randomUUID()}`;
	const deadline = Date.now() + timeoutMs;

	await mkdir(dirname(filePath), { recursive: true });

	let acquired = false;
	while (!acquired) {
		try {
			const handle = await open(lockPath, "wx");
			try {
				await handle.writeFile(JSON.stringify({ pid: process.pid, token, createdAt: Date.now() }) + "\n", "utf-8");
			} finally {
				await handle.close();
			}
			acquired = true;
		} catch (err) {
			const code = (err as NodeJS.ErrnoException).code;
			if (code !== "EEXIST") throw err;
			const status = await tryReclaimStaleLockAsync(lockPath, staleMs, deadline);
			if (Date.now() >= deadline) {
				throw new Error(`Timed out waiting for file lock on ${filePath}`);
			}
			if (status !== "busy") {
				continue;
			}
			await delay(Math.min(retryMs, 100));
			retryMs = Math.min(retryMs * 2, 100);
		}
	}

	try {
		return await fn();
	} finally {
		// Only remove the lock if it still belongs to this acquisition token.
		try {
			const raw = await readFile(lockPath, "utf-8");
			if (raw.includes(token)) {
				await unlink(lockPath);
			}
		} catch {
			// Already gone or unreadable — leave untouched.
		}
	}
}

async function writeJsonPayloadAtomic(filePath: string, payload: string, mode?: number): Promise<void> {
	await mkdir(dirname(filePath), { recursive: true });
	const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
	try {
		await writeFile(temporaryPath, payload, { encoding: "utf-8", ...(mode !== undefined ? { mode } : {}) });
		await rename(temporaryPath, filePath);
	} catch (err) {
		await unlink(temporaryPath).catch(() => {});
		throw err;
	}
	if (mode !== undefined) {
		try {
			await chmod(filePath, mode);
		} catch (err) {
			warnLogger({ err, filePath }, "failed to chmod file");
		}
	}
}

/**
 * Serialized in-process and locked cross-process read-modify-write for JSON files.
 * Unlike fire-and-forget `scheduleJsonUpdate`, this returns the persisted result and
 * surfaces updater or I/O errors directly to the caller.
 */
export async function updateJsonLockedAsync<T>(
	filePath: string,
	defaultValue: T,
	updater: (current: T) => T | Promise<T>,
	options?: JsonWriteOptions & { lock?: FileLockOptions },
): Promise<T> {
	const previous = activeJsonWrites.get(filePath);
	let result!: T;
	let current!: Promise<void>;
	current = (async () => {
		if (previous) {
			try {
				await previous;
			} catch {
				// Previous failure must not block the newer update.
			}
		}
		await withFileLockAsync(filePath, async () => {
			const disk = await readJsonAsync(filePath, defaultValue);
			result = await updater(disk);
			await writeJsonPayloadAtomic(filePath, serializeJsonPayload(result, options?.compact), options?.mode);
		}, options?.lock);
	})();
	activeJsonWrites.set(filePath, current);
	try {
		await current;
		return result;
	} finally {
		if (activeJsonWrites.get(filePath) === current) {
			activeJsonWrites.delete(filePath);
		}
		if ((pendingJsonWrites.has(filePath) || pendingJsonUpdates.has(filePath)) && !activeJsonWrites.has(filePath)) {
			void drainScheduledJsonWrite(filePath);
		}
	}
}

/**
 * Atomic replacement serialized per file path in-process and guarded by the
 * cross-process file lock so external readers/writers (`updateJsonLockedAsync`)
 * cannot race with direct overwrites. Callers already holding `withFileLockAsync`
 * on the same `filePath` should write via `writeTextAsync` instead of nesting.
 */
export async function writeJsonAsync<T>(
	filePath: string,
	data: T,
	options?: JsonWriteOptions & { lock?: FileLockOptions },
): Promise<void> {
	const previous = activeJsonWrites.get(filePath);
	// Drop any older queued snapshot/patch since this explicit write supersedes it.
	pendingJsonWrites.delete(filePath);
	pendingJsonUpdates.delete(filePath);
	const payload = serializeJsonPayload(data, options?.compact);
	let current!: Promise<void>;
	current = (async () => {
		if (previous) {
			try {
				await previous;
			} catch {
				// Previous failure must not block the newer write.
			}
		}
		await withFileLockAsync(
			filePath,
			() => writeJsonPayloadAtomic(filePath, payload, options?.mode),
			options?.lock,
		);
	})();
	activeJsonWrites.set(filePath, current);
	try {
		await current;
	} finally {
		if (activeJsonWrites.get(filePath) === current) {
			activeJsonWrites.delete(filePath);
		}
		if ((pendingJsonWrites.has(filePath) || pendingJsonUpdates.has(filePath)) && !activeJsonWrites.has(filePath)) {
			void drainScheduledJsonWrite(filePath);
		}
	}
}

function drainScheduledJsonWrite(filePath: string): Promise<void> {
	let drain!: Promise<void>;
	drain = (async () => {
		// Yield one microtask so bursts of synchronous mutations coalesce into a single write.
		await Promise.resolve();
		while (pendingJsonWrites.has(filePath) || pendingJsonUpdates.has(filePath)) {
			if (pendingJsonWrites.has(filePath)) {
				const pending = pendingJsonWrites.get(filePath)!;
				pendingJsonWrites.delete(filePath);
				try {
					await withFileLockAsync(filePath, () =>
						writeJsonPayloadAtomic(filePath, serializeJsonPayload(pending.data, pending.compact)),
					);
				} catch (err) {
					warnLogger({ err, filePath }, "failed to persist JSON file");
				}
			}
			const updates = pendingJsonUpdates.get(filePath);
			if (updates && updates.length > 0) {
				pendingJsonUpdates.delete(filePath);
				const compact = updates.every((item) => item.compact === true);
				try {
					// Re-read the latest on-disk JSON under a cross-process lock before
					// applying queued key-level updates so concurrent processes sharing
					// dataDir cannot overwrite each other's entries.
					let persisted!: unknown;
					await withFileLockAsync(filePath, async () => {
						let current = await readJsonAsync(filePath, updates[0].defaultValue);
						for (const item of updates) {
							try {
								current = item.updater(current);
							} catch (itemErr) {
								warnLogger({ err: itemErr, filePath }, "failed to apply queued JSON update");
							}
						}
						await writeJsonPayloadAtomic(filePath, serializeJsonPayload(current, compact));
						persisted = current;
					});
					if (!pendingJsonWrites.has(filePath) && !pendingJsonUpdates.has(filePath)) {
						for (const item of updates) {
							try {
								item.onPersisted?.(persisted);
							} catch (cbErr) {
								warnLogger({ err: cbErr, filePath }, "onPersisted callback failed");
							}
						}
					}
				} catch (err) {
					warnLogger({ err, filePath }, "failed to persist JSON file");
				}
			}
		}
	})().finally(() => {
		if (activeJsonWrites.get(filePath) === drain) {
			activeJsonWrites.delete(filePath);
		}
		if ((pendingJsonWrites.has(filePath) || pendingJsonUpdates.has(filePath)) && !activeJsonWrites.has(filePath)) {
			void drainScheduledJsonWrite(filePath);
		}
	});
	activeJsonWrites.set(filePath, drain);
	return drain;
}

/**
 * Schedule a serialized, latest-wins async JSON write for hot paths that
 * maintain an authoritative in-memory cache. Multiple writes while a flush is
 * queued or in flight collapse into a single atomic `.tmp` + rename write.
 */
export function scheduleJsonWrite<T>(filePath: string, data: T, options?: Pick<JsonWriteOptions, "compact">): Promise<void> {
	pendingJsonWrites.set(filePath, { data, compact: options?.compact });
	const existing = activeJsonWrites.get(filePath);
	// When an explicit write or drain is already in flight, wait until the
	// follow-up drain persists this newer snapshot as well.
	if (existing) {
		return existing.then(
			() => flushJsonWrite(filePath),
			() => flushJsonWrite(filePath),
		);
	}
	return drainScheduledJsonWrite(filePath);
}

/**
 * Schedule a serialized read-modify-write async JSON update. Unlike
 * `scheduleJsonWrite`, queued updaters are applied on top of the latest on-disk
 * JSON right before persisting so another process's entries are preserved.
 */
export function scheduleJsonUpdate<T>(
	filePath: string,
	defaultValue: T,
	updater: (current: T) => T,
	onPersisted?: (next: T) => void,
	options?: Pick<JsonWriteOptions, "compact">,
): Promise<void> {
	const queue = pendingJsonUpdates.get(filePath) ?? [];
	queue.push({
		defaultValue,
		updater: updater as (current: unknown) => unknown,
		onPersisted: onPersisted as ((next: unknown) => void) | undefined,
		compact: options?.compact,
	});
	pendingJsonUpdates.set(filePath, queue);
	const existing = activeJsonWrites.get(filePath);
	if (existing) {
		return existing.then(
			() => flushJsonWrite(filePath),
			() => flushJsonWrite(filePath),
		);
	}
	return drainScheduledJsonWrite(filePath);
}

/** Wait until all queued/in-flight async JSON writes for `filePath` finish. */
export function hasPendingJsonWrite(filePath: string): boolean {
	return activeJsonWrites.has(filePath) || pendingJsonWrites.has(filePath) || pendingJsonUpdates.has(filePath);
}

/** Wait until all queued/in-flight async JSON writes for `filePath` finish. */
export async function flushJsonWrite(filePath: string): Promise<void> {
	while (activeJsonWrites.has(filePath) || pendingJsonWrites.has(filePath) || pendingJsonUpdates.has(filePath)) {
		const active = activeJsonWrites.get(filePath);
		if (active) {
			try {
				await active;
			} catch {
				// Errors from writeJsonAsync are surfaced to its direct caller.
			}
		} else if (pendingJsonWrites.has(filePath) || pendingJsonUpdates.has(filePath)) {
			await drainScheduledJsonWrite(filePath);
		}
	}
}

/** Wait until all queued/in-flight async JSON writes across the process finish. */
export async function flushAllJsonWrites(): Promise<void> {
	while (activeJsonWrites.size > 0 || pendingJsonWrites.size > 0 || pendingJsonUpdates.size > 0) {
		if (activeJsonWrites.size > 0) {
			await Promise.allSettled([...activeJsonWrites.values()]);
		} else {
			const pendingPaths = new Set([...pendingJsonWrites.keys(), ...pendingJsonUpdates.keys()]);
			for (const filePath of pendingPaths) {
				if (!activeJsonWrites.has(filePath)) {
					void drainScheduledJsonWrite(filePath);
				}
			}
		}
	}
}

/** Atomic async text write (unique tmp + rename) for non-blocking request paths. */
export async function writeTextAsync(filePath: string, content: string, options?: { mode?: number }): Promise<void> {
	await writeJsonPayloadAtomic(filePath, content, options?.mode);
}

export async function readJsonlAsync<T>(filePath: string): Promise<T[]> {
	return parseJsonlLines(await readTextAsync(filePath));
}

/**
 * Append text to a file.
 */
export function appendText(filePath: string, content: string): void {
	ensureDir(dirname(filePath));
	appendFileSync(filePath, content, "utf-8");
}

/**
 * Check if a file exists.
 */
export function fileExists(filePath: string): boolean {
	return existsSync(filePath);
}
