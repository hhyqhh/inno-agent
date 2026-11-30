import { useTranslation } from "react-i18next";
import type { InnoThinkingLabel, InnoThinkingLevel } from "../../types/settings.js";
import { Select, SelectContent, SelectOption, SelectTrigger, SelectValue } from "../ui/index.js";
import { ALL_THINKING_LEVELS, thinkingLevelText } from "../chat/thinking-level.js";

const DEFAULT_VALUE = "default";

/**
 * Default thinking level of a model. The options are the levels the backend
 * resolved for this model, so the list only offers what the model accepts;
 * a stored level the model no longer lists stays selectable instead of vanishing.
 */
export function ThinkingLevelField({ enabled, value, levels = ALL_THINKING_LEVELS, labels, onChange }: {
	enabled: boolean;
	value?: InnoThinkingLevel;
	levels?: InnoThinkingLevel[];
	labels?: Partial<Record<InnoThinkingLevel, InnoThinkingLabel>>;
	onChange: (level?: InnoThinkingLevel) => void;
}) {
	const { t } = useTranslation();
	const options = value && !levels.includes(value)
		? [...levels, value].sort((a, b) => ALL_THINKING_LEVELS.indexOf(a) - ALL_THINKING_LEVELS.indexOf(b))
		: levels;
	return (
		<div className="grid gap-1 text-xs text-[var(--inno-text-muted)]">
			<div className="grid gap-1">
				<label htmlFor="inno-thinking-level">{t("settings.thinking.level")}</label>
				<Select
					value={value ?? DEFAULT_VALUE}
					disabled={!enabled}
					onValueChange={(next) => onChange(next === DEFAULT_VALUE ? undefined : next as InnoThinkingLevel)}
				>
					<SelectTrigger id="inno-thinking-level" className="w-full" aria-label={t("settings.thinking.level")}>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectOption value={DEFAULT_VALUE} label={t("settings.thinking.default")} />
						{options.map((level) => (
							<SelectOption key={level} value={level} label={`${thinkingLevelText(t, level, labels)} (${level})`} />
						))}
					</SelectContent>
				</Select>
			</div>
			<p>{t("settings.thinking.hint")}</p>
		</div>
	);
}
