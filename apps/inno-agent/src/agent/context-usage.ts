import { estimateTokens, type AgentSession, type AgentSessionEvent, type ContextUsage } from "@earendil-works/pi-coding-agent";
import type { SessionCacheMetrics, SessionContextUsage, SessionSpeedMetrics } from "../shared/context-usage.js";

type ContextSession = Pick<AgentSession, "getContextUsage" | "systemPrompt" | "messages" | "getAllTools" | "getActiveToolNames">;

const MAX_TRACKED_SPEED_SESSIONS = 64;
const MIN_SPEED_OUTPUT_TOKENS = 2;
const MIN_SPEED_DURATION_MS = 80;

interface SpeedBucket {
	totalOutputTokens: number;
	totalGenMs: number;
	speedSamples: number;
	latestTokensPerSec: number | null;
	totalTtftMs: number;
	ttftSamples: number;
	latestTtftMs: number | null;
}

const speedBuckets = new Map<string, SpeedBucket>();

function roundOneDecimal(value: number): number {
	return Math.round(value * 10) / 10;
}

export interface SpeedSampleInput {
	outputTokens: number;
	ttftMs: number;
	genDurationMs: number;
}

/** Record streaming timing for one valid assistant response (in-memory LRU per session). */
export function recordSessionSpeedSample(sessionId: string, sample: SpeedSampleInput): void {
	if (!sessionId) return;
	const hasTtft = Number.isFinite(sample.ttftMs) && sample.ttftMs >= 0;
	const hasSpeed = Number.isFinite(sample.outputTokens) && sample.outputTokens >= MIN_SPEED_OUTPUT_TOKENS
		&& Number.isFinite(sample.genDurationMs) && sample.genDurationMs >= MIN_SPEED_DURATION_MS;
	if (!hasTtft && !hasSpeed) return;

	let bucket = speedBuckets.get(sessionId);
	if (bucket) {
		speedBuckets.delete(sessionId);
	} else {
		bucket = {
			totalOutputTokens: 0,
			totalGenMs: 0,
			speedSamples: 0,
			latestTokensPerSec: null,
			totalTtftMs: 0,
			ttftSamples: 0,
			latestTtftMs: null,
		};
	}

	if (hasTtft) {
		const ttft = Math.round(sample.ttftMs);
		bucket.totalTtftMs += ttft;
		bucket.ttftSamples += 1;
		bucket.latestTtftMs = ttft;
	}
	if (hasSpeed) {
		bucket.totalOutputTokens += sample.outputTokens;
		bucket.totalGenMs += sample.genDurationMs;
		bucket.speedSamples += 1;
		bucket.latestTokensPerSec = roundOneDecimal(sample.outputTokens / (sample.genDurationMs / 1000));
	}

	speedBuckets.set(sessionId, bucket);
	while (speedBuckets.size > MAX_TRACKED_SPEED_SESSIONS) {
		const oldest = speedBuckets.keys().next().value;
		if (oldest === undefined) break;
		speedBuckets.delete(oldest);
	}
}

export function getSessionSpeedMetrics(sessionId: string): SessionSpeedMetrics | undefined {
	const bucket = speedBuckets.get(sessionId);
	if (!bucket || (bucket.speedSamples === 0 && bucket.ttftSamples === 0)) return undefined;
	return {
		latestTokensPerSec: bucket.latestTokensPerSec,
		avgTokensPerSec: bucket.totalGenMs > 0 ? roundOneDecimal(bucket.totalOutputTokens / (bucket.totalGenMs / 1000)) : null,
		latestTtftMs: bucket.latestTtftMs,
		avgTtftMs: bucket.ttftSamples > 0 ? Math.round(bucket.totalTtftMs / bucket.ttftSamples) : null,
		samples: Math.max(bucket.speedSamples, bucket.ttftSamples),
	};
}

export function clearSessionSpeedMetrics(sessionId?: string): void {
	if (sessionId) speedBuckets.delete(sessionId);
	else speedBuckets.clear();
}

