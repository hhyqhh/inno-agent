import { memo, useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import {
	Tree,
	type CreateHandler,
	type DeleteHandler,
	type MoveHandler,
	type RenameHandler,
	type TreeApi,
} from "react-arborist";
import {
	ArrowDownUp,
	Check,
	Ellipsis,
	Folder,
	FolderOpen,
	ListChecks,
	PanelLeftClose,
	Paperclip,
	Search,
	Trash2,
	X,
} from "lucide-react";
import type { WorkspaceMeta } from "../../api/workspaces.js";
import type { ArboristNode, WorkspacePrivateSkill } from "../../types/workspace.js";
import { extensionOf, kindFromName } from "../chat/smart-input/kinds.js";
import { FileName } from "../FileName.js";
import { FileTypeIcon } from "../FileTypeIcon.js";
import { WorkspaceSwitcher, type WorkspaceChoice } from "../WorkspaceSwitcher.js";
import {
	Button,
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
	IconButton,
	Input,
	Tooltip,
} from "../ui/index.js";
import { getLongPressHandlers } from "../ui/long-press.js";
import { isCodeFile } from "./start-page-utils.js";
import { PrivateSkillsSection } from "./PrivateSkillsSection.js";
import type { PrivateSkillDialogState } from "./PrivateSkillDialogs.js";
import { useVirtualListWindow } from "./useVirtualListWindow.js";
import type { CtxMenuState } from "./WorkspaceDialogs.js";
import {
	artifactIcon,
	SidebarFolderArt,
	WorkspaceMultiSelectContext,
	WorkspaceTreeNode,
	WorkspaceTreeNodeContext,
	type WorkspaceMultiSelectState,
	type WorkspaceTreeNodeContextValue,
} from "./WorkspaceTreeNode.js";
import {
	artifactToneForName,
	collectFolders,
	countFilesRecursive,
	formatParentDir,
	formatSize,
	isSystemTreeNode,
	type ArtifactFilter,
	type WorkspaceTreeSortMode,
} from "./workspace-file-utils.js";
import { WorkspaceFilterBar } from "./WorkspaceFilterBar.js";

export interface WorkspaceBrowserTreePaneProps {
	isSidebar: boolean;
	compactTree: boolean;
	sidebarOpen: boolean;
	onCollapseSidebar: () => void;
	activeWorkspaceName: string;
	activeWorkspaceId: string | null;
	workspaces: WorkspaceMeta[];
	onSelectWorkspace?: (choice: WorkspaceChoice) => void;
	currentFilePath: string | null;
	fileWorkspaceId: string | null;
	isLoadingTree: boolean;
	busy: boolean;
	treeToolbarActions: ReactNode;
	skillUploadRef: RefObject<HTMLInputElement | null>;
	fileUploadRef?: RefObject<HTMLInputElement | null>;
	onSkillUploadChange: (event: ChangeEvent<HTMLInputElement>) => void;
	onFileUploadChange?: (event: ChangeEvent<HTMLInputElement>) => void;
	searchInputRef?: RefObject<HTMLInputElement | null>;
	searchQuery: string;
	onSearchQueryChange: (value: string) => void;
	typeFilter: ArtifactFilter;
	onTypeFilterChange: (filter: ArtifactFilter) => void;
	sortMode?: WorkspaceTreeSortMode;
	onSortModeChange?: (mode: WorkspaceTreeSortMode) => void;
	showFlatList: boolean;
	arboristData: ArboristNode[];
	allFiles: ArboristNode[];
	filteredFiles: ArboristNode[];
	folderCount?: number;
	treeRef: RefObject<TreeApi<ArboristNode> | null>;
	treeContainerRef: RefObject<HTMLDivElement | null>;
	treeHeight: number;
	treeNodeContext: WorkspaceTreeNodeContextValue;
	multiSelectState: WorkspaceMultiSelectState;
	multiSelectMode: boolean;
	selectedFileIds: string[];
	selectedFileIdSet: ReadonlySet<string>;
	selectablePaths: string[];
	selectedSelectableCount: number;
	allSelectableSelected: boolean;
	onToggleMultiSelectMode: () => void;
	onToggleSelectAllFiles: () => void;
	onToggleSelectedFile: (path: string) => void;
	onAddSelectedFile: (path: string) => void;
	onAddSelectedToChat?: () => void;
	onOpenArtifactFile: (path: string) => void;
	onOpenFileMenuWithKeyboard: (event: KeyboardEvent<HTMLElement>, path?: string) => void;
	onOpenCtxMenu: (menu: CtxMenuState) => void;
	hasOpenOverlay: boolean;
	onRequestDeleteSelected: () => void;
	onCreate: CreateHandler<ArboristNode>;
	onRename: RenameHandler<ArboristNode>;
	onDelete: DeleteHandler<ArboristNode>;
	onMove: MoveHandler<ArboristNode>;
	isDragOver: boolean;
	uploadError: string;
	onDragOver: (event: DragEvent) => void;
	onDragLeave: (event: DragEvent) => void;
	onDrop: (event: DragEvent) => void;
	privateSkills?: WorkspacePrivateSkill[];
	privateSkillsLoading?: boolean;
	privateSkillsBusy?: boolean;
	privateSkillsCollapsed?: boolean;
	onTogglePrivateSkillsCollapsed?: () => void;
	onOpenPrivateSkillDialog?: (dialog: PrivateSkillDialogState) => void;
	onDropSkillFile?: (file: File) => void;
	onUsePrivateSkill?: (skill: WorkspacePrivateSkill) => void;
}

const SORT_OPTIONS: ReadonlyArray<{ mode: WorkspaceTreeSortMode; labelKey: string; fallback: string }> = [
	{ mode: "default", labelKey: "files.sortDefault", fallback: "默认（目录优先 + 名称）" },
	{ mode: "recent", labelKey: "files.sortRecent", fallback: "最近修改" },
	{ mode: "name", labelKey: "files.sortName", fallback: "名称" },
];

function useIsCompactUiScale(): boolean {
	const [compact, setCompact] = useState(
		() => typeof document !== "undefined" && document.documentElement.dataset.uiScale === "compact",
	);
	useEffect(() => {
		if (typeof document === "undefined") return;
		const root = document.documentElement;
		const sync = () => setCompact(root.dataset.uiScale === "compact");
		const observer = new MutationObserver(sync);
		observer.observe(root, { attributes: true, attributeFilter: ["data-ui-scale"] });
		return () => observer.disconnect();
	}, []);
	return compact;
}

const disableDirectorySelect = (node: ArboristNode) => !node.isLeaf;

export const WorkspaceBrowserTreePane = memo(function WorkspaceBrowserTreePane({
	isSidebar,
	compactTree,
	sidebarOpen,
	onCollapseSidebar,
	activeWorkspaceName,
	activeWorkspaceId,
	workspaces,
	onSelectWorkspace,
	currentFilePath,
	fileWorkspaceId,
	isLoadingTree,
	busy,
	treeToolbarActions,
	skillUploadRef,
	fileUploadRef,
	onSkillUploadChange,
	onFileUploadChange,
	searchInputRef,
	searchQuery,
	onSearchQueryChange,
	typeFilter,
	onTypeFilterChange,
	sortMode = "default",
	onSortModeChange,
	showFlatList,
	arboristData,
	allFiles,
	filteredFiles,
	folderCount = 0,
	treeRef,
	treeContainerRef,
	treeHeight,
	treeNodeContext,
	multiSelectState,
	multiSelectMode,
	selectedFileIds,
	selectedFileIdSet,
	selectablePaths,
	selectedSelectableCount,
	allSelectableSelected,
	onToggleMultiSelectMode,
	onToggleSelectAllFiles,
	onToggleSelectedFile,
	onAddSelectedFile,
	onAddSelectedToChat,
	onOpenArtifactFile,
	onOpenFileMenuWithKeyboard,
	onOpenCtxMenu,
	hasOpenOverlay,
	onRequestDeleteSelected,
	onCreate,
	onRename,
	onDelete,
	onMove,
	isDragOver,
	uploadError,
	onDragOver,
	onDragLeave,
	onDrop,
	privateSkills = [],
	privateSkillsLoading = false,
	privateSkillsBusy = false,
	privateSkillsCollapsed = false,
	onTogglePrivateSkillsCollapsed,
	onOpenPrivateSkillDialog,
	onDropSkillFile,
	onUsePrivateSkill,
}: WorkspaceBrowserTreePaneProps) {
	const { t } = useTranslation();
	const compactUi = useIsCompactUiScale();
	const pendingRevealFolderRef = useRef<string | null>(null);
	const normalizedQuery = searchQuery.trim().toLocaleLowerCase();
	const hasQuery = normalizedQuery.length > 0;
	const fileCount = showFlatList ? filteredFiles.length : allFiles.length;
	const filteredFolders = useMemo(() => {
		if (!isSidebar || !hasQuery || typeFilter !== "all") return [];
		return collectFolders(arboristData).filter((folder) =>
			folder.name.toLocaleLowerCase().includes(normalizedQuery),
		);
	}, [arboristData, hasQuery, isSidebar, normalizedQuery, typeFilter]);

	useEffect(() => {
		if (showFlatList) return;
		const path = pendingRevealFolderRef.current;
		if (!path) return;
		pendingRevealFolderRef.current = null;
		const reveal = () => {
			const tree = treeRef.current;
			if (!tree) return;
			tree.openParents(path);
			window.requestAnimationFrame(() => {
				tree.open(path);
				tree.scrollTo(path);
			});
		};
		window.requestAnimationFrame(reveal);
	}, [showFlatList, treeRef]);

	const handleRevealFolder = (path: string) => {
		pendingRevealFolderRef.current = path;
		onSearchQueryChange("");
	};

	const flatTotal = showFlatList ? filteredFolders.length + filteredFiles.length : 0;
	const flatWin = useVirtualListWindow(flatTotal, 52, 10, 60);
	const visibleFolders = filteredFolders.slice(
		Math.min(filteredFolders.length, flatWin.startIndex),
		Math.min(filteredFolders.length, flatWin.endIndex),
	);
	const visibleFiles = filteredFiles.slice(
		Math.max(0, flatWin.startIndex - filteredFolders.length),
		Math.max(0, flatWin.endIndex - filteredFolders.length),
	);

	return (
		<aside
			className={isSidebar ? "inno-workspace-tree-pane relative flex min-h-0 flex-col overflow-hidden" : `inno-workspace-card inno-workspace-pane inno-workspace-tree-pane relative flex min-h-0 flex-col overflow-hidden rounded-[10px] border border-inno-border bg-inno-surface shadow-[0_1px_2px_rgba(31,35,40,0.035)] transition-opacity duration-200 ${compactTree ? "absolute inset-3 z-20 bg-[var(--inno-surface)]" : "max-md:absolute max-md:inset-3 max-md:z-20 max-md:bg-[var(--inno-surface)]"} ${isDragOver ? "border-[var(--inno-accent)] bg-[var(--inno-accent-soft)]" : ""} ${sidebarOpen ? "opacity-100" : "pointer-events-none opacity-0 max-md:hidden"}`}
			inert={isSidebar ? undefined : !sidebarOpen}
			onKeyDown={(event) => {
				if (
					isSidebar
					&& (event.metaKey || event.ctrlKey)
					&& event.key.toLowerCase() === "f"
					&& !hasOpenOverlay
				) {
					event.preventDefault();
					event.stopPropagation();
					searchInputRef?.current?.focus();
					return;
				}
				if (
					event.key === "Escape"
					&& multiSelectMode
					&& !event.defaultPrevented
					&& !hasOpenOverlay
					&& !(event.target instanceof HTMLInputElement)
				) {
					event.preventDefault();
					event.stopPropagation();
					onToggleMultiSelectMode();
				}
			}}
			onDragOver={onDragOver}
			onDragLeave={onDragLeave}
			onDropCapture={onDrop}
		>
			{isSidebar ? (
				<div className="inno-sidebar-header px-3 pb-1 pt-2.5">
					<div className="flex min-h-7 items-center justify-between gap-2">
						<h1 className="min-w-0 truncate text-base font-semibold tracking-tight text-[var(--inno-text)]">{t("nav.files")}</h1>
						<div className="flex shrink-0 items-center gap-0.5">
							{treeToolbarActions}
						</div>
					</div>
				</div>
			) : null}

			{/* Workspace switcher row (sidebar) / Tree toolbar (split/compact pane) */}
			<div className={`inno-workspace-subheader inno-workspace-tree-toolbar flex shrink-0 items-center gap-1 [&_.inno-ui-icon-button]:leading-[0] ${isSidebar ? "h-auto min-h-[28px] border-0 bg-transparent px-2 pt-0.5 pb-1" : "h-10 border-b border-[var(--inno-border)] bg-[var(--inno-surface)] px-2.5"}`}>
				{!isSidebar ? (
					<IconButton
						size="xs"
						className={compactTree ? undefined : "hidden max-md:inline-flex"}
						title={t("common.collapseSidebar", "收起侧栏")}
						aria-label={t("common.collapseSidebar", "收起侧栏")}
						onClick={onCollapseSidebar}
					>
						<PanelLeftClose size={16} />
					</IconButton>
				) : null}
				<div className="min-w-0 flex-1">
					{isSidebar && onSelectWorkspace ? (
						<WorkspaceSwitcher
							appearance="sidebar"
							conversationMode
							workspaces={workspaces}
							selectedWorkspaceId={activeWorkspaceId}
							selectedKind={activeWorkspaceId ? "workspace" : "temp"}
							onChange={onSelectWorkspace}
							className="w-full"
						/>
					) : (
						<Tooltip label={activeWorkspaceName || t("workspace.title")} tier="passive" onlyWhenTruncated>
							<span className={`flex min-w-0 items-center gap-1.5 text-xs font-medium ${isSidebar ? "px-1 text-[var(--inno-text-muted)]" : "max-w-[220px] px-1 text-[var(--inno-text)]"}`}>
								<FolderOpen size={14} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
								<span className="inno-file-name-stem min-w-0 truncate">{activeWorkspaceName || t("workspace.title")}</span>
							</span>
						</Tooltip>
					)}
				</div>
				{!isSidebar ? treeToolbarActions : null}
				<input ref={skillUploadRef} type="file" multiple accept=".zip,application/zip,.md,text/markdown" className="hidden" onChange={onSkillUploadChange} />
				{fileUploadRef && onFileUploadChange ? (
					<input ref={fileUploadRef} type="file" multiple className="hidden" onChange={onFileUploadChange} />
				) : null}
			</div>

			{isSidebar ? (
				<div className="inno-sidebar-file-search relative mx-2.5 mt-1 mb-2.5 flex-none">
					<Search size={14} className="inno-ui-input-leading-adornment pointer-events-none absolute left-2.5 top-1/2 z-[1] -translate-y-1/2 text-inno-text-subtle" aria-hidden="true" />
					<Input
						ref={searchInputRef}
						size="sm"
						hasLeadingAdornment
						hasTrailingAdornment={Boolean(searchQuery)}
						className="rounded-full bg-[var(--inno-surface-muted)] text-xs"
						value={searchQuery}
						onChange={(event) => onSearchQueryChange(event.target.value)}
						aria-label={t("files.searchFiles")}
						placeholder={t("files.searchPlaceholder", "搜索文件或私有技能…")}
					/>
					{searchQuery ? (
						<IconButton
							size="compact"
							shape="pill"
							className="absolute right-1.5 top-1/2 -translate-y-1/2"
							title={t("common.clear", "清空")}
							aria-label={t("common.clear", "清空")}
							onClick={() => onSearchQueryChange("")}
						>
							<X size={12} />
						</IconButton>
					) : null}
				</div>
			) : null}

			{uploadError ? <div className="border-b border-[var(--inno-border)] bg-[var(--inno-danger-bg)] px-3 py-2 text-xs text-[var(--inno-danger)]" role="alert">{uploadError}</div> : null}

			{/* Private skills card (sidebar only). Omit scrollbar-gutter: stable on the outer
			    wrapper so the card stays flush with the search input above when collapsed or short. */}
			{isSidebar && onTogglePrivateSkillsCollapsed && onOpenPrivateSkillDialog && onDropSkillFile && onUsePrivateSkill ? (
				<div className="max-h-[45%] shrink-0 overflow-y-auto">
					<PrivateSkillsSection
						skills={privateSkills}
						query={searchQuery}
						isLoading={privateSkillsLoading}
						busy={privateSkillsBusy || busy}
						collapsed={privateSkillsCollapsed}
						onToggleCollapsed={onTogglePrivateSkillsCollapsed}
						onOpenDialog={onOpenPrivateSkillDialog}
						onTriggerImport={() => skillUploadRef.current?.click()}
						onDropSkillFile={onDropSkillFile}
						onUseSkill={onUsePrivateSkill}
					/>
				</div>
			) : null}

			{/* Tree header row (sidebar: label + multi-select + sort) */}
			{isSidebar ? (
				<div className="inno-sidebar-files-section-head flex shrink-0 items-center justify-between gap-1 px-3 pb-1">
					<strong className="min-w-0 truncate text-sm font-semibold text-inno-text">
						{hasQuery ? t("files.fileResults", "文件结果") : t("workspace.panelTitle", "工作区文件")}
					</strong>
					<div className="flex shrink-0 items-center gap-0.5">
						<Tooltip label={multiSelectMode ? t("files.exitMultiSelect", "Exit multi-select") : t("files.multiSelect", "Select multiple files")}>
							<IconButton
								variant="ghost"
								size="xs"
								shape="pill"
								disabled={busy}
								className="aria-[pressed=true]:bg-inno-sidebar-active aria-[pressed=true]:text-inno-text aria-[pressed=true]:enabled:hover:bg-inno-sidebar-active aria-[pressed=true]:enabled:hover:text-inno-text"
								aria-label={multiSelectMode ? t("files.exitMultiSelect", "Exit multi-select") : t("files.multiSelect", "Select multiple files")}
								aria-pressed={multiSelectMode}
								onClick={onToggleMultiSelectMode}
							>
								<ListChecks size={14} />
							</IconButton>
						</Tooltip>
						{onSortModeChange ? (
							<DropdownMenu>
								<Tooltip label={t("files.sortMenu", "排序")}>
									<DropdownMenuTrigger asChild>
										<IconButton
											variant="ghost"
											size="xs"
											shape="pill"
											aria-label={t("files.sortMenu", "排序")}
										>
											<ArrowDownUp size={14} />
										</IconButton>
									</DropdownMenuTrigger>
								</Tooltip>
								<DropdownMenuContent align="end" sideOffset={4} className="min-w-[184px]">
									{SORT_OPTIONS.map((option) => (
										<DropdownMenuItem
											key={option.mode}
											onSelect={() => onSortModeChange(option.mode)}
											className="justify-between"
										>
											<span>{t(option.labelKey, option.fallback)}</span>
											{sortMode === option.mode ? <Check size={14} className="shrink-0 text-inno-text" aria-hidden="true" /> : null}
										</DropdownMenuItem>
									))}
								</DropdownMenuContent>
							</DropdownMenu>
						) : null}
					</div>
				</div>
			) : null}

			{/* 6 type filter pills (single row; shrinks padding then switches to icons when narrow) */}
			<WorkspaceFilterBar
				isSidebar={isSidebar}
				value={typeFilter}
				onChange={onTypeFilterChange}
			/>

			{/* Tree (unfiltered) or flat type-filtered / search result list */}
			{showFlatList ? (
				<div
					ref={flatWin.scrollRef}
					className={isSidebar
						? "sidebar-scroll inno-scroll-bottom-fade min-h-0 flex-1 overflow-y-auto pl-1.5 pr-1 pt-1 pb-[var(--inno-scroll-bottom-fade-size)]"
						: "workspace-scroll min-h-0 flex-1 overflow-y-auto px-1.5 py-1"}
				>
					{filteredFolders.length === 0 && filteredFiles.length === 0 ? (
						<div className="inno-sidebar-files-empty p-3 text-xs text-[var(--inno-text-muted)]">
							{t(hasQuery ? "files.noResults" : "preview.empty")}
						</div>
					) : (
						<>
							{flatWin.topSpacerPx > 0 ? <div aria-hidden="true" style={{ height: flatWin.topSpacerPx }} /> : null}
							{visibleFolders.map((folder) => {
								const parentDir = formatParentDir(folder.path);
								const totalFiles = countFilesRecursive(folder);
								const isMutedSystem = isSystemTreeNode(folder);
								return (
									<div key={`dir:${folder.path}`} className="group/flat relative flex items-center">
										<Button
											variant="ghost"
											size="sm"
											type="button"
											data-ws-path={folder.path}
											onClick={() => handleRevealFolder(folder.path)}
											onContextMenu={(event) => {
												event.preventDefault();
												onOpenCtxMenu({ x: event.clientX, y: event.clientY, nodePath: folder.path, workspaceId: activeWorkspaceId, isDir: true });
											}}
											{...getLongPressHandlers((x, y) => {
												onOpenCtxMenu({ x, y, nodePath: folder.path, workspaceId: activeWorkspaceId, isDir: true });
											})}
											className="inno-sidebar-file-result h-auto min-h-[50px] w-full justify-start gap-2 rounded-lg px-2 py-1.5 text-left enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-text [&>span:last-child]:text-left"
										>
											<span className="inno-workspace-file-icon flex h-7 w-7 shrink-0 items-center justify-center">
												<SidebarFolderArt open={false} muted={isMutedSystem} />
											</span>
											<span className="min-w-0 flex-1 pr-6">
												<span className="flex min-w-0 items-center gap-1.5">
													<FileName name={folder.name} className={`block min-w-0 truncate font-medium text-[length:var(--inno-font-size-caption)] ${isMutedSystem ? "text-inno-text-subtle" : "text-[var(--inno-text)]"}`} />
												</span>
												<span className="mt-0.5 flex min-w-0 items-center gap-1 truncate text-[length:var(--inno-font-size-micro)] text-[var(--inno-text-subtle)]">
													<span className="truncate">{parentDir || t("workspaceStart.rootFolder", "根目录")}</span>
													<span aria-hidden="true">·</span>
													<span className="shrink-0 tabular-nums">{t("files.fileCount", { count: totalFiles })}</span>
												</span>
											</span>
										</Button>
										<IconButton
											size="compact"
											shape="pill"
											className="absolute right-1.5 hidden text-inno-text-subtle group-hover/flat:inline-flex group-focus-within/flat:inline-flex [@media(pointer:coarse)]:inline-flex"
											aria-label={t("workspaceStart.moreFileActions", { name: folder.name, defaultValue: `更多操作 · ${folder.name}` })}
											onClick={(event) => {
												event.stopPropagation();
												const rect = event.currentTarget.getBoundingClientRect();
												onOpenCtxMenu({
													x: rect.right - 160,
													y: rect.bottom + 4,
													nodePath: folder.path,
													workspaceId: activeWorkspaceId,
													isDir: true,
													trigger: event.currentTarget,
												});
											}}
										>
											<Ellipsis size={14} />
										</IconButton>
									</div>
								);
							})}
							{visibleFiles.map((node) => {
							const tone = artifactToneForName(node.name);
							const checked = multiSelectMode && selectedFileIdSet.has(node.path);
							const isDirty = Boolean(treeNodeContext.dirtyPaths?.has(node.path));
							const selected = multiSelectMode
								? checked
								: (fileWorkspaceId === activeWorkspaceId && currentFilePath === node.path);
							const parentDir = formatParentDir(node.path);
							return (
								<div
									key={node.path}
									className="group/flat relative flex items-center"
								>
									<Button
										variant="ghost"
										size="sm"
										type="button"
										data-ws-path={node.path}
										aria-pressed={selected}
										onClick={() => {
											if (multiSelectMode) onToggleSelectedFile(node.path);
											else onOpenArtifactFile(node.path);
										}}
										onKeyDown={(event) => onOpenFileMenuWithKeyboard(event, node.path)}
										onContextMenu={(event) => {
											event.preventDefault();
											if (multiSelectMode && !checked) onAddSelectedFile(node.path);
											onOpenCtxMenu({ x: event.clientX, y: event.clientY, nodePath: node.path, workspaceId: activeWorkspaceId, isDir: false });
										}}
										{...getLongPressHandlers((x, y) => {
											if (multiSelectMode && !checked) onAddSelectedFile(node.path);
											onOpenCtxMenu({ x, y, nodePath: node.path, workspaceId: activeWorkspaceId, isDir: false });
										})}
										className={isSidebar
											? "inno-sidebar-file-result h-auto min-h-[50px] w-full justify-start gap-2 rounded-lg px-2 py-1.5 text-left enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-text aria-[pressed=true]:bg-inno-sidebar-active aria-[pressed=true]:text-inno-text [&>span:last-child]:text-left"
											: `flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors ${
												selected ? "bg-[var(--inno-accent-soft)]" : "hover:bg-[var(--inno-surface-muted)]"
											}`}
									>
										{multiSelectMode ? (
											<span
												className="inno-ui-checkbox pointer-events-none shrink-0"
												aria-checked={checked}
												aria-hidden="true"
											/>
										) : null}
										{isSidebar ? (
											<span className="inno-workspace-file-icon flex h-7 w-7 shrink-0 items-center justify-center">
												<FileTypeIcon
													variant="badge"
													kind={kindFromName(node.name)}
													ext={extensionOf(node.name)}
													isCode={isCodeFile(node.name)}
													size={28}
												/>
											</span>
										) : (
											<span className="inno-workspace-file-icon flex h-8 w-8 shrink-0 items-center justify-center rounded-lg" style={{ background: tone.bg, color: tone.fg }}>
												{artifactIcon(node.name)}
											</span>
										)}
										<span className="min-w-0 flex-1 pr-6">
											<span className="flex min-w-0 items-center gap-1.5">
												<FileName name={node.name} className={`block min-w-0 truncate font-medium text-[var(--inno-text)] ${isSidebar ? "text-[length:var(--inno-font-size-caption)]" : "text-[length:var(--inno-font-size-caption)]"}`} />
												{isDirty ? (
													<Tooltip label={t("files.unsavedDraft", "未保存草稿")}>
														<span
															className="inline-flex h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--inno-accent)]"
															aria-label={t("files.unsavedDraft", "未保存草稿")}
														/>
													</Tooltip>
												) : null}
											</span>
											<span className={`mt-0.5 flex min-w-0 items-center gap-1 truncate text-[var(--inno-text-subtle)] ${isSidebar ? "text-[length:var(--inno-font-size-micro)]" : "text-[length:var(--inno-font-size-micro)]"}`}>
												{isSidebar ? (
													<>
														<span className="truncate">{parentDir || t("workspaceStart.rootFolder", "根目录")}</span>
														<span aria-hidden="true">·</span>
													</>
												) : null}
												<span className="shrink-0 tabular-nums">{formatSize(node.size)}</span>
											</span>
										</span>
									</Button>
									{isSidebar && !multiSelectMode ? (
										<IconButton
											size="compact"
											shape="pill"
											className="absolute right-1.5 hidden text-inno-text-subtle group-hover/flat:inline-flex group-focus-within/flat:inline-flex [@media(pointer:coarse)]:inline-flex"
											aria-label={t("workspaceStart.moreFileActions", { name: node.name, defaultValue: `更多操作 · ${node.name}` })}
											onClick={(event) => {
												event.stopPropagation();
												const rect = event.currentTarget.getBoundingClientRect();
												onOpenCtxMenu({
													x: rect.right - 160,
													y: rect.bottom + 4,
													nodePath: node.path,
													workspaceId: activeWorkspaceId,
													isDir: false,
													trigger: event.currentTarget,
												});
											}}
										>
											<Ellipsis size={14} />
										</IconButton>
									) : null}
								</div>
							);
						})}
							{flatWin.bottomSpacerPx > 0 ? <div aria-hidden="true" style={{ height: flatWin.bottomSpacerPx }} /> : null}
						</>
					)}
				</div>
			) : (
				/* Inner react-arborist list owns scrolling; keep scrollbar-gutter off this
				   overflow-hidden wrapper so it never reserves an empty right-edge lane. */
				<div
					ref={treeContainerRef}
					onKeyDownCapture={onOpenFileMenuWithKeyboard}
					className={`relative min-h-0 flex-1 overflow-hidden${isSidebar ? " inno-scroll-bottom-fade pt-0.5" : ""}`}
					onContextMenu={(e) => {
						e.preventDefault();
						onOpenCtxMenu({ x: e.clientX, y: e.clientY, nodePath: "", workspaceId: activeWorkspaceId, isDir: true, isRoot: true });
					}}
					{...getLongPressHandlers((x, y) => onOpenCtxMenu({ x, y, nodePath: "", workspaceId: activeWorkspaceId, isDir: true, isRoot: true }))}
				>
					{isLoadingTree && !arboristData.length ? (
						<div className="p-3 text-xs text-[var(--inno-text-muted)]">{t("preview.loading", "Loading...")}</div>
					) : (
						<>
							<WorkspaceTreeNodeContext.Provider value={treeNodeContext}>
								<WorkspaceMultiSelectContext.Provider value={multiSelectState}>
									<Tree<ArboristNode>
										ref={treeRef}
										data={arboristData}
										className={isSidebar ? "sidebar-scroll" : "workspace-scroll"}
										rowClassName={isSidebar ? "pl-1.5 pr-1" : undefined}
										width="100%"
										height={treeHeight}
										indent={16}
										rowHeight={isSidebar ? (compactUi ? 34 : 38) : 28}
										paddingBottom={isSidebar ? 24 : undefined}
										openByDefault={false}
										disableSelect={disableDirectorySelect}
										disableDrag={busy}
										disableDrop={busy}
										onCreate={onCreate}
										onRename={onRename}
										onDelete={onDelete}
										onMove={onMove}
									>
										{WorkspaceTreeNode}
									</Tree>
								</WorkspaceMultiSelectContext.Provider>
							</WorkspaceTreeNodeContext.Provider>
							{!arboristData.length && (
								<div className="pointer-events-none absolute left-0 top-0 p-3 text-xs text-[var(--inno-text-muted)]">
									{t("preview.empty", "Empty workspace")}
								</div>
							)}
						</>
					)}
				</div>
			)}

			{isSidebar || multiSelectMode ? (
				<div className="inno-sidebar-files-footer flex h-9 flex-none items-center justify-between gap-1.5 border-t border-inno-border px-2.5 text-xs text-inno-text-subtle">
					{multiSelectMode ? (
						<>
							<button
								type="button"
								disabled={selectablePaths.length === 0 || busy}
								aria-label={allSelectableSelected ? t("files.deselectAll", "Deselect all") : t("files.selectAll", "Select all")}
								onClick={onToggleSelectAllFiles}
								className="inno-sidebar-files-select-all flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md border-0 bg-transparent py-1 text-left transition-colors enabled:hover:[&>span:last-child]:text-inno-text focus-visible:outline-none focus-visible:shadow-inno-ring disabled:cursor-not-allowed disabled:opacity-50"
							>
								<span
									className="inno-ui-checkbox pointer-events-none"
									aria-checked={allSelectableSelected ? "true" : selectedSelectableCount > 0 ? "mixed" : "false"}
									aria-hidden="true"
								/>
								<span className={`truncate ${selectedFileIds.length > 0 ? "font-medium text-[var(--inno-text)]" : "text-[var(--inno-text-muted)]"}`}>
									{selectedFileIds.length > 0
										? t("files.selectedShort", "{{count}} selected", { count: selectedFileIds.length })
										: t("files.selectAll", "Select all")}
								</span>
							</button>
							<div className="flex shrink-0 items-center gap-1">
								{selectedFileIds.length > 0 && onAddSelectedToChat ? (
									<Button
										variant="secondary"
										size="compact"
										shape="pill"
										className="h-6 shrink-0 !px-2 text-xs"
										disabled={busy}
										onClick={onAddSelectedToChat}
									>
										<Paperclip size={11} />
										<span>{t("files.addToChatShort", { count: selectedFileIds.length, defaultValue: `对话(${selectedFileIds.length})` })}</span>
									</Button>
								) : null}
								{selectedFileIds.length > 0 ? (
									<Button
										variant="danger"
										size="compact"
										shape="pill"
										className="h-6 shrink-0 !px-2 text-xs"
										disabled={busy}
										title={t("files.deleteSelected", "Delete selected files")}
										onClick={onRequestDeleteSelected}
									>
										<Trash2 size={11} />
										<span>{t("common.delete", "Delete")}</span>
									</Button>
								) : null}
								<Button
									variant="ghost"
									size="compact"
									shape="pill"
									className="h-6 shrink-0 !px-2 text-xs"
									onClick={onToggleMultiSelectMode}
								>
									{t("common.done", "完成")}
								</Button>
							</div>
						</>
					) : (
						<div className="flex min-w-0 items-center gap-1.5">
							<Folder size={13} aria-hidden="true" className="shrink-0" />
							<span className="truncate tabular-nums">
								{showFlatList && filteredFolders.length === 0
									? t("files.fileCount", { count: fileCount })
									: t("files.fileAndFolderCount", {
										files: fileCount,
										folders: showFlatList ? filteredFolders.length : folderCount,
										defaultValue: `${fileCount} 个文件 · ${showFlatList ? filteredFolders.length : folderCount} 个文件夹`,
									})}
							</span>
						</div>
					)}
				</div>
			) : null}

			{/* Drag overlay for ordinary file uploads */}
			{isDragOver && (
				<div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-xl bg-[var(--inno-accent-soft)]">
					<div className={`rounded-lg bg-[var(--inno-surface)] px-4 py-2 text-xs font-medium shadow-sm ${uploadError ? "text-[var(--inno-danger)]" : "text-[var(--inno-accent)]"}`}>
						{uploadError || t("files.dropToUpload", "Drop files to upload")}
					</div>
				</div>
			)}
		</aside>
	);
});
