import { createContext, lazy, memo, Suspense, useCallback, useContext, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Tree, type NodeRendererProps, type TreeApi, type CreateHandler, type RenameHandler, type DeleteHandler, type MoveHandler } from "react-arborist";
import { AlertTriangle, AppWindow, ArrowLeft, RefreshCw, FileText, FileType, FilePlus, FolderPlus, Globe, File, FolderOpen, Folder, Pencil, Save, PanelLeftClose, Sparkles, Presentation, FileSpreadsheet, Check, Download, ListChecks, Trash2, Search, ChevronRight, X } from "lucide-react";
import { workspaceStore, isStartTabKey, previewTabKey } from "../stores/workspace-store.js";
import { reconcileWorkspaceAfterTabRemoved } from "../stores/workspace-surface.js";
import { WorkspaceStartPage } from "./WorkspaceStartPage.js";
import { workspaceFileUrl, workspaceFolderZipUrl, triggerDownload } from "../api/workspace.js";
import { workspacesStore } from "../stores/workspaces-store.js";
import { sessionsStore } from "../stores/sessions-store.js";
import { appStore } from "../stores/app-store.js";
import { settingsStore } from "../stores/settings-store.js";
import { getSessionWorkspace } from "../api/workspaces.js";
import { RunButton } from "./terminal/RunButton.js";
import type { WorkspaceFileDetail, WorkspaceFileKind } from "../types/workspace.js";
import { ARBORIST_INTERNAL_ROOT_ID, type ArboristNode, toArboristNodes } from "../types/workspace.js";
import { useStoreSnapshot } from "./hooks.js";
import {
	ContextMenu,
	type ContextMenuItem,
	Button,
	ConfirmCard,
	Dialog,
	focusWithoutTooltip,
	IconButton,
	Input,
	PromptButton,
	pushNotice,
	Tooltip,
	Spinner,
} from "./ui/index.js";
import { getLongPressHandlers } from "./ui/long-press.js";
import { FileName } from "./FileName.js";
import { WorkspaceOpenWithMenu } from "./WorkspaceOpenWithMenu.js";
import { WorkspaceFileBar, WorkspaceFileBarLeadingContext, type WorkspaceFileBarLeadingEntry } from "./WorkspaceFileBar.js";
import type { WordEditorHandle } from "./office/WordEditor.js";
import { OfficeEditorSession, type OfficeSessionHandle } from "./office/OfficeEditorSession.js";
import { buildDragFilePanel, hiddenDragImage } from "./chat/smart-input/drag-utils.js";
import { DEFAULT_UPLOAD_MAX_LABEL, getOversizedFiles } from "../utils/upload-limits.js";
import {
	artifactToneForName,
	collectFilesByExtension,
	filesFromDataTransfer,
	FILTER_EXTS,
	FILTER_ORDER,
	formatSize,
	isCsvName,
	isEditable,
	langFromName,
	type ArtifactFilter,
} from "./workspace/workspace-file-utils.js";
import { CodeEditorPane, MarkdownEditorPane, Preview, StreamingPreviewPane } from "./workspace/WorkspacePreviewPanes.js";
import "@earendil-works/pi-web-ui";

const WordEditor = lazy(() => import("./office/WordEditor.js"));

type PreviewFileHandler = (minimumWidth: number) => void | Promise<void>;
const TREE_PANE_WIDTH = 260;
const PREVIEW_MIN_WIDTH = 150;
const WORKSPACE_BROWSER_GAP = 12;
const WORKSPACE_BROWSER_PADDING = 12;
// The browser uses `p-3` and `gap-3` in split mode. Include those tracks
// when deciding whether the file tree can share space with the preview.
const CONTENT_REVEAL_WIDTH = TREE_PANE_WIDTH
	+ PREVIEW_MIN_WIDTH
	+ WORKSPACE_BROWSER_GAP
	+ WORKSPACE_BROWSER_PADDING * 2;
const DEFAULT_PREVIEW_PANEL_WIDTH = 560;

function nodeIcon(name: string, isDir: boolean, isOpen: boolean) {
	if (isDir) return isOpen ? <FolderOpen size={14} /> : <Folder size={14} />;
	const lower = name.toLowerCase();
	if (lower.endsWith(".md")) return <FileText size={14} />;
	if (lower.endsWith(".pdf")) return <FileType size={14} />;
	if (lower.endsWith(".html") || lower.endsWith(".htm")) return <Globe size={14} />;
	if (lower.endsWith(".pptx")) return <Presentation size={14} />;
	if (lower.endsWith(".xlsx")) return <FileSpreadsheet size={14} />;
	if (lower.endsWith(".doc") || lower.endsWith(".docx")) return <FileText size={14} />;
	return <File size={14} />;
}

function artifactIcon(name: string, kind?: WorkspaceFileKind) {
	const lower = name.toLowerCase();
	if (kind === "image") return <FileType size={17} />;
	if (lower.endsWith(".pptx")) return <Presentation size={17} />;
	if (lower.endsWith(".xlsx") || isCsvName(lower)) return <FileSpreadsheet size={17} />;
	if (lower.endsWith(".pdf")) return <FileType size={17} />;
	if (lower.endsWith(".html") || lower.endsWith(".htm")) return <Globe size={17} />;
	if (lower.endsWith(".docx") || lower.endsWith(".md") || lower.endsWith(".markdown")) return <FileText size={17} />;
	return <File size={17} />;
}

/* ---------- File Content Pane (preview + edit) ---------- */

interface WordEditingSession {
	file: WorkspaceFileDetail;
	workspaceId: string | null;
}

const updateEditBuffer = (value: string) => workspaceStore.updateEditBuffer(value);

