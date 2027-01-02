import { randomUUID } from "node:crypto";
import { chmodSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, statSync, unlinkSync, writeFileSync, appendFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { appendFile, chmod, mkdir, open, readdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { renameWithRetryAsync, withFileLockAsync, type FileLockOptions } from "./file-lock.js";

export { withFileLockAsync, type FileLockOptions };

const DEFAULT_MAX_JSONL_ARCHIVES = 5;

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
function serializeJsonl(records: readonly unknown[]): string {
	return records.map((record) => JSON.stringify(record)).join("\n") + (records.length ? "\n" : "");
}

export function writeJsonl<T>(filePath: string, records: T[]): void {
	writeTextSyncAtomic(filePath, serializeJsonl(records));
}

/** Atomic snapshot replacement. Read-modify-write callers hold the file lock. */
export function writeJsonlAsync<T>(filePath: string, records: T[]): Promise<void> {
	return writeTextAsync(filePath, serializeJsonl(records));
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

/** Use the same open file for size and data even if a writer rotates the log.
 * One byte of lookbehind distinguishes a whole first record from a suffix. */
function tailWindow(size: number, maxBytes: number) {
	const start = Math.max(0, size - maxBytes - 1);
	return { start, buffer: Buffer.alloc(size - start), lookBehind: size > maxBytes };
}

function parseTail<T>(buffer: Buffer, used: number, lookBehind: boolean): T[] {
	const data = buffer.subarray(0, used);
	const offset = lookBehind ? data.indexOf(0x0a) + 1 : 0;
	if (lookBehind && !offset) return [];
	return parseJsonlLines(data.toString("utf8", offset));
}

export function readJsonlTail<T>(filePath: string, maxBytes: number): T[] {
	if (maxBytes <= 0) return [];
	let fd: number;
	try {
		fd = openSync(filePath, "r");
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw err;
	}
	try {
		const { start, buffer, lookBehind } = tailWindow(fstatSync(fd).size, maxBytes);
		let used = 0;
		while (used < buffer.length) {
			const count = readSync(fd, buffer, used, buffer.length - used, start + used);
			if (!count) break;
			used += count;
		}
		return parseTail<T>(buffer, used, lookBehind);
	} finally {
		closeSync(fd);
	}
}

export async function readJsonlTailAsync<T>(filePath: string, maxBytes: number): Promise<T[]> {
	if (maxBytes <= 0) return [];
	const handle = await open(filePath, "r").catch((err: NodeJS.ErrnoException) => {
		if (err.code === "ENOENT") return null;
		throw err;
	});
	if (!handle) return [];
	try {
		const { start, buffer, lookBehind } = tailWindow((await handle.stat()).size, maxBytes);
		let used = 0;
		while (used < buffer.length) {
			const { bytesRead } = await handle.read(buffer, used, buffer.length - used, start + used);
			if (!bytesRead) break;
			used += bytesRead;
		}
		return parseTail<T>(buffer, used, lookBehind);
	} finally {
		await handle.close();
	}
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
				await renameWithRetryAsync(filePath, `${filePath}.${stamp}-${randomUUID().slice(0, 6)}.archive`);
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

export class InvalidJsonError extends Error {
	constructor() {
		// JSON.parse errors can quote the source, including credentials.
		super("Invalid JSON in persisted file");
	}
}

/** Only absence is safe to initialize. A damaged snapshot must survive a failed mutation. */
export async function readJsonStrictAsync<T>(filePath: string, defaultValue: T): Promise<T> {
	let raw: string;
	try {
		raw = await readFile(filePath, "utf-8");
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "ENOENT") return defaultValue;
		throw err;
	}
	try {
		return JSON.parse(raw) as T;
	} catch {
		throw new InvalidJsonError();
	}
}

export async function readJsonAsync<T>(filePath: string, defaultValue: T): Promise<T> {
	try {
		return await readJsonStrictAsync(filePath, defaultValue);
	} catch (err) {
		if (!(err instanceof InvalidJsonError)) throw err;
		warnLogger("failed to parse JSON file");
		return defaultValue;
	}
}

type PendingJsonWriteOp = {
	kind: "write";
	data: unknown;
	compact?: boolean;
	attempts: number;
};

type PendingJsonUpdateOp = {
	kind: "update";
	defaultValue: unknown;
	updater: (current: unknown) => unknown;
	onPersisted?: (next: unknown) => void;
	compact?: boolean;
	attempts: number;
};

type PendingJsonOp = PendingJsonWriteOp | PendingJsonUpdateOp;

const MAX_SCHEDULED_WRITE_ATTEMPTS = 3;
const pendingJsonOps = new Map<string, PendingJsonOp[]>();
const activeJsonWrites = new Map<string, Promise<void>>();

async function writeJsonPayloadAtomic(filePath: string, payload: string, mode?: number): Promise<void> {
	await mkdir(dirname(filePath), { recursive: true });
	const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
	try {
		await writeFile(temporaryPath, payload, { encoding: "utf-8", ...(mode !== undefined ? { mode } : {}) });
		await renameWithRetryAsync(temporaryPath, filePath);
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
	options?: JsonWriteOptions & { lock?: FileLockOptions; shouldWrite?: (current: T, next: T) => boolean },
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
			const disk = await readJsonStrictAsync(filePath, defaultValue);
			result = await updater(disk);
			if (!options?.shouldWrite || options.shouldWrite(disk, result)) {
				await writeJsonPayloadAtomic(filePath, serializeJsonPayload(result, options?.compact), options?.mode);
			}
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
		if (pendingJsonOps.has(filePath) && !activeJsonWrites.has(filePath)) {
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
	pendingJsonOps.delete(filePath);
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
		if (pendingJsonOps.has(filePath) && !activeJsonWrites.has(filePath)) {
			void drainScheduledJsonWrite(filePath);
		}
	}
}

function drainScheduledJsonWrite(filePath: string): Promise<void> {
	let drain!: Promise<void>;
	drain = (async () => {
		// Yield one microtask so bursts of synchronous mutations coalesce into a single write.
		await Promise.resolve();
		while (pendingJsonOps.has(filePath)) {
			const queue = pendingJsonOps.get(filePath);
			if (!queue || queue.length === 0) {
				pendingJsonOps.delete(filePath);
				break;
			}
			const head = queue[0]!;
			if (head.kind === "write") {
				queue.shift();
				if (queue.length === 0) pendingJsonOps.delete(filePath);
				try {
					await withFileLockAsync(filePath, () =>
						writeJsonPayloadAtomic(filePath, serializeJsonPayload(head.data, head.compact)),
					);
				} catch (err) {
					const nextAttempts = head.attempts + 1;
					const newer = pendingJsonOps.get(filePath);
					const superseded = Boolean(newer?.some((op) => op.kind === "write"));
					if (!superseded && nextAttempts < MAX_SCHEDULED_WRITE_ATTEMPTS) {
						const requeued: PendingJsonWriteOp = { ...head, attempts: nextAttempts };
						pendingJsonOps.set(filePath, [requeued, ...(newer ?? [])]);
						await new Promise((r) => setTimeout(r, 50 * nextAttempts));
					} else {
						warnLogger({ err, filePath, attempts: nextAttempts }, "failed to persist JSON file");
					}
				}
				continue;
			}

			// Coalesce contiguous leading `update` ops while preserving strict FIFO
			// ordering against any subsequent full `write` op in the queue.
			const updates: PendingJsonUpdateOp[] = [];
			while (queue.length > 0 && queue[0]!.kind === "update") {
				updates.push(queue.shift() as PendingJsonUpdateOp);
			}
			if (queue.length === 0) pendingJsonOps.delete(filePath);
			const compact = updates.every((item) => item.compact === true);
			try {
				let persisted!: unknown;
				await withFileLockAsync(filePath, async () => {
					let current = await readJsonStrictAsync(filePath, updates[0]!.defaultValue);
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
				if (!pendingJsonOps.has(filePath)) {
					for (const item of updates) {
						try {
							item.onPersisted?.(persisted);
						} catch (cbErr) {
							warnLogger({ err: cbErr, filePath }, "onPersisted callback failed");
						}
					}
				}
			} catch (err) {
				const newer = pendingJsonOps.get(filePath);
				const superseded = Boolean(newer?.some((op) => op.kind === "write"));
				const retryable = superseded || err instanceof InvalidJsonError
					? []
					: updates
						.map((item) => ({ ...item, attempts: item.attempts + 1 }))
						.filter((item) => item.attempts < MAX_SCHEDULED_WRITE_ATTEMPTS);
				if (retryable.length > 0) {
					pendingJsonOps.set(filePath, [...retryable, ...(newer ?? [])]);
					await new Promise((r) => setTimeout(r, 50 * retryable[0]!.attempts));
				} else {
					warnLogger({ err, filePath }, "failed to persist JSON file");
				}
			}
		}
	})().finally(() => {
		if (activeJsonWrites.get(filePath) === drain) {
			activeJsonWrites.delete(filePath);
		}
		if (pendingJsonOps.has(filePath) && !activeJsonWrites.has(filePath)) {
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
	// Full snapshot supersedes any older queued ops for the same path.
	pendingJsonOps.set(filePath, [{ kind: "write", data, compact: options?.compact, attempts: 0 }]);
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
	const queue = pendingJsonOps.get(filePath) ?? [];
	queue.push({
		kind: "update",
		defaultValue,
		updater: updater as (current: unknown) => unknown,
		onPersisted: onPersisted as ((next: unknown) => void) | undefined,
		compact: options?.compact,
		attempts: 0,
	});
	pendingJsonOps.set(filePath, queue);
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
	return activeJsonWrites.has(filePath) || pendingJsonOps.has(filePath);
}

/** Wait until all queued/in-flight async JSON writes for `filePath` finish. */
export async function flushJsonWrite(filePath: string): Promise<void> {
	while (activeJsonWrites.has(filePath) || pendingJsonOps.has(filePath)) {
		const active = activeJsonWrites.get(filePath);
		if (active) {
			try {
				await active;
			} catch {
				// Errors from writeJsonAsync are surfaced to its direct caller.
			}
		} else if (pendingJsonOps.has(filePath)) {
			await drainScheduledJsonWrite(filePath);
		}
	}
}

/** Wait until all queued/in-flight async JSON writes across the process finish. */
export async function flushAllJsonWrites(): Promise<void> {
	while (activeJsonWrites.size > 0 || pendingJsonOps.size > 0) {
		if (activeJsonWrites.size > 0) {
			await Promise.allSettled([...activeJsonWrites.values()]);
		} else {
			const pendingPaths = new Set(pendingJsonOps.keys());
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
 * Check if a file exists.
 */
export function fileExists(filePath: string): boolean {
	return existsSync(filePath);
}
