import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Plus } from "lucide-react";
import { useSettingsStore } from "../../stores/settings-store.js";
import { probeProviderModels } from "../../api/settings.js";
import type { InnoProviderModel as ProviderModel, InnoProviderSettings } from "../../types/settings.js";
import {
	Button,
	Dialog,
} from "../ui/index.js";
import { formatHeadersLines, parseHeadersLines } from "./ProviderHeadersField.js";
import {
	API_PROTOCOL_OPTIONS,
	ConnectionSettingsPanel,
	type ConnectionDraft,
} from "./ConnectionSettingsPanel.js";
import { ModelParamPanel } from "./ModelParamPanel.js";
import {
	ProviderCredentialsSection,
	ProviderFlowBreadcrumb,
	ProviderFlowHeader,
	ProviderModelsSection,
	ProviderPickerStep,
	ProviderSetupFooter,
	candidateDisplayName,
	type CandidateModel,
} from "./ProviderWizardViews.js";
import { isValidHttpUrl, validateModelLimits } from "./shared.js";
import { PROVIDER_PRESETS, findPreset, presetDisplayName, type ProviderPreset } from "./provider-presets.js";
import { BrandIcon } from "./BrandIcon.js";
import { vendorIconForModel } from "./vendor-icons.js";
import { catalogForProvider, findCatalogModel, type CatalogModel } from "./model-catalog.js";
import { inferModelMetadata } from "./model-metadata.js";

const KEEP_DEFAULT_VALUE = "__keep__";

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
	const glyph = preset?.glyph ?? (providerId.trim().charAt(0).toUpperCase() || "?");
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

function connectionFromPreset(preset: ProviderPreset): ConnectionDraft {
	return {
		providerId: preset.id === "custom" ? "" : preset.id,
		baseUrl: preset.baseUrl,
		apiKey: "",
		api: preset.api,
		authHeader: false,
		bypassProxy: false,
		headersText: "",
		headersDirty: false,
	};
}

function catalogToCandidate(m: CatalogModel): CandidateModel {
	return { ...m, key: m.id };
}

/**
 * Add/edit provider flow rendered either in-place inside SettingsOverlay (embedded=true)
 * or inside a standalone Dialog wrapper (embedded=false).
 */