function finiteNonNeg(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function summarizeCacheMetrics(messages: ContextSession["messages"]): SessionCacheMetrics | undefined {
	let inputTokens = 0;
	let outputTokens = 0;
	let readTokens = 0;
	let writeTokens = 0;
	let turns = 0;
	let latestInput = 0;
	let latestRead = 0;
	let latestWrite = 0;

	for (const m of messages) {
		if (m.role !== "assistant" || m.stopReason === "error" || m.stopReason === "aborted") continue;
		const usage = m.usage;
		if (!usage) continue;
		const input = finiteNonNeg(usage.input);
		const output = finiteNonNeg(usage.output);
		const cacheRead = finiteNonNeg(usage.cacheRead);
		const cacheWrite = finiteNonNeg(usage.cacheWrite);
		if (input + output + cacheRead + cacheWrite <= 0) continue;

		inputTokens += input;
		outputTokens += output;
		readTokens += cacheRead;
		writeTokens += cacheWrite;
		turns += 1;
		latestInput = input;
		latestRead = cacheRead;
		latestWrite = cacheWrite;
	}

	if (turns === 0) return undefined;
	// Standard prompt-cache formula: cacheRead / (input + cacheRead + cacheWrite).
	// When neither reads nor writes were reported across the whole session, return null
	// instead of a misleading 0% for providers/gateways that omit cache telemetry.
	const hasCacheActivity = readTokens > 0 || writeTokens > 0;
	const totalPrompt = inputTokens + readTokens + writeTokens;
	const latestPrompt = latestInput + latestRead + latestWrite;
	return {
		hitPercent: hasCacheActivity && totalPrompt > 0 ? roundOneDecimal((readTokens / totalPrompt) * 100) : null,
		latestHitPercent: hasCacheActivity && latestPrompt > 0 ? roundOneDecimal((latestRead / latestPrompt) * 100) : null,
		readTokens: Math.round(readTokens),
		writeTokens: Math.round(writeTokens),
		inputTokens: Math.round(inputTokens),
		outputTokens: Math.round(outputTokens),
		turns,
	};
}

export function unavailableContextUsage(sessionId: string, status: "inactive" | "unavailable"): SessionContextUsage {
	return { sessionId, status, source: "sdk", tokens: null, contextWindow: null, percent: null, breakdown: [] };
}

/** Categories are heuristic weights, calibrated to the SDK's current context total.
 * Tool results stay in messages; tool schemas are counted only once. MCP attribution
 * uses extension provenance as well as names (direct MCP tools can have any prefix).
 */
export function buildContextUsage(
	sessionId: string,
	session: ContextSession,
	speedOverride?: SessionSpeedMetrics,
	contextWindowOverride?: number,
	contextUsageOverride?: ContextUsage,
): SessionContextUsage {
	const usage = contextUsageOverride ?? session.getContextUsage();
	const contextWindow =
		typeof contextWindowOverride === "number" && Number.isFinite(contextWindowOverride) && contextWindowOverride > 0
			? contextWindowOverride
			: usage?.contextWindow;
	if (!contextWindow || !Number.isFinite(contextWindow) || contextWindow <= 0) {
		return unavailableContextUsage(sessionId, "unavailable");
	}
	const base = { sessionId, contextWindow };
	const postCompaction = usage ? usage.tokens === null : false;
	// After compaction, Pi SDK returns tokens: null until the next LLM response
	// reports exact usage. Estimate locally from the compacted messages, system
	// prompt, and active tool schemas so the ring and popover stay immediately
	// usable instead of showing a misleading "waiting" state.
	if (
		postCompaction
		&& (
			typeof session.systemPrompt !== "string"
			|| !Array.isArray(session.messages)
			|| typeof session.getActiveToolNames !== "function"
			|| typeof session.getAllTools !== "function"
		)
	) {
		return { ...base, status: "pending", source: "sdk", tokens: null, percent: null, breakdown: [] };
	}
	const weights = { system: 0, tools: 0, messages: 0, mcp: 0, skills: 0 };
	const estimateText = (text: string) => Math.ceil(text.length / 4);
	const prompt = session.systemPrompt.replace(/<available_skills>[\s\S]*?<\/available_skills>/g, (block) => {
		weights.skills += estimateText(block);
		return "";
	});
	weights.system = estimateText(prompt);
	const active = new Set(session.getActiveToolNames());
	for (const tool of session.getAllTools()) {
		if (!active.has(tool.name)) continue;
		const provenance = `${tool.sourceInfo?.path ?? ""} ${tool.sourceInfo?.source ?? ""}`;
		const category = /^mcp(?:_|$)/i.test(tool.name) || /pi-mcp-adapter/.test(provenance) ? "mcp" : "tools";
		weights[category] += estimateText(JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.parameters }));
	}
	for (const message of session.messages) weights.messages += estimateTokens(message);
	const entries = Object.entries(weights) as Array<[keyof typeof weights, number]>;
	const weightTotal = entries.reduce((sum, [, value]) => sum + value, 0);
	// Before the first successful provider response (or right after compaction,
	// when the SDK reports tokens: null), estimate from system prompt, schemas,
	// and current messages so the breakdown reflects actual context occupancy.
	const cache = summarizeCacheMetrics(session.messages);
	const hasUsage = Boolean(usage && !postCompaction && (cache !== undefined || contextUsageOverride !== undefined));
	const rawTotal = hasUsage ? usage!.tokens! : weightTotal;
	if (!Number.isFinite(rawTotal) || rawTotal < 0) return unavailableContextUsage(sessionId, "unavailable");
	const tokens = Math.round(rawTotal);
	// Largest-remainder allocation keeps the category tokens equal to the total.
	const parts = entries.map(([id, weight]) => {
		const exact = weightTotal ? tokens * weight / weightTotal : (id === "messages" ? tokens : 0);
		return { id, tokens: Math.floor(exact), remainder: exact - Math.floor(exact) };
	});
	let remaining = tokens - parts.reduce((sum, part) => sum + part.tokens, 0);
	for (const part of [...parts].sort((a, b) => b.remainder - a.remainder)) {
		if (remaining-- > 0) part.tokens++;
	}
	const speed = speedOverride ?? getSessionSpeedMetrics(sessionId);
	return {
		...base, status: "ready", source: hasUsage ? "sdk" : "estimated", tokens,
		...(postCompaction ? { postCompaction: true } : {}),
		percent: tokens / contextWindow * 100,
		breakdown: parts.map(({ id, tokens }) => ({ id, tokens, percent: tokens / contextWindow * 100 })),
		...(cache ? { cache } : {}),
		...(speed ? { speed } : {}),
	};
}

