import { SettingsSubpageFooter, SettingsSubpageNavigation } from "./primitives.js";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Brain, ChevronRight, CircleCheck, ExternalLink, Eye, EyeOff, Image as ImageIcon, KeyRound, Network, Plug, Plus, Search, SlidersHorizontal, X } from "lucide-react";
import type { InnoProviderSettings, InnoThinkingLevel } from "../../types/settings.js";
import { Button, Checkbox, IconButton, Input, Select, SelectContent, SelectOption, SelectTrigger, SelectValue, Spinner } from "../ui/index.js";
import { BrandIcon } from "./BrandIcon.js";
import { catalogForProvider, type CatalogModel } from "./model-catalog.js";
import { findPreset, presetDisplayName, type ProviderPreset } from "./provider-presets.js";
import { formatTokens } from "./shared.js";
import { vendorIconForModel } from "./vendor-icons.js";

export interface CandidateModel extends CatalogModel {
	/** Original provider model ID before any in-dialog rename. */
	key: string;
	thinkingLevel?: InnoThinkingLevel;
	chatThinkingLevel?: InnoThinkingLevel;
}

const chipCls = "rounded-md bg-[var(--inno-settings-card-bg)] px-1.5 py-0.5 text-[length:var(--inno-font-size-micro)] font-medium text-[var(--inno-text-subtle)]";
const recommendChipCls = "rounded-md bg-[var(--inno-accent-soft)] px-1.5 py-0.5 text-[length:var(--inno-font-size-micro)] font-medium text-[var(--inno-accent)]";

/** Same display name can repeat across dated versions (e.g. Seed 2.1 Pro); disambiguate with the id. */
export function candidateDisplayName(model: CatalogModel, pool: CatalogModel[]): string {
	const dup = pool.some((m) => m.id !== model.id && m.name === model.name);
	return dup ? `${model.name} (${model.id})` : model.name;
}

