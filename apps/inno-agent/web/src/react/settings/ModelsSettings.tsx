import { ThinkingLevelField } from "./ThinkingLevelField.js";
import type { InnoThinkingLevel } from "../../types/settings.js";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Trash2, Pencil, X, ChevronDown, ChevronRight, RotateCcw, Check, ExternalLink, Cpu } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useSettingsStore } from "../../stores/settings-store.js";
import type { InnoModelInfo, InnoProviderModel as ProviderModel, InnoSettings } from "../../types/settings.js";
import { Button, Checkbox, IconButton, Input, promptConfirm, Select, SelectContent, SelectOption, SelectTrigger, SelectValue } from "../ui/index.js";
import { SettingsSection, SettingsGroup, SettingsCard, SettingsFieldTile } from "./primitives.js";
import { formatTokens, modelKey } from "./shared.js";
import { AddProviderWizard, EditProviderDialog, ProviderIcon } from "./AddProviderWizard.js";
import { findPreset, presetDisplayName } from "./provider-presets.js";
import { findCatalogModel } from "./model-catalog.js";
import { BrandIcon } from "./BrandIcon.js";
import { vendorIconForModel } from "./vendor-icons.js";

const API_PROTOCOL_OPTIONS = [
	{ value: "openai-completions", label: "OpenAI Chat" },
	{ value: "openai-responses", label: "OpenAI Responses" },
	{ value: "anthropic-messages", label: "Anthropic" },
];

const labelCls = "mb-1 block text-xs font-medium text-[var(--inno-text-muted)]";

function extractHost(url?: string): string | null {
	if (!url) return null;
	try {
		return new URL(url).host;
	} catch {
		return null;
	}
}

interface ModelEditFormState {
	thinkingLevel?: InnoThinkingLevel;
	baseUrl: string;
	apiKey: string;
	api: string;
	modelId: string;
	modelName: string;
	contextWindow: string;
	maxTokens: string;
	reasoning: boolean;
	supportsImages: boolean;
	authHeader: boolean;
	bypassProxy: boolean;
	makeDefault: boolean;
}

/* ---------- Model Edit Form (inline) ---------- */

