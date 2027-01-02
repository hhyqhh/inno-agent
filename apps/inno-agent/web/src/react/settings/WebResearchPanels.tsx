import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Eye, EyeOff, Search, X } from "lucide-react";
import { saveWebAccessSettings } from "../../api/settings.js";
import type { WebAccessProvider, WebAccessSettings } from "../../types/settings.js";
import { Button, IconButton, Input, SegmentedControl, Switch } from "../ui/index.js";
import { SettingsRow, SettingsSubpageBack, SettingsSubpageFooter } from "./primitives.js";
import { settingsIconUrl } from "./shared.js";

type SourceFilter = "all" | "configured" | "keyless";

function isKeylessProvider(p: WebAccessProvider): boolean {
	return p.kind === "none" || p.keyOptional === true;
}

/** Shared password/token input using the standard neutral <Input> with an inline reveal toggle. */
export function SecretInput({
	value,
	onChange,
	placeholder,
	ariaLabel,
	className = "",
}: {
	value: string;
	onChange: (next: string) => void;
	placeholder?: string;
	ariaLabel: string;
	className?: string;
}) {
	const { t } = useTranslation();
	const [reveal, setReveal] = useState(false);
	return (
		<div className={`relative min-w-0 flex-1 ${className}`}>
			<Input
				size="md"
				hasTrailingAdornment
				className="pr-9"
				type={reveal ? "text" : "password"}
				autoComplete="off"
				aria-label={ariaLabel}
				placeholder={placeholder ?? ""}
				value={value}
				onChange={(e) => onChange(e.target.value)}
			/>
			<IconButton
				size="compact"
				shape="pill"
				className="absolute right-1.5 top-1/2 z-[1] -translate-y-1/2 text-inno-text-subtle hover:text-inno-text"
				aria-label={reveal ? t("settings.integrationsUi.hideSecret", "隐藏密钥") : t("settings.integrationsUi.showSecret", "显示密钥")}
				title={reveal ? t("settings.integrationsUi.hideSecret", "隐藏密钥") : t("settings.integrationsUi.showSecret", "显示密钥")}
				onClick={() => setReveal((v) => !v)}
			>
				{reveal ? <EyeOff size={13} /> : <Eye size={13} />}
			</IconButton>
		</div>
	);
}

