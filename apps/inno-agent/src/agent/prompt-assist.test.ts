import { describe, expect, it, vi } from "vitest";
import { normalizeConfig, normalizePromptAssistConfig, type InnoConfig } from "../config.js";
import {
	buildPromptAssistDigest,
	optimizeUserPrompt,
	predictNextInput,
	resolveOptimizeExecutionTarget,
	resolvePredictExecutionTarget,
	sanitizeOptimizedPrompt,
	sanitizePredictedPrompt,
} from "./prompt-assist.js";

function makeConfig(overrides?: Partial<InnoConfig>): InnoConfig {
	return normalizeConfig({
		defaultProvider: "openai",
		defaultModel: "gpt-5",
		providers: {
			openai: {
				baseUrl: "https://api.example.com/v1",
				apiKey: "test-key",
				models: [
					{ id: "gpt-5", name: "GPT-5", reasoning: true, input: ["text"], contextWindow: 128000, maxTokens: 8192 },
					{ id: "gpt-5-mini", name: "GPT-5 Mini", reasoning: true, input: ["text"], contextWindow: 128000, maxTokens: 8192 },
				],
			},
		},
		...overrides,
	});
}

describe("normalizePromptAssistConfig", () => {
	it("defaults predictEnabled and optimizeEnabled to true", () => {
		const normalized = normalizePromptAssistConfig(undefined);
		expect(normalized).toEqual({
			predictEnabled: true,
			optimizeEnabled: true,
		});
	});

	it("preserves valid custom models and thinking levels while pruning empty/invalid values", () => {
		const normalized = normalizePromptAssistConfig({
			predictEnabled: true,
			predictModel: { provider: " openai ", model: " gpt-5-mini " },
			predictThinkingLevel: "low",
			optimizeEnabled: false,
			optimizeModel: { provider: "", model: "gpt-5" },
			optimizeThinkingLevel: "not-a-level" as never,
		});
		expect(normalized).toEqual({
			predictEnabled: true,
			predictModel: { provider: "openai", model: "gpt-5-mini" },
			predictThinkingLevel: "low",
			optimizeEnabled: false,
		});
	});
});

describe("sanitizePredictedPrompt", () => {
	it("strips quotes, list prefixes, and extra lines", () => {
		expect(sanitizePredictedPrompt("“帮我把刚才的结论整理成表格”\n补充说明")).toBe("帮我把刚才的结论整理成表格");
		expect(sanitizePredictedPrompt("- Next prompt: Run the unit tests")).toBe("Run the unit tests");
	});

	it("rejects NONE sentinels, filler, assistant voice, code blocks, and overlong output", () => {
		expect(sanitizePredictedPrompt("NONE")).toBe("");
		expect(sanitizePredictedPrompt("无")).toBe("");
		expect(sanitizePredictedPrompt("好的，谢谢！")).toBe("");
		expect(sanitizePredictedPrompt("Looks good!")).toBe("");
		expect(sanitizePredictedPrompt("我可以帮你继续优化这个方案")).toBe("");
		expect(sanitizePredictedPrompt("Would you like me to run tests?")).toBe("");
		expect(sanitizePredictedPrompt("```ts\nconsole.log(1)\n```")).toBe("");
		expect(sanitizePredictedPrompt("a".repeat(120))).toBe("");
	});
});

describe("sanitizeOptimizedPrompt", () => {
	it("strips outer fences and meta prefixes while preserving SmartInput placeholders", () => {
		expect(
			sanitizeOptimizedPrompt("优化后的提示词：\n```markdown\n请总结 [[INNO_SLOT_0]] 的核心论点。\n```", ["[[INNO_SLOT_0]]"]),
		).toBe("请总结 [[INNO_SLOT_0]] 的核心论点。");
	});

	it("restores missing placeholders at the end so bound attachments are never lost", () => {
		expect(
			sanitizeOptimizedPrompt("请对比这两份文档的核心差异", ["[[INNO_SLOT_0]]", "[[INNO_SLOT_1]]"]),
		).toBe("请对比这两份文档的核心差异 [[INNO_SLOT_0]] [[INNO_SLOT_1]]");
	});
});

describe("execution target resolution", () => {
	it("uses fastSide fallback + lowest thinking for predict when unset, and respects custom model/thinking", () => {
		const defaultCfg = makeConfig();
		expect(resolvePredictExecutionTarget(defaultCfg)).toEqual({ thinkingMode: "lowest" });

		const customCfg = makeConfig({
			promptAssist: {
				predictEnabled: true,
				predictModel: { provider: "openai", model: "gpt-5-mini" },
				predictThinkingLevel: "medium",
				optimizeEnabled: true,
			},
		});
		expect(resolvePredictExecutionTarget(customCfg)).toEqual({
			modelOverride: { provider: "openai", id: "gpt-5-mini" },
			thinkingLevelOverride: "medium",
		});
	});

	it("defaults optimize to active chat model and respects custom optimize model/thinking", () => {
		const defaultCfg = makeConfig();
		expect(resolveOptimizeExecutionTarget(defaultCfg)).toEqual({
			modelOverride: { provider: "openai", id: "gpt-5" },
		});

		const customCfg = makeConfig({
			promptAssist: {
				predictEnabled: false,
				optimizeEnabled: true,
				optimizeModel: { provider: "openai", model: "gpt-5-mini" },
				optimizeThinkingLevel: "high",
			},
		});
		expect(resolveOptimizeExecutionTarget(customCfg)).toEqual({
			modelOverride: { provider: "openai", id: "gpt-5-mini" },
			thinkingLevelOverride: "high",
		});
	});
});

describe("predictNextInput & optimizeUserPrompt", () => {
	it("calls side completion with recent digest and cleans prediction output", async () => {
		const completeSide = vi.fn(async () => ({
			answer: "\"把第 2 部分的公式再推导一遍\"",
			startedAt: "2026-01-01T00:00:00.000Z",
			finishedAt: "2026-01-01T00:00:01.000Z",
		}));
		const messages = [
			{ role: "user" as const, content: "帮我讲讲反向传播", timestamp: 1 },
			{ role: "assistant" as const, content: "反向传播核心是链式法则……", timestamp: 2 },
		];
		expect(buildPromptAssistDigest(messages)).toContain("用户: 帮我讲讲反向传播");

		const suggestion = await predictNextInput({
			config: makeConfig(),
			messages,
			completeSide,
		});
		expect(suggestion).toBe("把第 2 部分的公式再推导一遍");
		expect(completeSide).toHaveBeenCalledWith(expect.objectContaining({
			thinkingMode: "lowest",
			maxTokens: 96,
		}));
	});

	it("passes protected placeholders into optimizeUserPrompt and preserves them", async () => {
		const completeSide = vi.fn(async () => ({
			answer: "请提炼 [[INNO_SLOT_0]] 的关键结论，并用三条要点输出。",
			startedAt: "2026-01-01T00:00:00.000Z",
			finishedAt: "2026-01-01T00:00:01.000Z",
		}));
		const optimized = await optimizeUserPrompt({
			config: makeConfig(),
			draft: "总结一下 [[INNO_SLOT_0]]",
			placeholders: ["[[INNO_SLOT_0]]"],
			completeSide,
		});
		expect(optimized).toBe("请提炼 [[INNO_SLOT_0]] 的关键结论，并用三条要点输出。");
		expect(completeSide).toHaveBeenCalledWith(expect.objectContaining({
			modelOverride: { provider: "openai", id: "gpt-5" },
		}));
	});
});