export function ProviderPickerStep({
	pickList,
	providers,
	pickQuery,
	embedded = false,
	onQueryChange,
	onSelect,
	onSelectCustom,
	renderIcon,
}: {
	pickList: ProviderPreset[];
	providers: Record<string, InnoProviderSettings>;
	pickQuery: string;
	/** True when rendered in-place inside SettingsOverlay instead of inside a standalone Dialog. */
	embedded?: boolean;
	onQueryChange: (value: string) => void;
	onSelect: (preset: ProviderPreset) => void;
	onSelectCustom?: () => void;
	renderIcon: (presetId: string) => React.ReactNode;
}) {
	const { t, i18n } = useTranslation();
	const gridList = embedded && onSelectCustom ? pickList.filter((p) => p.id !== "custom") : pickList;
	return (
		<div className={embedded ? "@container/picker grid grid-cols-1 gap-4 pb-4" : "@container/picker flex min-h-0 flex-1 flex-col"}>
			{embedded ? (
				<div className="flex flex-wrap items-center justify-between gap-3">
					<h3 className="text-lg font-semibold tracking-tight text-[var(--inno-text)]">
						{t("settings.modelsUi.pickProvider", "选择提供方")}
					</h3>
					{onSelectCustom ? (
						<Button type="button" variant="secondary" size="xs" shape="pill" onClick={onSelectCustom}>
							<Plus size={13} />
							<span>{t("settings.modelsUi.customConnect", "自定义接入")}</span>
						</Button>
					) : null}
				</div>
			) : null}

			<div className={embedded ? "" : "shrink-0 px-6 pb-3.5 pt-4"}>
				<div className="flex h-10 items-center gap-2.5 rounded-xl border border-inno-border bg-inno-settings-bg px-3.5 transition-colors focus-within:border-inno-border-strong">
					<Search size={15} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
					<Input
						size="sm"
						variant="bare"
						data-autofocus
						className="min-w-0 flex-1 text-sm"
						placeholder={t("settings.wizard.searchProvider", "搜索提供方或模型…") ?? ""}
						value={pickQuery}
						onChange={(e) => onQueryChange(e.target.value)}
					/>
					{pickQuery ? (
						<IconButton
							size="compact"
							variant="ghost"
							shape="pill"
							aria-label={t("common.clear", "清空")}
							onClick={() => onQueryChange("")}
							className="h-5 w-5 shrink-0"
						>
							<X size={12} />
						</IconButton>
					) : null}
				</div>
			</div>

			<div className={embedded ? "" : "inno-stable-scroll inno-scroll-bottom-fade min-h-0 flex-1 overflow-y-auto px-6 pb-7 pt-0.5"}>
				<div className="grid grid-cols-1 gap-2.5 @min-[592px]/picker:grid-cols-2">
					{gridList.map((p) => {
						const count = catalogForProvider(p.id).length;
						const added = Object.entries(providers).reduce((sum, [id, cfg]) => {
							if (id === p.id) return sum + cfg.models.length;
							const matched = findPreset(id, cfg.baseUrl);
							return matched?.id === p.id && p.id !== "custom" ? sum + cfg.models.length : sum;
						}, 0);
						return (
							<button
								key={p.id}
								type="button"
								className="group flex min-h-[72px] min-w-0 items-center gap-3 rounded-xl bg-inno-settings-card px-3.5 py-3 text-left transition-colors hover:bg-[var(--inno-settings-card-hover)]"
								onClick={() => onSelect(p)}
							>
								<span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--inno-settings-control-bg)] shadow-[var(--inno-settings-control-shadow)] transition-transform duration-150 group-hover:-translate-y-0.5">
									{renderIcon(p.id)}
								</span>
								<span className="min-w-0 flex-1">
									<span className="flex min-w-0 items-center gap-1.5">
										<span className="truncate text-sm font-semibold text-[var(--inno-text)]">{presetDisplayName(p, i18n.language)}</span>
										{embedded && added > 0 ? (
											<span className="shrink-0 rounded-md bg-[var(--inno-success-bg)] px-1.5 py-0.5 text-[length:var(--inno-font-size-micro)] font-medium text-[var(--inno-success)]">
												{t("settings.modelsUi.connected", "已接入")}
											</span>
										) : null}
									</span>
									<span className="mt-0.5 block truncate text-xs text-[var(--inno-text-subtle)]">{p.description}</span>
								</span>
								<span className="flex shrink-0 items-center gap-1 text-right text-xs text-[var(--inno-text-subtle)]">
									{!embedded && added > 0 ? (
										<span className="rounded-full bg-[var(--inno-success-bg)] px-2 py-0.5 text-[length:var(--inno-font-size-micro)] font-medium text-[var(--inno-success)]">
											{t("settings.wizard.addedCount", { count: added, defaultValue: "已添加 {{count}}" })}
										</span>
									) : count > 0 ? (
										<span className="tabular-nums">{count}</span>
									) : null}
									<ChevronRight size={14} className="shrink-0 opacity-60 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
								</span>
							</button>
						);
					})}
					{gridList.length === 0 ? (
						<div className="col-span-full rounded-2xl bg-[var(--inno-settings-card-bg)] py-10 text-center text-xs text-[var(--inno-text-subtle)]">
							{t("settings.wizard.noMatchingProvider", "没有匹配的提供方")}
						</div>
					) : null}
				</div>
			</div>
		</div>
	);
}

