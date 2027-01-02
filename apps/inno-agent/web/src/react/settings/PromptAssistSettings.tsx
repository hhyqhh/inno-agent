import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { useSettingsStore } from "../../stores/settings-store.js";
import type { InnoModelInfo, InnoThinkingLevel, ModelRouteRef, PromptAssistSettings } from "../../types/settings.js";
import { PromptOptimizeIcon, PromptPredictIcon } from "../chat/PromptAssistIcons.js";
import { ALL_THINKING_LEVELS, thinkingLevelText } from "../chat/thinking-level.js";
import { Collapsible, Select, SelectContent, SelectOption, SelectTrigger, SelectValue, Switch } from "../ui/index.js";
import { BrandIcon } from "./BrandIcon.js";
import { SettingsCard } from "./primitives.js";
import { vendorIconForModel } from "./vendor-icons.js";

const DEFAULT_MODEL_VALUE = "__default__";
const DEFAULT_THINKING_VALUE = "__default__";
const EMPTY_MODELS: InnoModelInfo[] = [];

const DEFAULT_PROMPT_ASSIST: PromptAssistSettings = {
	predictEnabled: true,
	optimizeEnabled: true,
};

function encodeModelRef(ref: ModelRouteRef | undefined): string {
	return ref ? JSON.stringify([ref.provider, ref.model]) : DEFAULT_MODEL_VALUE;
}

function decodeModelRef(value: string): ModelRouteRef | undefined {
	if (!value || value === DEFAULT_MODEL_VALUE) return undefined;
	try {
		const parsed = JSON.parse(value) as unknown;
		if (Array.isArray(parsed) && typeof parsed[0] === "string" && typeof parsed[1] === "string" && parsed[0] && parsed[1]) {
			return { provider: parsed[0], model: parsed[1] };
		}
	} catch {
		// Ignore malformed values.
	}
	return undefined;
}

function findModel(models: InnoModelInfo[], ref: ModelRouteRef | undefined): InnoModelInfo | undefined {
	if (!ref) return undefined;
	return models.find((m) => m.provider === ref.provider && m.id === ref.model);
}

interface PromptAssistFeatureCardProps {
	icon: ReactNode;
	title: string;
	description: string;
	enabled: boolean;
	disabled: boolean;
	onToggle: (checked: boolean) => void;
	modelLabel: string;
	modelAriaLabel: string;
	modelValue: string;
	defaultModelLabel: string;
	resolvedModel: InnoModelInfo | undefined;
	explicitModelRef: ModelRouteRef | undefined;
	modelOptions: InnoModelInfo[];
	duplicateNames: Set<string>;
	onModelChange: (next: ModelRouteRef | undefined) => void;
	thinkingLabel: string;
	thinkingAriaLabel: string;
	thinkingValue: InnoThinkingLevel | undefined;
	thinkingAutoLabel: string;
	thinkingUnsupportedLabel: string;
	onThinkingChange: (next: InnoThinkingLevel | undefined) => void;
	footerHint?: string;
	errorText?: string;
}

