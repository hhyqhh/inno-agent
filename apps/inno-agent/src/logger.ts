import { AsyncLocalStorage } from "node:async_hooks";
import { createWriteStream, existsSync, mkdirSync, statSync } from "node:fs";
import { readdir, stat, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import pino from "pino";
// pino-caller is a CJS module; at runtime its default export is the wrapper
// function, but TypeScript's CJS→ESM interop for this package doesn't expose
// callable signatures on the default. Cast through unknown as a workaround.
import _pinoCaller from "pino-caller";
import { setFileStoreWarnLogger } from "./storage/file-store.js";
import { createRedactingStream } from "./utils/redact-log-secret.js";

const pinoCaller = _pinoCaller as unknown as (logger: pino.Logger) => pino.Logger;

/** Default number of days to retain rotated `server-YYYY-MM-DD[.N].log` files. */
export const DEFAULT_LOG_RETENTION_DAYS = 30;
/** Default per-file size cap (20 MiB) before rolling to a `.N.log` shard. */
export const DEFAULT_LOG_MAX_FILE_BYTES = 20 * 1024 * 1024;
/** Default total directory size quota (200 MiB) per log file family. */
export const DEFAULT_LOG_MAX_TOTAL_BYTES = 200 * 1024 * 1024;

/** Default rotation/retention bounds for the `channels-*` log family. */
export const CHANNELS_LOG_DEFAULTS = {
	prefix: "channels",
	maxBytesPerFile: 10 * 1024 * 1024,
	maxTotalBytes: 50 * 1024 * 1024,
	retentionDays: 14,
} as const;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

function escapePrefix(prefix: string): string {
	return prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildLogFileRegex(prefix: string): RegExp {
	return new RegExp(`^${escapePrefix(prefix)}-(\\d{4}-\\d{2}-\\d{2})(?:\\.(\\d+))?\\.log$`);
}

/**
 * Redaction paths applied to every log entry before serialization so secrets
 * accidentally attached to error/config objects never hit disk.
 */
export const LOG_REDACT_PATHS: string[] = [
	"apiKey",
	"api_key",
	"token",
	"accessToken",
	"access_token",
	"refreshToken",
	"refresh_token",
	"authorization",
	"Authorization",
	"cookie",
	"Cookie",
	"password",
	"secret",
	"appSecret",
	"app_secret",
	"*.apiKey",
	"*.api_key",
	"*.token",
	"*.accessToken",
	"*.access_token",
	"*.refreshToken",
	"*.refresh_token",
	"*.authorization",
	"*.Authorization",
	"*.cookie",
	"*.Cookie",
	"*.password",
	"*.secret",
	"*.appSecret",
	"*.app_secret",
	"headers.authorization",
	"headers.Authorization",
	"headers.cookie",
	"headers.Cookie",
	'headers["x-api-key"]',
	"*.headers.authorization",
	"*.headers.Authorization",
	"*.headers.cookie",
	"*.headers.Cookie",
	'*.headers["x-api-key"]',
];

export interface LogContext {
	requestId?: string;
	sessionId?: string;
	channel?: string;
	turnId?: string;
	runId?: string;
	traceId?: string;
	spanId?: string;
}

const logContextStorage = new AsyncLocalStorage<LogContext>();

function compactContext(ctx: LogContext): LogContext {
	const clean: LogContext = {};
	if (ctx.requestId) clean.requestId = ctx.requestId;
	if (ctx.sessionId) clean.sessionId = ctx.sessionId;
	if (ctx.channel) clean.channel = ctx.channel;
	if (ctx.turnId) clean.turnId = ctx.turnId;
	if (ctx.runId) clean.runId = ctx.runId;
	if (ctx.traceId) clean.traceId = ctx.traceId;
	if (ctx.spanId) clean.spanId = ctx.spanId;
	return clean;
}

/**
 * Run `fn` with structured correlation fields bound to AsyncLocalStorage.
 * Nested calls merge with the outer context; undefined/empty values never erase
 * an outer binding.
 */
export function runWithLogContext<T>(ctx: LogContext, fn: () => T): T {
	const parent = logContextStorage.getStore();
	const merged = { ...parent, ...compactContext(ctx) };
	return logContextStorage.run(merged, fn);
}

/** Return the active log correlation context for the current async execution, if any. */
export function getLogContext(): LogContext | undefined {
	return logContextStorage.getStore();
}

/**
 * Replace the local user's home directory prefix with `~` so log entries never
 * leak OS usernames via absolute filesystem paths.
 */
export function sanitizeHomePath(value: string, homeDir: string = homedir()): string {
	if (!value || !homeDir) return value;
	const normalizedHome = homeDir.replace(/[\\/]+$/, "");
	if (!normalizedHome) return value;
	if (value === normalizedHome) return "~";
	if (value.startsWith(`${normalizedHome}/`) || value.startsWith(`${normalizedHome}\\`)) {
		return `~${value.slice(normalizedHome.length)}`;
	}
	return value;
}

/**
 * Resolve the log directory from INNO_DATA_DIR env var.
 * Falls back to ~/.inno-agent/data/log.
 */
export function getLogDir(): string {
	const dataDir = process.env.INNO_DATA_DIR;
	if (dataDir) return join(dataDir, "log");
	return join(homedir(), ".inno-agent", "data", "log");
}

/**
 * Parse `LOG_RETENTION_DAYS` env var.
 * - Unset / invalid → fallback (default 30)
 * - <= 0 → 0 (disables automatic cleanup)
 */
export function resolveLogRetentionDays(
	raw: string | undefined = process.env.LOG_RETENTION_DAYS,
	fallback: number = DEFAULT_LOG_RETENTION_DAYS,
): number {
	if (raw === undefined || raw.trim() === "") return fallback;
	const parsed = Number.parseInt(raw, 10);
	if (!Number.isFinite(parsed)) return fallback;
	return parsed <= 0 ? 0 : parsed;
}

/**
 * Parse a positive byte-limit env var (`LOG_MAX_FILE_BYTES`, `LOG_MAX_TOTAL_BYTES`).
 * - Unset / invalid → fallback
 * - <= 0 → 0 (disables that limit)
 */
export function resolveLogByteLimit(raw: string | undefined, fallback: number): number {
	if (raw === undefined || raw.trim() === "") return fallback;
	const parsed = Number.parseInt(raw, 10);
	if (!Number.isFinite(parsed)) return fallback;
	return parsed <= 0 ? 0 : parsed;
}

/**
 * Asynchronously delete `<prefix>-YYYY-MM-DD[.N].log` files strictly older than
 * `retentionDays` relative to `referenceDate` (YYYY-MM-DD, UTC).
 * Non-matching files are never touched; IO errors are swallowed so logging
 * never disrupts request handling.
 */
export async function cleanupExpiredLogs(
	dir: string,
	referenceDate: string,
	retentionDays: number,
	prefix = "server",
): Promise<number> {
	if (retentionDays <= 0) return 0;
	const refMs = Date.parse(`${referenceDate}T00:00:00.000Z`);
	if (!Number.isFinite(refMs)) return 0;

	const cutoffMs = refMs - retentionDays * MS_PER_DAY;
	const fileRe = buildLogFileRegex(prefix);
	let removed = 0;

	try {
		const entries = await readdir(dir);
		for (const name of entries) {
			const match = fileRe.exec(name);
			if (!match) continue;
			const fileMs = Date.parse(`${match[1]}T00:00:00.000Z`);
			if (!Number.isFinite(fileMs) || fileMs >= cutoffMs) continue;
			try {
				await unlink(join(dir, name));
				removed += 1;
			} catch {
				// Best-effort cleanup; ignore races or permission errors.
			}
		}
	} catch {
		// Directory missing or unreadable; ignore.
	}

	return removed;
}

/**
 * Enforce an aggregate byte cap (`maxTotalBytes`) across all files belonging to
 * a log family (`<prefix>-YYYY-MM-DD[.N].log`). Deletes oldest non-active
 * shards first so runaway error loops cannot exhaust host disk space.
 */
export async function enforceLogQuota(
	dir: string,
	maxTotalBytes: number,
	prefix = "server",
	activeFileName?: string,
): Promise<number> {
	if (maxTotalBytes <= 0) return 0;
	const fileRe = buildLogFileRegex(prefix);
	const files: Array<{ name: string; date: string; shard: number; size: number }> = [];

	try {
		const entries = await readdir(dir);
		for (const name of entries) {
			const match = fileRe.exec(name);
			if (!match) continue;
			try {
				const info = await stat(join(dir, name));
				if (!info.isFile()) continue;
				files.push({
					name,
					date: match[1],
					shard: match[2] ? Number.parseInt(match[2], 10) : 0,
					size: info.size,
				});
			} catch {
				// File vanished concurrently; skip.
			}
		}
	} catch {
		return 0;
	}

	let totalBytes = files.reduce((sum, f) => sum + f.size, 0);
	if (totalBytes <= maxTotalBytes) return 0;

	// Oldest date first, then lowest shard index first.
	files.sort((a, b) => a.date.localeCompare(b.date) || a.shard - b.shard);

	let removed = 0;
	for (const file of files) {
		if (totalBytes <= maxTotalBytes) break;
		if (activeFileName && file.name === activeFileName) continue;
		try {
			await unlink(join(dir, file.name));
			totalBytes -= file.size;
			removed += 1;
		} catch {
			// Best-effort quota sweep.
		}
	}
	return removed;
}

export interface DailyRotateStreamOptions {
	/** Log file family prefix (default `"server"` → `server-YYYY-MM-DD[.N].log`). */
	prefix?: string;
	resolveDir?: () => string;
	resolveRetentionDays?: () => number;
	resolveMaxBytesPerFile?: () => number;
	resolveMaxTotalBytes?: () => number;
	now?: () => Date;
	onStreamError?: (err: Error) => void;
}

const activeRotateStreams = new Set<DailyRotateStream>();

/**
 * Flush all open rotating log streams cleanly before process shutdown so tail
 * diagnostic lines are persisted on disk.
 */
export async function flushAllLoggers(): Promise<void> {
	await Promise.allSettled([...activeRotateStreams].map((stream) => stream.flush()));
}

/**
 * Writable stream that lazily creates the log directory and file on the
 * first write call, rotates daily and when `maxBytesPerFile` is exceeded
 * (`<prefix>-YYYY-MM-DD[.N].log`), and asynchronously enforces both
 * `retentionDays` and `maxTotalBytes` per file family.
 */
export class DailyRotateStream extends Writable {
	private fileStream: ReturnType<typeof createWriteStream> | null = null;
	/** The date string (YYYY-MM-DD) currently associated with fileStream. */
	private currentDate = "";
	/** Active shard index for `currentDate` (0 → `.log`, N → `.N.log`). */
	private currentShard = 0;
	/** Tracked byte count written into the active shard. */
	private currentBytes = 0;
	private readonly prefix: string;
	private readonly resolveDir: () => string;
	private readonly resolveRetentionDays: () => number;
	private readonly resolveMaxBytesPerFile: () => number;
	private readonly resolveMaxTotalBytes: () => number;
	private readonly now: () => Date;
	private readonly onStreamError?: (err: Error) => void;

	constructor(options: DailyRotateStreamOptions = {}) {
		super();
		this.prefix = options.prefix ?? "server";
		this.resolveDir = options.resolveDir ?? getLogDir;
		this.resolveRetentionDays = options.resolveRetentionDays ?? (() => resolveLogRetentionDays());
		this.resolveMaxBytesPerFile = options.resolveMaxBytesPerFile ?? (() => resolveLogByteLimit(process.env.LOG_MAX_FILE_BYTES, DEFAULT_LOG_MAX_FILE_BYTES));
		this.resolveMaxTotalBytes = options.resolveMaxTotalBytes ?? (() => resolveLogByteLimit(process.env.LOG_MAX_TOTAL_BYTES, DEFAULT_LOG_MAX_TOTAL_BYTES));
		this.now = options.now ?? (() => new Date());
		this.onStreamError = options.onStreamError;
		activeRotateStreams.add(this);
	}

	private fileNameFor(date: string, shard: number): string {
		return shard === 0 ? `${this.prefix}-${date}.log` : `${this.prefix}-${date}.${shard}.log`;
	}

	private findInitialShard(dir: string, date: string, maxBytesPerFile: number): { shard: number; existingBytes: number } {
		let shard = 0;
		while (shard < 10_000) {
			const fullPath = join(dir, this.fileNameFor(date, shard));
			if (!existsSync(fullPath)) {
				return { shard, existingBytes: 0 };
			}
			try {
				const size = statSync(fullPath).size;
				if (maxBytesPerFile <= 0 || size < maxBytesPerFile) {
					return { shard, existingBytes: size };
				}
			} catch {
				return { shard, existingBytes: 0 };
			}
			shard += 1;
		}
		return { shard, existingBytes: 0 };
	}

	private openShard(dir: string, date: string, shard: number, existingBytes: number): boolean {
		if (this.fileStream) {
			this.fileStream.end();
			this.fileStream = null;
		}
		try {
			if (!existsSync(dir)) {
				mkdirSync(dir, { recursive: true });
			}
		} catch (err) {
			this.onStreamError?.(err instanceof Error ? err : new Error(String(err)));
			return false;
		}

		const fileName = this.fileNameFor(date, shard);
		this.currentDate = date;
		this.currentShard = shard;
		this.currentBytes = existingBytes;

		const stream = createWriteStream(join(dir, fileName), { flags: "a" });
		stream.on("error", (err) => {
			if (this.fileStream === stream) {
				this.fileStream = null;
				this.currentDate = "";
				this.currentBytes = 0;
			}
			this.onStreamError?.(err);
		});
		this.fileStream = stream;

		const retentionDays = this.resolveRetentionDays();
		const maxTotalBytes = this.resolveMaxTotalBytes();
		void (async () => {
			if (retentionDays > 0) {
				await cleanupExpiredLogs(dir, date, retentionDays, this.prefix);
			}
			if (maxTotalBytes > 0) {
				await enforceLogQuota(dir, maxTotalBytes, this.prefix, fileName);
			}
		})();
		return true;
	}

	_write(
		chunk: unknown,
		encoding: BufferEncoding,
		callback: (error?: Error | null) => void,
	): void {
		const today = this.now().toISOString().slice(0, 10); // "2026-06-09"
		const chunkBytes = typeof chunk === "string"
			? Buffer.byteLength(chunk, encoding)
			: Buffer.isBuffer(chunk)
				? chunk.byteLength
				: Buffer.byteLength(String(chunk));
		const maxBytesPerFile = this.resolveMaxBytesPerFile();

		// Rotate on first write or day boundary.
		if (!this.fileStream || this.currentDate !== today) {
			const dir = this.resolveDir();
			const { shard, existingBytes } = this.findInitialShard(dir, today, maxBytesPerFile);
			if (!this.openShard(dir, today, shard, existingBytes)) {
				callback();
				return;
			}
		} else if (maxBytesPerFile > 0 && this.currentBytes > 0 && this.currentBytes + chunkBytes > maxBytesPerFile) {
			// Roll over to next same-day shard when exceeding per-file byte cap.
			const dir = this.resolveDir();
			if (!this.openShard(dir, today, this.currentShard + 1, 0)) {
				callback();
				return;
			}
		}

		try {
			this.currentBytes += chunkBytes;
			this.fileStream!.write(chunk, encoding, () => callback());
		} catch (err) {
			this.fileStream = null;
			this.currentDate = "";
			this.currentBytes = 0;
			this.onStreamError?.(err instanceof Error ? err : new Error(String(err)));
			callback();
		}
	}

	/** Flush buffered writes to the active file stream without destroying the writer. */
	flush(): Promise<void> {
		const stream = this.fileStream;
		if (!stream) return Promise.resolve();
		this.fileStream = null;
		this.currentDate = "";
		this.currentBytes = 0;
		return new Promise((resolve) => {
			stream.end(() => resolve());
		});
	}

	_final(callback: (error?: Error | null) => void): void {
		activeRotateStreams.delete(this);
		if (this.fileStream) {
			const stream = this.fileStream;
			this.fileStream = null;
			this.currentBytes = 0;
			stream.end(() => callback());
		} else {
			callback();
		}
	}
}

export interface CreateAppLoggerOptions {
	level?: string;
	stream?: Writable;
	/**
	 * Enable pino-caller source-location stacks. Disabled by default in
	 * production to avoid per-log `new Error().stack` overhead; enable with
	 * `LOG_CALLER=1` or explicit `withCaller: true`.
	 */
	withCaller?: boolean;
	/** Value-level secret & home-path redaction (enabled by default). */
	redactValues?: boolean;
}

const PINO_RESERVED_KEYS: Readonly<Record<string, string>> = {
	level: "payloadLevel",
	time: "payloadTime",
	pid: "payloadPid",
	hostname: "payloadHostname",
};

/**
 * Prevent caller payload objects from overwriting Pino's envelope fields
 * (`level`, `time`, `pid`, `hostname`, or `msg` when a message string is also passed).
 * Zero-allocation fast path when no reserved key is present.
 */
function sanitizeLogArgs(inputArgs: unknown[]): unknown[] {
	const first = inputArgs[0];
	if (typeof first !== "object" || first === null || first instanceof Error || Array.isArray(first)) {
		return inputArgs;
	}
	const record = first as Record<string, unknown>;
	const hasMsgArg = typeof inputArgs[1] === "string";
	let hasCollision = hasMsgArg && Object.hasOwn(record, "msg");
	if (!hasCollision) {
		for (const key of Object.keys(PINO_RESERVED_KEYS)) {
			if (Object.hasOwn(record, key)) {
				hasCollision = true;
				break;
			}
		}
	}
	if (!hasCollision) return inputArgs;

	const safe: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(record)) {
		if (key === "msg" && hasMsgArg) {
			safe.payloadMsg = value;
		} else if (Object.hasOwn(PINO_RESERVED_KEYS, key)) {
			safe[PINO_RESERVED_KEYS[key]] = value;
		} else {
			safe[key] = value;
		}
	}
	return [safe, ...inputArgs.slice(1)];
}

/**
 * Create a Pino logger configured with ISO timestamps, key + value secret
 * redaction, AsyncLocalStorage correlation mixin, and opt-in caller tracking.
 */
export function createAppLogger(options: CreateAppLoggerOptions = {}): pino.Logger {
	const baseStream = options.stream ?? new DailyRotateStream();
	const sink = options.redactValues === false ? baseStream : createRedactingStream(baseStream);
	const raw = pino(
		{
			level: options.level ?? process.env.LOG_LEVEL ?? "info",
			timestamp: pino.stdTimeFunctions.isoTime,
			redact: {
				paths: LOG_REDACT_PATHS,
				censor: "[REDACTED]",
			},
			hooks: {
				logMethod(inputArgs, method) {
					const safeArgs = sanitizeLogArgs(inputArgs);
					return method.apply(this, safeArgs as Parameters<typeof method>);
				},
			},
			mixin(mergeObject) {
				const ctx = logContextStorage.getStore();
				if (!ctx) return {};
				const result: Record<string, unknown> = {};
				for (const [key, value] of Object.entries(ctx)) {
					if (value !== undefined && !(key in mergeObject)) {
						result[key] = value;
					}
				}
				return result;
			},
		},
		sink,
	);
	const enableCaller = options.withCaller ?? (process.env.LOG_CALLER === "1");
	return enableCaller ? pinoCaller(raw) : raw;
}

/**
 * Create an isolated file-family logger (e.g. `channels-YYYY-MM-DD[.N].log`)
 * with its own rotation and disk-quota caps under `<INNO_DATA_DIR>/log/`.
 */
export function createScopedFileLogger(options: {
	prefix: string;
	module?: string;
	maxBytesPerFile?: number;
	maxTotalBytes?: number;
	retentionDays?: number;
	level?: string;
}): pino.Logger {
	const stream = new DailyRotateStream({
		prefix: options.prefix,
		resolveMaxBytesPerFile: () => options.maxBytesPerFile ?? DEFAULT_LOG_MAX_FILE_BYTES,
		resolveMaxTotalBytes: () => options.maxTotalBytes ?? DEFAULT_LOG_MAX_TOTAL_BYTES,
		resolveRetentionDays: () => resolveLogRetentionDays(
			process.env.LOG_RETENTION_DAYS,
			options.retentionDays ?? DEFAULT_LOG_RETENTION_DAYS,
		),
	});
	const appLogger = createAppLogger({ stream, level: options.level });
	return options.module ? appLogger.child({ module: options.module }) : appLogger;
}

/**
 * Shared Pino logger instance for Inno Agent.
 *
 * Log lines are written to `<INNO_DATA_DIR>/log/server-YYYY-MM-DD[.N].log` with
 * daily + size-capped rotation (20 MiB/file, 200 MiB total, 30-day retention).
 */
const logger = createAppLogger();

/**
 * Dedicated file-family logger for external IM channel gateways (Feishu /
 * WeChat / bridge): writes to `<INNO_DATA_DIR>/log/channels-YYYY-MM-DD[.N].log`
 * (10 MiB/file, 50 MiB total, 14-day retention) so reconnect chatter cannot
 * drown out core runtime logs.
 */
export const channelsLogger = createScopedFileLogger({
	prefix: CHANNELS_LOG_DEFAULTS.prefix,
	module: "channels",
	maxBytesPerFile: CHANNELS_LOG_DEFAULTS.maxBytesPerFile,
	maxTotalBytes: CHANNELS_LOG_DEFAULTS.maxTotalBytes,
	retentionDays: CHANNELS_LOG_DEFAULTS.retentionDays,
});

/**
 * Create a module-scoped child logger. Correlation fields (`requestId`,
 * `sessionId`, `channel`, `turnId`, `runId`) are injected automatically via
 * `runWithLogContext`.
 */
export function createLogger(module: string, bindings?: Record<string, unknown>): pino.Logger {
	return logger.child(bindings ? { module, ...bindings } : { module });
}

setFileStoreWarnLogger((contextOrMessage, message) => {
	if (typeof contextOrMessage === "string") {
		logger.warn(contextOrMessage);
	} else {
		logger.warn(contextOrMessage, message ?? "");
	}
});

export { logger };
