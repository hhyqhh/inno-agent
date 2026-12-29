import type { ChangeEvent, RefObject } from "react";
import { useTranslation } from "react-i18next";
import {
	ArrowUpCircle,
	ChevronDown,
	LayoutGrid,
	List,
	Plus,
	RefreshCw,
	Search,
	SlidersHorizontal,
	Upload,
	WandSparkles,
	X,
} from "lucide-react";
import {
	Button,
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
	filterPillClass,
	IconButton,
	Input,
	Spinner,
	WORKBENCH_PAGE_ACTIONS_CLASS,
	WORKBENCH_PAGE_SEARCH_CLASS,
	WORKBENCH_PAGE_STICKY_TOPBAR_CLASS,
	workbenchPageTabClass,
	WorkbenchPageTabCount,
	WorkbenchPageTopBarFade,
} from "../ui/index.js";

export type SkillsTab = "mine" | "library";
export type LibrarySort = "recommended" | "name";
export type SkillsViewMode = "grid" | "list";

export function SkillsPanelTopBar({
	tab,
	skillsCount,
	query,
	searchOpen,
	searchInputRef,
	uploadRef,
	isStartingGenerator,
	isUploading,
	onSwitchTab,
	onQueryChange,
	onSearchOpenChange,
	onReload,
	onUpload,
	onStartGenerator,
}: {
	tab: SkillsTab;
	skillsCount: number;
	query: string;
	searchOpen: boolean;
	searchInputRef: RefObject<HTMLInputElement | null>;
	uploadRef: RefObject<HTMLInputElement | null>;
	isStartingGenerator: boolean;
	isUploading: boolean;
	onSwitchTab: (next: SkillsTab) => void;
	onQueryChange: (next: string) => void;
	onSearchOpenChange: (open: boolean) => void;
	onReload: () => void;
	onUpload: (event: ChangeEvent<HTMLInputElement>) => void;
	onStartGenerator: () => void;
}) {
	const { t } = useTranslation();
	const isLibraryTab = tab === "library";

	return (
		<div className={WORKBENCH_PAGE_STICKY_TOPBAR_CLASS}>
			<div
				role="tablist"
				aria-label={t("skills.tabs.label")}
				className="flex items-center gap-6"
			>
				{(["library", "mine"] as SkillsTab[]).map((key) => {
					const active = tab === key;
					const showMineCount = key === "mine" && skillsCount > 0;
					return (
						<button
							key={key}
							id={`skills-source-tab-${key}`}
							type="button"
							role="tab"
							aria-selected={active}
							aria-controls="skills-source-panel"
							onClick={() => onSwitchTab(key)}
							className={workbenchPageTabClass(active)}
						>
							<span>{t(`skills.tabs.${key}`)}</span>
							{showMineCount ? <WorkbenchPageTabCount count={skillsCount} /> : null}
						</button>
					);
				})}
			</div>

			<div className={WORKBENCH_PAGE_ACTIONS_CLASS}>
				<div className="flex items-center">
					<div
						className={`${WORKBENCH_PAGE_SEARCH_CLASS} mr-0 w-[220px] transition-colors duration-[var(--inno-dur-ui)] focus-within:border-[var(--inno-border-strong)] ${
							searchOpen ? "flex" : "hidden sm:flex"
						}`}
					>
						<Search size={13} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
						<Input
							ref={searchInputRef}
							type="text"
							variant="bare"
							size="sm"
							value={query}
							onChange={(e) => onQueryChange(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Escape") {
									if (query) onQueryChange("");
									else {
										onSearchOpenChange(false);
										searchInputRef.current?.blur();
									}
								}
							}}
							placeholder={t("skills.searchPlaceholder")}
							aria-label={t("skills.searchPlaceholder", "搜索技能")}
							className="h-full min-w-0 flex-1 text-xs"
						/>
						{query ? (
							<IconButton
								size="compact"
								aria-label={t("common.clear", "Clear")}
								title={t("common.clear", "Clear")}
								onClick={() => onQueryChange("")}
							>
								<X size={12} />
							</IconButton>
						) : (
							<kbd className="hidden shrink-0 rounded border border-[var(--inno-border)] bg-[var(--inno-surface-muted)] px-1.5 py-0.5 font-sans text-xs leading-none text-[var(--inno-text-subtle)] sm:inline">
								/
							</kbd>
						)}
					</div>
					{!searchOpen ? (
						<span className="sm:hidden">
							<IconButton
								size="sm"
								shape="pill"
								aria-label={t("skills.searchPlaceholder", "搜索技能")}
								title={t("skills.searchPlaceholder", "搜索技能")}
								onClick={() => onSearchOpenChange(true)}
							>
								<Search size={15} />
							</IconButton>
						</span>
					) : null}
				</div>

				<IconButton
					size="sm"
					shape="pill"
					aria-label={isLibraryTab ? t("skills.reload") : t("preview.refresh", "刷新")}
					title={isLibraryTab ? t("skills.reload") : t("preview.refresh", "刷新")}
					onClick={onReload}
				>
					<RefreshCw size={15} />
				</IconButton>

				<input ref={uploadRef} type="file" className="hidden" accept=".zip,application/zip,.md,text/markdown,text/plain" onChange={onUpload} />

				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button variant="primary" size="sm" shape="pill" className="shrink-0">
							<Plus size={14} />
							<span>{t("skills.add", "添加")}</span>
							<ChevronDown size={13} />
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end" className="w-64 p-1.5">
						<DropdownMenuItem
							disabled={isStartingGenerator}
							onSelect={onStartGenerator}
							className="items-start gap-3 rounded-lg px-3 py-2.5"
						>
							<WandSparkles size={15} className="mt-0.5 shrink-0 text-[var(--inno-text)]" />
							<div className="min-w-0 flex-1">
								<div className="text-sm font-medium text-[var(--inno-text)]">
									{isStartingGenerator ? t("skills.generating") : t("skills.createViaChat", "通过对话创建")}
								</div>
								<div className="mt-0.5 truncate text-xs text-[var(--inno-text-subtle)]">
									{t("skills.createViaChatDesc", "创建个性化技能，将保存在本地")}
								</div>
							</div>
						</DropdownMenuItem>
						<DropdownMenuItem
							disabled={isUploading}
							onSelect={() => uploadRef.current?.click()}
							className="items-start gap-3 rounded-lg px-3 py-2.5"
						>
							<Upload size={15} className="mt-0.5 shrink-0 text-[var(--inno-text)]" />
							<div className="min-w-0 flex-1">
								<div className="text-sm font-medium text-[var(--inno-text)]">
									{isUploading ? t("skills.uploading") : t("skills.uploadSkill", "上传技能")}
								</div>
								<div className="mt-0.5 truncate text-xs text-[var(--inno-text-subtle)]">
									{t("skills.uploadSkillDesc", "导入技能文件，仅本地化安装")}
								</div>
							</div>
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			</div>
			<WorkbenchPageTopBarFade />
		</div>
	);
}