function PromptAssistFeatureCard({
	icon,
	title,
	description,
	enabled,
	disabled,
	onToggle,
	modelLabel,
	modelAriaLabel,
	modelValue,
	defaultModelLabel,
	resolvedModel,
	explicitModelRef,
	modelOptions,
	duplicateNames,
	onModelChange,
	thinkingLabel,
	thinkingAriaLabel,
	thinkingValue,
	thinkingAutoLabel,
	thinkingUnsupportedLabel,
	onThinkingChange,
	footerHint,
	errorText,
}: PromptAssistFeatureCardProps) {
	const { t } = useTranslation();

	const baseLevels = resolvedModel?.thinkingLevels ?? [];
	const thinkingLevels = thinkingValue && !baseLevels.includes(thinkingValue)
		? [...baseLevels, thinkingValue].sort((a, b) => ALL_THINKING_LEVELS.indexOf(a) - ALL_THINKING_LEVELS.indexOf(b))
		: baseLevels;
	const thinkingSupported = thinkingLevels.length > 0;
	const explicitModelMissing = Boolean(explicitModelRef && !findModel(modelOptions, explicitModelRef));
	const triggerBrand = vendorIconForModel(resolvedModel?.id ?? explicitModelRef?.model);

	const formatOptionLabel = (model: InnoModelInfo): string => (
		duplicateNames.has(model.name) ? `${model.name} · ${model.provider}` : model.name
	);

	return (
		<SettingsCard padded={false} className="@container overflow-hidden">
			{/* Feature header with crafted icon badge and master toggle */}
			<div className="flex items-center justify-between gap-4 px-5 py-4">
				<div className="flex min-w-0 flex-1 items-start gap-3.5">
					<span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--inno-settings-control-bg)] shadow-[var(--inno-settings-control-shadow)]">
						{icon}
					</span>
					<div className="min-w-0 flex-1">
						<h4 className="text-sm font-medium text-[var(--inno-text)]">{title}</h4>
						<p className="mt-0.5 text-xs leading-relaxed text-[var(--inno-text-subtle)]">{description}</p>
					</div>
				</div>
				<div className="shrink-0">
					<Switch
						checked={enabled}
						disabled={disabled}
						aria-label={title}
						onChange={onToggle}
					/>
				</div>
			</div>

			{/* Collapsible model & thinking configuration surface */}
			<Collapsible open={enabled} keepMounted duration="modal">
				<div className="relative px-5 pb-4 pt-3.5 before:pointer-events-none before:absolute before:inset-x-5 before:top-0 before:h-px before:bg-[var(--inno-settings-divider)]">
					<div className="grid grid-cols-1 gap-3 @[460px]:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
						<div className="grid min-w-0 gap-1.5">
							<span className="px-0.5 text-xs font-medium text-[var(--inno-text-muted)]">{modelLabel}</span>
							<Select
								value={modelValue}
								disabled={disabled || !enabled}
								onValueChange={(value) => onModelChange(decodeModelRef(value))}
							>
								<SelectTrigger
									className="h-9 w-full rounded-xl bg-[var(--inno-settings-control-bg)] px-3 text-xs shadow-[var(--inno-settings-control-shadow)] border-inno-border/60"
									aria-label={modelAriaLabel}
								>
									<span className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
										{triggerBrand ? <BrandIcon icon={triggerBrand} size={15} /> : null}
										<span className="min-w-0 truncate">
											<SelectValue />
										</span>
									</span>
								</SelectTrigger>
								<SelectContent align="start">
									<SelectOption value={DEFAULT_MODEL_VALUE} label={defaultModelLabel} />
									{explicitModelMissing && explicitModelRef ? (
										<SelectOption
											value={modelValue}
											label={`${explicitModelRef.model} · ${explicitModelRef.provider}`}
										/>
									) : null}
									{modelOptions.map((model) => {
										const brand = vendorIconForModel(model.id);
										return (
											<SelectOption
												key={`${model.provider}:${model.id}`}
												value={encodeModelRef({ provider: model.provider, model: model.id })}
												icon={brand ? <BrandIcon icon={brand} size={14} /> : undefined}
												label={formatOptionLabel(model)}
											/>
										);
									})}
								</SelectContent>
							</Select>
						</div>

						<div className="grid min-w-0 gap-1.5">
							<span className="px-0.5 text-xs font-medium text-[var(--inno-text-muted)]">{thinkingLabel}</span>
							<Select
								value={thinkingValue ?? DEFAULT_THINKING_VALUE}
								disabled={disabled || !enabled || !thinkingSupported}
								onValueChange={(value) => onThinkingChange(value === DEFAULT_THINKING_VALUE ? undefined : value as InnoThinkingLevel)}
							>
								<SelectTrigger
									className="h-9 w-full rounded-xl bg-[var(--inno-settings-control-bg)] px-3 text-xs shadow-[var(--inno-settings-control-shadow)] border-inno-border/60 [&>span]:min-w-0 [&>span]:truncate"
									aria-label={thinkingAriaLabel}
								>
									<SelectValue />
								</SelectTrigger>
								<SelectContent align="end">
									<SelectOption value={DEFAULT_THINKING_VALUE} label={thinkingAutoLabel} />
									{thinkingLevels.map((level) => (
										<SelectOption
											key={level}
											value={level}
											label={`${thinkingLevelText(t, level, resolvedModel?.thinkingLabels)} (${level})`}
										/>
									))}
								</SelectContent>
							</Select>
						</div>
					</div>

					{!thinkingSupported ? (
						<p className="mt-2 px-0.5 text-xs text-[var(--inno-text-subtle)]">{thinkingUnsupportedLabel}</p>
					) : footerHint ? (
						<p className="mt-2 px-0.5 text-xs text-[var(--inno-text-subtle)]">{footerHint}</p>
					) : null}
					{errorText ? (
						<p className="mt-1.5 px-0.5 text-xs text-[var(--inno-danger)]">{errorText}</p>
					) : null}
				</div>
			</Collapsible>
		</SettingsCard>
	);
}

