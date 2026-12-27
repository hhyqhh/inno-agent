import type { ChangeEvent, DragEvent, KeyboardEvent, ReactNode, RefObject } from "react";
import { useTranslation } from "react-i18next";
import {
	Tree,
	type CreateHandler,
	type DeleteHandler,
	type MoveHandler,
	type RenameHandler,
	type TreeApi,
} from "react-arborist";
import { Folder, FolderOpen, PanelLeftClose, Search, Trash2, X } from "lucide-react";
import type { ArboristNode } from "../../types/workspace.js";
import { FileName } from "../FileName.js";
import { Button, IconButton, Input, Tooltip } from "../ui/index.js";
import { getLongPressHandlers } from "../ui/long-press.js";
import type { CtxMenuState } from "./WorkspaceDialogs.js";
import {
	artifactIcon,
	WorkspaceMultiSelectContext,
	WorkspaceTreeNode,
	WorkspaceTreeNodeContext,
	type WorkspaceMultiSelectState,
	type WorkspaceTreeNodeContextValue,
} from "./WorkspaceTreeNode.js";
import {
	artifactToneForName,
	FILTER_ORDER,
	formatSize,
	type ArtifactFilter,
} from "./workspace-file-utils.js";

export interface WorkspaceBrowserTreePaneProps {
	isSidebar: boolean;
	compactTree: boolean;
	sidebarOpen: boolean;
	onCollapseSidebar: () => void;
	activeWorkspaceName: string;
	activeWorkspaceId: string | null;
	currentFilePath: string | null;
	fileWorkspaceId: string | null;
	isLoadingTree: boolean;
	busy: boolean;
	treeToolbarActions: ReactNode;
	skillUploadRef: RefObject<HTMLInputElement | null>;
	onSkillUploadChange: (event: ChangeEvent<HTMLInputElement>) => void;
	searchQuery: string;
	onSearchQueryChange: (value: string) => void;
	typeFilter: ArtifactFilter;
	onTypeFilterChange: (filter: ArtifactFilter) => void;
	showFlatList: boolean;
	arboristData: ArboristNode[];
	allFiles: ArboristNode[];
	filteredFiles: ArboristNode[];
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
}