function ModelEditForm({ model, settings, onClose }: {
	model: InnoModelInfo;
	settings: InnoSettings;
	onClose: () => void;
}) {
	const { t } = useTranslation();
	const provider = settings.providers[model.provider];
	const [form, setForm] = useState<ModelEditFormState>({
		baseUrl: provider?.baseUrl ?? "",
		apiKey: "",
		api: provider?.api ?? "openai-completions",
		modelId: model.id,
		modelName: model.name || model.id,
		contextWindow: String(model.contextWindow),
		maxTokens: String(model.maxTokens),
		reasoning: model.reasoning,
		thinkingLevel: model.thinkingLevel,
		supportsImages: model.input.includes("image"),
		authHeader: provider?.authHeader === true,
		bypassProxy: provider?.bypassProxy === true,
		makeDefault: settings.defaultProvider === model.provider && settings.defaultModel === model.id,
	});
	const [showAdvanced, setShowAdvanced] = useState(false);
	const [formError, setFormError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);

	// Known catalog entry for this provider/model (falls back to cross-vendor
	// lookup for custom providers); manual action only, so user customisations
	// are never silently overwritten.
	const providerPreset = findPreset(model.provider, provider?.baseUrl);
	const presetMeta = findCatalogModel(form.modelId, providerPreset?.id);
	const editModelBrandIcon = (!providerPreset?.iconSrc || providerPreset.preferModelIcon) ? vendorIconForModel(form.modelId) : undefined;
	function restorePreset() {
		if (!presetMeta) return;
		setForm({
			...form,
			modelName: presetMeta.name,
			contextWindow: String(presetMeta.contextWindow),
			maxTokens: String(presetMeta.maxTokens),
			reasoning: presetMeta.reasoning,
			supportsImages: presetMeta.supportsImages,
		});
	}

	async function handleSave() {
		const contextWindow = Number(form.contextWindow);
		const maxTokens = Number(form.maxTokens);
		if (!form.baseUrl.trim()) return setFormError(t("settings.errors.baseUrlRequired"));
		if (!form.modelId.trim()) return setFormError(t("settings.errors.modelRequired"));
		if (!Number.isFinite(contextWindow) || contextWindow <= 0 || !Number.isFinite(maxTokens) || maxTokens <= 0) {
			return setFormError(t("settings.errors.tokensInvalid"));
		}
		const nextModelId = form.modelId.trim();
		const duplicateId = nextModelId !== model.id
			&& (provider?.models ?? []).some((m) => m.id === nextModelId);
		if (duplicateId) {
			setFormError(t("settings.errors.duplicateModelId", "该提供方下已存在同名模型 ID"));
			return;
		}
		setSaving(true);
		try {
			const providerModel: ProviderModel = {
				id: nextModelId,
				name: form.modelName.trim() || nextModelId,
				reasoning: form.reasoning,
				thinkingLevel: form.thinkingLevel,
				// The chat level is owned by the composer slider; keep it across an edit unless reasoning was turned off.
				...(form.reasoning && model.chatThinkingLevel ? { chatThinkingLevel: model.chatThinkingLevel } : {}),
				input: form.supportsImages ? ["text", "image"] : ["text"],
				contextWindow: Math.trunc(contextWindow),
				maxTokens: Math.trunc(maxTokens),
			};
			// Merge with the provider's other models (upsert replaces the whole
			// list); the edited model goes first so makeDefault targets it.
			const models = [providerModel, ...(provider?.models ?? []).filter((m) => m.id !== model.id)];
			await useSettingsStore.getState().saveProvider({
				providerId: model.provider,
				baseUrl: form.baseUrl.trim(),
				apiKey: form.apiKey,
				api: form.api,
				authHeader: form.authHeader,
				bypassProxy: form.bypassProxy,
				models,
				makeDefault: form.makeDefault,
				// Empty key field means "keep the stored key".
				preserveApiKey: true,
			});
			onClose();
		} catch (err) {
			setFormError(err instanceof Error ? err.message : t("common.saveFailed", "保存失败"));
		} finally {
			setSaving(false);
		}
	}

	return (
		<div className="p-5">
			<div className="mb-3.5 flex items-center justify-between gap-2">
				<div className="flex items-center gap-2">
					{editModelBrandIcon ? (
						<BrandIcon icon={editModelBrandIcon} size={18} />
					) : providerPreset?.iconSrc ? (
						<ProviderIcon providerId={model.provider} baseUrl={provider?.baseUrl} size={20} />
					) : null}
					<span className="text-sm font-semibold text-[var(--inno-text)]">{t("settings.editModel", "编辑模型")}</span>
				</div>
				<IconButton size="xs" shape="pill" aria-label={t("common.close", "关闭")} title={t("common.close", "关闭")} onClick={onClose}>
					<X size={14} />
				</IconButton>
			</div>
			<div className="grid grid-cols-2 gap-2.5">
				<SettingsFieldTile label={t("settings.form.modelId")}>
					<Input size="sm" variant="bare" className="w-full font-mono text-xs" value={form.modelId} onChange={(e) => setForm({ ...form, modelId: e.target.value })} />
				</SettingsFieldTile>
				<SettingsFieldTile label={t("settings.form.modelName")}>
					<Input size="sm" variant="bare" className="w-full text-xs" placeholder={presetMeta?.name ?? ""} value={form.modelName} onChange={(e) => setForm({ ...form, modelName: e.target.value })} />
				</SettingsFieldTile>
				<SettingsFieldTile
					className="col-span-2"
					label={t("settings.form.apiKey")}
					badge={provider?.apiKey ? "(••••••••)" : undefined}
				>
					<Input size="sm" variant="bare" className="w-full text-xs" type="password" placeholder={provider?.apiKey ? t("settings.form.apiKeyPreserved") ?? "" : ""} value={form.apiKey} onChange={(e) => setForm({ ...form, apiKey: e.target.value })} />
				</SettingsFieldTile>
				<SettingsFieldTile className="col-span-2" label={t("settings.form.baseUrl")}>
					<Input size="sm" variant="bare" className="w-full font-mono text-xs" value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} />
				</SettingsFieldTile>
				<SettingsFieldTile label={t("settings.form.contextWindow")}>
					<Input size="sm" variant="bare" className="w-full text-xs tabular-nums" placeholder={presetMeta ? String(presetMeta.contextWindow) : ""} value={form.contextWindow} onChange={(e) => setForm({ ...form, contextWindow: e.target.value })} />
				</SettingsFieldTile>
				<SettingsFieldTile label={t("settings.form.maxTokens")}>
					<Input size="sm" variant="bare" className="w-full text-xs tabular-nums" placeholder={presetMeta ? String(presetMeta.maxTokens) : ""} value={form.maxTokens} onChange={(e) => setForm({ ...form, maxTokens: e.target.value })} />
				</SettingsFieldTile>
			</div>

			<div className="mt-3 flex flex-wrap items-center gap-3">
				{presetMeta ? (
					<Button variant="ghost" size="compact" className="text-[var(--inno-accent)] hover:underline" onClick={restorePreset}>
						<RotateCcw size={12} />{t("settings.wizard.restorePreset", "恢复预置参数")}
					</Button>
				) : null}
				<Button variant="ghost" size="compact" onClick={() => setShowAdvanced((v) => !v)}>
					{showAdvanced ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
					{t("settings.wizard.advanced", "高级选项")}
				</Button>
			</div>
			{showAdvanced && (
				<div className="mt-3 grid gap-3 rounded-xl bg-[var(--inno-settings-control-bg)] p-3.5 shadow-[var(--inno-settings-control-shadow)]">
					<div>
						<label className={labelCls}>{t("settings.wizard.protocol", "接口协议")}</label>
						<Select value={form.api} onValueChange={(api) => setForm({ ...form, api })}>
							<SelectTrigger className="w-full text-xs" aria-label={t("settings.wizard.protocol", "接口协议")}><SelectValue /></SelectTrigger>
							<SelectContent>
								{API_PROTOCOL_OPTIONS.map((opt) => <SelectOption key={opt.value} value={opt.value} label={opt.label} />)}
							</SelectContent>
						</Select>
					</div>
					<div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-[var(--inno-text-muted)]">
						<label className="flex items-center gap-1.5"><Checkbox checked={form.reasoning} onChange={(e) => setForm({ ...form, reasoning: e.target.checked })} /> {t("settings.form.reasoning")}</label>
						<label className="flex items-center gap-1.5"><Checkbox checked={form.supportsImages} onChange={(e) => setForm({ ...form, supportsImages: e.target.checked })} /> {t("settings.form.supportsImages")}</label>
						<label className="flex items-center gap-1.5"><Checkbox checked={form.authHeader} onChange={(e) => setForm({ ...form, authHeader: e.target.checked })} /> {t("settings.form.authHeader")}</label>
						<label className="flex items-center gap-1.5"><Checkbox checked={form.bypassProxy} onChange={(e) => setForm({ ...form, bypassProxy: e.target.checked })} /> {t("settings.form.bypassProxy")}</label>
					</div>
					<p className="text-xs text-[var(--inno-text-subtle)]">{t("settings.form.supportsImagesHint")}</p>
					{/* A model saved without reasoning only resolves "off"; offer the generic levels once reasoning is ticked on. */}
					<ThinkingLevelField enabled={form.reasoning} value={form.thinkingLevel} levels={model.reasoning ? model.thinkingLevels : undefined} labels={model.thinkingLabels} onChange={thinkingLevel => setForm({ ...form, thinkingLevel })} />
				</div>
			)}

			{formError ? <div className="mt-3 rounded-xl bg-[var(--inno-danger-bg)] px-3 py-2 text-xs text-[var(--inno-danger)]">{formError}</div> : null}

			<div className="relative mt-4 flex flex-wrap items-center justify-between gap-3 pt-3.5 before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:h-px before:bg-[var(--inno-settings-divider)]">
				<label className="flex items-center gap-1.5 text-xs text-[var(--inno-text-muted)]">
					<Checkbox checked={form.makeDefault} onChange={(e) => setForm({ ...form, makeDefault: e.target.checked })} />
					{t("settings.form.makeDefault")}
				</label>
				<div className="flex items-center gap-2">
					<Button variant="secondary" size="xs" shape="pill" onClick={onClose}>
						{t("common.cancel", "取消")}
					</Button>
					<Button variant="primary" size="xs" shape="pill" disabled={saving} onClick={() => void handleSave()}>
						{saving ? t("common.saving", "保存中…") : t("common.save", "保存")}
					</Button>
				</div>
			</div>
		</div>
	);
}

