import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Check, RotateCcw } from "lucide-react";
import type { InnoThinkingLabel, InnoThinkingLevel } from "../../types/settings.js";
import { Button, Checkbox, Input } from "../ui/index.js";
import { ModelFacetToggleRow, ThinkingDefaultMenu } from "./ModelFacetRow.js";
import { validateModelLimits } from "./shared.js";

export interface ModelParamDraft {
	id: string;
	name: string;
	contextWindow: string;
	maxTokens: string;
	reasoning: boolean;
	supportsImages: boolean;
	thinkingLevel?: InnoThinkingLevel;
}

/**
 * Shared model parameter editor used both as an in-place sub-view inside
 * ModelsSettings (mode="existing") and inside AddProviderWizard (mode="candidate").
 */
export function ModelParamPanel({
	mode,
	initial,
	providerLabel,
	backLabel,
	icon,
	thinkingLevels,
	thinkingLabels,
	isCurrentDefault = false,
	alreadySelected = false,
	presetReset,
	duplicateCheck,
	saving = false,
	padded = false,
	footerHost,
	onCancel,
	onSubmit,
}: {
	mode: "existing" | "candidate";
	initial: ModelParamDraft;
	providerLabel: string;
	backLabel: string;
	icon?: ReactNode;
	thinkingLevels?: InnoThinkingLevel[];
	thinkingLabels?: Partial<Record<InnoThinkingLevel, InnoThinkingLabel>>;
	isCurrentDefault?: boolean;
	alreadySelected?: boolean;
	presetReset?: Partial<ModelParamDraft>;
	duplicateCheck: (nextModelId: string) => boolean;
	saving?: boolean;
	/** True inside dialog sub-views where the panel owns its horizontal padding. */
	padded?: boolean;
	/** Optional footer container rendered outside the outer scroll pane. */
	footerHost?: HTMLElement | null;
	onCancel: () => void;
	onSubmit: (draft: ModelParamDraft, makeDefault: boolean) => Promise<string | null> | string | null;
}) {
	const { t } = useTranslation();
	const [draft, setDraft] = useState<ModelParamDraft>(initial);
	const [makeDefault, setMakeDefault] = useState(isCurrentDefault);
	const [error, setError] = useState<string | null>(null);

	const patch = (next: Partial<ModelParamDraft>) => {
		setDraft((prev) => ({ ...prev, ...next }));
		setError(null);
	};

	const isDirty =
		draft.id !== initial.id
		|| draft.name !== initial.name
		|| draft.contextWindow !== initial.contextWindow
		|| draft.maxTokens !== initial.maxTokens
		|| draft.reasoning !== initial.reasoning
		|| draft.supportsImages !== initial.supportsImages
		|| draft.thinkingLevel !== initial.thinkingLevel;

	const handleReset = () => {
		if (presetReset) {
			setDraft((prev) => ({
				...prev,
				...presetReset,
				thinkingLevel: undefined,
			}));
		} else {
			setDraft(initial);
		}
		setError(null);
	};

	const handleSubmit = async () => {
		const nextId = draft.id.trim();
		const nextName = draft.name.trim();
		if (!nextId) {
			setError(t("settings.errors.modelRequired", "请填写模型 ID"));
			return;
		}
		if (!nextName) {
			setError(t("settings.errors.modelNameRequired", "请填写模型名称"));
			return;
		}
		const limitError = validateModelLimits(draft.contextWindow, draft.maxTokens);
		if (limitError === "invalid") {
			setError(t("settings.errors.tokensInvalid", "Token 数值必须为正整数"));
			return;
		}
		if (limitError === "exceeds") {
			setError(t("settings.errors.maxTokensExceedsContext", "最大输出不能超出上下文窗口"));
			return;
		}
		if (duplicateCheck(nextId)) {
			setError(t("settings.errors.duplicateModelId", "该提供方下已存在同名模型 ID"));
			return;
		}
		const normalized: ModelParamDraft = {
			...draft,
			id: nextId,
			name: nextName,
			thinkingLevel: draft.reasoning ? draft.thinkingLevel : undefined,
		};
		const submitError = await onSubmit(normalized, makeDefault);
		if (submitError) setError(submitError);
	};

	const outerPad = padded ? "px-6 py-5" : "pb-6";

	return (
		<div className={padded ? "flex min-h-0 flex-1 flex-col" : "flex flex-col"}>
			<div className={`${padded ? "inno-stable-scroll min-h-0 flex-1 overflow-y-auto " : ""}${outerPad}`}>
				<div className="grid gap-5">
					<button
						type="button"
						onClick={onCancel}
						className="inline-flex w-fit items-center gap-1.5 rounded-lg text-xs text-[var(--inno-text-subtle)] transition-colors hover:text-[var(--inno-text)]"
					>
						<ArrowLeft size={14} aria-hidden="true" />
						<span>{backLabel}</span>
					</button>

					<div className="flex items-center gap-3">
						{icon ? (
							<span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--inno-settings-card-bg)]">
								{icon}
							</span>
						) : null}
						<div className="min-w-0 flex-1">
							<h3 className="truncate text-lg font-semibold tracking-tight text-[var(--inno-text)]">
								{t("settings.modelsUi.modelParams", "模型参数")}
							</h3>
							<p className="mt-0.5 truncate text-xs text-[var(--inno-text-subtle)]">
								{initial.name} · {providerLabel}
							</p>
						</div>
						{(presetReset || isDirty) ? (
							<Button type="button" variant="ghost" size="compact" onClick={handleReset}>
								<RotateCcw size={13} />
								{presetReset
									? t("settings.wizard.restorePreset", "恢复预置参数")
									: t("settings.modelsUi.undoChanges", "撤销修改")}
							</Button>
						) : null}
					</div>

					<div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
						<label className="grid gap-1.5">
							<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.form.modelName", "显示名称")}</span>
							<Input
								size="sm"
								className="h-10 w-full rounded-xl text-sm"
								placeholder={presetReset?.name ?? ""}
								value={draft.name}
								onChange={(e) => patch({ name: e.target.value })}
							/>
						</label>
						<label className="grid gap-1.5">
							<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.form.modelId", "模型 ID")}</span>
							<Input
								size="sm"
								className="h-10 w-full rounded-xl font-mono text-xs"
								value={draft.id}
								onChange={(e) => patch({ id: e.target.value })}
							/>
						</label>
					</div>

					<div className="grid gap-1 border-t border-[var(--inno-settings-divider)] pt-4">
						<h4 className="mb-1 text-sm font-semibold text-[var(--inno-text)]">
							{t("settings.modelsUi.inputAndThinking", "输入与思考")}
						</h4>
						<ModelFacetToggleRow
							icon="images"
							title={t("settings.modelsUi.imageInput", "图片输入")}
							description={
								draft.supportsImages
									? t("settings.modelsUi.imageInputOn", "可在对话中发送图片和截图")
									: t("settings.modelsUi.imageInputOff", "仅接收文本消息（上传图片会走 OCR 识别）")
							}
							checked={draft.supportsImages}
							onChange={(supportsImages) => patch({ supportsImages })}
						/>
						<div className="border-t border-[var(--inno-settings-divider)]" />
						<ModelFacetToggleRow
							icon="brain"
							title={t("settings.form.reasoning", "支持推理")}
							description={
								draft.reasoning ? (
									<ThinkingDefaultMenu
										value={draft.thinkingLevel}
										levels={initial.reasoning && thinkingLevels?.length ? thinkingLevels : undefined}
										labels={thinkingLabels}
										onChange={(thinkingLevel) => patch({ thinkingLevel })}
									/>
								) : (
									t("settings.modelsUi.reasoningOff", "按非推理模型调用")
								)
							}
							checked={draft.reasoning}
							onChange={(reasoning) => patch({ reasoning })}
						/>
					</div>

					<div className="grid gap-3 border-t border-[var(--inno-settings-divider)] pt-4">
						<h4 className="text-sm font-semibold text-[var(--inno-text)]">
							{t("settings.modelsUi.usageLimits", "用量上限")}
						</h4>
						<div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
							<label className="grid gap-1.5">
								<span className="flex items-baseline gap-2">
									<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.form.contextWindow", "上下文窗口")}</span>
									<span className="text-[length:var(--inno-font-size-micro)] text-[var(--inno-text-subtle)]">{t("settings.modelsUi.contextHint", "输入与输出合计")}</span>
								</span>
								<span className="flex h-10 items-center gap-2 rounded-xl border border-inno-border bg-inno-surface px-3 transition-colors hover:border-inno-border-strong focus-within:border-inno-border-strong">
									<Input
										size="sm"
										variant="bare"
										inputMode="numeric"
										className="min-w-0 flex-1 text-sm tabular-nums"
										value={draft.contextWindow}
										onChange={(e) => patch({ contextWindow: e.target.value.replace(/[^0-9]/g, "") })}
									/>
									<span className="shrink-0 text-xs text-[var(--inno-text-subtle)]">tokens</span>
								</span>
							</label>
							<label className="grid gap-1.5">
								<span className="flex items-baseline gap-2">
									<span className="text-xs font-medium text-[var(--inno-text-muted)]">{t("settings.form.maxTokens", "最大输出")}</span>
									<span className="text-[length:var(--inno-font-size-micro)] text-[var(--inno-text-subtle)]">{t("settings.modelsUi.maxTokensHint", "单次回复")}</span>
								</span>
								<span className="flex h-10 items-center gap-2 rounded-xl border border-inno-border bg-inno-surface px-3 transition-colors hover:border-inno-border-strong focus-within:border-inno-border-strong">
									<Input
										size="sm"
										variant="bare"
										inputMode="numeric"
										className="min-w-0 flex-1 text-sm tabular-nums"
										value={draft.maxTokens}
										onChange={(e) => patch({ maxTokens: e.target.value.replace(/[^0-9]/g, "") })}
									/>
									<span className="shrink-0 text-xs text-[var(--inno-text-subtle)]">tokens</span>
								</span>
							</label>
						</div>
					</div>
				</div>
			</div>

			{(() => {
				const footerInner = (
					<>
						{error ? (
							<div role="alert" className="w-full rounded-xl bg-[var(--inno-danger-bg)] px-3 py-2 text-xs text-[var(--inno-danger)]">
								{error}
							</div>
						) : null}

						{mode === "existing" ? (
							isCurrentDefault ? (
								<span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--inno-accent)]">
									<Check size={14} strokeWidth={2.5} aria-hidden="true" />
									{t("settings.modelsUi.currentDefault", "当前默认模型")}
								</span>
							) : (
								<label className="flex items-center gap-2 text-xs text-[var(--inno-text-muted)]">
									<Checkbox checked={makeDefault} onChange={(e) => setMakeDefault(e.target.checked)} />
									{t("settings.modelsUi.makeDefaultModel", "设为默认模型")}
								</label>
							)
						) : (
							<span className="text-xs text-[var(--inno-text-subtle)]">
								{t("settings.modelsUi.applyConnectionHint", "应用后返回提供方配置")}
							</span>
						)}

						<div className="ml-auto flex items-center gap-2">
							<Button type="button" variant="secondary" size="xs" shape="pill" disabled={saving} onClick={onCancel}>
								{t("common.cancel", "取消")}
							</Button>
							<Button type="button" variant="primary" size="xs" shape="pill" disabled={saving} onClick={() => void handleSubmit()}>
								{saving
									? t("common.saving", "保存中…")
									: mode === "existing"
										? t("settings.modelsUi.saveChanges", "保存更改")
										: alreadySelected
											? t("settings.modelsUi.applyChanges", "应用修改")
											: t("settings.modelsUi.applyAndSelect", "应用并选中")}
							</Button>
						</div>
					</>
				);
				if (!padded && footerHost) {
					return createPortal(
						<footer className="border-t border-[var(--inno-settings-divider)] bg-[var(--inno-settings-bg)] px-[clamp(14px,3.5vw,32px)] py-3.5 max-[440px]:px-4 max-[440px]:pb-[calc(12px+env(safe-area-inset-bottom,0px))]">
							<div className="mx-auto flex w-full max-w-[680px] flex-wrap items-center justify-between gap-3">{footerInner}</div>
						</footer>,
						footerHost,
					);
				}
				return (
					<footer className={`flex shrink-0 flex-wrap items-center justify-between gap-3 border-t border-[var(--inno-settings-divider)] bg-[var(--inno-settings-bg)] ${padded ? "px-6 py-3.5" : "pt-4"}`}>
						{footerInner}
					</footer>
				);
			})()}
		</div>
	);
}