export function ProviderCredentialsSection({
	consoleUrl,
	hasStoredProvider,
	apiKey,
	baseUrl,
	protocolLabel,
	connModified,
	revealKey,
	probing,
	probeInfo,
	onApiKeyChange,
	onToggleReveal,
	onProbe,
	onOpenConnection,
}: {
	consoleUrl?: string;
	hasStoredProvider: boolean;
	apiKey: string;
	baseUrl: string;
	protocolLabel: string;
	connModified: boolean;
	revealKey: boolean;
	probing: boolean;
	probeInfo: { ok: boolean; text: string } | null;
	onApiKeyChange: (value: string) => void;
	onToggleReveal: () => void;
	onProbe: () => void;
	onOpenConnection: () => void;
}) {
	const { t } = useTranslation();
	return (
		<section className="@container/keys inno-settings-card grid grid-cols-1 gap-3 rounded-2xl bg-inno-settings-card p-4">
			<div className="flex items-center justify-between gap-2 text-xs">
				<span className="font-medium text-[var(--inno-text)]">{t("settings.form.apiKey", "API Key")}</span>
				{consoleUrl ? (
					<a className="inline-flex items-center gap-0.5 text-[var(--inno-accent)] hover:underline" href={consoleUrl} target="_blank" rel="noreferrer">
						{t("settings.wizard.getApiKey", "获取 API Key")} <ExternalLink size={10} />
					</a>
				) : null}
			</div>

			<div className="flex flex-wrap items-center gap-2 @min-[380px]/keys:flex-nowrap">
				<div className="relative min-w-0 flex-[1_1_190px]">
					<KeyRound
						size={14}
						className="inno-ui-input-leading-adornment pointer-events-none absolute left-2.5 top-1/2 z-[1] -translate-y-1/2 text-inno-text-subtle"
						aria-hidden="true"
					/>
					<Input
						size="md"
						hasLeadingAdornment
						hasTrailingAdornment
						className="pl-8 pr-9"
						type={revealKey ? "text" : "password"}
						autoComplete="off"
						aria-label={t("settings.form.apiKey", "API Key")}
						placeholder={hasStoredProvider ? t("settings.form.apiKeyPreserved") ?? "" : "sk-…"}
						value={apiKey}
						onChange={(e) => onApiKeyChange(e.target.value)}
					/>
					<IconButton
						size="compact"
						shape="pill"
						className="absolute right-1.5 top-1/2 z-[1] -translate-y-1/2 text-inno-text-subtle hover:text-inno-text"
						aria-label={revealKey ? t("settings.modelsUi.hideKey", "隐藏密钥") : t("settings.modelsUi.showKey", "显示密钥")}
						title={revealKey ? t("settings.modelsUi.hideKey", "隐藏密钥") : t("settings.modelsUi.showKey", "显示密钥")}
						onClick={onToggleReveal}
					>
						{revealKey ? <EyeOff size={13} /> : <Eye size={13} />}
					</IconButton>
				</div>
				<Button
					size="sm"
					variant="secondary"
					className={`shrink-0 ${
						probeInfo?.ok ? "border-transparent bg-[var(--inno-success-bg)] text-[var(--inno-success)] hover:bg-[var(--inno-success-bg)]" : ""
					}`}
					disabled={probing || !baseUrl.trim()}
					onClick={onProbe}
				>
					{probing ? <Spinner size={13} /> : probeInfo?.ok ? <CircleCheck size={14} aria-hidden="true" /> : <Plug size={14} aria-hidden="true" />}
					<span>{t("settings.wizard.testAndFetch", "测试连接")}</span>
				</Button>
			</div>

			{probeInfo ? (
				<div className={`rounded-xl px-3 py-2 text-xs font-medium ${probeInfo.ok ? "bg-[var(--inno-success-bg)] text-[var(--inno-success)]" : "bg-[var(--inno-danger-bg)] text-[var(--inno-danger)]"}`}>
					{probeInfo.text}
				</div>
			) : null}

			<button
				type="button"
				onClick={onOpenConnection}
				className="-mx-1 flex min-h-9 min-w-0 items-center gap-2 rounded-lg px-1 text-left text-xs transition-colors hover:bg-[var(--inno-settings-card-hover)]"
			>
				<Network size={15} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
				<span className="shrink-0 font-medium text-[var(--inno-text)]">
					{t("settings.wizard.connectionSettings", "连接设置")}
				</span>
				<span className="min-w-0 flex-1 truncate font-mono text-[var(--inno-text-subtle)]">
					{baseUrl || t("settings.wizard.notSet", "未设置")}
				</span>
				{connModified ? (
					<span className="shrink-0 rounded-full bg-[var(--inno-accent-soft)] px-2 py-0.5 text-[length:var(--inno-font-size-micro)] font-medium text-[var(--inno-accent)]">
						{t("settings.modelsUi.modified", "已修改")}
					</span>
				) : null}
				<span className="shrink-0 text-[var(--inno-text-subtle)] @max-[430px]/keys:hidden">{protocolLabel}</span>
				<ChevronRight size={14} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
			</button>
		</section>
	);
}

