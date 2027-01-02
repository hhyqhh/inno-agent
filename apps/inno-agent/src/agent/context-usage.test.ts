import { afterEach, describe, expect, it, vi } from "vitest";
import { buildContextUsage, clearSessionSpeedMetrics, createLiveContextUsageSampler, getSessionSpeedMetrics, recordSessionSpeedSample } from "./context-usage.js";
import { createPromptObserver } from "./observability-extension.js";

type Input = Parameters<typeof buildContextUsage>[1];
function fixture(overrides: Partial<Input> = {}): Input {
	return {
		getContextUsage: () => ({ tokens: 65700, contextWindow: 262144, percent: 25.06 }),
		systemPrompt: "System instructions. <available_skills>skill list</available_skills>",
		getActiveToolNames: () => ["read", "docs_search"],
		getAllTools: () => [
			{ name: "read", description: "Read a file", parameters: {}, sourceInfo: { path: "builtin" } },
			{ name: "docs_search", description: "Search docs", parameters: {}, sourceInfo: { path: "/node_modules/pi-mcp-adapter/index.ts" } },
			{ name: "disabled", description: "x".repeat(10000), parameters: {}, sourceInfo: { path: "builtin" } },
		] as never,
		messages: [{ role: "assistant", content: [{ type: "text", text: "Hello" }], stopReason: "stop",
			usage: { input: 64000, output: 1700, cacheRead: 0, cacheWrite: 0 } }] as never,
		...overrides,
	};
}

