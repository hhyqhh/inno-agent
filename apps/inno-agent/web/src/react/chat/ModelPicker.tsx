import { memo, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronDown, Cpu, Settings2 } from "lucide-react";
import { AnimatePresence, motion, useReducedMotionConfig, type Transition } from "motion/react";
import { useTranslation } from "react-i18next";
import type { InnoModelInfo, InnoThinkingLevel } from "../../types/settings.js";
import { findPreset } from "../settings/provider-presets.js";
import {
	MenuOption,
	Popover,
	PopoverContent,
	PopoverTrigger,
	RollingLabel,
	Separator,
	Slider,
	Tooltip,
	sliderTierForIndex,
	type RollingLabelDirection,
	type SliderOption,
	useUITransition,
} from "../ui/index.js";
import { ModelProviderIcon } from "./ModelProviderIcon.js";
import { effectiveThinkingLevel, thinkingLevelText, thinkingSliderOptions } from "./thinking-level.js";

export interface ModelPickerProps {
	models: InnoModelInfo[];
	currentModel?: InnoModelInfo;
	/** Level the running session is at, shown until the model has one of its own. */
	activeThinkingLevel?: InnoThinkingLevel;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onSelect: (model: InnoModelInfo) => void;
	/** Set the current model's chat thinking level; null clears it back to the model's default. */
	onThinkingLevelChange: (level: InnoThinkingLevel | null) => void;
	/** When false, selecting the model's default level passes it verbatim instead of null (used by btw overrides). */
	clearOnDefault?: boolean;
	isSavingModel: boolean;
	isSavingThinkingLevel: boolean;
	/** Model switches are locked, e.g. while a turn is streaming. */
	locked: boolean;
	onOpenSettings: () => void;
}

// Rely on `-webkit-text-fill-color: transparent` rather than `color: transparent`
// so switching off max never transitions text color from invisible alpha 0.
const MAX_THINKING_TEXT_GRADIENT =
	"bg-[image:var(--inno-thinking-max-gradient)] bg-clip-text [-webkit-text-fill-color:transparent]";

const modelKey = (model: InnoModelInfo) => JSON.stringify([model.provider, model.id]);

interface ModelOptionListProps {
	models: InnoModelInfo[];
	selectedKey: string;
	locked: boolean;
	isSavingModel: boolean;
	onSelect: (model: InnoModelInfo) => void;
	label: string;
	customBadgeLabel: string;
}

const ModelOptionList = memo(function ModelOptionList({
	models,
	selectedKey,
	locked,
	isSavingModel,
	onSelect,
	label,
	customBadgeLabel,
}: ModelOptionListProps) {
	return (
		<div role="listbox" aria-label={label} className="inno-composer-model-list flex min-h-0 max-h-[264px] flex-col gap-0.5 overflow-x-hidden overflow-y-auto">
			{models.map((model) => {
				const selected = modelKey(model) === selectedKey;
				const hasProviderBrand = Boolean(findPreset(model.provider)?.iconSrc);
				const displayName = model.name || model.id;
				return (
					<MenuOption
						key={modelKey(model)}
						role="option"
						aria-selected={selected}
						aria-disabled={locked || undefined}
						className="inno-composer-model-option group/model-option min-h-9 gap-[9px] rounded-[9px] px-2.5 py-[5px] text-inno-caption font-normal leading-[1.4] text-inno-text"
						onClick={() => {
							if (isSavingModel || locked) return;
							onSelect(model);
						}}
					>
						<span className="inno-composer-model-option-icon inline-flex h-[18px] w-[18px] flex-none items-center justify-center text-inno-text-subtle" aria-hidden="true"><ModelProviderIcon provider={model.provider} modelId={model.id} size={18} /></span>
						<span className="inno-composer-model-option-name-wrap inline-flex min-w-0 flex-1 items-center gap-1.5">
							<Tooltip label={displayName} tier="passive" onlyWhenTruncated>
								<span className="inno-composer-model-option-name min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{displayName}</span>
							</Tooltip>
							{!hasProviderBrand ? (
								<span className="inno-composer-model-option-custom-badge inline-flex h-[18px] flex-none items-center rounded-full border border-inno-border bg-inno-surface-muted px-[7px] text-inno-micro font-medium leading-none text-inno-text-subtle whitespace-nowrap transition-[background-color,border-color,box-shadow] duration-[var(--inno-dur-ui)] ease-inno-out group-[:hover:not([aria-disabled='true'])]/model-option:border-inno-border-strong/80 group-[:hover:not([aria-disabled='true'])]/model-option:bg-inno-surface group-[:hover:not([aria-disabled='true'])]/model-option:shadow-[0_1px_1.5px_rgba(15,23,42,0.04)] dark:bg-[color-mix(in_srgb,var(--inno-surface)_72%,var(--inno-background))] dark:group-[:hover:not([aria-disabled='true'])]/model-option:bg-[color-mix(in_srgb,var(--inno-background)_42%,var(--inno-surface-muted))] dark:group-[:hover:not([aria-disabled='true'])]/model-option:shadow-none">
									{customBadgeLabel}
								</span>
							) : null}
						</span>
						{selected ? <Check size={15} strokeWidth={2.2} className="inno-composer-model-option-check flex-none text-inno-text" aria-hidden="true" /> : null}
					</MenuOption>
				);
			})}
		</div>
	);
});

