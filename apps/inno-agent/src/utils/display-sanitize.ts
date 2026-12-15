/**
 * Display/wire-layer sanitization for tool-call results (modeled on
 * MiniMax-AI/minimax-code's `packages/agent-core/src/event-bridge/display-sanitize.ts`).
 *
 * PI's `read`, `office_render_document`, and `computer_use` tools return inline
 * multimodal blocks `{ type: "image", data: <base64>, mimeType: "image/*" }`.
 * PI needs those blocks intact inside its in-memory `messages` array so the LLM
 * can inspect them, but forwarding raw 3-4 MB base64 strings over worker IPC,
 * SSE streams, or `state.db`/`traces.json` bloats wire traffic and freezes the
 * renderer (and naive JSON truncation destroys sibling `text`/`details` fields).
 *
 * Guarantees:
 * - Never mutates the original PI tool result object.
 * - Drops inline binary content blocks (`image`/`video`/`audio`/`file` or
 *   heuristic >1 KiB base64 `data` fields) from the display copy.
 * - Preserves `text` blocks and `details` metadata intact.
 */

const INLINE_BINARY_THRESHOLD = 1024;
const BASE64_SAMPLE_RE = /^[A-Za-z0-9+/_=\s-]+$/;

function isLikelyBase64(input: string): boolean {
	if (!input.length) return false;
	const sample = input.length > 256 ? input.slice(0, 256) : input;
	return BASE64_SAMPLE_RE.test(sample);
}

export function isInlineBinaryContentBlock(block: unknown): boolean {
	if (!block || typeof block !== "object") return false;
	const rec = block as Record<string, unknown>;
	const data = rec.data;
	if (typeof data !== "string") return false;
	const type = typeof rec.type === "string" ? rec.type.toLowerCase() : "";
	if (type === "image" || type === "video" || type === "audio" || type === "file") {
		return true;
	}
	if (data.length >= INLINE_BINARY_THRESHOLD && isLikelyBase64(data)) {
		return true;
	}
	return false;
}

function cloneSafe<T>(value: T): T {
	try {
		return structuredClone(value);
	} catch {
		try {
			return JSON.parse(JSON.stringify(value)) as T;
		} catch {
			return value;
		}
	}
}

/**
 * Return a non-mutating display copy of a tool `result` / `partialResult`
 * with inline binary content blocks stripped while preserving text & details.
 */
export function sanitizeDisplayToolResult(result: unknown): unknown {
	if (!result || typeof result !== "object") return result;
	if (Array.isArray(result)) {
		let changed = false;
		const filtered = result.filter((item) => {
			if (isInlineBinaryContentBlock(item)) {
				changed = true;
				return false;
			}
			return true;
		});
		return changed ? cloneSafe(filtered) : result;
	}
	const rec = result as Record<string, unknown>;
	if (!Array.isArray(rec.content)) return result;
	let removedCount = 0;
	const kept: unknown[] = [];
	for (const block of rec.content) {
		if (isInlineBinaryContentBlock(block)) {
			removedCount += 1;
			continue;
		}
		kept.push(block);
	}
	if (removedCount === 0) return result;
	const clonedDetails = rec.details !== undefined ? cloneSafe(rec.details) : undefined;
	return {
		...rec,
		content: cloneSafe(kept),
		...(clonedDetails !== undefined ? { details: clonedDetails } : {}),
	};
}

/**
 * Strip inline binary payloads from PI runtime tool events before serializing
 * across Worker IPC or SSE streams without mutating the original PI event.
 */
export function sanitizeDisplayPiEvent<T>(event: T): T {
	if (!event || typeof event !== "object") return event;
	const rec = event as Record<string, unknown>;
	if (rec.type === "tool_execution_end" && "result" in rec) {
		const sanitized = sanitizeDisplayToolResult(rec.result);
		if (sanitized !== rec.result) return { ...rec, result: sanitized } as T;
	} else if (rec.type === "tool_execution_update" && "partialResult" in rec) {
		const sanitized = sanitizeDisplayToolResult(rec.partialResult);
		if (sanitized !== rec.partialResult) return { ...rec, partialResult: sanitized } as T;
	}
	return event;
}