/* ---------- Models category page ---------- */

export function ModelsSettings({ settings }: { settings: InnoSettings }) {
	const { t, i18n } = useTranslation();
	const [editingModel, setEditingModel] = useState<string | null>(null);
	const [editingProvider, setEditingProvider] = useState<string | null>(null);
	const { isSavingModel, storeError } = useSettingsStore(
		useShallow((s) => ({
			isSavingModel: s.isSavingModel,
			storeError: s.error,
		})),
	);

	// Only configured (config.json) models are manageable. availableModels also
	// contains the built-in provider catalog (e.g. anthropic/*), whose rows
	// cannot be edited or deleted and only confused the delete action.
	const models = settings.configuredModels ?? [];

	// Group models by provider, preserving first-seen order.
	const groups = new Map<string, InnoModelInfo[]>();
	for (const model of models) {
		const list = groups.get(model.provider) ?? [];
		list.push(model);
		groups.set(model.provider, list);
	}

	// Count how many distinct providerIds map to the same preset so duplicate
	// preset headers (e.g. two DeepSeek endpoints) surface their providerId/host.
	const presetCounts = new Map<string, number>();
	for (const providerId of groups.keys()) {
		const presetId = findPreset(providerId, settings.providers[providerId]?.baseUrl)?.id;
		if (presetId) presetCounts.set(presetId, (presetCounts.get(presetId) ?? 0) + 1);
	}

	return (
		<SettingsSection
			title={t("settings.tabs.models")}
			description={t("settings.sections.models.desc", "配置模型提供商与默认模型")}
			action={<AddProviderWizard providers={settings.providers} />}
		>
			{storeError ? (
				<div className="rounded-lg bg-[var(--inno-danger-bg)] px-3.5 py-2.5 text-sm text-[var(--inno-danger)]">
					{storeError}
				</div>
			) : null}

			{groups.size === 0 ? (
				<SettingsCard className="flex flex-col items-center justify-center px-6 py-12 text-center">
					<div className="mb-3 flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--inno-settings-control-bg)] text-[var(--inno-text-subtle)] shadow-[var(--inno-settings-control-shadow)]">
						<Cpu size={20} />
					</div>
					<p className="text-sm font-medium text-[var(--inno-text)]">{t("settings.modelsEmpty", "尚未配置模型")}</p>
					<p className="mt-1 text-xs text-[var(--inno-text-subtle)]">{t("settings.modelsEmptyHint", "点击右上角「添加模型」接入模型提供商")}</p>
				</SettingsCard>
			) : (
				<div className="grid gap-6">
					{[...groups.entries()].map(([providerId, providerModels]) => {
						const providerConfig = settings.providers[providerId];
						const preset = findPreset(providerId, providerConfig?.baseUrl);
						const presetLabel = preset ? presetDisplayName(preset, i18n.language) : providerId;
						const host = extractHost(providerConfig?.baseUrl);
						const presetHost = extractHost(preset?.baseUrl);
						const isDuplicatePreset = preset ? (presetCounts.get(preset.id) ?? 0) > 1 : false;
						const showProviderIdTag = Boolean(preset && (isDuplicatePreset || providerId.toLowerCase() !== preset.id));

						return (
							<SettingsGroup
								key={providerId}
								title={
									<span className="inline-flex min-w-0 items-center gap-2">
										{preset?.iconSrc ? <ProviderIcon providerId={providerId} baseUrl={providerConfig?.baseUrl} size={18} /> : null}
										<span className="truncate">{presetLabel}</span>
										{showProviderIdTag ? (
											<span className="shrink-0 rounded-full bg-[var(--inno-settings-card-bg)] px-2 py-0.5 font-mono text-xs font-normal text-[var(--inno-text-subtle)]">
												{providerId}
											</span>
										) : null}
										{host && host !== presetLabel && host !== presetHost && (isDuplicatePreset || !preset) ? (
											<span className="truncate font-mono text-xs font-normal text-[var(--inno-text-subtle)]">{host}</span>
										) : null}
									</span>
								}
								action={
									<div className="flex items-center gap-1">
										{preset?.docsUrl ? (
											<a
												className="mr-1 inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs text-[var(--inno-text-subtle)] transition-colors hover:bg-[var(--inno-settings-card-bg)] hover:text-[var(--inno-text)]"
												href={preset.docsUrl}
												target="_blank"
												rel="noreferrer"
											>
												{t("settings.wizard.docs", "文档")}
												<ExternalLink size={12} />
											</a>
										) : null}
										<IconButton
											size="xs"
											shape="pill"
											title={t("settings.editProvider", "编辑提供方")}
											aria-label={t("settings.editProvider", "编辑提供方")}
											onClick={() => setEditingProvider(providerId)}
										>
											<Pencil size={13} />
										</IconButton>
										<IconButton
											variant="danger"
											size="xs"
											shape="pill"
											title={t("settings.deleteProvider", "删除提供方")}
											aria-label={t("settings.deleteProvider", "删除提供方")}
											onClick={() => {
												void promptConfirm({
													message: t("settings.confirmDeleteProvider", {
														provider: presetLabel,
														count: providerModels.length,
														defaultValue: `确定删除提供方「${presetLabel}」及其全部 ${providerModels.length} 个模型吗？`,
													}) ?? "",
													confirmLabel: t("common.delete", "删除"),
													danger: true,
												}).then((confirmed) => {
													if (confirmed) void useSettingsStore.getState().deleteProvider(providerId);
												});
											}}
										>
											<Trash2 size={13} />
										</IconButton>
									</div>
								}
							>
								<SettingsCard divided className="overflow-hidden">
									{providerModels.map((model) => {
										const key = modelKey(model);
										const current = settings.defaultProvider === model.provider && settings.defaultModel === model.id;
										const isEditing = editingModel === key;

										if (isEditing) {
											return (
												<div key={key} className="!p-0">
													<ModelEditForm
														model={model}
														settings={settings}
														onClose={() => setEditingModel(null)}
													/>
												</div>
											);
										}

										const modelBrandIcon = vendorIconForModel(model.id);

										return (
											<div
												key={key}
												className="group flex items-center justify-between gap-4 transition-colors"
											>
												<div className="flex min-w-0 flex-1 items-center gap-3.5">
													<span
														className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--inno-settings-control-bg)] text-[var(--inno-text-subtle)] shadow-[var(--inno-settings-control-shadow)]"
														aria-hidden="true"
													>
														{modelBrandIcon ? (
															<BrandIcon icon={modelBrandIcon} size={18} />
														) : preset?.iconSrc ? (
															<ProviderIcon providerId={providerId} baseUrl={providerConfig?.baseUrl} size={18} />
														) : (
															<Cpu size={16} />
														)}
													</span>
													<div className="min-w-0 flex-1">
														<div className="flex flex-wrap items-center gap-1.5">
															<span className="truncate text-sm font-medium text-[var(--inno-text)]">
																{model.name || model.id}
															</span>
															{model.reasoning ? (
																<span className="shrink-0 rounded-full bg-[var(--inno-settings-control-bg)] px-2 py-0.5 text-xs text-[var(--inno-text-muted)] shadow-[var(--inno-settings-control-shadow)]">
																	{t("settings.form.reasoning")}
																</span>
															) : null}
															{model.input.includes("image") ? (
																<span className="shrink-0 rounded-full bg-[var(--inno-settings-control-bg)] px-2 py-0.5 text-xs text-[var(--inno-text-muted)] shadow-[var(--inno-settings-control-shadow)]">
																	{t("settings.wizard.vision", "视觉")}
																</span>
															) : null}
														</div>
														<div className="mt-1 flex items-center gap-1.5 text-xs tabular-nums text-[var(--inno-text-subtle)]">
															<span>{formatTokens(model.contextWindow)} context</span>
															<span aria-hidden="true">·</span>
															<span>{formatTokens(model.maxTokens)} max</span>
														</div>
													</div>
												</div>

												<div className="flex shrink-0 items-center gap-1.5">
													<IconButton
														size="xs"
														shape="pill"
														className="opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
														title={t("common.edit", "编辑")}
														aria-label={t("common.edit", "编辑")}
														onClick={() => setEditingModel(key)}
													>
														<Pencil size={13} />
													</IconButton>
													<IconButton
														variant="danger"
														size="xs"
														shape="pill"
														className="opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
														title={t("common.delete", "删除")}
														aria-label={t("common.delete", "删除")}
														onClick={() => {
															void promptConfirm({
																message: t("settings.confirmDeleteModel", "确定删除模型「{{id}}」吗？此操作不可撤销。", { id: `${model.provider}/${model.id}` }),
																confirmLabel: t("common.delete", "删除"),
																danger: true,
															}).then((confirmed) => {
																if (confirmed) void useSettingsStore.getState().deleteModel(model.provider, model.id);
															});
														}}
													>
														<Trash2 size={13} />
													</IconButton>
													{current ? (
														<span className="inline-flex h-7 items-center gap-1 rounded-full bg-[var(--inno-accent-soft)] px-3 text-xs font-medium text-[var(--inno-accent)]">
															<Check size={12} strokeWidth={2.5} />
															{t("settings.current")}
														</span>
													) : (
														<Button
															variant="secondary"
															size="xs"
															shape="pill"
															disabled={isSavingModel}
															onClick={() => void useSettingsStore.getState().switchModel(model.provider, model.id)}
														>
															{t("settings.use")}
														</Button>
													)}
												</div>
											</div>
										);
									})}
								</SettingsCard>
							</SettingsGroup>
						);
					})}
				</div>
			)}
			{editingProvider && settings.providers[editingProvider] ? (
				<EditProviderDialog
					providerId={editingProvider}
					providers={settings.providers}
					onClose={() => setEditingProvider(null)}
				/>
			) : null}
		</SettingsSection>
	);
}
