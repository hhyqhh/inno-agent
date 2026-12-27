import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { PanelLeftClose, RefreshCw, Search, Trash2, X } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { filterNotebookPages, useNotebookStore, type NotebookView } from "../../stores/notebook-store.js";
import type { WikiPageSummary, WikiPageType } from "../../types/wiki.js";
import { Button, IconButton, Input, promptConfirm, Spinner } from "../ui/index.js";
import { getTypeBadgeStyle, getTypeColor, graphCategory, SIDEBAR_FILTER_TYPES } from "./wiki-type-meta.js";

const HIDDEN_SIDEBAR_STATE = {
	allPages: [] as WikiPageSummary[],
	filterType: "all" as WikiPageType | "all",
	searchQuery: "",
	currentPagePath: null as string | null,
	selectedNodeId: null as string | null,
	view: "page" as NotebookView,
	isLoadingPages: false,
	isDeletingPage: false,
};

export interface NotebookSidebarProps {
	/** Called after a page is selected (e.g. navigate to notebook & close preview). */
	onSelectPage?: (path: string) => void;
	/** Optional collapse button handler (used in browser / narrow drawer layouts). */
	onCollapse?: () => void;
	/** Show the collapse button in the header (true for browser / narrow drawer). */
	showCollapseButton?: boolean;
	/** When false (hidden desktop preview), pause store subscription to avoid background re-renders. */
	visible?: boolean;
}

