import { DragDropProvider, type DragEndEvent } from "@dnd-kit/react";
import { isSortable } from "@dnd-kit/react/sortable";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
	ArrowDown,
	ArrowDownToLine,
	ArrowUp,
	ArrowUpDown,
	ArrowUpToLine,
	CheckCircle2,
	ChevronDown,
	Cpu,
	ListFilter,
	Pencil,
	Plus,
	RotateCcw,
	Search,
	SlidersHorizontal,
	Star,
	Trash2,
	X,
} from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useSettingsStore } from "../../stores/settings-store.js";
import type { InnoModelInfo, InnoProviderModel as ProviderModel, InnoSettings } from "../../types/settings.js";
import {
	Button,
	ContextMenu,
	type ContextMenuItem,
	DropdownMenu,
	DropdownMenuChoiceItem,
	DropdownMenuContent,
	DropdownMenuLabel,
	DropdownMenuOptionItem,
	DropdownMenuRadioGroup,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
	IconButton,
	Input,
	promptConfirm,
	SegmentedControl,
} from "../ui/index.js";
import { panelDragSensors } from "../ui/PanelDrag.js";
import { SettingsCard, SettingsSection } from "./primitives.js";
import { extractHost, formatTokens, modelFacetIconUrl, modelKey, sortByKeyOrder } from "./shared.js";
import { ProviderFlowView } from "./AddProviderWizard.js";
import {
	ModelBrandTile,
	moveArrayItem,
	type ProviderFilterKind,
	ProviderRow,
	type ProviderSortField,
	ProviderToolbarMenus,
	SortableModelRow,
} from "./ModelListCards.js";
import { ModelParamPanel } from "./ModelParamPanel.js";
import { findCatalogModel } from "./model-catalog.js";
import { findPreset, presetDisplayName } from "./provider-presets.js";

type ModelsTab = "models" | "providers";
type SortField = "contextWindow" | "maxTokens";
type FilterKind = "all" | "vision" | "text" | "reasoning";
type ProviderPage = null | { type: "add" } | { type: "edit"; providerId: string };

interface RowContextState {
	x: number;
	y: number;
	items: ContextMenuItem[];
}

/* ---------- Models category page ---------- */

