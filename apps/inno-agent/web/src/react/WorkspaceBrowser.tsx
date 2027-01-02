import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import type { TreeApi, CreateHandler, RenameHandler, DeleteHandler, MoveHandler } from "react-arborist";
import { useShallow } from "zustand/react/shallow";
import { getDesktopBridge } from "../platform/desktop-bridge.js";
import { getActivePreviewTab, previewTabKey, useWorkspaceStore, workspacePinBucketKey } from "../stores/workspace-store.js";
import { useWorkspacesStore } from "../stores/workspaces-store.js";
import { useSessionsStore } from "../stores/sessions-store.js";
import { useAppStore } from "../stores/app-store.js";
import { getSessionWorkspace, type WorkspaceMeta } from "../api/workspaces.js";

const EMPTY_WORKSPACES: WorkspaceMeta[] = [];
const EMPTY_ACTIVITY: WorkspaceActivity = { files: [], trackingIncomplete: false };
const EMPTY_PINS_MAP: Record<string, string[]> = {};
import { ARBORIST_INTERNAL_ROOT_ID, type ArboristNode, type WorkspaceActivity, toArboristNodes } from "../types/workspace.js";
import { focusWithoutTooltip } from "./ui/index.js";
import {
	collectFilesByExtension,
	countFilesAndFolders,
	EMPTY_DIRTY_PATHS,
	FILTER_EXTS,
	filterArboristTree,
	selectStableDirtyPaths,
	sortArboristNodes,
	type ArtifactFilter,
	type WorkspaceTreeSortMode,
} from "./workspace/workspace-file-utils.js";
import { FileContentPane, MountedOfficeEditorLayer, MountedWordEditorLayer } from "./workspace/WorkspaceFileContentPane.js";
import {
	collectSelectedWorkspaceFiles,
	CONTENT_REVEAL_WIDTH,
	DEFAULT_PREVIEW_PANEL_WIDTH,
	revealAndSelectTreeFile,
	type PreviewFileHandler,
	type WorkspaceMultiSelectState,
	type WorkspaceTreeNodeContextValue,
} from "./workspace/WorkspaceTreeNode.js";
import { DeleteConfirm, WordLeaveConfirmDialog, WorkspaceContextMenu, type CtxMenuState } from "./workspace/WorkspaceDialogs.js";
import { PrivateSkillDialogHost, type PrivateSkillDialogState } from "./workspace/PrivateSkillDialogs.js";
import { SidebarFilesHeaderActions, SplitPaneTreeToolbarActions } from "./workspace/SidebarFilesMenus.js";
import { useWorkspacePrivateSkills } from "./workspace/useWorkspacePrivateSkills.js";
import { runWorkspaceBatch, useWorkspaceSidebarActions } from "./workspace/useWorkspaceSidebarActions.js";
import { useWorkspaceEditorSessions } from "./workspace/useWorkspaceEditorSessions.js";
import { useWorkspaceTreeDragUpload } from "./workspace/useWorkspaceTreeDragUpload.js";
import { WorkspaceBrowserTreePane } from "./workspace/WorkspaceBrowserTreePane.js";

/* ---------- Main Component ---------- */