describe("buildContextUsage", () => {
	it("calibrates categories to SDK total without exposing content", () => {
		const result = buildContextUsage("session", fixture());
		expect(result.tokens).toBe(65700);
		expect(result.percent).toBeCloseTo(25.0625, 2);
		expect(result.source).toBe("sdk");
		expect(result.breakdown.reduce((sum, p) => sum + p.tokens, 0)).toBe(result.tokens);
		expect(result.breakdown.find((p) => p.id === "mcp")!.tokens).toBeGreaterThan(0);
		expect(result.breakdown.find((p) => p.id === "skills")!.tokens).toBeGreaterThan(0);
		expect(JSON.stringify(result)).not.toContain("System instructions");
		expect(JSON.stringify(result)).not.toContain("docs_search");
	});
	it("ignores inactive tool schemas", () => {
		const s = fixture();
		expect(buildContextUsage("s", s)).toEqual(buildContextUsage("s", fixture({ getAllTools: () => s.getAllTools().slice(0, 2) })));
	});
	it("estimates post-compaction usage locally from compacted context instead of blocking as pending", () => {
		const result = buildContextUsage("s", fixture({ getContextUsage: () => ({ tokens: null, percent: null, contextWindow: 1000 }) }));
		expect(result.status).toBe("ready");
		expect(result.source).toBe("estimated");
		expect(result.postCompaction).toBe(true);
		expect(result.tokens).toBeGreaterThan(0);
		expect(result.tokens).not.toBe(65700);
		expect(result.breakdown.reduce((sum, p) => sum + p.tokens, 0)).toBe(result.tokens);
	});
	it("includes prompt and schemas before the first provider response", () => {
		const result = buildContextUsage("s", fixture({ messages: [], getContextUsage: () => ({ tokens: 0, percent: 0, contextWindow: 1000 }) }));
		expect(result.source).toBe("estimated");
		expect(result.tokens).toBeGreaterThan(0);
		expect(result.breakdown.find((p) => p.id === "messages")!.tokens).toBe(0);
	});
	it("keeps over-capacity usage and supports empty context", () => {
		expect(buildContextUsage("s", fixture({ getContextUsage: () => ({ tokens: 2000, percent: 200, contextWindow: 1000 }) })).percent).toBe(200);
		const empty = buildContextUsage("s", fixture({ messages: [], systemPrompt: "", getAllTools: () => [] }));
		expect(empty.tokens).toBe(0);
		expect(empty.breakdown.every((p) => p.tokens === 0)).toBe(true);
	});
	it("handles no model and invalid totals", () => {
		expect(buildContextUsage("s", fixture({ getContextUsage: () => undefined })).status).toBe("unavailable");
		expect(buildContextUsage("s", fixture({ getContextUsage: () => ({ tokens: NaN, percent: NaN, contextWindow: 1000 }) })).status).toBe("unavailable");
	});
	it("computes cumulative and latest cache hit rates including cacheWrite in denominator", () => {
		const result = buildContextUsage("s-cache", fixture({
			messages: [
				{ role: "assistant", content: [{ type: "text", text: "turn1" }], stopReason: "stop",
					usage: { input: 200, output: 100, cacheRead: 0, cacheWrite: 800 } },
				{ role: "assistant", content: [{ type: "text", text: "aborted" }], stopReason: "aborted",
					usage: { input: 9999, output: 1, cacheRead: 0, cacheWrite: 0 } },
				{ role: "assistant", content: [{ type: "text", text: "turn2" }], stopReason: "stop",
					usage: { input: 100, output: 150, cacheRead: 900, cacheWrite: 0 } },
			] as never,
		}));
		// Total prompt = (200+800) + (100+900) = 2000; read = 900 => 45.0%
		// Latest prompt = 100 + 900 = 1000; read = 900 => 90.0%
		expect(result.cache).toEqual({
			hitPercent: 45,
			latestHitPercent: 90,
			readTokens: 900,
			writeTokens: 800,
			inputTokens: 300,
			outputTokens: 250,
			turns: 2,
		});
	});
	it("reports null cache hit percent when provider omits cache telemetry", () => {
		const result = buildContextUsage("s-nocache", fixture());
		expect(result.cache).toMatchObject({
			hitPercent: null,
			latestHitPercent: null,
			inputTokens: 64000,
			outputTokens: 1700,
			turns: 1,
		});
	});
	it("tracks weighted streaming speed and TTFT while ignoring ultra-short burst samples", () => {
		clearSessionSpeedMetrics();
		recordSessionSpeedSample("s-speed", { outputTokens: 100, ttftMs: 1200, genDurationMs: 2000 });
		recordSessionSpeedSample("s-speed", { outputTokens: 200, ttftMs: 800, genDurationMs: 2000 });
		// Ultra-short 1-token burst still records TTFT? No, 1 token < min tokens: TTFT counts, speed skipped.
		recordSessionSpeedSample("s-speed", { outputTokens: 1, ttftMs: 1000, genDurationMs: 10 });
		const metrics = getSessionSpeedMetrics("s-speed");
		expect(metrics).toEqual({
			latestTokensPerSec: 100,
			avgTokensPerSec: 75,
			latestTtftMs: 1000,
			avgTtftMs: 1000,
			samples: 3,
		});
		const result = buildContextUsage("s-speed", fixture());
		expect(result.speed).toEqual(metrics);
		clearSessionSpeedMetrics();
	});
	it("uses contextWindowOverride in memory without requiring session model mutation", () => {
		const res = buildContextUsage("s-override", fixture({ getContextUsage: () => ({ tokens: 20000, contextWindow: 100000, percent: 20 }) }), undefined, 200000);
		expect(res.status).toBe("ready");
		expect(res.contextWindow).toBe(200000);
		expect(res.percent).toBeCloseTo(10, 4);

		const cold = buildContextUsage("s-cold", fixture({ messages: [], getContextUsage: () => undefined }), undefined, 128000);
		expect(cold.status).toBe("ready");
		expect(cold.source).toBe("estimated");
		expect(cold.contextWindow).toBe(128000);
	});
	it("uses cumulative provider usage from a partial assistant message while streaming", () => {
		const result = buildContextUsage(
			"s-live",
			fixture({ messages: [], getContextUsage: () => ({ tokens: 65700, contextWindow: 262144, percent: 25.06 }) }),
			undefined,
			262144,
			{ tokens: 68120, contextWindow: 262144, percent: 25.98 },
		);
		expect(result.tokens).toBe(68120);
		expect(result.percent).toBeCloseTo(25.9857, 3);
	});
});

describe("createLiveContextUsageSampler", () => {
	it("samples every turn_start and ignores events that do not change the context", () => {
		const shouldSample = createLiveContextUsageSampler();
		expect(shouldSample("turn_start", 1_000)).toBe(true);
		expect(shouldSample("turn_start", 1_001)).toBe(true);
		expect(shouldSample("agent_start", 10_000)).toBe(false);
		expect(shouldSample("tool_execution_start", 10_000)).toBe(false);
		expect(shouldSample("message_end", 10_000)).toBe(false);
	});

	it("throttles streaming events to the default cadence without delaying the first sample", () => {
		const shouldSample = createLiveContextUsageSampler();
		// Default must stay aligned with the Web client's streaming poll.
		expect(shouldSample("message_update", 10_000)).toBe(true);
		expect(shouldSample("message_update", 10_499)).toBe(false);
		expect(shouldSample("tool_execution_end", 10_499)).toBe(false);
		expect(shouldSample("message_update", 10_500)).toBe(true);
		// A throttled event does not push the window forward.
		expect(shouldSample("message_update", 10_999)).toBe(false);
		expect(shouldSample("message_update", 11_000)).toBe(true);
	});

	it("is a fresh per-turn gate, so a new turn samples its first streaming event immediately", () => {
		const firstTurn = createLiveContextUsageSampler(60_000);
		expect(firstTurn("message_update", 10_000)).toBe(true);
		expect(firstTurn("message_update", 30_000)).toBe(false);
		expect(createLiveContextUsageSampler(60_000)("message_update", 30_001)).toBe(true);
	});
});