export function SkillsToolbarActions({
	isLibraryTab,
	hasInstalledInLibrary,
	updatableCount,
	isBatchUpdating,
	hideInstalled,
	librarySort,
	viewMode,
	onRequestBatchUpdate,
	onToggleHideInstalled,
	onLibrarySortChange,
	onToggleViewMode,
}: {
	isLibraryTab: boolean;
	hasInstalledInLibrary: boolean;
	updatableCount: number;
	isBatchUpdating: boolean;
	hideInstalled: boolean;
	librarySort: LibrarySort;
	viewMode: SkillsViewMode;
	onRequestBatchUpdate: () => void;
	onToggleHideInstalled: () => void;
	onLibrarySortChange: (next: LibrarySort) => void;
	onToggleViewMode: () => void;
}) {
	const { t } = useTranslation();
	const hasActiveFilterOrSort = librarySort === "name" || (isLibraryTab && hideInstalled);

	return (
		<div className="ml-auto flex shrink-0 items-center gap-1.5">
			{updatableCount > 0 ? (
				<Button
					variant="secondary"
					size="xs"
					shape="pill"
					className="shrink-0"
					disabled={isBatchUpdating}
					onClick={onRequestBatchUpdate}
				>
					{isBatchUpdating ? <Spinner size={12} /> : <ArrowUpCircle size={13} />}
					<span>
						{isBatchUpdating
							? t("skills.updating", "更新中…")
							: t("skills.updateAll", {
									count: updatableCount,
									defaultValue: `一键更新 (${updatableCount})`,
								})}
					</span>
				</Button>
			) : null}

			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<IconButton
						size="xs"
						variant="ghost"
						shape="pill"
						aria-label={t("skills.filterAndSort", "筛选与排序")}
						title={t("skills.filterAndSort", "筛选与排序")}
						className={hasActiveFilterOrSort
							? "bg-inno-accent-soft text-inno-accent enabled:hover:bg-inno-accent-soft enabled:hover:text-inno-accent"
							: "text-[var(--inno-text-subtle)]"}
					>
						<SlidersHorizontal size={15} />
					</IconButton>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="w-44 p-1">
					<DropdownMenuRadioGroup
						value={librarySort}
						onValueChange={(value) => onLibrarySortChange(value === "name" ? "name" : "recommended")}
					>
						<DropdownMenuRadioItem value="recommended">
							{t("skills.sortRecommended", "推荐排序")}
						</DropdownMenuRadioItem>
						<DropdownMenuRadioItem value="name">
							{t("skills.sortNameOption", "名称排序")}
						</DropdownMenuRadioItem>
					</DropdownMenuRadioGroup>
					{isLibraryTab && hasInstalledInLibrary ? (
						<>
							<DropdownMenuSeparator />
							<DropdownMenuCheckboxItem
								checked={hideInstalled}
								onCheckedChange={() => onToggleHideInstalled()}
							>
								{t("skills.hideInstalled", "隐藏已安装")}
							</DropdownMenuCheckboxItem>
						</>
					) : null}
				</DropdownMenuContent>
			</DropdownMenu>

			<IconButton
				size="xs"
				variant="ghost"
				shape="pill"
				aria-label={t("skills.switchView", "切换视图")}
				title={viewMode === "list" ? t("skills.viewGrid", "网格视图") : t("skills.viewList", "列表视图")}
				className="text-[var(--inno-text-subtle)]"
				onClick={onToggleViewMode}
			>
				{viewMode === "list" ? <LayoutGrid size={15} /> : <List size={15} />}
			</IconButton>
		</div>
	);
}

