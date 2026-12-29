import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown, Cpu, Settings2, Star } from "lucide-react";
import { AnimatePresence, motion, type Transition } from "motion/react";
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
	isSavingModel: boolean;
	isSavingThinkingLevel: boolean;
	/** Model switches are locked, e.g. while a turn is streaming. */
	locked: boolean;
	onOpenSettings: () => void;
}

interface ThinkingLevelSectionProps {
	currentModel: InnoModelInfo;
	selectedKey: string;
	thinkingOptions: readonly SliderOption<InnoThinkingLevel>[];
	currentLevel: InnoThinkingLevel;
	open: boolean;
	locked: boolean;
	busy: boolean;
	onThinkingLevelChange: (level: InnoThinkingLevel | null) => void;
	sectionTransition: Transition;
}

/**
 * Isolated thinking-level section so live slider preview updates never re-render
 * the model list above it.
 */
function ThinkingLevelSection({
	currentModel,
	selectedKey,
	thinkingOptions,
	currentLevel,
	open,
	locked,
	busy,
	onThinkingLevelChange,
	sectionTransition,
}: ThinkingLevelSectionProps) {
	const { t } = useTranslation();
	// Track live drag/keyboard previews so the rolling label updates immediately before commit.
	const [previewLevel, setPreviewLevel] = useState<InnoThinkingLevel | null>(null);
	const wasBusyRef = useRef(false);
	useEffect(() => {
		setPreviewLevel(null);
	}, [selectedKey, currentLevel, open]);
	useEffect(() => {
		// Reset the optimistic slider position once a save settles, even if it failed and currentLevel did not change.
		if (wasBusyRef.current && !busy) {
			setPreviewLevel(null);
		}
		wasBusyRef.current = busy;
	}, [busy]);
	const displayLevel = previewLevel ?? currentLevel;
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
	const isMaxThinking =
		thinkingOptions.length > 1 &&
		displayLevel === thinkingOptions[thinkingOptions.length - 1]?.value;
	const commitThinkingLevel = (level: InnoThinkingLevel) => {
		if (level === currentModel.chatThinkingLevel) {
			setPreviewLevel(null);
			return;
		}
		setPreviewLevel(level);
		// Landing back on the model's default level clears the chat-level override.
		onThinkingLevelChange(level === currentModel.thinkingLevel ? null : level);
	};

	const maxBadgeActive = isMaxThinking && !locked;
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
						className={`inno-composer-thinking-value inline-grid h-[22px] min-w-[48px] place-items-center overflow-hidden rounded-full border px-2.5 text-xs font-medium transition-[background-color,color,border-color,box-shadow] duration-[var(--inno-dur-ui)] ease-inno-out ${valueToneClass}`}
						data-testid="composer-thinking-value"
						data-tier={displayTier}
						data-max={maxBadgeActive ? "true" : undefined}
					>
						<RollingLabel
							label={thinkingLevelText(t, displayLevel, currentModel.thinkingLabels)}
							direction={rollState.direction}
							className="justify-items-center"
							textClassName={maxBadgeActive ? "font-semibold bg-[linear-gradient(90deg,var(--inno-slider-fill)_0%,var(--inno-slider-fill-max)_100%)] bg-clip-text text-transparent [-webkit-text-fill-color:transparent]" : undefined}
						/>
					</span>
				</div>
				{thinkingOptions.length > 1 ? (
					<Slider
						aria-label={t("chat.thinkingLevel")}
						options={thinkingOptions}
						value={currentLevel}
						onValueChange={setPreviewLevel}
						onValueCommit={commitThinkingLevel}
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
	isSavingModel,
	isSavingThinkingLevel,
	locked,
	onOpenSettings,
}: ModelPickerProps) {
	const { t } = useTranslation();
	const headingId = useId();
	const uiTransition = useUITransition();
	const sectionTransition = useUITransition("modal");
	const modelKey = (model: InnoModelInfo) => JSON.stringify([model.provider, model.id]);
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

	return (
		<Popover open={open && models.length > 0} onOpenChange={onOpenChange}>
			<PopoverTrigger asChild>
				<button
					type="button"
					className="inno-composer-model-trigger inno-composer-subrow-control flex h-8 shrink-0 items-center gap-1.5 rounded-lg border-0 bg-transparent px-2 text-inno-caption text-inno-text-muted transition-[background-color,color] duration-[var(--inno-dur-ui)] ease-inno-out enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-text aria-[expanded=true]:bg-inno-surface-muted aria-[expanded=true]:text-inno-text disabled:cursor-not-allowed disabled:opacity-60"
					aria-label={`${t("chat.selectModel")} · ${triggerLabel}`}
					disabled={triggerDisabled}
				>
					{currentModel ? <ModelProviderIcon provider={currentModel.provider} modelId={currentModel.id} /> : <Cpu size={15} aria-hidden="true" />}
					<span className="inno-composer-model-label min-w-0 truncate whitespace-nowrap">{triggerLabel}</span>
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
				<div role="listbox" aria-label={t("chat.selectModel")} className="inno-composer-model-list flex min-h-0 max-h-[264px] flex-col gap-0.5 overflow-x-hidden overflow-y-auto">
					{models.map((model) => {
						const selected = modelKey(model) === selectedKey;
						const hasProviderBrand = Boolean(findPreset(model.provider)?.iconSrc);
						return (
							<MenuOption
								key={modelKey(model)}
								role="option"
								aria-selected={selected}
								aria-disabled={locked || undefined}
								className="inno-composer-model-option min-h-9 gap-[9px] rounded-[9px] px-2.5 py-[5px] text-inno-caption font-normal leading-[1.4] text-inno-text"
								onClick={() => {
									if (isSavingModel || locked) return;
									onSelect(model);
								}}
							>
								<span className="inno-composer-model-option-icon inline-flex h-[18px] w-[18px] flex-none items-center justify-center text-inno-text-subtle" aria-hidden="true"><ModelProviderIcon provider={model.provider} modelId={model.id} size={18} /></span>
								<span className="inno-composer-model-option-name-wrap inline-flex min-w-0 flex-1 items-center gap-[5px]">
									<span className="inno-composer-model-option-name min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{model.name || model.id}</span>
									{!hasProviderBrand ? (
										<Star size={11} fill="currentColor" strokeWidth={1.5} className="inno-composer-model-option-custom-star flex-none text-[var(--inno-art-gold)]" aria-hidden="true" />
									) : null}
								</span>
								{selected ? <Check size={15} strokeWidth={2.2} className="inno-composer-model-option-check flex-none text-inno-text" aria-hidden="true" /> : null}
							</MenuOption>
						);
					})}
				</div>
				<AnimatePresence initial={false}>
					{currentModel && thinkingOptions && currentLevel ? (
						<ThinkingLevelSection
							key="thinking-section"
							currentModel={currentModel}
							selectedKey={selectedKey}
							thinkingOptions={thinkingOptions}
							currentLevel={currentLevel}
							open={open}
							locked={locked}
							busy={thinkingBusy}
							onThinkingLevelChange={onThinkingLevelChange}
							sectionTransition={sectionTransition}
						/>
					) : null}
				</AnimatePresence>
			</PopoverContent>
		</Popover>
	);
}