export function PromptAssistSettingsContent() {
	const { t } = useTranslation();
	const state = useSettingsStore(
		useShallow((s) => ({
			promptAssist: s.settings?.promptAssist,
			fastSide: s.settings?.modelRouting?.fastSide,
			defaultProvider: s.settings?.defaultProvider ?? "",
			defaultModel: s.settings?.defaultModel ?? "",
			models: s.settings?.availableModels ?? s.settings?.configuredModels ?? EMPTY_MODELS,
			isSaving: s.isSavingPromptAssist,
			isReady: s.settings !== null,
		})),
	);

	const saved = state.promptAssist ?? DEFAULT_PROMPT_ASSIST;
	const [draft, setDraft] = useState<PromptAssistSettings>(saved);
	const [error, setError] = useState("");

	useEffect(() => {
		if (!state.isSaving) setDraft(saved);
	}, [saved, state.isSaving]);

	const modelOptions = useMemo(() => {
		const seen = new Set<string>();
		return state.models.filter((model) => {
			const key = `${model.provider}:${model.id}`;
			if (seen.has(key)) return false;
			seen.add(key);
			return true;
		});
	}, [state.models]);

	const duplicateNames = useMemo(() => {
		const counts = new Map<string, number>();
		for (const model of modelOptions) {
			counts.set(model.name, (counts.get(model.name) ?? 0) + 1);
		}
		return new Set(
			[...counts.entries()].filter(([, count]) => count > 1).map(([name]) => name),
		);
	}, [modelOptions]);

	const activeChatModelRef: ModelRouteRef | undefined = state.defaultProvider && state.defaultModel
		? { provider: state.defaultProvider, model: state.defaultModel }
		: undefined;

	const resolvedPredictModel = findModel(modelOptions, draft.predictModel)
		?? findModel(modelOptions, state.fastSide)
		?? findModel(modelOptions, activeChatModelRef);
	const resolvedOptimizeModel = findModel(modelOptions, draft.optimizeModel)
		?? findModel(modelOptions, activeChatModelRef);

	const persist = (next: PromptAssistSettings) => {
		setDraft(next);
		setError("");
		void useSettingsStore.getState().savePromptAssist(next).catch(() => {
			setDraft(useSettingsStore.getState().settings?.promptAssist ?? DEFAULT_PROMPT_ASSIST);
			setError(t("settings.promptAssist.saveFailed", "保存失败，已恢复上次配置"));
		});
	};

	const patch = (partial: Partial<PromptAssistSettings>) => persist({ ...draft, ...partial });

	const predictDefaultLabel = state.fastSide
		? t("settings.promptAssist.predictModelDefaultFastSide", "跟随默认（快模型 {{model}}）", {
			model: findModel(modelOptions, state.fastSide)?.name ?? state.fastSide.model,
		})
		: t("settings.promptAssist.predictModelDefault", "跟随默认（快模型 / 当前对话模型）");

	const disabled = !state.isReady || state.isSaving;

	return (
		<div className="grid grid-cols-1 gap-3">
			<PromptAssistFeatureCard
				icon={<PromptPredictIcon size={20} />}
				title={t("settings.promptAssist.predictTitle", "预测下一次输入")}
				description={t("settings.promptAssist.predictDesc", "助手回复结束后，输入框为空时以灰字预测你的下一句话，按 Tab 或 → 采纳")}
				enabled={draft.predictEnabled}
				disabled={disabled}
				onToggle={(checked) => patch({ predictEnabled: checked })}
				modelLabel={t("settings.promptAssist.predictModelTitle", "预测模型")}
				modelAriaLabel={t("settings.promptAssist.predictModelTitle", "预测模型")}
				modelValue={encodeModelRef(draft.predictModel)}
				defaultModelLabel={predictDefaultLabel}
				resolvedModel={resolvedPredictModel}
				explicitModelRef={draft.predictModel}
				modelOptions={modelOptions}
				duplicateNames={duplicateNames}
				onModelChange={(nextModel) => patch({ predictModel: nextModel, predictThinkingLevel: undefined })}
				thinkingLabel={t("settings.promptAssist.predictThinkingTitle", "预测思考强度")}
				thinkingAriaLabel={t("settings.promptAssist.predictThinkingTitle", "预测思考强度")}
				thinkingValue={draft.predictThinkingLevel}
				thinkingAutoLabel={t("settings.promptAssist.predictThinkingAuto", "自动（最低强度）")}
				thinkingUnsupportedLabel={t("settings.promptAssist.thinkingUnsupported", "当前所选模型不支持调节思考强度")}
				onThinkingChange={(level) => patch({ predictThinkingLevel: level })}
				footerHint={t("settings.promptAssist.predictModelDesc", "建议使用低延迟、低成本的轻量模型；留空将优先使用快模型路由并回退到当前对话模型")}
			/>

			<PromptAssistFeatureCard
				icon={<PromptOptimizeIcon size={20} />}
				title={t("settings.promptAssist.optimizeTitle", "提示词优化按钮")}
				description={t("settings.promptAssist.optimizeDesc", "在输入框工具栏显示优化按钮，点击可将当前草稿原地改写得更清晰，并支持一键撤回")}
				enabled={draft.optimizeEnabled}
				disabled={disabled}
				onToggle={(checked) => patch({ optimizeEnabled: checked })}
				modelLabel={t("settings.promptAssist.optimizeModelTitle", "优化模型")}
				modelAriaLabel={t("settings.promptAssist.optimizeModelTitle", "优化模型")}
				modelValue={encodeModelRef(draft.optimizeModel)}
				defaultModelLabel={t("settings.promptAssist.optimizeModelDefault", "跟随当前对话模型")}
				resolvedModel={resolvedOptimizeModel}
				explicitModelRef={draft.optimizeModel}
				modelOptions={modelOptions}
				duplicateNames={duplicateNames}
				onModelChange={(nextModel) => patch({ optimizeModel: nextModel, optimizeThinkingLevel: undefined })}
				thinkingLabel={t("settings.promptAssist.optimizeThinkingTitle", "优化思考强度")}
				thinkingAriaLabel={t("settings.promptAssist.optimizeThinkingTitle", "优化思考强度")}
				thinkingValue={draft.optimizeThinkingLevel}
				thinkingAutoLabel={t("settings.promptAssist.optimizeThinkingAuto", "跟随模型默认")}
				thinkingUnsupportedLabel={t("settings.promptAssist.thinkingUnsupported", "当前所选模型不支持调节思考强度")}
				onThinkingChange={(level) => patch({ optimizeThinkingLevel: level })}
				footerHint={t("settings.promptAssist.optimizeModelDesc", "点击优化按钮时使用的模型；留空将使用当前对话模型")}
				errorText={error || undefined}
			/>
		</div>
	);
}
