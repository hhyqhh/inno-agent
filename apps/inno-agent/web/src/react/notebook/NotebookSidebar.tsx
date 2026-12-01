import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { PanelLeftClose, RefreshCw, Search, Trash2, X } from "lucide-react";
import { notebookStore } from "../../stores/notebook-store.js";
import type { WikiPageType } from "../../types/wiki.js";
import { useStoreSnapshot } from "../hooks.js";
import { Button, IconButton, Input, promptConfirm, Spinner } from "../ui/index.js";

const FILTER_TYPES: (WikiPageType | "all")[] = ["all", "source", "entity", "concept", "query", "comparison", "synthesis", "analysis"];

function typeColor(type?: WikiPageType): string {
	switch (type) {
		case "source":
		case "source-summary":
			return "bg-[var(--inno-accent-soft)] text-[var(--inno-accent)]";
		case "entity":
			return "bg-[var(--inno-success-bg)] text-[var(--inno-success)]";
		case "concept":
			return "bg-[var(--inno-warning-bg)] text-[var(--inno-warning)]";
		case "query":
		case "comparison":
		case "synthesis":
		case "analysis":
			return "bg-[var(--inno-accent-soft)] text-[var(--inno-accent)]";
		default:
			return "bg-[var(--inno-surface-muted)] text-[var(--inno-text-muted)]";
	}
}

export interface NotebookSidebarProps {
	/** Called after a page is selected (e.g. navigate to notebook & close preview). */
	onSelectPage?: (path: string) => void;
	/** Optional collapse button handler (used in browser / narrow drawer layouts). */
	onCollapse?: () => void;
	/** Show the collapse button in the header (true for browser / narrow drawer). */
	showCollapseButton?: boolean;
}

