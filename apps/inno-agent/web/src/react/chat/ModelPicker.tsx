import { useEffect, useId, useRef, useState } from "react";
import { Check, ChevronDown, Settings2, Star } from "lucide-react";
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

	return (
		<motion.div
			className="inno-composer-thinking-collapse"
			initial={{ height: 0, opacity: 0 }}
			animate={{ height: "auto", opacity: 1 }}
			exit={{ height: 0, opacity: 0 }}
			transition={sectionTransition}
		>
			<Separator decorative={false} className="inno-composer-model-separator" />
			<div className="inno-composer-thinking" data-testid="composer-thinking">
				<div className="inno-composer-thinking-heading">
					<span className="inno-composer-thinking-title">{t("chat.thinkingLevel")}</span>
					<span
						className="inno-composer-thinking-value"
						data-testid="composer-thinking-value"
						data-tier={displayTier}
						data-max={isMaxThinking && !locked ? "true" : undefined}
					>
						<RollingLabel
							label={thinkingLevelText(t, displayLevel, currentModel.thinkingLabels)}
							direction={rollState.direction}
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
					className="inno-composer-model-trigger inno-composer-subrow-control flex h-8 shrink-0 items-center gap-1.5 px-2 text-[length:var(--inno-font-size-caption)] disabled:cursor-not-allowed disabled:opacity-60"
					aria-label={t("chat.selectModel")}
					disabled={triggerDisabled}
				>
					{currentModel ? <ModelProviderIcon provider={currentModel.provider} modelId={currentModel.id} /> : null}
					<span className="min-w-0 truncate whitespace-nowrap">{triggerLabel}</span>
					<motion.span className="inline-flex shrink-0" animate={{ rotate: open ? 180 : 0 }} transition={uiTransition}>
						<ChevronDown size={13} aria-hidden="true" />
					</motion.span>
				</button>
			</PopoverTrigger>
			{/* Reserve top collision padding so the upward popover clears the macOS titlebar/traffic-light inset. */}
			<PopoverContent align="end" side="top" sideOffset={8} collisionPadding={{ top: 40, right: 8, bottom: 8, left: 8 }} aria-labelledby={headingId} className="inno-composer-model-menu">
				<header className="inno-composer-model-header">
					<h2 id={headingId} className="inno-composer-model-title">{t("chat.selectModel")}</h2>
					<button type="button" className="inno-composer-model-manage" onClick={onOpenSettings}>
						<Settings2 size={13} aria-hidden="true" />
						<span>{t("chat.manageModels")}</span>
					</button>
				</header>
				<div role="listbox" aria-label={t("chat.selectModel")} className="inno-composer-model-list">
					{models.map((model) => {
						const selected = modelKey(model) === selectedKey;
						const hasProviderBrand = Boolean(findPreset(model.provider)?.iconSrc);
						return (
							<MenuOption
								key={modelKey(model)}
								role="option"
								aria-selected={selected}
								aria-disabled={locked || undefined}
								className="inno-composer-model-option"
								onClick={() => {
									if (isSavingModel || locked) return;
									onSelect(model);
								}}
							>
								<span className="inno-composer-model-option-icon" aria-hidden="true"><ModelProviderIcon provider={model.provider} modelId={model.id} size={18} /></span>
								<span className="inno-composer-model-option-name-wrap">
									<span className="inno-composer-model-option-name">{model.name || model.id}</span>
									{!hasProviderBrand ? (
										<Star size={11} fill="currentColor" strokeWidth={1.5} className="inno-composer-model-option-custom-star" aria-hidden="true" />
									) : null}
								</span>
								{selected ? <Check size={15} strokeWidth={2.2} className="inno-composer-model-option-check" aria-hidden="true" /> : null}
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
