import type { Model, ModelThinkingLevel } from "@earendil-works/pi-ai";

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

/** The level the SDK starts from when a reasoning model has no configured level. */
export const DEFAULT_CHAT_THINKING_LEVEL: ModelThinkingLevel = "medium";

export function parseThinkingLevel(value: unknown): ModelThinkingLevel | undefined {
	if (value === undefined) return undefined;
	if (!THINKING_LEVELS.includes(value as ModelThinkingLevel)) throw new Error("Invalid thinkingLevel");
	return value as ModelThinkingLevel;
}

/** The two per-model levels. `thinkingLevel` is the model's default; `chatThinkingLevel` is what conversation turns use. */
export interface ThinkingPreference {
	chat?: ModelThinkingLevel;
	default?: ModelThinkingLevel;
}

export type ThinkingPurpose = keyof ThinkingPreference;

type ThinkingConfigLike = {
	providers: Record<string, { models: ReadonlyArray<{ id: string; reasoning: boolean; thinkingLevel?: ModelThinkingLevel; chatThinkingLevel?: ModelThinkingLevel }> }>
};

/**
 * A model's configured levels. Undefined when the model does not reason at
 * all; a missing chat level falls back to the default level so existing
 * configs keep their behavior.
 */
export function thinkingPreferenceFor(config: ThinkingConfigLike, model: Pick<Model<any>, "provider" | "id">): ThinkingPreference | undefined {
	const configured = config.providers[model.provider]?.models.find(m => m.id === model.id);
	if (!configured?.reasoning) return undefined;
	return { chat: configured.chatThinkingLevel ?? configured.thinkingLevel, default: configured.thinkingLevel };
}

export function resolveChatThinkingLevel(config: ThinkingConfigLike, model: Pick<Model<any>, "provider" | "id">): ModelThinkingLevel | undefined {
	return thinkingPreferenceFor(config, model)?.chat;
}

export function resolveDefaultThinkingLevel(config: ThinkingConfigLike, model: Pick<Model<any>, "provider" | "id">): ModelThinkingLevel | undefined {
	return thinkingPreferenceFor(config, model)?.default;
}

// Like the agent's ConfigHolder, this resolver is process-local. The callback
// reads live config after provider edits; no keys or copied config are stored.
let resolvePreference: (model: Pick<Model<any>, "provider" | "id">) => ThinkingPreference | undefined = () => undefined;
export function setThinkingLevelResolver(resolver: typeof resolvePreference): void { resolvePreference = resolver; }

/** Configured level of a model for one purpose, read through the live-config resolver. */
export function getConfiguredThinkingLevel(model: Pick<Model<any>, "provider" | "id">, purpose: ThinkingPurpose = "default"): ModelThinkingLevel | undefined {
	const preference = resolvePreference(model);
	return preference?.[purpose];
}

/**
 * Legacy opt-in for models missing from the thinking catalog. The SDK hides
 * the extended levels on unknown custom models unless explicitly mapped; a
 * manual choice opts into that value. It is NOT capability detection.
 */
export function manualThinkingLevelMap(level?: ModelThinkingLevel) {
	return level === "xhigh" || level === "max" ? { [level]: level } : undefined;
}

/**
 * Same opt-in as `manualThinkingLevelMap`, checking both the model's default
 * level and its persisted chat level so a chat-only `xhigh`/`max` selection
 * is never hidden or clamped back down on reload or model switch.
 */
export function manualThinkingLevelMapFor(model: { thinkingLevel?: ModelThinkingLevel; chatThinkingLevel?: ModelThinkingLevel }) {
	const map: Partial<Record<"xhigh" | "max", "xhigh" | "max">> = {};
	for (const level of [model.thinkingLevel, model.chatThinkingLevel]) {
		if (level === "xhigh" || level === "max") map[level] = level;
	}
	return Object.keys(map).length > 0 ? map : undefined;
}
