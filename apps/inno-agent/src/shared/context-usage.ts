/** Aggregate prompt-cache & cumulative token counters for the session. */
export interface SessionCacheMetrics {
	/** Session cumulative cache hit rate (0-100), or null when no cache activity is reported. */
	hitPercent: number | null;
	/** Cache hit rate (0-100) of the latest valid assistant response, or null when unavailable. */
	latestHitPercent: number | null;
	readTokens: number;
	writeTokens: number;
	inputTokens: number;
	outputTokens: number;
	turns: number;
}

/** In-memory streaming throughput & TTFT telemetry for active sessions. */
export interface SessionSpeedMetrics {
	/** Pure generation speed (tokens/s) of the latest valid assistant response. */
	latestTokensPerSec: number | null;
	/** Token-weighted average generation speed (tokens/s) across recorded responses. */
	avgTokensPerSec: number | null;
	/** Time-to-first-token (ms) of the latest valid assistant response. */
	latestTtftMs: number | null;
	/** Average time-to-first-token (ms) across recorded responses. */
	avgTtftMs: number | null;
	/** Number of recorded timing samples. */
	samples: number;
}

/** Aggregate-only payload: never expose prompt text, tool schemas or message content. */
export interface SessionContextUsage {
	sessionId: string;
	status: "ready" | "pending" | "inactive" | "unavailable";
	source: "sdk" | "estimated";
	/** True when estimated locally right after compaction before the next model response reports exact usage. */
	postCompaction?: boolean;
	tokens: number | null;
	contextWindow: number | null;
	percent: number | null;
	breakdown: Array<{
		id: "system" | "tools" | "messages" | "mcp" | "skills";
		tokens: number;
		percent: number;
	}>;
	cache?: SessionCacheMetrics;
	speed?: SessionSpeedMetrics;
}
