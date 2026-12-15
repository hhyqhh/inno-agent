export type WebLogLevel = "debug" | "info" | "warn" | "error";

export interface WebLogEntry {
	time: string;
	level: WebLogLevel;
	scope: string;
	message: string;
	detail?: string;
}

const MAX_RING_ENTRIES = 200;
const REDACTED = "[REDACTED]";

const CLIENT_SECRET_RULES: ReadonlyArray<[RegExp, string | ((...args: string[]) => string)]> = [
	[/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, (_m, scheme) => `${scheme} ${REDACTED}`],
	[/\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g, REDACTED],
	[/\bAIza[0-9A-Za-z_-]{20,}\b/g, REDACTED],
	[/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, REDACTED],
	[/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, REDACTED],
	[/([?&;,\s])(api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password|key)=(?!\[REDACTED\])([^&\s"',;}\]]{6,})/gi, (_m, prefix, key) => `${prefix}${key}=${REDACTED}`],
];

export function redactClientLogText(text: string): string {
	let out = text;
	for (const [pattern, replacement] of CLIENT_SECRET_RULES) {
		out = typeof replacement === "string" ? out.replace(pattern, replacement) : out.replace(pattern, replacement);
	}
	return out;
}

function formatDetail(args: unknown[]): string | undefined {
	if (args.length === 0) return undefined;
	const parts = args.map((item) => {
		if (item instanceof Error) return item.stack || `${item.name}: ${item.message}`;
		if (typeof item === "string") return item;
		try {
			return JSON.stringify(item);
		} catch {
			return String(item);
		}
	});
	return redactClientLogText(parts.join(" ")).slice(0, 2000);
}

const ringBuffer: WebLogEntry[] = [];

function pushEntry(entry: WebLogEntry): void {
	if (ringBuffer.length >= MAX_RING_ENTRIES) {
		ringBuffer.shift();
	}
	ringBuffer.push(entry);
}

/** Return a shallow copy of recent redacted client log entries for diagnostics export. */
export function getRecentClientLogs(): WebLogEntry[] {
	return [...ringBuffer];
}

/** Clear the in-memory client log ring buffer (primarily for tests). */
export function clearRecentClientLogs(): void {
	ringBuffer.length = 0;
}

function isDevMode(): boolean {
	try {
		return Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV);
	} catch {
		return false;
	}
}

export interface WebLogger {
	debug(message: string, ...args: unknown[]): void;
	info(message: string, ...args: unknown[]): void;
	warn(message: string, ...args: unknown[]): void;
	error(message: string, ...args: unknown[]): void;
}

/**
 * Create a scoped frontend logger (modeled on ZCode's `packages/ui/src/logger.ts`).
 * - `debug` logs only in dev builds and never pollutes production console/ring buffer.
 * - `info` / `warn` / `error` are recorded in a bounded redacted ring buffer so
 *   Settings → About → Export Diagnostics includes recent UI/render failures.
 */
export function createWebLogger(scope: string): WebLogger {
	const prefix = `[${scope}]`;
	const emit = (level: WebLogLevel, message: string, args: unknown[]) => {
		if (level === "debug" && !isDevMode()) return;
		const safeMessage = redactClientLogText(message);
		const detail = formatDetail(args);
		if (level !== "debug") {
			pushEntry({
				time: new Date().toISOString(),
				level,
				scope,
				message: safeMessage,
				...(detail ? { detail } : {}),
			});
		}
		if (level === "error") {
			console.error(prefix, safeMessage, ...args);
		} else if (level === "warn") {
			console.warn(prefix, safeMessage, ...args);
		} else if (level === "info" && isDevMode()) {
			console.info(prefix, safeMessage, ...args);
		} else if (level === "debug") {
			console.debug(prefix, safeMessage, ...args);
		}
	};

	return {
		debug: (message, ...args) => emit("debug", message, args),
		info: (message, ...args) => emit("info", message, args),
		warn: (message, ...args) => emit("warn", message, args),
		error: (message, ...args) => emit("error", message, args),
	};
}

export const webLogger = createWebLogger("inno-web");
