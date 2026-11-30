import type { InnoModelInfo, InnoThinkingLabel, InnoThinkingLevel } from "../../types/settings.js";
import type { SliderOption } from "../ui/index.js";

type Translate = (key: string) => string;

/** Every level the app knows, lowest first. */
export const ALL_THINKING_LEVELS: InnoThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** Display name of a thinking stop. The backend names a stop after the depth the vendor applies, or "on" for a switch. */
export function thinkingLevelText(t: Translate, level: InnoThinkingLevel, labels?: Partial<Record<InnoThinkingLevel, InnoThinkingLabel>>): string {
	return t(`settings.thinking.levels.${labels?.[level] ?? level}`);
}

/** Slider stops of a model, lowest first; null when the model does not reason. */
export function thinkingSliderOptions(t: Translate, model: InnoModelInfo): SliderOption<InnoThinkingLevel>[] | null {
	const levels = model.reasoning ? model.thinkingLevels : undefined;
	if (!levels?.length) return null;
	return levels.map((level) => ({ value: level, label: thinkingLevelText(t, level, model.thinkingLabels) }));
}

/**
 * The level a model's conversation turns run at: its chat level, else its
 * default level, else wherever the running session is. A stored level the
 * model no longer lists is skipped rather than shown.
 */
export function effectiveThinkingLevel(model: InnoModelInfo, activeLevel?: InnoThinkingLevel): InnoThinkingLevel | undefined {
	const levels = model.thinkingLevels ?? [];
	for (const candidate of [model.chatThinkingLevel, model.thinkingLevel, activeLevel]) {
		if (candidate && levels.includes(candidate)) return candidate;
	}
	return levels[0];
}
