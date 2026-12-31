import { describe, expect, it, vi } from "vitest";
import type { PromptRunOutcome } from "./prompt-queue.js";
import {
	DEFAULT_PROVIDER_COOLDOWN_MS,
	DEFAULT_PROVIDER_FAILURE_THRESHOLD,
	isHardProviderFailure,
	ProviderCircuitBreaker,
	ProviderCircuitOpenError,
} from "./provider-circuit-breaker.js";
import { executePoolTurn } from "./worker-pool-ipc.js";
import type { WorkerRecord } from "./worker-pool-types.js";

function fakeWorkerWithTurnResult(
	result: { status: "completed" | "aborted" | "error"; fullText: string; errorMessage?: string; reason?: string },
	onSend?: () => void,
): WorkerRecord {
	const record: WorkerRecord = {
		id: "w-cb",
		child: {
			connected: true,
			killed: false,
			send: () => {
				onSend?.();
				queueMicrotask(() => {
					const active = record.activeTurn;
					if (active) {
						record.activeTurn = null;
						active.resolve(result);
					}
				});
				return true;
			},
		} as unknown as WorkerRecord["child"],
		ready: true,
		readyPromise: Promise.resolve(),
		busy: true,
		activeLane: "interactive",
		stale: false,
		lastSessionId: "s-cb",
		lastUsedAt: 0,
		idleTimer: null,
		activeTurn: null,
		pendingOps: new Map(),
		pendingSteers: new Map(),
		exited: false,
	};
	return record;
}

describe("isHardProviderFailure", () => {
	it.each([
		"HTTP 500 Internal Server Error",
		"status: 502 Bad Gateway",
		"503 Service Unavailable",
		"error=504 Gateway Timeout",
		"overloaded_error: provider overloaded",
		"401 Unauthorized",
		"Invalid API key provided",
		"invalid_api_key",
		"incorrect api key",
		"authentication failed",
		"connect ECONNREFUSED 127.0.0.1:443",
		"read ECONNRESET",
		"getaddrinfo ENOTFOUND api.example.com",
		"getaddrinfo EAI_AGAIN api.example.com",
		"request ETIMEDOUT",
		"TypeError: fetch failed",
		"network error while streaming",
		"socket hang up",
	])("returns true for hard failure: %s", (msg) => {
		expect(isHardProviderFailure(msg)).toBe(true);
	});

	it.each([
		undefined,
		"",
		"   ",
		"AbortError: The operation was aborted",
		"Request cancelled by client",
		"stopped by user",
		"已取消",
		"429 Too Many Requests",
		"rate limit exceeded",
		"rate_limit_error",
		"quota exceeded for current billing period",
		"context length exceeded",
		"context_length_exceeded",
		"maximum context length is 128000",
		"too many tokens in prompt",
		"413 Payload Too Large",
		"image input is not supported by this model",
		"multimodal content rejected",
		"400 Bad Request",
		"404 model_not_found",
		"422 invalid_request",
		"resource not found",
		"unsupported parameter",
		"429 rate limit after network error",
		"request aborted: HTTP 503",
		"400 bad request on image 500",
		"request took 500ms",
		"Worker disconnected before turn dispatch",
	])("returns false for excluded or non-hard failure: %s", (msg) => {
		expect(isHardProviderFailure(msg)).toBe(false);
	});
});