export function ProviderModelsSection({
	candidates,
	visibleCandidates,
	existingIds,
	selected,
	onlySelected,
	onShowSelected,
	isEditMode,
	modelQuery,
	manualId,
	modelHint,
	onModelQueryChange,
	onManualIdChange,
	onAddManual,
	onToggle,
	onAdjust,
}: {
	candidates: CandidateModel[];
	visibleCandidates: CandidateModel[];
	existingIds: Set<string>;
	selected: Set<string>;
	onlySelected: boolean;
	onShowSelected: (show: boolean) => void;
	isEditMode: boolean;
	modelQuery: string;
	manualId: string;
	modelHint?: string;
	onModelQueryChange: (value: string) => void;
	onManualIdChange: (value: string) => void;
	onAddManual: () => void;
	onToggle: (key: string) => void;
	onAdjust: (key: string) => void;
}) {
	const { t } = useTranslation();
	return (
		<section className="@container/candidates grid grid-cols-1 gap-3">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div className="flex flex-wrap items-center gap-2">
					<h3 className="text-sm font-semibold text-inno-text">
						{t("settings.wizard.models", "选择模型")}
					</h3>
					<Button
						variant="ghost"
						size="compact"
						shape="pill"
						aria-pressed={onlySelected}
						disabled={!selected.size && !onlySelected}
						title={onlySelected ? t("settings.modelsUi.allCandidates", "显示全部模型") : t("settings.modelsUi.selectedOnly", "只看已选模型")}
						onClick={() => onShowSelected(!onlySelected)}
						className={onlySelected ? "bg-inno-accent text-inno-surface enabled:hover:bg-inno-accent enabled:hover:text-inno-surface" : "bg-inno-accent-soft text-inno-accent"}
					>
						{t("settings.wizard.selectedCount", { count: selected.size, defaultValue: "已选 {{count}}" })}
						{onlySelected ? <X size={12} /> : <CircleCheck size={12} />}
					</Button>
				</div>
				{candidates.length > 5 && !onlySelected ? (
					<div className="flex h-8 w-52 max-w-full items-center gap-2 rounded-full bg-[var(--inno-settings-card-bg)] px-3 transition-colors focus-within:bg-[var(--inno-settings-card-hover)]">
						<Search size={13} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
						<Input
							size="sm"
							variant="bare"
							className="min-w-0 flex-1 text-xs"
							placeholder={t("settings.wizard.filterModels", "搜索名称或 ID…") ?? ""}
							value={modelQuery}
							onChange={(e) => onModelQueryChange(e.target.value)}
						/>
						{modelQuery ? (
							<IconButton size="compact" variant="ghost" shape="pill" aria-label={t("common.clear", "清空")} onClick={() => onModelQueryChange("")} className="h-5 w-5 shrink-0">
								<X size={11} />
							</IconButton>
						) : null}
					</div>
				) : null}
			</div>

			{modelHint ? <p className="text-xs leading-relaxed text-[var(--inno-text-subtle)]">{modelHint}</p> : null}

			{!onlySelected && (
				<div className="flex h-9 items-center gap-2 rounded-xl bg-[var(--inno-settings-card-bg)] px-3 transition-colors focus-within:bg-[var(--inno-settings-card-hover)]">
					<Plus size={14} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
					<Input
						size="sm"
						variant="bare"
						className="min-w-0 flex-1 text-xs"
						placeholder={t("settings.wizard.manualPlaceholder", "手动输入模型 ID，按回车添加") ?? ""}
						value={manualId}
						onChange={(e) => onManualIdChange(e.target.value)}
						onKeyDown={(e) => {
							if (!e.nativeEvent.isComposing && e.key === "Enter") {
								e.preventDefault();
								onAddManual();
							}
						}}
					/>
					<Button
						size="compact"
						variant="ghost"
						disabled={!manualId.trim()}
						className="shrink-0 px-2 text-xs font-medium text-[var(--inno-accent)] disabled:text-[var(--inno-text-subtle)]"
						onClick={onAddManual}
					>
						{t("settings.wizard.add", "添加")}
					</Button>
				</div>
			)}

			{candidates.length > 0 ? (
				<ul className="grid min-w-0 grid-cols-1 gap-1">
					{visibleCandidates.map((m) => {
						const added = !isEditMode && existingIds.has(m.key);
						const checked = selected.has(m.key);
						const modelIcon = vendorIconForModel(m.id);
						return (
							<li
								key={m.key}
								className={`flex min-h-[60px] min-w-0 items-center gap-3 rounded-xl px-3 py-2.5 transition-colors ${checked ? "bg-inno-accent-soft" : "hover:bg-inno-settings-card"} ${added ? "opacity-55" : ""}`}
							>
								<Checkbox checked={checked} disabled={added} onChange={() => onToggle(m.key)} aria-label={m.name} />
								<button
									type="button"
									disabled={added}
									className="flex min-w-0 flex-1 items-center gap-3 text-left"
									onClick={() => onToggle(m.key)}
								>
									{modelIcon ? (
										<span className="inline-flex h-6 w-6 shrink-0 items-center justify-center" aria-hidden="true">
											<BrandIcon icon={modelIcon} size={22} />
										</span>
									) : null}
									<span className="min-w-0 flex-1">
										<span className="flex flex-wrap items-center gap-1.5">
											<span className="truncate text-sm font-medium text-[var(--inno-text)]">{candidateDisplayName(m, candidates)}</span>
											{m.recommended ? <span className={recommendChipCls}>{t("settings.wizard.recommended", "推荐")}</span> : null}
											{added ? <span className={chipCls}>{t("settings.wizard.added", "已添加")}</span> : null}
										</span>
										<code className="mt-0.5 block truncate text-xs text-[var(--inno-text-subtle)]">{m.id}</code>
									</span>
								</button>

								<div className="hidden shrink-0 items-center gap-3 text-xs text-[var(--inno-text-subtle)] @min-[575px]/candidates:flex">
									<span className="w-[92px] text-right tabular-nums">
										{formatTokens(m.contextWindow)} · {formatTokens(m.maxTokens)}
									</span>
									<span className="flex w-[104px] items-center gap-2.5">
										{m.reasoning ? (
											<span className="inline-flex items-center gap-1 whitespace-nowrap">
												<Brain size={13} className="shrink-0 text-[var(--inno-accent)]" aria-hidden="true" />
												<span>{t("settings.modelsUi.reasoningShort", "推理")}</span>
											</span>
										) : null}
										{m.supportsImages ? (
											<span className="inline-flex items-center gap-1 whitespace-nowrap">
												<ImageIcon size={13} className="shrink-0 text-[var(--inno-text-muted)]" aria-hidden="true" />
												<span>{t("settings.modelsUi.visionShort", "图文")}</span>
											</span>
										) : null}
										{!m.reasoning && !m.supportsImages ? (
											<span>{t("settings.modelsUi.textOnly", "仅文本")}</span>
										) : null}
									</span>
								</div>

								{!added ? (
									<IconButton
										size="xs"
										shape="pill"
										aria-label={t("settings.wizard.adjust", "调整参数")}
										title={t("settings.wizard.adjust", "调整参数")}
										onClick={() => onAdjust(m.key)}
									>
										<SlidersHorizontal size={14} />
									</IconButton>
								) : (
									<span className="h-7 w-7 shrink-0" aria-hidden="true" />
								)}
							</li>
						);
					})}
					{visibleCandidates.length === 0 ? (
						<li className="py-6 text-center text-xs text-[var(--inno-text-subtle)]">
							{t("settings.wizard.noMatchingModels", "没有匹配的模型")}
						</li>
					) : null}
				</ul>
			) : (
				<div className="py-6 text-center text-xs leading-relaxed text-[var(--inno-text-subtle)]">
					{t("settings.wizard.noCatalog", "该提供方没有内置预置，请测试连接拉取模型，或手动输入模型 ID")}
				</div>
			)}
		</section>
	);
}