interface ThinkingLevelSectionProps {
	currentModel: InnoModelInfo;
	selectedKey: string;
	thinkingOptions: readonly SliderOption<InnoThinkingLevel>[];
	currentLevel: InnoThinkingLevel;
	displayLevel: InnoThinkingLevel;
	isMaxThinking: boolean;
	locked: boolean;
	busy: boolean;
	onPreviewLevel: (level: InnoThinkingLevel) => void;
	onCommitLevel: (level: InnoThinkingLevel) => void;
	sectionTransition: Transition;
}

/**
 * Thinking-level slider and rolling status pill inside the model popover.
 */
function ThinkingLevelSection({
	currentModel,
	selectedKey,
	thinkingOptions,
	currentLevel,
	displayLevel,
	isMaxThinking,
	locked,
	busy,
	onPreviewLevel,
	onCommitLevel,
	sectionTransition,
}: ThinkingLevelSectionProps) {
	const { t } = useTranslation();
	const displayIndex = Math.max(0, thinkingOptions.findIndex((option) => option.value === displayLevel));
	const [rollState, setRollState] = useState<{
		selectedKey: string;
		index: number;
		direction: RollingLabelDirection;
	}>(() => ({
		selectedKey,
		index: displayIndex,
		direction: "up",
	}));
	if (rollState.selectedKey !== selectedKey) {
		setRollState({ selectedKey, index: displayIndex, direction: "up" });
	} else if (rollState.index !== displayIndex) {
		setRollState({
			selectedKey,
			index: displayIndex,
			direction: displayIndex >= rollState.index ? "up" : "down",
		});
	}
	const displayTier = locked ? "off" : sliderTierForIndex(displayIndex, thinkingOptions.length);
	const reducedMotion = Boolean(useReducedMotionConfig());

	const maxBadgeActive = isMaxThinking && !locked;
	const displayLabel = thinkingLevelText(t, displayLevel, currentModel.thinkingLabels);
	const badgeSizeKey = `${displayLabel}\u0000${maxBadgeActive ? "1" : "0"}`;
	const valueBadgeRef = useRef<HTMLSpanElement>(null);
	const lastBadgeRef = useRef<{ key: string; width: number } | null>(null);
	const widthAnimationRef = useRef<Animation | null>(null);

	useLayoutEffect(() => {
		const el = valueBadgeRef.current;
		if (!el) return;
		const running = widthAnimationRef.current;
		// Sample active mid-flight width only while WAAPI is still driving `width`
		// (guarding against the frame where an animation finished before `onfinish`).
		const activeWidth = running?.playState === "running" ? Number.parseFloat(getComputedStyle(el).width) : Number.NaN;
		running?.cancel();
		widthAnimationRef.current = null;

		const nextWidth = Number.parseFloat(getComputedStyle(el).width);
		if (!Number.isFinite(nextWidth) || nextWidth <= 0) return;

		const previous = lastBadgeRef.current;
		lastBadgeRef.current = { key: badgeSizeKey, width: nextWidth };

		if (
			reducedMotion
			|| !previous
			|| previous.key === badgeSizeKey
			|| typeof el.animate !== "function"
		) {
			return;
		}
		const fromWidth = Number.isFinite(activeWidth) && activeWidth > 0 ? activeWidth : previous.width;
		if (Math.abs(fromWidth - nextWidth) <= 0.5) return;
		// Match RollingLabel's 220ms roll curve without forwards fill so width
		// returns to natural CSS auto sizing once the transition settles.
		const animation = el.animate(
			[{ width: `${fromWidth}px` }, { width: `${nextWidth}px` }],
			{ duration: 220, easing: "cubic-bezier(0.4, 0, 0.2, 1)" },
		);
		widthAnimationRef.current = animation;
		const clearRef = () => {
			if (widthAnimationRef.current === animation) widthAnimationRef.current = null;
		};
		animation.onfinish = clearRef;
		animation.oncancel = clearRef;
	}, [badgeSizeKey, reducedMotion]);

	useEffect(() => () => {
		widthAnimationRef.current?.cancel();
		widthAnimationRef.current = null;
	}, []);

	const valueToneClass = maxBadgeActive
		? "border-[color-mix(in_srgb,var(--inno-slider-fill-max)_28%,transparent)] bg-[linear-gradient(100deg,color-mix(in_srgb,var(--inno-slider-fill)_12%,var(--inno-surface))_0%,color-mix(in_srgb,var(--inno-slider-fill-max)_16%,var(--inno-surface))_100%)] shadow-[0_1px_6px_-1px_color-mix(in_srgb,var(--inno-slider-fill-max)_26%,transparent),inset_0_1px_0_rgba(255,255,255,0.45)] text-inno-text-subtle"
		: displayTier === "low" || displayTier === "mid"
			? "border-transparent bg-inno-accent-soft text-inno-accent"
			: "border-transparent bg-inno-surface-muted text-inno-text-subtle";

	return (
		<motion.div
			className="inno-composer-thinking-collapse flex-none overflow-hidden"
			initial={{ height: 0, opacity: 0 }}
			animate={{ height: "auto", opacity: 1 }}
			exit={{ height: 0, opacity: 0 }}
			transition={sectionTransition}
		>
			<Separator decorative={false} className="inno-composer-model-separator mx-2 mt-1.5 mb-0 data-[orientation=horizontal]:w-auto" />
			<div className="inno-composer-thinking px-2.5 pt-[9px] pb-1" data-testid="composer-thinking">
				<div className="inno-composer-thinking-heading mb-[7px] flex min-h-[22px] items-center justify-between gap-2">
					<span className="inno-composer-thinking-title text-inno-caption font-semibold leading-[1.35] text-inno-text">{t("chat.thinkingLevel")}</span>
					<span
						ref={valueBadgeRef}
						className={`inno-composer-thinking-value inline-grid h-[22px] min-w-[48px] place-items-center overflow-hidden rounded-full border px-2.5 text-xs font-medium transition-[background-color,color,border-color,box-shadow] duration-[var(--inno-dur-ui)] ease-inno-out ${valueToneClass}`}
						data-testid="composer-thinking-value"
						data-tier={displayTier}
						data-max={maxBadgeActive ? "true" : undefined}
					>
						<RollingLabel
							label={displayLabel}
							direction={rollState.direction}
							className="justify-items-center"
							textClassName={maxBadgeActive ? `font-semibold ${MAX_THINKING_TEXT_GRADIENT}` : undefined}
						/>
					</span>
				</div>
				{thinkingOptions.length > 1 ? (
					<Slider
						aria-label={t("chat.thinkingLevel")}
						options={thinkingOptions}
						value={currentLevel}
						onValueChange={onPreviewLevel}
						onValueCommit={onCommitLevel}
						disabled={locked}
						busy={busy}
					/>
				) : null}
			</div>
		</motion.div>
	);
}