/**
 * Cadence for the live context snapshots a worker attaches to `turn:event`
 * while the assistant streams. The Web client only reads these from the
 * master's in-memory cache, polling at `STREAMING_REFRESH_INTERVAL_MS` in
 * `useContextUsage.ts`; sampling any faster spends worker CPU on snapshots
 * nobody observes, because every sample re-estimates the system prompt, all
 * active tool schemas and every message to allocate the breakdown.
 */
const LIVE_CONTEXT_USAGE_INTERVAL_MS = 500;

const LIVE_CONTEXT_USAGE_EVENT_TYPES = new Set<AgentSessionEvent["type"]>(["turn_start", "message_update", "tool_execution_end"]);

/**
 * Per-turn gate deciding which streamed events carry a live context snapshot.
 * `turn_start` always samples so the ring reflects the prompt immediately;
 * the high-frequency streaming events are throttled to the interval.
 */
export function createLiveContextUsageSampler(intervalMs = LIVE_CONTEXT_USAGE_INTERVAL_MS) {
	let lastSampleAt = Number.NEGATIVE_INFINITY;
	return (eventType: AgentSessionEvent["type"], now = Date.now()): boolean => {
		if (!LIVE_CONTEXT_USAGE_EVENT_TYPES.has(eventType)) return false;
		if (eventType !== "turn_start" && now - lastSampleAt < intervalMs) return false;
		lastSampleAt = now;
		return true;
	};
}
