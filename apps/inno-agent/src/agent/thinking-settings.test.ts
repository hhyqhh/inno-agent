import { afterEach, describe, expect, it } from "vitest";
import { complete, completeSimple } from "@earendil-works/pi-ai/compat";
import type { Model } from "@earendil-works/pi-ai";
import { normalizeModelConfig, setChatThinkingLevel, type InnoConfig, type InnoModelConfig } from "../config.js";
import { completeWikiLlm } from "./pi-llm-completer.js";
import {
	getConfiguredThinkingLevel,
	manualThinkingLevelMap,
	manualThinkingLevelMapFor,
	parseThinkingLevel,
	resolveChatThinkingLevel,
	resolveDefaultThinkingLevel,
	setThinkingLevelResolver,
	THINKING_LEVELS,
	thinkingPreferenceFor,
} from "../shared/thinking-settings.js";

afterEach(() => setThinkingLevelResolver(() => undefined));
const config: InnoModelConfig = { id: "gpt-6.1-sol", name: "GPT", reasoning: true, input: ["text"], contextWindow: 128000, maxTokens: 8192 };
const model = { ...config, api: "openai-responses", provider: "anthropic", baseUrl: "https://example.invalid/v1", cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } } as Model<any>;

function innoConfig(models: InnoModelConfig[], extra: Partial<InnoConfig> = {}): InnoConfig {
	return { defaultProvider: "anthropic", defaultModel: models[0]?.id ?? "", providers: { anthropic: { baseUrl: "https://example.invalid/v1", apiKey: "", models } }, ...extra } as InnoConfig;
}

describe("optional manual thinking preference", () => {
	it("leaves legacy configs unchanged and roundtrips every explicit level", () => {
		expect(normalizeModelConfig(config)).not.toHaveProperty("thinkingLevel");
		expect(normalizeModelConfig(config)).not.toHaveProperty("chatThinkingLevel");
		for (const thinkingLevel of THINKING_LEVELS) {
			expect(normalizeModelConfig({ ...config, thinkingLevel }).thinkingLevel).toBe(thinkingLevel);
			expect(normalizeModelConfig({ ...config, chatThinkingLevel: thinkingLevel }).chatThinkingLevel).toBe(thinkingLevel);
		}
	});
	it.each(["none", "automatic", 1, null, {}])("rejects invalid values %j", value => expect(() => parseThinkingLevel(value)).toThrow("Invalid thinkingLevel"));
	it("does not infer a preference from the model name or provider", () => {
		expect(getConfiguredThinkingLevel(model)).toBeUndefined();
		expect(getConfiguredThinkingLevel(model, "chat")).toBeUndefined();
	});
	it("reads live per-model preferences without borrowing another model's setting", () => {
		let level: "low" | "off" | undefined = "low";
		setThinkingLevelResolver(m => m.provider === model.provider && m.id === model.id ? { default: level } : undefined);
		expect(getConfiguredThinkingLevel(model)).toBe("low");
		expect(getConfiguredThinkingLevel({ ...model, id: "other" })).toBeUndefined();
		level = "off"; expect(getConfiguredThinkingLevel(model)).toBe("off");
		level = undefined; expect(getConfiguredThinkingLevel(model)).toBeUndefined();
	});
	it("only opts into extended SDK levels after explicit selection", () => {
		expect(manualThinkingLevelMap()).toBeUndefined();
		expect(manualThinkingLevelMap("low")).toBeUndefined();
		expect(manualThinkingLevelMap("max")).toEqual({ max: "max" });
		expect(manualThinkingLevelMapFor({})).toBeUndefined();
		expect(manualThinkingLevelMapFor({ chatThinkingLevel: "xhigh" })).toEqual({ xhigh: "xhigh" });
		expect(manualThinkingLevelMapFor({ thinkingLevel: "xhigh", chatThinkingLevel: "max" })).toEqual({ xhigh: "xhigh", max: "max" });
	});
});