/** Breadcrumb bar rendered atop embedded Models sub-pages (pick, setup, edit). */
export function ProviderFlowBreadcrumb({
	rootLabel,
	middleLabel,
	currentLabel,
	onRootClick,
	onMiddleClick,
}: {
	rootLabel: string;
	middleLabel?: string;
	currentLabel: string;
	onRootClick: () => void;
	onMiddleClick?: () => void;
}) {
	return (
		<SettingsSubpageNavigation>
			<nav aria-label={currentLabel} className="flex min-w-0 items-center gap-1.5 text-xs text-[var(--inno-text-subtle)]">
				<button
					type="button"
					onClick={onRootClick}
					className="shrink-0 rounded-md px-1 py-0.5 transition-colors hover:bg-[var(--inno-settings-card-bg)] hover:text-[var(--inno-text)]"
				>
					{rootLabel}
				</button>
				<ChevronRight size={13} className="shrink-0 opacity-60" aria-hidden="true" />
				{middleLabel && onMiddleClick ? (
					<>
						<button
							type="button"
							onClick={onMiddleClick}
							className="shrink-0 rounded-md px-1 py-0.5 transition-colors hover:bg-[var(--inno-settings-card-bg)] hover:text-[var(--inno-text)]"
						>
							{middleLabel}
						</button>
						<ChevronRight size={13} className="shrink-0 opacity-60" aria-hidden="true" />
					</>
				) : null}
				<span className="truncate font-semibold text-[var(--inno-text)]">{currentLabel}</span>
			</nav>
		</SettingsSubpageNavigation>
	);
}

