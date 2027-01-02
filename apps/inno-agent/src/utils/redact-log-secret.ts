import { homedir } from "node:os";
import type { Writable } from "node:stream";

const REDACTED = "[REDACTED]";

// Value-level secret patterns applied to serialized log lines and diagnostic
// exports so credentials embedded inside free-form error messages, stack
// traces, or deeply nested objects cannot leak past key-based Pino redaction.
const SECRET_PATTERNS: ReadonlyArray<{ pattern: RegExp; replace: string | ((...args: string[]) => string) }> = [
	// Authorization schemes (Bearer / Basic)
	{
		pattern: /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
		replace: (_m, scheme) => `${scheme} ${REDACTED}`,
	},
	// Well-known provider API key prefixes (OpenAI, Anthropic, DeepSeek, MiniMax, etc.)
	{
		pattern: /\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{16,}\b/g,
		replace: REDACTED,
	},
	// Google API keys
	{
		pattern: /\bAIza[0-9A-Za-z_-]{20,}\b/g,
		replace: REDACTED,
	},
	// GitHub personal / fine-grained / OAuth tokens
	{
		pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
		replace: REDACTED,
	},
	// Slack tokens
	{
		pattern: /\bxox[baprs]-[0-9A-Za-z-]{16,}\b/g,
		replace: REDACTED,
	},
	// JWTs (three base64url segments starting with JSON header `eyJ`)
	{
		pattern: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
		replace: REDACTED,
	},
	// Header-like `x-api-key: <value>` or `authorization: <value>` in free text
	{
		pattern: /\b(x-api-key|api-key|authorization|proxy-authorization)\s*[:=]\s*(?!\[REDACTED\])[^\s"',;}\]]{8,}/gi,
		replace: (_m, key) => `${key}: ${REDACTED}`,
	},
	// Query string / key=value credential parameters (`?key=...`, `&access_token=...`, `app_secret=...`)
	{
		pattern: /([?&;,\s])(api[_-]?key|access[_-]?token|refresh[_-]?token|app[_-]?secret|client[_-]?secret|token|secret|password|key)=(?!\[REDACTED\])([^&\s"',;}\]]{6,})/gi,
		replace: (_m, prefix, key) => `${prefix}${key}=${REDACTED}`,
	},
];

function escapeRegExp(literal: string): string {
	return literal.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Replace occurrences of the local user's home directory path inside arbitrary
 * text (including JSON-escaped Windows paths) with `~` while preserving
 * sibling usernames like `/Users/alice2`.
 */
export function sanitizeHomePathsInText(text: string, homeDir: string = homedir()): string {
	if (!text || !homeDir) return text;
	const normalizedHome = homeDir.replace(/[\\/]+$/, "");
	if (!normalizedHome || normalizedHome.length < 2) return text;

	let result = text;
	const variants = new Set<string>([normalizedHome]);
	if (normalizedHome.includes("\\")) {
		variants.add(normalizedHome.replaceAll("\\", "\\\\"));
		variants.add(normalizedHome.replaceAll("\\", "/"));
	}

	for (const variant of variants) {
		if (!result.includes(variant)) continue;
		const re = new RegExp(`${escapeRegExp(variant)}(?=[\\\\/"'\\s,:;)}\\]\\n\\r]|$)`, "g");
		result = result.replace(re, "~");
	}
	return result;
}

/**
 * Pure value-level log & diagnostic scrubber: masks leaked API keys, Bearer/JWT
 * tokens, query-string secrets, and OS home-directory usernames.
 */
export function redactLogSecrets(text: string, homeDir: string = homedir()): string {
	if (!text) return text;
	let out = sanitizeHomePathsInText(text, homeDir);
	for (const rule of SECRET_PATTERNS) {
		out = typeof rule.replace === "string"
			? out.replace(rule.pattern, rule.replace)
			: out.replace(rule.pattern, rule.replace);
	}
	return out;
}

/**
 * Synchronous Pino-compatible destination wrapper that scrubs serialized log
 * lines with {@link redactLogSecrets} before forwarding directly to `target`
 * without introducing an intermediate async Writable buffer queue.
 */
export function createRedactingStream(
	target: Pick<Writable, "write">,
	homeDir: string = homedir(),
): { write(msg: string): void } {
	return {
		write(msg: string): void {
			target.write(redactLogSecrets(msg, homeDir));
		},
	};
}