const FileContentPane = memo(function FileContentPane({ onToggleSidebar, sidebarOpen, emptyWhenUnselected = false, wordEditing, onEditWord, officeEditingActive, onEditOffice }: { onToggleSidebar?: () => void; sidebarOpen: boolean; emptyWhenUnselected?: boolean; wordEditing: WordEditingSession | null; onEditWord(file: WorkspaceFileDetail, workspaceId: string | null): void; officeEditingActive: boolean; onEditOffice(file: WorkspaceFileDetail, workspaceId: string | null): void }) {
	const { t } = useTranslation();
	const state = useStoreSnapshot(workspaceStore, () => ({
		file: workspaceStore.currentFile,
		isLoadingFile: workspaceStore.isLoadingFile,
		isEditing: workspaceStore.isEditing,
		editBuffer: workspaceStore.editBuffer,
		isSaving: workspaceStore.isSaving,
		error: workspaceStore.previewError || workspaceStore.error,
		streamingPreview: workspaceStore.streamingPreview,
		activePreviewPath: workspaceStore.activePreviewPath,
		fileWorkspaceId: workspaceStore.currentFileWorkspaceId,
		workspaceId: workspaceStore.activeWorkspaceId,
	}));
	const officeEditorPlugins = useStoreSnapshot(settingsStore, () => ({
		wordEnabled: settingsStore.settings?.plugins?.wordEditor?.enabled !== false,
		xlsxEnabled: settingsStore.settings?.plugins?.xlsxEditor?.enabled !== false,
		pptxEnabled: settingsStore.settings?.plugins?.pptxEditor?.enabled !== false,
	}));

	const canEdit = state.file != null && isEditable(state.file.kind);
	const [previewLeading, setPreviewLeading] = useState<WorkspaceFileBarLeadingEntry>(null);

	useEffect(() => {
		setPreviewLeading(null);
	}, [state.activePreviewPath]);

	const handleSaveTextFile = useCallback(async () => {
		const fileName = state.file?.name;
		await workspaceStore.saveFile();
		if (fileName && !workspaceStore.previewError && !workspaceStore.error) {
			pushNotice({
				id: "workspace-file-saved",
				scope: "workspace",
				tone: "success",
				title: t("wordEditor.savedToast", "已保存 {{name}}", { name: fileName }),
			});
		}
	}, [state.file?.name, t]);

	if (state.streamingPreview) {
		return <StreamingPreviewPane key={state.streamingPreview.id} preview={state.streamingPreview} onToggleSidebar={onToggleSidebar} sidebarOpen={sidebarOpen} />;
	}
	if (isStartTabKey(state.activePreviewPath)) return <WorkspaceStartPage onToggleTree={onToggleSidebar} treeOpen={sidebarOpen} />;
	if (emptyWhenUnselected && !state.activePreviewPath && !state.file) return null;
	// While the inline DOCX editor owns this tab it also renders the shared file
	// bar; a second bar underneath would duplicate the title and actions. Same
	// for the pptx/xlsx edit layer, which lives in the parent alongside it.
	if (wordEditing) return null;
	if (officeEditingActive) return null;

	if (state.isEditing && state.file) {
		const isMd = state.file.kind === "markdown";
		return (
			<div className="flex h-full flex-col">
				<WorkspaceFileBar
					name={state.file.name}
					path={state.file.path}
					onToggleSidebar={onToggleSidebar}
					sidebarOpen={sidebarOpen}
					leading={
						<Button
							size="xs"
							variant="ghost"
							shape="pill"
							aria-label={t("wordEditor.back", "返回预览")}
							disabled={state.isSaving}
							onClick={() => workspaceStore.cancelEditing()}
						>
							<ArrowLeft size={14} />
							<span className="inno-filebar-action-label">{t("wordEditor.back", "返回预览")}</span>
						</Button>
					}
				>
					<Button
						size="xs"
						variant="primary"
						shape="pill"
						aria-label={t("common.save", "Save")}
						disabled={state.isSaving}
						onClick={() => void handleSaveTextFile()}
					>
						<Check size={13} />
						<span className="inno-filebar-action-label">{t("common.save", "Save")}</span>
					</Button>
				</WorkspaceFileBar>
				{/* Reusing CodeMirror across file tabs merges their undo histories.
				    Remount both editor kinds per path; drafts remain owned by the store. */}
				<div key={state.activePreviewPath} className="min-h-0 flex-1">
					{isMd ? (
						<MarkdownEditorPane value={state.editBuffer} onChange={updateEditBuffer} />
					) : (
						<CodeEditorPane value={state.editBuffer} onChange={updateEditBuffer} lang={langFromName(state.file.name)} />
					)}
				</div>
			</div>
		);
	}

	const defaultLeading = state.file?.kind === "pdf" ? (
		<span className="text-xs text-[var(--inno-text-subtle)]">{t("preview.pdfDocMeta", "PDF 文档")}</span>
	) : null;

	// Read-only view
	return (
		<div className="flex h-full flex-col">
			<WorkspaceFileBar
				name={state.file?.name ?? t("preview.noFile", "No file selected")}
				path={state.file?.path}
				leading={previewLeading?.node ?? defaultLeading}
				onToggleSidebar={onToggleSidebar}
				sidebarOpen={sidebarOpen}
			>
				{state.file && state.fileWorkspaceId === state.workspaceId ? <RunButton filePath={state.file.path} /> : null}
				{state.file ? <WorkspaceOpenWithMenu
					key={previewTabKey({ path: state.file.path, workspaceId: state.fileWorkspaceId })}
					path={state.file.path}
					workspaceId={state.fileWorkspaceId}
					disabled={state.isLoadingFile}
					allowDownload={!window.innoDesktop?.openWorkspaceFile || !/\.docx?$/i.test(state.file.name)}
					onOpenPreview={window.innoDesktop?.openWorkspaceFile ? undefined : () => {
						if (state.activePreviewPath) workspaceStore.activatePreview(state.activePreviewPath);
					}}
				/> : null}
				{state.file?.format === "docx" && officeEditorPlugins.wordEnabled ? <Button variant="primary" size="xs" shape="pill" className="inno-filebar-edit-pill" aria-label={t("common.edit", "Edit")} title={t("common.edit", "Edit")} disabled={state.isLoadingFile} onClick={() => onEditWord(state.file!, state.fileWorkspaceId)}>
					<Pencil size={12} /><span className="inno-filebar-action-label">{t("common.edit", "Edit")}</span>
				</Button> : null}
				{(state.file?.format === "pptx" && officeEditorPlugins.pptxEnabled) || (state.file?.format === "xlsx" && officeEditorPlugins.xlsxEnabled) ? (
					<Button variant="primary" size="xs" shape="pill" className="inno-filebar-edit-pill" aria-label={t("common.edit", "Edit")} title={t("common.edit", "Edit")} disabled={state.isLoadingFile} onClick={() => onEditOffice(state.file!, state.fileWorkspaceId)}>
						<Pencil size={12} /><span className="inno-filebar-action-label">{t("common.edit", "Edit")}</span>
					</Button>
				) : null}
				{canEdit && (
					<Button
						variant="primary"
						size="xs"
						shape="pill"
						className="inno-filebar-edit-pill"
						onClick={() => workspaceStore.startEditing()}
					>
						<Pencil size={12} />
						<span className="inno-filebar-action-label">{t("common.edit", "Edit")}</span>
					</Button>
				)}
			</WorkspaceFileBar>
			{/* Inner previews (PDF/OOXML/Markdown/code/image) manage their own scrollbars;
			    keeping workspace-scroll here reserves an empty right-edge scrollbar gutter. */}
			<div className="min-h-0 flex-1 overflow-hidden">
				<WorkspaceFileBarLeadingContext.Provider value={setPreviewLeading}>
					{state.error ? <div className="p-4 text-sm text-[var(--inno-danger)]">{state.error}</div> : null}
					{!state.error && state.file ? <Preview file={state.file} isLoading={state.isLoadingFile} /> : null}
					{!state.error && !state.file ? <div className="flex h-full items-center justify-center text-sm text-[var(--inno-text-muted)]">{state.isLoadingFile ? <Spinner size={18} /> : t("preview.noPreview", "Nothing to preview")}</div> : null}
				</WorkspaceFileBarLeadingContext.Provider>
			</div>
		</div>
	);
});

const MountedWordEditorLayer = memo(function MountedWordEditorLayer({
	tabKey,
	session,
	active,
	loadingLabel,
	onRegisterRef,
	onCloseKey,
}: {
	tabKey: string;
	session: WordEditingSession;
	active: boolean;
	loadingLabel: string;
	onRegisterRef: (key: string, handle: WordEditorHandle | null) => void;
	onCloseKey: (key: string) => void;
}) {
	const handleRef = useCallback((handle: WordEditorHandle | null) => {
		onRegisterRef(tabKey, handle);
	}, [onRegisterRef, tabKey]);
	const handleClose = useCallback(() => {
		onCloseKey(tabKey);
	}, [onCloseKey, tabKey]);
	return (
		<div className={`inno-editor-layer absolute inset-0 flex flex-col ${active ? "" : "invisible"}`} inert={!active || undefined} aria-hidden={!active || undefined}>
			<Suspense fallback={<div role="status" className="flex flex-1 items-center justify-center text-sm text-[var(--inno-text-muted)]">{loadingLabel}</div>}>
				<WordEditor
					ref={handleRef}
					file={session.file}
					workspaceId={session.workspaceId}
					active={active}
					onClose={handleClose}
				/>
			</Suspense>
		</div>
	);
});

const MountedOfficeEditorLayer = memo(function MountedOfficeEditorLayer({
	tabKey,
	session,
	active,
	onRegisterRef,
	onCloseKey,
}: {
	tabKey: string;
	session: WordEditingSession;
	active: boolean;
	onRegisterRef: (key: string, handle: OfficeSessionHandle | null) => void;
	onCloseKey: (key: string) => void;
}) {
	const handleRef = useCallback((handle: OfficeSessionHandle | null) => {
		onRegisterRef(tabKey, handle);
	}, [onRegisterRef, tabKey]);
	const handleClose = useCallback(() => {
		onCloseKey(tabKey);
	}, [onCloseKey, tabKey]);
	return (
		<OfficeEditorSession
			ref={handleRef}
			file={session.file}
			workspaceId={session.workspaceId}
			active={active}
			onClose={handleClose}
		/>
	);
});

/* ---------- Custom Node Renderer ---------- */

interface WorkspaceDragItem {
	name: string;
	path: string;
	source: "workspace";
}

interface WorkspaceMultiSelectState {
	enabled: boolean;
	selectedIds: ReadonlySet<string>;
	selectedFiles: ReadonlyArray<WorkspaceDragItem>;
	toggleFile: (path: string) => void;
	addFile: (path: string) => void;
	exit: () => void;
}

const WorkspaceMultiSelectContext = createContext<WorkspaceMultiSelectState>({
	enabled: false,
	selectedIds: new Set(),
	selectedFiles: [],
	toggleFile: () => undefined,
	addFile: () => undefined,
	exit: () => undefined,
});

interface WorkspaceTreeNodeContextValue {
	isSidebar: boolean;
	onPreviewFile?: PreviewFileHandler;
}

const WorkspaceTreeNodeContext = createContext<WorkspaceTreeNodeContextValue>({
	isSidebar: false,
});

function collectSelectedWorkspaceFiles(nodes: ArboristNode[], selectedIds: ReadonlySet<string>, out: WorkspaceDragItem[] = []): WorkspaceDragItem[] {
	for (const node of nodes) {
		if (node.isLeaf && selectedIds.has(node.path)) {
			out.push({ name: node.name, path: node.path, source: "workspace" });
		}
		if (node.children) collectSelectedWorkspaceFiles(node.children, selectedIds, out);
	}
	return out;
}

/** Reveal a file nested below closed folders before applying arborist selection. */
function revealAndSelectTreeFile(tree: TreeApi<ArboristNode> | null, path: string): void {
	if (!tree || !path) return;
	tree.openParents(path);

	const selectVisibleNode = () => {
		const node = tree.get(path);
		if (!node) return false;
		if (!node.isSelected) node.select();
		tree.scrollTo(path);
		return true;
	};

	// openParents updates the visible virtualized rows on the next render. Try
	// immediately for an already-visible file, then once more after that render.
	if (!selectVisibleNode()) window.requestAnimationFrame(selectVisibleNode);
}

function createWorkspaceDragImage(items: ReadonlyArray<WorkspaceDragItem>): HTMLElement {
	// Same shared panel the smart-input follower uses, so drags look identical
	// whether or not smart input is enabled.
	return buildDragFilePanel(items, true);
}

