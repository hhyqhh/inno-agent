import { AsyncLocalStorage } from "node:async_hooks";
import { createWriteStream, existsSync, mkdirSync } from "node:fs";
import { readdir, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import pino from "pino";
// pino-caller is a CJS module; at runtime its default export is the wrapper
// function, but TypeScript's CJS→ESM interop for this package doesn't expose
// callable signatures on the default. Cast through unknown as a workaround.
import _pinoCaller from "pino-caller";
import { setFileStoreWarnLogger } from "./storage/file-store.js";

const pinoCaller = _pinoCaller as unknown as (logger: pino.Logger) => pino.Logger;

/** Default number of days to retain rotated `server-YYYY-MM-DD.log` files. */
export const DEFAULT_LOG_RETENTION_DAYS = 30;

const SERVER_LOG_FILE_RE = /^server-(\d{4}-\d{2}-\d{2})\.log$/;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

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
}

const logContextStorage = new AsyncLocalStorage<LogContext>();

function compactContext(ctx: LogContext): LogContext {
	const clean: LogContext = {};
	if (ctx.requestId) clean.requestId = ctx.requestId;
	if (ctx.sessionId) clean.sessionId = ctx.sessionId;
	if (ctx.channel) clean.channel = ctx.channel;
	if (ctx.turnId) clean.turnId = ctx.turnId;
	if (ctx.runId) clean.runId = ctx.runId;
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
function getLogDir(): string {
	const dataDir = process.env.INNO_DATA_DIR;
	if (dataDir) return join(dataDir, "log");
	return join(homedir(), ".inno-agent", "data", "log");
}

/**
 * Parse `LOG_RETENTION_DAYS` env var.
 * - Unset / invalid → DEFAULT_LOG_RETENTION_DAYS (30)
 * - <= 0 → 0 (disables automatic cleanup)
 */
export function resolveLogRetentionDays(raw: string | undefined = process.env.LOG_RETENTION_DAYS): number {
	if (raw === undefined || raw.trim() === "") return DEFAULT_LOG_RETENTION_DAYS;
	const parsed = Number.parseInt(raw, 10);
	if (!Number.isFinite(parsed)) return DEFAULT_LOG_RETENTION_DAYS;
	return parsed <= 0 ? 0 : parsed;
}

/**
 * Asynchronously delete `server-YYYY-MM-DD.log` files strictly older than
 * `retentionDays` relative to `referenceDate` (YYYY-MM-DD, UTC).
 * Non-matching files are never touched; IO errors are swallowed so logging
 * never disrupts request handling.
 */
export async function cleanupExpiredLogs(
	dir: string,
	referenceDate: string,
	retentionDays: number,
): Promise<number> {
	if (retentionDays <= 0) return 0;
	const refMs = Date.parse(`${referenceDate}T00:00:00.000Z`);
	if (!Number.isFinite(refMs)) return 0;

	const cutoffMs = refMs - retentionDays * MS_PER_DAY;
	let removed = 0;

	try {
		const entries = await readdir(dir);
		for (const name of entries) {
			const match = SERVER_LOG_FILE_RE.exec(name);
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

export interface DailyRotateStreamOptions {
	resolveDir?: () => string;
	resolveRetentionDays?: () => number;
	now?: () => Date;
	onStreamError?: (err: Error) => void;
}

/**
 * Writable stream that lazily creates the log directory and file on the
 * first write call, rotates to a new file each day, and asynchronously cleans
 * up expired log files on rotation.
 *
 * - Directory and file are NOT created at process startup — they only
 *   come into existence when the first log line is actually written.
 * - Each write checks whether the current date matches the active file's
 *   date; if the day has changed the old stream is closed and a new file
 *   named `server-YYYY-MM-DD.log` is opened.
 * - Stream errors (e.g. ENOSPC / EACCES) are caught so logging never crashes
 *   the host process; the handle is cleared so subsequent writes can recover.
 */
export class DailyRotateStream extends Writable {
	private fileStream: ReturnType<typeof createWriteStream> | null = null;
	/** The date string (YYYY-MM-DD) currently associated with fileStream. */
	private currentDate = "";
	private readonly resolveDir: () => string;
	private readonly resolveRetentionDays: () => number;
	private readonly now: () => Date;
	private readonly onStreamError?: (err: Error) => void;

	constructor(options: DailyRotateStreamOptions = {}) {
		super();
		this.resolveDir = options.resolveDir ?? getLogDir;
		this.resolveRetentionDays = options.resolveRetentionDays ?? resolveLogRetentionDays;
		this.now = options.now ?? (() => new Date());
		this.onStreamError = options.onStreamError;
	}

	_write(
		chunk: unknown,
		encoding: BufferEncoding,
		callback: (error?: Error | null) => void,
	): void {
		const today = this.now().toISOString().slice(0, 10); // "2026-06-09"

		// Rotate when the day changes (or on first write).
		if (!this.fileStream || this.currentDate !== today) {
			if (this.fileStream) {
				this.fileStream.end();
				this.fileStream = null;
			}

			const dir = this.resolveDir();
			try {
				if (!existsSync(dir)) {
					mkdirSync(dir, { recursive: true });
				}
			} catch (err) {
				this.onStreamError?.(err instanceof Error ? err : new Error(String(err)));
				callback();
				return;
			}

			this.currentDate = today;
			const stream = createWriteStream(join(dir, `server-${today}.log`), { flags: "a" });
			stream.on("error", (err) => {
				if (this.fileStream === stream) {
					this.fileStream = null;
					this.currentDate = "";
				}
				this.onStreamError?.(err);
			});
			this.fileStream = stream;

			const retentionDays = this.resolveRetentionDays();
			if (retentionDays > 0) {
				void cleanupExpiredLogs(dir, today, retentionDays);
			}
		}

		try {
			this.fileStream.write(chunk, encoding, () => callback());
		} catch (err) {
			this.fileStream = null;
			this.currentDate = "";
			this.onStreamError?.(err instanceof Error ? err : new Error(String(err)));
			callback();
		}
	}

	_final(callback: (error?: Error | null) => void): void {
		if (this.fileStream) {
			const stream = this.fileStream;
			this.fileStream = null;
			stream.end(() => callback());
		} else {
			callback();
		}
	}
}

export interface CreateAppLoggerOptions {
	level?: string;
	stream?: Writable;
	withCaller?: boolean;
}

/**
 * Create a Pino logger configured with ISO timestamps, secret redaction,
 * AsyncLocalStorage correlation mixin, and optional caller location tracking.
 */
export function createAppLogger(options: CreateAppLoggerOptions = {}): pino.Logger {
	const raw = pino(
		{
			level: options.level ?? process.env.LOG_LEVEL ?? "info",
			timestamp: pino.stdTimeFunctions.isoTime,
			redact: {
				paths: LOG_REDACT_PATHS,
				censor: "[REDACTED]",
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
		options.stream ?? new DailyRotateStream(),
	);
	return options.withCaller === false ? raw : pinoCaller(raw);
}

/**
 * Shared Pino logger instance for Inno Agent.
 *
 * Wrapped with {@link pinoCaller} to automatically record the TS source
 * location (file path + line number) for every log entry. Log lines are
 * written to `<INNO_DATA_DIR>/log/server-YYYY-MM-DD.log` with daily
 * rotation and 30-day retention (configurable via `LOG_RETENTION_DAYS`).
 */
const logger = createAppLogger();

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
