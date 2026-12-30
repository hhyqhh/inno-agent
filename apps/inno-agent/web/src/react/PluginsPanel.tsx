import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Search, X } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useAppStore } from "../stores/app-store.js";
import { usePluginsStore } from "../stores/plugins-store.js";
import type { PluginCategory, PluginDescriptor, PluginId } from "../types/plugins.js";
import { EnablePluginDialog } from "./plugins/EnablePluginDialog.js";
import { PluginDetailView } from "./plugins/PluginDetailView.js";
import { PluginRowCard } from "./plugins/PluginRowCard.js";
import { PluginSpotlight } from "./plugins/PluginSpotlight.js";
import { UninstallPluginDialog } from "./plugins/UninstallPluginDialog.js";
import {
	Button,
	hasOpenModalDialog,
	IconButton,
	Input,
	PluginsBodySkeleton,
	useViewMotion,
	pushNotice,
	WORKBENCH_PAGE_ACTIONS_CLASS,
	WORKBENCH_PAGE_SCROLL_CLASS,
	WORKBENCH_PAGE_STICKY_CONTAINER_CLASS,
	WORKBENCH_PAGE_STICKY_TOPBAR_CLASS,
	workbenchPageTabClass,
	WorkbenchPageTabCount,
	WorkbenchPageTopBarFade,
} from "./ui/index.js";

type PluginsTab = "all" | "enabled";

const CATEGORY_ORDER: PluginCategory[] = ["office", "agent"];