function Node({ node, style, dragHandle }: NodeRendererProps<ArboristNode>) {
	const { isSidebar, onPreviewFile } = useContext(WorkspaceTreeNodeContext);
	const rowRef = useRef<HTMLDivElement>(null);
	const isDir = !node.isLeaf;
	const isFileDragSource = node.isLeaf && !node.isEditing;
	const multiSelect = useContext(WorkspaceMultiSelectContext);
	const selected = multiSelect.enabled ? multiSelect.selectedIds.has(node.data.path) : !isSidebar && node.isSelected;

	const row = (
		<div
			// Files use the native file-binding drag source below. Keeping the
			// arborist drag handle on the same element makes react-dnd treat the
			// file drag as a tree move and prevents the composer from receiving it.
			ref={(element) => {
				rowRef.current = element;
				if (!isFileDragSource) dragHandle?.(element);
			}}
			draggable={isFileDragSource}
			style={style}
			data-ws-path={node.data.path}
			data-selected={selected}
			className={isSidebar ? `inno-sidebar-file-row group text-sm${isFileDragSource ? " inno-smart-ws-drag-row" : ""}` : `group flex items-center gap-1.5 rounded-md px-2 py-1 text-xs cursor-pointer select-none ${
				selected
					? "bg-[var(--inno-accent-soft)] text-[var(--inno-accent)]"
					: "text-[var(--inno-text-muted)] hover:bg-[var(--inno-surface-muted)] hover:text-[var(--inno-text)]"
			} ${isFileDragSource ? "inno-smart-ws-drag-row" : ""}`}
			onDragStart={(event) => {
				if (!isFileDragSource) return;
				event.stopPropagation();
				const item = { name: node.data.name, path: node.data.path, source: "workspace" as const };
				const items = multiSelect.enabled && multiSelect.selectedIds.has(node.data.path) && multiSelect.selectedFiles.length > 0
					? [...multiSelect.selectedFiles]
					: [item];
				const payload = items.length === 1 ? items[0] : { source: "workspace" as const, items };
				if (items.length > 1) event.currentTarget.dataset.multiDrag = "1";
				event.dataTransfer.setData("application/x-inno-file", JSON.stringify(payload));
				event.dataTransfer.setData("text/plain", `ws:${node.data.path}`);
				event.dataTransfer.effectAllowed = "copy";
				const dragImage = createWorkspaceDragImage(items);
				window.dispatchEvent(new CustomEvent("inno-smart-dragstart", { detail: { items } }));
				if (document.body.classList.contains("inno-smart-dragging")) {
					// Smart input renders its own live follower; hide the native snapshot.
					event.dataTransfer.setDragImage(hiddenDragImage(), 0, 0);
				} else {
					// Keep the drag preview above the pointer. The composer uses the area
					// under the pointer for attachment chips and smart-input feedback; a
					// centered preview would cover that target while dragging.
					event.dataTransfer.setDragImage(dragImage, 6, dragImage.offsetHeight + 2);
				}
				window.setTimeout(() => dragImage.remove(), 0);
			}}
			onDragEnd={(event) => {
				if (!isFileDragSource) return;
				event.stopPropagation();
				// A finished multi-file drag has served its purpose; leave
				// multi-select so the browser returns to its normal state.
				if (event.currentTarget.dataset.multiDrag === "1") {
					delete event.currentTarget.dataset.multiDrag;
					multiSelect.exit?.();
				}
				window.dispatchEvent(new CustomEvent("inno-smart-dragend"));
			}}
			onClick={(e) => {
				e.stopPropagation();
				if (isDir) node.toggle();
				else {
					if (multiSelect.enabled) {
						multiSelect.toggleFile(node.data.path);
						return;
					}
					if (!isSidebar && node.isSelected) {
						node.deselect();
						if (onPreviewFile) {
							void onPreviewFile(DEFAULT_PREVIEW_PANEL_WIDTH);
							return;
						}
						return;
					}
					if (isSidebar) node.deselect();
					else node.select();
					workspaceStore.clearStreamingPreview();
					if (onPreviewFile) void onPreviewFile(DEFAULT_PREVIEW_PANEL_WIDTH);
					else {
						if (appStore.workspaceWidth < CONTENT_REVEAL_WIDTH) {
							appStore.setWorkspaceWidth(DEFAULT_PREVIEW_PANEL_WIDTH);
						}
						if (appStore.workspaceMode === "quarter") {
							appStore.setWorkspaceMode("half");
						}
					}
					void workspaceStore.selectFile(node.data.path);
				}
			}}
			onContextMenu={(e) => {
				e.preventDefault();
				e.stopPropagation();
				if (!isDir && !selected) {
					if (multiSelect.enabled) multiSelect.addFile(node.data.path);
					else node.select();
				}
				const ev = new CustomEvent("workspace-ctx", { detail: { x: e.clientX, y: e.clientY, node: node.data }, bubbles: true });
				e.currentTarget.dispatchEvent(ev);
			}}
			{...getLongPressHandlers((x, y) => {
				if (!isDir && !selected) {
					if (multiSelect.enabled) multiSelect.addFile(node.data.path);
					else node.select();
				}
				rowRef.current?.dispatchEvent(new CustomEvent("workspace-ctx", { detail: { x, y, node: node.data }, bubbles: true }));
			})}
		>
			{isSidebar ? (
				// Share one fixed 15px leading slot between folder chevrons and
				// file checkboxes so toggling multi-select never shifts file icons
				// or filenames horizontally relative to sibling folders.
				<span className="inno-sidebar-file-leading" aria-hidden={isDir || !multiSelect.enabled ? "true" : undefined}>
					{isDir ? (
						<ChevronRight size={12} className={`inno-sidebar-file-chevron${node.isOpen ? " is-open" : ""}`} aria-hidden="true" />
					) : multiSelect.enabled ? (
						<span
							className="inno-ui-checkbox pointer-events-none"
							role="checkbox"
							aria-checked={selected}
							aria-label={node.data.name}
						/>
					) : null}
				</span>
			) : multiSelect.enabled && !isDir ? (
				<span
					className="inno-ui-checkbox pointer-events-none"
					role="checkbox"
					aria-checked={selected}
					aria-label={node.data.name}
				/>
			) : null}
			<span className="inno-workspace-file-icon flex h-4 w-4 shrink-0 items-center justify-center text-[var(--inno-text-subtle)]">
				{nodeIcon(node.data.name, isDir, node.isOpen)}
			</span>
			{node.isEditing ? (
				<Input
					size="sm"
					autoFocus
					className="min-w-0 flex-1 rounded border border-[var(--inno-border)] bg-[var(--inno-surface)] px-1 py-0.5 text-xs outline-none"
					defaultValue={node.data.name}
					onFocus={(e) => {
						const val = e.currentTarget.value;
						const dotIdx = node.isLeaf ? val.lastIndexOf(".") : -1;
						e.currentTarget.setSelectionRange(0, dotIdx > 0 ? dotIdx : val.length);
					}}
					onBlur={() => node.reset()}
					onKeyDown={(e) => {
						if (e.key === "Escape") node.reset();
						if (e.key === "Enter") node.submit(e.currentTarget.value);
					}}
				/>
			) : (
				<>
					<FileName name={node.data.name} className="min-w-0 flex-1" />
					{node.isLeaf && <span className={isSidebar ? "inno-sidebar-file-size text-xs" : "text-[length:var(--inno-font-size-2xs)] opacity-50"}>{formatSize(node.data.size)}</span>}
				</>
			)}
		</div>
	);
	return row;
}

/* ---------- Context Menu ---------- */

interface CtxMenuState {
	x: number;
	y: number;
	nodePath: string;
	workspaceId: string | null;
	trigger?: HTMLElement;
	isDir: boolean;
	/** True when the menu was opened on empty tree space (create at root). */
	isRoot?: boolean;
}

function WorkspaceContextMenu({ state, onClose, treeRef, onOpenFile }: { state: CtxMenuState; onClose: () => void; treeRef: React.RefObject<TreeApi<ArboristNode> | null>; onOpenFile: (path: string, workspaceId: string | null) => void }) {
	const { t } = useTranslation();
	const workspaceId = state.workspaceId ?? undefined;
	const fileActions: ContextMenuItem[] = state.isDir ? [] : [
		{ icon: <AppWindow size={14} />, label: t("preview.openInPreview", "在文件预览中打开"), onSelect: () => onOpenFile(state.nodePath, state.workspaceId) },
		{ icon: <Download size={14} />, label: t("preview.downloadCopy", "下载副本"), onSelect: () => triggerDownload(workspaceFileUrl(state.nodePath, workspaceId, true)) },
	];
	const items: ContextMenuItem[] = state.isRoot
		? [
			{ icon: <FilePlus size={14} />, label: t("files.newFile", "New File"), onSelect: () => { treeRef.current?.create({ parentId: null, type: "leaf" }); } },
			{ icon: <FolderPlus size={14} />, label: t("files.newFolder", "New Folder"), onSelect: () => { treeRef.current?.create({ parentId: null, type: "internal" }); } },
			{ icon: <Download size={14} />, separatorBefore: true, label: t("files.downloadFolder", "Download as ZIP"), onSelect: () => { triggerDownload(workspaceFolderZipUrl("", workspaceId)); } },
		]
		: !treeRef.current ? fileActions : [
			...fileActions,
			...(state.isDir ? [
				{ icon: <FilePlus size={14} />, label: t("files.newFileHere", "New File Here"), onSelect: () => { const n = treeRef.current?.get(state.nodePath); n?.open(); treeRef.current?.create({ parentId: state.nodePath, type: "leaf" }); } },
				{ icon: <FolderPlus size={14} />, label: t("files.newFolderHere", "New Folder Here"), onSelect: () => { const n = treeRef.current?.get(state.nodePath); n?.open(); treeRef.current?.create({ parentId: state.nodePath, type: "internal" }); } },
			] : []),
			{ icon: <Pencil size={14} />, label: t("files.rename", "Rename"), onSelect: () => { const n = treeRef.current?.get(state.nodePath); n?.edit(); } },
			...(state.isDir
				? [{ icon: <Download size={14} />, label: t("files.downloadFolder", "Download as ZIP"), onSelect: () => { triggerDownload(workspaceFolderZipUrl(state.nodePath, workspaceId)); } }]
				: []),
			{ icon: <Trash2 size={14} />, separatorBefore: true, label: t("files.delete", "Delete"), danger: true, onSelect: () => { const n = treeRef.current?.get(state.nodePath); if (n) treeRef.current?.delete(n.id); } },
		];

	return <ContextMenu x={state.x} y={state.y} items={items} onClose={onClose} />;
}