export function NotebookSidebar({
	onSelectPage,
	onCollapse,
	showCollapseButton = false,
	visible = true,
}: NotebookSidebarProps) {
	const { t } = useTranslation();
	const [listScrolled, setListScrolled] = useState(false);
	const listScrollRef = useRef<HTMLDivElement | null>(null);
	const lastRevealedPathRef = useRef<string | null>(null);

	const state = useNotebookStore(
		useShallow((s) =>
			visible
				? {
					allPages: s.pages,
					filterType: s.filterType,
					searchQuery: s.searchQuery,
					currentPagePath: s.currentPage?.path ?? null,
					selectedNodeId: s.selectedNodeId,
					view: s.view,
					isLoadingPages: s.isLoadingPages,
					isDeletingPage: s.isDeletingPage,
				}
				: HIDDEN_SIDEBAR_STATE,
		),
	);

	const pages = useMemo(
		() => filterNotebookPages(state.allPages, state.filterType, state.searchQuery),
		[state.allPages, state.filterType, state.searchQuery],
	);
	const totalPages = state.allPages.length;

	const typeCounts = useMemo(() => {
		const counts: Record<string, number> = { all: state.allPages.length };
		for (const page of state.allPages) {
			const cat = graphCategory(page.frontmatter?.type);
			counts[cat] = (counts[cat] ?? 0) + 1;
		}
		return counts;
	}, [state.allPages]);

	const activePath = state.view === "graph"
		? state.selectedNodeId
		: (state.currentPagePath ?? state.selectedNodeId);

	useEffect(() => {
		if (!visible) {
			lastRevealedPathRef.current = null;
			return;
		}
		if (!activePath) {
			lastRevealedPathRef.current = null;
			return;
		}
		if (!pages.some((p) => p.path === activePath)) return;
		if (lastRevealedPathRef.current === activePath) return;
		lastRevealedPathRef.current = activePath;

		const scrollTargetIntoView = () => {
			const container = listScrollRef.current;
			if (!container) return;
			const rows = container.querySelectorAll<HTMLElement>("[data-notebook-page]");
			let target: HTMLElement | null = null;
			for (const row of rows) {
				if (row.dataset.notebookPage === activePath) {
					target = row;
					break;
				}
			}
			if (!target) return;

			const containerRect = container.getBoundingClientRect();
			const targetRect = target.getBoundingClientRect();
			const comfortablyVisible = containerRect.height > 0
				&& targetRect.height > 0
				&& targetRect.top >= containerRect.top
				&& targetRect.bottom <= containerRect.bottom;
			if (comfortablyVisible) return;

			const reducedMotion = typeof window !== "undefined"
				&& typeof window.matchMedia === "function"
				&& window.matchMedia("(prefers-reduced-motion: reduce)").matches;
			const behavior: ScrollBehavior = reducedMotion ? "auto" : "smooth";

			// Mirror SessionSidebar: center the selected row in the sidebar viewport,
			// clamping cleanly to the scroll bounds.
			if (containerRect.height > 0 && targetRect.height > 0 && typeof container.scrollTo === "function") {
				const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
				const targetCenterInContainer = container.scrollTop + (targetRect.top - containerRect.top) + targetRect.height / 2;
				const desiredScrollTop = targetCenterInContainer - containerRect.height / 2;
				const clampedScrollTop = Math.min(maxScrollTop, Math.max(0, desiredScrollTop));
				container.scrollTo({ top: clampedScrollTop, behavior });
			} else if (typeof target.scrollIntoView === "function") {
				target.scrollIntoView({ block: "center", behavior });
			}
		};

		let frameId: number | null = null;
		if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
			frameId = window.requestAnimationFrame(() => {
				frameId = null;
				scrollTargetIntoView();
			});
		} else {
			scrollTargetIntoView();
		}
		return () => {
			if (frameId !== null) window.cancelAnimationFrame(frameId);
		};
	}, [visible, activePath, pages]);

	useEffect(() => {
		const notebook = useNotebookStore.getState();
		if (visible && notebook.pages.length === 0 && !notebook.isLoadingPages) {
			void notebook.loadPages();
		}
	}, [visible]);

	async function confirmDiscardIfDirty(): Promise<boolean> {
		if (!useNotebookStore.getState().hasUnsavedChanges()) return true;
		return promptConfirm({
			message: t("notebook.page.unsavedConfirm", "当前笔记有未保存的修改，确定放弃并切换吗？"),
			confirmLabel: t("common.confirm", "确定"),
			danger: true,
		});
	}

	async function handleDelete(path: string, title: string) {
		const ok = await promptConfirm({
			message: t("notebook.delete.confirm", { title }),
			confirmLabel: t("common.delete", "删除"),
			danger: true,
		});
		if (!ok) return;
		try {
			await useNotebookStore.getState().deletePage(path);
		} catch {
			// store logs the error; nothing else to do
		}
	}

	function handleSelect(path: string, forceOpenPage = false) {
		const notebook = useNotebookStore.getState();
		if (!forceOpenPage && notebook.view === "graph") {
			notebook.selectNode(path);
			onSelectPage?.(path);
			return;
		}
		if (notebook.currentPage?.path !== path && notebook.hasUnsavedChanges()) {
			void confirmDiscardIfDirty().then((ok) => {
				if (!ok) return;
				void useNotebookStore.getState().selectPage(path);
				onSelectPage?.(path);
			});
			return;
		}
		void notebook.selectPage(path);
		onSelectPage?.(path);
	}

	const isFiltered = state.filterType !== "all" || Boolean(state.searchQuery.trim());

	return (
		<div className="inno-sidebar-scope flex h-full min-h-0 flex-col overflow-hidden bg-[var(--inno-sidebar-panel-bg,var(--inno-sidebar-bg))]">
			{/* Compact search + action toolbar (title moved to persistent Notebook topbar) */}
			<div className="flex items-center gap-1.5 px-2.5 pt-2.5 pb-2">
				<div className="relative min-w-0 flex-1">
					<Search
						size={14}
						aria-hidden="true"
						className="inno-ui-input-leading-adornment pointer-events-none absolute left-2 top-1/2 z-[1] -translate-y-1/2 text-inno-text-subtle"
					/>
					<Input
						size="sm"
						hasLeadingAdornment
						hasTrailingAdornment={Boolean(state.searchQuery)}
						className="w-full min-w-0 rounded-full bg-[var(--inno-surface)] text-xs"
						placeholder={t("notebook.search") ?? ""}
						value={state.searchQuery}
						onChange={(event) => useNotebookStore.getState().setSearchQuery(event.target.value)}
					/>
					{state.searchQuery ? (
						<IconButton
							size="compact"
							shape="pill"
							className="absolute right-1.5 top-1/2 -translate-y-1/2"
							title={t("common.clear", "清空")}
							aria-label={t("common.clear", "清空")}
							onClick={() => useNotebookStore.getState().setSearchQuery("")}
						>
							<X size={12} />
						</IconButton>
					) : null}
				</div>
				<div className="flex shrink-0 items-center gap-0.5">
					<IconButton
						size="xs"
						shape="pill"
						title={t("common.refresh", "刷新")}
						aria-label={t("common.refresh", "刷新")}
						disabled={state.isLoadingPages}
						onClick={() => void useNotebookStore.getState().loadAll({ force: true })}
					>
						<RefreshCw size={14} className={state.isLoadingPages ? "animate-spin" : undefined} />
					</IconButton>
					{showCollapseButton && onCollapse ? (
						<IconButton
							size="xs"
							shape="pill"
							title={t("common.collapseSidebar", "Collapse sidebar")}
							aria-label={t("common.collapseSidebar", "Collapse sidebar")}
							onClick={onCollapse}
						>
							<PanelLeftClose size={14} />
						</IconButton>
					) : null}
				</div>
			</div>

			{/* Lightweight filter pills aligned with SkillsPanel / JobsPanel (secondary active, ghost idle) */}
			<div className="flex flex-wrap gap-1 px-2.5 pb-2">
				{SIDEBAR_FILTER_TYPES.map((type) => {
					const active = state.filterType === type;
					const label = t(`notebook.filter.${type}`, { defaultValue: type });
					const count = typeCounts[type] ?? 0;
					return (
						<Button
							key={type}
							variant={active ? "secondary" : "ghost"}
							size="compact"
							shape="pill"
							className={`inno-filter-button shrink-0 gap-1 !px-2.5 text-xs ${
								active
									? "text-[var(--inno-text)]"
									: "text-[var(--inno-text-subtle)] hover:text-[var(--inno-text)]"
							}`}
							aria-label={label}
							aria-pressed={active}
							onClick={() => useNotebookStore.getState().setFilterType(type)}
						>
							{type !== "all" ? (
								<span
									aria-hidden="true"
									className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
									style={{ backgroundColor: getTypeColor(type) }}
								/>
							) : null}
							<span>{label}</span>
							{count > 0 ? (
								<span aria-hidden="true" className="tabular-nums opacity-60">
									{count}
								</span>
							) : null}
						</Button>
					);
				})}
			</div>

			{/* Page list aligned with SessionCard rows */}
			<div className="relative min-h-0 flex-1">
				{listScrolled ? (
					<div
						aria-hidden="true"
						className="pointer-events-none absolute inset-x-0 top-0 z-10 h-px bg-[var(--inno-border)]"
					/>
				) : null}
				<div
					ref={listScrollRef}
					className="h-full overflow-y-auto px-2 pt-0.5 pb-[var(--inno-scroll-bottom-fade-size)] sidebar-scroll inno-scroll-bottom-fade"
					onScroll={(event) => {
						const scrolled = event.currentTarget.scrollTop > 0;
						if (scrolled !== listScrolled) setListScrolled(scrolled);
					}}
				>
					{state.isLoadingPages && totalPages === 0 ? (
						<div className="flex items-center justify-center py-8">
							<Spinner size={16} className="text-[var(--inno-border-strong)]" />
						</div>
					) : pages.length === 0 ? (
						<div className="flex flex-col items-center gap-2 px-3 py-10 text-center">
							<p className="text-xs text-[var(--inno-text-subtle)]">
								{isFiltered ? t("notebook.noMatchingPages", "当前筛选条件下暂无笔记") : t("notebook.noPages")}
							</p>
							{isFiltered ? (
								<Button
									variant="secondary"
									size="xs"
									shape="pill"
									onClick={() => {
										const notebook = useNotebookStore.getState();
										notebook.setFilterType("all");
										notebook.setSearchQuery("");
									}}
								>
									{t("notebook.clearFilters", "清空筛选")}
								</Button>
							) : null}
						</div>
					) : (
						<div className="flex flex-col">
							{pages.map((page) => {
								const selected = state.view === "graph"
									? state.selectedNodeId === page.path
									: state.currentPagePath === page.path || state.selectedNodeId === page.path;
								const title = page.frontmatter?.title || page.path;
								const badgeStyle = getTypeBadgeStyle(page.frontmatter?.type);
								const dotColor = getTypeColor(page.frontmatter?.type);
								return (
									<div
										key={page.path}
										data-notebook-page={page.path}
										className={`group/card relative mb-0.5 flex w-full items-stretch rounded-lg transition-colors duration-150 ${
											selected
												? "bg-[var(--inno-sidebar-active)]"
												: "hover:bg-[var(--inno-surface-muted)]"
										}`}
									>
										<button
											type="button"
											aria-current={selected ? "page" : undefined}
											className="min-w-0 flex-1 cursor-pointer select-none rounded-lg px-2.5 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--inno-accent)]"
											onClick={() => void handleSelect(page.path, false)}
											onDoubleClick={() => void handleSelect(page.path, true)}
										>
											<div className="truncate text-sm font-medium leading-snug text-[var(--inno-text)]">
												{title}
											</div>
											<div className="mt-1 flex min-w-0 items-center justify-between gap-2">
												<span
													className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs font-medium leading-tight"
													style={badgeStyle}
												>
													<span
														aria-hidden="true"
														className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
														style={{ backgroundColor: dotColor }}
													/>
													{page.frontmatter?.type
														? t(`notebook.types.${page.frontmatter.type}`, { defaultValue: page.frontmatter.type })
														: t("notebook.types.unknown")}
												</span>
												{page.frontmatter?.updated ? (
													<span className="truncate text-xs tabular-nums text-[var(--inno-text-subtle)] transition-opacity duration-150 group-hover/card:opacity-0 group-focus-within/card:opacity-0 max-md:hidden">
														{page.frontmatter.updated}
													</span>
												) : null}
											</div>
										</button>
										<div className="pointer-events-none absolute right-2 bottom-2 opacity-0 transition-opacity duration-150 group-hover/card:pointer-events-auto group-hover/card:opacity-100 group-focus-within/card:pointer-events-auto group-focus-within/card:opacity-100 max-md:pointer-events-auto max-md:opacity-100">
											<IconButton
												variant="danger"
												size="compact"
												shape="pill"
												title={t("notebook.delete.button")}
												aria-label={t("notebook.delete.button")}
												disabled={state.isDeletingPage}
												onClick={(event) => {
													event.stopPropagation();
													void handleDelete(page.path, title);
												}}
											>
												<Trash2 size={12} />
											</IconButton>
										</div>
									</div>
								);
							})}
						</div>
					)}
				</div>
			</div>
		</div>
	);
}