export function PluginsPanel() {
	const { t } = useTranslation();
	const [tab, setTab] = useState<PluginsTab>("all");
	const [query, setQuery] = useState("");
	const [selectedId, setSelectedId] = useState<PluginId | null>(null);
	const [uninstallTargetId, setUninstallTargetId] = useState<PluginId | null>(null);
	const [enableConfirmId, setEnableConfirmId] = useState<PluginId | null>(null);
	const autoInstallQueuedRef = useRef(false);
	const searchInputRef = useRef<HTMLInputElement>(null);

	const state = usePluginsStore(
		useShallow((s) => ({
			plugins: s.plugins,
			platform: s.platform,
			isLoading: s.isLoading,
			hasLoaded: s.hasLoaded,
			error: s.error,
			isCheckingOffice: s.isCheckingOffice,
			pendingFocusPluginId: s.pendingFocusPluginId,
			pendingAutoInstallOffice: s.pendingAutoInstallOffice,
			savingIds: s.savingIds,
		})),
	);
	// Subscribe to LibreOffice install progress only while its detail view is open;
	// list-view progress is isolated inside the office-engine PluginRowCard.
	const detailOfficeProgress = usePluginsStore((s) =>
		selectedId === "office-engine" ? s.officeInstallProgress : null,
	);

	useEffect(() => {
		void usePluginsStore.getState().load();
	}, []);

	// Match SkillsPanel's `/` shortcut to focus search quickly on the list view.
	useEffect(() => {
		if (selectedId) return;
		const handleKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
			if (hasOpenModalDialog()) return;
			const target = event.target as HTMLElement | null;
			if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
			event.preventDefault();
			searchInputRef.current?.focus();
		};
		window.addEventListener("keydown", handleKeyDown);
		return () => window.removeEventListener("keydown", handleKeyDown);
	}, [selectedId]);

	// Consume cross-page deep links (e.g. "Install LibreOffice" from document preview):
	// focus the target plugin detail view and trigger managed installation once loaded.
	useEffect(() => {
		if (state.pendingFocusPluginId || state.pendingAutoInstallOffice) {
			const { focusPluginId, autoInstallOffice } = usePluginsStore.getState().consumePendingNavigation();
			if (focusPluginId) setSelectedId(focusPluginId);
			if (autoInstallOffice) autoInstallQueuedRef.current = true;
		}
		if (!autoInstallQueuedRef.current || !state.hasLoaded) return;
		autoInstallQueuedRef.current = false;
		const officePlugin = state.plugins.find((p) => p.id === "office-engine");
		const status = officePlugin?.config?.officeEngine?.status;
		const supported = officePlugin?.config?.officeInstallSupported !== false;
		if (officePlugin && status !== "available" && supported && !usePluginsStore.getState().isOfficeInstalling()) {
			void handleStartOfficeInstall();
		}
	}, [state.pendingFocusPluginId, state.pendingAutoInstallOffice, state.hasLoaded, state.plugins]);

	const enabledCount = useMemo(
		() => state.plugins.filter((p) => p.enabled).length,
		[state.plugins],
	);

	const filteredPlugins = useMemo(() => {
		const trimmed = query.trim().toLowerCase();
		return state.plugins.filter((plugin) => {
			if (tab === "enabled" && !plugin.enabled) return false;
			if (!trimmed) return true;
			const name = t(`plugins.items.${plugin.id}.name`, plugin.id).toLowerCase();
			const desc = t(`plugins.items.${plugin.id}.desc`, "").toLowerCase();
			const sourceMatch =
				plugin.source.author.toLowerCase().includes(trimmed)
				|| plugin.source.project.toLowerCase().includes(trimmed)
				|| plugin.source.license.toLowerCase().includes(trimmed);
			const toolsMatch = plugin.tools.some((tool) => tool.toLowerCase().includes(trimmed));
			return name.includes(trimmed) || desc.includes(trimmed) || plugin.id.includes(trimmed) || sourceMatch || toolsMatch;
		});
	}, [state.plugins, tab, query, t]);

	const grouped = useMemo(() => {
		return CATEGORY_ORDER.map((category) => ({
			category,
			items: filteredPlugins.filter((p) => p.category === category),
		})).filter((group) => group.items.length > 0);
	}, [filteredPlugins]);

	const selectedPlugin = useMemo(
		() => (selectedId ? state.plugins.find((p) => p.id === selectedId) ?? null : null),
		[selectedId, state.plugins],
	);

	const pageRef = useViewMotion(selectedPlugin?.id ?? tab, "page", selectedPlugin ? 1 : 0);

	const uninstallTarget = useMemo(
		() => (uninstallTargetId ? state.plugins.find((p) => p.id === uninstallTargetId) ?? null : null),
		[uninstallTargetId, state.plugins],
	);

	const enableConfirmTarget = useMemo(
		() => (enableConfirmId ? state.plugins.find((p) => p.id === enableConfirmId) ?? null : null),
		[enableConfirmId, state.plugins],
	);

	const handleToggle = useCallback(async (plugin: PluginDescriptor, enabled: boolean) => {
		try {
			const updated = await usePluginsStore.getState().update(plugin.id, { enabled });
			if (updated?.restartRequired) {
				pushNotice({
					tone: "neutral",
					title: t("plugins.restartToast", "已保存，重启后生效"),
				});
			} else if (updated?.activation === "session-reload") {
				pushNotice({
					tone: "neutral",
					title: t("plugins.sessionReloadToast", "已保存，新对话将自动生效"),
				});
			}
		} catch (err) {
			pushNotice({
				tone: "danger",
				title: err instanceof Error ? err.message : t("common.error", "保存失败"),
			});
		}
	}, [t]);

	const handleSwitchToggle = useCallback((plugin: PluginDescriptor, enabled: boolean) => {
		if (enabled && (plugin.id === "office-engine" || plugin.id === "computer-use" || plugin.id === "generative-ui")) {
			setEnableConfirmId(plugin.id);
			return;
		}
		void handleToggle(plugin, enabled);
	}, [handleToggle]);

	function handleResetView() {
		setTab("all");
		setQuery("");
	}

	async function handleStartOfficeInstall() {
		try {
			await usePluginsStore.getState().startOfficeInstall();
		} catch (err) {
			pushNotice({
				tone: "danger",
				title: err instanceof Error ? err.message : t("common.error", "启动安装失败"),
			});
		}
	}

	async function handleCancelOfficeInstall() {
		try {
			await usePluginsStore.getState().cancelOfficeInstall();
			pushNotice({
				tone: "neutral",
				title: t("plugins.officeEngine.cancelledToast", "已取消安装"),
			});
		} catch (err) {
			pushNotice({
				tone: "danger",
				title: err instanceof Error ? err.message : t("common.error", "取消失败"),
			});
		}
	}

	const uninstallDialog = uninstallTarget ? (
		<UninstallPluginDialog
			plugin={uninstallTarget}
			platform={state.platform}
			isSaving={usePluginsStore.getState().isSaving(uninstallTarget.id)}
			onClose={() => setUninstallTargetId(null)}
			onDisable={() => handleToggle(uninstallTarget, false)}
			onRemoveOfficePathAndDisable={async () => {
				try {
					await usePluginsStore.getState().update("office-engine", { path: null, enabled: false });
					pushNotice({
						tone: "neutral",
						title: t("plugins.uninstall.officeRemovedToast", "已移除自定义路径并停用插件"),
					});
				} catch (err) {
					pushNotice({
						tone: "danger",
						title: err instanceof Error ? err.message : t("common.error", "操作失败"),
					});
				}
			}}
			onUninstallManagedOffice={async () => {
				try {
					await usePluginsStore.getState().uninstallManagedOffice();
					pushNotice({
						tone: "neutral",
						title: t("plugins.uninstall.officeManagedRemovedToast", "已卸载应用内 LibreOffice"),
					});
				} catch (err) {
					pushNotice({
						tone: "danger",
						title: err instanceof Error ? err.message : t("common.error", "卸载失败"),
					});
				}
			}}
		/>
	) : null;

	const enableConfirmDialog = enableConfirmTarget ? (
		<EnablePluginDialog
			plugin={enableConfirmTarget}
			isSaving={usePluginsStore.getState().isSaving(enableConfirmTarget.id)}
			onClose={() => setEnableConfirmId(null)}
			onConfirmEnable={() => handleToggle(enableConfirmTarget, true)}
			onOpenSetup={() => setSelectedId(enableConfirmTarget.id)}
		/>
	) : null;

	if (selectedPlugin) {
		return (
			<>
				<PluginDetailView
					pageRef={pageRef}
					plugin={selectedPlugin}
					platform={state.platform}
					isSaving={usePluginsStore.getState().isSaving(selectedPlugin.id)}
					isCheckingOffice={state.isCheckingOffice}
					officeInstallProgress={detailOfficeProgress}
					needsRestart={selectedPlugin.restartRequired}
					onBack={() => setSelectedId(null)}
					onToggle={(enabled) =>
						selectedPlugin.id === "generative-ui" && enabled
							? (setEnableConfirmId(selectedPlugin.id), Promise.resolve())
							: handleToggle(selectedPlugin, enabled)}
					onRequestUninstall={() => setUninstallTargetId(selectedPlugin.id)}
					onUpdate={async (payload) => {
						await usePluginsStore.getState().update(selectedPlugin.id, payload);
					}}
					onCheckOffice={async () => {
						await usePluginsStore.getState().checkOffice();
					}}
					onStartOfficeInstall={handleStartOfficeInstall}
					onCancelOfficeInstall={handleCancelOfficeInstall}
				/>
				{uninstallDialog}
				{enableConfirmDialog}
			</>
		);
	}

	const showSpotlight = tab === "all" && !query.trim() && state.hasLoaded && !state.error;

	return (
		<div ref={pageRef} className={WORKBENCH_PAGE_SCROLL_CLASS}>
			<div className={`@container ${WORKBENCH_PAGE_STICKY_CONTAINER_CLASS}`}>
				{/* Sticky top bar unified with Skills / Learner / Jobs, with Notebook-style feathering */}
				<div className={WORKBENCH_PAGE_STICKY_TOPBAR_CLASS}>
					<div role="tablist" aria-label={t("plugins.tabs.label", "插件筛选")} className="flex items-center gap-6">
						{(["all", "enabled"] as PluginsTab[]).map((key) => {
							const active = tab === key;
							const count = key === "all" ? state.plugins.length : enabledCount;
							return (
								<button
									key={key}
									type="button"
									role="tab"
									aria-selected={active}
									onClick={() => setTab(key)}
									className={workbenchPageTabClass(active)}
								>
									<span>{t(`plugins.tabs.${key}`, key === "all" ? "全部插件" : "已启用")}</span>
									<WorkbenchPageTabCount count={count} />
								</button>
							);
						})}
					</div>

					<div className={WORKBENCH_PAGE_ACTIONS_CLASS}>
						<div className="flex h-9 w-[clamp(174px,23cqw,265px)] items-center gap-[7px] rounded-[10px] border border-[var(--inno-border)] bg-[color-mix(in_srgb,var(--inno-surface-muted)_62%,var(--inno-surface))] px-2.5 text-[var(--inno-text-subtle)] transition-colors duration-[var(--inno-dur-ui)] focus-within:border-[var(--inno-border-strong)]">
							<Search size={14} className="shrink-0" aria-hidden="true" />
							<Input
								ref={searchInputRef}
								type="text"
								variant="bare"
								size="sm"
								value={query}
								onChange={(e) => setQuery(e.target.value)}
								onKeyDown={(e) => {
									if (e.key === "Escape") {
										if (query) setQuery("");
										else searchInputRef.current?.blur();
									}
								}}
								placeholder={t("plugins.searchPlaceholder", "搜索插件")}
								aria-label={t("plugins.searchPlaceholder", "搜索插件")}
								className="h-full min-w-0 flex-1 text-[13px]"
							/>
							{query ? (
								<IconButton
									size="compact"
									aria-label={t("common.clear", "清空")}
									title={t("common.clear", "清空")}
									onClick={() => setQuery("")}
								>
									<X size={12} />
								</IconButton>
							) : (
								<kbd className="hidden shrink-0 rounded border border-[var(--inno-border)] bg-[var(--inno-surface)] px-1.5 py-0.5 font-sans text-xs leading-none text-[var(--inno-text-subtle)] sm:inline">
									/
								</kbd>
							)}
						</div>
					</div>
					<WorkbenchPageTopBarFade />
				</div>

				{/* Error banner */}
				{state.error ? (
					<div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--inno-border)] bg-[var(--inno-surface)] px-4 py-3 text-sm text-[var(--inno-danger)]">
						<span>{state.error}</span>
						<Button variant="secondary" size="xs" shape="pill" onClick={() => void usePluginsStore.getState().load(true)}>
							{t("common.retry", "重试")}
						</Button>
					</div>
				) : null}

				{/* Spotlight showcase */}
				{showSpotlight ? (
					<PluginSpotlight
						onOpenMcp={() => useAppStore.getState().openSettings("mcp")}
						onOpenPlugin={(id) => {
							if (state.plugins.some((p) => p.id === id)) setSelectedId(id);
						}}
					/>
				) : null}

				{/* Loading skeleton */}
				{state.isLoading && !state.hasLoaded ? (
					<PluginsBodySkeleton />
				) : grouped.length === 0 ? (
					<div className="mx-auto my-16 flex flex-col items-center justify-center gap-3 text-center text-[var(--inno-text-muted)]">
						<Search size={30} className="text-[var(--inno-text-subtle)]" aria-hidden="true" />
						<p className="text-sm">
							{query.trim()
								? t("plugins.emptySearch", "没有找到匹配的插件")
								: t("plugins.emptyEnabled", "还没有启用插件")}
						</p>
						<Button variant="ghost" size="sm" shape="pill" className="text-[var(--inno-accent)]" onClick={handleResetView}>
							{t("plugins.actions.viewAll", "查看全部插件")}
						</Button>
					</div>
				) : (
					<div data-view-body="" className="space-y-7">
						{grouped.map(({ category, items }) => (
							<section key={category} className="space-y-1">
								<div className="flex items-center gap-2">
									<h2 className="text-sm font-semibold text-[var(--inno-text)]">
										{t(`plugins.categories.${category}`, category === "office" ? "文档与办公" : "Agent 能力")}
									</h2>
									<span className="text-xs text-[var(--inno-text-subtle)] tabular-nums">
										{items.length}
									</span>
								</div>
								<div className="grid grid-cols-1 gap-x-[clamp(24px,4.5cqw,56px)] md:grid-cols-2">
									{items.map((plugin) => (
										<PluginRowCard
											key={plugin.id}
											plugin={plugin}
											isSaving={state.savingIds.has(plugin.id)}
											needsRestart={plugin.restartRequired}
											onOpen={setSelectedId}
											onToggle={handleSwitchToggle}
										/>
									))}
								</div>
							</section>
						))}
					</div>
				)}
			</div>
			{uninstallDialog}
			{enableConfirmDialog}
		</div>
	);
}