/* ---------- Delete Confirmation ---------- */

// This confirm must render in the body top layer (shared Dialog), not as a
// fixed-position sibling in place: the desktop sidebar panel carries a
// `clip-path` for its collapse animation (app.css .inno-desktop-sidebar-panel),
// and Chromium clips the painting of fixed-position descendants while still
// sizing them against the viewport — the old in-place overlay painted only
// inside the sidebar box and the viewport-centered card outside it was cropped
// away entirely, leaving a gray panel with no visible dialog.
function DeleteConfirm({ paths, onConfirm, onCancel }: { paths: string[]; onConfirm: () => void; onCancel: () => void }) {
	const { t } = useTranslation();
	const names = paths.map((p) => p.split("/").pop() || p);
	return (
		<Dialog label={t("files.confirmDelete", "Delete?")} className="inno-prompt-dialog" onClose={onCancel}>
			<ConfirmCard
				className="w-[min(400px,88vw)]"
				icon={<AlertTriangle size={20} className="shrink-0 text-[var(--inno-danger)]" />}
				title={t("files.confirmDelete", "Delete?")}
				description={names.length === 1 ? names[0] : t("files.selectedItemsCount", "{{count}} 个项目", { count: names.length })}
				actions={
					<>
						<PromptButton variant="secondary" onClick={onCancel}>
							{t("common.cancel", "Cancel")}
						</PromptButton>
						<PromptButton variant="danger" onClick={onConfirm}>
							{t("common.delete", "Delete")}
						</PromptButton>
					</>
				}
			/>
		</Dialog>
	);
}

/* ---------- Main Component ---------- */

