import { Check, FileEdit, Folder, Globe, LayoutGrid, List, Search, SlidersHorizontal, X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { IconButton, Popover, PopoverContent, PopoverTrigger, Tooltip } from "../ui/index.js";
import { FILE_FILTERS, type FileFilter } from "./start-page-utils.js";

export interface StartPageFilterBarProps {
	scope: "current" | "all";
	onScopeChange: (scope: "current" | "all") => void;
	folderFilter: string | null;
	folders: string[];
	onFolderFilterChange: (folder: string | null) => void;
	draftsOnly: boolean;
	onDraftsOnlyChange: (draftsOnly: boolean) => void;
	searchOpen: boolean;
	onSearchOpenChange: (open: boolean) => void;
	query: string;
	onQueryChange: (query: string) => void;
	kind: FileFilter;
	onKindChange: (kind: FileFilter) => void;
	viewMode: "list" | "grid";
	onViewModeChange: (mode: "list" | "grid") => void;
	onReset: () => void;
}

/**
 * Start Page v2 "最近文件" toolbar: inline heading + expandable search + scope/folder/drafts
 * popover + list/thumbnail grid toggle + single-row type filter pills.
 */
export function StartPageFilterBar({
	scope,
	onScopeChange,
	folderFilter,
	folders,
	onFolderFilterChange,
	draftsOnly,
	onDraftsOnlyChange,
	searchOpen,
	onSearchOpenChange,
	query,
	onQueryChange,
	kind,
	onKindChange,
	viewMode,
	onViewModeChange,
	onReset,
}: StartPageFilterBarProps) {
	const { t } = useTranslation();
	const [filterOpen, setFilterOpen] = useState(false);

	const filterLabel = (filter: FileFilter): string => t(`workspaceStart.types.${filter}`);

	const hasScopeBadge = scope === "all" || Boolean(folderFilter) || draftsOnly;
	const hasAnyFilter = hasScopeBadge || kind !== "all" || Boolean(query.trim());
	const activeFilterCount = (scope === "all" ? 1 : 0) + (folderFilter ? 1 : 0) + (draftsOnly ? 1 : 0);

	return (
		<div className="flex flex-col gap-2.5">
			<div className="flex h-[30px] items-center justify-between gap-2">
				<h2 className="text-base font-semibold tracking-[0.01em] text-inno-text">
					{hasAnyFilter ? t("workspaceStart.filteredFilesHeading", "文件") : t("workspaceStart.recent")}
				</h2>

				<div className="flex items-center gap-0.5">
					<Tooltip label={searchOpen ? t("workspaceStart.closeSearch", "关闭搜索") : t("workspaceStart.search")}>
						<IconButton
							size="xs"
							shape="pill"
							aria-label={searchOpen ? t("workspaceStart.closeSearch", "关闭搜索") : t("workspaceStart.search")}
							aria-expanded={searchOpen}
							onClick={() => {
								if (searchOpen) {
									onQueryChange("");
									onSearchOpenChange(false);
								} else {
									onSearchOpenChange(true);
								}
							}}
							className={searchOpen ? "bg-inno-accent-soft text-inno-accent" : ""}
						>
							{searchOpen ? <X size={15} /> : <Search size={15} />}
						</IconButton>
					</Tooltip>

					<Popover open={filterOpen} onOpenChange={setFilterOpen}>
						<Tooltip label={t("workspaceStart.filter")}>
							<PopoverTrigger asChild>
								<IconButton
									size="xs"
									shape="pill"
									aria-label={t("workspaceStart.filter")}
									aria-expanded={filterOpen}
									className={activeFilterCount > 0 ? "bg-inno-accent-soft text-inno-accent" : ""}
								>
									<SlidersHorizontal size={15} />
								</IconButton>
							</PopoverTrigger>
						</Tooltip>
						<PopoverContent
							align="end"
							role="dialog"
							aria-label={t("workspaceStart.filter")}
							className="w-[min(252px,86vw)] rounded-xl border border-inno-border bg-inno-surface p-2 text-inno-text shadow-inno-panel"
						>
							<div className="flex flex-col gap-0.5">
								<button
									type="button"
									aria-pressed={scope === "current"}
									onClick={() => {
										onScopeChange("current");
										setFilterOpen(false);
									}}
									className={`flex cursor-pointer items-center justify-between rounded-lg border-0 px-2.5 py-2 text-start text-inno-caption transition-colors ${
										scope === "current"
											? "bg-inno-accent-soft font-medium text-inno-accent"
											: "bg-transparent text-inno-text hover:bg-inno-surface-muted"
									}`}
								>
									<span className="inline-flex items-center gap-2">
										<Folder size={14} aria-hidden="true" />
										<span>{t("workspaceStart.scopeCurrent")}</span>
									</span>
									{scope === "current" ? <Check size={14} aria-hidden="true" /> : null}
								</button>

								<button
									type="button"
									aria-pressed={scope === "all"}
									onClick={() => {
										onScopeChange("all");
										onFolderFilterChange(null);
										setFilterOpen(false);
									}}
									className={`flex cursor-pointer items-center justify-between rounded-lg border-0 px-2.5 py-2 text-start text-inno-caption transition-colors ${
										scope === "all"
											? "bg-inno-accent-soft font-medium text-inno-accent"
											: "bg-transparent text-inno-text hover:bg-inno-surface-muted"
									}`}
								>
									<span className="inline-flex items-center gap-2">
										<Globe size={14} aria-hidden="true" />
										<span>{t("workspaceStart.scopeAll")}</span>
									</span>
									{scope === "all" ? <Check size={14} aria-hidden="true" /> : null}
								</button>

								<button
									type="button"
									aria-pressed={draftsOnly}
									onClick={() => {
										onDraftsOnlyChange(!draftsOnly);
										setFilterOpen(false);
									}}
									className={`flex cursor-pointer items-center justify-between rounded-lg border-0 px-2.5 py-2 text-start text-inno-caption transition-colors ${
										draftsOnly
											? "bg-inno-accent-soft font-medium text-inno-accent"
											: "bg-transparent text-inno-text hover:bg-inno-surface-muted"
									}`}
								>
									<span className="inline-flex items-center gap-2">
										<FileEdit size={14} aria-hidden="true" />
										<span>{t("workspaceStart.draftsOnly", "只看草稿")}</span>
									</span>
									{draftsOnly ? <Check size={14} aria-hidden="true" /> : null}
								</button>

								<hr className="my-1 border-inno-border" />

								<div className="max-h-44 overflow-y-auto pr-0.5">
									<button
										type="button"
										aria-pressed={!folderFilter}
										onClick={() => {
											onFolderFilterChange(null);
											setFilterOpen(false);
										}}
										className={`flex w-full cursor-pointer items-center justify-between rounded-lg border-0 px-2.5 py-1.5 text-start text-inno-caption transition-colors ${
											!folderFilter
												? "bg-inno-accent-soft font-medium text-inno-accent"
												: "bg-transparent text-inno-text hover:bg-inno-surface-muted"
										}`}
									>
										<span>{t("workspaceStart.allFolders")}</span>
										{!folderFilter ? <Check size={14} aria-hidden="true" /> : null}
									</button>
									{folders.map((folder) => {
										const active = folderFilter === folder;
										return (
											<button
												key={folder}
												type="button"
												aria-pressed={active}
												onClick={() => {
													onScopeChange("current");
													onFolderFilterChange(folder);
													setFilterOpen(false);
												}}
												className={`flex w-full cursor-pointer items-center justify-between rounded-lg border-0 px-2.5 py-1.5 text-start text-inno-caption transition-colors ${
													active
														? "bg-inno-accent-soft font-medium text-inno-accent"
														: "bg-transparent text-inno-text hover:bg-inno-surface-muted"
												}`}
											>
												<span className="truncate">{folder}</span>
												{active ? <Check size={14} aria-hidden="true" /> : null}
											</button>
										);
									})}
								</div>

								{hasAnyFilter ? (
									<>
										<hr className="my-1 border-inno-border" />
										<button
											type="button"
											onClick={() => {
												onReset();
												setFilterOpen(false);
											}}
											className="flex cursor-pointer items-center justify-center rounded-lg border-0 bg-transparent py-1.5 text-xs font-medium text-inno-accent hover:bg-inno-surface-muted"
										>
											{t("workspaceStart.resetFilter")}
										</button>
									</>
								) : null}
							</div>
						</PopoverContent>
					</Popover>

					<Tooltip label={viewMode === "grid" ? t("workspaceStart.listView", "列表视图") : t("workspaceStart.gridView", "缩略图视图")}>
						<IconButton
							size="xs"
							shape="pill"
							aria-label={viewMode === "grid" ? t("workspaceStart.listView", "列表视图") : t("workspaceStart.gridView", "缩略图视图")}
							aria-pressed={viewMode === "grid"}
							onClick={() => onViewModeChange(viewMode === "grid" ? "list" : "grid")}
							className={viewMode === "grid" ? "bg-inno-accent-soft text-inno-accent" : ""}
						>
							{viewMode === "grid" ? <List size={15} /> : <LayoutGrid size={15} />}
						</IconButton>
					</Tooltip>
				</div>
			</div>

			{searchOpen || query.length > 0 ? (
				<label className="flex items-center gap-[9px] rounded-full border border-inno-border bg-inno-surface px-3 py-[7px] text-inno-text-subtle focus-within:border-inno-border-strong">
					<Search size={15} aria-hidden="true" />
					<input
						type="text"
						value={query}
						autoFocus={searchOpen}
						onChange={(event) => onQueryChange(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Escape") {
								onQueryChange("");
								onSearchOpenChange(false);
							}
						}}
						placeholder={t("workspaceStart.searchPlaceholder", "搜索文件名、目录或工作区…")}
						aria-label={t("workspaceStart.search")}
						className="min-w-0 flex-1 bg-transparent text-inno-caption text-inno-text outline-none placeholder:text-inno-text-subtle"
					/>
					{query ? (
						<button
							type="button"
							aria-label={t("home.clearSearch")}
							onClick={() => onQueryChange("")}
							className="inline-flex cursor-pointer border-0 bg-transparent text-inno-text-subtle hover:text-inno-text"
						>
							<X size={14} aria-hidden="true" />
						</button>
					) : null}
				</label>
			) : null}

			<div className="inno-ws-type-list flex flex-wrap items-center gap-[5px]">
				{FILE_FILTERS.map((filter) => {
					const active = kind === filter;
					return (
						<button
							key={filter}
							type="button"
							aria-pressed={active}
							onClick={() => onKindChange(filter)}
							className={`h-7 cursor-pointer rounded-full border-0 px-2.5 text-xs transition-colors ${
								active
									? "bg-inno-accent-soft font-medium text-inno-accent"
									: "bg-transparent text-inno-text-subtle hover:bg-inno-surface-muted hover:text-inno-text"
							}`}
						>
							{filterLabel(filter)}
						</button>
					);
				})}
			</div>

			{hasScopeBadge ? (
				<div className="flex flex-wrap items-center">
					<button
						type="button"
						onClick={onReset}
						aria-label={t("workspaceStart.resetFilter")}
						className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border-0 bg-inno-accent-soft px-3 text-xs font-medium text-inno-accent transition-opacity hover:opacity-85"
					>
						<span>
							{[
								scope === "all" ? t("workspaceStart.scopeAll") : "",
								folderFilter ?? "",
								draftsOnly ? t("workspaceStart.draftsOnly", "只看草稿") : "",
							]
								.filter(Boolean)
								.join(" · ")}
						</span>
						<X size={13} aria-hidden="true" />
					</button>
				</div>
			) : null}
		</div>
	);
}
