import { Suspense, useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useAppStore } from "../stores/app-store.js";
import { DESKTOP_SIDEBAR_MIN_WIDTH, getMaximumSidebarWidth } from "../stores/app-layout.js";
import { useNotebookStore, type NotebookView } from "../stores/notebook-store.js";
import {
	IconButton,
	PanelErrorBoundary,
	promptConfirm,
	retryableLazy,
	TabPanel,
	Tooltip,
	workbenchPageTabClass,
	WorkbenchPageTabCount,
} from "./ui/index.js";
import { SidebarWidthResizeHandle } from "./sidebar/SidebarChrome.js";
import { NotebookSidebar } from "./notebook/NotebookSidebar.js";
import { PageView } from "./notebook/PageView.js";
import { ReviewView } from "./notebook/ReviewView.js";

const GraphView = retryableLazy(() => import("./notebook/GraphView.js").then((mod) => ({ default: mod.GraphView })));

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
	const [sidebarDragCollapsed, setSidebarDragCollapsed] = useState(false);
	const [sidebarDragRestoring, setSidebarDragRestoring] = useState(false);
	const sidebarRestoreTimerRef = useRef<number | null>(null);
	const [headerCenterHost, setHeaderCenterHost] = useState<HTMLDivElement | null>(null);
	const [headerActionsHost, setHeaderActionsHost] = useState<HTMLDivElement | null>(null);
	const gridRef = useRef<HTMLDivElement | null>(null);
	const notebookSidebarWidthRef = useRef(useAppStore.getState().sidebarWidth);
	const desktopSidebarCollapsed = useAppStore((s) => (desktopManagedSidebar ? s.sidebarCollapsed : false));
	const isSidebarCollapsed = desktopManagedSidebar ? desktopSidebarCollapsed : !sidebarOpen;

	useEffect(() => {
		if (desktopManagedSidebar) return;
		let prevWidth = useAppStore.getState().sidebarWidth;
		notebookSidebarWidthRef.current = prevWidth;
		gridRef.current?.style.setProperty("--notebook-sidebar-w", `${prevWidth}px`);
		return useAppStore.subscribe((state) => {
			if (state.sidebarWidth === prevWidth) return;
			prevWidth = state.sidebarWidth;
			notebookSidebarWidthRef.current = prevWidth;
			gridRef.current?.style.setProperty("--notebook-sidebar-w", `${prevWidth}px`);
		});
	}, [desktopManagedSidebar]);

	useEffect(() => () => {
		if (sidebarRestoreTimerRef.current !== null) window.clearTimeout(sidebarRestoreTimerRef.current);
	}, []);

	const handleSidebarCollapsePreview = useCallback((collapsed: boolean) => {
		if (sidebarRestoreTimerRef.current !== null) {
			window.clearTimeout(sidebarRestoreTimerRef.current);
			sidebarRestoreTimerRef.current = null;
		}
		if (collapsed) {
			setSidebarDragRestoring(false);
			setSidebarDragCollapsed(true);
			return;
		}
		setSidebarDragCollapsed(false);
		setSidebarDragRestoring(true);
		sidebarRestoreTimerRef.current = window.setTimeout(() => {
			sidebarRestoreTimerRef.current = null;
			setSidebarDragRestoring(false);
		}, 230);
	}, []);

	const previewNotebookSidebarWidth = useCallback((width: number) => {
		notebookSidebarWidthRef.current = width;
		gridRef.current?.style.setProperty("--notebook-sidebar-w", `${width}px`);
	}, []);
	const commitNotebookSidebarWidth = useCallback((width: number) => {
		notebookSidebarWidthRef.current = width;
		useAppStore.getState().setSidebarWidth(width);
	}, []);
	const getMaxNotebookSidebarWidth = useCallback(
		() => getMaximumSidebarWidth(typeof window === "undefined" ? 1440 : window.innerWidth, 0, false),
		[],
	);
	const state = useNotebookStore(
		useShallow((s) => ({
			view: s.view,
			currentPagePath: s.currentPage?.path ?? null,
			reviews: s.reviews,
			isEditing: s.isEditing,
		})),
	);

	// Keep GraphView mounted once visited so switching sub-tabs inside Notebook
	// does not destroy and recreate Cytoscape every time.
	const [hasVisitedGraph, setHasVisitedGraph] = useState(() => state.view === "graph");
	useEffect(() => {
		if (state.view === "graph" && !hasVisitedGraph) {
			setHasVisitedGraph(true);
		}
	}, [state.view, hasVisitedGraph]);

	useEffect(() => {
		void useNotebookStore.getState().loadAll();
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

	async function switchView(next: NotebookView) {
		if (next === state.view) return;
		const notebook = useNotebookStore.getState();
		if (notebook.hasUnsavedChanges()) {
			const ok = await promptConfirm({
				message: t("notebook.page.unsavedConfirm", "当前笔记有未保存的修改，确定放弃并离开吗？"),
				confirmLabel: t("common.confirm", "确定"),
				danger: true,
			});
			if (!ok) return;
			notebook.cancelEditing();
		}
		notebook.setView(next);
	}

	const tabs: Array<{ value: NotebookView; label: string; count?: number }> = [
		{ value: "page", label: t("notebook.view.page") },
		{ value: "graph", label: t("notebook.view.graph") },
		{ value: "reviews", label: t("notebook.reviews.title"), count: state.reviews.length },
	];

	const toggleSidebar = () => {
		if (desktopManagedSidebar) {
			useAppStore.getState().toggleSidebar();
		} else {
			setSidebarOpen((prev) => !prev);
		}
	};

	const mainSection = (
		<section className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-[var(--inno-chat-bg)]">
			{/* Topbar aligned with WorkbenchPage (SkillsPanel / JobsPanel): text-base tabs, feathered bottom edge */}
			<div
				data-testid="notebook-topbar"
				className="relative z-20 @container flex min-h-[52px] shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 bg-[var(--inno-chat-bg)] px-5 py-2"
			>
				<div className="order-1 flex max-w-full shrink-0 items-center gap-3">
					<Tooltip
						label={isSidebarCollapsed ? t("common.expandSidebar", "展开侧边栏") : t("common.collapseSidebar", "收起侧边栏")}
						side="bottom"
					>
						<IconButton
							size="xs"
							shape="pill"
							className="shrink-0"
							onClick={toggleSidebar}
							aria-label={isSidebarCollapsed ? t("common.expandSidebar", "展开侧边栏") : t("common.collapseSidebar", "收起侧边栏")}
						>
							{isSidebarCollapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
						</IconButton>
					</Tooltip>

					<div role="tablist" aria-label={t("notebook.view.label")} className="flex min-w-0 items-center gap-6 overflow-x-auto">
						{tabs.map((tab) => {
							const active = state.view === tab.value;
							return (
								<button
									key={tab.value}
									id={`notebook-tab-${tab.value}`}
									type="button"
									role="tab"
									aria-selected={active}
									aria-controls="notebook-view-panel"
									onClick={() => void switchView(tab.value)}
									className={workbenchPageTabClass(active)}
								>
									<span>{tab.label}</span>
									<WorkbenchPageTabCount count={tab.count} />
								</button>
							);
						})}
					</div>
				</div>

				{/* Optional middle slot (e.g. ReviewView filters: centered on row 1 when wide, full-width row 2 when narrow) */}
				<div ref={setHeaderCenterHost} data-testid="notebook-header-center" className="contents" />

				{/* Right-aligned contextual actions portaled by active view (PageView / GraphView / ReviewView) */}
				<div
					ref={setHeaderActionsHost}
					data-testid="notebook-header-actions"
					className="order-2 ml-auto flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2.5 empty:hidden"
				/>

				{/* Pure soft downward feathering fade — hidden in Markdown edit mode so the editor toolbar stays crisp */}
				{!(state.view === "page" && state.isEditing) ? (
					<div
						aria-hidden="true"
						className="pointer-events-none absolute inset-x-0 top-full h-6"
						style={{
							background: "linear-gradient(to bottom, var(--inno-chat-bg) 0%, color-mix(in srgb, var(--inno-chat-bg) 72%, transparent) 40%, transparent 100%)",
						}}
					/>
				) : null}
			</div>

			<TabPanel
				id="notebook-view-panel"
				labelledBy={`notebook-tab-${state.view}`}
				className="relative min-h-0 flex-1 overflow-hidden"
			>
				<PanelErrorBoundary resetKey={state.view}>
					{hasVisitedGraph ? (
						<div className={state.view === "graph" ? "h-full w-full" : "hidden"}>
							<Suspense fallback={null}>
								<GraphView active={state.view === "graph"} headerActionsHost={headerActionsHost} />
							</Suspense>
						</div>
					) : null}
					{state.view === "reviews" ? (
						<ReviewView
							reviews={state.reviews}
							headerCenterHost={headerCenterHost}
							headerActionsHost={headerActionsHost}
							onOpenPage={(path) => void useNotebookStore.getState().selectPage(path)}
						/>
					) : state.view === "page" ? (
						<PageView sidebarCollapsed={isSidebarCollapsed} headerActionsHost={headerActionsHost} />
					) : null}
				</PanelErrorBoundary>
			</TabPanel>
		</section>
	);

	if (desktopManagedSidebar) {
		return mainSection;
	}

	const sidebarVisuallyOpen = sidebarOpen && !sidebarDragCollapsed;
	const freezeSidebarTransition = sidebarResizing && !sidebarDragCollapsed && !sidebarDragRestoring;

	return (
		<div
			ref={gridRef}
			data-sidebar-drag-collapsed={sidebarDragCollapsed ? "" : undefined}
			className={`relative grid h-full min-h-0 overflow-hidden max-md:grid-cols-[minmax(0,1fr)] ${freezeSidebarTransition ? "" : "transition-[grid-template-columns] duration-[220ms] ease-[cubic-bezier(0.4,0,0.2,1)]"}`}
			style={{
				"--notebook-sidebar-w": `${notebookSidebarWidthRef.current}px`,
				gridTemplateColumns: sidebarVisuallyOpen ? "var(--notebook-sidebar-w) minmax(0, 1fr)" : "0px minmax(0, 1fr)",
			} as CSSProperties}
		>
			<aside
				aria-label={t("notebook.title")}
				aria-hidden={!sidebarVisuallyOpen}
				className={`relative flex h-full min-h-0 flex-col border-r border-[var(--inno-border)] bg-[var(--inno-sidebar-bg)] max-md:absolute max-md:inset-y-0 max-md:left-0 max-md:z-20 max-md:w-[min(280px,82vw)] max-md:shadow-[var(--inno-shadow-soft)] ${sidebarVisuallyOpen ? "overflow-visible opacity-100" : "pointer-events-none overflow-hidden border-r-0 opacity-0 max-md:hidden"}`}
			>
				<div
					className="h-full min-h-0 overflow-hidden"
					style={{ width: "var(--notebook-sidebar-w)", minWidth: "var(--notebook-sidebar-w)" }}
				>
					<NotebookSidebar
						showCollapseButton
						visible={sidebarVisuallyOpen}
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
						<SidebarWidthResizeHandle
							min={DESKTOP_SIDEBAR_MIN_WIDTH}
							max={getMaxNotebookSidebarWidth}
							onValueChange={previewNotebookSidebarWidth}
							onValueCommit={commitNotebookSidebarWidth}
							onCollapsePreviewChange={handleSidebarCollapsePreview}
							onCollapse={() => {
								if (sidebarRestoreTimerRef.current !== null) {
									window.clearTimeout(sidebarRestoreTimerRef.current);
									sidebarRestoreTimerRef.current = null;
								}
								setSidebarDragCollapsed(false);
								setSidebarDragRestoring(false);
								setSidebarOpen(false);
								previewNotebookSidebarWidth(useAppStore.getState().sidebarWidth);
							}}
							onResizeStart={() => setSidebarResizing(true)}
							onResizeEnd={() => {
								if (sidebarRestoreTimerRef.current !== null) {
									window.clearTimeout(sidebarRestoreTimerRef.current);
									sidebarRestoreTimerRef.current = null;
								}
								setSidebarDragRestoring(false);
								setSidebarResizing(false);
							}}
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
