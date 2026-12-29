import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, CircleOff, Sparkles, Zap } from "lucide-react";
import type { InnoThinkingLabel, InnoThinkingLevel } from "../../types/settings.js";
import { ALL_THINKING_LEVELS, thinkingLevelText } from "../chat/thinking-level.js";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuOptionItem,
	DropdownMenuRadioGroup,
	DropdownMenuTrigger,
	Switch,
} from "../ui/index.js";
import { modelFacetIconUrl, type ModelFacetIconName } from "./shared.js";

const DEFAULT_THINKING_VALUE = "__default__";

/**
 * Facet toggle row rendered with one of the static 3D SVG assets in
 * `public/model-facets/` (always via `<img>` so shared `<defs>` IDs stay isolated).
 */
export function ModelFacetToggleRow({
	icon,
	title,
	description,
	checked,
	onChange,
	disabled = false,
}: {
	icon: ModelFacetIconName;
	title: string;
	description: ReactNode;
	checked: boolean;
	onChange: (next: boolean) => void;
	disabled?: boolean;
}) {
	return (
		<div className="flex min-h-[60px] items-center gap-3.5 py-2.5">
			<span className="flex h-9 w-9 shrink-0 items-center justify-center" aria-hidden="true">
				<img
					src={modelFacetIconUrl(icon)}
					alt=""
					draggable={false}
					className="h-9 w-9 select-none object-contain"
				/>
			</span>
			<div className="min-w-0 flex-1">
				<div className="text-sm font-medium text-[var(--inno-text)]">{title}</div>
				<div className="mt-0.5 text-xs leading-relaxed text-[var(--inno-text-subtle)]">{description}</div>
			</div>
			<Switch checked={checked} onChange={onChange} disabled={disabled} aria-label={title} />
		</div>
	);
}

function ThinkingBars({ index, total }: { index: number; total: number }) {
	const lit = 1 + Math.round((index * 3) / Math.max(total - 1, 1));
	return (
		<span className="inline-flex h-3.5 w-4 items-end justify-center gap-0.5" aria-hidden="true">
			{[0, 1, 2, 3].map((bar) => (
				<i
					key={bar}
					className={`block w-[2.5px] rounded-full bg-current ${bar < lit ? "opacity-90" : "opacity-20"}`}
					style={{ height: `${5 + bar * 3}px` }}
				/>
			))}
		</span>
	);
}

/**
 * Inline default thinking level / reasoning mode selector backed by Radix
 * DropdownMenu for full keyboard navigation (ArrowDown, Escape, focus return)
 * and viewport collision positioning.
 */
export function ThinkingDefaultMenu({
	value,
	levels = ALL_THINKING_LEVELS,
	labels,
	onChange,
}: {
	value?: InnoThinkingLevel;
	levels?: InnoThinkingLevel[];
	labels?: Partial<Record<InnoThinkingLevel, InnoThinkingLabel>>;
	onChange: (next?: InnoThinkingLevel) => void;
}) {
	const { t } = useTranslation();
	const options = value && !levels.includes(value)
		? [...levels, value].sort((a, b) => ALL_THINKING_LEVELS.indexOf(a) - ALL_THINKING_LEVELS.indexOf(b))
		: levels;
	const isToggle = options.every((level) => level === "off" || labels?.[level] === "on");
	const fieldLabel = isToggle
		? t("settings.modelsUi.defaultReasoningMode", "默认推理模式")
		: t("settings.modelsUi.defaultThinkingLevel", "默认思考强度");
	const currentLabel = value
		? thinkingLevelText(t, value, labels)
		: t("settings.modelsUi.followModel", "跟随模型");
	const activeLevels = options.filter((level) => level !== "off");

	const renderStopIcon = (level: InnoThinkingLevel) => {
		if (level === "off") return <CircleOff size={14} />;
		if (labels?.[level] === "on") return <Zap size={14} />;
		return <ThinkingBars index={activeLevels.indexOf(level)} total={activeLevels.length} />;
	};

	return (
		<div className="inline-flex flex-wrap items-center gap-1.5 text-xs text-[var(--inno-text-subtle)]">
			<span>{fieldLabel}</span>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<button
						type="button"
						aria-label={`${fieldLabel}，${currentLabel}`}
						className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium text-[var(--inno-accent)] transition-colors hover:bg-[var(--inno-accent-soft)] data-[state=open]:bg-[var(--inno-accent-soft)]"
					>
						<span>{currentLabel}</span>
						<ChevronDown size={13} aria-hidden="true" />
					</button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="start" className="min-w-[172px]">
					<DropdownMenuRadioGroup
						value={value ?? DEFAULT_THINKING_VALUE}
						onValueChange={(next) =>
							onChange(next === DEFAULT_THINKING_VALUE ? undefined : (next as InnoThinkingLevel))
						}
					>
						<DropdownMenuOptionItem
							value={DEFAULT_THINKING_VALUE}
							icon={<Sparkles size={14} />}
							label={t("settings.modelsUi.followModel", "跟随模型")}
						/>
						{options.map((level) => (
							<DropdownMenuOptionItem
								key={level}
								value={level}
								icon={renderStopIcon(level)}
								label={thinkingLevelText(t, level, labels)}
							/>
						))}
					</DropdownMenuRadioGroup>
				</DropdownMenuContent>
			</DropdownMenu>
		</div>
	);
}