/** Footer bar shared by the standalone dialog and embedded sub-page setup step. */
export function ProviderSetupFooter({
	embedded = false,
	footerHost,
	formError,
	defaultWillBeCleared,
	defaultChoice,
	keepDefaultValue,
	selectedCandidates,
	selectedCount,
	saving,
	isEditMode,
	onDefaultChoiceChange,
	onCancel,
	onSave,
}: {
	embedded?: boolean;
	footerHost?: HTMLElement | null;
	formError: string | null;
	defaultWillBeCleared: boolean;
	defaultChoice: string;
	keepDefaultValue: string;
	selectedCandidates: CandidateModel[];
	selectedCount: number;
	saving: boolean;
	isEditMode: boolean;
	onDefaultChoiceChange: (value: string) => void;
	onCancel: () => void;
	onSave: () => void;
}) {
	const { t } = useTranslation();
	const inner = (
		<>
			{formError ? (
				<div role="alert" className="w-full rounded-xl bg-[var(--inno-danger-bg)] px-3 py-2 text-xs text-[var(--inno-danger)]">
					{formError}
				</div>
			) : null}
			{defaultWillBeCleared ? (
				<div role="status" className="w-full rounded-xl bg-[var(--inno-warning-bg,var(--inno-surface-muted))] px-3 py-2 text-xs text-[var(--inno-warning)]">
					{t("settings.modelsUi.defaultRemovedWarning", "已取消勾选当前默认模型；保存后将清空默认模型选择，除非在下方另选一个。")}
				</div>
			) : null}
			<div className="min-w-0 max-w-[260px] flex-[1_1_160px]">
				<Select value={defaultChoice} onValueChange={onDefaultChoiceChange}>
					<SelectTrigger className="w-full text-xs" aria-label={t("settings.modelsUi.defaultModelAfterSave", "保存后使用的默认模型")}>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectOption
							value={keepDefaultValue}
							label={t("settings.modelsUi.keepCurrentDefault", "保持当前默认模型")}
						/>
						{selectedCandidates.map((m) => (
							<SelectOption
								key={m.key}
								value={m.key}
								label={t("settings.modelsUi.setAsDefaultOption", {
									name: m.name,
									defaultValue: "设为默认 · {{name}}",
								})}
							/>
						))}
					</SelectContent>
				</Select>
			</div>
			<div className="ml-auto flex items-center gap-2">
				<Button size="sm" variant="secondary" shape="pill" disabled={saving} onClick={onCancel}>
					{t("common.cancel", "取消")}
				</Button>
				<Button size="sm" variant="primary" shape="pill" disabled={saving || selectedCount === 0} onClick={onSave}>
					{saving
						? t("settings.savingProvider", "保存中…")
						: isEditMode
							? t("common.save", "保存更改")
							: t("settings.wizard.saveCount", { count: selectedCount, defaultValue: "添加 {{count}} 个模型" })}
				</Button>
			</div>
		</>
	);
	return (
		<SettingsSubpageFooter padded={!embedded} footerHost={footerHost}>
			{inner}
		</SettingsSubpageFooter>
	);
}

