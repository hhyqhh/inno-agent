import { describe, expect, it } from "vitest";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { Model } from "@earendil-works/pi-ai";
import { resolveThinkingSpec, thinkingLabel, thinkingOptions } from "./model-thinking-catalog.js";

const openai = (baseUrl = "https://api.example.invalid/v1") => ({ baseUrl, api: "openai-completions" });

/** Slider stops as "value→what the vendor receives", which is what a user picks. */
function stops(modelId: string, target = openai()) {
	const spec = resolveThinkingSpec(modelId, target);
	if (!spec) return undefined;
	return spec.levels.map((level) => `${level}>${spec.map[level] ?? level}`);
}

/** The levels the SDK reports once the spec's map is registered on a model. */
function sdkLevels(modelId: string, target = openai()) {
	const spec = resolveThinkingSpec(modelId, target);
	if (!spec) return undefined;
	return getSupportedThinkingLevels({ reasoning: true, thinkingLevelMap: spec.map } as Model<any>);
}

describe("model thinking catalog: effective levels per vendor", () => {
	it.each([
		// DeepSeek: low / high / max, thinking can be disabled.
		["deepseek-flash", "off>off low>low high>high xhigh>max"],
		["deepseek-v4-pro", "off>off low>low high>high xhigh>max"],
		// Kimi K3 always thinks and is steered by reasoning_effort only.
		["kimi-k3.2-flash", "low>low medium>medium high>high xhigh>xhigh max>max"],
		["kimi-k3.1-pro", "low>low high>high xhigh>max"],
		["kimi-k3.1-pro-highspeed", "low>low high>high xhigh>max"],
		["kimi-k3", "low>low high>high xhigh>max"],
		// MiniMax: M4, M4-Highspeed and M3.1-Flash have five real depths and cannot be disabled; M3 is on/off.
		["MiniMax-M4", "low>low medium>medium high>high xhigh>xhigh max>max"],
		["MiniMax-M4-Highspeed", "low>low medium>medium high>high xhigh>xhigh max>max"],
		["MiniMax-M3.1-Flash", "low>low medium>medium high>high xhigh>xhigh max>max"],
		["MiniMax-M3", "off>off high>high"],
		// MiMo V2.6 is a plain switch.
		["mimo-v2.6-pro", "off>off high>high"],
		["mimo-v2.6-pro-ultraspeed", "off>off high>high"],
		// Volcengine Ark normalizes every hosted model to thinking.type + reasoning_effort.
		["doubao-seed-2-2-turbo-261215", "off>off low>low high>high xhigh>max"],
		["coze-2-2-turbo-261215", "off>off low>low high>high xhigh>max"],
		["doubao-seed-2-1-pro-260915", "off>off low>low medium>medium high>high"],
		["doubao-seed-2-0-lite-260428", "off>off low>low medium>medium high>high"],
		["deepseek-v4-1-flash-261214", "off>off low>low high>high xhigh>max"],
		["deepseek-v4-1-flash-economy-261017", "off>off low>low high>high xhigh>max"],
		["deepseek-v4-pro-ga-260813", "off>off low>low high>high"],
		["kimi-k3-2-flash-261221", "low>low medium>medium high>high xhigh>xhigh max>max"],
		["kimi-k3-1-pro-261024", "low>low high>high xhigh>max"],
		["glm-5-4-261123", "low>low high>high xhigh>max"],
		["glm-5-3-flash-260828", "low>low high>high xhigh>max"],
		["glm-5-2-260617", "off>off high>high xhigh>max"],
		// Qwen: only Qwen4 / 3.8 expose graded effort; the rest are switches.
		["qwen4-max", "off>off low>low high>high xhigh>xhigh"],
		["qwen4-35b-a3b", "off>off low>low high>high xhigh>xhigh"],
		["qwen3.8-flash", "off>off low>low medium>medium xhigh>xhigh"],
		["qwen3.8-27b", "off>off low>low medium>medium xhigh>xhigh"],
		["qwen3.7-plus", "off>off high>high"],
		["qwen-plus", "off>off high>high"],
		// Qwen3.7 Max is thinking-only.
		["qwen3.7-max", "high>high"],
		// Zhipu GLM: 5.4 / 5.3 are forced-thinking, 5.2 can be disabled, 5.x are switches.
		["glm-5.4", "low>low high>high xhigh>max"],
		["glm-5.3", "low>low high>high xhigh>max"],
		["glm-5.3-flash", "low>low high>high xhigh>max"],
		["glm-5.2", "off>off high>high xhigh>max"],
		["glm-5.1", "high>high"],
		// StepFun: five depths on Step 5 GA, three on 5 Preview and 3.7, two on 3.5 Flash 2603.
		["step-5", "low>low medium>medium high>high xhigh>xhigh max>max"],
		["step-5-preview", "low>low medium>medium high>high"],
		["step-3.7-flash", "low>low medium>medium high>high"],
		["step-3.5-flash-2603", "low>low high>high"],
		// Hunyuan on TokenHub: Hy3 has a low stop, Hy4 only high.
		["hy4-flash", "off>off high>high"],
		["hy4", "off>off high>high"],
		["hy3", "off>off low>low high>high"],
		// ERNIE: 5.5 Flash has three depths, Light DT tops out at max, 5.1 is a switch.
		["ernie-5.5-flash-preview", "off>off low>low medium>medium high>high"],
		["ernie-light-dt-1.0", "off>off low>low high>high xhigh>max"],
		["ernie-5.1", "off>off high>high"],
		// SenseNova: 6.8 Flash always thinks through six depths; Flash Lite can be disabled.
		["sensenova-6.8-flash", "minimal>minimal low>low medium>medium high>high xhigh>xhigh max>max"],
		["sensenova-6.8-flash-lite", "off>off low>low medium>medium high>high xhigh>max"],
		// Ling and LongCat are switches.
		["Ling-3.3-flash", "off>off high>high"],
		["Ling-3.2-air", "off>off high>high"],
		["Ling-3.2-flash", "off>off high>high"],
		["LongCat-2.6-Flash-Preview", "off>off high>high"],
		["LongCat-2.5", "off>off high>high"],
	])("%s → %s", (modelId, expected) => {
		expect(stops(modelId)?.join(" ")).toBe(expected);
		// Every stop must survive the SDK's own support check, so the slider never offers a level the SDK drops.
		const spec = resolveThinkingSpec(modelId)!;
		expect(sdkLevels(modelId)).toEqual(spec.levels);
	});

	it.each([
		["claude-opus-5-6", "low medium high xhigh max", true],
		["claude-sonnet-5-6", "low medium high xhigh max", true],
		["claude-opus-5-5", "low medium high xhigh max", true],
		["claude-haiku-5-5", "off low medium high", true],
		["claude-opus-4-6", "off low medium high xhigh", true],
		// Haiku 4.5 predates adaptive thinking, so the SDK falls back to token budgets.
		["claude-haiku-4-5", "off low medium high", false],
	])("Claude %s on the Messages API → %s", (modelId, expected, adaptive) => {
		const spec = resolveThinkingSpec(modelId, { api: "anthropic-messages", baseUrl: "https://api.anthropic.com" });
		expect(spec?.levels.join(" ")).toBe(expected);
		expect(spec?.forceAdaptiveThinking).toBe(adaptive);
		expect(spec?.wire).toBe("anthropic");
	});

	it.each([
		["gpt-6.3-astra", "low medium high xhigh max"],
		["gpt-5.4", "off low medium high xhigh"],
		["gpt-6.1-sol", "low medium high xhigh max"],
		["gpt-5.5-pro", "medium high xhigh"],
	])("GPT %s on the Responses API → %s", (modelId, expected) => {
		const spec = resolveThinkingSpec(modelId, { api: "openai-responses", baseUrl: "https://api.openai.com/v1" });
		expect(spec?.levels.join(" ")).toBe(expected);
		// Responses expresses "off" as reasoning.effort = none.
		expect(spec?.map.off).toBe(expected.startsWith("off") ? "none" : null);
	});

	it("maps Gemini levels for the native API and keeps them plain for the OpenAI-compatible one", () => {
		const native = resolveThinkingSpec("gemini-4-hydrogen", { api: "google-generative-ai", baseUrl: "https://generativelanguage.googleapis.com" });
		expect(native?.levels.join(" ")).toBe("low medium high xhigh");
		expect(native?.map).toMatchObject({ low: "LOW", high: "HIGH", xhigh: "XHIGH" });
		const helium = resolveThinkingSpec("gemini-helium", { api: "google-generative-ai", baseUrl: "https://generativelanguage.googleapis.com" });
		expect(helium?.levels.join(" ")).toBe("minimal low medium high xhigh");
		expect(helium?.map).toMatchObject({ minimal: "MINIMAL", xhigh: "XHIGH" });
		const compatible = resolveThinkingSpec("gemini-4-hydrogen", openai("https://generativelanguage.googleapis.com/v1beta/openai/"));
		expect(compatible?.levels.join(" ")).toBe("low medium high xhigh");
		expect(compatible?.map).not.toHaveProperty("low", "LOW");
	});

	it.each([
		["grok-4.7", "low medium high xhigh"],
		["grok-4.3", "off low medium"],
	])("Grok %s → %s", (modelId, expected) => {
		expect(resolveThinkingSpec(modelId, openai("https://api.x.ai/v1"))?.levels.join(" ")).toBe(expected);
	});
});