export function WorkspaceBrowser({ onPreviewFile, variant = "workspace" }: { onPreviewFile?: PreviewFileHandler; variant?: "workspace" | "sidebar" | "preview" }) {
	const { t } = useTranslation();
	const isSidebar = variant === "sidebar";
	const isPreview = variant === "preview";
	const treeRef = useRef<TreeApi<ArboristNode>>(null);
	const skillUploadRef = useRef<HTMLInputElement>(null);
	const rootRef = useRef<HTMLDivElement>(null);
	const treeContainerRef = useRef<HTMLDivElement>(null);
	const [treeHeight, setTreeHeight] = useState(400);
	const [compactTree, setCompactTree] = useState(false);
	const [sidebarOpen, setSidebarOpen] = useState(
		() => typeof window === "undefined" || !window.matchMedia("(max-width: 767px)").matches,
	);
	const [ctxMenu, setCtxMenu] = useState<CtxMenuState | null>(null);
	const [deleteConfirm, setDeleteConfirm] = useState<{ ids: string[] } | null>(null);
	const [isDragOver, setIsDragOver] = useState(false);
	const [uploadError, setUploadError] = useState("");
	// Width changes unmount FileContentPane. Own the editor sessions here so
	// resizing cannot discard an active document draft, and keep each file/
	// workspace owner fixed. Every open document gets its own mounted editor
	// instance keyed by tab key, so parallel drafts, undo histories and edit
	// positions survive tab switches. Editors render inline in the preview pane.
	const [wordSessions, setWordSessions] = useState<WordEditingSession[]>([]);
	const wordSessionsRef = useRef<WordEditingSession[]>([]);
	const wordEditorRefs = useRef(new Map<string, WordEditorHandle>());
	// Closing a session's tab while it holds unsaved work routes through this
	// confirmation instead of losing the draft. Switching tabs never closes a
	// session, so tab activation alone never triggers it.
	const [wordLeaveConfirm, setWordLeaveConfirm] = useState<null | { tabKey: string; name: string }>(null);
	const [wordSaving, setWordSaving] = useState(false);
	// One mounted session per tab retains independent Office drafts.
	const [officeSessions, setOfficeSessions] = useState<WordEditingSession[]>([]);
	const officeEditorRefs = useRef(new Map<string, OfficeSessionHandle>());
	const uploadErrorTimerRef = useRef<number | null>(null);
	const [multiSelectMode, setMultiSelectMode] = useState(false);
	const [selectedFileIds, setSelectedFileIds] = useState<string[]>([]);
	const [typeFilter, setTypeFilter] = useState<ArtifactFilter>("all");
	const [searchQuery, setSearchQuery] = useState("");
	const deferredSearchQuery = useDeferredValue(searchQuery);
	const showFlatList = typeFilter !== "all" || (isSidebar && deferredSearchQuery.trim().length > 0);

	// Preview-only panes (desktop right panel) do not render the file tree, so
	// keep them unsubscribed from tree/session/workspace churn that happens on
	// every conversation switch or agent file-write.
	const state = useStoreSnapshot(workspaceStore, () => (isPreview
		? {
			tree: null,
			currentFilePath: null,
			currentFile: null,
			isLoadingTree: false,
			isMutating: false,
			activeWorkspaceId: null,
			fileWorkspaceId: null,
			activePreviewPath: workspaceStore.activePreviewPath,
		}
		: {
			tree: workspaceStore.tree,
			currentFilePath: workspaceStore.currentFile?.path ?? null,
			currentFile: workspaceStore.currentFile,
			isLoadingTree: workspaceStore.isLoadingTree,
			isMutating: workspaceStore.isMutating,
			activeWorkspaceId: workspaceStore.activeWorkspaceId,
			fileWorkspaceId: workspaceStore.currentFileWorkspaceId,
			activePreviewPath: workspaceStore.activePreviewPath,
		}));
	const wsState = useStoreSnapshot(workspacesStore, () => ({
		list: workspacesStore.workspaces,
	}), !isPreview);
	const sessState = useStoreSnapshot(sessionsStore, () => ({
		currentSessionId: sessionsStore.currentSessionId,
	}), !isPreview);
	const toggleSidebar = useCallback(() => setSidebarOpen((v) => !v), []);
	const registerWordEditorRef = useCallback((key: string, handle: WordEditorHandle | null) => {
		if (handle) wordEditorRefs.current.set(key, handle);
		else wordEditorRefs.current.delete(key);
	}, []);
	const registerOfficeEditorRef = useCallback((key: string, handle: OfficeSessionHandle | null) => {
		if (handle) officeEditorRefs.current.set(key, handle);
		else officeEditorRefs.current.delete(key);
	}, []);
	// A selected tab must keep its mounted preview when the browser splitter
	// crosses the tree's minimum width. The tree overlays it in compact panels.
	const hasWordSessions = wordSessions.length > 0;
	const openTreePreview = useCallback<PreviewFileHandler>((minimumWidth) => {
		if (!isSidebar && (compactTree || window.matchMedia("(max-width: 767px)").matches)) {
			setSidebarOpen(false);
			return;
		}
		return onPreviewFile?.(minimumWidth);
	}, [compactTree, isSidebar, onPreviewFile]);

	// Each editor is visible only while its own tab is active; switching tabs
	// keeps every session mounted (hidden, inert) so drafts survive round trips.
	const activeWordSession = wordSessions.find((session) => previewTabKey({ path: session.file.path, workspaceId: session.workspaceId }) === state.activePreviewPath) ?? null;

	// Every session mutation goes through these helpers so the ref mirror and
	// the state stay in lockstep; the close guard reads the synchronous mirror.
	const openWordSession = useCallback((session: WordEditingSession) => {
		const key = previewTabKey({ path: session.file.path, workspaceId: session.workspaceId });
		if (wordSessionsRef.current.some((current) => previewTabKey({ path: current.file.path, workspaceId: current.workspaceId }) === key)) return;
		wordSessionsRef.current = [...wordSessionsRef.current, session];
		setWordSessions(wordSessionsRef.current);
	}, []);
	const closeWordSession = useCallback((key: string) => {
		const session = wordSessionsRef.current.find((current) => previewTabKey({ path: current.file.path, workspaceId: current.workspaceId }) === key);
		if (!session) return;
		wordSessionsRef.current = wordSessionsRef.current.filter((current) => current !== session);
		setWordSessions(wordSessionsRef.current);
		return session;
	}, []);

	const openEditWord = useCallback((file: WorkspaceFileDetail, workspaceId: string | null) => {
		const key = previewTabKey({ path: file.path, workspaceId });
		// Reopening a file reuses its running session and tab; a new document
		// joins the existing sessions without touching their drafts.
		openWordSession({ file, workspaceId });
		if (workspaceStore.activePreviewPath !== key) workspaceStore.activatePreview(key);
	}, [openWordSession]);

	const closeWordEditor = useCallback((key: string) => {
		const session = closeWordSession(key);
		if (!session) return;
		void workspaceStore.selectFile(session.file.path, () => true, session.workspaceId);
	}, [closeWordSession]);

	// A clean session's tab can close without the guard (dirty closes are
	// vetoed). When a tab disappears, end its session so the hidden editor
	// does not linger for a file the user already closed.
	useEffect(() => {
		if (!hasWordSessions) return;
		const endOrphanedSessions = () => {
			let changed = false;
			wordSessionsRef.current = wordSessionsRef.current.filter((session) => {
				const orphaned = !workspaceStore.previewTabs.some((tab) => previewTabKey(tab) === previewTabKey({ path: session.file.path, workspaceId: session.workspaceId }));
				changed = changed || orphaned;
				return !orphaned;
			});
			if (changed) setWordSessions(wordSessionsRef.current);
		};
		endOrphanedSessions();
		return workspaceStore.on("change", endOrphanedSessions);
	}, [hasWordSessions]);

	const finishWordLeave = useCallback(async (mode: "discard" | "save", tabKey: string) => {
		if (mode === "save") {
			setWordSaving(true);
			let clean = false;
			try { clean = (await wordEditorRefs.current.get(tabKey)?.save()) ?? false; } finally { setWordSaving(false); }
			if (!clean) { setWordLeaveConfirm(null); return; }
		}
		// The session must leave the mirror before the close so the guard
		// re-runs against a session that no longer exists and lets it through.
		closeWordSession(tabKey);
		setWordLeaveConfirm(null);
		workspaceStore.closePreview(tabKey);
		// Closing the last file tab collapses the workspace instead of opening a start page.
		reconcileWorkspaceAfterTabRemoved();
	}, [closeWordSession]);

	const startOfficeEdit = useCallback((file: WorkspaceFileDetail, workspaceId: string | null) => {
		const key = previewTabKey({ path: file.path, workspaceId });
		setOfficeSessions((sessions) => sessions.some((session) => previewTabKey({ path: session.file.path, workspaceId: session.workspaceId }) === key)
			? sessions : [...sessions, { file, workspaceId }]);
	}, []);
	const closeOfficeEditor = useCallback((key: string) => {
		setOfficeSessions((sessions) => sessions.filter((session) => previewTabKey({ path: session.file.path, workspaceId: session.workspaceId }) !== key));
	}, []);

	// One guard for the whole close family (closePreview/closeOther/toRight/all/
	// deleteItem). A dirty session vetoes its own tab and raises the shared
	// confirmation; clean sessions may close, and the unmount watcher ends them.
	// The office (pptx/xlsx) edit session joins the same veto path.
	useEffect(() => {
		// Only the preview pane owns Word/Office editor sessions; a mounted sidebar
		// instance must never overwrite or clear the shared close guard.
		if (isSidebar) return;
		const guard = (tabKey: string) => {
			const session = wordSessionsRef.current.find((current) => previewTabKey({ path: current.file.path, workspaceId: current.workspaceId }) === tabKey);
			if (session && wordEditorRefs.current.get(tabKey)?.isDirty()) {
				setWordLeaveConfirm({ tabKey, name: session.file.name });
				return true;
			}
			if (officeEditorRefs.current.get(tabKey)?.requestCloseTab()) return true;
			return false;
		};
		workspaceStore.wordEditCloseGuard = guard;
		return () => {
			if (workspaceStore.wordEditCloseGuard === guard) {
				workspaceStore.wordEditCloseGuard = null;
			}
		};
	}, [isSidebar]);

	useEffect(() => {
		const endOrphanedOffice = () => setOfficeSessions((sessions) => {
			const retained = sessions.filter((session) => workspaceStore.previewTabs.some((tab) => previewTabKey(tab) === previewTabKey({ path: session.file.path, workspaceId: session.workspaceId })));
			return retained.length === sessions.length ? sessions : retained;
		});
		return workspaceStore.on("change", endOrphanedOffice);
	}, []);

	useLayoutEffect(() => {
		if (isSidebar || isPreview) return;
		const el = rootRef.current;
		if (!el) return;
		// Read ResizeObserver borderBoxSize/contentRect instead of calling
		// getBoundingClientRect() to avoid forced synchronous layout during
		// splitter drags, and coalesce updates to one per animation frame.
		let rafId = 0;
		const applyWidth = (width: number) => setCompactTree(width < CONTENT_REVEAL_WIDTH);
		const ro = new ResizeObserver(([entry]) => {
			if (!entry) return;
			const width = entry.borderBoxSize?.[0]?.inlineSize ?? entry.contentRect.width;
			if (rafId !== 0) window.cancelAnimationFrame(rafId);
			rafId = window.requestAnimationFrame(() => {
				rafId = 0;
				applyWidth(width);
			});
		});
		ro.observe(el);
		applyWidth(el.getBoundingClientRect().width);
		return () => {
			if (rafId !== 0) window.cancelAnimationFrame(rafId);
			ro.disconnect();
		};
	}, [isSidebar, isPreview]);

	useLayoutEffect(() => {
		if (!isSidebar && !isPreview && (compactTree || window.matchMedia("(max-width: 767px)").matches)) {
			setSidebarOpen(false);
		}
	}, [compactTree, isPreview, isSidebar, state.activePreviewPath]);

	// On narrow screens the tree becomes an overlay; collapse it when crossing
	// into the narrow breakpoint so it never squeezes the content pane.
	useEffect(() => {
		if (isSidebar || isPreview) return;
		const narrowScreen = window.matchMedia("(max-width: 767px)");
		const closeSidebarOnNarrowScreen = (event: MediaQueryListEvent) => {
			if (event.matches) setSidebarOpen(false);
		};
		narrowScreen.addEventListener("change", closeSidebarOnNarrowScreen);
		return () => narrowScreen.removeEventListener("change", closeSidebarOnNarrowScreen);
	}, [isSidebar, isPreview]);

	// Measure tree container height for react-window (required by react-arborist).
	// Width uses CSS "100%" so dragging column splitters reflows filename truncation live without React re-renders.
	// Filtering unmounts the virtualized tree; observe its new container on return.
	useLayoutEffect(() => {
		const el = treeContainerRef.current;
		if (!el) return;
		let rafId = 0;
		let deferTimer = 0;
		let latestHeight = 0;
		let committedHeight = 0;
		const commitHeight = () => {
			rafId = 0;
			deferTimer = 0;
			const nextHeight = Math.max(1, Math.floor(latestHeight));
			if (nextHeight === committedHeight) return;
			committedHeight = nextHeight;
			setTreeHeight(nextHeight);
		};
		const ro = new ResizeObserver(([entry]) => {
			if (!entry) return;
			// The browser stays mounted while the outer panel is collapsed.
			// ResizeObserver reports 0 for a display:none ancestor; keep
			// react-arborist on a valid positive viewport until the panel is
			// visible and the observer reports its real size.
			const nextHeight = entry.contentRect.height;
			if (nextHeight <= 0) return;
			latestHeight = nextHeight;
			if (Math.max(1, Math.floor(latestHeight)) === committedHeight) return;
			const isSplitterDragging = document.body.classList.contains("workspace-resizing")
				|| document.body.classList.contains("inno-ui-resizing-columns");
			if (isSplitterDragging) {
				// Defer react-arborist viewport height re-renders while the user is
				// actively dragging a column splitter (matching PdfPreview/TerminalView).
				if (rafId !== 0) {
					window.cancelAnimationFrame(rafId);
					rafId = 0;
				}
				if (deferTimer !== 0) window.clearTimeout(deferTimer);
				deferTimer = window.setTimeout(commitHeight, 150);
				return;
			}
			if (deferTimer !== 0) {
				window.clearTimeout(deferTimer);
				deferTimer = 0;
			}
			if (rafId === 0) rafId = window.requestAnimationFrame(commitHeight);
		});
		ro.observe(el);
		return () => {
			if (rafId !== 0) window.cancelAnimationFrame(rafId);
			if (deferTimer !== 0) window.clearTimeout(deferTimer);
			ro.disconnect();
		};
	}, [showFlatList, state.isLoadingTree]);

	// Smart input linkage: highlight (and scroll to) tree rows whose paths the
	// composer panels are hovering.
	useEffect(() => {
		const onHighlight = (event: Event) => {
			const paths = (event as CustomEvent<string[] | null>).detail;
			const root = treeContainerRef.current ?? rootRef.current;
			if (!root) return;
			const rows = Array.from(root.querySelectorAll<HTMLElement>("[data-ws-path]"));
			let first: HTMLElement | null = null;
			const active = Array.isArray(paths) ? paths : [];
			for (const row of rows) {
				const on = active.includes(row.dataset.wsPath ?? "");
				row.classList.toggle("inno-smart-ws-hl", on);
				if (on && !first) first = row;
			}
			if (first) first.scrollIntoView({ block: "nearest", behavior: "smooth" });
		};
		window.addEventListener("inno-smart-highlight", onHighlight);
		return () => window.removeEventListener("inno-smart-highlight", onHighlight);
	}, []);

	useEffect(() => {
		if (isPreview) return;
		// Both sidebar and workspace browsers share this store and its current load.
		if (!workspaceStore.tree && !workspaceStore.isLoadingTree) void workspaceStore.loadTree();
		if (wsState.list.length === 0) {
			void workspacesStore.load();
		}
	}, [isPreview]);

	// Discover the workspace that the current session is bound to (read-only).
	const [boundWorkspaceId, setBoundWorkspaceId] = useState<string | null>(null);
	useEffect(() => {
		if (isPreview || !sessState.currentSessionId) {
			setBoundWorkspaceId(null);
			return;
		}
		let cancelled = false;
		void getSessionWorkspace(sessState.currentSessionId)
			.then((info) => { if (!cancelled) setBoundWorkspaceId(info.workspaceId); })
			.catch(() => { if (!cancelled) setBoundWorkspaceId(null); });
		return () => { cancelled = true; };
	}, [isPreview, sessState.currentSessionId]);

	// Default the panel view to the session's bound workspace once known.
	useEffect(() => {
		if (boundWorkspaceId && state.activeWorkspaceId == null) {
			void workspaceStore.setActiveWorkspace(boundWorkspaceId);
		}
	}, [boundWorkspaceId, state.activeWorkspaceId]);

	// The session is fixed to one workspace; show its name (no switcher).
	// When no workspace is explicitly selected on cold start, the server serves the temp workspace.
	const activeWorkspaceName = useMemo(() => {
		const id = state.activeWorkspaceId ?? boundWorkspaceId;
		if (!id) return wsState.list.find((w) => w.isTemp)?.name ?? "";
		const ws = wsState.list.find((w) => w.id === id);
		return ws?.name ?? id;
	}, [state.activeWorkspaceId, boundWorkspaceId, wsState.list]);

	// Scope events to this browser: sidebar and right-panel trees may coexist,
	// and a document listener would open two menus for the same file operation.
	useEffect(() => {
		const root = rootRef.current;
		if (!root) return;
		const handler = (e: Event) => {
			const detail = (e as CustomEvent).detail as { x: number; y: number; node: ArboristNode };
			setCtxMenu({ x: detail.x, y: detail.y, nodePath: detail.node.id, workspaceId: state.activeWorkspaceId, isDir: !detail.node.isLeaf });
		};
		root.addEventListener("workspace-ctx", handler);
		return () => root.removeEventListener("workspace-ctx", handler);
	}, [state.activeWorkspaceId]);

	useEffect(() => { setCtxMenu(null); }, [state.activeWorkspaceId]);

	const arboristData = useMemo(() => {
		if (!state.tree?.children) return [];
		return toArboristNodes(state.tree.children);
	}, [state.tree]);

	// Type filter tabs flatten the tree to matching files (read-only browsing;
	// create/rename/move stay available in the unfiltered tree view).
	const allFiles = useMemo(() => collectFilesByExtension(arboristData), [arboristData]);
	const filteredFiles = useMemo(() => {
		const query = isSidebar ? deferredSearchQuery.trim().toLocaleLowerCase() : "";
		return allFiles.filter((file) => (
			(typeFilter === "all" || FILTER_EXTS[typeFilter].some((ext) => file.name.toLowerCase().endsWith(ext)))
			&& (!query || file.name.toLocaleLowerCase().includes(query))
		));
	}, [typeFilter, allFiles, isSidebar, deferredSearchQuery]);

	/** Open a file from the flat filtered list (mirrors the tree row click). */
	const openArtifactFile = useCallback((path: string, workspaceId = workspaceStore.activeWorkspaceId) => {
		treeRef.current?.deselectAll();
		if (!isSidebar) revealAndSelectTreeFile(treeRef.current, path);
		workspaceStore.clearStreamingPreview();
		if (onPreviewFile) void openTreePreview(DEFAULT_PREVIEW_PANEL_WIDTH);
		else {
			if (appStore.workspaceWidth < CONTENT_REVEAL_WIDTH) {
				appStore.setWorkspaceWidth(DEFAULT_PREVIEW_PANEL_WIDTH);
			}
			if (appStore.workspaceMode === "quarter") {
				appStore.setWorkspaceMode("half");
			}
		}
		void workspaceStore.selectFile(path, undefined, workspaceId);
	}, [isSidebar, onPreviewFile, openTreePreview]);

	const openFileMenuWithKeyboard = (event: KeyboardEvent<HTMLElement>, path?: string) => {
		if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
		const node = treeRef.current?.focusedNode;
		const filePath = path ?? (node?.isLeaf ? node.data.path : undefined);
		if (!filePath) return;
		event.preventDefault();
		event.stopPropagation();
		const trigger = event.target instanceof HTMLElement ? event.target : event.currentTarget;
		const bounds = trigger.getBoundingClientRect();
		setCtxMenu({ x: bounds.left, y: bounds.bottom, nodePath: filePath, workspaceId: state.activeWorkspaceId, isDir: false, trigger });
	};

	// File previews can also be opened from the smart-input panel, bypassing
	// the tree node's click handler. Keep react-arborist's visual selection in
	// sync with the store so both entry points identify the same file.
	useEffect(() => {
		if (isSidebar || multiSelectMode || !state.currentFilePath || state.fileWorkspaceId !== state.activeWorkspaceId) return;
		revealAndSelectTreeFile(treeRef.current, state.currentFilePath);
	}, [isSidebar, multiSelectMode, state.currentFilePath, state.fileWorkspaceId, state.activeWorkspaceId, arboristData]);

	// One Set shared by the file collection and the context value; collecting
	// with an empty selection would still walk the whole tree, so short-circuit.
	const selectedFileIdSet = useMemo(() => new Set(selectedFileIds), [selectedFileIds]);
	const selectedFiles = useMemo(
		() => selectedFileIdSet.size === 0 ? [] : collectSelectedWorkspaceFiles(arboristData, selectedFileIdSet),
		[arboristData, selectedFileIdSet],
	);

	/* --- Tree handlers --- */

	// react-arborist passes "__REACT_ARBORIST_INTERNAL_ROOT__" as parentId when
	// creating or dropping at the root level in some interactions; normalize it
	// to "" so we never create or move files into a literal directory with that name.
	const normalizeArboristParentId = (parentId: string | null | undefined): string => (
		!parentId || parentId === ARBORIST_INTERNAL_ROOT_ID ? "" : parentId
	);

	const onCreate: CreateHandler<ArboristNode> = useCallback(async ({ parentId, type }) => {
		const parentPath = normalizeArboristParentId(parentId);
		const isFile = type === "leaf";
		const defaultName = isFile ? "untitled.txt" : "new-folder";
		const itemPath = parentPath ? `${parentPath}/${defaultName}` : defaultName;
		try {
			await workspaceStore.createItem(parentPath, defaultName, isFile ? "file" : "directory");
			return { id: itemPath };
		} catch {
			return null;
		}
	}, []);

	const onRename: RenameHandler<ArboristNode> = useCallback(async ({ id, name }) => {
		await workspaceStore.renameItem(id, name);
	}, []);

	const onDelete: DeleteHandler<ArboristNode> = useCallback(async ({ ids }) => {
		setDeleteConfirm({ ids });
	}, []);

	const onMove: MoveHandler<ArboristNode> = useCallback(async ({ dragIds, parentId }) => {
		const targetDir = normalizeArboristParentId(parentId);
		for (const sourceId of dragIds) {
			await workspaceStore.moveItem(sourceId, targetDir);
		}
	}, []);

	const handleConfirmDelete = useCallback(async () => {
		if (!deleteConfirm) return;
		for (const id of deleteConfirm.ids) {
			await workspaceStore.deleteItem(id);
		}
		treeRef.current?.deselectAll();
		setSelectedFileIds([]);
		setMultiSelectMode(false);
		setDeleteConfirm(null);
	}, [deleteConfirm]);

	const toggleMultiSelectMode = useCallback(() => {
		const currentPath = workspaceStore.currentFile?.path;
		treeRef.current?.deselectAll();
		if (multiSelectMode) {
			setSelectedFileIds([]);
			if (!isSidebar && currentPath) treeRef.current?.get(currentPath)?.select();
		} else {
			// Entering multi-select starts empty. The preview selection is not a
			// checked file and must not inflate the visible count or drag batch.
			setSelectedFileIds([]);
		}
		setMultiSelectMode((enabled) => !enabled);
	}, [isSidebar, multiSelectMode]);

	/** Leave multi-select after a completed multi-file drag. */
	const exitMultiSelect = useCallback(() => {
		setSelectedFileIds([]);
		setMultiSelectMode(false);
	}, []);

	const toggleSelectedFile = useCallback((path: string) => {		setSelectedFileIds((current) => current.includes(path)
			? current.filter((id) => id !== path)
			: [...current, path]);
	}, []);

	const addSelectedFile = useCallback((path: string) => {
		setSelectedFileIds((current) => current.includes(path) ? current : [...current, path]);
	}, []);

	const selectableFiles = showFlatList ? filteredFiles : allFiles;
	const selectablePaths = useMemo(() => selectableFiles.map((file) => file.path), [selectableFiles]);
	const selectedSelectableCount = useMemo(
		() => selectablePaths.reduce((count, path) => count + (selectedFileIdSet.has(path) ? 1 : 0), 0),
		[selectablePaths, selectedFileIdSet],
	);
	const allSelectableSelected = selectablePaths.length > 0 && selectedSelectableCount === selectablePaths.length;

	const toggleSelectAllFiles = useCallback(() => {
		if (selectablePaths.length === 0) return;
		const selectableSet = new Set(selectablePaths);
		setSelectedFileIds((current) => {
			const everySelected = selectablePaths.every((path) => current.includes(path));
			if (everySelected) return current.filter((id) => !selectableSet.has(id));
			const merged = new Set(current);
			for (const path of selectablePaths) merged.add(path);
			return Array.from(merged);
		});
	}, [selectablePaths]);

	const treeNodeContext = useMemo<WorkspaceTreeNodeContextValue>(() => ({
		isSidebar,
		onPreviewFile: onPreviewFile ? openTreePreview : undefined,
	}), [isSidebar, onPreviewFile, openTreePreview]);

	const multiSelectState = useMemo<WorkspaceMultiSelectState>(() => ({
		enabled: multiSelectMode,
		selectedIds: selectedFileIdSet,
		selectedFiles,
		toggleFile: toggleSelectedFile,
		addFile: addSelectedFile,
		exit: exitMultiSelect,
	}), [multiSelectMode, selectedFileIdSet, selectedFiles, toggleSelectedFile, addSelectedFile, exitMultiSelect]);

	useEffect(() => () => {
		if (uploadErrorTimerRef.current !== null) window.clearTimeout(uploadErrorTimerRef.current);
	}, []);

	/* --- Upload handlers --- */
	const showUploadError = useCallback((message: string) => {
		if (uploadErrorTimerRef.current !== null) window.clearTimeout(uploadErrorTimerRef.current);
		setUploadError(message);
		uploadErrorTimerRef.current = window.setTimeout(() => {
			uploadErrorTimerRef.current = null;
			setUploadError("");
		}, 2200);
	}, []);

	const clearUploadError = useCallback(() => {
		if (uploadErrorTimerRef.current !== null) {
			window.clearTimeout(uploadErrorTimerRef.current);
			uploadErrorTimerRef.current = null;
		}
		setUploadError("");
	}, []);

	const filterUploadFiles = useCallback((files: File[]): File[] => {
		const oversized = getOversizedFiles(files);
		if (oversized.length > 0) {
			showUploadError(t("files.uploadTooLarge", "有 {{count}} 个文件超过 {{limit}} 上限，未上传。", {
				count: oversized.length,
				limit: DEFAULT_UPLOAD_MAX_LABEL,
			}));
		} else {
			clearUploadError();
		}
		return files.filter((file) => !oversized.includes(file));
	}, [clearUploadError, showUploadError, t]);

	const selectedParentPath = useCallback(() => {
		const sel = treeRef.current?.selectedNodes?.[0];
		if (!sel) return "";
		return sel.isLeaf ? (sel.parent?.id ?? "") : sel.id;
	}, []);

	const handleSkillUploadChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
		const files = e.target.files;
		if (files?.length) {
			for (const file of filterUploadFiles(Array.from(files))) {
				void workspaceStore.uploadSkillPackage(file);
			}
			e.target.value = "";
		}
	}, [filterUploadFiles]);

	/** Only true when dragging files from OS (not internal react-dnd tree drags) */
	const isExternalFileDrag = useCallback((e: DragEvent) => {
		return Array.from(e.dataTransfer?.types ?? []).includes("Files")
			|| Array.from(e.dataTransfer?.items ?? []).some((item) => item.kind === "file");
	}, []);

	const handleDragOver = useCallback((e: DragEvent) => {
		if (!isExternalFileDrag(e)) return;
		e.preventDefault();
		e.dataTransfer.dropEffect = "copy";
		const oversized = getOversizedFiles(filesFromDataTransfer(e.dataTransfer));
		if (oversized.length > 0) {
			if (uploadErrorTimerRef.current !== null) {
				window.clearTimeout(uploadErrorTimerRef.current);
				uploadErrorTimerRef.current = null;
			}
			setUploadError(t("files.uploadTooLarge", "有 {{count}} 个文件超过 {{limit}} 上限，未上传。", {
				count: oversized.length,
				limit: DEFAULT_UPLOAD_MAX_LABEL,
			}));
		} else if (uploadError) {
			clearUploadError();
		}
		setIsDragOver(true);
	}, [clearUploadError, isExternalFileDrag, t, uploadError]);

	const handleDragLeave = useCallback((e: DragEvent) => {
		if (!isExternalFileDrag(e)) return;
		e.preventDefault();
		setIsDragOver(false);
		clearUploadError();
	}, [clearUploadError, isExternalFileDrag]);

	const handleDrop = useCallback((e: DragEvent) => {
		if (!isExternalFileDrag(e)) return;
		e.preventDefault();
		e.stopPropagation();
		setIsDragOver(false);
		const droppedFiles = filesFromDataTransfer(e.dataTransfer);
		if (droppedFiles.length > 0) {
			const files = filterUploadFiles(droppedFiles);
			if (files.length > 0) void workspaceStore.uploadFiles(selectedParentPath(), files);
		} else {
			clearUploadError();
		}
	}, [clearUploadError, selectedParentPath, isExternalFileDrag, filterUploadFiles]);

	/* --- Toolbar button helpers --- */
	const busy = state.isMutating || state.isLoadingTree;
	const treeToolbarActions = (
		<>
			<IconButton
				variant="ghost"
				size="xs"
				disabled={busy}
				title={multiSelectMode ? t("files.exitMultiSelect", "Exit multi-select") : t("files.multiSelect", "Select multiple files")}
				aria-label={multiSelectMode ? t("files.exitMultiSelect", "Exit multi-select") : t("files.multiSelect", "Select multiple files")}
				aria-pressed={multiSelectMode}
				onClick={toggleMultiSelectMode}
			>
				<ListChecks size={14} />
			</IconButton>
			<IconButton size="xs" disabled={busy} aria-label={t("files.uploadSkill", "Upload skill package (.zip/.md) to .skills")} title={t("files.uploadSkill", "Upload skill package (.zip/.md) to .skills")} onClick={() => skillUploadRef.current?.click()}>
				<Sparkles size={14} />
			</IconButton>
			<IconButton size="xs" disabled={busy} aria-label={t("preview.refresh", "Refresh")} title={t("preview.refresh", "Refresh")} onClick={() => void workspaceStore.loadTree()}>
				<RefreshCw size={14} className={state.isLoadingTree ? "animate-spin" : undefined} />
			</IconButton>
		</>
	);

	return (
		<div ref={rootRef} className={isSidebar ? "inno-workspace-browser inno-workspace-browser--sidebar" : isPreview ? "inno-workspace-browser inno-workspace-browser--single-pane relative grid h-full min-h-0 grid-cols-[minmax(0,1fr)] bg-transparent" : `inno-workspace-browser relative grid h-full min-h-0 gap-3 bg-transparent p-3 transition-[grid-template-columns] duration-200 motion-reduce:transition-none max-md:grid-cols-[minmax(0,1fr)] ${compactTree ? "grid-cols-[minmax(0,1fr)]" : sidebarOpen ? "grid-cols-[260px_minmax(150px,1fr)]" : "grid-cols-[0px_minmax(0,1fr)]"}`}>
			{/* --- Tree pane — absolute overlay on phones --- */}
			{!isPreview ? <aside
				className={isSidebar ? "inno-workspace-tree-pane relative flex min-h-0 flex-col overflow-hidden" : `inno-workspace-card inno-workspace-pane inno-workspace-tree-pane relative flex min-h-0 flex-col overflow-hidden rounded-xl transition-opacity duration-200 ${compactTree ? "absolute inset-3 z-20 bg-[var(--inno-surface)]" : "max-md:absolute max-md:inset-3 max-md:z-20 max-md:bg-[var(--inno-surface)]"} ${isDragOver ? "border-[var(--inno-accent)] bg-[var(--inno-accent-soft)]" : ""} ${sidebarOpen ? "opacity-100" : "pointer-events-none opacity-0 max-md:hidden"}`}
				inert={isSidebar ? undefined : !sidebarOpen}
				onKeyDown={(event) => {
					if (
						event.key === "Escape"
						&& multiSelectMode
						&& !event.defaultPrevented
						&& !ctxMenu
						&& !deleteConfirm
						&& !(event.target instanceof HTMLInputElement)
					) {
						event.preventDefault();
						event.stopPropagation();
						toggleMultiSelectMode();
					}
				}}
				onDragOver={handleDragOver}
				onDragLeave={handleDragLeave}
				onDropCapture={handleDrop}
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
				<div className="inno-workspace-subheader inno-workspace-tree-toolbar flex h-10 items-center gap-1 border-b border-[var(--inno-border)] bg-[var(--inno-surface)] px-2.5">
					{!isSidebar ? <IconButton
						size="xs"
						className={compactTree ? undefined : "hidden max-md:inline-flex"}
						title={t("common.collapseSidebar", "收起侧栏")}
						aria-label={t("common.collapseSidebar", "收起侧栏")}
						onClick={() => setSidebarOpen(false)}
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
					<input ref={skillUploadRef} type="file" multiple accept=".zip,application/zip,.md,text/markdown" className="hidden" onChange={handleSkillUploadChange} />
				</div>

				{isSidebar ? (
					<div className="inno-sidebar-file-search relative">
						<Search size={14} className="inno-ui-input-leading-adornment" aria-hidden="true" />
						<Input
							size="sm"
							hasLeadingAdornment
							hasTrailingAdornment={Boolean(searchQuery)}
							className="rounded-full bg-[var(--inno-surface)] text-xs"
							value={searchQuery}
							onChange={(event) => setSearchQuery(event.target.value)}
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
								onClick={() => setSearchQuery("")}
							>
								<X size={12} />
							</IconButton>
						) : null}
					</div>
				) : null}

				{/* Lightweight type filter pills aligned with NotebookSidebar (secondary active, ghost idle). */}
				<div className="inno-workspace-filter-bar flex shrink-0 flex-wrap gap-1 border-b border-[var(--inno-border)] px-2.5 py-2">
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
										? "!font-semibold text-[var(--inno-text)]"
										: "!font-normal text-[var(--inno-text-subtle)] hover:text-[var(--inno-text)]"
								}`}
								aria-pressed={active}
								onClick={() => setTypeFilter(filter)}
							>
								{t(`workspace.filters.${filter}`)}
							</Button>
						);
					})}
				</div>

				{uploadError ? <div className="border-b border-[var(--inno-border)] bg-[var(--inno-danger-bg)] px-3 py-2 text-xs text-[var(--inno-danger)]" role="alert">{uploadError}</div> : null}

				{/* Tree (unfiltered) or flat type-filtered file list */}
				{showFlatList ? (
					<div className={`workspace-scroll min-h-0 flex-1 overflow-y-auto px-1.5 py-1.5${isSidebar ? " inno-scroll-bottom-fade" : ""}`}>
						{filteredFiles.length === 0 ? (
							<div className="inno-sidebar-files-empty p-3 text-xs text-[var(--inno-text-muted)]">{t(searchQuery.trim() ? "files.noResults" : "preview.empty")}</div>
						) : (
							filteredFiles.map((node) => {
								const tone = artifactToneForName(node.name);
								const checked = multiSelectMode && selectedFileIdSet.has(node.path);
								const selected = multiSelectMode
									? checked
									: (!isSidebar && state.fileWorkspaceId === state.activeWorkspaceId && state.currentFilePath === node.path);
								return (
									<Button
										variant="ghost"
										size="sm"
										key={node.path}
										type="button"
										data-ws-path={node.path}
										aria-pressed={selected}
										onClick={() => {
											if (multiSelectMode) toggleSelectedFile(node.path);
											else openArtifactFile(node.path);
										}}
										onKeyDown={(event) => openFileMenuWithKeyboard(event, node.path)}
										onContextMenu={(event) => {
											event.preventDefault();
											if (multiSelectMode && !checked) addSelectedFile(node.path);
											setCtxMenu({ x: event.clientX, y: event.clientY, nodePath: node.path, workspaceId: state.activeWorkspaceId, isDir: false });
										}}
										{...getLongPressHandlers((x, y) => {
											if (multiSelectMode && !checked) addSelectedFile(node.path);
											setCtxMenu({ x, y, nodePath: node.path, workspaceId: state.activeWorkspaceId, isDir: false });
										})}
										className={isSidebar ? "inno-sidebar-file-result" : `flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors ${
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
										<span className="inno-workspace-file-icon flex h-8 w-8 shrink-0 items-center justify-center rounded-lg" style={isSidebar ? undefined : { background: tone.bg, color: tone.fg }}>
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
					onKeyDownCapture={openFileMenuWithKeyboard}
					className={`workspace-scroll relative min-h-0 flex-1 overflow-hidden${isSidebar ? " inno-scroll-bottom-fade" : ""}`}
					onContextMenu={(e) => {
						// Right-click on empty space → create at workspace root.
						e.preventDefault();
						setCtxMenu({ x: e.clientX, y: e.clientY, nodePath: "", workspaceId: state.activeWorkspaceId, isDir: true, isRoot: true });
					}}
					{...getLongPressHandlers((x, y) => setCtxMenu({ x, y, nodePath: "", workspaceId: state.activeWorkspaceId, isDir: true, isRoot: true }))}
				>
					{state.isLoadingTree && !arboristData.length ? (
						<div className="p-3 text-xs text-[var(--inno-text-muted)]">{t("preview.loading", "Loading...")}</div>
					) : (
						<>
							{/* Always mount the Tree (even when empty) so treeRef is available
							    for root-level create actions from the context menu. Pass the
							    stable Node component reference directly instead of an inline
							    arrow function so react-window does not unmount/remount every
							    visible row on WorkspaceBrowser re-renders. */}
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
									{Node}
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
					<div className="inno-sidebar-files-footer text-xs">
						{multiSelectMode ? (
							<>
								<button
									type="button"
									disabled={selectablePaths.length === 0 || busy}
									aria-label={allSelectableSelected ? t("files.deselectAll", "Deselect all") : t("files.selectAll", "Select all")}
									onClick={toggleSelectAllFiles}
									className="inno-sidebar-files-select-all flex min-w-0 flex-1 items-center gap-1.5 rounded-md py-1 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50"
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
											onClick={() => setDeleteConfirm({ ids: selectedFileIds })}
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
										onClick={toggleMultiSelectMode}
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
			</aside> : null}

			{/* --- Preview / Edit pane --- */}
			{!isSidebar ? (
				<section className="inno-workspace-card inno-workspace-pane inno-workspace-preview-pane flex min-w-0 min-h-0 flex-col overflow-hidden rounded-xl">
					<div className="relative flex min-h-0 flex-1 flex-col">
						<FileContentPane
							onToggleSidebar={isPreview ? undefined : toggleSidebar}
							sidebarOpen={sidebarOpen}
							emptyWhenUnselected={isPreview}
							wordEditing={activeWordSession}
							onEditWord={openEditWord}
							officeEditingActive={officeSessions.some((session) => previewTabKey({ path: session.file.path, workspaceId: session.workspaceId }) === state.activePreviewPath)}
							onEditOffice={startOfficeEdit}
						/>
						{/* Inline DOCX editor layers, one per open document. Hidden (not
						    unmounted) while another tab is active so every draft, undo
						    history and edit position survives tab switches; `inert` keeps
						    hidden engines from taking focus or shortcuts. */}
						{wordSessions.map((session) => {
							const key = previewTabKey({ path: session.file.path, workspaceId: session.workspaceId });
							const tabActive = key === state.activePreviewPath;
							return (
								<MountedWordEditorLayer
									key={key}
									tabKey={key}
									session={session}
									active={tabActive}
									loadingLabel={t("wordEditor.loading")}
									onRegisterRef={registerWordEditorRef}
									onCloseKey={closeWordEditor}
								/>
							);
						})}
						{officeSessions.map((session) => {
							const key = previewTabKey({ path: session.file.path, workspaceId: session.workspaceId });
							return (
								<MountedOfficeEditorLayer
									key={key}
									tabKey={key}
									session={session}
									active={key === state.activePreviewPath}
									onRegisterRef={registerOfficeEditorRef}
									onCloseKey={closeOfficeEditor}
								/>
							);
						})}
						{/* DOCX leave confirmation: closing a session's tab while its
						    editor holds unsaved work. Switching tabs never closes a
						    session, so tab activation alone never reaches this dialog;
						    the outcome ends only the confirmed file's session and tab.
						    Rendered inside the preview pane (Dialog scoped
						    mode) so the dialog and mask center on the document pane instead
						    of the whole window; it sits outside the hidden editor layer so
						    it stays visible when the editor tab is backgrounded. */}
						{wordLeaveConfirm ? (
							<Dialog scoped label={t("wordEditor.closeTitle")} className="inno-word-confirm-dialog" onClose={() => { if (!wordSaving) setWordLeaveConfirm(null); }}>
								<ConfirmCard
									className="inno-word-confirm-card"
									icon={<AlertTriangle size={20} className="shrink-0 text-[var(--inno-warning,var(--inno-accent))]" />}
									title={t("wordEditor.closeTitle")}
									description={t("wordEditor.closeMessage")}
									actions={
										<>
											<PromptButton variant="secondary" disabled={wordSaving} onClick={() => setWordLeaveConfirm(null)}>
												{t("wordEditor.continueEditing")}
											</PromptButton>
											<PromptButton variant="secondary" disabled={wordSaving} onClick={() => void finishWordLeave("discard", wordLeaveConfirm.tabKey)}>
												{t("wordEditor.discard")}
											</PromptButton>
											<PromptButton variant="primary" disabled={wordSaving} onClick={() => void finishWordLeave("save", wordLeaveConfirm.tabKey)}>
												{wordSaving ? <Spinner size={14} /> : <Save size={14} />}
												{t("wordEditor.saveAndClose")}
											</PromptButton>
										</>
									}
								/>
							</Dialog>
						) : null}

						</div>
					</section>
				) : null}

			{/* Context Menu */}
			{ctxMenu && ctxMenu.workspaceId === state.activeWorkspaceId ? <WorkspaceContextMenu
				state={ctxMenu}
				treeRef={treeRef}
				onOpenFile={openArtifactFile}
				onClose={() => {
					setCtxMenu(null);
					if (ctxMenu.trigger) focusWithoutTooltip(ctxMenu.trigger);
				}}
			/> : null}

			{/* Delete Confirmation */}
			{deleteConfirm && <DeleteConfirm paths={deleteConfirm.ids} onConfirm={() => void handleConfirmDelete()} onCancel={() => setDeleteConfirm(null)} />}
		</div>
	);
}