export function SkillsPanelFilterBar({
	categoryEntries,
	totalMatched,
	categoryFilter,
	uncategorizedLabel,
	isLibraryTab,
	hasInstalledInLibrary,
	updatableCount,
	isBatchUpdating,
	hideInstalled,
	librarySort,
	viewMode,
	onCategoryFilterChange,
	onRequestBatchUpdate,
	onToggleHideInstalled,
	onLibrarySortChange,
	onToggleViewMode,
}: {
	categoryEntries: Array<[string, number]>;
	totalMatched: number;
	categoryFilter: string | null;
	uncategorizedLabel: string;
	isLibraryTab: boolean;
	hasInstalledInLibrary: boolean;
	updatableCount: number;
	isBatchUpdating: boolean;
	hideInstalled: boolean;
	librarySort: LibrarySort;
	viewMode: SkillsViewMode;
	onCategoryFilterChange: (next: string | null) => void;
	onRequestBatchUpdate: () => void;
	onToggleHideInstalled: () => void;
	onLibrarySortChange: (next: LibrarySort) => void;
	onToggleViewMode: () => void;
}) {
	const { t } = useTranslation();
	const showCategoryPills = categoryEntries.length > 1 || Boolean(categoryFilter);

	return (
		<div className="mb-1 flex flex-wrap items-center justify-between gap-2 border-b border-[var(--inno-border)] pb-2.5">
			<div className="flex min-w-0 flex-wrap items-center gap-1.5">
				{showCategoryPills ? (
					<>
						<Button
							variant="ghost"
							size="xs"
							shape="pill"
							className={`shrink-0 ${filterPillClass(categoryFilter === null)}`}
							aria-pressed={categoryFilter === null}
							onClick={() => onCategoryFilterChange(null)}
						>
							<span>{t("skills.filterAll")}</span>
							<span className={`text-xs font-normal tabular-nums ${categoryFilter === null ? "opacity-75" : "text-[var(--inno-text-subtle)]"}`}>{totalMatched}</span>
						</Button>
						{categoryEntries.map(([cat, count]) => {
							const active = categoryFilter === cat;
							return (
								<Button
									key={cat}
									variant="ghost"
									size="xs"
									shape="pill"
									className={`shrink-0 ${filterPillClass(active)}`}
									aria-pressed={active}
									onClick={() => onCategoryFilterChange(cat)}
								>
									<span>{cat === uncategorizedLabel ? cat : t(`categories.${cat}`, cat)}</span>
									<span className={`text-xs font-normal tabular-nums ${active ? "opacity-75" : "text-[var(--inno-text-subtle)]"}`}>{count}</span>
								</Button>
							);
						})}
					</>
				) : null}
			</div>

			<SkillsToolbarActions
				isLibraryTab={isLibraryTab}
				hasInstalledInLibrary={hasInstalledInLibrary}
				updatableCount={updatableCount}
				isBatchUpdating={isBatchUpdating}
				hideInstalled={hideInstalled}
				librarySort={librarySort}
				viewMode={viewMode}
				onRequestBatchUpdate={onRequestBatchUpdate}
				onToggleHideInstalled={onToggleHideInstalled}
				onLibrarySortChange={onLibrarySortChange}
				onToggleViewMode={onToggleViewMode}
			/>
		</div>
	);
}
