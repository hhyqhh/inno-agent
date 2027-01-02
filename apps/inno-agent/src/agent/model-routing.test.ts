import { describe, expect, it } from "vitest";
import { normalizeConfig, resolveModelRoute } from "../config.js";

describe("asymmetric modelRouting config", () => {
	it("preserves valid role routes and strips blank/incomplete entries during normalizeConfig", () => {
		const normalized = normalizeConfig({
			defaultProvider: "anthropic",
			defaultModel: "claude-opus",
			providers: {
				anthropic: {
					baseUrl: "https://api.anthropic.com",
					apiKey: "sk-test",
					api: "anthropic-messages",
					models: [
						{ id: "claude-opus", name: "Claude Opus", reasoning: true, input: ["text"], contextWindow: 200_000, maxTokens: 8192 },
						{ id: "claude-haiku", name: "Claude Haiku", reasoning: false, input: ["text"], contextWindow: 200_000, maxTokens: 8192 },
					],
				},
			},
			modelRouting: {
				fastSide: { provider: " anthropic ", model: " claude-haiku " },
				compaction: { provider: "", model: "ignored" },
				memory: { provider: "anthropic", model: "claude-haiku" },
			},
		} as Parameters<typeof normalizeConfig>[0]);

		expect(normalized.modelRouting).toEqual({
			fastSide: { provider: "anthropic", model: "claude-haiku" },
			memory: { provider: "anthropic", model: "claude-haiku" },
		});
		expect(resolveModelRoute(normalized, "fastSide")).toEqual({
			provider: "anthropic",
			model: "claude-haiku",
		});
		expect(resolveModelRoute(normalized, "compaction")).toBeUndefined();
	});

	it("returns undefined when modelRouting is absent", () => {
		expect(resolveModelRoute(null, "fastSide")).toBeUndefined();
		expect(resolveModelRoute({ modelRouting: undefined }, "fastSide")).toBeUndefined();
	});
});