/**
 * Model picker for the composer. A popover rather than a menu because the
 * panel holds a slider: a menu's hover focus and typeahead would interrupt it.
 * The model list sits on top and the thinking-level slider underneath. Picking
 * a model or a level keeps the panel open so the two can be adjusted in a row;
 * one outside click or Escape closes it.
 */
export function ModelPicker({
	models,
	currentModel,
	activeThinkingLevel,
	open,
	onOpenChange,
	onSelect,
	onThinkingLevelChange,
	clearOnDefault = true,
	isSavingModel,
	isSavingThinkingLevel,
	locked,
	onOpenSettings,
}: ModelPickerProps) {
	const { t } = useTranslation();
	const headingId = useId();
	const uiTransition = useUITransition();
	const sectionTransition = useUITransition("modal");
	const selectedKey = currentModel ? modelKey(currentModel) : "";
	const triggerLabel = currentModel
		? (currentModel.name || currentModel.id)
		: models.length > 0
			? t("chat.noModelSelected", "未选择模型")
			: t("chat.modelUnavailable");
	// Only dim controls when truly unavailable or locked during streaming; keep
	// brief model/thinking saves visually steady so clicking a model never flickers.
	const triggerDisabled = models.length === 0 || locked;

	const thinkingOptions = currentModel ? thinkingSliderOptions(t, currentModel) : null;
	const currentLevel = currentModel ? effectiveThinkingLevel(currentModel, activeThinkingLevel) : undefined;
	const thinkingBusy = isSavingThinkingLevel || isSavingModel;

	// Hold live drag/keyboard previews and optimistic post-commit values here so
	// both the trigger summary and the popover badge stay in sync until settled.
	const [preview, setPreview] = useState<{
		selectedKey: string;
		level: InnoThinkingLevel;
		committed: boolean;
	} | null>(null);
	const wasThinkingBusyRef = useRef(false);
	const wasOpenRef = useRef(open);
	useEffect(() => {
		setPreview(null);
	}, [selectedKey, currentLevel]);
	useEffect(() => {
		const prevOpen = wasOpenRef.current;
		wasOpenRef.current = open;
		if (prevOpen && !open) {
			// Drop uncommitted drag previews on close, while keeping in-flight
			// committed values so the trigger never flickers back mid-save.
			setPreview((prev) => (prev?.committed ? prev : null));
		} else if (!prevOpen && open && !thinkingBusy) {
			setPreview(null);
		}
	}, [open, thinkingBusy]);
	useEffect(() => {
		// Reset the optimistic slider position once a save settles, even if it failed and currentLevel did not change.
		if (wasThinkingBusyRef.current && !thinkingBusy) {
			setPreview(null);
		}
		wasThinkingBusyRef.current = thinkingBusy;
	}, [thinkingBusy]);

	const activePreviewLevel =
		preview && preview.selectedKey === selectedKey && thinkingOptions?.some((option) => option.value === preview.level)
			? preview.level
			: undefined;
	const displayLevel = activePreviewLevel ?? currentLevel;
	const hasMultipleThinkingStops = Boolean(thinkingOptions && thinkingOptions.length > 1);
	const isMaxThinking = Boolean(
		hasMultipleThinkingStops &&
		displayLevel &&
		displayLevel === thinkingOptions?.[thinkingOptions.length - 1]?.value,
	);
	// Fixed single-stop reasoning models omit the trigger tag to avoid redundant chrome.
	const triggerThinkingLabel =
		currentModel && hasMultipleThinkingStops && displayLevel
			? thinkingLevelText(t, displayLevel, currentModel.thinkingLabels)
			: null;
	const triggerAriaLabel = triggerThinkingLabel
		? `${t("chat.selectModel")} · ${triggerLabel} · ${t("chat.thinkingLevel")} ${triggerThinkingLabel}`
		: `${t("chat.selectModel")} · ${triggerLabel}`;

	const handleThinkingPreview = (level: InnoThinkingLevel) => {
		setPreview({ selectedKey, level, committed: false });
	};
	const handleThinkingCommit = (level: InnoThinkingLevel) => {
		if (!currentModel) return;
		if (level === currentModel.chatThinkingLevel) {
			setPreview(null);
			return;
		}
		setPreview({ selectedKey, level, committed: true });
		// Landing back on the model's default level clears the chat-level override
		// in main chat; btw passes clearOnDefault={false} so it does not bounce back
		// to the main model's chatThinkingLevel.
		onThinkingLevelChange(clearOnDefault && level === currentModel.thinkingLevel ? null : level);
	};

	return (
		<Popover open={open && models.length > 0} onOpenChange={onOpenChange}>
			<PopoverTrigger asChild>
				<button
					type="button"
					className="inno-composer-model-trigger inno-composer-subrow-control flex h-8 shrink-0 select-none items-center gap-1.5 rounded-lg border-0 bg-transparent px-2 text-inno-caption font-normal leading-[18px] text-inno-text-muted shadow-none transition-[background-color,color] duration-[var(--inno-dur-ui)] ease-inno-out enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-text aria-[expanded=true]:bg-inno-surface-muted aria-[expanded=true]:text-inno-text disabled:cursor-not-allowed disabled:opacity-[0.56]"
					aria-label={triggerAriaLabel}
					disabled={triggerDisabled}
				>
					{currentModel ? <ModelProviderIcon provider={currentModel.provider} modelId={currentModel.id} /> : <Cpu size={15} aria-hidden="true" />}
					<Tooltip label={triggerLabel} tier="passive" onlyWhenTruncated disabled={open}>
						<span className="inno-composer-model-label min-w-0 truncate whitespace-nowrap">{triggerLabel}</span>
					</Tooltip>
					{triggerThinkingLabel ? (
						<span
							className={`inno-composer-model-thinking shrink-0 whitespace-nowrap text-inno-text-faint ${
								isMaxThinking
									? `font-semibold ${MAX_THINKING_TEXT_GRADIENT}`
									: "font-normal"
							}`}
							data-testid="composer-model-thinking"
							data-max={isMaxThinking ? "true" : undefined}
						>
							{triggerThinkingLabel}
						</span>
					) : null}
					<motion.span className="inno-composer-model-chevron inline-flex shrink-0" animate={{ rotate: open ? 180 : 0 }} transition={uiTransition}>
						<ChevronDown size={13} aria-hidden="true" />
					</motion.span>
				</button>
			</PopoverTrigger>
			{/* Reserve top collision padding so the upward popover clears the macOS titlebar/traffic-light inset. */}
			<PopoverContent align="end" side="top" sideOffset={10} collisionPadding={{ top: 40, right: 8, bottom: 8, left: 8 }} aria-labelledby={headingId} className="inno-composer-model-menu flex w-[min(304px,calc(100vw-24px))] max-h-[min(440px,var(--radix-popover-content-available-height,440px),calc(100dvh-24px))] flex-col overflow-hidden rounded-[15px] p-2 shadow-[0_12px_34px_-9px_rgba(32,52,97,0.14),0_2px_6px_rgba(38,56,87,0.03)]">
				<header className="inno-composer-model-header mb-1 flex h-[30px] flex-none items-center justify-between gap-2 pr-0.5 pl-2.5">
					<h2 id={headingId} className="inno-composer-model-title m-0 text-inno-caption font-semibold leading-[1.35] text-inno-text">{t("chat.selectModel")}</h2>
					<button type="button" className="inno-composer-model-manage inline-flex h-[26px] flex-none cursor-pointer items-center gap-1 rounded-[7px] border-0 bg-transparent px-[7px] font-normal text-xs text-inno-text-subtle transition-[background-color,color] duration-[var(--inno-dur-fast)] ease-inno-out hover:bg-inno-surface-muted hover:text-inno-text" onClick={onOpenSettings}>
						<Settings2 size={13} aria-hidden="true" />
						<span>{t("chat.manageModels")}</span>
					</button>
				</header>
				<ModelOptionList
					models={models}
					selectedKey={selectedKey}
					locked={locked}
					isSavingModel={isSavingModel}
					onSelect={onSelect}
					label={t("chat.selectModel")}
					customBadgeLabel={t("chat.customModelBadge")}
				/>
				<AnimatePresence initial={false}>
					{currentModel && thinkingOptions && currentLevel && displayLevel ? (
						<ThinkingLevelSection
							key="thinking-section"
							currentModel={currentModel}
							selectedKey={selectedKey}
							thinkingOptions={thinkingOptions}
							currentLevel={currentLevel}
							displayLevel={displayLevel}
							isMaxThinking={isMaxThinking}
							locked={locked}
							busy={thinkingBusy}
							onPreviewLevel={handleThinkingPreview}
							onCommitLevel={handleThinkingCommit}
							sectionTransition={sectionTransition}
						/>
					) : null}
				</AnimatePresence>
			</PopoverContent>
		</Popover>
	);
}
