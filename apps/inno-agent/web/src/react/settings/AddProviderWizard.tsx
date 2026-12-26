import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Check, ChevronDown, ExternalLink, Plus, RefreshCw, Search, SlidersHorizontal, X } from "lucide-react";
import { useSettingsStore } from "../../stores/settings-store.js";
import { probeProviderModels } from "../../api/settings.js";
import type { InnoProviderModel as ProviderModel, InnoProviderSettings } from "../../types/settings.js";
import { Button, Checkbox, Collapsible, Dialog, IconButton, Input, SegmentedControl, Spinner } from "../ui/index.js";
import { SettingsFieldTile } from "./primitives.js";
import { formatTokens } from "./shared.js";
import { PROVIDER_PRESETS, findPreset, presetDisplayName, type ProviderPreset } from "./provider-presets.js";
import { BrandIcon } from "./BrandIcon.js";
import { vendorIconForModel } from "./vendor-icons.js";
import { catalogForProvider, type CatalogModel } from "./model-catalog.js";
import { inferModelMetadata } from "./model-metadata.js";

const API_OPTIONS = [
	{ value: "openai-completions", label: "OpenAI Chat" },
	{ value: "openai-responses", label: "OpenAI Responses" },
	{ value: "anthropic-messages", label: "Anthropic" },
] as const;

/** Brand icon for a provider, with a clean plus tile for custom endpoints or a colored glyph fallback. */
export function ProviderIcon({ providerId, baseUrl, size = 28 }: { providerId: string; baseUrl?: string; size?: number }) {
	const preset = findPreset(providerId, baseUrl);
	if (providerId === "custom" || preset?.id === "custom") {
		return (
			<span
				className="flex shrink-0 items-center justify-center rounded-lg border border-[color-mix(in_srgb,var(--inno-accent)_26%,transparent)] bg-[var(--inno-accent-soft)] text-[var(--inno-accent)]"
				style={{ width: size, height: size }}
				aria-hidden="true"
			>
				<Plus size={Math.round(size * 0.56)} strokeWidth={2.2} />
			</span>
		);
	}
	const color = preset?.brandColor ?? "#8A8F98";
	const glyph = preset?.glyph ?? providerId.trim().charAt(0).toUpperCase() ?? "?";
	const icon = preset?.iconSrc ? { src: preset.iconSrc, darkSrc: preset.iconDarkSrc } : undefined;
	return (
		<span
			className="flex shrink-0 items-center justify-center overflow-hidden rounded-md font-medium text-white"
			style={{ width: size, height: size, backgroundColor: icon ? "transparent" : color, fontSize: Math.max(10, Math.round(size * 0.42)) }}
		>
			{icon ? <BrandIcon icon={icon} size={size} className="h-full w-full" /> : glyph}
		</span>
	);
}

interface ConnectionForm {
	providerId: string;
	baseUrl: string;
	apiKey: string;
	api: string;
	authHeader: boolean;
	bypassProxy: boolean;
}

interface TokenOverride { contextWindow: string; maxTokens: string }

const chipCls = "rounded-full bg-[var(--inno-settings-control-bg)] px-2 py-0.5 text-xs text-[var(--inno-text-muted)] shadow-[var(--inno-settings-control-shadow)]";
const accentChipCls = "rounded-full bg-[var(--inno-accent-soft)] px-2 py-0.5 text-xs font-medium text-[var(--inno-accent)]";
// Selected candidate rows already use `--inno-accent-soft` as their background;
// lift accent chips onto the control surface so pills stay legible in both themes.
const checkedAccentChipCls = "rounded-full bg-[var(--inno-settings-control-bg)] px-2 py-0.5 text-xs font-medium text-[var(--inno-accent)] shadow-[var(--inno-settings-control-shadow)]";

function connectionFromPreset(preset: ProviderPreset): ConnectionForm {
	return {
		providerId: preset.id === "custom" ? "" : preset.id,
		baseUrl: preset.baseUrl,
		apiKey: "",
		api: preset.api,
		authHeader: false,
		bypassProxy: false,
	};
}

/** Same display name can repeat across dated versions (e.g. Seed 2.1 Pro); disambiguate with the id. */
function displayName(model: CatalogModel, pool: CatalogModel[]): string {
	const dup = pool.some((m) => m.id !== model.id && m.name === model.name);
	return dup ? `${model.name} (${model.id})` : model.name;
}