export function ModelsSettings({ settings, footerHost }: { settings: InnoSettings; footerHost?: HTMLElement | null }) {
	const { t, i18n } = useTranslation();
	const [activeTab, setActiveTab] = useState<ModelsTab>("models");
	const [query, setQuery] = useState("");
	const [sortField, setSortField] = useState<SortField | null>(null);
	const [sortDesc, setSortDesc] = useState(true);
	const [filterKind, setFilterKind] = useState<FilterKind>("all");
	const [providerSortField, setProviderSortField] = useState<ProviderSortField | null>(null);
	const [providerSortDesc, setProviderSortDesc] = useState(true);
	const [providerFilterKind, setProviderFilterKind] = useState<ProviderFilterKind>("all");
	const [editingModelKey, setEditingModelKey] = useState<string | null>(null);
	const [providerPage, setProviderPage] = useState<ProviderPage>(null);
	const [savingEdit, setSavingEdit] = useState(false);
	const [contextMenu, setContextMenu] = useState<RowContextState | null>(null);
	const [liveAnnouncement, setLiveAnnouncement] = useState("");
	const lastFocusTargetRef = useRef<{ key: string; kind: "row" | "gear" } | null>(null);
	const triggerRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
	const restoreFocusPendingRef = useRef(false);
	const rootRef = useRef<HTMLDivElement>(null);
	const prevPageRef = useRef("home");

	const { isSavingModel, storeError } = useSettingsStore(
		useShallow((s) => ({
			isSavingModel: s.isSavingModel,
			storeError: s.error,
		})),
	);

	const pageKey = editingModelKey
		? `model:${editingModelKey}`
		: providerPage
			? (providerPage.type === "add" ? "add" : `edit:${providerPage.providerId}`)
			: "home";
	useEffect(() => {
		if (prevPageRef.current === pageKey) return;
		prevPageRef.current = pageKey;
		rootRef.current?.closest(".inno-centered-scroll")?.scrollTo({ top: 0 });
	}, [pageKey]);

	// Restore focus after closing the in-place ModelParamPanel and remounting the list.
	useEffect(() => {
		if (editingModelKey || !restoreFocusPendingRef.current) return;
		restoreFocusPendingRef.current = false;
		const target = lastFocusTargetRef.current;
		if (!target) return;
		const el = triggerRefs.current.get(`${target.key}:${target.kind}`)
			?? triggerRefs.current.get(`${target.key}:row`);
		requestAnimationFrame(() => el?.focus({ preventScroll: true }));
	}, [editingModelKey]);

	// Close the in-place model parameter sub-view on Escape before SettingsOverlay handles it.
	useEffect(() => {
		if (!editingModelKey) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			if (document.querySelector('[role="menu"][data-state="open"]')) return;
			event.preventDefault();
			event.stopPropagation();
			restoreFocusPendingRef.current = true;
			setEditingModelKey(null);
		};
		window.addEventListener("keydown", onKeyDown, true);
		return () => window.removeEventListener("keydown", onKeyDown, true);
	}, [editingModelKey]);

	const rawModels = settings.configuredModels ?? [];
	const orderedModels = useMemo(
		() => sortByKeyOrder(rawModels, modelKey, settings.ui?.modelOrder),
		[rawModels, settings.ui?.modelOrder],
	);

	const providerIds = useMemo(
		() => sortByKeyOrder(Object.keys(settings.providers), (id) => id, settings.ui?.providerOrder),
		[settings.providers, settings.ui?.providerOrder],
	);

	// Count distinct providerIds per preset so duplicate gateways expose providerId/host.
	const presetCounts = useMemo(() => {
		const counts = new Map<string, number>();
		for (const id of providerIds) {
			const presetId = findPreset(id, settings.providers[id]?.baseUrl)?.id;
			if (presetId) counts.set(presetId, (counts.get(presetId) ?? 0) + 1);
		}
		return counts;
	}, [providerIds, settings.providers]);

	const defaultModelInfo = useMemo(
		() => orderedModels.find((m) => m.provider === settings.defaultProvider && m.id === settings.defaultModel) ?? null,
		[orderedModels, settings.defaultProvider, settings.defaultModel],
	);

	const providerMeta = (providerId: string) => {
		const cfg = settings.providers[providerId];
		const preset = findPreset(providerId, cfg?.baseUrl);
		const label = preset ? presetDisplayName(preset, i18n.language) : providerId;
		const host = extractHost(cfg?.baseUrl);
		const isDuplicatePreset = preset ? (presetCounts.get(preset.id) ?? 0) > 1 : false;
		const showProviderIdTag = Boolean(preset && (isDuplicatePreset || providerId.toLowerCase() !== preset.id));
		return { cfg, preset, label, host, showProviderIdTag };
	};

	const visibleModels = useMemo(() => {
		const q = query.trim().toLowerCase();
		const filtered = orderedModels.filter((model) => {
			if (filterKind === "vision" && !model.input.includes("image")) return false;
			if (filterKind === "text" && model.input.includes("image")) return false;
			if (filterKind === "reasoning" && !model.reasoning) return false;
			if (!q) return true;
			const meta = providerMeta(model.provider);
			return [model.id, model.name, model.provider, meta.label].join(" ").toLowerCase().includes(q);
		});
		if (!sortField) return filtered;
		return [...filtered].sort((a, b) => (a[sortField] - b[sortField]) * (sortDesc ? -1 : 1));
	}, [orderedModels, filterKind, query, sortField, sortDesc, i18n.language, presetCounts, settings.providers]);

	const visibleProviders = useMemo(() => {
		const q = query.trim().toLowerCase();
		const filtered = providerIds.filter((id) => {
			const meta = providerMeta(id);
			const isCustom = !meta.preset || meta.preset.id === "custom";
			if (providerFilterKind === "preset" && isCustom) return false;
			if (providerFilterKind === "custom" && !isCustom) return false;
			if (!q) return true;
			return [id, meta.label, meta.cfg?.baseUrl ?? ""].join(" ").toLowerCase().includes(q);
		});
		if (!providerSortField) return filtered;
		return [...filtered].sort((a, b) => {
			const metaA = providerMeta(a);
			const metaB = providerMeta(b);
			const cmp = providerSortField === "modelCount"
				? (metaA.cfg?.models.length ?? 0) - (metaB.cfg?.models.length ?? 0)
				: metaA.label.localeCompare(metaB.label, i18n.language);
			return cmp * (providerSortDesc ? -1 : 1);
		});
	}, [providerIds, query, providerFilterKind, providerSortField, providerSortDesc, i18n.language, presetCounts, settings.providers]);

	const modelDragDisabled = Boolean(sortField || query.trim() || filterKind !== "all" || orderedModels.length < 2);

	const commitModelOrder = (nextKeys: string[], movedLabel?: string) => {
		if (movedLabel) {
			setLiveAnnouncement(t("settings.modelsUi.reorderedAria", { name: movedLabel, defaultValue: "已调整 {{name}} 的顺序" }));
		}
		void useSettingsStore.getState().saveModelOrder({ modelOrder: nextKeys });
	};

	const handleModelDragEnd = ({ operation: { source }, canceled }: DragEndEvent) => {
		if (canceled || modelDragDisabled || !isSortable(source) || source.index === source.initialIndex) return;
		const keys = orderedModels.map(modelKey);
		const moved = orderedModels[source.initialIndex];
		commitModelOrder(moveArrayItem(keys, source.initialIndex, source.index), moved?.name || moved?.id);
	};

	const confirmDeleteModel = (model: InnoModelInfo) => {
		void promptConfirm({
			message: t("settings.confirmDeleteModel", "确定删除模型「{{id}}」吗？此操作不可撤销。", { id: `${model.provider}/${model.id}` }),
			confirmLabel: t("common.delete", "删除"),
			danger: true,
		}).then((confirmed) => {
			if (confirmed) void useSettingsStore.getState().deleteModel(model.provider, model.id);
		});
	};

	const confirmDeleteProvider = (providerId: string, label: string, count: number) => {
		void promptConfirm({
			message: t("settings.confirmDeleteProvider", {
				id: label,
				provider: label,
				count,
				defaultValue: `确定删除提供方「${label}」及其全部 ${count} 个模型吗？此操作不可撤销。`,
			}) ?? "",
			confirmLabel: t("common.delete", "删除"),
			danger: true,
		}).then((confirmed) => {
			if (confirmed) void useSettingsStore.getState().deleteProvider(providerId);
		});
	};

	const openModelEditor = (model: InnoModelInfo, kind: "row" | "gear" = "row") => {
		const key = modelKey(model);
		lastFocusTargetRef.current = { key, kind };
		setEditingModelKey(key);
	};

	const closeModelEditor = () => {
		restoreFocusPendingRef.current = true;
		setEditingModelKey(null);
	};

	// In-place ModelParamPanel when editing an existing model.
	const editingModel = editingModelKey
		? orderedModels.find((m) => modelKey(m) === editingModelKey) ?? null
		: null;

	if (editingModel) {
		const meta = providerMeta(editingModel.provider);
		const known = findCatalogModel(editingModel.id, meta.preset?.id);
		const isCurrentDefault = settings.defaultProvider === editingModel.provider && settings.defaultModel === editingModel.id;
		const availableInfo = settings.availableModels?.find(
			(m) => m.provider === editingModel.provider && m.id === editingModel.id,
		);
		return (
			<div ref={rootRef}>
			<ModelParamPanel
				mode="existing"
				footerHost={footerHost}
				initial={{
					id: editingModel.id,
					name: editingModel.name || editingModel.id,
					contextWindow: String(editingModel.contextWindow),
					maxTokens: String(editingModel.maxTokens),
					reasoning: editingModel.reasoning,
					supportsImages: editingModel.input.includes("image"),
					thinkingLevel: editingModel.thinkingLevel,
				}}
				providerLabel={editingModel.provider}
				backLabel={t("settings.modelsUi.myModels", "我的模型")}
				icon={<ModelBrandTile modelId={editingModel.id} providerId={editingModel.provider} baseUrl={meta.cfg?.baseUrl} size={22} />}
				thinkingLevels={availableInfo?.thinkingLevels ?? editingModel.thinkingLevels}
				thinkingLabels={availableInfo?.thinkingLabels ?? editingModel.thinkingLabels}
				isCurrentDefault={isCurrentDefault}
				presetReset={known ? {
					name: known.name,
					contextWindow: String(known.contextWindow),
					maxTokens: String(known.maxTokens),
					reasoning: known.reasoning,
					supportsImages: known.supportsImages,
				} : undefined}
				duplicateCheck={(nextId) =>
					nextId !== editingModel.id && (meta.cfg?.models ?? []).some((m) => m.id === nextId)
				}
				saving={savingEdit}
				onCancel={closeModelEditor}
				onSubmit={async (draft, makeDefault) => {
					if (!meta.cfg) return t("common.saveFailed", "保存失败");
					setSavingEdit(true);
					try {
						const providerModel: ProviderModel = {
							id: draft.id,
							name: draft.name,
							reasoning: draft.reasoning,
							...(draft.reasoning && draft.thinkingLevel ? { thinkingLevel: draft.thinkingLevel } : {}),
							...(draft.reasoning && editingModel.chatThinkingLevel ? { chatThinkingLevel: editingModel.chatThinkingLevel } : {}),
							input: draft.supportsImages ? ["text", "image"] : ["text"],
							contextWindow: Math.trunc(Number(draft.contextWindow)),
							maxTokens: Math.trunc(Number(draft.maxTokens)),
						};
						const models = [
							providerModel,
							...(meta.cfg.models ?? []).filter((m) => m.id !== editingModel.id),
						];
						await useSettingsStore.getState().saveProvider({
							providerId: editingModel.provider,
							...(draft.id !== editingModel.id ? { renamedModel: { from: editingModel.id, to: draft.id } } : {}),
							baseUrl: meta.cfg.baseUrl,
							apiKey: "",
							api: meta.cfg.api ?? "openai-completions",
							authHeader: meta.cfg.authHeader === true,
							bypassProxy: meta.cfg.bypassProxy === true,
							models,
							makeDefault: makeDefault || isCurrentDefault,
							preserveApiKey: true,
						});
						closeModelEditor();
						return null;
					} catch (err) {
						return err instanceof Error ? err.message : t("common.saveFailed", "保存失败");
					} finally {
						setSavingEdit(false);
					}
				}}
			/>
			</div>
		);
	}

	if (providerPage && (providerPage.type === "add" || settings.providers[providerPage.providerId])) {
		return (
			<div ref={rootRef}>
				<ProviderFlowView
					embedded
					footerHost={footerHost}
					providers={settings.providers}
					editProviderId={providerPage.type === "edit" ? providerPage.providerId : undefined}
					defaultProvider={settings.defaultProvider}
					defaultModel={settings.defaultModel}
					onClose={() => setProviderPage(null)}
					onSaved={(mode) => {
						setProviderPage(null);
						setActiveTab(mode === "add" ? "models" : "providers");
					}}
				/>
			</div>
		);
	}

	const buildMoveItems = (
		index: number,
		total: number,
		onMove: (toIndex: number) => void,
	): ContextMenuItem[] => {
		const items: ContextMenuItem[] = [];
		if (index > 0) {
			items.push({ label: t("settings.modelsUi.moveToTop", "移到顶部"), icon: <ArrowUpToLine size={14} />, onSelect: () => onMove(0) });
			items.push({ label: t("settings.modelsUi.moveUp", "上移"), icon: <ArrowUp size={14} />, onSelect: () => onMove(index - 1) });
		}
		if (index < total - 1) {
			items.push({ label: t("settings.modelsUi.moveDown", "下移"), icon: <ArrowDown size={14} />, onSelect: () => onMove(index + 1) });
			items.push({ label: t("settings.modelsUi.moveToBottom", "移到底部"), icon: <ArrowDownToLine size={14} />, onSelect: () => onMove(total - 1) });
		}
		return items;
	};

	return (
		<div ref={rootRef}>
		<SettingsSection
			title={t("settings.tabs.models")}
			description={t("settings.sections.models.desc", "配置提供方与默认模型")}
			action={
				<Button size="sm" variant="primary" shape="pill" onClick={() => setProviderPage({ type: "add" })}>
					<Plus size={13} />{t("settings.wizard.title", "添加模型")}
				</Button>
			}
		>
			<div className="sr-only" aria-live="polite">{liveAnnouncement}</div>

			{storeError ? (
				<div className="rounded-xl bg-[var(--inno-danger-bg)] px-3.5 py-2.5 text-sm text-[var(--inno-danger)]">
					{storeError}
				</div>
			) : null}

			{orderedModels.length === 0 ? (
				<SettingsCard className="flex flex-col items-center justify-center px-6 py-12 text-center">
					<div className="mb-3 flex h-11 w-11 items-center justify-center rounded-2xl bg-[var(--inno-settings-control-bg)] text-[var(--inno-text-subtle)] shadow-[var(--inno-settings-control-shadow)]">
						<Cpu size={20} aria-hidden="true" />
					</div>
					<p className="text-sm font-medium text-[var(--inno-text)]">{t("settings.modelsEmpty", "尚未配置模型")}</p>
					<p className="mt-1 text-xs text-[var(--inno-text-subtle)]">{t("settings.modelsEmptyHint", "点击右上角「添加模型」接入模型提供方")}</p>
				</SettingsCard>
			) : (
				<div className="grid gap-5 @container">
					{/* Default model hero card — neutral surface with prototype orbital artwork, hidden on narrow containers */}
					<div className="relative flex min-h-[136px] flex-col justify-center overflow-hidden rounded-2xl bg-[linear-gradient(115deg,color-mix(in_srgb,var(--inno-accent-soft)_72%,var(--inno-settings-card-bg)),var(--inno-settings-card-bg)_72%)] px-6 py-5">
						<img
							src={modelFacetIconUrl("hero-art")}
							alt=""
							aria-hidden="true"
							draggable={false}
							className="pointer-events-none absolute inset-y-0 right-0 hidden h-full w-auto max-w-[66%] select-none object-contain object-right @[460px]:block"
						/>
						<div className="relative z-[1] @[460px]:max-w-[68%]">
							<div className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--inno-accent)]">
								<CheckCircle2 size={14} aria-hidden="true" />
								<span>{t("settings.modelsUi.defaultModelLabel", "默认模型")}</span>
							</div>
							<div className="mt-2">
								<DropdownMenu>
									<DropdownMenuTrigger asChild>
										<button
											type="button"
											disabled={isSavingModel}
											aria-haspopup="menu"
											className="group -ml-2 inline-flex max-w-full items-center gap-2.5 rounded-xl px-2 py-1 text-left transition-colors hover:bg-[var(--inno-settings-control-bg)]/70 data-[state=open]:bg-[var(--inno-settings-control-bg)]/75 disabled:opacity-60"
										>
											{defaultModelInfo ? (
												<>
													<span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--inno-settings-control-bg)] shadow-[var(--inno-settings-control-shadow)]">
														<ModelBrandTile
															modelId={defaultModelInfo.id}
															providerId={defaultModelInfo.provider}
															baseUrl={settings.providers[defaultModelInfo.provider]?.baseUrl}
															size={20}
														/>
													</span>
													<span className="truncate text-lg font-semibold tracking-tight text-[var(--inno-text)]">
														{defaultModelInfo.name || defaultModelInfo.id}
													</span>
												</>
											) : (
												<span className="text-base font-medium text-[var(--inno-text-muted)]">
													{t("settings.modelsUi.chooseDefaultModel", "选择默认模型")}
												</span>
											)}
											<ChevronDown size={16} className="shrink-0 text-[var(--inno-text-subtle)] transition-transform duration-150 group-data-[state=open]:rotate-180" aria-hidden="true" />
										</button>
									</DropdownMenuTrigger>
									<DropdownMenuContent
										align="start"
										sideOffset={6}
										className="max-h-[260px] w-[min(320px,85vw)] min-w-[var(--radix-dropdown-menu-trigger-width)] overflow-y-auto p-1.5"
									>
										<DropdownMenuRadioGroup
											value={defaultModelInfo ? modelKey(defaultModelInfo) : ""}
											onValueChange={(nextKey) => {
												const target = orderedModels.find((m) => modelKey(m) === nextKey);
												if (target) void useSettingsStore.getState().switchModel(target.provider, target.id);
											}}
										>
											{orderedModels.map((model) => {
												const meta = providerMeta(model.provider);
												return (
													<DropdownMenuChoiceItem
														key={modelKey(model)}
														value={modelKey(model)}
														className="rounded-xl px-2.5 py-2 data-[state=checked]:bg-transparent data-[state=checked]:text-[var(--inno-text)] [&[data-highlighted]:not([data-disabled])]:bg-[var(--inno-settings-card-hover)] [&[data-state=checked]_.inno-ui-menu-item-indicator]:text-[var(--inno-accent)] [&_.inno-ui-menu-choice-icon]:h-5 [&_.inno-ui-menu-choice-icon]:w-5 [&_.inno-ui-menu-choice-label]:truncate [&_.inno-ui-menu-choice-label]:font-medium"
														icon={
															<ModelBrandTile
																modelId={model.id}
																providerId={model.provider}
																baseUrl={meta.cfg?.baseUrl}
																size={20}
															/>
														}
														label={model.name || model.id}
														description={meta.showProviderIdTag ? `${meta.label} · ${model.provider}` : meta.label}
													/>
												);
											})}
										</DropdownMenuRadioGroup>
									</DropdownMenuContent>
								</DropdownMenu>
							</div>
							{defaultModelInfo ? (
								<div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs tabular-nums text-[var(--inno-text-subtle)]">
									<span>{providerMeta(defaultModelInfo.provider).label}</span>
									<span aria-hidden="true">·</span>
									<span>{formatTokens(defaultModelInfo.contextWindow)} {t("settings.modelsUi.contextShort", "上下文")}</span>
									<span aria-hidden="true">·</span>
									<span>{formatTokens(defaultModelInfo.maxTokens)} {t("settings.modelsUi.maxShort", "最大输出")}</span>
								</div>
							) : (
								<p className="mt-1.5 text-xs text-[var(--inno-text-subtle)]">
									{t("settings.modelsUi.noDefaultHint", "尚未选定默认模型，请从上方列表选择一个。")}
								</p>
							)}
						</div>
					</div>

					{/* Toolbar: Tabs + Search + Sort/Filter */}
					<div className="flex flex-wrap items-center gap-2">
						<SegmentedControl
							ariaLabel={t("settings.tabs.models", "模型")}
							value={activeTab}
							onValueChange={(next) => {
								setActiveTab(next as ModelsTab);
								setQuery("");
								setFilterKind("all");
								setProviderFilterKind("all");
							}}
							items={[
								{ value: "models", label: `${t("settings.modelsUi.myModels", "我的模型")} ${orderedModels.length}` },
								{ value: "providers", label: `${t("settings.modelsUi.providersTab", "提供方")} ${providerIds.length}` },
							]}
						/>

						<div className="ml-auto flex min-w-0 flex-wrap items-center gap-1.5 max-[520px]:ml-0 max-[520px]:w-full">
							{activeTab === "models" && sortField ? (
								<Button
									variant="ghost"
									size="compact"
									onClick={() => setSortField(null)}
									title={t("settings.modelsUi.restoreManualOrder", "恢复手动顺序")}
								>
									<RotateCcw size={12} />
									<span>{t("settings.modelsUi.manualOrder", "手动顺序")}</span>
								</Button>
							) : null}

							<div className="flex h-8 min-w-[140px] items-center gap-1.5 rounded-full bg-[var(--inno-settings-card-bg)] px-3 transition-colors focus-within:bg-[var(--inno-settings-card-hover)] max-[520px]:flex-1">
								<Search size={13} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
								<Input
									size="sm"
									variant="bare"
									className="min-w-0 flex-1 text-xs"
									placeholder={
										activeTab === "models"
											? (t("settings.modelsUi.searchModels", "搜索模型…") ?? "")
											: (t("settings.modelsUi.searchProviders", "搜索提供方…") ?? "")
									}
									value={query}
									onChange={(e) => setQuery(e.target.value)}
									onKeyDown={(event) => {
										if (event.key === "Escape" && query) {
											event.preventDefault();
											event.stopPropagation();
											setQuery("");
										}
									}}
								/>
								{query ? (
									<IconButton
										size="compact"
										variant="ghost"
										shape="pill"
										aria-label={t("common.clear", "清空")}
										onClick={() => setQuery("")}
										className="h-5 w-5 shrink-0"
									>
										<X size={11} />
									</IconButton>
								) : null}
							</div>

							{activeTab === "models" ? (
								<>
									<DropdownMenu>
										<DropdownMenuTrigger asChild>
											<IconButton
												size="xs"
												shape="pill"
												title={t("settings.modelsUi.sortModels", "排序模型")}
												aria-label={t("settings.modelsUi.sortModels", "排序模型")}
												className={sortField ? "bg-[var(--inno-accent-soft)] text-[var(--inno-accent)]" : ""}
											>
												<ArrowUpDown size={14} />
											</IconButton>
										</DropdownMenuTrigger>
										<DropdownMenuContent align="end" className="min-w-[168px]">
											<DropdownMenuLabel>{t("settings.modelsUi.sortBy", "排序方式")}</DropdownMenuLabel>
											<DropdownMenuRadioGroup
												value={sortField ?? "manual"}
												onValueChange={(value) => {
													if (value === "manual") setSortField(null);
													else {
														setSortField(value as SortField);
														setSortDesc(true);
													}
												}}
											>
												<DropdownMenuOptionItem value="manual" label={t("settings.modelsUi.manualOrder", "手动顺序")} />
												<DropdownMenuOptionItem value="contextWindow" label={t("settings.modelsUi.contextShort", "上下文")} />
												<DropdownMenuOptionItem value="maxTokens" label={t("settings.modelsUi.maxShort", "最大输出")} />
											</DropdownMenuRadioGroup>
											{sortField ? (
												<>
													<DropdownMenuSeparator />
													<DropdownMenuRadioGroup
														value={sortDesc ? "desc" : "asc"}
														onValueChange={(value) => setSortDesc(value === "desc")}
													>
														<DropdownMenuOptionItem value="desc" label={t("settings.modelsUi.sortDesc", "从大到小")} />
														<DropdownMenuOptionItem value="asc" label={t("settings.modelsUi.sortAsc", "从小到大")} />
													</DropdownMenuRadioGroup>
												</>
											) : null}
										</DropdownMenuContent>
									</DropdownMenu>

									<DropdownMenu>
										<DropdownMenuTrigger asChild>
											<IconButton
												size="xs"
												shape="pill"
												title={t("settings.modelsUi.filterModels", "筛选模型")}
												aria-label={t("settings.modelsUi.filterModels", "筛选模型")}
												className={filterKind !== "all" ? "bg-[var(--inno-accent-soft)] text-[var(--inno-accent)]" : ""}
											>
												<ListFilter size={14} />
											</IconButton>
										</DropdownMenuTrigger>
										<DropdownMenuContent align="end" className="min-w-[160px]">
											<DropdownMenuLabel>{t("settings.modelsUi.filterTitle", "模型筛选")}</DropdownMenuLabel>
											<DropdownMenuRadioGroup value={filterKind} onValueChange={(value) => setFilterKind(value as FilterKind)}>
												<DropdownMenuOptionItem value="all" label={t("settings.modelsUi.filterAll", "全部模型")} />
												<DropdownMenuOptionItem value="vision" label={t("settings.modelsUi.filterVision", "图文输入")} />
												<DropdownMenuOptionItem value="text" label={t("settings.modelsUi.filterText", "仅限文本")} />
												<DropdownMenuOptionItem value="reasoning" label={t("settings.modelsUi.filterReasoning", "支持推理")} />
											</DropdownMenuRadioGroup>
										</DropdownMenuContent>
									</DropdownMenu>
								</>
							) : (
								<ProviderToolbarMenus
									sortField={providerSortField}
									sortDesc={providerSortDesc}
									filterKind={providerFilterKind}
									onSortFieldChange={setProviderSortField}
									onSortDescChange={setProviderSortDesc}
									onFilterKindChange={setProviderFilterKind}
								/>
							)}
						</div>
					</div>

					{/* List content */}
					{activeTab === "models" ? (
						visibleModels.length === 0 ? (
							<div className="flex flex-col items-center justify-center gap-2 rounded-2xl bg-[var(--inno-settings-card-bg)] py-12 text-center text-xs text-[var(--inno-text-subtle)]">
								<Search size={18} aria-hidden="true" />
								<span>{t("settings.modelsUi.noMatches", "没有匹配的结果")}</span>
								<Button variant="ghost" size="compact" onClick={() => { setQuery(""); setFilterKind("all"); }}>
									{t("settings.modelsUi.clearFilters", "清空筛选")}
								</Button>
							</div>
						) : (
							<DragDropProvider sensors={panelDragSensors} onDragEnd={handleModelDragEnd}>
								<div className="grid gap-2.5">
									{visibleModels.map((model, index) => {
										const key = modelKey(model);
										const meta = providerMeta(model.provider);
										const isDefault = settings.defaultProvider === model.provider && settings.defaultModel === model.id;
										return (
											<SortableModelRow
												key={key}
												keyId={key}
												model={model}
												index={index}
												total={visibleModels.length}
												providerLabel={meta.label}
												providerIdTag={meta.showProviderIdTag ? model.provider : null}
												baseUrl={meta.cfg?.baseUrl}
												isDefault={isDefault}
												dragDisabled={modelDragDisabled}
												isSavingModel={isSavingModel}
												onEdit={(kind) => openModelEditor(model, kind)}
												registerTriggerRef={(kind, el) => {
													const mapKey = `${key}:${kind}`;
													if (el) triggerRefs.current.set(mapKey, el);
													else triggerRefs.current.delete(mapKey);
												}}
												onDelete={() => confirmDeleteModel(model)}
												onSelectDefault={() => void useSettingsStore.getState().switchModel(model.provider, model.id)}
												onMove={(toIndex) => {
													const keys = orderedModels.map(modelKey);
													commitModelOrder(moveArrayItem(keys, index, toIndex), model.name || model.id);
												}}
												onOpenContextMenu={(x, y) => {
													const moveItems = modelDragDisabled
														? []
														: buildMoveItems(index, visibleModels.length, (toIndex) => {
															const keys = orderedModels.map(modelKey);
															commitModelOrder(moveArrayItem(keys, index, toIndex), model.name || model.id);
														});
													const items: ContextMenuItem[] = [
														...moveItems,
														{
															label: t("settings.modelsUi.editParams", "编辑参数"),
															icon: <SlidersHorizontal size={14} />,
															separatorBefore: moveItems.length > 0,
															onSelect: () => openModelEditor(model, "gear"),
														},
														...(!isDefault ? [{
															label: t("settings.modelsUi.setDefault", "设为默认"),
															icon: <Star size={14} />,
															onSelect: () => void useSettingsStore.getState().switchModel(model.provider, model.id),
														}] : []),
														{
															label: t("common.delete", "删除"),
															icon: <Trash2 size={14} />,
															danger: true,
															separatorBefore: true,
															onSelect: () => confirmDeleteModel(model),
														},
													];
													setContextMenu({ x, y, items });
												}}
											/>
										);
									})}
								</div>
							</DragDropProvider>
						)
					) : visibleProviders.length === 0 ? (
						<div className="flex flex-col items-center justify-center gap-2 rounded-2xl bg-[var(--inno-settings-card-bg)] py-12 text-center text-xs text-[var(--inno-text-subtle)]">
							<Search size={18} aria-hidden="true" />
							<span>{t("settings.modelsUi.noMatches", "没有匹配的结果")}</span>
							<Button variant="ghost" size="compact" onClick={() => { setQuery(""); setProviderFilterKind("all"); }}>
								{t("settings.modelsUi.clearFilters", "清空筛选")}
							</Button>
						</div>
					) : (
						<div className="grid gap-2.5">
							{visibleProviders.map((providerId) => {
								const meta = providerMeta(providerId);
								const count = meta.cfg?.models.length ?? 0;
								return (
									<ProviderRow
										key={providerId}
										providerId={providerId}
										label={meta.label}
										showProviderIdTag={meta.showProviderIdTag}
										host={meta.host}
										baseUrl={meta.cfg?.baseUrl}
										modelCount={count}
										docsUrl={meta.preset?.docsUrl}
										onEdit={() => setProviderPage({ type: "edit", providerId })}
										onDelete={() => confirmDeleteProvider(providerId, meta.label, count)}
										onOpenContextMenu={(x, y) => {
											setContextMenu({
												x,
												y,
												items: [
													{
														label: t("settings.editProvider", "编辑提供方"),
														icon: <Pencil size={14} />,
														onSelect: () => setProviderPage({ type: "edit", providerId }),
													},
													{
														label: t("common.delete", "删除"),
														icon: <Trash2 size={14} />,
														danger: true,
														separatorBefore: true,
														onSelect: () => confirmDeleteProvider(providerId, meta.label, count),
													},
												],
											});
										}}
									/>
								);
							})}
						</div>
					)}
				</div>
			)}

			{contextMenu ? (
				<ContextMenu
					x={contextMenu.x}
					y={contextMenu.y}
					items={contextMenu.items}
					onClose={() => setContextMenu(null)}
				/>
			) : null}
		</SettingsSection>
		</div>
	);
}