export function WorkspaceBrowserTreePane({
	isSidebar,
	compactTree,
	sidebarOpen,
	onCollapseSidebar,
	activeWorkspaceName,
	activeWorkspaceId,
	currentFilePath,
	fileWorkspaceId,
	isLoadingTree,
	busy,
	treeToolbarActions,
	skillUploadRef,
	onSkillUploadChange,
	searchQuery,
	onSearchQueryChange,
	typeFilter,
	onTypeFilterChange,
	showFlatList,
	arboristData,
	allFiles,
	filteredFiles,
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
}: WorkspaceBrowserTreePaneProps) {
	const { t } = useTranslation();

	return (
		<aside
			className={isSidebar ? "inno-workspace-tree-pane relative flex min-h-0 flex-col overflow-hidden" : `inno-workspace-card inno-workspace-pane inno-workspace-tree-pane relative flex min-h-0 flex-col overflow-hidden rounded-[10px] border border-inno-border bg-inno-surface shadow-[0_1px_2px_rgba(31,35,40,0.035)] transition-opacity duration-200 ${compactTree ? "absolute inset-3 z-20 bg-[var(--inno-surface)]" : "max-md:absolute max-md:inset-3 max-md:z-20 max-md:bg-[var(--inno-surface)]"} ${isDragOver ? "border-[var(--inno-accent)] bg-[var(--inno-accent-soft)]" : ""} ${sidebarOpen ? "opacity-100" : "pointer-events-none opacity-0 max-md:hidden"}`}
			inert={isSidebar ? undefined : !sidebarOpen}
			onKeyDown={(event) => {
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
					{/* Match the Inno Agent header's 28px action row. */}
					<div className="flex min-h-7 items-center justify-between gap-2">
						<h1 className="min-w-0 truncate text-base font-semibold tracking-tight text-[var(--inno-text)]">{t("nav.files")}</h1>
						<div className="flex shrink-0 items-center gap-1">
							{treeToolbarActions}
						</div>
					</div>
				</div>
			) : null}
			{/* Workspace name row (sidebar) / Tree toolbar (split/compact pane) */}
			<div className={`inno-workspace-subheader inno-workspace-tree-toolbar flex shrink-0 items-center gap-1 [&_.inno-ui-icon-button]:leading-[0] ${isSidebar ? "h-auto min-h-[26px] border-0 bg-transparent px-3 pt-0.5 pb-1" : "h-10 border-b border-[var(--inno-border)] bg-[var(--inno-surface)] px-2.5"}`}>
				{!isSidebar ? <IconButton
					size="xs"
					className={compactTree ? undefined : "hidden max-md:inline-flex"}
					title={t("common.collapseSidebar", "收起侧栏")}
					aria-label={t("common.collapseSidebar", "收起侧栏")}
					onClick={onCollapseSidebar}
				><PanelLeftClose size={16} /></IconButton> : null}
				<div className="min-w-0 flex-1">
					<Tooltip label={activeWorkspaceName || t("workspace.title")} tier="passive" onlyWhenTruncated>
						<span className={`flex min-w-0 items-center gap-1.5 text-xs font-medium ${isSidebar ? "text-[var(--inno-text-muted)]" : "max-w-[220px] px-1 text-[var(--inno-text)]"}`}>
							<FolderOpen size={14} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
							<span className="inno-file-name-stem min-w-0 truncate">{activeWorkspaceName || t("workspace.title")}</span>
						</span>
					</Tooltip>
				</div>
				{!isSidebar ? treeToolbarActions : null}
				<input ref={skillUploadRef} type="file" multiple accept=".zip,application/zip,.md,text/markdown" className="hidden" onChange={onSkillUploadChange} />
			</div>

			{isSidebar ? (
				<div className="inno-sidebar-file-search relative mx-3 mt-1.5 flex-none">
					<Search size={14} className="inno-ui-input-leading-adornment pointer-events-none absolute left-2 top-1/2 z-[1] -translate-y-1/2 text-inno-text-subtle" aria-hidden="true" />
					<Input
						size="sm"
						hasLeadingAdornment
						hasTrailingAdornment={Boolean(searchQuery)}
						className="rounded-full bg-[var(--inno-surface)] text-xs"
						value={searchQuery}
						onChange={(event) => onSearchQueryChange(event.target.value)}
						aria-label={t("files.searchFiles")}
						placeholder={t("files.searchFiles")}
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

			{/* Lightweight type filter pills aligned with NotebookSidebar (secondary active, ghost idle). */}
			<div className={`inno-workspace-filter-bar flex shrink-0 flex-wrap gap-1 ${isSidebar ? "border-0 px-3 pt-2 pb-1.5" : "border-b border-[var(--inno-border)] px-2.5 py-2"}`}>
				{FILTER_ORDER.map((filter) => {
					const active = typeFilter === filter;
					return (
						<Button
							key={filter}
							variant={active ? "secondary" : "ghost"}
							size="compact"
							shape="pill"
							className={`inno-filter-button h-6 shrink-0 !px-2.5 text-xs ${
								active
									? "text-[var(--inno-text)]"
									: "text-[var(--inno-text-subtle)] hover:text-[var(--inno-text)]"
							}`}
							aria-pressed={active}
							onClick={() => onTypeFilterChange(filter)}
						>
							{t(`workspace.filters.${filter}`)}
						</Button>
					);
				})}
			</div>

			{uploadError ? <div className="border-b border-[var(--inno-border)] bg-[var(--inno-danger-bg)] px-3 py-2 text-xs text-[var(--inno-danger)]" role="alert">{uploadError}</div> : null}

			{/* Tree (unfiltered) or flat type-filtered file list */}
			{showFlatList ? (
				<div className={`workspace-scroll min-h-0 flex-1 overflow-y-auto px-1.5 py-1.5${isSidebar ? " inno-scroll-bottom-fade mx-1.5 pt-1 pb-[var(--inno-scroll-bottom-fade-size)]" : ""}`}>
					{filteredFiles.length === 0 ? (
						<div className="inno-sidebar-files-empty p-3 text-xs text-[var(--inno-text-muted)]">{t(searchQuery.trim() ? "files.noResults" : "preview.empty")}</div>
					) : (
						filteredFiles.map((node) => {
							const tone = artifactToneForName(node.name);
							const checked = multiSelectMode && selectedFileIdSet.has(node.path);
							const selected = multiSelectMode
								? checked
								: (!isSidebar && fileWorkspaceId === activeWorkspaceId && currentFilePath === node.path);
							return (
								<Button
									variant="ghost"
									size="sm"
									key={node.path}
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
										? "inno-sidebar-file-result h-auto min-h-[52px] w-full justify-start gap-2 text-left enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-text aria-[pressed=true]:bg-inno-sidebar-active aria-[pressed=true]:text-inno-text [&>span:last-child]:text-left"
										: `flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors ${
											selected ? "bg-[var(--inno-accent-soft)]" : "hover:bg-[var(--inno-surface-muted)]"
										}`}
								>
									{multiSelectMode ? (
										<span
											className="inno-ui-checkbox pointer-events-none"
											aria-checked={checked}
											aria-hidden="true"
										/>
									) : null}
									<span className={`inno-workspace-file-icon flex h-8 w-8 shrink-0 items-center justify-center rounded-lg${isSidebar ? " text-inno-text-subtle [&>svg]:h-4 [&>svg]:w-4" : ""}`} style={isSidebar ? undefined : { background: tone.bg, color: tone.fg }}>
										{artifactIcon(node.name)}
									</span>
									<span className="min-w-0 flex-1">
										<FileName name={node.name} className={`block truncate font-medium text-[var(--inno-text)] ${isSidebar ? "text-sm" : "text-[length:var(--inno-font-size-caption)]"}`} />
										<span className={`mt-0.5 block text-[var(--inno-text-subtle)] ${isSidebar ? "text-xs" : "text-[length:var(--inno-font-size-micro)]"}`}>{formatSize(node.size)}</span>
									</span>
								</Button>
							);
						})
					)}
				</div>
			) : (
				<div
					ref={treeContainerRef}
					onKeyDownCapture={onOpenFileMenuWithKeyboard}
					className={`workspace-scroll relative min-h-0 flex-1 overflow-hidden${isSidebar ? " inno-scroll-bottom-fade mx-1.5 pt-1" : ""}`}
					onContextMenu={(e) => {
						// Right-click on empty space → create at workspace root.
						e.preventDefault();
						onOpenCtxMenu({ x: e.clientX, y: e.clientY, nodePath: "", workspaceId: activeWorkspaceId, isDir: true, isRoot: true });
					}}
					{...getLongPressHandlers((x, y) => onOpenCtxMenu({ x, y, nodePath: "", workspaceId: activeWorkspaceId, isDir: true, isRoot: true }))}
				>
					{isLoadingTree && !arboristData.length ? (
						<div className="p-3 text-xs text-[var(--inno-text-muted)]">{t("preview.loading", "Loading...")}</div>
					) : (
						<>
							{/* Always mount the Tree (even when empty) so treeRef is available
							    for root-level create actions from the context menu. Pass the
							    stable WorkspaceTreeNode component reference directly instead of
							    an inline arrow function so react-window does not unmount/remount
							    every visible row on WorkspaceBrowser re-renders. */}
							<WorkspaceTreeNodeContext.Provider value={treeNodeContext}>
								<WorkspaceMultiSelectContext.Provider value={multiSelectState}>
									<Tree<ArboristNode>
										ref={treeRef}
										data={arboristData}
										width="100%"
										height={treeHeight}
										indent={16}
										rowHeight={isSidebar ? 36 : 28}
										// The virtual list owns its scroll extent, including room to clear the 24px fade.
										paddingBottom={isSidebar ? 24 : undefined}
										openByDefault={false}
										disableSelect={(node) => !node.isLeaf}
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
				<div className="inno-sidebar-files-footer flex h-9 flex-none items-center justify-between gap-2 border-t border-inno-border px-3 text-xs text-inno-text-subtle">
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
								{selectedFileIds.length > 0 ? (
									<Button
										variant="danger"
										size="compact"
										shape="pill"
										className="h-6 shrink-0 !px-2.5 text-xs"
										disabled={busy}
										title={t("files.deleteSelected", "Delete selected files")}
										onClick={onRequestDeleteSelected}
									>
										<Trash2 size={12} />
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
									{t("common.cancel", "Cancel")}
								</Button>
							</div>
						</>
					) : (
						<>
							<Folder size={14} aria-hidden="true" />
							<span>{t("files.fileCount", { count: showFlatList ? filteredFiles.length : allFiles.length })}</span>
						</>
					)}
				</div>
			) : null}

			{/* Drag overlay */}
			{isDragOver && (
				<div className="pointer-events-none absolute inset-0 flex items-center justify-center rounded-xl bg-[var(--inno-accent-soft)]">
					<div className={`rounded-lg bg-[var(--inno-surface)] px-4 py-2 text-xs font-medium shadow-sm ${uploadError ? "text-[var(--inno-danger)]" : "text-[var(--inno-accent)]"}`}>
						{uploadError || t("files.dropToUpload", "Drop files to upload")}
					</div>
				</div>
			)}
		</aside>
	);
}