describe("ProviderCircuitBreaker", () => {
	it("opens on the 5th consecutive hard failure and isolates providers", () => {
		let now = 1_000;
		const breaker = new ProviderCircuitBreaker({ now: () => now });
		expect(DEFAULT_PROVIDER_FAILURE_THRESHOLD).toBe(5);
		expect(DEFAULT_PROVIDER_COOLDOWN_MS).toBe(30_000);

		breaker.acquire(undefined);
		breaker.recordFailure(undefined, "HTTP 503");

		for (let i = 0; i < 4; i++) {
			breaker.recordFailure("openai", "HTTP 503 Service Unavailable");
			expect(breaker.isOpen("openai")).toBe(false);
		}
		// Non-hard errors must not trip or increment toward opening.
		breaker.recordFailure("openai", "429 Too Many Requests");
		breaker.recordFailure("openai", "AbortError: aborted");
		breaker.recordFailure("openai", "image unsupported");
		breaker.recordFailure("openai", "400 Bad Request");
		expect(breaker.isOpen("openai")).toBe(false);

		breaker.recordFailure("openai", "HTTP 502 Bad Gateway");
		expect(breaker.isOpen("openai")).toBe(true);
		expect(breaker.isOpen("anthropic")).toBe(false);
		expect(breaker.acquire("anthropic")).toEqual({ isProbe: false });

		let thrown: unknown;
		try {
			breaker.acquire("openai");
		} catch (err) {
			thrown = err;
		}
		expect(thrown).toBeInstanceOf(ProviderCircuitOpenError);
		expect((thrown as ProviderCircuitOpenError).provider).toBe("openai");
		expect((thrown as ProviderCircuitOpenError).retryAfterMs).toBe(30_000);

		now += 29_999;
		expect(() => breaker.acquire("openai")).toThrow(ProviderCircuitOpenError);
	});

	it("allows exactly one half-open probe after cooldown and handles success, hard failure, non-hard failure, and release", () => {
		let now = 10_000;
		const breaker = new ProviderCircuitBreaker({
			failureThreshold: 2,
			cooldownMs: 5_000,
			now: () => now,
		});

		breaker.recordFailure("openai", "HTTP 500");
		breaker.recordFailure("openai", "HTTP 500");
		expect(breaker.isOpen("openai")).toBe(true);

		// Cooldown elapsed: only the first caller gets the probe slot.
		now += 5_000;
		expect(breaker.acquire("openai")).toEqual({ isProbe: true });
		expect(() => breaker.acquire("openai")).toThrow(ProviderCircuitOpenError);

		// Non-hard failure releases the probe slot without extending cooldown.
		breaker.recordFailure("openai", "429 Too Many Requests", true);
		expect(breaker.acquire("openai")).toEqual({ isProbe: true });

		// Explicit releaseProbe (e.g. abort) also clears halfOpenInFlight.
		breaker.releaseProbe("openai", true);
		expect(breaker.acquire("openai")).toEqual({ isProbe: true });

		// Hard failure on probe re-opens for another cooldown window.
		breaker.recordFailure("openai", "ECONNREFUSED", true);
		expect(breaker.isOpen("openai")).toBe(true);
		now += 4_999;
		expect(() => breaker.acquire("openai")).toThrow(ProviderCircuitOpenError);

		// Success closes the circuit completely.
		now += 1;
		expect(breaker.acquire("openai")).toEqual({ isProbe: true });
		breaker.recordSuccess("openai");
		expect(breaker.isOpen("openai")).toBe(false);
		expect(breaker.acquire("openai")).toEqual({ isProbe: false });
		expect(breaker.acquire("openai")).toEqual({ isProbe: false });
	});

	it("resets a single provider or all providers immediately", () => {
		const breaker = new ProviderCircuitBreaker({ failureThreshold: 1, cooldownMs: 60_000 });
		breaker.recordFailure("p1", "401 Unauthorized");
		breaker.recordFailure("p2", "HTTP 503");
		expect(breaker.isOpen("p1")).toBe(true);
		expect(breaker.isOpen("p2")).toBe(true);

		breaker.reset("p1");
		expect(breaker.isOpen("p1")).toBe(false);
		expect(breaker.isOpen("p2")).toBe(true);

		breaker.reset();
		expect(breaker.isOpen("p2")).toBe(false);
	});
});

