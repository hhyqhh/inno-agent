import { describe, expect, it, vi } from "vitest";
import { normalizeConfig, type InnoConfig } from "../../config.js";
import type { SessionMessageSummary } from "../../shared/session-model.js";
import type { ConfigStore } from "../config-store.js";
import { routeTestApp } from "../http-test-helpers.js";
import { registerPromptAssistRoutes } from "./prompt-assist.js";

function makeConfigStore(overrides?: Partial<InnoConfig>): ConfigStore {
	let current = normalizeConfig({
		defaultProvider: "openai",
		defaultModel: "gpt-5",
		providers: {
			openai: {
				baseUrl: "https://api.example.com/v1",
				apiKey: "test-key",
				models: [
					{ id: "gpt-5", name: "GPT-5", reasoning: true, input: ["text"], contextWindow: 128000, maxTokens: 8192 },
				],
			},
		},
		...overrides,
	});
	return {
		get: () => current,
		mutate: async (fn: (cfg: InnoConfig) => InnoConfig | void | Promise<InnoConfig | void>) => {
			const next = await fn(current);
			if (next) current = next;
			return current;
		},
	} as unknown as ConfigStore;
}

describe("prompt-assist routes", () => {
	it("returns empty suggestion without calling LLM when predictEnabled is false", async () => {
		const completeSide = vi.fn();
		const app = routeTestApp((router) => registerPromptAssistRoutes(router, {
			configStore: makeConfigStore({ promptAssist: { predictEnabled: false, optimizeEnabled: true } }),
			paths: { sessionDir: "/tmp/sessions" } as never,
			sessionFileFromId: vi.fn(async () => "/tmp/sessions/s1.jsonl"),
			parseSessionFileAsync: vi.fn(async () => ({
				messages: [{ role: "user", content: "hi", timestamp: 1 } as SessionMessageSummary],
			})),
			completeSide,
		}));

		const res = await app.request("/api/prompt-assist/predict", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ sessionId: "s1" }),
		});
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ suggestion: "" });
		expect(completeSide).not.toHaveBeenCalled();
	});

	it("returns sanitized prediction when predictEnabled is true", async () => {
		const completeSide = vi.fn(async () => ({
			answer: "给我出 3 道练习题巩固一下",
			startedAt: "2026-01-01T00:00:00.000Z",
			finishedAt: "2026-01-01T00:00:01.000Z",
		}));
		const app = routeTestApp((router) => registerPromptAssistRoutes(router, {
			configStore: makeConfigStore({
				promptAssist: {
					predictEnabled: true,
					predictThinkingLevel: "low",
					optimizeEnabled: true,
				},
			}),
			paths: { sessionDir: "/tmp/sessions" } as never,
			sessionFileFromId: vi.fn(async () => "/tmp/sessions/s1.jsonl"),
			parseSessionFileAsync: vi.fn(async () => ({
				messages: [
					{ role: "user", content: "讲解贝叶斯定理", timestamp: 1 },
					{ role: "assistant", content: "贝叶斯定理描述条件概率更新……", timestamp: 2 },
				] as SessionMessageSummary[],
			})),
			completeSide,
		}));

		const res = await app.request("/api/prompt-assist/predict", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ sessionId: "s1" }),
		});
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ suggestion: "给我出 3 道练习题巩固一下" });
		expect(completeSide).toHaveBeenCalledWith(expect.objectContaining({
			thinkingLevelOverride: "low",
		}));
	});

	it("validates optimize requests and returns optimized prompt preserving placeholders", async () => {
		const completeSide = vi.fn(async () => ({
			answer: "请用通俗例子解释 [[INNO_SLOT_0]] 中的核心概念。",
			startedAt: "2026-01-01T00:00:00.000Z",
			finishedAt: "2026-01-01T00:00:01.000Z",
		}));
		const app = routeTestApp((router) => registerPromptAssistRoutes(router, {
			configStore: makeConfigStore(),
			paths: { sessionDir: "/tmp/sessions" } as never,
			sessionFileFromId: vi.fn(async () => null),
			parseSessionFileAsync: vi.fn(async () => null),
			completeSide,
		}));

		const emptyRes = await app.request("/api/prompt-assist/optimize", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ draft: "   " }),
		});
		expect(emptyRes.status).toBe(400);

		const okRes = await app.request("/api/prompt-assist/optimize", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ draft: "讲讲 [[INNO_SLOT_0]]", placeholders: ["[[INNO_SLOT_0]]"] }),
		});
		expect(okRes.status).toBe(200);
		expect(await okRes.json()).toEqual({
			optimized: "请用通俗例子解释 [[INNO_SLOT_0]] 中的核心概念。",
		});
	});
});
