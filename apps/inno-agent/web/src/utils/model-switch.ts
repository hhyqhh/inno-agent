import type { TFunction } from "i18next";
import type { ModelSwitchNotice, TurnModelConfig } from "../types/chat.js";
import type { InnoModelInfo, InnoSettings, InnoThinkingLevel } from "../types/settings.js";
import { effectiveThinkingLevel, thinkingLevelText } from "../react/chat/thinking-level.js";

type Translate = TFunction | ((key: string, defaultValueOrOptions?: string | Record<string, unknown>, options?: Record<string, unknown>) => string);

const THINKING_LEVEL_SET = new Set<string>(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

function isThinkingLevel(value: string | undefined): value is InnoThinkingLevel {
	return Boolean(value && THINKING_LEVEL_SET.has(value));
}

function findModelInfo(
	models: readonly InnoModelInfo[],
	provider: string | undefined,
	modelId: string | undefined,
): InnoModelInfo | undefined {
	if (!modelId) return undefined;
	if (provider) {
		const exact = models.find((m) => m.provider === provider && m.id === modelId);
		if (exact) return exact;
	}
	return models.find((m) => m.id === modelId);
}

function modelSupportsThinking(model: InnoModelInfo | undefined): boolean {
	if (!model) return true;
	if (!model.reasoning) return false;
	const levels = model.thinkingLevels;
	if (!levels || levels.length === 0) return false;
	return levels.length > 1 || levels[0] !== "off";
}

export function resolveEffectiveModelConfig(
	settings: InnoSettings | null | undefined,
	override?: {
		modelOverride?: { provider: string; id: string } | null;
		thinkingLevelOverride?: InnoThinkingLevel | null;
	},
): TurnModelConfig | undefined {
	if (!settings) return undefined;
	const provider = override?.modelOverride?.provider || settings.defaultProvider;
	const modelId = override?.modelOverride?.id || settings.defaultModel;
	if (!provider && !modelId) return undefined;
	const models = settings.availableModels ?? settings.configuredModels ?? [];
	const baseModel = findModelInfo(models, provider, modelId);
	let thinkingLevel: string | undefined;
	if (baseModel) {
		if (modelSupportsThinking(baseModel)) {
			const effectiveModel = override?.thinkingLevelOverride
				? { ...baseModel, chatThinkingLevel: override.thinkingLevelOverride }
				: baseModel;
			thinkingLevel = effectiveThinkingLevel(
				effectiveModel,
				override?.modelOverride ? undefined : settings.activeThinkingLevel,
			);
		}
	} else if (override?.thinkingLevelOverride) {
		thinkingLevel = override.thinkingLevelOverride;
	} else if (!override?.modelOverride && settings.activeThinkingLevel) {
		thinkingLevel = settings.activeThinkingLevel;
	}
	return {
		...(provider ? { provider } : {}),
		...(modelId ? { modelId } : {}),
		...(thinkingLevel ? { thinkingLevel } : {}),
	};
}

export function diffModelConfigs(
	previous: TurnModelConfig | undefined,
	current: TurnModelConfig | undefined,
): ModelSwitchNotice | undefined {
	if (!previous || !current) return undefined;
	const modelChanged = Boolean(
		previous.modelId
		&& current.modelId
		&& (previous.provider !== current.provider || previous.modelId !== current.modelId),
	);
	const thinkingChanged = Boolean(
		previous.thinkingLevel
		&& current.thinkingLevel
		&& previous.thinkingLevel !== current.thinkingLevel,
	);
	if (!modelChanged && !thinkingChanged) return undefined;
	return {
		...(previous.provider ? { fromProvider: previous.provider } : {}),
		...(previous.modelId ? { fromModelId: previous.modelId } : {}),
		...(previous.thinkingLevel ? { fromThinkingLevel: previous.thinkingLevel } : {}),
		...(current.provider ? { toProvider: current.provider } : {}),
		...(current.modelId ? { toModelId: current.modelId } : {}),
		...(current.thinkingLevel ? { toThinkingLevel: current.thinkingLevel } : {}),
	};
}

function translateKey(
	t: Translate,
	key: string,
	fallback: string,
	options?: Record<string, unknown>,
): string {
	return (t as (k: string, def: string, opts?: Record<string, unknown>) => string)(key, fallback, options);
}

function formatLevelLabel(
	level: string | undefined,
	model: InnoModelInfo | undefined,
	t: Translate,
): string | undefined {
	if (!level || !isThinkingLevel(level)) return undefined;
	if (!modelSupportsThinking(model)) return undefined;
	return thinkingLevelText((key) => (t as (k: string) => string)(key), level, model?.thinkingLabels);
}

/**
 * Format a persisted or live model/thinking switch into a concise comparison string:
 * - Model changed: "模型A（中） → 模型B（高）" (omitting parentheses for non-reasoning models)
 * - Only thinking level changed on the same model: "思考强度：中 → 高"
 * Returns null if the diff collapses to a no-op (e.g. non-reasoning model noise).
 */
export function formatModelSwitchNotice(
	notice: ModelSwitchNotice,
	models: readonly InnoModelInfo[],
	t: Translate,
): string | null {
	const fromModel = findModelInfo(models, notice.fromProvider, notice.fromModelId);
	const toModel = findModelInfo(models, notice.toProvider, notice.toModelId);
	const fromName = fromModel?.name || notice.fromModelId || "";
	const toName = toModel?.name || notice.toModelId || "";
	const fromLevel = formatLevelLabel(notice.fromThinkingLevel, fromModel, t);
	const toLevel = formatLevelLabel(notice.toThinkingLevel, toModel, t);

	const modelChanged = Boolean(
		notice.fromModelId
		&& notice.toModelId
		&& (notice.fromProvider !== notice.toProvider || notice.fromModelId !== notice.toModelId),
	);

	if (modelChanged) {
		const formatEndpoint = (name: string, level: string | undefined): string => {
			if (!level) return name;
			return translateKey(t, "chat.modelSwitch.modelWithLevel", "{{model}}（{{level}}）", { model: name, level });
		};
		const fromText = formatEndpoint(fromName, fromLevel);
		const toText = formatEndpoint(toName, toLevel);
		if (fromText && toText) return `${fromText} → ${toText}`;
		if (toText) return translateKey(t, "chat.modelSwitch.switchedTo", "已切换至 {{target}}", { target: toText });
		return null;
	}

	if (fromLevel && toLevel && fromLevel !== toLevel) {
		return translateKey(t, "chat.modelSwitch.thinkingChanged", "思考强度：{{from}} → {{to}}", {
			from: fromLevel,
			to: toLevel,
		});
	}

	return null;
}
