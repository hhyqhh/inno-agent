import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Server, BookOpen, RefreshCw, Download, ExternalLink, RotateCw, CheckCircle2, FileDown } from "lucide-react";
import { checkBackendHealth } from "../../api/client.js";
import { getWikiStats } from "../../api/wiki.js";
import { fetchDiagnosticsBundle } from "../../api/settings.js";
import { useShallow } from "zustand/react/shallow";
import { useSettingsStore } from "../../stores/settings-store.js";
import { DEFAULT_RELEASES_URL, useUpdateStore } from "../../stores/update-store.js";
import type { WikiStats } from "../../types/wiki.js";
import { getRecentClientLogs } from "../../utils/logger.js";
import { AssetIcon, BrandMark, Button, PAGE_BANNER, pushNotice, Switch } from "../ui/index.js";
import { formatIsoDate, getBuildInfo } from "../../build-info.js";
import { SettingsGroup, SettingsCard, SettingsRow, SettingsStatusBadge } from "./primitives.js";
import { formatBytes } from "./shared.js";
import packageJson from "../../../package.json";

export function AboutSettings() {
	const { t } = useTranslation();
	const [healthOk, setHealthOk] = useState<boolean | null>(null);
	const [wikiStats, setWikiStats] = useState<WikiStats | null>(null);
	const [isExportingDiagnostics, setIsExportingDiagnostics] = useState(false);
	const updateState = useUpdateStore((s) => s.state);
	const buildInfo = getBuildInfo();
	const commitTimeLabel = formatIsoDate(buildInfo.commitTime, true);
	const state = useSettingsStore(
		useShallow((s) => ({
			settings: s.settings,
			isLoading: s.isLoading,
			isSavingUpdatePrefs: s.isSavingUpdatePrefs,
			error: s.error,
		})),
	);

	const skipUpdateCheck = state.settings?.ui?.skipUpdateCheck === true;

	useEffect(() => {
		void checkBackendHealth().then(setHealthOk);
		void getWikiStats().then(setWikiStats).catch(() => setWikiStats(null));
	}, []);

	function handleRefresh() {
		void useSettingsStore.getState().load();
		void checkBackendHealth().then(setHealthOk);
		void getWikiStats().then(setWikiStats).catch(() => setWikiStats(null));
	}

	async function handleCheckUpdates() {
		await useUpdateStore.getState().checkForUpdates({ silent: false });
	}

	async function handleDownloadUpdate() {
		await useUpdateStore.getState().downloadUpdate();
	}

	async function handleInstallUpdate() {
		await useUpdateStore.getState().installUpdate();
	}

	function handleToggleSkipUpdates(enabled: boolean) {
		void useSettingsStore.getState().saveSkipUpdateCheck(enabled).then(() => {
			useUpdateStore.getState().syncSkipUpdateCheck(enabled);
		}).catch(() => undefined);
	}

	async function handleExportDiagnostics() {
		if (isExportingDiagnostics) return;
		setIsExportingDiagnostics(true);
		try {
			const { blob, fileName } = await fetchDiagnosticsBundle(getRecentClientLogs(), 3);
			const objectUrl = URL.createObjectURL(blob);
			try {
				const link = document.createElement("a");
				link.href = objectUrl;
				link.download = fileName;
				document.body.appendChild(link);
				link.click();
				link.remove();
			} finally {
				URL.revokeObjectURL(objectUrl);
			}
			pushNotice({
				tone: "success",
				title: t("settings.diagnostics.exportSuccess", "已导出诊断日志：{{fileName}}", { fileName }),
			});
		} catch (err) {
			pushNotice({
				tone: "danger",
				title: t("settings.diagnostics.exportFailed", "导出诊断日志失败：{{error}}", {
					error: err instanceof Error ? err.message : t("common.networkError", "网络错误"),
				}),
			});
		} finally {
			setIsExportingDiagnostics(false);
		}
	}

	const updateDescription = (() => {
		if (skipUpdateCheck || updateState.status === "skipped") {
			return t("settings.update.skippedDesc", "已开启开发者模式，当前跳过所有更新检查");
		}
		const publishedDate = formatIsoDate(updateState.publishedAt);
		const withPublishedDate = (text: string) => (
			publishedDate
				? `${text} · ${t("settings.update.publishedAt", "发布于 {{date}}", { date: publishedDate })}`
				: text
		);
		switch (updateState.status) {
			case "checking":
				return t("settings.update.checkingDesc", "正在从 GitHub Releases 检查最新版本…");
			case "available":
				return withPublishedDate(t("settings.update.aboutAvailable", "有新版本可用"));
			case "not-available":
				return withPublishedDate(t("settings.update.aboutLatest", "已是最新版本"));
			case "downloading":
				return t("settings.update.aboutDownloading", "正在下载更新…");
			case "downloaded":
				return withPublishedDate(
					t("settings.update.downloadedDesc", "新版本 v{{version}} 已下载完成，重启应用即可安装", {
						version: updateState.latestVersion ?? "",
					}),
				);
			case "error":
				return t("settings.update.errorDesc", "检查失败：{{error}}", {
					error: updateState.error ?? t("common.networkError", "网络错误"),
				});
			default:
				return t("settings.update.source", "更新来源 · GitHub Releases");
		}
	})();

	const progress = Math.max(0, Math.min(100, updateState.progress ?? 0));
	const updateControl = (() => {
		if (updateState.status === "downloading") {
			return (
				<span className="inline-flex h-7 items-center gap-1.5 rounded-full bg-[var(--inno-accent-soft)] px-3 text-xs font-medium tabular-nums text-[var(--inno-accent)]">
					<RefreshCw size={12} className="motion-safe:animate-spin" />
					{progress}%
				</span>
			);
		}
		if (updateState.status === "downloaded") {
			return (
				<Button variant="primary" size="sm" shape="pill" onClick={() => void handleInstallUpdate()}>
					<RotateCw size={13} />
					{t("settings.update.installNow", "重启并安装")}
				</Button>
			);
		}
		if (updateState.status === "available") {
			return (
				<div className="flex flex-wrap items-center gap-2">
					{updateState.canAutoInstall ? (
						<Button variant="primary" size="sm" shape="pill" onClick={() => void handleDownloadUpdate()}>
							<Download size={13} />
							{t("settings.update.download", "下载更新")}
						</Button>
					) : (
						<a
							href={updateState.releaseUrl || DEFAULT_RELEASES_URL}
							target="_blank"
							rel="noreferrer"
							className="inline-flex min-h-8 items-center justify-center gap-1.5 rounded-full bg-[var(--inno-primary-bg)] px-3 text-xs font-medium text-[var(--inno-primary-fg)] transition-colors hover:bg-[var(--inno-primary-bg-hover)]"
						>
							{t("settings.update.goDownload", "前往下载")}
							<ExternalLink size={12} />
						</a>
					)}
					{updateState.canAutoInstall ? (
						<a
							href={updateState.releaseUrl || DEFAULT_RELEASES_URL}
							target="_blank"
							rel="noreferrer"
							className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs text-[var(--inno-text-subtle)] transition-colors hover:bg-[var(--inno-settings-control-bg)] hover:text-[var(--inno-text)]"
						>
							{t("settings.update.releaseNotes", "详情")}
							<ExternalLink size={12} />
						</a>
					) : null}
				</div>
			);
		}
		return (
			<Button
				variant="primary"
				size="sm"
				shape="pill"
				disabled={skipUpdateCheck || updateState.status === "checking"}
				onClick={() => void handleCheckUpdates()}
			>
				{updateState.status === "checking" ? (
					<RefreshCw size={13} className="motion-safe:animate-spin" />
				) : updateState.status === "not-available" ? (
					<CheckCircle2 size={13} aria-hidden="true" />
				) : null}
				{updateState.status === "checking"
					? t("settings.update.checking", "检查中…")
					: t("settings.update.check", "检查更新")}
			</Button>
		);
	})();

	return (
		<section aria-label={t("settings.tabs.about")} className="@container pb-3">
			<div className={PAGE_BANNER.settings}>
				<svg
					aria-hidden="true"
					viewBox="0 0 142 160"
					className="pointer-events-none absolute -left-8 top-1/2 -z-10 h-40 w-auto -translate-y-1/2 text-inno-accent @max-[480px]:hidden"
				>
					<g fill="none" stroke="currentColor" opacity=".14" transform="rotate(-32 90 80)">
						<ellipse cx="90" cy="80" rx="89" ry="48" />
						<ellipse cx="90" cy="80" rx="110" ry="64" />
					</g>
					<circle cx="129" cy="15" r="3" fill="var(--inno-brand-2)" opacity=".6" />
					<circle cx="58" cy="141" r="3" fill="var(--inno-art-gold)" />
					<path d="M128 95q1 7 8 8-7 1-8 8-1-7-8-8 7-1 8-8" fill="currentColor" opacity=".55" />
				</svg>
				<div className="flex flex-wrap items-center gap-4 @[480px]:gap-6">
					<span
						data-testid="app-logo"
						aria-hidden="true"
						className="grid size-12 shrink-0 place-items-center rounded-xl bg-inno-surface shadow-inno-soft @[480px]:size-16 @[480px]:rounded-2xl"
					>
						<BrandMark className="h-7 w-8 @[480px]:h-9 @[480px]:w-11" />
					</span>
					<div className="min-w-0 flex-1 basis-44 [overflow-wrap:anywhere]">
						<div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
							<h2 className="text-xl font-semibold tracking-tight text-inno-text @[480px]:text-2xl">Inno Agent</h2>
							<span className="rounded-md bg-inno-surface px-2 py-0.5 font-mono text-xs font-medium text-inno-text-muted">
								v{updateState.currentVersion || packageJson.version}
							</span>
						</div>
						<div aria-live="polite" className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-inno-caption leading-relaxed">
							{updateState.status === "available" && updateState.latestVersion ? (
								<SettingsStatusBadge tone="accent">v{updateState.latestVersion}</SettingsStatusBadge>
							) : updateState.status === "downloaded" ? (
								<SettingsStatusBadge tone="success">{t("settings.update.readyBadge", "已就绪")}</SettingsStatusBadge>
							) : null}
							<span className={updateState.status === "error" ? "text-inno-danger" : "text-inno-text-muted"}>
								{updateDescription}
							</span>
						</div>
					</div>
					<div className="ml-auto max-w-full">{updateControl}</div>
				</div>
				{updateState.status === "downloading" && (
					<div
						role="progressbar"
						aria-label={t("settings.update.title", "版本更新")}
						aria-valuenow={progress}
						className="mt-4 h-1.5 overflow-hidden rounded-full bg-inno-settings-divider"
					>
						<div className="h-full rounded-full bg-inno-accent" style={{ width: `${progress}%` }} />
					</div>
				)}
			</div>

			<div className="mt-5 grid grid-cols-1 gap-5">
				<SettingsGroup
					title={t("settings.aboutOverview", "运行概览")}
					action={
						<Button variant="secondary" size="xs" shape="pill" disabled={state.isLoading} onClick={handleRefresh}>
							<RefreshCw size={13} className={state.isLoading ? "motion-safe:animate-spin" : ""} />
							{t("settings.refresh")}
						</Button>
					}
				>
					<SettingsCard className="grid gap-4">
						{state.error ? (
							<div className="rounded-xl bg-[var(--inno-danger-bg)] px-3.5 py-2.5 text-xs text-[var(--inno-danger)]">
								{state.error}
							</div>
						) : null}

						<div className="grid gap-4 @[420px]:grid-cols-2">
							<div className="flex items-center gap-3">
								<AssetIcon
									src="/settings-icons/about-server.svg"
									size={40}
									fallback={<Server size={40} className="shrink-0 text-inno-accent" aria-hidden="true" />}
								/>
								<div>
									<div className="text-xs text-inno-text-subtle">{t("settings.stats.server")}</div>
									<div className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-inno-text">
										{healthOk !== null && (
											<span aria-hidden="true" className={`size-2 rounded-full ${healthOk ? "bg-inno-success" : "bg-inno-danger"}`} />
										)}
										{healthOk === null ? "—" : healthOk ? t("settings.stats.healthy") : t("settings.stats.offline")}
									</div>
								</div>
							</div>
							<div className="flex items-center gap-3 @[420px]:border-l @[420px]:border-inno-settings-divider @[420px]:pl-5">
								<AssetIcon
									src="/settings-icons/about-wiki.svg"
									size={40}
									fallback={<BookOpen size={40} className="shrink-0 text-inno-accent" aria-hidden="true" />}
								/>
								<div className="min-w-0">
									<div className="text-xs text-inno-text-subtle">{t("settings.stats.wiki")}</div>
									<div className="mt-1 text-sm font-semibold text-inno-text [overflow-wrap:anywhere]">
										{wikiStats ? t("settings.stats.wikiStat", { count: wikiStats.pageCount, size: formatBytes(wikiStats.totalSize) }) : "—"}
									</div>
								</div>
							</div>
						</div>

						<div className="relative grid gap-3 pt-4 before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:h-px before:bg-[var(--inno-settings-divider)]">
							<div className="flex flex-wrap items-center justify-between gap-2">
								<span className="text-xs text-[var(--inno-text-subtle)]">{t("settings.stats.defaultModel")}</span>
								<span className="min-w-0 font-mono text-xs font-medium text-inno-text [overflow-wrap:anywhere]">
									{state.settings?.defaultModel ? [state.settings.defaultProvider, state.settings.defaultModel].filter(Boolean).join("/") : "—"}
								</span>
							</div>
							{buildInfo.shortSha || commitTimeLabel ? (
								<div className="flex flex-wrap items-center justify-between gap-2">
									<span className="text-xs text-[var(--inno-text-subtle)]">{t("settings.stats.build", "构建版本")}</span>
									<div className="flex flex-wrap items-center justify-end gap-x-2 gap-y-1 text-xs">
										{buildInfo.shortSha ? (
											buildInfo.commitUrl ? (
												<a
													href={buildInfo.commitUrl}
													target="_blank"
													rel="noreferrer"
													className="inline-flex items-center gap-1 font-mono font-medium text-inno-text transition-colors hover:text-[var(--inno-accent)]"
												>
													{buildInfo.shortSha}
													<ExternalLink size={11} className="text-[var(--inno-text-subtle)]" aria-hidden="true" />
												</a>
											) : (
												<span className="font-mono font-medium text-inno-text">
													{buildInfo.shortSha}
												</span>
											)
										) : null}
										{buildInfo.dirty ? (
											<span className="text-[var(--inno-text-subtle)]">
												{t("settings.stats.buildDirty", "含本地改动")}
											</span>
										) : null}
										{commitTimeLabel ? (
											<span className="font-mono text-[var(--inno-text-subtle)]">
												{buildInfo.shortSha || buildInfo.dirty ? `· ${commitTimeLabel}` : commitTimeLabel}
											</span>
										) : null}
									</div>
								</div>
							) : null}
						</div>
					</SettingsCard>
				</SettingsGroup>

				<SettingsGroup title={t("settings.aboutApp", "开发与诊断")}>
					<SettingsCard divided>
						<SettingsRow
							label={t("settings.update.devSkipTitle", "开发者模式：不检查更新")}
							description={t("settings.update.devSkipDesc", "本地开发调试时开启此选项，将跳过所有远程版本检查请求")}
							control={
								<Switch
									checked={skipUpdateCheck}
									disabled={!state.settings || state.isSavingUpdatePrefs}
									aria-label={t("settings.update.devSkipTitle", "开发者模式：不检查更新")}
									onChange={handleToggleSkipUpdates}
								/>
							}
						/>
						<SettingsRow
							label={t("settings.diagnostics.exportTitle", "导出诊断日志")}
							description={t(
								"settings.diagnostics.exportDesc",
								"打包最近 3 天的服务、渠道与桌面日志及运行状态摘要，自动脱敏凭据与本机路径。",
							)}
							control={
								<Button
									variant="secondary"
									size="xs"
									shape="pill"
									disabled={isExportingDiagnostics}
									onClick={() => void handleExportDiagnostics()}
								>
									{isExportingDiagnostics ? (
										<RefreshCw size={13} className="motion-safe:animate-spin" />
									) : (
										<FileDown size={13} />
									)}
									{isExportingDiagnostics
										? t("settings.diagnostics.exporting", "导出中…")
										: t("settings.diagnostics.exportAction", "导出日志")}
								</Button>
							}
						/>
					</SettingsCard>
				</SettingsGroup>
			</div>
		</section>
	);
}