describe("createPromptObserver TTFT and speed telemetry", () => {
	afterEach(() => {
		vi.useRealTimers();
		clearSessionSpeedMetrics();
	});

	it("anchors TTFT on pre-request turn boundary rather than post-header assistant message_start", () => {
		vi.useFakeTimers();
		vi.setSystemTime(10_000);
		const observe = createPromptObserver({ promptStartTime: 10_000, sessionId: "s-ttft" });

		observe({ type: "turn_start" } as never);
		// User message flushes 10ms after turn_start, right before streamAssistantResponse.
		vi.advanceTimersByTime(10);
		observe({ type: "message_start", message: { role: "user" } } as never);
		observe({ type: "message_end", message: { role: "user" } } as never);

		// Provider prefill + HTTP header latency: 850ms before assistant message_start.
		vi.advanceTimersByTime(850);
		observe({ type: "message_start", message: { role: "assistant", provider: "p", model: "m" } } as never);

		// First text delta arrives 50ms after HTTP headers (900ms total TTFT).
		vi.advanceTimersByTime(50);
		observe({
			type: "message_update",
			assistantMessageEvent: { type: "text_delta", delta: "Hello" },
		} as never);

		// Pure generation lasts 2000ms for 100 output tokens => 50 tok/s.
		vi.advanceTimersByTime(2_000);
		observe({
			type: "message_end",
			message: {
				role: "assistant",
				stopReason: "stop",
				usage: { input: 500, output: 100, cacheRead: 0, cacheWrite: 0 },
			},
		} as never);

		expect(getSessionSpeedMetrics("s-ttft")).toEqual({
			latestTokensPerSec: 50,
			avgTokensPerSec: 50,
			latestTtftMs: 900,
			avgTtftMs: 900,
			samples: 1,
		});
	});

	it("excludes failed retry backoff and post-assistant tool execution from next turn TTFT", () => {
		vi.useFakeTimers();
		vi.setSystemTime(20_000);
		const observe = createPromptObserver({ promptStartTime: 20_000, sessionId: "s-retry" });

		// Failed attempt followed by 5s retry backoff must not be recorded or bleed into next turn.
		observe({ type: "turn_start" } as never);
		vi.advanceTimersByTime(500);
		observe({ type: "message_start", message: { role: "assistant" } } as never);
		observe({ type: "message_end", message: { role: "assistant", stopReason: "error", usage: { input: 100, output: 0 } } } as never);
		observe({ type: "turn_end", message: { role: "assistant", stopReason: "error" }, toolResults: [] } as never);
		vi.advanceTimersByTime(5_000);

		// Retry attempt succeeds with 600ms TTFT and 1000ms generation for 80 tokens (80 tok/s).
		observe({ type: "turn_start" } as never);
		vi.advanceTimersByTime(550);
		observe({ type: "message_start", message: { role: "assistant" } } as never);
		vi.advanceTimersByTime(50);
		observe({ type: "message_update", assistantMessageEvent: { type: "thinking_delta", delta: "..." } } as never);
		vi.advanceTimersByTime(1_000);
		observe({
			type: "message_end",
			message: { role: "assistant", stopReason: "toolUse", usage: { input: 100, output: 80 } },
		} as never);
		// Tool runs for 3000ms and emits toolResult message_end before turn_end.
		vi.advanceTimersByTime(3_000);
		observe({ type: "message_end", message: { role: "toolResult", toolName: "read" } } as never);
		observe({ type: "turn_end", message: { role: "assistant", stopReason: "toolUse" }, toolResults: [] } as never);

		// Next turn takes 400ms TTFT and 1000ms generation for 120 tokens (120 tok/s).
		observe({ type: "turn_start" } as never);
		vi.advanceTimersByTime(400);
		observe({ type: "message_start", message: { role: "assistant" } } as never);
		observe({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "Done" } } as never);
		vi.advanceTimersByTime(1_000);
		observe({
			type: "message_end",
			message: { role: "assistant", stopReason: "stop", usage: { input: 200, output: 120 } },
		} as never);

		expect(getSessionSpeedMetrics("s-retry")).toEqual({
			latestTokensPerSec: 120,
			avgTokensPerSec: 100,
			latestTtftMs: 400,
			avgTtftMs: 500,
			samples: 2,
		});
	});
});

afterEach(() => {
	clearSessionSpeedMetrics();
});