describe("model thinking catalog: request shapes", () => {
	it("picks the wire from the model and the endpoint it is reached through", () => {
		expect(resolveThinkingSpec("deepseek-flash", openai("https://api.deepseek.com/v1"))?.wire).toBe("deepseek");
		expect(resolveThinkingSpec("kimi-k3.1-pro", openai("https://api.moonshot.cn/v1"))?.wire).toBe("reasoning-effort");
		expect(resolveThinkingSpec("glm-5.3", openai("https://open.bigmodel.cn/api/paas/v4"))?.wire).toBe("zai");
		expect(resolveThinkingSpec("qwen3.7-plus", openai("https://dashscope.aliyuncs.com/compatible-mode/v1"))?.wire).toBe("qwen");
		expect(resolveThinkingSpec("qwen4-max")?.wire).toBe("qwen-effort");
		expect(resolveThinkingSpec("MiniMax-M4")?.wire).toBe("minimax-adaptive");
		expect(resolveThinkingSpec("MiniMax-M4", { api: "anthropic-messages", baseUrl: "https://api.minimaxi.com/anthropic" })).toMatchObject({
			wire: "anthropic",
			forceAdaptiveThinking: true,
			levels: ["low", "medium", "high", "xhigh", "max"],
		});
		expect(resolveThinkingSpec("MiniMax-M3.1-Flash")?.wire).toBe("minimax-adaptive");
		expect(resolveThinkingSpec("MiniMax-M3")?.wire).toBe("minimax-toggle");
		expect(resolveThinkingSpec("mimo-v2.6-flash")?.wire).toBe("thinking-toggle");
		expect(resolveThinkingSpec("step-5-preview", openai("https://api.stepfun.com/v1"))?.wire).toBe("reasoning-effort");
		// Hunyuan and the two current ERNIE models take thinking.type + reasoning_effort.
		expect(resolveThinkingSpec("hy4", openai("https://tokenhub.tencentmaas.com/v1"))?.wire).toBe("deepseek");
		expect(resolveThinkingSpec("ernie-5.5-flash-preview", openai("https://qianfan.baidubce.com/v2"))?.wire).toBe("deepseek");
		expect(resolveThinkingSpec("ernie-5.1", openai("https://qianfan.baidubce.com/v2"))?.wire).toBe("qwen");
		expect(resolveThinkingSpec("sensenova-6.8-flash", openai("https://token.sensenova.cn/v1"))?.wire).toBe("reasoning-effort");
		expect(resolveThinkingSpec("Ling-3.2-flash", openai("https://api.ant-ling.com/v1"))?.wire).toBe("thinking-toggle");
		expect(resolveThinkingSpec("LongCat-2.5", openai("https://api.longcat.chat/openai/v1"))?.wire).toBe("thinking-toggle");
	});

	it("lets an aggregator re-host a model with its own parameters", () => {
		const zhipu = resolveThinkingSpec("glm-5.2", openai("https://open.bigmodel.cn/api/paas/v4"));
		const bailian = resolveThinkingSpec("glm-5.2", openai("https://dashscope.aliyuncs.com/compatible-mode/v1"));
		expect(zhipu?.wire).toBe("zai");
		expect(bailian?.wire).toBe("qwen-effort");
		// Bailian's Prime speed tier only exists there.
		expect(resolveThinkingSpec("glm-5.3-prime", openai("https://open.bigmodel.cn/api/paas/v4"))).toBeUndefined();
		expect(resolveThinkingSpec("glm-5.3-prime", openai("https://dashscope.aliyuncs.com/compatible-mode/v1"))?.levels.join(" ")).toBe("low high xhigh");
		expect(resolveThinkingSpec("glm-5.4", openai("https://open.bigmodel.cn/api/paas/v4"))?.wire).toBe("zai");
		expect(resolveThinkingSpec("glm-5.4", openai("https://dashscope.aliyuncs.com/compatible-mode/v1"))).toMatchObject({ wire: "qwen-effort", levels: ["low", "high", "xhigh"] });
	});

	it("does not guess a vendor's levels on an aggregator that documents them differently", () => {
		// Bailian's DeepSeek and Kimi entries were not verified, so they keep the SDK default.
		expect(resolveThinkingSpec("deepseek-v4-pro", openai("https://dashscope.aliyuncs.com/compatible-mode/v1"))).toBeUndefined();
		expect(resolveThinkingSpec("kimi-k3.1-pro", openai("https://dashscope.aliyuncs.com/compatible-mode/v1"))).toBeUndefined();
		// TokenHub, SenseNova and Qianfan re-host third-party models under params that were not verified either.
		expect(resolveThinkingSpec("kimi-k3.1-pro", openai("https://tokenhub.tencentmaas.com/v1"))).toBeUndefined();
		expect(resolveThinkingSpec("glm-5.3", openai("https://token.sensenova.cn/v1"))).toBeUndefined();
		expect(resolveThinkingSpec("glm-5.3", openai("https://qianfan.baidubce.com/v2"))).toBeUndefined();
	});

	it("returns undefined when the API cannot carry the model's thinking params", () => {
		// Anthropic's own OpenAI-compatible endpoint ignores reasoning_effort.
		expect(resolveThinkingSpec("claude-opus-5-5", openai("https://api.anthropic.com/v1"))).toBeUndefined();
		// DeepSeek's Responses API has a different shape than its Chat Completions one.
		expect(resolveThinkingSpec("deepseek-flash", { api: "openai-responses", baseUrl: "https://api.deepseek.com/v1" })).toBeUndefined();
		expect(resolveThinkingSpec("gpt-5.4", { api: "anthropic-messages", baseUrl: "https://example.invalid" })).toBeUndefined();
	});

	it("supports Claude via third-party OpenAI-compatible gateways and normalized model id variants", () => {
		const gateway = openai("https://gateway.example.invalid/v1");
		expect(resolveThinkingSpec("claude-sonnet-4-6", gateway)?.levels).toEqual(["off", "low", "medium", "high", "xhigh"]);
		expect(resolveThinkingSpec("claude-sonnet-4-6", gateway)?.wire).toBe("reasoning-effort");
		expect(resolveThinkingSpec("anthropic/claude-sonnet-4-6", gateway)?.levels).toEqual(["off", "low", "medium", "high", "xhigh"]);
		expect(resolveThinkingSpec("claude-sonnet-4.6", gateway)?.levels).toEqual(["off", "low", "medium", "high", "xhigh"]);
		expect(resolveThinkingSpec("claude-opus-4-7-20260514", gateway)?.levels).toEqual(["off", "low", "medium", "high", "xhigh", "max"]);
		expect(resolveThinkingSpec("openai/gpt-5.5-20260401", gateway)?.levels).toEqual(["off", "low", "medium", "high", "xhigh"]);
	});

	it("matches glm-5.3-flashx variants, excludes OpenRouter GLM, and leaves off unmapped on Anthropic", () => {
		expect(stops("glm-5.3-flashx")?.join(" ")).toBe("low>low high>high xhigh>max");
		expect(stops("glm-5.3-flashx-legal")?.join(" ")).toBe("low>low high>high xhigh>max");
		expect(resolveThinkingSpec("z-ai/glm-5.3", openai("https://openrouter.ai/api/v1"))).toBeUndefined();
		const haiku = resolveThinkingSpec("claude-haiku-5-5", { api: "anthropic-messages", baseUrl: "https://api.anthropic.com" });
		expect(haiku?.map.off).toBeUndefined();
		const opus = resolveThinkingSpec("claude-opus-5-5", { api: "anthropic-messages", baseUrl: "https://api.anthropic.com" });
		expect(opus?.map.off).toBeNull();
	});

	it("leaves unknown models alone", () => {
		expect(resolveThinkingSpec("llama-4-maverick")).toBeUndefined();
		expect(resolveThinkingSpec("gpt-4.1")).toBeUndefined();
		expect(resolveThinkingSpec("deepseek-v4-promax")).toBeUndefined();
		// Plain Step 3.5 Flash documents no reasoning_effort values, and Hy4 Preview is retiring.
		expect(resolveThinkingSpec("step-3.5-flash")).toBeUndefined();
		expect(resolveThinkingSpec("hy4-preview")).toBeUndefined();
		// SenseNova 6.9 Flash stops are conflicting across public reports, so keep SDK default until official docs confirm them.
		expect(resolveThinkingSpec("sensenova-6.9-flash", openai("https://token.sensenova.cn/v1"))).toBeUndefined();
	});
});

describe("model thinking catalog: display names", () => {
	it("names a stop after the depth the vendor applies", () => {
		// xhigh reaches DeepSeek as "max", so the stop is presented as the top level rather than a second-highest one.
		expect(thinkingLabel(resolveThinkingSpec("deepseek-flash")!, "xhigh")).toBe("max");
		expect(thinkingLabel(resolveThinkingSpec("deepseek-flash")!, "low")).toBe("low");
	});

	it("labels the enabled half of an on/off model as on", () => {
		expect(thinkingOptions(resolveThinkingSpec("mimo-v2.6-pro")!)).toEqual([{ value: "off", label: "off" }, { value: "high", label: "on" }]);
	});

	it("returns the level itself for a plain graded model", () => {
		expect(thinkingOptions(resolveThinkingSpec("MiniMax-M3.1-Flash")!).map((option) => option.label)).toEqual(["low", "medium", "high", "xhigh", "max"]);
	});
});