export function ProviderFlowView({
	providers,
	editProviderId,
	defaultProvider,
	defaultModel,
	embedded = false,
	footerHost,
	onClose,
	onSaved,
}: {
	providers: Record<string, InnoProviderSettings>;
	editProviderId?: string;
	defaultProvider?: string;
	defaultModel?: string;
	embedded?: boolean;
	footerHost?: HTMLElement | null;
	onClose: () => void;
	onSaved?: (mode: "add" | "edit") => void;
}) {
	const { t, i18n } = useTranslation();
	const isEditMode = Boolean(editProviderId && providers[editProviderId]);
	const initialProvider = editProviderId ? providers[editProviderId] : undefined;
	const initialPreset = useMemo<ProviderPreset | null>(() => {
		if (!isEditMode || !editProviderId) return null;
		return findPreset(editProviderId, initialProvider?.baseUrl) ?? PROVIDER_PRESETS.find((p) => p.id === "custom") ?? null;
	}, [isEditMode, editProviderId, initialProvider?.baseUrl]);

	const initialConn = useMemo<ConnectionDraft | null>(() => {
		if (!isEditMode || !editProviderId || !initialProvider) return null;
		return {
			providerId: editProviderId,
			baseUrl: initialProvider.baseUrl ?? "",
			apiKey: "",
			api: initialProvider.api ?? "openai-completions",
			authHeader: initialProvider.authHeader === true,
			bypassProxy: initialProvider.bypassProxy === true,
			headersText: formatHeadersLines(initialProvider.headers),
			headersDirty: false,
		};
	}, [isEditMode, editProviderId, initialProvider]);

	const [preset, setPreset] = useState<ProviderPreset | null>(initialPreset);
	const [fromPicker, setFromPicker] = useState(false);
	const [conn, setConn] = useState<ConnectionDraft | null>(initialConn);
	const [connModified, setConnModified] = useState(false);
	const [revealKey, setRevealKey] = useState(false);
	const [pickQuery, setPickQuery] = useState("");
	const [modelQuery, setModelQuery] = useState("");
	const [selected, setSelected] = useState<Set<string>>(() =>
		isEditMode && initialProvider ? new Set(initialProvider.models.map((m) => m.id)) : new Set(),
	);
	const [extra, setExtra] = useState<CandidateModel[]>(() => {
		if (!isEditMode || !initialProvider) return [];
		return initialProvider.models.map((m) => ({
			key: m.id,
			id: m.id,
			name: m.name || m.id,
			contextWindow: m.contextWindow,
			maxTokens: m.maxTokens,
			reasoning: m.reasoning,
			thinkingLevel: m.thinkingLevel,
			chatThinkingLevel: m.chatThinkingLevel,
			supportsImages: m.input.includes("image"),
		}));
	});
	const [editedModels, setEditedModels] = useState<Record<string, CandidateModel>>({});
	const [subView, setSubView] = useState<null | { type: "connection"; returnToPicker?: boolean } | { type: "model"; key: string }>(null);
	const [manualId, setManualId] = useState("");
	const [probing, setProbing] = useState(false);
	const [probeInfo, setProbeInfo] = useState<{ ok: boolean; text: string } | null>(null);
	const [formError, setFormError] = useState<string | null>(null);
	const [saving, setSaving] = useState(false);
	const [defaultChoice, setDefaultChoice] = useState<string>(KEEP_DEFAULT_VALUE);
	const probeGenRef = useRef(0);
	const probeAbortRef = useRef<AbortController | null>(null);
	const manualIdsRef = useRef<Set<string>>(new Set());
	const rootRef = useRef<HTMLDivElement>(null);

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

	const activePresetId = preset?.id ?? "pick";
	const activeSubViewKey = subView?.type === "model" ? `model:${subView.key}` : (subView?.type ?? "setup");
	useEffect(() => {
		if (!embedded) return;
		if (activePresetId && activeSubViewKey) {
			rootRef.current?.closest(".inno-centered-scroll")?.scrollTo({ top: 0 });
		}
	}, [embedded, activePresetId, activeSubViewKey]);

	// Capture Escape so nested views pop one level instead of closing SettingsOverlay or the Dialog.
	useEffect(() => {
		if (!embedded && !subView) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			if (document.querySelector('[role="menu"][data-state="open"], [role="listbox"][data-state="open"]')) return;
			event.preventDefault();
			event.stopPropagation();
			if (subView && !(subView.type === "connection" && subView.returnToPicker)) {
				setSubView(null);
			} else if (preset && fromPicker && !isEditMode) {
				cancelProbe();
				manualIdsRef.current.clear();
				setPreset(null);
				setFromPicker(false);
				setConn(null);
				setConnModified(false);
				setSubView(null);
				setFormError(null);
			} else if (embedded && !saving) {
				onClose();
			}
		};
		window.addEventListener("keydown", onKeyDown, true);
		return () => window.removeEventListener("keydown", onKeyDown, true);
	}, [embedded, subView, preset, fromPicker, isEditMode, saving, onClose]);

	const providerKey = (isEditMode ? editProviderId : conn?.providerId.trim()) ?? "";
	const existingModels = providers[providerKey]?.models ?? [];
	const existingById = useMemo(() => new Map(existingModels.map((m) => [m.id, m])), [existingModels]);
	const existingIds = useMemo(() => new Set(existingModels.map((m) => m.id)), [existingModels]);
	const catalog = useMemo(() => (preset ? catalogForProvider(preset.id) : []), [preset]);

	const candidates = useMemo<CandidateModel[]>(() => {
		const applyEdit = (candidate: CandidateModel) => editedModels[candidate.key] ?? candidate;
		if (isEditMode) {
			const list: CandidateModel[] = [];
			const seen = new Set<string>();
			for (const m of extra) {
				if (seen.has(m.key)) continue;
				seen.add(m.key);
				list.push(applyEdit(m));
			}
			for (const m of catalog) {
				if (seen.has(m.id)) continue;
				seen.add(m.id);
				list.push(applyEdit(catalogToCandidate(m)));
			}
			return list;
		}
		const known = new Set(catalog.map((m) => m.id));
		return [
			...catalog.map((m) => applyEdit(catalogToCandidate(m))),
			...extra.filter((m) => !known.has(m.key)).map(applyEdit),
		];
	}, [catalog, extra, editedModels, isEditMode]);

	const visibleCandidates = useMemo(() => {
		const q = modelQuery.trim().toLowerCase();
		if (!q) return candidates;
		return candidates.filter((m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q));
	}, [candidates, modelQuery]);

	const selectedCandidates = useMemo(
		() => candidates.filter((m) => selected.has(m.key)),
		[candidates, selected],
	);

	// Detect if editing the provider that owns the active default model and unchecking it.
	const defaultWillBeCleared = Boolean(
		isEditMode
		&& editProviderId
		&& defaultProvider === editProviderId
		&& defaultModel
		&& defaultChoice === KEEP_DEFAULT_VALUE
		&& !selectedCandidates.some((m) => m.id === defaultModel),
	);

	const protocolLabel = API_PROTOCOL_OPTIONS.find((opt) => opt.value === conn?.api)?.label ?? conn?.api ?? "OpenAI Chat";

	function selectPreset(p: ProviderPreset) {
		cancelProbe();
		manualIdsRef.current.clear();
		const known = catalogForProvider(p.id);
		const existing = new Set((providers[p.id]?.models ?? []).map((m) => m.id));
		setPreset(p);
		setFromPicker(true);
		setConn(connectionFromPreset(p));
		setConnModified(false);
		setRevealKey(false);
		setSelected(new Set(known.filter((m) => m.recommended && !existing.has(m.id)).map((m) => m.id)));
		setExtra([]);
		setEditedModels({});
		setSubView(p.id === "custom" ? { type: "connection", returnToPicker: true } : null);
		setModelQuery("");
		setManualId("");
		setProbeInfo(null);
		setFormError(null);
		setDefaultChoice(KEEP_DEFAULT_VALUE);
	}

	function back() {
		cancelProbe();
		manualIdsRef.current.clear();
		setPreset(null);
		setFromPicker(false);
		setConn(null);
		setConnModified(false);
		setSubView(null);
		setFormError(null);
	}

	function toggle(key: string) {
		setSelected((prev) => {
			const next = new Set(prev);
			if (next.has(key)) {
				next.delete(key);
				if (defaultChoice === key) setDefaultChoice(KEEP_DEFAULT_VALUE);
			} else {
				next.add(key);
			}
			return next;
		});
		setFormError(null);
	}

	function addManual() {
		const id = manualId.trim();
		if (!id || !preset) return;
		manualIdsRef.current.add(id);
		const existing = candidates.find((m) => m.id === id || m.key === id);
		if (existing) {
			setSelected((prev) => new Set(prev).add(existing.key));
			setManualId("");
			setSubView({ type: "model", key: existing.key });
			return;
		}
		const meta = inferModelMetadata(id, preset.id);
		const candidate: CandidateModel = {
			key: id,
			id,
			name: meta.recommendedName ?? id,
			contextWindow: meta.contextWindow,
			maxTokens: meta.maxTokens,
			reasoning: meta.reasoning,
			supportsImages: meta.supportsImages,
		};
		setExtra((prev) => [candidate, ...prev]);
		setSelected((prev) => new Set(prev).add(candidate.key));
		setManualId("");
		setSubView({ type: "model", key: candidate.key });
	}

	/** Doubles as a connection test: success proves the key and endpoint work. */
	async function handleProbe() {
		if (!conn || !preset) return;
		if (!conn.baseUrl.trim() || !isValidHttpUrl(conn.baseUrl)) {
			setFormError(t("settings.errors.baseUrlInvalid", "请填写包含 http:// 或 https:// 的完整 Base URL"));
			setSubView({ type: "connection" });
			return;
		}
		cancelProbe();
		const gen = probeGenRef.current;
		const controller = new AbortController();
		probeAbortRef.current = controller;
		const targetPresetId = preset.id;
		setProbing(true);
		setProbeInfo(null);
		setFormError(null);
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
				const prevMap = new Map(prev.map((m) => [m.key, m]));
				const probed = ids.map((id) => {
					const stored = prevMap.get(id);
					if (stored) return stored;
					const meta = inferModelMetadata(id, targetPresetId);
					return { key: id, id, name: meta.recommendedName ?? id, ...meta };
				});
				const probedIds = new Set(ids);
				if (isEditMode) {
					return [...prev.filter((m) => !probedIds.has(m.key)), ...probed];
				}
				const keptManual = prev.filter((m) => !probedIds.has(m.key) && manualIdsRef.current.has(m.key));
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
		if (!providerId) {
			setFormError(t("settings.errors.providerRequired", "请填写提供方名称"));
			setSubView({ type: "connection" });
			return;
		}
		if (!conn.baseUrl.trim() || !isValidHttpUrl(conn.baseUrl)) {
			setFormError(t("settings.errors.baseUrlInvalid", "请填写包含 http:// 或 https:// 的完整 Base URL"));
			setSubView({ type: "connection" });
			return;
		}
		let headersToSend: Record<string, string> | undefined;
		if (conn.headersDirty) {
			const parsed = parseHeadersLines(conn.headersText);
			if (parsed.invalidLine) {
				setFormError(t("settings.errors.invalidHeaderLine", { line: parsed.invalidLine }));
				setSubView({ type: "connection" });
				return;
			}
			headersToSend = parsed.headers;
		}
		if (selectedCandidates.length === 0) {
			setFormError(t("settings.wizard.pickAtLeastOne", "请至少选择一个模型"));
			return;
		}
		if (new Set(selectedCandidates.map((m) => m.id.trim())).size !== selectedCandidates.length) {
			setFormError(t("settings.errors.duplicateModelId", "该提供方下已存在同名模型 ID"));
			return;
		}
		const built: ProviderModel[] = [];
		for (const m of selectedCandidates) {
			const prevModel = existingById.get(m.key);
			const limitErr = validateModelLimits(String(m.contextWindow), String(m.maxTokens));
			if (limitErr === "invalid") {
				setFormError(t("settings.errors.tokensInvalid", "Token 数值必须为正整数"));
				setSubView({ type: "model", key: m.key });
				return;
			}
			if (limitErr === "exceeds") {
				setFormError(t("settings.errors.maxTokensExceedsContext", "最大输出不能超出上下文窗口"));
				setSubView({ type: "model", key: m.key });
				return;
			}
			built.push({
				id: m.id.trim(),
				name: m.name.trim() || candidateDisplayName(m, candidates),
				reasoning: m.reasoning,
				...(m.reasoning && (m.thinkingLevel ?? prevModel?.thinkingLevel)
					? { thinkingLevel: m.thinkingLevel ?? prevModel?.thinkingLevel }
					: {}),
				...(m.reasoning && (m.chatThinkingLevel ?? prevModel?.chatThinkingLevel)
					? { chatThinkingLevel: m.chatThinkingLevel ?? prevModel?.chatThinkingLevel }
					: {}),
				input: m.supportsImages ? ["text", "image"] : ["text"],
				contextWindow: Math.trunc(m.contextWindow),
				maxTokens: Math.trunc(m.maxTokens),
			});
		}

		// When the user picked a default model from the footer Select, put it first
		// because the backend upsertProvider sets defaultModel = models[0].id.
		const chosenDefault = defaultChoice !== KEEP_DEFAULT_VALUE
			? selectedCandidates.find((m) => m.key === defaultChoice)
			: undefined;
		const orderedBuilt = chosenDefault
			? [
				...built.filter((m) => m.id === chosenDefault.id.trim()),
				...built.filter((m) => m.id !== chosenDefault.id.trim()),
			]
			: built;

		setSaving(true);
		setFormError(null);
		try {
			const ids = new Set(orderedBuilt.map((m) => m.id));
			const models = isEditMode
				? orderedBuilt
				: [...orderedBuilt, ...existingModels.filter((m) => !ids.has(m.id))];
			await useSettingsStore.getState().saveProvider({
				providerId,
				...(isEditMode && editProviderId && editProviderId !== providerId ? { previousProviderId: editProviderId } : {}),
				baseUrl: conn.baseUrl.trim(),
				apiKey: conn.apiKey,
				api: conn.api,
				authHeader: conn.authHeader,
				bypassProxy: conn.bypassProxy,
				...(headersToSend !== undefined ? { headers: headersToSend } : {}),
				models,
				makeDefault: Boolean(chosenDefault),
				preserveApiKey: true,
			});
			if (onSaved) onSaved(isEditMode ? "edit" : "add");
			else onClose();
		} catch (err) {
			setFormError(err instanceof Error ? err.message : t("common.saveFailed", "保存失败"));
		} finally {
			setSaving(false);
		}
	}

	const pickList = PROVIDER_PRESETS.filter((p) => {
		const q = pickQuery.trim().toLowerCase();
		if (!q) return true;
		const catalogMatch = catalogForProvider(p.id).some(
			(m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q),
		);
		return (
			p.name.toLowerCase().includes(q)
			|| (p.nameEn?.toLowerCase().includes(q) ?? false)
			|| p.description.toLowerCase().includes(q)
			|| p.id.toLowerCase().includes(q)
			|| catalogMatch
		);
	});

	const isCustom = preset?.id === "custom";
	const activeModelCandidate = subView?.type === "model"
		? candidates.find((m) => m.key === subView.key) ?? null
		: null;
	const customPreset = PROVIDER_PRESETS.find((p) => p.id === "custom") ?? null;
	const presetTitle = preset ? presetDisplayName(preset, i18n.language) : "";
	const headingTitle = isEditMode
		? (embedded ? (isCustom ? (conn?.providerId || editProviderId || "") : presetTitle) : t("settings.editProvider", "编辑提供方"))
		: preset
			? presetTitle
			: t("settings.wizard.title", "添加模型");
	const headingSubtitle = isEditMode
		? (isCustom ? (conn?.baseUrl || editProviderId) : (preset ? presetTitle : undefined))
		: preset
			? (isCustom ? t("settings.wizard.customHint", "接入任意 OpenAI / Anthropic 兼容端点") : preset.description)
			: t("settings.wizard.pickHint", "选择提供方，已知模型的上下文等参数会自动预置");
	const backLabel = isEditMode
		? (embedded ? t("settings.modelsUi.manageProvider", "管理提供方") : t("settings.editProvider", "编辑提供方"))
		: presetTitle;

	const bodyNode = !preset || !conn ? (
		<ProviderPickerStep
			pickList={pickList}
			providers={providers}
			pickQuery={pickQuery}
			embedded={embedded}
			onQueryChange={setPickQuery}
			onSelect={selectPreset}
			onSelectCustom={embedded && customPreset ? () => selectPreset(customPreset) : undefined}
			renderIcon={(presetId) => <ProviderIcon providerId={presetId} size={24} />}
		/>
	) : subView?.type === "connection" ? (
		<ConnectionSettingsPanel
			initial={conn}
			providerName={isCustom ? t("settings.wizard.custom", "自定义") : presetTitle}
			backLabel={subView.returnToPicker ? t("settings.modelsUi.pickProvider", "选择提供方") : backLabel}
			icon={<ProviderIcon providerId={preset.id} baseUrl={conn.baseUrl} size={22} />}
			canReset={!isCustom}
			padded={!embedded}
			footerHost={embedded ? footerHost : undefined}
			applyHint={subView.returnToPicker ? t("settings.modelsUi.applyCustomConnectionHint", "应用后继续配置密钥与模型") : undefined}
			onReset={isCustom ? undefined : () => ({
				baseUrl: preset.baseUrl,
				api: preset.api,
				authHeader: false,
				bypassProxy: false,
				headersText: "",
			})}
			onCancel={subView.returnToPicker ? back : () => setSubView(null)}
			onApply={(next) => {
				const duplicateProvider = next.providerId !== editProviderId && Object.hasOwn(providers, next.providerId);
				if (isEditMode && duplicateProvider) {
					return t("settings.errors.duplicateProviderId", "提供方 ID 已存在，请换一个名称");
				}
				setConn({ ...conn, ...next });
				setConnModified(true);
				cancelProbe();
				setProbeInfo(null);
				setFormError(null);
				setSubView(null);
				return null;
			}}
		/>
	) : activeModelCandidate ? (
		<ModelParamPanel
			mode="candidate"
			padded={!embedded}
			footerHost={embedded ? footerHost : undefined}
			alreadySelected={selected.has(activeModelCandidate.key)}
			initial={{
				id: activeModelCandidate.id,
				name: activeModelCandidate.name,
				contextWindow: String(activeModelCandidate.contextWindow),
				maxTokens: String(activeModelCandidate.maxTokens),
				reasoning: activeModelCandidate.reasoning,
				supportsImages: activeModelCandidate.supportsImages,
				thinkingLevel: activeModelCandidate.thinkingLevel,
			}}
			providerLabel={conn.providerId || presetTitle}
			backLabel={backLabel}
			icon={
				vendorIconForModel(activeModelCandidate.id) ? (
					<BrandIcon icon={vendorIconForModel(activeModelCandidate.id)!} size={22} />
				) : (
					<ProviderIcon providerId={preset.id} baseUrl={conn.baseUrl} size={22} />
				)
			}
			presetReset={(() => {
				const known = findCatalogModel(activeModelCandidate.id, preset.id);
				if (!known) return undefined;
				return {
					name: known.name,
					contextWindow: String(known.contextWindow),
					maxTokens: String(known.maxTokens),
					reasoning: known.reasoning,
					supportsImages: known.supportsImages,
				};
			})()}
			duplicateCheck={(nextId) =>
				candidates.some((m) => m.key !== activeModelCandidate.key && m.id.trim() === nextId)
			}
			onCancel={() => setSubView(null)}
			onSubmit={(draft) => {
				const nextCandidate: CandidateModel = {
					...activeModelCandidate,
					id: draft.id,
					name: draft.name,
					contextWindow: Math.trunc(Number(draft.contextWindow)),
					maxTokens: Math.trunc(Number(draft.maxTokens)),
					reasoning: draft.reasoning,
					supportsImages: draft.supportsImages,
					thinkingLevel: draft.reasoning ? draft.thinkingLevel : undefined,
				};
				setEditedModels((prev) => ({ ...prev, [activeModelCandidate.key]: nextCandidate }));
				setSelected((prev) => new Set(prev).add(activeModelCandidate.key));
				setFormError(null);
				setSubView(null);
				return null;
			}}
		/>
	) : (
		<>
			<div className={embedded ? "pb-6" : "inno-stable-scroll min-h-0 flex-1 overflow-y-auto px-6 py-5"}>
				<div className="grid gap-5">
					<ProviderCredentialsSection
						consoleUrl={preset.consoleUrl}
						hasStoredProvider={Boolean(providers[providerKey])}
						apiKey={conn.apiKey}
						baseUrl={conn.baseUrl}
						protocolLabel={protocolLabel}
						connModified={connModified}
						revealKey={revealKey}
						probing={probing}
						probeInfo={probeInfo}
						onApiKeyChange={(apiKey) => {
							cancelProbe();
							setProbeInfo(null);
							setConn({ ...conn, apiKey });
						}}
						onToggleReveal={() => setRevealKey((v) => !v)}
						onProbe={() => void handleProbe()}
						onOpenConnection={() => setSubView({ type: "connection" })}
					/>

					<ProviderModelsSection
						candidates={candidates}
						visibleCandidates={visibleCandidates}
						existingIds={existingIds}
						selected={selected}
						isEditMode={isEditMode}
						modelQuery={modelQuery}
						manualId={manualId}
						modelHint={preset.modelHint}
						onModelQueryChange={setModelQuery}
						onManualIdChange={setManualId}
						onAddManual={addManual}
						onToggle={toggle}
						onAdjust={(key) => setSubView({ type: "model", key })}
					/>
				</div>
			</div>

			<ProviderSetupFooter
				embedded={embedded}
				footerHost={embedded ? footerHost : undefined}
				formError={formError}
				defaultWillBeCleared={defaultWillBeCleared}
				defaultChoice={defaultChoice}
				keepDefaultValue={KEEP_DEFAULT_VALUE}
				selectedCandidates={selectedCandidates}
				selectedCount={selected.size}
				saving={saving}
				isEditMode={isEditMode}
				onDefaultChoiceChange={setDefaultChoice}
				onCancel={embedded && fromPicker && !isEditMode ? back : onClose}
				onSave={() => void handleSave()}
			/>
		</>
	);

	if (embedded) {
		return (
			<div ref={rootRef} className="grid gap-5">
				{!subView ? (
					<ProviderFlowBreadcrumb
						rootLabel={t("settings.tabs.models", "模型")}
						middleLabel={preset && !isEditMode ? t("settings.wizard.title", "添加模型") : undefined}
						currentLabel={
							isEditMode
								? t("settings.modelsUi.manageProvider", "管理提供方")
								: preset
									? presetTitle
									: t("settings.wizard.title", "添加模型")
						}
						onRootClick={() => { if (!saving) onClose(); }}
						onMiddleClick={preset && !isEditMode ? back : undefined}
					/>
				) : null}

				{preset && conn && !subView ? (
					<ProviderFlowHeader
						embedded
						icon={<ProviderIcon providerId={preset.id} baseUrl={conn.baseUrl} size={22} />}
						title={headingTitle}
						subtitle={headingSubtitle}
						docsUrl={preset.docsUrl}
					/>
				) : null}

				{bodyNode}
			</div>
		);
	}

	return (
		// Global <Dialog> renders Radix DialogPrimitive.Content (`data-state="open"`),
		// not a native `<dialog open>`, so the container must use `flex` directly
		// instead of `open:flex` for inner `min-h-0 flex-1 overflow-y-auto` panes to scroll.
		<Dialog
			label={t("settings.wizard.title", "添加模型")}
			className="inno-confirm-dialog inno-settings-dialog flex w-[min(740px,92vw)] max-h-[min(86vh,100%)] flex-col overflow-hidden rounded-2xl border border-[var(--inno-settings-divider)] bg-[var(--inno-settings-bg)] p-0 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)]"
			onClose={() => { if (!saving) onClose(); }}
		>
			<ProviderFlowHeader
				showBack={Boolean(preset && !isEditMode && !subView)}
				icon={preset && !(isEditMode && isCustom) ? <ProviderIcon providerId={preset.id} size={22} /> : undefined}
				title={headingTitle}
				subtitle={headingSubtitle}
				docsUrl={preset?.docsUrl}
				onBack={back}
				onClose={onClose}
			/>
			{bodyNode}
		</Dialog>
	);
}

/** Primary "add model" button that opens the guided dialog. */
export function AddProviderWizard({
	providers,
	defaultProvider,
	defaultModel,
}: {
	providers: Record<string, InnoProviderSettings>;
	defaultProvider?: string;
	defaultModel?: string;
}) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	return (
		<>
			<Button size="sm" variant="primary" shape="pill" onClick={() => setOpen(true)}>
				<Plus size={13} />{t("settings.wizard.title", "添加模型")}
			</Button>
			{open ? (
				<ProviderFlowView
					providers={providers}
					defaultProvider={defaultProvider}
					defaultModel={defaultModel}
					onClose={() => setOpen(false)}
				/>
			) : null}
		</>
	);
}

/** Dialog for editing an existing provider's settings and model selection. */
export function EditProviderDialog({
	providerId,
	providers,
	defaultProvider,
	defaultModel,
	onClose,
}: {
	providerId: string;
	providers: Record<string, InnoProviderSettings>;
	defaultProvider?: string;
	defaultModel?: string;
	onClose: () => void;
}) {
	return (
		<ProviderFlowView
			providers={providers}
			editProviderId={providerId}
			defaultProvider={defaultProvider}
			defaultModel={defaultModel}
			onClose={onClose}
		/>
	);
}
