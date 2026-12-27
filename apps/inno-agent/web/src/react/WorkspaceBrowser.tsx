import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Tree, type TreeApi, type CreateHandler, type RenameHandler, type DeleteHandler, type MoveHandler } from "react-arborist";
import { AlertTriangle, RefreshCw, FolderOpen, Folder, Save, PanelLeftClose, Sparkles, ListChecks, Trash2, Search, X } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { getDesktopBridge } from "../platform/desktop-bridge.js";
import { getActivePreviewTab, previewTabKey, useWorkspaceStore } from "../stores/workspace-store.js";
import { useWorkspacesStore } from "../stores/workspaces-store.js";
import { useSessionsStore } from "../stores/sessions-store.js";
import { useAppStore } from "../stores/app-store.js";
import { getSessionWorkspace, type WorkspaceMeta } from "../api/workspaces.js";

const EMPTY_WORKSPACES: WorkspaceMeta[] = [];
import { ARBORIST_INTERNAL_ROOT_ID, type ArboristNode, toArboristNodes } from "../types/workspace.js";
import {
	Button,
	ConfirmCard,
	Dialog,
	focusWithoutTooltip,
	IconButton,
	Input,
	PromptButton,
	Tooltip,
	Spinner,
} from "./ui/index.js";
import { getLongPressHandlers } from "./ui/long-press.js";
import { FileName } from "./FileName.js";
import { DEFAULT_UPLOAD_MAX_LABEL, getOversizedFiles } from "../utils/upload-limits.js";
import {
	artifactToneForName,
	collectFilesByExtension,
	filesFromDataTransfer,
	FILTER_EXTS,
	FILTER_ORDER,
	formatSize,
	type ArtifactFilter,
} from "./workspace/workspace-file-utils.js";
import { FileContentPane, MountedOfficeEditorLayer, MountedWordEditorLayer } from "./workspace/WorkspaceFileContentPane.js";
import {
	artifactIcon,
	collectSelectedWorkspaceFiles,
	CONTENT_REVEAL_WIDTH,
	DEFAULT_PREVIEW_PANEL_WIDTH,
	revealAndSelectTreeFile,
	WorkspaceMultiSelectContext,
	WorkspaceTreeNode,
	WorkspaceTreeNodeContext,
	type PreviewFileHandler,
	type WorkspaceMultiSelectState,
	type WorkspaceTreeNodeContextValue,
} from "./workspace/WorkspaceTreeNode.js";
import { DeleteConfirm, WorkspaceContextMenu, type CtxMenuState } from "./workspace/WorkspaceDialogs.js";
import { useWorkspaceEditorSessions } from "./workspace/useWorkspaceEditorSessions.js";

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
	const state = useWorkspaceStore(
		useShallow((s) => {
			if (isPreview) {
				return {
					tree: null,
					currentFilePath: null,
					currentFile: null,
					isLoadingTree: false,
					isMutating: false,
					activeWorkspaceId: null,
					fileWorkspaceId: null,
					activePreviewPath: s.activePreviewPath,
				};
			}
			const activeTab = getActivePreviewTab(s);
			return {
				tree: s.tree,
				currentFilePath: activeTab?.file?.path ?? null,
				currentFile: activeTab?.file ?? null,
				isLoadingTree: s.isLoadingTree,
				isMutating: s.isMutating,
				activeWorkspaceId: s.activeWorkspaceId,
				fileWorkspaceId: activeTab?.workspaceId ?? null,
				activePreviewPath: s.activePreviewPath,
			};
		}),
	);
	const wsList = useWorkspacesStore((s) => (isPreview ? EMPTY_WORKSPACES : s.workspaces));
	const wsState = { list: wsList };
	const currentSessionId = useSessionsStore((s) => (isPreview ? null : s.currentSessionId));
	const sessState = { currentSessionId };
	const toggleSidebar = useCallback(() => setSidebarOpen((v) => !v), []);

	const {
		wordSessions,
		activeWordSession,
		wordLeaveConfirm,
		setWordLeaveConfirm,
		wordSaving,
		officeSessions,
		registerWordEditorRef,
		registerOfficeEditorRef,
		openEditWord,
		closeWordEditor,
		finishWordLeave,
		startOfficeEdit,
		closeOfficeEditor,
	} = useWorkspaceEditorSessions({
		isSidebar,
		activePreviewPath: state.activePreviewPath,
	});

	// A selected tab must keep its mounted preview when the browser splitter
	// crosses the tree's minimum width. The tree overlays it in compact panels.
	const openTreePreview = useCallback<PreviewFileHandler>((minimumWidth) => {
		if (!isSidebar && (compactTree || window.matchMedia("(max-width: 767px)").matches)) {
			setSidebarOpen(false);
			return;
		}
		return onPreviewFile?.(minimumWidth);
	}, [compactTree, isSidebar, onPreviewFile]);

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
		const workspace = useWorkspaceStore.getState();
		if (!workspace.tree && !workspace.isLoadingTree) void workspace.loadTree();
		if (wsState.list.length === 0) {
			void useWorkspacesStore.getState().load();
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
			void useWorkspaceStore.getState().setActiveWorkspace(boundWorkspaceId);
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
	const openArtifactFile = useCallback((path: string, workspaceId = useWorkspaceStore.getState().activeWorkspaceId) => {
		treeRef.current?.deselectAll();
		if (!isSidebar) revealAndSelectTreeFile(treeRef.current, path);
		useWorkspaceStore.getState().clearStreamingPreview();
		if (onPreviewFile) void openTreePreview(DEFAULT_PREVIEW_PANEL_WIDTH);
		else {
			if (useAppStore.getState().workspaceWidth < CONTENT_REVEAL_WIDTH) {
				useAppStore.getState().setWorkspaceWidth(DEFAULT_PREVIEW_PANEL_WIDTH);
			}
			if (useAppStore.getState().workspaceMode === "quarter") {
				useAppStore.getState().setWorkspaceMode("half");
			}
		}
		void useWorkspaceStore.getState().selectFile(path, undefined, workspaceId);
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
			await useWorkspaceStore.getState().createItem(parentPath, defaultName, isFile ? "file" : "directory");
			return { id: itemPath };
		} catch {
			return null;
		}
	}, []);

	const onRename: RenameHandler<ArboristNode> = useCallback(async ({ id, name }) => {
		await useWorkspaceStore.getState().renameItem(id, name);
	}, []);

	const onDelete: DeleteHandler<ArboristNode> = useCallback(async ({ ids }) => {
		setDeleteConfirm({ ids });
	}, []);

	const onMove: MoveHandler<ArboristNode> = useCallback(async ({ dragIds, parentId }) => {
		const targetDir = normalizeArboristParentId(parentId);
		for (const sourceId of dragIds) {
			await useWorkspaceStore.getState().moveItem(sourceId, targetDir);
		}
	}, []);

	const handleConfirmDelete = useCallback(async () => {
		if (!deleteConfirm) return;
		for (const id of deleteConfirm.ids) {
			await useWorkspaceStore.getState().deleteItem(id);
		}
		treeRef.current?.deselectAll();
		setSelectedFileIds([]);
		setMultiSelectMode(false);
		setDeleteConfirm(null);
	}, [deleteConfirm]);

	const toggleMultiSelectMode = useCallback(() => {
		const currentPath = getActivePreviewTab(useWorkspaceStore.getState())?.file?.path;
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

	const toggleSelectedFile = useCallback((path: string) => {
		setSelectedFileIds((current) => current.includes(path)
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
				void useWorkspaceStore.getState().uploadSkillPackage(file);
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
			if (files.length > 0) void useWorkspaceStore.getState().uploadFiles(selectedParentPath(), files);
		} else {
			clearUploadError();
		}
	}, [clearUploadError, selectedParentPath, isExternalFileDrag, filterUploadFiles]);

	/* --- Toolbar button helpers --- */
	const busy = state.isMutating || state.isLoadingTree;
	const treeToolbarActions = (
		<>
			{getDesktopBridge()?.openWorkspaceFolder && state.activeWorkspaceId ? (
				<IconButton
					variant="ghost"
					size="xs"
					disabled={busy}
					title={t("workspace.openFolderInManager", "Open folder in file manager")}
					aria-label={t("workspace.openFolderInManager", "Open folder in file manager")}
					onClick={() => { if (state.activeWorkspaceId) void getDesktopBridge()?.openWorkspaceFolder?.(state.activeWorkspaceId); }}
				>
					<FolderOpen size={14} />
				</IconButton>
			) : null}
			<IconButton
				variant="ghost"
				size="xs"
				disabled={busy}
				className={isSidebar ? "aria-[pressed=true]:bg-inno-sidebar-active aria-[pressed=true]:text-inno-text aria-[pressed=true]:enabled:hover:bg-inno-sidebar-active aria-[pressed=true]:enabled:hover:text-inno-text" : undefined}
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
			<IconButton size="xs" disabled={busy} aria-label={t("preview.refresh", "Refresh")} title={t("preview.refresh", "Refresh")} onClick={() => void useWorkspaceStore.getState().loadTree()}>
				<RefreshCw size={14} className={state.isLoadingTree ? "animate-spin" : undefined} />
			</IconButton>
		</>
	);

	return (
		<div ref={rootRef} className={isSidebar ? "inno-workspace-browser inno-workspace-browser--sidebar grid h-full min-h-0 grid-cols-[minmax(0,1fr)] bg-[var(--inno-sidebar-panel-bg,var(--inno-sidebar-bg))]" : isPreview ? "inno-workspace-browser inno-workspace-browser--single-pane relative grid h-full min-h-0 grid-cols-[minmax(0,1fr)] bg-transparent" : `inno-workspace-browser relative grid h-full min-h-0 gap-3 bg-transparent p-3 transition-[grid-template-columns] duration-200 motion-reduce:transition-none max-md:grid-cols-[minmax(0,1fr)] ${compactTree ? "grid-cols-[minmax(0,1fr)]" : sidebarOpen ? "grid-cols-[260px_minmax(150px,1fr)]" : "grid-cols-[0px_minmax(0,1fr)]"}`}>
			{/* --- Tree pane — absolute overlay on phones --- */}
			{!isPreview ? <aside
				className={isSidebar ? "inno-workspace-tree-pane relative flex min-h-0 flex-col overflow-hidden" : `inno-workspace-card inno-workspace-pane inno-workspace-tree-pane relative flex min-h-0 flex-col overflow-hidden rounded-[10px] border border-inno-border bg-inno-surface shadow-[0_1px_2px_rgba(31,35,40,0.035)] transition-opacity duration-200 ${compactTree ? "absolute inset-3 z-20 bg-[var(--inno-surface)]" : "max-md:absolute max-md:inset-3 max-md:z-20 max-md:bg-[var(--inno-surface)]"} ${isDragOver ? "border-[var(--inno-accent)] bg-[var(--inno-accent-soft)]" : ""} ${sidebarOpen ? "opacity-100" : "pointer-events-none opacity-0 max-md:hidden"}`}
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
				<div className={`inno-workspace-subheader inno-workspace-tree-toolbar flex shrink-0 items-center gap-1 [&_.inno-ui-icon-button]:leading-[0] ${isSidebar ? "h-auto min-h-[26px] border-0 bg-transparent px-3 pt-0.5 pb-1" : "h-10 border-b border-[var(--inno-border)] bg-[var(--inno-surface)] px-2.5"}`}>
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
					<div className="inno-sidebar-file-search relative mx-3 mt-1.5 flex-none">
						<Search size={14} className="inno-ui-input-leading-adornment pointer-events-none absolute left-2 top-1/2 z-[1] -translate-y-1/2 text-inno-text-subtle" aria-hidden="true" />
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
					<div className={`workspace-scroll min-h-0 flex-1 overflow-y-auto px-1.5 py-1.5${isSidebar ? " inno-scroll-bottom-fade mx-1.5 pt-1 pb-[var(--inno-scroll-bottom-fade-size)]" : ""}`}>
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
					onKeyDownCapture={openFileMenuWithKeyboard}
					className={`workspace-scroll relative min-h-0 flex-1 overflow-hidden${isSidebar ? " inno-scroll-bottom-fade mx-1.5 pt-1" : ""}`}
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
									onClick={toggleSelectAllFiles}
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
				<section className={`inno-workspace-card inno-workspace-pane inno-workspace-preview-pane flex min-w-0 min-h-0 flex-col overflow-hidden bg-inno-surface ${isPreview ? "border-0 rounded-none shadow-none" : "rounded-[10px] border border-inno-border shadow-[0_1px_2px_rgba(31,35,40,0.035)]"}`}>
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
							<Dialog scoped label={t("wordEditor.closeTitle")} className="inno-word-confirm-dialog p-0" onClose={() => { if (!wordSaving) setWordLeaveConfirm(null); }}>
								<ConfirmCard
									className="inno-word-confirm-card w-[min(480px,calc(100%-32px))]"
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