export function NotebookSidebar({
	onSelectPage,
	onCollapse,
	showCollapseButton = false,
}: NotebookSidebarProps) {
	const { t } = useTranslation();
	const [listScrolled, setListScrolled] = useState(false);

	const state = useStoreSnapshot(notebookStore, () => ({
		pages: notebookStore.filteredPages,
		totalPages: notebookStore.pages.length,
		filterType: notebookStore.filterType,
		searchQuery: notebookStore.searchQuery,
		currentPagePath: notebookStore.currentPage?.path ?? null,
		selectedNodeId: notebookStore.selectedNodeId,
		isLoadingPages: notebookStore.isLoadingPages,
		isDeletingPage: notebookStore.isDeletingPage,
	}));

	useEffect(() => {
		if (notebookStore.pages.length === 0 && !notebookStore.isLoadingPages) {
			void notebookStore.loadPages();
		}
	}, []);

	async function handleDelete(path: string, title: string) {
		const ok = await promptConfirm({
			message: t("notebook.delete.confirm", { title }),
			confirmLabel: t("common.delete", "删除"),
			danger: true,
		});
		if (!ok) return;
		try {
			await notebookStore.deletePage(path);
		} catch {
			// store logs the error; nothing else to do
		}
	}

	function handleSelect(path: string) {
		void notebookStore.selectPage(path);
		onSelectPage?.(path);
	}

	return (
		<div className="inno-sidebar-scope flex h-full min-h-0 flex-col overflow-hidden bg-[var(--inno-sidebar-panel-bg,var(--inno-sidebar-bg))]">
			{/* Header aligned with SessionSidebar */}
			<div className="inno-sidebar-header px-3 pt-2.5 pb-2">
				<div className="flex items-center justify-between gap-2">
					<h1 className="min-w-0 truncate text-base font-semibold tracking-tight text-[var(--inno-text)]">
						{t("notebook.title")}
					</h1>
					<div className="flex shrink-0 items-center gap-1">
						<IconButton
							size="xs"
							title={t("common.refresh", "刷新")}
							aria-label={t("common.refresh", "刷新")}
							disabled={state.isLoadingPages}
							onClick={() => void notebookStore.loadAll()}
						>
							<RefreshCw size={14} className={state.isLoadingPages ? "animate-spin" : undefined} />
						</IconButton>
						{showCollapseButton && onCollapse ? (
							<IconButton
								size="xs"
								title={t("common.collapseSidebar", "Collapse sidebar")}
								aria-label={t("common.collapseSidebar", "Collapse sidebar")}
								onClick={onCollapse}
							>
								<PanelLeftClose size={14} />
							</IconButton>
						) : null}
					</div>
				</div>
			</div>

			{/* Search input */}
			<div className="px-2.5 pb-2">
				<div className="relative">
					<Search
						size={14}
						aria-hidden="true"
						className="inno-ui-input-leading-adornment"
					/>
					<Input
						size="sm"
						hasLeadingAdornment
						hasTrailingAdornment={Boolean(state.searchQuery)}
						className="w-full min-w-0 rounded-lg bg-[var(--inno-surface)] text-[13px]"
						placeholder={t("notebook.search") ?? ""}
						value={state.searchQuery}
						onChange={(event) => notebookStore.setSearchQuery(event.target.value)}
					/>
					{state.searchQuery ? (
						<IconButton
							size="compact"
							className="absolute right-1.5 top-1/2 -translate-y-1/2"
							title={t("common.clear", "清空")}
							aria-label={t("common.clear", "清空")}
							onClick={() => notebookStore.setSearchQuery("")}
						>
							<X size={12} />
						</IconButton>
					) : null}
				</div>
			</div>

			{/* Compact type filter pills */}
			<div className="flex flex-wrap gap-1 px-2.5 pb-2">
				{FILTER_TYPES.map((type) => {
					const active = state.filterType === type;
					return (
						<Button
							key={type}
							variant={active ? "primary" : "ghost"}
							size="compact"
							shape="pill"
							className={`inno-filter-button inno-notebook-filter-button${active ? "" : " inno-notebook-filter-button--idle"}`}
							aria-pressed={active}
							onClick={() => notebookStore.setFilterType(type)}
						>
							{t(`notebook.filter.${type}`, { defaultValue: type })}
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
					className="h-full overflow-y-auto px-2 pt-0.5 pb-[var(--inno-scroll-bottom-fade-size)] sidebar-scroll inno-scroll-bottom-fade"
					onScroll={(event) => {
						const scrolled = event.currentTarget.scrollTop > 0;
						if (scrolled !== listScrolled) setListScrolled(scrolled);
					}}
				>
					{state.isLoadingPages && state.totalPages === 0 ? (
						<div className="flex items-center justify-center py-8">
							<Spinner size={16} className="text-[var(--inno-border-strong)]" />
						</div>
					) : state.pages.length === 0 ? (
						<p className="inno-sidebar-text px-2 py-8 text-center text-[var(--inno-text-subtle)]">
							{t("notebook.noPages")}
						</p>
					) : (
						<div className="flex flex-col">
							{state.pages.map((page) => {
								const selected = state.currentPagePath === page.path || state.selectedNodeId === page.path;
								const title = page.frontmatter?.title || page.path;
								return (
									<div
										key={page.path}
										data-notebook-page={page.path}
										role="button"
										tabIndex={0}
										aria-current={selected ? "page" : undefined}
										className={`group/card relative mb-0.5 w-full cursor-pointer select-none rounded-lg border px-2 py-[6px] text-left transition-colors duration-150 ${
											selected
												? "border-transparent bg-[var(--inno-sidebar-active)]"
												: "border-transparent hover:bg-[var(--inno-surface-muted)]"
										}`}
										onClick={() => handleSelect(page.path)}
										onKeyDown={(event) => {
											if (event.target !== event.currentTarget) return;
											if (event.key === "Enter" || event.key === " ") {
												event.preventDefault();
												handleSelect(page.path);
											}
										}}
									>
										<div className="truncate text-[13px] font-medium leading-snug text-[var(--inno-text)]">
											{title}
										</div>
										<div className="mt-1 flex min-w-0 items-center justify-between gap-1.5">
											<span className={`shrink-0 rounded px-1.5 py-px text-[10px] font-medium leading-tight ${typeColor(page.frontmatter?.type)}`}>
												{page.frontmatter?.type
													? t(`notebook.types.${page.frontmatter.type}`, { defaultValue: page.frontmatter.type })
													: t("notebook.types.unknown")}
											</span>
											<div className="relative flex h-4 min-w-[2.5rem] shrink-0 items-center justify-end max-md:h-auto">
												{page.frontmatter?.updated ? (
													<span className="truncate text-[11px] tabular-nums text-[var(--inno-text-subtle)] transition-opacity duration-150 group-hover/card:opacity-0 max-md:hidden">
														{page.frontmatter.updated}
													</span>
												) : null}
												<IconButton
													variant="danger"
													size="compact"
													className={`pointer-events-none absolute right-0 opacity-0 transition-opacity duration-150 group-hover/card:pointer-events-auto group-hover/card:opacity-100 max-md:static max-md:pointer-events-auto max-md:opacity-100 ${state.isDeletingPage ? "pointer-events-auto opacity-100" : ""}`}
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