describe("executePoolTurn with ProviderCircuitBreaker", () => {
	it("fails fast with outcome=error and releases worker when breaker is open", async () => {
		const breaker = new ProviderCircuitBreaker({ failureThreshold: 1, cooldownMs: 60_000 });
		breaker.recordFailure("openai", "HTTP 503");
		const releaseWorker = vi.fn();
		const onSend = vi.fn();
		const worker = fakeWorkerWithTurnResult({ status: "completed", fullText: "unused" }, onSend);
		let capturedOutcome: PromptRunOutcome | undefined;

		await expect(
			executePoolTurn({
				mode: "prompt",
				sessionId: "s-open",
				sessionPath: "/tmp/s-open.jsonl",
				prompt: "hi",
				onEvent: () => {},
				lifecycle: {
					token: "tok-open",
					onFinish: (outcome) => {
						capturedOutcome = outcome;
					},
					onFinalizeFailure: () => {},
				},
				acquireWorker: async () => worker,
				releaseWorker,
				resolveTargetModel: () => ({ provider: "openai", modelId: "gpt-4o" }),
				providerBreaker: breaker,
				registerActiveTurn: () => {},
				unregisterActiveTurn: () => {},
			}),
		).rejects.toBeInstanceOf(ProviderCircuitOpenError);

		expect(onSend).not.toHaveBeenCalled();
		expect(releaseWorker).toHaveBeenCalledTimes(1);
		expect(capturedOutcome?.type).toBe("error");
	});

	it("releases half-open probe when turn is aborted, then closes on successful probe", async () => {
		let now = 1_000;
		const breaker = new ProviderCircuitBreaker({ failureThreshold: 1, cooldownMs: 5_000, now: () => now });
		breaker.recordFailure("openai", "HTTP 503");
		now += 5_000;

		const abortedWorker = fakeWorkerWithTurnResult({ status: "aborted", fullText: "", reason: "user_stop" });
		await executePoolTurn({
			mode: "prompt",
			sessionId: "s-abort",
			sessionPath: "/tmp/s-abort.jsonl",
			prompt: "probe-1",
			onEvent: () => {},
			acquireWorker: async () => abortedWorker,
			releaseWorker: () => {},
			resolveTargetModel: () => ({ provider: "openai", modelId: "gpt-4o" }),
			providerBreaker: breaker,
			registerActiveTurn: () => {},
			unregisterActiveTurn: () => {},
		});

		// Probe token must be released so the next call can acquire a probe immediately.
		const okWorker = fakeWorkerWithTurnResult({ status: "completed", fullText: "ok" });
		const text = await executePoolTurn({
			mode: "prompt",
			sessionId: "s-ok",
			sessionPath: "/tmp/s-ok.jsonl",
			prompt: "probe-2",
			onEvent: () => {},
			acquireWorker: async () => okWorker,
			releaseWorker: () => {},
			resolveTargetModel: () => ({ provider: "openai", modelId: "gpt-4o" }),
			providerBreaker: breaker,
			registerActiveTurn: () => {},
			unregisterActiveTurn: () => {},
		});

		expect(text).toBe("ok");
		expect(breaker.isOpen("openai")).toBe(false);
		expect(breaker.acquire("openai")).toEqual({ isProbe: false });
	});

	it("re-opens circuit when a half-open probe ends with a hard error", async () => {
		let now = 1_000;
		const breaker = new ProviderCircuitBreaker({ failureThreshold: 1, cooldownMs: 5_000, now: () => now });
		breaker.recordFailure("openai", "HTTP 503");
		now += 5_000;

		const failWorker = fakeWorkerWithTurnResult({
			status: "error",
			fullText: "",
			errorMessage: "HTTP 502 Bad Gateway",
		});
		await expect(
			executePoolTurn({
				mode: "prompt",
				sessionId: "s-reopen",
				sessionPath: "/tmp/s-reopen.jsonl",
				prompt: "probe-fail",
				onEvent: () => {},
				acquireWorker: async () => failWorker,
				releaseWorker: () => {},
				resolveTargetModel: () => ({ provider: "openai", modelId: "gpt-4o" }),
				providerBreaker: breaker,
				registerActiveTurn: () => {},
				unregisterActiveTurn: () => {},
			}),
		).rejects.toThrow("HTTP 502 Bad Gateway");

		expect(breaker.isOpen("openai")).toBe(true);
		expect(() => breaker.acquire("openai")).toThrow(ProviderCircuitOpenError);
	});
});
