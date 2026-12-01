import { useEffect, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { Network, FileText, PanelLeftClose, PanelLeftOpen, ClipboardCheck } from "lucide-react";
import { appStore } from "../stores/app-store.js";
import { DESKTOP_SIDEBAR_MIN_WIDTH, getMaximumSidebarWidth } from "../stores/app-layout.js";
import { notebookStore } from "../stores/notebook-store.js";
import { useStoreSnapshot } from "./hooks.js";
import { getTabTriggerId, IconButton, ResizeHandle, TabPanel, Tabs } from "./ui/index.js";
import { GraphView } from "./notebook/GraphView.js";
import { NotebookSidebar } from "./notebook/NotebookSidebar.js";
import { PageView } from "./notebook/PageView.js";
import { ReviewView } from "./notebook/ReviewView.js";

export interface NotebookProps {
	/**
	 * When rendered inside the desktop shell, SessionSidebar owns the shared
	 * pinned/preview sidebar panel and outer frame, so Notebook renders only
	 * the main content column.
	 */
	desktopManagedSidebar?: boolean;
}

export function Notebook({ desktopManagedSidebar = false }: NotebookProps = {}) {
	const { t } = useTranslation();
	const [sidebarOpen, setSidebarOpen] = useState(
		() => typeof window === "undefined" || !window.matchMedia("(max-width: 767px)").matches,
	);
	const [sidebarResizing, setSidebarResizing] = useState(false);
	const sidebarState = useStoreSnapshot(appStore, () => ({
		sidebarWidth: appStore.sidebarWidth,
		sidebarCollapsed: appStore.sidebarCollapsed,
	}));
	const { sidebarWidth } = sidebarState;
	const isSidebarCollapsed = desktopManagedSidebar ? sidebarState.sidebarCollapsed : !sidebarOpen;
	const state = useStoreSnapshot(notebookStore, () => ({
		view: notebookStore.view,
		currentPagePath: notebookStore.currentPage?.path ?? null,
		reviews: notebookStore.reviews,
	}));

	useEffect(() => {
		void notebookStore.loadAll();
	}, []);

	useEffect(() => {
		if (desktopManagedSidebar) return;
		const narrowScreen = window.matchMedia("(max-width: 767px)");
		const closeSidebarOnNarrowScreen = (event: MediaQueryListEvent) => {
			if (event.matches) setSidebarOpen(false);
		};
		narrowScreen.addEventListener("change", closeSidebarOnNarrowScreen);
		return () => narrowScreen.removeEventListener("change", closeSidebarOnNarrowScreen);
	}, [desktopManagedSidebar]);

	const toggleSidebar = () => {
		if (desktopManagedSidebar) {
			appStore.toggleSidebar();
		} else {
			setSidebarOpen((v) => !v);
		}
	};

	const mainSection = (
		<section className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--inno-chat-bg)]">
			<div className="@container flex h-10 shrink-0 items-center gap-2 border-b border-[var(--inno-border)] px-3">
				<IconButton
					size="xs"
					className="shrink-0"
					onClick={toggleSidebar}
					title={isSidebarCollapsed ? t("common.expandSidebar", "Expand sidebar") : t("common.collapseSidebar", "Collapse sidebar")}
					aria-label={isSidebarCollapsed ? t("common.expandSidebar", "Expand sidebar") : t("common.collapseSidebar", "Collapse sidebar")}
				>
					{isSidebarCollapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
				</IconButton>
				<Tabs
					id="notebook-view"
					className="inno-notebook-tabs"
					value={state.view}
					onValueChange={(view) => notebookStore.setView(view)}
					ariaLabel={t("notebook.view.label")}
					size="sm"
					items={[
						{
							value: "page",
							ariaLabel: t("notebook.view.page"),
							title: t("notebook.view.page"),
							label: <><FileText size={14} /><span className="hidden @[360px]:inline">{t("notebook.view.page")}</span></>,
						},
						{
							value: "graph",
							ariaLabel: t("notebook.view.graph"),
							title: t("notebook.view.graph"),
							label: <><Network size={14} /><span className="hidden @[360px]:inline">{t("notebook.view.graph")}</span></>,
						},
						{
							value: "reviews",
							ariaLabel: t("notebook.reviews.title"),
							title: t("notebook.reviews.title"),
							label: <><ClipboardCheck size={14} /><span className="hidden @[360px]:inline">{t("notebook.reviews.title")}</span>{state.reviews.length > 0 ? <span className="text-[10px]">{state.reviews.length}</span> : null}</>,
						},
					]}
				/>
				<div className="ml-auto truncate pl-2 text-xs text-[var(--inno-text-subtle)]">{state.currentPagePath ?? ""}</div>
			</div>
			<TabPanel
				id="notebook-view-panel"
				labelledBy={getTabTriggerId("notebook-view", state.view)}
				className={`min-h-0 flex-1 ${state.view === "graph" ? "overflow-hidden" : "inno-stable-scroll overflow-auto"}`}
			>
				{state.view === "graph"
					? <GraphView />
					: state.view === "reviews"
						? <ReviewView reviews={state.reviews} onOpenPage={(path) => void notebookStore.selectPage(path)} />
						: <PageView sidebarCollapsed={isSidebarCollapsed} />}
			</TabPanel>
		</section>
	);

	if (desktopManagedSidebar) {
		return mainSection;
	}

	const maxSidebarWidth = getMaximumSidebarWidth(typeof window === "undefined" ? 1440 : window.innerWidth, 0, false);

	return (
		<div
			className={`relative grid h-full min-h-0 overflow-hidden max-md:grid-cols-[minmax(0,1fr)] ${sidebarResizing ? "" : "transition-[grid-template-columns] duration-[220ms] ease-[cubic-bezier(0.4,0,0.2,1)]"}`}
			style={{
				gridTemplateColumns: sidebarOpen ? `${sidebarWidth}px minmax(0, 1fr)` : "0px minmax(0, 1fr)",
			} as CSSProperties}
		>
			<aside
				aria-label={t("notebook.title")}
				aria-hidden={!sidebarOpen}
				className={`relative flex h-full min-h-0 flex-col overflow-hidden border-r border-[var(--inno-border)] bg-[var(--inno-sidebar-bg)] max-md:absolute max-md:inset-y-0 max-md:left-0 max-md:z-20 max-md:w-[min(280px,82vw)] max-md:shadow-[var(--inno-shadow-soft)] ${sidebarOpen ? "opacity-100" : "pointer-events-none border-r-0 opacity-0 max-md:hidden"}`}
			>
				<div
					className="h-full min-h-0"
					style={{ width: `${sidebarWidth}px`, minWidth: `${sidebarWidth}px` }}
				>
					<NotebookSidebar
						showCollapseButton
						onCollapse={() => setSidebarOpen(false)}
						onSelectPage={() => {
							if (typeof window !== "undefined" && window.matchMedia("(max-width: 767px)").matches) {
								setSidebarOpen(false);
							}
						}}
					/>
				</div>
				{sidebarOpen ? (
					<div className="max-md:hidden">
						<ResizeHandle
							value={sidebarWidth}
							min={DESKTOP_SIDEBAR_MIN_WIDTH}
							max={maxSidebarWidth}
							onValueChange={(width) => appStore.setSidebarWidth(width)}
							onResizeStart={() => setSidebarResizing(true)}
							onResizeEnd={() => setSidebarResizing(false)}
							aria-label={t("sidebar.resize")}
						/>
					</div>
				) : null}
			</aside>
			{sidebarOpen ? (
				<div
					aria-hidden="true"
					className="hidden max-md:fixed max-md:inset-0 max-md:z-10 max-md:block max-md:bg-black/20"
					onClick={() => setSidebarOpen(false)}
				/>
			) : null}
			<div className="min-h-0 min-w-0 max-md:col-start-1 max-md:row-start-1">
				{mainSection}
			</div>
		</div>
	);
}