/**
 * Add-model dialog: pick a provider, paste an API key, tick models from the
 * provider's known catalog (context / output / capabilities are pre-filled from
 * real vendor data and individually adjustable). Online model discovery and
 * manual ids supplement the catalog; custom endpoints use the same flow.
 */
function AddModelDialog({
	providers,
	editProviderId,
	onClose,
}: {
	providers: Record<string, InnoProviderSettings>;
	editProviderId?: string;
	onClose: () => void;
}) {
	const { t, i18n } = useTranslation();
	const isEditMode = Boolean(editProviderId && providers[editProviderId]);
	const initialProvider = editProviderId ? providers[editProviderId] : undefined;
	const initialPreset = useMemo<ProviderPreset | null>(() => {
		if (!isEditMode || !editProviderId) return null;
		return findPreset(editProviderId, initialProvider?.baseUrl) ?? PROVIDER_PRESETS.find((p) => p.id === "custom") ?? null;
	}, [isEditMode, editProviderId, initialProvider?.baseUrl]);
	const [preset, setPreset] = useState<ProviderPreset | null>(initialPreset);
	const [conn, setConn] = useState<ConnectionForm | null>(() => {
		if (!isEditMode || !editProviderId || !initialProvider) return null;
		return {
			providerId: editProviderId,
			baseUrl: initialProvider.baseUrl ?? "",
			apiKey: "",
			api: initialProvider.api ?? "openai-completions",
			authHeader: initialProvider.authHeader === true,
			bypassProxy: initialProvider.bypassProxy === true,
		};
	});
	const [pickQuery, setPickQuery] = useState("");
	const [modelQuery, setModelQuery] = useState("");
	const [selected, setSelected] = useState<Set<string>>(() =>
		isEditMode && initialProvider ? new Set(initialProvider.models.map((m) => m.id)) : new Set(),
	);
	const [extra, setExtra] = useState<CatalogModel[]>(() => {
		if (!isEditMode || !initialProvider) return [];
		return initialProvider.models.map((m) => ({
			id: m.id,
			name: m.name || m.id,
			contextWindow: m.contextWindow,
			maxTokens: m.maxTokens,
			reasoning: m.reasoning,
			supportsImages: m.input.includes("image"),
		}));
	});
	const [overrides, setOverrides] = useState<Record<string, TokenOverride>>({});
	const [adjusting, setAdjusting] = useState<string | null>(null);
	// In edit mode keep infrequently-changed connection settings collapsed by default.
	const [showConnection, setShowConnection] = useState(false);
	const [manualId, setManualId] = useState("");
	const [probing, setProbing] = useState(false);
	const [probeInfo, setProbeInfo] = useState<{ ok: boolean; text: string } | null>(null);
	const [formError, setFormError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const [makeDefault, setMakeDefault] = useState(!isEditMode && Object.keys(providers).length === 0);
	const probeGenRef = useRef(0);
	const probeAbortRef = useRef<AbortController | null>(null);
	const manualIdsRef = useRef<Set<string>>(new Set());

	const cancelProbe = () => {
		probeGenRef.current += 1;
		probeAbortRef.current?.abort();
		probeAbortRef.current = null;
		setProbing(false);
	};

	useEffect(() => () => {
		probeGenRef.current += 1;
		probeAbortRef.current?.abort();
	}, []);

	const providerKey = (isEditMode ? editProviderId : conn?.providerId.trim()) ?? "";
	const existingModels = providers[providerKey]?.models ?? [];
	const existingById = useMemo(() => new Map(existingModels.map((m) => [m.id, m])), [existingModels]);
	const existingIds = useMemo(() => new Set(existingModels.map((m) => m.id)), [existingModels]);
	const catalog = useMemo(() => (preset ? catalogForProvider(preset.id) : []), [preset]);
	const candidates = useMemo(() => {
		if (isEditMode) {
			const extraById = new Map(extra.map((m) => [m.id, m]));
			const list: CatalogModel[] = [];
			const seen = new Set<string>();
			for (const m of extra) {
				if (seen.has(m.id)) continue;
				seen.add(m.id);
				list.push(m);
			}
			for (const m of catalog) {
				if (seen.has(m.id)) continue;
				seen.add(m.id);
				list.push(extraById.get(m.id) ?? m);
			}
			return list;
		}
		const known = new Set(catalog.map((m) => m.id));
		return [...catalog, ...extra.filter((m) => !known.has(m.id))];
	}, [catalog, extra, isEditMode]);
	const visibleCandidates = useMemo(() => {
		const q = modelQuery.trim().toLowerCase();
		if (!q) return candidates;
		return candidates.filter((m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q));
	}, [candidates, modelQuery]);

	function selectPreset(p: ProviderPreset) {
		cancelProbe();
		manualIdsRef.current.clear();
		const known = catalogForProvider(p.id);
		const existing = new Set((providers[p.id]?.models ?? []).map((m) => m.id));
		setPreset(p);
		setConn(connectionFromPreset(p));
		// Pre-tick the recommended models so a pasted key is all that is needed.
		setSelected(new Set(known.filter((m) => m.recommended && !existing.has(m.id)).map((m) => m.id)));
		setExtra([]);
		setOverrides({});
		setAdjusting(null);
		setModelQuery("");
		setManualId("");
		setProbeInfo(null);
		setFormError(null);
		setShowConnection(p.id === "custom");
	}

	function back() {
		cancelProbe();
		manualIdsRef.current.clear();
		setPreset(null);
		setConn(null);
		setFormError(null);
	}

	function toggle(id: string) {
		setSelected((prev) => {
			const next = new Set(prev);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			return next;
		});
	}

	function setOverride(id: string, patch: Partial<TokenOverride>, base: CatalogModel) {
		setOverrides((prev) => ({
			...prev,
			[id]: { ...(prev[id] ?? { contextWindow: String(base.contextWindow), maxTokens: String(base.maxTokens) }), ...patch },
		}));
	}

	function addManual() {
		const id = manualId.trim();
		if (!id || !preset) return;
		manualIdsRef.current.add(id);
		if (!candidates.some((m) => m.id === id)) {
			const meta = inferModelMetadata(id, preset.id);
			setExtra((prev) => [...prev, { id, name: meta.recommendedName ?? id, ...meta }]);
		}
		setSelected((prev) => new Set(prev).add(id));
		setManualId("");
	}

	/** Doubles as a connection test: success proves the key and endpoint work. */
	async function handleProbe() {
		if (!conn || !preset) return;
		cancelProbe();
		const gen = probeGenRef.current;
		const controller = new AbortController();
		probeAbortRef.current = controller;
		const targetPresetId = preset.id;
		setProbing(true);
		setProbeInfo(null);
		try {
			const existing = providers[providerKey];
			const result = await probeProviderModels({
				baseUrl: conn.baseUrl,
				apiKey: conn.apiKey,
				providerId: existing?.apiKey ? providerKey : undefined,
				api: conn.api,
			}, controller.signal);
			if (probeGenRef.current !== gen || controller.signal.aborted) return;
			const ids = [...new Set(result.models.map((id) => id.trim()).filter(Boolean))];
			setExtra((prev) => {
				const prevMap = new Map(prev.map((m) => [m.id, m]));
				const probed = ids.map((id) => {
					const stored = prevMap.get(id);
					if (stored) return stored;
					const meta = inferModelMetadata(id, targetPresetId);
					return { id, name: meta.recommendedName ?? id, ...meta };
				});
				const probedIds = new Set(ids);
				if (isEditMode) {
					return [...prev.filter((m) => !probedIds.has(m.id)), ...probed];
				}
				// Preserve manually added custom models so selected counts stay consistent.
				const keptManual = prev.filter((m) => !probedIds.has(m.id) && manualIdsRef.current.has(m.id));
				return [...keptManual, ...probed];
			});
			setProbeInfo({ ok: true, text: t("settings.wizard.probeOk", { count: ids.length, defaultValue: "连接成功，发现 {{count}} 个模型" }) });
		} catch (err) {
			if (probeGenRef.current !== gen || controller.signal.aborted) return;
			setProbeInfo({ ok: false, text: err instanceof Error ? err.message : String(err) });
		} finally {
			if (probeGenRef.current === gen) {
				probeAbortRef.current = null;
				setProbing(false);
			}
		}
	}

	async function handleSave() {
		if (!conn || !preset) return;
		const providerId = conn.providerId.trim();
		if (!providerId) return setFormError(t("settings.errors.providerRequired"));
		if (!conn.baseUrl.trim()) return setFormError(t("settings.errors.baseUrlRequired"));
		const chosen = candidates.filter((m) => selected.has(m.id));
		if (chosen.length === 0) return setFormError(t("settings.wizard.pickAtLeastOne", "请至少选择一个模型"));
		const built: ProviderModel[] = [];
		for (const m of chosen) {
			const prevModel = existingById.get(m.id);
			const o = overrides[m.id];
			const contextWindow = Number(o?.contextWindow ?? m.contextWindow);
			const maxTokens = Number(o?.maxTokens ?? m.maxTokens);
			if (!Number.isFinite(contextWindow) || contextWindow <= 0 || !Number.isFinite(maxTokens) || maxTokens <= 0) {
				return setFormError(t("settings.errors.tokensInvalid"));
			}
			built.push({
				id: m.id,
				name: prevModel?.name || displayName(m, candidates),
				reasoning: m.reasoning,
				...(prevModel?.thinkingLevel ? { thinkingLevel: prevModel.thinkingLevel } : {}),
				...(prevModel?.chatThinkingLevel ? { chatThinkingLevel: prevModel.chatThinkingLevel } : {}),
				input: m.supportsImages ? ["text", "image"] : ["text"],
				contextWindow: Math.trunc(contextWindow),
				maxTokens: Math.trunc(maxTokens),
			});
		}
		setSaving(true);
		setFormError(null);
		try {
			// In edit mode, the checked set replaces the provider's model list so models can be added or removed directly.
			const ids = new Set(built.map((m) => m.id));
			const models = isEditMode ? built : [...built, ...existingModels.filter((m) => !ids.has(m.id))];
			await useSettingsStore.getState().saveProvider({
				providerId,
				...(isEditMode && editProviderId && editProviderId !== providerId ? { previousProviderId: editProviderId } : {}),
				baseUrl: conn.baseUrl.trim(),
				apiKey: conn.apiKey,
				api: conn.api,
				authHeader: conn.authHeader,
				bypassProxy: conn.bypassProxy,
				models,
				makeDefault,
				// Blank key keeps the stored one for an existing provider.
				preserveApiKey: true,
			});
			onClose();
		} catch (err) {
			setFormError(err instanceof Error ? err.message : t("common.saveFailed", "保存失败"));
		} finally {
			setSaving(false);
		}
	}

	const pickList = PROVIDER_PRESETS.filter((p) => {
		const q = pickQuery.trim().toLowerCase();
		return !q || p.name.toLowerCase().includes(q) || (p.nameEn?.toLowerCase().includes(q) ?? false) || p.description.toLowerCase().includes(q) || p.id.includes(q);
	});
	const isCustom = preset?.id === "custom";

	return (
		// Global <Dialog> renders Radix DialogPrimitive.Content (`data-state="open"`),
		// not a native `<dialog open>`, so the container must use `flex` directly
		// instead of `open:flex` for inner `min-h-0 flex-1 overflow-y-auto` panes to scroll.
		<Dialog
			label={t("settings.wizard.title", "添加模型")}
			className="inno-confirm-dialog inno-settings-dialog flex w-[min(740px,92vw)] max-h-[86vh] flex-col overflow-hidden rounded-2xl border border-[var(--inno-settings-divider)] bg-[var(--inno-settings-bg)] p-0 text-[var(--inno-text)] shadow-[0_20px_60px_rgba(0,0,0,0.2)]"
			onClose={() => { if (!saving) onClose(); }}
		>
			{/* Header */}
			<div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--inno-settings-divider)] px-6 py-4">
				<div className="flex min-w-0 items-center gap-3">
					{preset && !isEditMode ? (
						<IconButton size="xs" shape="pill" aria-label={t("settings.wizard.changePreset", "更换提供方")} title={t("settings.wizard.changePreset", "更换提供方")} onClick={back}>
							<ArrowLeft size={15} />
						</IconButton>
					) : null}
					{preset && !(isEditMode && isCustom) ? (
						<span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--inno-settings-card-bg)]">
							<ProviderIcon providerId={preset.id} size={22} />
						</span>
					) : null}
					<div className="min-w-0">
						<h2 className="truncate text-base font-semibold tracking-tight text-[var(--inno-text)]">
							{isEditMode
								? t("settings.editProvider", "编辑提供方")
								: preset
									? presetDisplayName(preset, i18n.language)
									: t("settings.wizard.title", "添加模型")}
						</h2>
						<p className="mt-0.5 truncate text-xs text-[var(--inno-text-subtle)]">
							{isEditMode
								? (isCustom ? (conn?.baseUrl || editProviderId) : (preset ? presetDisplayName(preset, i18n.language) : undefined))
								: preset
									? (isCustom ? t("settings.wizard.customHint", "接入任意 OpenAI / Anthropic 兼容端点") : preset.description)
									: t("settings.wizard.pickHint", "选择提供方，已知模型的上下文等参数会自动预置")}
						</p>
					</div>
				</div>
				<div className="flex shrink-0 items-center gap-2">
					{preset?.docsUrl ? (
						<a className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs text-[var(--inno-text-subtle)] transition-colors hover:bg-[var(--inno-settings-card-bg)] hover:text-[var(--inno-text)]" href={preset.docsUrl} target="_blank" rel="noreferrer">
							{t("settings.wizard.docs", "文档")} <ExternalLink size={11} />
						</a>
					) : null}
					<IconButton size="xs" shape="pill" aria-label={t("common.close", "关闭")} title={t("common.close", "关闭")} onClick={onClose}>
						<X size={15} />
					</IconButton>
				</div>
			</div>

			{/* Body */}
			{!preset || !conn ? (
				<div className="flex min-h-0 flex-1 flex-col">
					{/* Pinned borderless pill search bar */}
					<div className="shrink-0 px-6 pb-3.5 pt-4">
						<div className="flex h-10 items-center gap-2.5 rounded-full bg-[var(--inno-settings-card-bg)] px-4 transition-colors focus-within:bg-[var(--inno-settings-card-hover)]">
							<Search size={15} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
							<Input
								size="sm"
								variant="bare"
								data-autofocus
								className="min-w-0 flex-1 text-sm"
								placeholder={t("settings.wizard.searchProvider", "搜索提供方") ?? ""}
								value={pickQuery}
								onChange={(e) => setPickQuery(e.target.value)}
							/>
							{pickQuery ? (
								<IconButton
									size="compact"
									variant="ghost"
									shape="pill"
									aria-label={t("common.clear", "清空")}
									onClick={() => setPickQuery("")}
									className="h-5 w-5 shrink-0"
								>
									<X size={12} />
								</IconButton>
							) : null}
						</div>
					</div>

					{/* Scrollable borderless soft-tinted provider cards */}
					<div className="inno-stable-scroll inno-scroll-bottom-fade min-h-0 flex-1 overflow-y-auto px-6 pb-7 pt-0.5">
						<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
							{pickList.map((p) => {
								const count = catalogForProvider(p.id).length;
								const added = providers[p.id] ? providers[p.id].models.length : 0;
								return (
									<button
										key={p.id}
										type="button"
										className="group flex items-center gap-3 rounded-2xl bg-[var(--inno-settings-card-bg)] px-3.5 py-3 text-left transition-all duration-150 hover:bg-[var(--inno-settings-card-hover)]"
										onClick={() => selectPreset(p)}
									>
										<span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--inno-settings-control-bg)] shadow-[var(--inno-settings-control-shadow)] transition-transform duration-150 group-hover:scale-[1.04]">
											<ProviderIcon providerId={p.id} size={24} />
										</span>
										<span className="min-w-0 flex-1">
											<span className="block truncate text-sm font-semibold text-[var(--inno-text)]">{presetDisplayName(p, i18n.language)}</span>
											<span className="mt-0.5 block truncate text-xs text-[var(--inno-text-subtle)]">{p.description}</span>
										</span>
										<span className="flex shrink-0 flex-col items-end justify-center gap-1 text-right text-xs">
											{added > 0 ? (
												<span className="rounded-full bg-[var(--inno-success-bg)] px-2 py-0.5 text-[length:var(--inno-font-size-micro)] font-medium text-[var(--inno-success)]">
													{t("settings.wizard.addedCount", { count: added, defaultValue: "已添加 {{count}}" })}
												</span>
											) : null}
											{count > 0 ? (
												<span className="text-[length:var(--inno-font-size-micro)] tabular-nums text-[var(--inno-text-subtle)]">
													{t("settings.wizard.presetCount", { count, defaultValue: "{{count}} 个预置" })}
												</span>
											) : null}
										</span>
									</button>
								);
							})}
							{pickList.length === 0 ? (
								<div className="col-span-full rounded-2xl bg-[var(--inno-settings-card-bg)] py-10 text-center text-xs text-[var(--inno-text-subtle)]">
									{t("settings.wizard.noMatchingProvider", "没有匹配的提供方")}
								</div>
							) : null}
						</div>
					</div>
				</div>
			) : (
				<div className="inno-stable-scroll min-h-0 flex-1 overflow-y-auto px-6 py-5">
					<div className="grid gap-5">
						{/* Credentials & Connection card */}
						<section className="inno-settings-card grid gap-3 rounded-2xl bg-[var(--inno-settings-card-bg)] p-4">
							{isCustom ? (
								<SettingsFieldTile label={t("settings.wizard.customName", "提供方名称")}>
									<Input
										size="sm"
										variant="bare"
										className="w-full text-sm"
										placeholder="my-gateway"
										value={conn.providerId}
										onChange={(e) => setConn({ ...conn, providerId: e.target.value })}
									/>
								</SettingsFieldTile>
							) : null}

							<SettingsFieldTile
								as="div"
								label={t("settings.form.apiKey")}
								action={
									preset.consoleUrl ? (
										<a className="inline-flex items-center gap-0.5 text-xs text-[var(--inno-accent)] hover:underline" href={preset.consoleUrl} target="_blank" rel="noreferrer">
											{t("settings.wizard.getApiKey", "获取 API Key")} <ExternalLink size={10} />
										</a>
									) : null
								}
							>
								<div className="flex items-center gap-2">
									<Input
										size="sm"
										variant="bare"
										className="min-w-0 flex-1 text-sm"
										type="password"
										autoComplete="off"
										aria-label={t("settings.form.apiKey")}
										placeholder={providers[providerKey] ? t("settings.form.apiKeyPreserved") ?? "" : "sk-..."}
										value={conn.apiKey}
										onChange={(e) => setConn({ ...conn, apiKey: e.target.value })}
									/>
									<Button size="xs" variant="secondary" shape="pill" disabled={probing || !conn.baseUrl.trim()} onClick={() => void handleProbe()}>
										{probing ? <Spinner size={12} /> : <RefreshCw size={12} />}
										{t("settings.wizard.testAndFetch", "测试连接")}
									</Button>
								</div>
							</SettingsFieldTile>

							{probeInfo ? (
								<div className={`flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium ${probeInfo.ok ? "bg-[var(--inno-success-bg)] text-[var(--inno-success)]" : "bg-[var(--inno-danger-bg)] text-[var(--inno-danger)]"}`}>
									{probeInfo.ok ? <Check size={12} /> : null}
									<span>{probeInfo.text}</span>
								</div>
							) : null}

							{/* Collapsible connection settings with smooth accordion animation */}
							<div className="relative pt-1 before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:h-px before:bg-[var(--inno-settings-divider)]">
								<button
									type="button"
									aria-expanded={showConnection}
									className="flex w-full items-center justify-between gap-2 rounded-xl px-1 py-1.5 text-left text-xs transition-colors hover:text-[var(--inno-text)]"
									onClick={() => setShowConnection((v) => !v)}
								>
									<span className="flex min-w-0 items-center gap-1.5 font-medium text-[var(--inno-text-muted)]">
										<ChevronDown size={13} className={`shrink-0 transition-transform duration-200 ${showConnection ? "rotate-180" : "-rotate-90"}`} />
										<span>{t("settings.wizard.connectionSettings", "连接设置")}</span>
										<span className="truncate font-mono font-normal text-[var(--inno-text-subtle)]">
											· {conn.baseUrl || t("settings.wizard.notSet", "未设置")}
										</span>
									</span>
								</button>

								<Collapsible open={showConnection} duration="modal">
									<div className="grid gap-3 pt-2">
										<SettingsFieldTile label={t("settings.form.baseUrl")}>
											<Input
												size="sm"
												variant="bare"
												className="w-full font-mono text-xs"
												type="url"
												placeholder="https://api.example.com/v1"
												value={conn.baseUrl}
												onChange={(e) => setConn({ ...conn, baseUrl: e.target.value })}
											/>
										</SettingsFieldTile>

										<div className="flex flex-wrap items-center justify-between gap-3 px-0.5">
											<span className="text-xs font-medium text-[var(--inno-text-muted)]">
												{t("settings.wizard.protocol", "接口协议")}
											</span>
											<SegmentedControl
												ariaLabel={t("settings.form.apiType", "API Type")}
												value={conn.api}
												onValueChange={(api) => setConn({ ...conn, api })}
												items={API_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
											/>
										</div>

										<div className="flex flex-wrap items-center gap-5 px-0.5 text-xs text-[var(--inno-text-muted)]">
											<label className="flex items-center gap-2"><Checkbox checked={conn.authHeader} onChange={(e) => setConn({ ...conn, authHeader: e.target.checked })} />{t("settings.form.authHeader")}</label>
											<label className="flex items-center gap-2"><Checkbox checked={conn.bypassProxy} onChange={(e) => setConn({ ...conn, bypassProxy: e.target.checked })} />{t("settings.form.bypassProxy")}</label>
										</div>
									</div>
								</Collapsible>
							</div>

							{preset.modelHint ? <p className="px-0.5 text-xs leading-relaxed text-[var(--inno-text-subtle)]">{preset.modelHint}</p> : null}
						</section>

						{/* Models selection section */}
						<section className="grid gap-2.5">
							<div className="flex flex-wrap items-center justify-between gap-3 px-0.5">
								<div className="flex items-center gap-2">
									<h3 className="text-sm font-semibold text-[var(--inno-text)]">
										{t("settings.wizard.models", "选择模型")}
									</h3>
									<span className={`rounded-full px-2 py-0.5 text-xs font-medium ${selected.size > 0 ? "bg-[var(--inno-accent-soft)] text-[var(--inno-accent)]" : "bg-[var(--inno-settings-card-bg)] text-[var(--inno-text-subtle)]"}`}>
										{t("settings.wizard.selectedCount", { count: selected.size, defaultValue: "已选 {{count}}" })}
									</span>
								</div>
								{candidates.length > 6 ? (
									<div className="flex h-8 w-52 items-center gap-2 rounded-full bg-[var(--inno-settings-card-bg)] px-3 transition-colors focus-within:bg-[var(--inno-settings-card-hover)]">
										<Search size={13} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
										<Input size="sm" variant="bare" className="min-w-0 flex-1 text-xs" placeholder={t("settings.wizard.filterModels", "筛选模型") ?? ""} value={modelQuery} onChange={(e) => setModelQuery(e.target.value)} />
									</div>
								) : null}
							</div>

							<div className="inno-settings-card grid gap-3 rounded-2xl bg-[var(--inno-settings-card-bg)] p-4">
								{candidates.length > 0 ? (
									<ul className="inno-stable-scroll grid max-h-[260px] gap-2 overflow-y-auto pr-0.5">
										{visibleCandidates.map((m) => {
											const added = !isEditMode && existingIds.has(m.id);
											const checked = selected.has(m.id);
											const rowAccentChipCls = checked ? checkedAccentChipCls : accentChipCls;
											const o = overrides[m.id];
											const ctx = Number(o?.contextWindow ?? m.contextWindow) || 0;
											const out = Number(o?.maxTokens ?? m.maxTokens) || 0;
											const modelIcon = vendorIconForModel(m.id);
											return (
												<li
													key={m.id}
													className={`rounded-xl transition-colors ${
														checked
															? "bg-[var(--inno-accent-soft)]"
															: "bg-[var(--inno-settings-control-bg)] shadow-[var(--inno-settings-control-shadow)]"
													} ${added ? "opacity-55" : ""}`}
												>
													<div className="flex items-center gap-3 px-3.5 py-2.5">
														<Checkbox checked={checked} disabled={added} onChange={() => toggle(m.id)} aria-label={m.name} />
														<button type="button" disabled={added} className="flex min-w-0 flex-1 items-center gap-2.5 text-left" onClick={() => toggle(m.id)}>
															{modelIcon ? (
																<span className="inline-flex h-5 w-5 shrink-0 items-center justify-center" aria-hidden="true">
																	<BrandIcon icon={modelIcon} size={18} />
																</span>
															) : null}
															<span className="min-w-0 flex-1">
																<span className="flex flex-wrap items-center gap-1.5">
																	<span className="truncate text-sm font-medium text-[var(--inno-text)]">{displayName(m, candidates)}</span>
																	{m.recommended ? <span className={rowAccentChipCls}>{t("settings.wizard.recommended", "推荐")}</span> : null}
																	{added ? <span className={chipCls}>{t("settings.wizard.added", "已添加")}</span> : null}
																</span>
																<span className="mt-0.5 flex flex-wrap items-center gap-1.5">
																	<code className="truncate text-xs text-[var(--inno-text-subtle)]">{m.id}</code>
																</span>
															</span>
														</button>
														<div className="hidden shrink-0 flex-wrap items-center justify-end gap-1.5 sm:flex">
															<span className="text-xs tabular-nums text-[var(--inno-text-subtle)]">
																{formatTokens(ctx)} · {formatTokens(out)}
															</span>
															{m.reasoning ? <span className={rowAccentChipCls}>{t("settings.form.reasoning")}</span> : null}
															{m.supportsImages ? <span className={rowAccentChipCls}>{t("settings.wizard.vision", "视觉")}</span> : null}
														</div>
														{!added ? (
															<IconButton
																size="xs"
																shape="pill"
																aria-label={t("settings.wizard.adjust", "调整参数")}
																title={t("settings.wizard.adjust", "调整参数")}
																onClick={() => setAdjusting(adjusting === m.id ? null : m.id)}
															>
																<SlidersHorizontal size={13} />
															</IconButton>
														) : null}
													</div>
													{adjusting === m.id ? (
														<div className="relative grid grid-cols-2 gap-2.5 px-3.5 py-3 before:pointer-events-none before:absolute before:inset-x-3.5 before:top-0 before:h-px before:bg-[var(--inno-settings-divider)]">
															<SettingsFieldTile label={t("settings.form.contextWindow")}>
																<Input size="sm" variant="bare" className="w-full text-xs tabular-nums" inputMode="numeric" value={o?.contextWindow ?? String(m.contextWindow)} onChange={(e) => setOverride(m.id, { contextWindow: e.target.value }, m)} />
															</SettingsFieldTile>
															<SettingsFieldTile label={t("settings.form.maxTokens")}>
																<Input size="sm" variant="bare" className="w-full text-xs tabular-nums" inputMode="numeric" value={o?.maxTokens ?? String(m.maxTokens)} onChange={(e) => setOverride(m.id, { maxTokens: e.target.value }, m)} />
															</SettingsFieldTile>
														</div>
													) : null}
												</li>
											);
										})}
										{visibleCandidates.length === 0 ? <li className="py-5 text-center text-xs text-[var(--inno-text-subtle)]">{t("settings.wizard.noMatchingModels", "没有匹配的模型")}</li> : null}
									</ul>
								) : (
									<div className="py-5 text-center text-xs leading-relaxed text-[var(--inno-text-subtle)]">
										{t("settings.wizard.noCatalog", "该提供方没有内置预置，请测试连接拉取模型，或手动输入模型 ID")}
									</div>
								)}

								{/* Manual model ID bar */}
								<div className="flex items-center gap-2 rounded-xl bg-[var(--inno-settings-control-bg)] py-1.5 pl-3.5 pr-1.5 shadow-[var(--inno-settings-control-shadow)]">
									<Input
										size="sm"
										variant="bare"
										className="min-w-0 flex-1 text-xs"
										placeholder={t("settings.wizard.manualPlaceholder", "手动添加模型 ID，回车确认") ?? ""}
										value={manualId}
										onChange={(e) => setManualId(e.target.value)}
										onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addManual(); } }}
									/>
									<Button size="xs" variant="secondary" shape="pill" disabled={!manualId.trim()} onClick={addManual}>
										<Plus size={12} />{t("settings.wizard.add", "添加")}
									</Button>
								</div>
							</div>
						</section>
					</div>
				</div>
			)}

			{/* Footer */}
			{preset && conn ? (
				<div className="flex shrink-0 items-center justify-between gap-3 border-t border-[var(--inno-settings-divider)] px-6 py-3.5">
					<label className="flex items-center gap-2 text-xs text-[var(--inno-text-muted)]">
						<Checkbox checked={makeDefault} onChange={(e) => setMakeDefault(e.target.checked)} />
						{t("settings.form.makeDefault")}
					</label>
					<div className="flex min-w-0 items-center gap-2.5">
						{formError ? <span className="truncate text-xs text-[var(--inno-danger)]" title={formError}>{formError}</span> : null}
						<Button size="sm" variant="secondary" shape="pill" disabled={saving} onClick={onClose}>{t("common.cancel", "Cancel")}</Button>
						<Button size="sm" variant="primary" shape="pill" disabled={saving || selected.size === 0} onClick={() => void handleSave()}>
							{saving
								? t("settings.savingProvider")
								: isEditMode
									? t("common.save", "保存更改")
									: t("settings.wizard.saveCount", { count: selected.size, defaultValue: "添加 {{count}} 个模型" })}
						</Button>
					</div>
				</div>
			) : null}
		</Dialog>
	);
}

/** Primary "add model" button that opens the guided dialog. */
export function AddProviderWizard({ providers }: { providers: Record<string, InnoProviderSettings> }) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	return (
		<>
			<Button size="sm" variant="primary" shape="pill" onClick={() => setOpen(true)}>
				<Plus size={13} />{t("settings.wizard.title", "添加模型")}
			</Button>
			{open ? <AddModelDialog providers={providers} onClose={() => setOpen(false)} /> : null}
		</>
	);
}

/** Dialog for editing an existing provider's settings and model selection. */
export function EditProviderDialog({
	providerId,
	providers,
	onClose,
}: {
	providerId: string;
	providers: Record<string, InnoProviderSettings>;
	onClose: () => void;
}) {
	return <AddModelDialog providers={providers} editProviderId={providerId} onClose={onClose} />;
}
