/**
 * Normalized turn event & protocol error definitions.
 *
 * One canonical event shape emitted by any runtime (in-process or worker
 * subprocess) and projected cleanly into Web SSE (`StreamRegistry`).
 */
import { piEventToSseEvent } from "../chat/pi-sse-mapper.js";

export type ProtocolErrorCode =
	| "INVALID_REQUEST"
	| "NOT_FOUND"
	| "PERMISSION_DENIED"
	| "CONFLICT"
	| "TIMEOUT"
	| "ABORTED"
	| "RUNTIME_UNAVAILABLE"
	| "INTERNAL";

export type NormalizedTurnEvent = Record<string, unknown> & { type: string };

/**
 * Project a raw PI SDK runtime event into a normalized SSE-compatible turn event.
 * Delegates to `piEventToSseEvent` so existing Web UI contracts remain identical.
 */
export function normalizePiEvent(event: unknown): NormalizedTurnEvent | null {
	const mapped = piEventToSseEvent(event);
	if (!mapped || typeof mapped !== "object" || typeof (mapped as { type?: unknown }).type !== "string") {
		return null;
	}
	return mapped as NormalizedTurnEvent;
}
