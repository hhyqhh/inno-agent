/**
 * The single place that turns a configured model into the object the SDK
 * registers. Every registration site (runtime registry, extension factory,
 * subagent models.json) goes through here, so a model's thinking levels and
 * request shape cannot drift between them.
 */
import type { Api, Model, ThinkingLevelMap } from "@earendil-works/pi-ai";
import { resolveThinkingSpec, type ThinkingLevel, type ThinkingSpec } from "../shared/model-thinking-catalog.js";
import { manualThinkingLevelMapFor } from "../shared/thinking-settings.js";
import type { InnoModelConfig, InnoProviderConfig } from "../config.js";

type SamplingParams = Record<string, unknown>;
type Compat = NonNullable<Model<Api>["compat"]>;

/** pi-ai reads `samplingParamsByThinkingLevel` but the agent SDK's public model type omits it. */
export interface SdkModelConfig {
	id: string;
	name: string;
	reasoning: boolean;
	input: InnoModelConfig["input"];
	cost: { input: number; output: number; cacheRead: number; cacheWrite: number };
	contextWindow: number;
	maxTokens: number;
	compat: Compat;
	thinkingLevelMap?: ThinkingLevelMap;
	samplingParams?: SamplingParams;
	samplingParamsByThinkingLevel?: Partial<Record<ThinkingLevel, SamplingParams>>;
}

interface WireFields {
	compat?: Record<string, unknown>;
	samplingParams?: SamplingParams;
	samplingParamsByThinkingLevel?: Partial<Record<ThinkingLevel, SamplingParams>>;
}

/**
 * Request fields for each wire. Formats the SDK does not know are expressed
 * with per-level sampling params, which pi-ai merges after its named fields.
 */
function thinkingWireFields(spec: ThinkingSpec): WireFields {
	switch (spec.wire) {
		case "reasoning-effort":
			return { compat: { thinkingFormat: "openai", supportsReasoningEffort: true } };
		case "responses-effort":
		case "google":
			return {};
		case "anthropic":
			return spec.forceAdaptiveThinking ? { compat: { forceAdaptiveThinking: true } } : {};
		case "deepseek":
			return { compat: { thinkingFormat: "deepseek", supportsReasoningEffort: true } };
		case "thinking-toggle":
			// Same thinking.type switch as DeepSeek, without a graded effort field.
			return { compat: { thinkingFormat: "deepseek", supportsReasoningEffort: false } };
		case "zai":
			return { compat: { thinkingFormat: "zai", supportsReasoningEffort: true } };
		case "qwen":
			return { compat: { thinkingFormat: "qwen", supportsReasoningEffort: false } };
		case "qwen-effort":
			return { compat: { thinkingFormat: "qwen", supportsReasoningEffort: true } };
		case "minimax-adaptive":
			return {
				compat: { thinkingFormat: "openai", supportsReasoningEffort: true },
				samplingParams: { thinking: { type: "adaptive" } },
			};
		case "minimax-toggle":
			return {
				compat: { thinkingFormat: "openai", supportsReasoningEffort: false },
				samplingParamsByThinkingLevel: {
					off: { thinking: { type: "disabled" } },
					high: { thinking: { type: "adaptive" } },
				},
			};
	}
}

export function toSdkModel(model: InnoModelConfig, provider: Pick<InnoProviderConfig, "baseUrl" | "api">): SdkModelConfig {
	const spec = resolveThinkingSpec(model.id, provider);
	const { compat: wireCompat, samplingParams, samplingParamsByThinkingLevel } = spec ? thinkingWireFields(spec) : {};
	// A model outside the catalog keeps the legacy manual opt-in for both its
	// default and chat levels so selecting xhigh/max in chat stays available.
	const legacyMap = manualThinkingLevelMapFor(model);
	const thinkingLevelMap = spec ? spec.map : legacyMap;
	return {
		id: model.id,
		name: model.name,
		reasoning: model.reasoning,
		input: model.input,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: model.contextWindow,
		maxTokens: model.maxTokens,
		...(thinkingLevelMap ? { thinkingLevelMap } : {}),
		compat: { supportsDeveloperRole: false, ...wireCompat } as Compat,
		...(samplingParams ? { samplingParams } : {}),
		...(samplingParamsByThinkingLevel ? { samplingParamsByThinkingLevel } : {}),
	};
}
