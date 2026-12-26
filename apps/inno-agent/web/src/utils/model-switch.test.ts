import { describe, expect, it } from "vitest";
import type { InnoModelInfo } from "../types/settings.js";
import { diffModelConfigs, formatModelSwitchNotice } from "./model-switch.js";

const models: InnoModelInfo[] = [
	{
		provider: "anthropic",
		id: "claude-sonnet",
		name: "Claude Sonnet 4",
		reasoning: true,
		thinkingLevels: ["off", "low", "medium", "high", "xhigh"],
		thinkingLabels: { xhigh: "max" },
		input: ["text"],
		contextWindow: 200_000,
		maxTokens: 8192,
	},
	{
		provider: "deepseek",
		id: "deepseek-flash",
		name: "DeepSeek Flash",
		reasoning: true,
		thinkingLevels: ["off", "medium", "high"],
		input: ["text"],
		contextWindow: 128_000,
		maxTokens: 8192,
	},
	{
		provider: "openai",
		id: "gpt-plain",
		name: "GPT Plain",
		reasoning: false,
		thinkingLevels: ["off"],
		input: ["text"],
		contextWindow: 128_000,
		maxTokens: 4096,
	},
];

const zhT = (key: string, defaultValueOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) => {
	const labels: Record<string, string> = {
		"settings.thinking.levels.off": "关闭",
		"settings.thinking.levels.low": "低",
		"settings.thinking.levels.medium": "中",
		"settings.thinking.levels.high": "高",
		"settings.thinking.levels.max": "最大",
	};
	if (labels[key]) return labels[key];
	const template = typeof defaultValueOrOptions === "string" ? defaultValueOrOptions : key;
	const vars = (typeof defaultValueOrOptions === "object" ? defaultValueOrOptions : options) ?? {};
	return template.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(vars[name] ?? ""));
};

describe("model-switch formatting and diffing", () => {
	it("formats model switches with thinking levels in parentheses for reasoning models", () => {
		const notice = diffModelConfigs(
			{ provider: "deepseek", modelId: "deepseek-flash", thinkingLevel: "medium" },
			{ provider: "anthropic", modelId: "claude-sonnet", thinkingLevel: "xhigh" },
		);
		expect(notice).toBeDefined();
		expect(formatModelSwitchNotice(notice!, models, zhT)).toBe("DeepSeek Flash（中） → Claude Sonnet 4（最大）");
	});

	it("omits thinking level parentheses for non-reasoning models", () => {
		const notice = diffModelConfigs(
			{ provider: "openai", modelId: "gpt-plain", thinkingLevel: "off" },
			{ provider: "anthropic", modelId: "claude-sonnet", thinkingLevel: "high" },
		);
		expect(formatModelSwitchNotice(notice!, models, zhT)).toBe("GPT Plain → Claude Sonnet 4（高）");

		const reverse = diffModelConfigs(
			{ provider: "anthropic", modelId: "claude-sonnet", thinkingLevel: "high" },
			{ provider: "openai", modelId: "gpt-plain", thinkingLevel: "high" },
		);
		expect(formatModelSwitchNotice(reverse!, models, zhT)).toBe("Claude Sonnet 4（高） → GPT Plain");
	});

	it("formats thinking-only switches cleanly and suppresses non-reasoning noise", () => {
		const thinkingOnly = diffModelConfigs(
			{ provider: "anthropic", modelId: "claude-sonnet", thinkingLevel: "medium" },
			{ provider: "anthropic", modelId: "claude-sonnet", thinkingLevel: "high" },
		);
		expect(formatModelSwitchNotice(thinkingOnly!, models, zhT)).toBe("思考强度：中 → 高");

		expect(formatModelSwitchNotice({
			fromProvider: "openai",
			fromModelId: "gpt-plain",
			fromThinkingLevel: "off",
			toProvider: "openai",
			toModelId: "gpt-plain",
			toThinkingLevel: "high",
		}, models, zhT)).toBeNull();
	});
});
