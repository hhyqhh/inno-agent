import { describe, expect, it, vi } from "vitest";
import { completeSimple } from "@earendil-works/pi-ai/compat";
import type { Api, Model, ThinkingLevel } from "@earendil-works/pi-ai";
import type { InnoModelConfig } from "../config.js";
import { toSdkModel } from "./model-registration.js";

const base: InnoModelConfig = { id: "m", name: "M", reasoning: true, input: ["text"], contextWindow: 128000, maxTokens: 8192 };

function sdk(model: InnoModelConfig, baseUrl: string, api: string = "openai-completions") {
	const registered = toSdkModel(model, { baseUrl, api });
	return { ...registered, api: api as Api, provider: "fixture", baseUrl } as Model<Api>;
}

/** Capture the request body the SDK builds for one thinking level. */
async function requestBody(model: Model<Api>, reasoning?: ThinkingLevel | "off", passthrough = false) {
	const bodies: Record<string, any>[] = [];
	const fetchStub = vi.fn(async (_input: unknown, init?: RequestInit) => {
		bodies.push(JSON.parse(String(init?.body)));
		const chunk = { id: "chunk", object: "chat.completion.chunk", created: 0, model: model.id, choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: "stop" }] };
		return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "Content-Type": "text/event-stream" } });
	});
	// The runner asks for "off" by sending no level at all; `passthrough` hands
	// the raw value to the SDK to exercise its own clamping.
	const requested = reasoning === "off" && !passthrough ? undefined : reasoning;
	await completeSimple(model, { messages: [{ role: "user", content: "hi", timestamp: 0 }] }, { apiKey: "fixture", fetch: fetchStub, reasoning: requested as ThinkingLevel });
	return bodies[0];
}

describe("toSdkModel", () => {
	it("registers thinking levels, request shape and extra fields for a catalog model", () => {
		const minimax = toSdkModel({ ...base, id: "MiniMax-M3" }, { baseUrl: "https://api.minimax.cn/v1" });
		expect(minimax.compat).toMatchObject({ supportsDeveloperRole: false, thinkingFormat: "openai", supportsReasoningEffort: false });
		expect(minimax.samplingParamsByThinkingLevel).toEqual({
			off: { thinking: { type: "disabled" } },
			high: { thinking: { type: "adaptive" } },
		});
		expect(toSdkModel({ ...base, id: "MiniMax-M4" }, { baseUrl: "https://api.minimaxi.com/v1" }).samplingParams).toEqual({ thinking: { type: "adaptive" } });
		expect(toSdkModel({ ...base, id: "MiniMax-M3.1-Flash" }, { baseUrl: "https://api.minimax.cn/v1" }).samplingParams).toEqual({ thinking: { type: "adaptive" } });
	});

	it("keeps the legacy manual opt-in for a model outside the catalog", () => {
		expect(toSdkModel({ ...base, id: "custom-model" }, { baseUrl: "https://example.invalid/v1" })).not.toHaveProperty("thinkingLevelMap");
		expect(toSdkModel({ ...base, id: "custom-model", thinkingLevel: "max" }, { baseUrl: "https://example.invalid/v1" }).thinkingLevelMap).toEqual({ max: "max" });
		expect(toSdkModel({ ...base, id: "custom-model", chatThinkingLevel: "xhigh" }, { baseUrl: "https://example.invalid/v1" }).thinkingLevelMap).toEqual({ xhigh: "xhigh" });
	});

	it("uses the native API shape where one is needed", () => {
		expect(toSdkModel({ ...base, id: "claude-opus-5-5" }, { baseUrl: "https://api.anthropic.com", api: "anthropic-messages" }).compat).toMatchObject({ forceAdaptiveThinking: true });
		// Claude's OpenAI-compatible endpoint cannot steer thinking, so nothing is registered for it.
		expect(toSdkModel({ ...base, id: "claude-opus-5-5" }, { baseUrl: "https://api.anthropic.com/v1" })).not.toHaveProperty("thinkingLevelMap");
	});
});

describe("thinking levels on the wire", () => {
	it("writes DeepSeek's switch and effort", async () => {
		const model = sdk({ ...base, id: "deepseek-flash" }, "https://api.deepseek.com/v1");
		expect(await requestBody(model, "off")).toMatchObject({ thinking: { type: "disabled" } });
		expect(await requestBody(model, "xhigh")).toMatchObject({ thinking: { type: "enabled" }, reasoning_effort: "max" });
	});

	it("sends only reasoning_effort for a model that always thinks", async () => {
		const model = sdk({ ...base, id: "kimi-k3.1-pro" }, "https://api.moonshot.cn/v1");
		const body = await requestBody(model, "high");
		expect(body).toMatchObject({ reasoning_effort: "high" });
		expect(body).not.toHaveProperty("thinking");
	});

	it("writes Zhipu's and Qwen's switches", async () => {
		const glm = sdk({ ...base, id: "glm-5.2" }, "https://open.bigmodel.cn/api/paas/v4");
		expect(await requestBody(glm, "off")).toMatchObject({ thinking: { type: "disabled" } });
		expect(await requestBody(glm, "xhigh")).toMatchObject({ thinking: { type: "enabled" }, reasoning_effort: "max" });
		const qwen = sdk({ ...base, id: "qwen3.7-plus" }, "https://dashscope.aliyuncs.com/compatible-mode/v1");
		expect(await requestBody(qwen, "off")).toMatchObject({ enable_thinking: false });
		expect(await requestBody(qwen, "high")).toMatchObject({ enable_thinking: true });
	});

	it("adds MiniMax's adaptive switch and a plain toggle for MiMo", async () => {
		const minimax = sdk({ ...base, id: "MiniMax-M3" }, "https://api.minimax.cn/v1");
		expect(await requestBody(minimax, "off")).toMatchObject({ thinking: { type: "disabled" } });
		expect(await requestBody(minimax, "high")).toMatchObject({ thinking: { type: "adaptive" } });
		const minimaxM4 = sdk({ ...base, id: "MiniMax-M4" }, "https://api.minimaxi.com/v1");
		expect(await requestBody(minimaxM4, "high")).toMatchObject({ thinking: { type: "adaptive" }, reasoning_effort: "high" });
		expect(await requestBody(minimaxM4, "off", true)).toMatchObject({ thinking: { type: "adaptive" }, reasoning_effort: "low" });
		const mimo = sdk({ ...base, id: "mimo-v2.6-pro" }, "https://api.xiaomimimo.com/v1");
		expect(await requestBody(mimo, "off")).toMatchObject({ thinking: { type: "disabled" } });
		expect(await requestBody(mimo, "high")).toMatchObject({ thinking: { type: "enabled" } });
		expect(await requestBody(mimo, "high")).not.toHaveProperty("reasoning_effort");
	});

	it("drops a level the model rejects down to the nearest supported one", async () => {
		// GLM-5.3 cannot turn thinking off: the SDK clamps "off" up to its lowest level.
		const model = sdk({ ...base, id: "glm-5.3" }, "https://open.bigmodel.cn/api/paas/v4");
		expect(await requestBody(model, "off", true)).toMatchObject({ thinking: { type: "enabled" }, reasoning_effort: "low" });
	});
});
