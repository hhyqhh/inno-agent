import { describe, expect, it } from "vitest";
import { MATCHED_ONLY_PROVIDERS, MODEL_CATALOG, catalogForProvider, findCatalogModel } from "./model-catalog.js";
import { inferModelMetadata } from "./model-metadata.js";
import { PROVIDER_PRESETS } from "./provider-presets.js";

describe("model catalog", () => {
	it("covers every non-custom, non-gateway provider preset with valid, unique entries", () => {
		// Multi-vendor gateway presets (preferModelIcon) rely on /v1/models probing + cross-vendor catalog lookup.
		for (const preset of PROVIDER_PRESETS.filter((p) => p.id !== "custom" && !p.preferModelIcon)) {
			const models = catalogForProvider(preset.id);
			expect(models.length, preset.id).toBeGreaterThan(0);
			expect(models.some((m) => m.recommended), `${preset.id} recommended`).toBe(true);
			expect(new Set(models.map((m) => m.id)).size, `${preset.id} unique ids`).toBe(models.length);
			for (const m of models) {
				expect(m.contextWindow).toBeGreaterThan(0);
				expect(m.maxTokens).toBeGreaterThan(0);
				expect(m.maxTokens).toBeLessThanOrEqual(m.contextWindow);
			}
		}
	});

	it("keeps every catalog key either a provider preset or a declared matched-only vendor", () => {
		const presets = PROVIDER_PRESETS.map((p) => p.id);
		for (const key of Object.keys(MODEL_CATALOG)) {
			expect(presets.includes(key) || MATCHED_ONLY_PROVIDERS.includes(key), key).toBe(true);
		}
		// A matched-only vendor has no preset card, so it never shows up as a provider to add.
		for (const vendor of MATCHED_ONLY_PROVIDERS) expect(presets, vendor).not.toContain(vendor);
	});

	it("no longer offers models the vendors retired", () => {
		expect(findCatalogModel("MiniMax-M2.5")).toBeUndefined();
		expect(findCatalogModel("kimi-k2.5")).toBeUndefined();
	});

	it("prefills the domestic providers from their own model pages", () => {
		expect(findCatalogModel("MiniMax-M4", "minimax")).toMatchObject({ contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true, recommended: true });
		expect(findCatalogModel("MiniMax-M4-Highspeed", "minimax")).toMatchObject({ contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true });
		expect(findCatalogModel("kimi-k3.2-flash", "kimi")).toMatchObject({ contextWindow: 1048576, maxTokens: 131072, reasoning: true, supportsImages: true, recommended: true });
		expect(findCatalogModel("doubao-seed-2-2-turbo-261215", "volcengine")).toMatchObject({ contextWindow: 1024000, maxTokens: 131072, reasoning: true, supportsImages: true, recommended: true });
		expect(findCatalogModel("coze-2-2-turbo-261215", "volcengine")).toMatchObject({ contextWindow: 1024000, maxTokens: 131072, reasoning: true, supportsImages: true });
		expect(findCatalogModel("kimi-k3-2-flash-261221", "volcengine")).toMatchObject({ contextWindow: 1048576, maxTokens: 131072, reasoning: true, supportsImages: true });
		expect(findCatalogModel("deepseek-v4-1-flash-261214", "volcengine")).toMatchObject({ contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true });
		expect(findCatalogModel("glm-5-4-261123", "volcengine")).toMatchObject({ contextWindow: 1048576, maxTokens: 131072, reasoning: true, supportsImages: true });
		expect(findCatalogModel("qwen4-35b-a3b", "bailian")).toMatchObject({ contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true });
		expect(findCatalogModel("qwen3.8-27b", "bailian")).toMatchObject({ contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true });
		expect(findCatalogModel("glm-5.4", "bailian")).toMatchObject({ contextWindow: 1048576, maxTokens: 131072, reasoning: true, supportsImages: true });
		expect(findCatalogModel("glm-5.4", "bigmodel")).toMatchObject({ contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true, recommended: true });
		expect(findCatalogModel("glm-5.3-flash", "bigmodel")).toMatchObject({ contextWindow: 1000000, maxTokens: 131072, supportsImages: true });
		expect(findCatalogModel("glm-5.3-flashx-legal", "bigmodel")).toMatchObject({ contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true });
		// StepFun's step-3 is retired; step-5 GA is now available alongside step-5-preview.
		expect(findCatalogModel("step-3", "stepfun")).toBeUndefined();
		expect(findCatalogModel("step-5", "stepfun")).toMatchObject({ contextWindow: 1000000, maxTokens: 65536, reasoning: true, supportsImages: true, recommended: true });
		expect(findCatalogModel("step-5-preview", "stepfun")).toMatchObject({ contextWindow: 1000000, maxTokens: 65536, reasoning: true });
		expect(findCatalogModel("hy4-flash", "tokenhub")).toMatchObject({ name: "Hunyuan Hy4.1 Flash", contextWindow: 1048576, maxTokens: 65536, supportsImages: true });
		expect(findCatalogModel("deepseek-v4.1-flash-1214", "tokenhub")?.contextWindow).toBe(1000000);
		expect(findCatalogModel("kimi-k3.2-flash", "tokenhub")).toMatchObject({ contextWindow: 1048576, maxTokens: 131072, reasoning: true, supportsImages: true });
		expect(findCatalogModel("glm-5.4", "tokenhub")).toMatchObject({ contextWindow: 1048576, maxTokens: 131072, reasoning: true, supportsImages: true });
		expect(findCatalogModel("minimax-m4", "tokenhub")).toMatchObject({ contextWindow: 1000000, maxTokens: 131072, reasoning: true, supportsImages: true });
		expect(findCatalogModel("minimax-m4-highspeed", "tokenhub")?.contextWindow).toBe(1000000);
		expect(findCatalogModel("step-5", "tokenhub")).toMatchObject({ contextWindow: 1000000, maxTokens: 65536, reasoning: true, supportsImages: true });
		// TokenHub's Kimi entry carries TokenHub's limits rather than Moonshot's.
		expect(findCatalogModel("kimi-k3.1-pro", "tokenhub")?.contextWindow).toBe(1048576);
		expect(findCatalogModel("ernie-5.1", "qianfan")).toMatchObject({ contextWindow: 131072, maxTokens: 65536, supportsImages: false });
		expect(findCatalogModel("sensenova-6.9-flash", "sensenova")).toMatchObject({ contextWindow: 1048576, maxTokens: 131072, supportsImages: true, recommended: true });
		expect(findCatalogModel("sensenova-6.8-flash-lite", "sensenova")?.maxTokens).toBe(65536);
		// Ling and LongCat ids are mixed-case on the wire; lookup and prefill ignore case.
		expect(inferModelMetadata("ling-3.3-flash", "bailing")).toMatchObject({ contextWindow: 1000000, supportsImages: true });
		expect(inferModelMetadata("ling-3.2-air", "bailing")).toMatchObject({ contextWindow: 262144, maxTokens: 32768, supportsImages: true });
		expect(inferModelMetadata("ling-3.2-flash", "bailing")).toMatchObject({ contextWindow: 1000000, supportsImages: true });
		expect(findCatalogModel("LongCat-2.6-Flash-Preview", "longcat")).toMatchObject({ contextWindow: 1000000, maxTokens: 131072, supportsImages: true, recommended: true });
		expect(findCatalogModel("LongCat-2.5", "longcat")).toMatchObject({ contextWindow: 1048576, supportsImages: true });
	});

	it("prefills a matched-only model for a custom endpoint and outside any preset", () => {
		expect(findCatalogModel("gpt-6.3-astra")).toMatchObject({ name: "GPT-6.3 Astra", contextWindow: 1050000, maxTokens: 128000, reasoning: true, supportsImages: true, recommended: true });
		expect(findCatalogModel("gpt-5.5")).toMatchObject({ contextWindow: 1050000, maxTokens: 128000, reasoning: true, supportsImages: true });
		expect(findCatalogModel("claude-opus-5-6")).toMatchObject({ name: "Claude Opus 5.6", contextWindow: 1000000, maxTokens: 128000, reasoning: true, supportsImages: true, recommended: true });
		expect(findCatalogModel("claude-sonnet-5-6")).toMatchObject({ name: "Claude Sonnet 5.6", contextWindow: 1000000, maxTokens: 128000, reasoning: true, supportsImages: true });
		expect(findCatalogModel("claude-haiku-4-5")).toMatchObject({ contextWindow: 200000, maxTokens: 64000 });
		expect(findCatalogModel("gemini-helium")).toMatchObject({ name: "Gemini Helium", contextWindow: 1048576, maxTokens: 65536, reasoning: true, supportsImages: true, recommended: true });
		expect(findCatalogModel("GEMINI-4-NEON")).toMatchObject({ contextWindow: 1000000, supportsImages: true });
		// The custom preset has no catalog of its own, so lookup falls through to a cross-vendor match.
		expect(inferModelMetadata("gpt-5.5", "custom")).toMatchObject({ contextWindow: 1050000, reasoning: true });
		expect(catalogForProvider("custom")).toEqual([]);
	});

	it("resolves exact ids case-insensitively, scoped by provider", () => {
		expect(findCatalogModel("DEEPSEEK-V4-PRO", "deepseek")?.contextWindow).toBe(1048576);
		expect(findCatalogModel("deepseek-v4-pro", "bailian")?.contextWindow).toBe(1000000);
		expect(findCatalogModel("nope")).toBeUndefined();
	});

	it("prefers catalog data over regex fallbacks and still falls back for unknown ids", () => {
		expect(inferModelMetadata("deepseek-flash", "deepseek")).toMatchObject({ recommendedName: "DeepSeek V4.1 Flash 1214", contextWindow: 1048576, supportsImages: true, reasoning: true });
		expect(inferModelMetadata("deepseek-chat").contextWindow).toBe(128000);
		expect(inferModelMetadata("totally-unknown")).toMatchObject({ contextWindow: 128000, maxTokens: 8192 });
	});

	it("normalizes gateway-prefixed, dotted, and dated model ids so reasoning is inferred on add/probe", () => {
		expect(findCatalogModel("anthropic/claude-sonnet-4-6")).toMatchObject({ id: "claude-sonnet-4-6", reasoning: true });
		expect(findCatalogModel("claude-sonnet-4.6")).toMatchObject({ id: "claude-sonnet-4-6", reasoning: true });
		expect(findCatalogModel("claude-sonnet-4-6-20260514")).toMatchObject({ id: "claude-sonnet-4-6", reasoning: true });
		expect(inferModelMetadata("anthropic/claude-sonnet-4-6", "custom")).toMatchObject({
			recommendedName: "Claude Sonnet 4.6",
			contextWindow: 1000000,
			maxTokens: 128000,
			reasoning: true,
			supportsImages: true,
		});
		expect(inferModelMetadata("claude-sonnet-4-9-preview", "custom")).toMatchObject({ reasoning: true, supportsImages: true });
	});
});
