import { Folder, LayoutGrid, List, RotateCcw, Search, SlidersHorizontal, X } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
	Button,
	DropdownMenu,
	DropdownMenuActionItem,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuOptionItem,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubItem,
	DropdownMenuTrigger,
	filterPillClass,
	IconButton,
	SearchInput,
} from "../ui/index.js";
import { FILE_FILTERS, type FileFilter } from "./start-page-utils.js";
import { AdaptiveFilterBar, START_PAGE_FILTER_ICONS, type AdaptiveFilterItem } from "./WorkspaceFilterBar.js";

export interface StartPageFilterBarProps {
	scope: "current" | "all";
	onScopeChange: (scope: "current" | "all") => void;
	folderFilter: string | null;
	folders: string[];
	onFolderFilterChange: (folder: string | null) => void;
	draftsOnly: boolean;
	onDraftsOnlyChange: (draftsOnly: boolean) => void;
	aiOnly: boolean;
	onAiOnlyChange: (aiOnly: boolean) => void;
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
 * Start Page v2 "最近文件" toolbar: inline heading + expandable search + filter
 * menu + list/thumbnail grid toggle + single-row type filter pills.
 */
export function StartPageFilterBar({
	scope,
	onScopeChange,
	folderFilter,
	folders,
	onFolderFilterChange,
	draftsOnly,
	onDraftsOnlyChange,
	aiOnly,
	onAiOnlyChange,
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

	const typeFilterItems = useMemo<AdaptiveFilterItem<FileFilter>[]>(
		() => FILE_FILTERS.map((filter) => ({
			id: filter,
			label: t(`workspaceStart.types.${filter}`),
			iconSrc: START_PAGE_FILTER_ICONS[filter],
		})),
		[t],
	);

	const hasScopeBadge = scope === "all" || Boolean(folderFilter) || draftsOnly || aiOnly;
	const hasAnyFilter = hasScopeBadge || kind !== "all" || Boolean(query.trim());
	const searchLabel = searchOpen ? t("workspaceStart.closeSearch") : t("workspaceStart.search");
	const viewLabel = viewMode === "grid" ? t("workspaceStart.listView") : t("workspaceStart.gridView");
	const aiLabel = t("workspaceStart.aiGenerated");
	const draftsLabel = t("workspaceStart.draftsOnly", "只看草稿");

	return (
		<div className="flex flex-col gap-2.5">
			<div className="flex items-center justify-between gap-2">
				<h2 className="text-base font-semibold text-inno-text">
					{hasAnyFilter ? t("workspaceStart.filteredFilesHeading", "文件") : t("workspaceStart.recent")}
				</h2>

				<div className="flex items-center gap-0.5">
					<IconButton
						size="xs"
						shape="pill"
						aria-label={searchLabel}
						title={searchLabel}
						aria-expanded={searchOpen}
						onClick={() => {
							if (searchOpen) onQueryChange("");
							onSearchOpenChange(!searchOpen);
						}}
					>
						{searchOpen ? <X size={15} /> : <Search size={15} />}
					</IconButton>

					<DropdownMenu>
						<DropdownMenuTrigger asChild title={t("workspaceStart.filter")}>
							<IconButton
								size="xs"
								shape="pill"
								aria-label={t("workspaceStart.filter")}
								aria-pressed={hasScopeBadge}
							>
								<SlidersHorizontal size={15} />
							</IconButton>
						</DropdownMenuTrigger>
						<DropdownMenuContent align="end" aria-label={t("workspaceStart.filter")}>
							<DropdownMenuRadioGroup
								aria-label={t("workspaceStart.scope")}
								value={scope}
								onValueChange={(value) => {
									if (value === "all") {
										onFolderFilterChange(null);
										onAiOnlyChange(false);
										onScopeChange("all");
									} else {
										onScopeChange("current");
									}
								}}
							>
								<DropdownMenuRadioItem value="current">{t("workspaceStart.scopeCurrent")}</DropdownMenuRadioItem>
								<DropdownMenuRadioItem value="all">{t("workspaceStart.scopeAll")}</DropdownMenuRadioItem>
							</DropdownMenuRadioGroup>
							{folders.length > 0 || folderFilter ? (
								<DropdownMenuSub>
									<DropdownMenuSubItem icon={<Folder size={14} />} label={t("workspaceStart.folder")} />
									<DropdownMenuSubContent>
										<DropdownMenuRadioGroup
											value={folderFilter ?? ""}
											onValueChange={(folder) => {
												if (folder) onScopeChange("current");
												onFolderFilterChange(folder || null);
											}}
										>
											<DropdownMenuOptionItem value="" label={t("workspaceStart.allFolders")} />
											{folders.map((folder) => (
												<DropdownMenuOptionItem key={folder} value={folder} label={folder} title={folder} />
											))}
										</DropdownMenuRadioGroup>
									</DropdownMenuSubContent>
								</DropdownMenuSub>
							) : null}
							<DropdownMenuSeparator />
							<DropdownMenuCheckboxItem checked={draftsOnly} onCheckedChange={onDraftsOnlyChange}>
								{draftsLabel}
							</DropdownMenuCheckboxItem>
							<DropdownMenuCheckboxItem
								checked={aiOnly}
								title={t("workspaceStart.aiActivityHint")}
								onCheckedChange={(checked) => {
									if (checked) onScopeChange("current");
									onAiOnlyChange(checked);
								}}
							>
								{aiLabel}
							</DropdownMenuCheckboxItem>
							<DropdownMenuSeparator />
							<DropdownMenuActionItem
								icon={<RotateCcw size={14} />}
								label={t("workspaceStart.resetFilter")}
								disabled={!hasAnyFilter}
								onSelect={onReset}
							/>
						</DropdownMenuContent>
					</DropdownMenu>

					<IconButton
						size="xs"
						shape="pill"
						aria-label={viewLabel}
						title={viewLabel}
						aria-pressed={viewMode === "grid"}
						onClick={() => onViewModeChange(viewMode === "grid" ? "list" : "grid")}
					>
						{viewMode === "grid" ? <List size={15} /> : <LayoutGrid size={15} />}
					</IconButton>
				</div>
			</div>

			{searchOpen || query.length > 0 ? (
				<SearchInput
					value={query}
					autoFocus={searchOpen}
					onChange={(event) => onQueryChange(event.target.value)}
					onClear={() => onQueryChange("")}
					clearLabel={t("home.clearSearch")}
					onKeyDown={(event) => {
						if (event.key === "Escape") {
							onQueryChange("");
							onSearchOpenChange(false);
						}
					}}
					placeholder={t("workspaceStart.searchPlaceholder", "搜索文件名、目录或工作区…")}
					aria-label={t("workspaceStart.search")}
				/>
			) : null}

			<AdaptiveFilterBar
				items={typeFilterItems}
				value={kind}
				onChange={onKindChange}
			/>

			{hasScopeBadge ? (
				<div className="flex flex-wrap items-center">
					<Button
						variant="ghost"
						size="xs"
						shape="pill"
						onClick={onReset}
						aria-label={t("workspaceStart.resetFilter")}
						className={filterPillClass(true)}
					>
						<span className="truncate">
							{[
								scope === "all" ? t("workspaceStart.scopeAll") : "",
								folderFilter ?? "",
								draftsOnly ? draftsLabel : "",
								aiOnly ? aiLabel : "",
							]
								.filter(Boolean)
								.join(" · ")}
						</span>
						<X size={13} className="shrink-0" aria-hidden="true" />
					</Button>
				</div>
			) : null}
		</div>
	);
}