/** Provider heading rendered on the embedded setup step and inside the standalone Dialog chrome. */
export function ProviderFlowHeader({
	embedded = false,
	showBack = false,
	icon,
	title,
	subtitle,
	docsUrl,
	onBack,
	onClose,
}: {
	embedded?: boolean;
	showBack?: boolean;
	icon?: React.ReactNode;
	title: string;
	subtitle?: string;
	docsUrl?: string;
	onBack?: () => void;
	onClose?: () => void;
}) {
	const { t } = useTranslation();
	const docsLink = docsUrl ? (
		<a className="inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs text-[var(--inno-text-subtle)] transition-colors hover:bg-[var(--inno-settings-card-bg)] hover:text-[var(--inno-text)]" href={docsUrl} target="_blank" rel="noreferrer">
			{t("settings.wizard.docs", "文档")} <ExternalLink size={11} />
		</a>
	) : null;

	if (embedded) {
		return (
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div className="flex min-w-0 items-center gap-3">
					{icon ? (
						<span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--inno-settings-card-bg)]">
							{icon}
						</span>
					) : null}
					<div className="min-w-0">
						<h3 className="truncate text-lg font-semibold tracking-tight text-[var(--inno-text)]">{title}</h3>
						{subtitle ? <p className="mt-0.5 truncate text-xs text-[var(--inno-text-subtle)]">{subtitle}</p> : null}
					</div>
				</div>
				{docsLink}
			</div>
		);
	}

	return (
		<div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--inno-settings-divider)] px-6 py-4">
			<div className="flex min-w-0 items-center gap-3">
				{showBack && onBack ? (
					<IconButton size="xs" shape="pill" aria-label={t("settings.wizard.changePreset", "更换提供方")} title={t("settings.wizard.changePreset", "更换提供方")} onClick={onBack}>
						<ArrowLeft size={15} />
					</IconButton>
				) : null}
				{icon ? (
					<span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--inno-settings-card-bg)]">
						{icon}
					</span>
				) : null}
				<div className="min-w-0">
					<h2 className="truncate text-base font-semibold tracking-tight text-[var(--inno-text)]">{title}</h2>
					{subtitle ? <p className="mt-0.5 truncate text-xs text-[var(--inno-text-subtle)]">{subtitle}</p> : null}
				</div>
			</div>
			<div className="flex shrink-0 items-center gap-2">
				{docsLink}
				{onClose ? (
					<IconButton size="xs" shape="pill" aria-label={t("common.close", "关闭")} title={t("common.close", "关闭")} onClick={onClose}>
						<X size={15} />
					</IconButton>
				) : null}
			</div>
		</div>
	);
}