export function WorkspaceBrowser({
	onPreviewFile,
	variant = "workspace",
}: {
	onPreviewFile?: PreviewFileHandler;
	variant?: "workspace" | "sidebar" | "preview";
}) {
	const { t } = useTranslation();
	const isSidebar = variant === "sidebar";
	const isPreview = variant === "preview";
	const treeRef = useRef<TreeApi<ArboristNode>>(null);
	const skillUploadRef = useRef<HTMLInputElement>(null);
	const fileUploadRef = useRef<HTMLInputElement>(null);
	const searchInputRef = useRef<HTMLInputElement>(null);
	const rootRef = useRef<HTMLDivElement>(null);
	const treeContainerRef = useRef<HTMLDivElement>(null);
	const [treeHeight, setTreeHeight] = useState(400);
	const [compactTree, setCompactTree] = useState(false);
	const [sidebarOpen, setSidebarOpen] = useState(
		() => typeof window === "undefined" || !window.matchMedia("(max-width: 767px)").matches,
	);
	const [ctxMenu, setCtxMenu] = useState<CtxMenuState | null>(null);
	const [deleteConfirm, setDeleteConfirm] = useState<{ ids: string[]; workspaceId: string | null } | null>(null);
	const [multiSelectMode, setMultiSelectMode] = useState(false);
	const [selectedFileIds, setSelectedFileIds] = useState<string[]>([]);
	const [typeFilter, setTypeFilter] = useState<ArtifactFilter>("all");
	const [sortMode, setSortMode] = useState<WorkspaceTreeSortMode>("default");
	const [showSystemDirs, setShowSystemDirs] = useState(false);
	const [privateSkillsCollapsed, setPrivateSkillsCollapsed] = useState(false);
	const [privateSkillDialog, setPrivateSkillDialog] = useState<PrivateSkillDialogState | null>(null);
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
					activity: EMPTY_ACTIVITY,
					pinnedKeysByWorkspace: EMPTY_PINS_MAP,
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
				activity: s.activity,
				pinnedKeysByWorkspace: s.pinnedKeysByWorkspace,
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
	useEffect(() => {
		setDeleteConfirm(null);
		setSelectedFileIds([]);
		setMultiSelectMode(false);
		setCtxMenu(null);
	}, [state.activeWorkspaceId]);
	const dirtyPathsRef = useRef<ReadonlySet<string>>(EMPTY_DIRTY_PATHS);
	const dirtyPaths = useWorkspaceStore((s) => {
		if (isPreview) return EMPTY_DIRTY_PATHS;
		const next = selectStableDirtyPaths(s.previewTabs, s.activeWorkspaceId, dirtyPathsRef.current);
		dirtyPathsRef.current = next;
		return next;
	});
	const wsList = useWorkspacesStore((s) => (isPreview ? EMPTY_WORKSPACES : s.workspaces));
	const wsHasLoaded = useWorkspacesStore((s) => (isPreview ? false : s.hasLoaded));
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

	// Recover from a deleted or stale activeWorkspaceId once the registry has loaded.
	useEffect(() => {
		if (isPreview || !wsHasLoaded || wsList.length === 0 || !state.activeWorkspaceId) return;
		if (wsList.some((w) => w.id === state.activeWorkspaceId)) return;
		const tempWorkspaceId = wsList.find((w) => w.isTemp)?.id ?? null;
		void useWorkspaceStore.getState().setActiveWorkspace(tempWorkspaceId);
	}, [isPreview, wsHasLoaded, wsList, state.activeWorkspaceId]);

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

	useEffect(() => {
		setCtxMenu(null);
		if (isSidebar) {
			useWorkspaceStore.getState().ensurePinsLoaded(state.activeWorkspaceId);
			void useWorkspaceStore.getState().loadActivity();
		}
	}, [isSidebar, state.activeWorkspaceId]);

	const reloadWorkspaceTree = useCallback(() => useWorkspaceStore.getState().loadTree(), []);
	const privateSkillsState = useWorkspacePrivateSkills(
		state.activeWorkspaceId,
		isSidebar,
		reloadWorkspaceTree,
	);

	const arboristData = useMemo(() => {
		if (!state.tree?.children) return [];
		const base = toArboristNodes(state.tree.children);
		const filtered = isSidebar ? filterArboristTree(base, showSystemDirs) : base;
		return isSidebar ? sortArboristNodes(filtered, sortMode) : filtered;
	}, [isSidebar, showSystemDirs, sortMode, state.tree]);

	const { folders: folderCount } = useMemo(() => countFilesAndFolders(arboristData), [arboristData]);
	const allFiles = useMemo(() => collectFilesByExtension(arboristData), [arboristData]);
	const filteredFiles = useMemo(() => {
		const query = isSidebar ? deferredSearchQuery.trim().toLocaleLowerCase() : "";
		return allFiles.filter((file) => (
			(typeFilter === "all" || FILTER_EXTS[typeFilter].some((ext) => file.name.toLowerCase().endsWith(ext)))
			&& (!query || file.path.toLocaleLowerCase().includes(query))
		));
	}, [typeFilter, allFiles, isSidebar, deferredSearchQuery]);

	const sourceSessionByPath = useMemo(() => {
		const map = new Map<string, string>();
		for (const entry of state.activity.files) {
			if (entry.sessionId) map.set(entry.path, entry.sessionId);
		}
		return map;
	}, [state.activity.files]);

	const pinnedSet = useMemo(() => {
		const bucket = workspacePinBucketKey(state.activeWorkspaceId);
		return new Set((state.pinnedKeysByWorkspace[bucket] ?? []).filter((k) => k.startsWith("file:")).map((k) => k.slice(5)));
	}, [state.activeWorkspaceId, state.pinnedKeysByWorkspace]);

	/** Open a file from the flat filtered list (mirrors the tree row click). */
	const openArtifactFile = useCallback((path: string, workspaceId = useWorkspaceStore.getState().activeWorkspaceId) => {
		treeRef.current?.deselectAll();
		if (!isSidebar) revealAndSelectTreeFile(treeRef.current, path);
		useWorkspaceStore.getState().clearStreamingPreview();
		if (onPreviewFile) void openTreePreview(DEFAULT_PREVIEW_PANEL_WIDTH);
		else {
			if (useAppStore.getState().workspaceWidth < CONTENT_REVEAL_WIDTH) {
				useAppStore.getState().setWorkspaceWidth(DEFAULT_PREVIEW_PANEL_WIDTH, undefined, "none");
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
			if (useWorkspaceStore.getState().activeWorkspaceId !== state.activeWorkspaceId) return null;
			if (isFile) await useWorkspaceStore.getState().selectFile(itemPath, undefined, state.activeWorkspaceId);
			return { id: itemPath };
		} catch {
			return null;
		}
	}, [state.activeWorkspaceId]);

	const onRename: RenameHandler<ArboristNode> = useCallback(async ({ id, name }) => {
		await useWorkspaceStore.getState().renameItem(id, name);
	}, []);

	const onDelete: DeleteHandler<ArboristNode> = useCallback(async ({ ids }) => {
		setDeleteConfirm({ ids, workspaceId: state.activeWorkspaceId });
	}, [state.activeWorkspaceId]);

	const onMove: MoveHandler<ArboristNode> = useCallback(async ({ dragIds, parentId }) => {
		const targetDir = normalizeArboristParentId(parentId);
		await runWorkspaceBatch(state.activeWorkspaceId, dragIds, (path) => useWorkspaceStore.getState().moveItem(path, targetDir));
	}, [state.activeWorkspaceId]);

	const handleConfirmDelete = useCallback(async () => {
		if (!deleteConfirm) return;
		setDeleteConfirm(null);
		if (!await runWorkspaceBatch(deleteConfirm.workspaceId, deleteConfirm.ids, useWorkspaceStore.getState().deleteItem)) return;
		treeRef.current?.deselectAll();
		setSelectedFileIds([]);
		setMultiSelectMode(false);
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
		dirtyPaths,
		activeFilePath: state.fileWorkspaceId === state.activeWorkspaceId ? state.currentFilePath : null,
	}), [dirtyPaths, isSidebar, onPreviewFile, openTreePreview, state.activeWorkspaceId, state.currentFilePath, state.fileWorkspaceId]);

	const multiSelectState = useMemo<WorkspaceMultiSelectState>(() => ({
		enabled: multiSelectMode,
		selectedIds: selectedFileIdSet,
		selectedFiles,
		toggleFile: toggleSelectedFile,
		addFile: addSelectedFile,
		exit: exitMultiSelect,
	}), [multiSelectMode, selectedFileIdSet, selectedFiles, toggleSelectedFile, addSelectedFile, exitMultiSelect]);

	const selectedParentPath = useCallback(() => {
		const sel = treeRef.current?.selectedNodes?.[0];
		if (!sel) return "";
		return sel.isLeaf ? (sel.parent?.id ?? "") : sel.id;
	}, []);

	const {
		isDragOver,
		uploadError,
		handleSkillUploadChange,
		handleDragOver,
		handleDragLeave,
		handleDrop,
	} = useWorkspaceTreeDragUpload({ t, selectedParentPath });

	const clearCtxMenu = useCallback(() => setCtxMenu(null), []);
	const {
		handleSelectWorkspace,
		handleAttachFilesToChat,
		handleUsePrivateSkill,
		handleTogglePin,
		handleFileUploadChange,
	} = useWorkspaceSidebarActions({
		t,
		activeWorkspaceId: state.activeWorkspaceId,
		wsList,
		selectedParentPath,
		setSearchQuery,
		setTypeFilter,
		setMultiSelectMode,
		setSelectedFileIds,
		setPrivateSkillDialog,
		setCtxMenuNull: clearCtxMenu,
	});

	/* --- Toolbar button helpers --- */
	const busy = state.isMutating || state.isLoadingTree;
	const canOpenFolder = Boolean(getDesktopBridge()?.openWorkspaceFolder && state.activeWorkspaceId);
	const handleOpenFolder = () => { if (state.activeWorkspaceId) void getDesktopBridge()?.openWorkspaceFolder?.(state.activeWorkspaceId); };
	const treeToolbarActions = isSidebar ? (
		<SidebarFilesHeaderActions
			busy={busy} isLoadingTree={state.isLoadingTree} showSystemDirs={showSystemDirs}
			canOpenFolder={canOpenFolder} workspaceId={state.activeWorkspaceId}
			onNewFile={() => { void treeRef.current?.create({ parentId: null, type: "leaf" }); }}
			onNewFolder={() => { void treeRef.current?.create({ parentId: null, type: "internal" }); }}
			onUploadFiles={() => fileUploadRef.current?.click()}
			onImportSkill={() => skillUploadRef.current?.click()}
			onOpenFolder={handleOpenFolder}
			onToggleSystemDirs={() => setShowSystemDirs((prev) => !prev)}
			onRefresh={() => { void useWorkspaceStore.getState().loadTree(); void privateSkillsState.reload(); }}
		/>
	) : (
		<SplitPaneTreeToolbarActions
			busy={busy} isLoadingTree={state.isLoadingTree} multiSelectMode={multiSelectMode} canOpenFolder={canOpenFolder}
			onOpenFolder={handleOpenFolder} onToggleMultiSelect={toggleMultiSelectMode}
			onUploadSkill={() => skillUploadRef.current?.click()}
			onRefresh={() => void useWorkspaceStore.getState().loadTree()}
		/>
	);

	return (
		<div ref={rootRef} className={isSidebar ? "inno-workspace-browser inno-workspace-browser--sidebar grid h-full min-h-0 grid-cols-[minmax(0,1fr)] bg-[var(--inno-sidebar-panel-bg,var(--inno-sidebar-bg))]" : isPreview ? "inno-workspace-browser inno-workspace-browser--single-pane relative grid h-full min-h-0 grid-cols-[minmax(0,1fr)] bg-transparent" : `inno-workspace-browser relative grid h-full min-h-0 gap-3 bg-transparent p-3 transition-[grid-template-columns] duration-200 motion-reduce:transition-none max-md:grid-cols-[minmax(0,1fr)] ${compactTree ? "grid-cols-[minmax(0,1fr)]" : sidebarOpen ? "grid-cols-[260px_minmax(150px,1fr)]" : "grid-cols-[0px_minmax(0,1fr)]"}`}>
			{/* --- Tree pane — absolute overlay on phones --- */}
			{!isPreview ? (
				<WorkspaceBrowserTreePane
					isSidebar={isSidebar}
					compactTree={compactTree}
					sidebarOpen={sidebarOpen}
					onCollapseSidebar={() => setSidebarOpen(false)}
					activeWorkspaceName={activeWorkspaceName}
					activeWorkspaceId={state.activeWorkspaceId}
					workspaces={wsList}
					onSelectWorkspace={isSidebar ? handleSelectWorkspace : undefined}
					currentFilePath={state.currentFilePath}
					fileWorkspaceId={state.fileWorkspaceId}
					isLoadingTree={state.isLoadingTree}
					busy={busy}
					treeToolbarActions={treeToolbarActions}
					skillUploadRef={skillUploadRef}
					fileUploadRef={fileUploadRef}
					onSkillUploadChange={handleSkillUploadChange}
					onFileUploadChange={handleFileUploadChange}
					searchInputRef={searchInputRef}
					searchQuery={searchQuery}
					onSearchQueryChange={setSearchQuery}
					typeFilter={typeFilter}
					onTypeFilterChange={setTypeFilter}
					sortMode={sortMode}
					onSortModeChange={setSortMode}
					showFlatList={showFlatList}
					arboristData={arboristData}
					allFiles={allFiles}
					filteredFiles={filteredFiles}
					folderCount={folderCount}
					treeRef={treeRef}
					treeContainerRef={treeContainerRef}
					treeHeight={treeHeight}
					treeNodeContext={treeNodeContext}
					multiSelectState={multiSelectState}
					multiSelectMode={multiSelectMode}
					selectedFileIds={selectedFileIds}
					selectedFileIdSet={selectedFileIdSet}
					selectablePaths={selectablePaths}
					selectedSelectableCount={selectedSelectableCount}
					allSelectableSelected={allSelectableSelected}
					onToggleMultiSelectMode={toggleMultiSelectMode}
					onToggleSelectAllFiles={toggleSelectAllFiles}
					onToggleSelectedFile={toggleSelectedFile}
					onAddSelectedFile={addSelectedFile}
					onAddSelectedToChat={() => {
						handleAttachFilesToChat(selectedFileIds);
						exitMultiSelect();
					}}
					onOpenArtifactFile={openArtifactFile}
					onOpenFileMenuWithKeyboard={openFileMenuWithKeyboard}
					onOpenCtxMenu={setCtxMenu}
					hasOpenOverlay={Boolean(ctxMenu || deleteConfirm || privateSkillDialog)}
					onRequestDeleteSelected={() => setDeleteConfirm({ ids: selectedFileIds, workspaceId: state.activeWorkspaceId })}
					onCreate={onCreate}
					onRename={onRename}
					onDelete={onDelete}
					onMove={onMove}
					isDragOver={isDragOver}
					uploadError={uploadError}
					onDragOver={handleDragOver}
					onDragLeave={handleDragLeave}
					onDrop={handleDrop}
					privateSkills={privateSkillsState.skills}
					privateSkillsLoading={privateSkillsState.isLoading}
					privateSkillsBusy={privateSkillsState.isSaving}
					privateSkillsCollapsed={privateSkillsCollapsed}
					onTogglePrivateSkillsCollapsed={() => setPrivateSkillsCollapsed((prev) => !prev)}
					onOpenPrivateSkillDialog={setPrivateSkillDialog}
					onDropSkillFile={(file) => {
						void privateSkillsState.importSkillFile(file).catch(() => {});
					}}
					onUsePrivateSkill={handleUsePrivateSkill}
				/>
			) : null}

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
							<WordLeaveConfirmDialog
								saving={wordSaving}
								onContinue={() => setWordLeaveConfirm(null)}
								onDiscard={() => void finishWordLeave("discard", wordLeaveConfirm.tabKey)}
								onSaveAndClose={() => void finishWordLeave("save", wordLeaveConfirm.tabKey)}
							/>
						) : null}

						</div>
					</section>
				) : null}

			{/* Context Menu */}
			{ctxMenu && ctxMenu.workspaceId === state.activeWorkspaceId ? <WorkspaceContextMenu
				state={ctxMenu}
				treeRef={treeRef}
				onOpenFile={openArtifactFile}
				onAttachFile={isSidebar ? (path) => handleAttachFilesToChat([path]) : undefined}
				onOpenSourceSession={isSidebar ? (sessionId) => { void useSessionsStore.getState().openSession(sessionId); } : undefined}
				onTogglePin={isSidebar ? handleTogglePin : undefined}
				isPinned={!ctxMenu.isDir && pinnedSet.has(ctxMenu.nodePath)}
				sourceSessionId={!ctxMenu.isDir ? sourceSessionByPath.get(ctxMenu.nodePath) : undefined}
				onUploadFiles={isSidebar ? () => fileUploadRef.current?.click() : undefined}
				onClose={() => {
					setCtxMenu(null);
					if (ctxMenu.trigger) focusWithoutTooltip(ctxMenu.trigger);
				}}
			/> : null}

			{/* Private Skill Dialogs */}
			{privateSkillDialog ? (
				<PrivateSkillDialogHost
					dialog={privateSkillDialog}
					workspaceId={state.activeWorkspaceId}
					workspaceName={activeWorkspaceName || t("workspace.title")}
					allSkills={privateSkillsState.skills}
					busy={privateSkillsState.isSaving}
					onClose={() => setPrivateSkillDialog(null)}
					onChangeMode={setPrivateSkillDialog}
					onUseInChat={handleUsePrivateSkill}
					onOpenInPreview={(path) => openArtifactFile(path, state.activeWorkspaceId)}
					onCreate={privateSkillsState.createSkill}
					onUpdate={privateSkillsState.updateSkill}
					onDelete={privateSkillsState.deleteSkill}
					onContentSaved={async () => {
						await privateSkillsState.reload();
						await useWorkspaceStore.getState().loadTree();
					}}
				/>
			) : null}

			{/* Delete Confirmation */}
			{deleteConfirm && <DeleteConfirm paths={deleteConfirm.ids} onConfirm={() => void handleConfirmDelete()} onCancel={() => setDeleteConfirm(null)} />}
		</div>
	);
}