/** Status dot matching the prototype's restrained green/neutral indicator. */
export function ServiceStatusDot({ active, label }: { active: boolean; label: string }) {
	return (
		<span
			className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs font-medium ${
				active ? "text-[var(--inno-success)]" : "text-[var(--inno-text-subtle)]"
			}`}
		>
			<span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
			<span>{label}</span>
		</span>
	);
}

export function WebResearchSourcesPanel({
	data,
	onDataChange,
	onBack,
	onSelectProvider,
}: {
	data: WebAccessSettings;
	onDataChange: (next: WebAccessSettings) => void;
	onBack: () => void;
	onSelectProvider: (id: string) => void;
}) {
	const { t } = useTranslation();
	const [query, setQuery] = useState("");
	const [filter, setFilter] = useState<SourceFilter>("all");
	const [busyId, setBusyId] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		return data.providers.filter((p) => {
			if (filter === "configured" && !p.configured) return false;
			if (filter === "keyless" && !isKeylessProvider(p)) return false;
			if (!q) return true;
			return p.id.toLowerCase().includes(q);
		});
	}, [data.providers, filter, query]);

	async function handleSetDefault(providerId: string) {
		setBusyId(providerId);
		setError(null);
		try {
			onDataChange(await saveWebAccessSettings({ provider: providerId }));
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setBusyId(null);
		}
	}

	return (
		<div className="grid gap-5 pb-4">
			<SettingsSubpageBack label={t("settings.tabs.integrations", "外部服务")} onClick={onBack} />

			<div>
				<h2 className="text-xl font-semibold tracking-tight text-[var(--inno-text)]">
					{t("settings.integrationsUi.manageSources", "管理搜索源")}
				</h2>
				<p className="mt-1 text-xs leading-relaxed text-[var(--inno-text-subtle)]">
					{t("settings.integrationsUi.providerSubDesc", "仅供深度调研使用，与 Tavily 快速搜索分开配置。")}
				</p>
			</div>

			<div className="flex flex-wrap items-center justify-between gap-2.5">
				<div className="relative min-w-[180px] flex-1 max-w-[260px]">
					<Search
						size={14}
						className="pointer-events-none absolute left-2.5 top-1/2 z-[1] -translate-y-1/2 text-inno-text-subtle"
						aria-hidden="true"
					/>
					<Input
						size="sm"
						hasLeadingAdornment
						hasTrailingAdornment={Boolean(query)}
						className="rounded-full bg-[var(--inno-settings-card-bg)] pl-8 pr-7 text-xs"
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						aria-label={t("settings.integrationsUi.searchSourcesPlaceholder", "按名称查找搜索源…")}
						placeholder={t("settings.integrationsUi.searchSourcesPlaceholder", "按名称查找搜索源…") ?? ""}
					/>
					{query ? (
						<IconButton
							size="compact"
							shape="pill"
							className="absolute right-1.5 top-1/2 z-[1] -translate-y-1/2"
							aria-label={t("common.clear", "清空")}
							onClick={() => setQuery("")}
						>
							<X size={11} />
						</IconButton>
					) : null}
				</div>

				<SegmentedControl
					ariaLabel={t("settings.integrationsUi.manageSources", "管理搜索源")}
					value={filter}
					onValueChange={(next) => setFilter(next as SourceFilter)}
					items={[
						{ value: "all", label: t("settings.integrationsUi.filterAll", "全部") },
						{ value: "configured", label: t("settings.integrationsUi.filterConfigured", "已配置") },
						{ value: "keyless", label: t("settings.integrationsUi.filterKeyless", "免配置") },
					]}
				/>
			</div>

			{error ? (
				<div role="alert" className="rounded-xl bg-[var(--inno-danger-bg)] px-3.5 py-2.5 text-xs text-[var(--inno-danger)]">
					{error}
				</div>
			) : null}

			<div className="divide-y divide-[var(--inno-settings-divider)] border-t border-[var(--inno-settings-divider)]">
				{filtered.length === 0 ? (
					<div className="py-10 text-center text-xs text-[var(--inno-text-subtle)]">
						{t("settings.integrationsUi.noMatchingSources", "没有符合条件的搜索源")}
					</div>
				) : (
					filtered.map((p) => {
						const isDefault = data.defaultProvider === p.id;
						const keyless = isKeylessProvider(p);
						const canUseDefault = p.configured || keyless;
						const description = p.configured
							? (p.maskedValue ? `${t("settings.status.configured", "已配置")} · ${p.maskedValue}` : t("settings.status.configured", "已配置"))
							: keyless
								? t("settings.webResearch.keyless", "免配置")
								: p.kind === "url"
									? t("settings.integrationsUi.needsUrl", "需要服务地址")
									: t("settings.integrationsUi.needsApiKey", "需要 API Key");
						return (
							<div key={p.id} className="py-3.5">
								<SettingsRow
									label={<span className="capitalize">{p.id}</span>}
									description={description}
									control={
										<div className="flex items-center gap-2">
											{isDefault ? (
												<ServiceStatusDot active label={t("settings.integrationsUi.defaultTag", "默认")} />
											) : canUseDefault ? (
												<Button
													variant="ghost"
													size="xs"
													shape="pill"
													disabled={busyId === p.id}
													onClick={() => void handleSetDefault(p.id)}
												>
													{t("settings.integrationsUi.setDefault", "设为默认")}
												</Button>
											) : null}
											{p.kind !== "none" ? (
												<Button
													variant="secondary"
													size="xs"
													shape="pill"
													onClick={() => onSelectProvider(p.id)}
												>
													{p.configured
														? t("settings.integrationsUi.manage", "管理")
														: t("settings.integrationsUi.configure", "配置")}
												</Button>
											) : null}
										</div>
									}
								/>
							</div>
						);
					})
				)}
			</div>

			<p className="text-xs leading-relaxed text-[var(--inno-text-subtle)]">
				{t("settings.webResearch.hint", "更多搜索源与高级选项可直接编辑配置目录下的 web-search.json。")}
			</p>
		</div>
	);
}

export function WebResearchProviderPanel({
	data,
	provider,
	footerHost,
	onDataChange,
	onBack,
}: {
	data: WebAccessSettings;
	provider: WebAccessProvider;
	footerHost?: HTMLElement | null;
	onDataChange: (next: WebAccessSettings) => void;
	onBack: () => void;
}) {
	const { t } = useTranslation();
	const [value, setValue] = useState("");
	const [makeDefault, setMakeDefault] = useState(data.defaultProvider === provider.id);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const trimmed = value.trim();
	const defaultChanged = makeDefault !== (data.defaultProvider === provider.id);
	const canSave = Boolean(trimmed) || (defaultChanged && (provider.configured || isKeylessProvider(provider) || !makeDefault));

	async function handleSave() {
		setSaving(true);
		setError(null);
		try {
			const payload: { provider?: string; values?: Record<string, string> } = {};
			if (trimmed) payload.values = { [provider.id]: trimmed };
			if (makeDefault) payload.provider = provider.id;
			else if (data.defaultProvider === provider.id) payload.provider = "auto";
			onDataChange(await saveWebAccessSettings(payload));
			onBack();
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setSaving(false);
		}
	}

	async function handleClear() {
		setSaving(true);
		setError(null);
		try {
			onDataChange(await saveWebAccessSettings({ values: { [provider.id]: "" } }));
			onBack();
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setSaving(false);
		}
	}

	return (
		<div className="grid gap-5 pb-6">
			<SettingsSubpageBack label={t("settings.integrationsUi.manageSources", "管理搜索源")} onClick={onBack} />

			<div className="flex items-center gap-3">
				<img src={settingsIconUrl("scope")} alt="" aria-hidden="true" draggable={false} className="h-9 w-9 shrink-0 select-none object-contain" />
				<div className="min-w-0">
					<h2 className="truncate text-xl font-semibold capitalize tracking-tight text-[var(--inno-text)]">{provider.id}</h2>
					<p className="mt-0.5 text-xs text-[var(--inno-text-subtle)]">
						{t("settings.integrationsUi.providerSubDesc", "仅供深度调研使用，与 Tavily 快速搜索分开配置。")}
					</p>
				</div>
			</div>

			<div className="divide-y divide-[var(--inno-settings-divider)] border-t border-[var(--inno-settings-divider)]">
				<div className="grid gap-1.5 py-4">
					<span className="text-xs font-medium text-[var(--inno-text-muted)]">
						{provider.kind === "url"
							? t("settings.integrationsUi.sourceUrlLabel", "服务地址（URL）")
							: t("settings.integrationsUi.sourceKeyLabel", "API Key")}
					</span>
					{provider.kind === "url" ? (
						<Input
							size="md"
							className="font-mono text-xs"
							aria-label={provider.id}
							value={value}
							onChange={(e) => { setValue(e.target.value); setError(null); }}
							placeholder={provider.configured ? provider.maskedValue : "https://searxng.example.com"}
							autoComplete="off"
						/>
					) : (
						<SecretInput
							ariaLabel={provider.id}
							value={value}
							onChange={(next) => { setValue(next); setError(null); }}
							placeholder={
								provider.configured
									? provider.maskedValue
									: provider.keyOptional
										? `API Key (${t("settings.webResearch.optional", "可选")})`
										: "API Key"
							}
						/>
					)}
				</div>

				<div className="py-4">
					<SettingsRow
						label={t("settings.integrationsUi.setAsDefaultSource", "设为默认搜索源")}
						control={
							<Switch
								checked={makeDefault}
								aria-label={t("settings.integrationsUi.setAsDefaultSource", "设为默认搜索源")}
								onChange={setMakeDefault}
							/>
						}
					/>
				</div>
			</div>

			<SettingsSubpageFooter footerHost={footerHost}>
				{error ? (
					<div role="alert" className="w-full rounded-xl bg-[var(--inno-danger-bg)] px-3 py-2 text-xs text-[var(--inno-danger)]">
						{error}
					</div>
				) : null}
				<div>
					{provider.configured ? (
						<Button variant="danger" size="xs" shape="pill" disabled={saving} onClick={() => void handleClear()}>
							{t("settings.webResearch.clear", "清除")}
						</Button>
					) : null}
				</div>
				<div className="ml-auto flex items-center gap-2">
					<Button variant="secondary" size="xs" shape="pill" disabled={saving} onClick={onBack}>
						{t("common.cancel", "取消")}
					</Button>
					<Button variant="primary" size="xs" shape="pill" disabled={saving || !canSave} onClick={() => void handleSave()}>
						{saving ? t("common.saving", "保存中…") : t("common.save", "保存")}
					</Button>
				</div>
			</SettingsSubpageFooter>
		</div>
	);
}