describe("per-model thinking purposes", () => {
	it("falls back to the default level for chat and stays unset without any level", () => {
		const onlyDefault = innoConfig([{ ...config, thinkingLevel: "high" }]);
		expect(resolveChatThinkingLevel(onlyDefault, model)).toBe("high");
		expect(resolveDefaultThinkingLevel(onlyDefault, model)).toBe("high");
		const plain = innoConfig([config]);
		expect(thinkingPreferenceFor(plain, model)).toEqual({ chat: undefined, default: undefined });
		expect(resolveChatThinkingLevel(plain, model)).toBeUndefined();
	});
	it("keeps the chat level and the default level independent", () => {
		const both = innoConfig([{ ...config, thinkingLevel: "low", chatThinkingLevel: "max" }]);
		expect(resolveChatThinkingLevel(both, model)).toBe("max");
		expect(resolveDefaultThinkingLevel(both, model)).toBe("low");
	});
	it("ignores a model that does not reason", () => {
		const noReasoning = innoConfig([{ ...config, reasoning: false, thinkingLevel: "high", chatThinkingLevel: "high" }]);
		expect(thinkingPreferenceFor(noReasoning, model)).toBeUndefined();
		expect(resolveChatThinkingLevel(noReasoning, model)).toBeUndefined();
	});
	it("setChatThinkingLevel writes and clears the chat level without touching the input config", () => {
		const base = innoConfig([{ ...config, thinkingLevel: "low" }]);
		const next = setChatThinkingLevel(base, "anthropic", config.id, "high");
		expect(next.providers.anthropic.models[0]).toMatchObject({ thinkingLevel: "low", chatThinkingLevel: "high" });
		expect(base.providers.anthropic.models[0]).not.toHaveProperty("chatThinkingLevel");
		const cleared = setChatThinkingLevel(next, "anthropic", config.id, undefined);
		expect(cleared.providers.anthropic.models[0]).toMatchObject({ thinkingLevel: "low" });
		expect(cleared.providers.anthropic.models[0]).not.toHaveProperty("chatThinkingLevel");
		expect(() => setChatThinkingLevel(base, "anthropic", "missing", "high")).toThrow("not found in config");
	});
	it.each([undefined, "low", "high", "max", "off"] as const)("sends the selected effort %s through actual SDK chat and Wiki adapters", async level => {
		const payloads: any[] = [];
		const fetchStub = async (_input: any, init?: RequestInit) => {
			payloads.push(JSON.parse(String(init?.body)));
			// A valid terminal Responses event is enough to verify outbound parameters.
			return new Response('event: response.completed\ndata: '+JSON.stringify({ type: "response.completed", response: { id: "response-fixture", status: "completed", output: [], usage: { input_tokens: 1, output_tokens: 0, total_tokens: 1 } } })+'\n\n', { headers: { "Content-Type": "text/event-stream" } });
		};
		setThinkingLevelResolver(() => (level === undefined ? undefined : { default: level }));
		const selected = { ...model, thinkingLevelMap: manualThinkingLevelMap(level) };
		await completeWikiLlm(selected, { messages: [] }, { apiKey: "fixture", reasoning: "off", fetch: fetchStub });
		const expected = level === undefined || level === "off" ? "none" : level;
		expect(payloads[0]?.reasoning.effort).toBe(expected);
		await completeSimple(selected, { messages: [] }, { apiKey: "fixture", fetch: fetchStub, reasoning: level === "off" ? undefined : level });
		expect(payloads[1]?.reasoning.effort).toBe(expected);
		// Raw complete is intentionally not used for Wiki: it ignores provider-neutral reasoning.
		if (level === "low") {
			await complete(selected, { messages: [] }, { apiKey: "fixture", fetch: fetchStub, reasoning: "low" });
			expect(payloads[2]?.reasoning.effort).toBe("none");
		}
	});
});
