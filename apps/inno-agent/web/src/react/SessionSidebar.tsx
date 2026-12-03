import { DragDropProvider, type DragEndEvent } from "@dnd-kit/react";
import { isSortable, useSortable } from "@dnd-kit/react/sortable";
import { panelDragSensors } from "./ui/PanelDrag.js";
import {
	useUITransition,
	Spinner,
	Button,
	IconButton,
	Input,
	Popover,
	PopoverContent,
	PopoverTrigger,
	DropdownMenu,
	DropdownMenuActionItem,
	Collapsible,
	DropdownMenuContent,
	DropdownMenuOptionItem,
	DropdownMenuRadioGroup,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
	Tooltip,
	SegmentedControl,
	ResizeHandle,
	promptAlert,
	promptConfirm,
	type ResizePoint,
} from "./ui/index.js";
import { Fragment, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useDragDropManager } from "react-dnd";
import { useTranslation } from "react-i18next";
import { motion, AnimatePresence } from "motion/react";
import {
	Plus,
	Home,
	Check,
	RefreshCw,
	FolderClosed,
	MoreHorizontal,
	Search,
	ArrowUpDown,
	PanelLeftClose,
	ChevronUp,
	ChevronDown,
	SquarePen,
	NotebookText,
	WandSparkles,
	Puzzle,
	CircleUserRound,
	Clock,
	MessageSquare,
	MessageSquareText,
	Folder,
} from "lucide-react";
import { appStore, type AppPage } from "../stores/app-store.js";
import { prefetchPage } from "./page-prefetch.js";
import { CHAT_ONLY_BP, DESKTOP_SIDEBAR_MIN_WIDTH, DESKTOP_SIDEBAR_RAIL_WIDTH, getEffectiveWorkspaceWidth, getMaximumSidebarWidth, WORKSPACE_DEFAULT_WIDTH } from "../stores/app-layout.js";
import { chatStore } from "../stores/chat-store.js";
import { sessionsStore } from "../stores/sessions-store.js";
import { workspacesStore } from "../stores/workspaces-store.js";
import { workspaceStore } from "../stores/workspace-store.js";
import type { WorkspaceMeta } from "../api/workspaces.js";
import { triggerDownload } from "../api/workspace.js";
import { exportSessionShowcase } from "../api/sessions.js";
import type { SessionMeta } from "../api/sessions.js";
import { useStoreSnapshot } from "./hooks.js";
import { useSidebarPreview } from "./use-sidebar-preview.js";
import { DesktopWorkbench } from "./DesktopWorkbench.js";
import { WorkspaceConfigurationDialog } from "./home/WorkspaceConfigurationDialog.js";
import {
	escapeAttrValue,
	PINNED_SESSIONS_STORAGE_KEY,
	PINNED_WORKSPACES_STORAGE_KEY,
	readCollapsedGroups,
	readCollapsedSections,
	readPinnedSessionIds,
	readPinnedWorkspaceIds,
	readSidebarListMode,
	readWorkspaceCustomOrder,
	readWorkspaceSort,
	SESSIONS_PAGE_SIZE,
	SIDEBAR_LIST_MODE_STORAGE_KEY,
	SIDEBAR_STATE_HYDRATED_EVENT,
	WORKSPACE_CUSTOM_ORDER_STORAGE_KEY,
	WORKSPACE_SORT_STORAGE_KEY,
	writeCollapsedGroups,
	writeCollapsedSections,
	type SessionLiveStatus,
	type SessionWorkspaceBadge,
	type SidebarCollapsedSections,
	type SidebarListMode,
	type WorkspaceSort,
	type WsGroup,
} from "./sidebar/sidebar-prefs.js";
import { DesktopSidebarPreview, GroupHeader, SessionCard } from "./sidebar/SidebarItems.js";
import { NavItem, SidebarUserMenu } from "./sidebar/SidebarChrome.js";

const SidebarWorkspaceBrowser = lazy(() => import("./WorkspaceBrowser.js").then((module) => ({ default: module.WorkspaceBrowser })));
const DesktopNotebookSidebar = lazy(() => import("./notebook/NotebookSidebar.js").then((module) => ({ default: module.NotebookSidebar })));
type SidebarView = "messages" | "files";
type PreviewSource = "chat" | "notebook";

export function startNewChat(): void {
	void (async () => {
		await sessionsStore.clearSelection();
		chatStore.clear();
		appStore.setPage("chat");
		appStore.setRightPanelTab("preview");
		appStore.setWorkspaceMode("collapsed");
		if (typeof window !== "undefined" && !window.innoDesktop && window.matchMedia(`(max-width: ${CHAT_ONLY_BP}px)`).matches) {
			appStore.setSidebarCollapsed(true);
		}
	})();
}

interface SessionSidebarProps {
	collapsed: boolean;
	overlayOpen?: boolean;
	onDismissOverlay?: () => void;
	isDesktopWindow: boolean;
	workbenchSidebar?: boolean;
	onExpandSidebar?: () => void;
	onOpenSearch: () => void;
	onPreviewFile: (minimumWidth: number) => void | Promise<void>;
	onResizingChange?: (resizing: boolean) => void;
	chatContent?: ReactNode;
	workspaceContent?: ReactNode;
	notebookContent?: ReactNode;
	previewOpenDelay?: number;
}

/* ── Main sidebar ── */

function SortableWorkspaceGroup({ id, index, disabled, className, children }: {
	id: string;
	index: number;
	disabled: boolean;
	className: string;
	children: (handleRef?: (element: Element | null) => void) => ReactNode;
}) {
	const { ref, handleRef } = useSortable({ id, index, disabled });
	return <div ref={ref} className={className}>{children(disabled ? undefined : handleRef)}</div>;
}

export function SessionSidebar({ collapsed, overlayOpen = false, onDismissOverlay, isDesktopWindow, workbenchSidebar = isDesktopWindow, onExpandSidebar, onOpenSearch, onPreviewFile, onResizingChange, chatContent, workspaceContent, notebookContent, previewOpenDelay }: SessionSidebarProps) {
	const uiTransition = useUITransition();
	const panelTransition = useUITransition("modal");
	const dndManager = useDragDropManager();
	const { t } = useTranslation();
	const [sidebarView, setSidebarView] = useState<SidebarView>("messages");
	const [previewView, setPreviewView] = useState<SidebarView>("messages");
	const [previewSource, setPreviewSource] = useState<PreviewSource>("chat");
	const [hasOpenedFiles, setHasOpenedFiles] = useState(false);
	const [hasOpenedNotebook, setHasOpenedNotebook] = useState(() => appStore.page === "notebook");
	const [holdRailExpanded, setHoldRailExpanded] = useState(false);
	const [editingId, setEditingId] = useState<string | null>(null);
	const [editingName, setEditingName] = useState("");
	const [generatingId, setGeneratingId] = useState<string | null>(null);
	// Persist sidebar group/section collapse state across launches so startup
	// restores the user's previous layout instead of collapsing every workspace.
	const savedCollapsedGroupsRef = useRef<Set<string> | null | undefined>(undefined);
	if (savedCollapsedGroupsRef.current === undefined) {
		savedCollapsedGroupsRef.current = readCollapsedGroups();
	}
	const savedCollapsedSectionsRef = useRef<SidebarCollapsedSections | null>(null);
	if (savedCollapsedSectionsRef.current === null) {
		savedCollapsedSectionsRef.current = readCollapsedSections();
	}
	const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(
		() => savedCollapsedGroupsRef.current ?? new Set(["archived"]),
	);
	const groupExpansionInitialized = useRef(savedCollapsedGroupsRef.current !== null);
	const collapsedGroupsBeforeCustomSort = useRef<Set<string> | null>(null);
	const [editingWsId, setEditingWsId] = useState<string | null>(null);
	const [configuringWorkspace, setConfiguringWorkspace] = useState<WorkspaceMeta | null>(null);
	const [editingWsName, setEditingWsName] = useState("");
	const [workspaceSort, setWorkspaceSort] = useState<WorkspaceSort>(readWorkspaceSort);
	const [customOrder, setCustomOrder] = useState<string[]>(readWorkspaceCustomOrder);
	const [sortMenuOpen, setSortMenuOpen] = useState(false);
	const [projectSectionCollapsed, setProjectSectionCollapsed] = useState(() => savedCollapsedSectionsRef.current!.projects);
	const [pinnedSectionCollapsed, setPinnedSectionCollapsed] = useState(() => savedCollapsedSectionsRef.current!.pinned);
	const [projectCreateOpen, setProjectCreateOpen] = useState(false);
	const [projectName, setProjectName] = useState("");
	const [projectCreating, setProjectCreating] = useState(false);
	const [projectCreateError, setProjectCreateError] = useState("");
	const [isCustomSorting, setIsCustomSorting] = useState(false);
	const [customOrderDraft, setCustomOrderDraft] = useState<string[]>([]);
	const [pinnedSessionIds, setPinnedSessionIds] = useState<Set<string>>(readPinnedSessionIds);
	const [pinnedWorkspaceIds, setPinnedWorkspaceIds] = useState<string[]>(readPinnedWorkspaceIds);
	const [sidebarListMode, setSidebarListMode] = useState<SidebarListMode>(readSidebarListMode);
	const [hasOpenedFlatSessions, setHasOpenedFlatSessions] = useState(() => readSidebarListMode() === "sessions");
	const [recentSectionCollapsed, setRecentSectionCollapsed] = useState(() => savedCollapsedSectionsRef.current!.recent);
	useEffect(() => {
		const onHydrated = () => {
			const groups = readCollapsedGroups();
			if (groups !== null) {
				groupExpansionInitialized.current = true;
				setCollapsedGroups(groups);
			}
			const sections = readCollapsedSections();
			setPinnedSectionCollapsed(sections.pinned);
			setProjectSectionCollapsed(sections.projects);
			setRecentSectionCollapsed(sections.recent);
		};
		window.addEventListener(SIDEBAR_STATE_HYDRATED_EVENT, onHydrated);
		return () => window.removeEventListener(SIDEBAR_STATE_HYDRATED_EVENT, onHydrated);
	}, []);
	const [recentVisibleCount, setRecentVisibleCount] = useState(SESSIONS_PAGE_SIZE);
	const [visibleSessionCounts, setVisibleSessionCounts] = useState<Record<string, number>>({});
	const [sessionListScrolled, setSessionListScrolled] = useState(false);
	const sessionListScrollRef = useRef<HTMLDivElement | null>(null);
	const lastRevealedKeyRef = useRef<string | null>(null);

	const state = useStoreSnapshot(sessionsStore, () => ({
		sessions: sessionsStore.sessions,
		currentSessionId: sessionsStore.currentSessionId,
		isLoading: sessionsStore.isLoading,
		openingSessionId: sessionsStore.openingSessionId,
		isWelcome: sessionsStore.isWelcomeView,
		channelFilter: sessionsStore.channelFilter,
		searchQuery: sessionsStore.searchQuery,
		filteredSessions: sessionsStore.filteredSessions,
	}));
	const chatLive = useStoreSnapshot(chatStore, () => ({
		chatQueue: chatStore.chatQueue,
		completedSessions: chatStore.backgroundCompletedSessionIds,
		isSending: chatStore.isSending,
		pendingQuestionSessionId: chatStore.pendingQuestion?.sessionId ?? null,
		pendingPermissionSessionId: chatStore.pendingPermission?.sessionId ?? null,
		queueBlocker: chatStore.queueBlocker,
	}));
	useEffect(() => {
		if (!chatLive.isSending && chatLive.chatQueue.length === 0 && !chatLive.queueBlocker) return;
		const timer = setInterval(() => {
			void chatStore.refreshQueue();
		}, 2_500);
		return () => clearInterval(timer);
	}, [chatLive.isSending, chatLive.chatQueue.length, chatLive.queueBlocker]);
	const wsState = useStoreSnapshot(workspacesStore, () => ({
		list: workspacesStore.workspaces,
	}));
	const wsActive = useStoreSnapshot(workspaceStore, () => ({
		activeWorkspaceId: workspaceStore.activeWorkspaceId,
		activeSurface: workspaceStore.activeSurface,
	}));
	const layout = useStoreSnapshot(appStore, () => ({ page: appStore.page, sidebarWidth: appStore.sidebarWidth, workspaceMode: appStore.workspaceMode, workspaceWidth: appStore.workspaceWidth }));
	const { page } = layout;
	const desktopRailRef = useRef<HTMLElement>(null);
	const desktopPanelRef = useRef<HTMLElement>(null);
	const notebookPanelRef = useRef<HTMLElement>(null);
	const sidebarResizingRef = useRef(false);
	const previousCollapsed = useRef(collapsed);
	const previousPage = useRef(page);
	const previousWorkspaceMode = useRef(layout.workspaceMode);
	const immediateDismissFrameRef = useRef<number | null>(null);
	const sidebarGridTimerRef = useRef<number | null>(null);
	const collapseTransitionEndsRef = useRef({ panel: false, chatTrack: false });
	const hasPinnedSidebar = page === "chat" || page === "notebook";
	const [isCollapsing, setIsCollapsing] = useState(false);
	const [isExpanding, setIsExpanding] = useState(false);
	const expandTimerRef = useRef<number | null>(null);
	const [isSidebarGridTransitioning, setIsSidebarGridTransitioning] = useState(false);
	const startingSidebarGridTransition = workbenchSidebar
		&& (previousPage.current === "chat" || previousPage.current === "notebook")
		&& previousPage.current === page
		&& collapsed !== previousCollapsed.current
		&& layout.workspaceMode === previousWorkspaceMode.current;
	const [suppressSidebarFade, setSuppressSidebarFade] = useState(false);
	const [isImmediateSidebarDismiss, setIsImmediateSidebarDismiss] = useState(false);
	useLayoutEffect(() => {
		if (collapsed && !workbenchSidebar) setSessionListScrolled(false);
	}, [collapsed, workbenchSidebar]);
	useEffect(() => {
		if (page === "notebook") setHasOpenedNotebook(true);
		if (page === "chat") setHoldRailExpanded(false);
	}, [page]);
	const keepPreviewForFocus = useCallback(() => {
		const activeElement = document.activeElement;
		if (
			desktopRailRef.current?.contains(activeElement)
			|| desktopPanelRef.current?.contains(activeElement)
			|| notebookPanelRef.current?.contains(activeElement)
		) return true;
		const activeMenu = activeElement instanceof HTMLElement ? activeElement.closest<HTMLElement>("[role='menu']") : null;
		return Boolean(activeMenu);
	}, []);
	const canPreviewChat = workbenchSidebar && (collapsed || page !== "chat");
	const canPreviewNotebook = workbenchSidebar && (collapsed || page !== "notebook");
	const sidebarPreviewEnabled = canPreviewChat || canPreviewNotebook;
	const preview = useSidebarPreview(sidebarPreviewEnabled, keepPreviewForFocus, undefined, previewOpenDelay);
	const chatPreviewOpen = preview.previewOpen && previewSource === "chat" && canPreviewChat;
	const notebookPreviewOpen = preview.previewOpen && previewSource === "notebook" && canPreviewNotebook;
	const chatOverlayOpen = overlayOpen && workbenchSidebar && page === "chat";
	const notebookOverlayOpen = overlayOpen && workbenchSidebar && page === "notebook";
	const railExpanded = page === "chat" || chatPreviewOpen || chatOverlayOpen || holdRailExpanded;
	// Page-only checks left collapsed chat previews locked to the committed panel.
	// Both preview entry points use a temporary view without changing that selection.
	const visibleSidebarView: SidebarView = chatPreviewOpen && !chatOverlayOpen ? previewView : sidebarView;
	const chatPanelVisible = ((!collapsed || isCollapsing) && page === "chat") || chatPreviewOpen || chatOverlayOpen;
	const chatPanelPreview = chatPreviewOpen
		|| chatOverlayOpen
		|| page !== "chat"
		|| (collapsed && !isCollapsing && !suppressSidebarFade);
	const notebookPanelVisible = ((!collapsed || isCollapsing) && page === "notebook") || notebookPreviewOpen || notebookOverlayOpen;
	const notebookPanelPreview = notebookPreviewOpen
		|| notebookOverlayOpen
		|| page !== "notebook"
		|| (collapsed && !isCollapsing && !suppressSidebarFade);
	const occupiedWorkspaceWidth = page === "chat" && (layout.workspaceMode === "half" || layout.workspaceMode === "quarter")
		? getEffectiveWorkspaceWidth(layout.workspaceWidth, layout.workspaceMode) : 0;
	const maximumChatSidebarWidth = getMaximumSidebarWidth(typeof window === "undefined" ? 1440 : window.innerWidth, occupiedWorkspaceWidth, chatPanelPreview);
	const maximumNotebookSidebarWidth = getMaximumSidebarWidth(typeof window === "undefined" ? 1440 : window.innerWidth, 0, notebookPanelPreview);
	const openChatPreview = useCallback(() => {
		if (!canPreviewChat) {
			if (!sidebarResizingRef.current) preview.schedulePointerClose();
			return;
		}
		setPreviewSource("chat");
		preview.scheduleOpen();
	}, [canPreviewChat, preview.scheduleOpen, preview.schedulePointerClose]);
	const openChatPreviewForFocus = useCallback((event: React.FocusEvent<HTMLElement>) => {
		const target = event.target;
		let isKeyboardFocus = false;
		if (target instanceof HTMLElement) {
			try {
				isKeyboardFocus = target.matches(":focus-visible");
			} catch {
				isKeyboardFocus = false;
			}
		}
		if (!isKeyboardFocus) return;
		if (!canPreviewChat) return;
		setPreviewSource("chat");
		preview.openPreview();
	}, [canPreviewChat, preview.openPreview]);
	const openNotebookPreview = useCallback(() => {
		if (!canPreviewNotebook) {
			if (!sidebarResizingRef.current) preview.schedulePointerClose();
			return;
		}
		setHasOpenedNotebook(true);
		setPreviewSource("notebook");
		preview.scheduleOpen();
	}, [canPreviewNotebook, preview.scheduleOpen, preview.schedulePointerClose]);
	const openNotebookPreviewForFocus = useCallback((event: React.FocusEvent<HTMLElement>) => {
		const target = event.target;
		let isKeyboardFocus = false;
		if (target instanceof HTMLElement) {
			try {
				isKeyboardFocus = target.matches(":focus-visible");
			} catch {
				isKeyboardFocus = false;
			}
		}
		if (!isKeyboardFocus) return;
		if (!canPreviewNotebook) return;
		setHasOpenedNotebook(true);
		setPreviewSource("notebook");
		preview.openPreview();
	}, [canPreviewNotebook, preview.openPreview]);
	useEffect(() => {
		if (!workbenchSidebar) return;
		const handleWindowBlur = () => {
			if (!sidebarResizingRef.current) preview.closePreview();
		};
		window.addEventListener("blur", handleWindowBlur);
		return () => window.removeEventListener("blur", handleWindowBlur);
	}, [workbenchSidebar, preview.closePreview]);
	const schedulePreviewPointerClose = useCallback(() => {
		if (!sidebarResizingRef.current) preview.schedulePointerClose();
	}, [preview.schedulePointerClose]);
	const startSidebarResize = useCallback(() => {
		sidebarResizingRef.current = true;
		onResizingChange?.(true);
		preview.cancelClose();
	}, [onResizingChange, preview.cancelClose]);
	const finishSidebarResize = useCallback((point: ResizePoint | null) => {
		sidebarResizingRef.current = false;
		onResizingChange?.(false);
		if (!point) return;
		const containsPointer = [desktopPanelRef.current, notebookPanelRef.current, desktopRailRef.current].some((element) => {
			const rect = element?.getBoundingClientRect();
			return rect && point.clientX >= rect.left && point.clientX <= rect.right && point.clientY >= rect.top && point.clientY <= rect.bottom;
		});
		if (!containsPointer) preview.schedulePointerClose();
	}, [onResizingChange, preview.schedulePointerClose]);
	// Drive transient sidebar drag widths directly via the layout root's CSS
	// variable (matching WorkspacePanel) instead of calling appStore.setSidebarWidth
	// every rAF frame, which wrote localStorage synchronously and re-rendered the
	// entire App/ChatCenter tree at 60fps. Commit to appStore once on release.
	const previewSidebarWidth = useCallback((width: number) => {
		const layoutEl = (desktopPanelRef.current ?? notebookPanelRef.current ?? desktopRailRef.current)?.closest<HTMLElement>(".app-layout");
		if (layoutEl) {
			layoutEl.style.setProperty("--sidebar-content-w", `min(${width}px, calc(100vw - ${DESKTOP_SIDEBAR_RAIL_WIDTH + 8}px))`);
		}
	}, []);
	const commitSidebarWidth = useCallback((width: number) => {
		appStore.setSidebarWidth(width);
	}, []);
	const handleExpandAnimationEnd = useCallback(() => {
		if (expandTimerRef.current !== null) {
			window.clearTimeout(expandTimerRef.current);
			expandTimerRef.current = null;
		}
		setIsExpanding(false);
	}, []);
	const handleCollapseTransitionEnd = useCallback((part: "panel" | "chatTrack") => {
		if (!collapsed || !isCollapsing || !hasPinnedSidebar) return;
		const ended = { ...collapseTransitionEndsRef.current, [part]: true };
		collapseTransitionEndsRef.current = ended;
		if (ended.panel && ended.chatTrack) setIsCollapsing(false);
	}, [collapsed, hasPinnedSidebar, isCollapsing]);

	useLayoutEffect(() => {
		const wasCollapsed = previousCollapsed.current;
		const wasPinnedPage = previousPage.current === "chat" || previousPage.current === "notebook";
		const samePinnedPage = wasPinnedPage && previousPage.current === page;
		const prevWorkspaceMode = previousWorkspaceMode.current;
		const enteringPinnedPage = !wasPinnedPage && hasPinnedSidebar;
		previousCollapsed.current = collapsed;
		previousPage.current = page;
		previousWorkspaceMode.current = layout.workspaceMode;
		if (workbenchSidebar && samePinnedPage && collapsed !== wasCollapsed && layout.workspaceMode === prevWorkspaceMode) {
			if (sidebarGridTimerRef.current !== null) {
				window.clearTimeout(sidebarGridTimerRef.current);
				sidebarGridTimerRef.current = null;
			}
			setIsSidebarGridTransitioning(true);
			sidebarGridTimerRef.current = window.setTimeout(() => {
				sidebarGridTimerRef.current = null;
				setIsSidebarGridTransitioning(false);
			}, 260);
		} else if (!workbenchSidebar || !hasPinnedSidebar || layout.workspaceMode !== prevWorkspaceMode) {
			if (sidebarGridTimerRef.current !== null) {
				window.clearTimeout(sidebarGridTimerRef.current);
				sidebarGridTimerRef.current = null;
			}
			setIsSidebarGridTransitioning(false);
		}
		if (enteringPinnedPage) {
			setSuppressSidebarFade(collapsed && !preview.previewOpen);
		}
		if (immediateDismissFrameRef.current !== null) {
			window.cancelAnimationFrame(immediateDismissFrameRef.current);
			immediateDismissFrameRef.current = null;
		}

		if (wasPinnedPage && !samePinnedPage && !collapsed) {
			setIsImmediateSidebarDismiss(true);
			immediateDismissFrameRef.current = window.requestAnimationFrame(() => {
				immediateDismissFrameRef.current = window.requestAnimationFrame(() => {
					immediateDismissFrameRef.current = null;
					setIsImmediateSidebarDismiss(false);
				});
			});
		} else {
			setIsImmediateSidebarDismiss(false);
		}

		if (workbenchSidebar && collapsed && !wasCollapsed && hasPinnedSidebar) {
			collapseTransitionEndsRef.current = { panel: false, chatTrack: false };
			setIsCollapsing(true);
			setIsExpanding(false);
			if (expandTimerRef.current !== null) {
				window.clearTimeout(expandTimerRef.current);
				expandTimerRef.current = null;
			}
			setSuppressSidebarFade(true);
		} else {
			collapseTransitionEndsRef.current = { panel: false, chatTrack: false };
			setIsCollapsing(false);
			if (!collapsed && wasCollapsed && samePinnedPage && workbenchSidebar) {
				if (expandTimerRef.current !== null) window.clearTimeout(expandTimerRef.current);
				setIsExpanding(true);
				expandTimerRef.current = window.setTimeout(() => {
					expandTimerRef.current = null;
					setIsExpanding(false);
				}, 260);
			} else if (collapsed || !hasPinnedSidebar) {
				if (expandTimerRef.current !== null) {
					window.clearTimeout(expandTimerRef.current);
					expandTimerRef.current = null;
				}
				setIsExpanding(false);
			}
			if (!collapsed || !hasPinnedSidebar) setSuppressSidebarFade(false);
		}
	}, [collapsed, hasPinnedSidebar, layout.workspaceMode, page, preview.previewOpen, workbenchSidebar]);

	useEffect(() => {
		if (preview.previewOpen) setSuppressSidebarFade(false);
	}, [preview.previewOpen]);

	useEffect(() => () => {
		if (immediateDismissFrameRef.current !== null) window.cancelAnimationFrame(immediateDismissFrameRef.current);
		if (sidebarGridTimerRef.current !== null) window.clearTimeout(sidebarGridTimerRef.current);
		if (expandTimerRef.current !== null) window.clearTimeout(expandTimerRef.current);
	}, []);

	const workspaceFiltering = Boolean(state.searchQuery || state.channelFilter);

	useEffect(() => {
		if (!sortMenuOpen) return;
		const closeOnEscape = (event: KeyboardEvent) => {
			if (event.key === "Escape") setSortMenuOpen(false);
		};
		document.addEventListener("keydown", closeOnEscape);
		return () => document.removeEventListener("keydown", closeOnEscape);
	}, [sortMenuOpen]);

	// Keep temporary/unassigned conversations in a Temporary Chats list. Named
	// workspaces remain workspace groups, with channel and archived groups below.
	const { recentSessions, pinnedGroups, groups, flatSessions, sessionWorkspaceBadges } = useMemo(() => {
		const sortSessions = (sessions: SessionMeta[]) => sessions.slice().sort((a, b) => (
			Number(pinnedSessionIds.has(b.id)) - Number(pinnedSessionIds.has(a.id))
		));
		const sortRecentSessions = (sessions: SessionMeta[]) => sessions.slice().sort((a, b) => {
			const pinnedOrder = Number(pinnedSessionIds.has(b.id)) - Number(pinnedSessionIds.has(a.id));
			if (pinnedOrder !== 0) return pinnedOrder;
			return (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0);
		});
		const sessionToWs = new Map<string, WorkspaceMeta>();
		for (const w of wsState.list) {
			for (const sid of w.sessionIds ?? []) sessionToWs.set(sid, w);
		}
		const archived: SessionMeta[] = [];
		const recent: SessionMeta[] = [];
		const activeFlat: SessionMeta[] = [];
		const badges = new Map<string, SessionWorkspaceBadge>();
		const byWs = new Map<string, SessionMeta[]>();
		const tempLabel = t("sidebar.recent");
		for (const s of state.filteredSessions) {
			// Empty sessions fall back to their timestamp-based file id as a name.
			// Keep them out of the sidebar until a real title is available.
			const fallbackName = s.id.replace(/\.jsonl$/, "");
			if (!s.hasTopic && (s.name.trim() === s.id || s.name.trim() === fallbackName)) continue;
			const w = sessionToWs.get(s.id);
			badges.set(s.id, !w || w.isTemp ? { name: tempLabel, isTemp: true } : { name: w.name, isTemp: false });
			if (s.archived) { archived.push(s); continue; }
			activeFlat.push(s);
			if (!w || w.isTemp) { recent.push(s); continue; }
			if (!byWs.has(w.id)) byWs.set(w.id, []);
			byWs.get(w.id)!.push(s);
		}
		const visibleRecentSessions = sortRecentSessions(recent);
		const visibleFlatSessions = sortRecentSessions(activeFlat);
		const result: WsGroup[] = [];
		// User workspaces come first, followed by channel and archived groups.
		const CHANNEL_WS_ORDER = ["channel-feishu", "channel-wechat", "channel-cli"];
		const channelGroups = new Map<string, WsGroup>();
		const sortableGroups: WsGroup[] = [];
		// When a search/filter is active, only show groups that have matching
		// sessions so the list narrows as expected.
		const filtering = !!state.searchQuery || !!state.channelFilter;
		for (const w of wsState.list) {
			if (w.isTemp) continue;
			const sessions = byWs.get(w.id) ?? [];
			const isChannel = CHANNEL_WS_ORDER.includes(w.id);
			// Channel workspaces are synthetic/auto-managed — hide them when they
			// have no sessions. Named workspaces always show,
			// even with zero sessions, so they stay visible and deletable after
			// their last session is removed (unless a filter is narrowing the list).
			if (sessions.length === 0 && (isChannel || filtering)) continue;
			const latestSessionAt = sessions.reduce((latest, session) => {
				const timestamp = Date.parse(session.updatedAt);
				return Number.isFinite(timestamp) ? Math.max(latest, timestamp) : latest;
			}, 0);
			const g: WsGroup = {
				id: w.id,
				name: w.name,
				section: isChannel ? "channels" : "projects",
				activityAt: latestSessionAt,
				manageable: !isChannel,
				sortable: !isChannel,
				canCreate: true,
				sessions: sortSessions(sessions),
			};
			if (isChannel) {
				channelGroups.set(w.id, g);
			} else {
				sortableGroups.push(g);
			}
		}
		const activeCustomOrder = isCustomSorting ? customOrderDraft : customOrder;
		if ((workspaceSort === "recent" || workspaceSort === "oldest") && !isCustomSorting) {
			const direction = workspaceSort === "recent" ? -1 : 1;
			sortableGroups.sort((a, b) => {
				if (a.activityAt === 0 && b.activityAt !== 0) return 1;
				if (b.activityAt === 0 && a.activityAt !== 0) return -1;
				return direction * (a.activityAt - b.activityAt);
			});
		} else if ((workspaceSort === "nameAsc" || workspaceSort === "nameDesc") && !isCustomSorting) {
			const direction = workspaceSort === "nameAsc" ? 1 : -1;
			sortableGroups.sort((a, b) => direction * a.name.localeCompare(b.name));
		} else if (workspaceSort === "custom" || isCustomSorting) {
			const positions = new Map(activeCustomOrder.map((id, index) => [id, index]));
			sortableGroups.sort((a, b) => {
				const aPos = positions.get(a.id);
				const bPos = positions.get(b.id);
				if (aPos === undefined && bPos === undefined) return 0;
				if (aPos === undefined) return -1;
				if (bPos === undefined) return 1;
				return aPos - bPos;
			});
		}
		const groupsById = new Map(sortableGroups.map((group) => [group.id, group]));
		const pinnedIdSet = new Set(pinnedWorkspaceIds);
		const orderedPinnedGroups = pinnedWorkspaceIds.flatMap((id) => {
			const group = groupsById.get(id);
			return group ? [group] : [];
		});
		result.push(...sortableGroups.filter((group) => !pinnedIdSet.has(group.id)));
		// Channel workspaces in fixed order.
		for (const id of CHANNEL_WS_ORDER) {
			const g = channelGroups.get(id);
			if (g) result.push(g);
		}
		if (archived.length > 0) {
			result.push({ id: "archived", name: t("sidebar.archived"), section: "archived", activityAt: 0, manageable: false, sortable: false, canCreate: false, sessions: sortSessions(archived) });
		}
		return {
			recentSessions: visibleRecentSessions,
			pinnedGroups: orderedPinnedGroups,
			groups: result,
			flatSessions: visibleFlatSessions,
			sessionWorkspaceBadges: badges,
		};
	}, [wsState.list, state.filteredSessions, state.searchQuery, state.channelFilter, t, workspaceSort, customOrder, isCustomSorting, customOrderDraft, pinnedSessionIds, pinnedWorkspaceIds]);

	const allWorkspaceGroups = [...pinnedGroups, ...groups];
	const hasExpandedConversations = (!recentSectionCollapsed && recentSessions.length > 0)
		|| (!pinnedSectionCollapsed && pinnedGroups.some((group) => group.sessions.length > 0 && !collapsedGroups.has(group.id)))
		|| groups.some((group) => group.sessions.length > 0 && !collapsedGroups.has(group.id)
			&& (group.section !== "projects" || !projectSectionCollapsed));
	const toggleAllConversations = () => {
		setRecentSectionCollapsed(hasExpandedConversations);
		if (hasExpandedConversations) {
			setCollapsedGroups((current) => new Set([...current, ...allWorkspaceGroups.map((group) => group.id)]));
			setVisibleSessionCounts({});
			setRecentVisibleCount(SESSIONS_PAGE_SIZE);
			return;
		}

		setPinnedSectionCollapsed(false);
		setProjectSectionCollapsed(false);
		setCollapsedGroups((current) => {
			const next = new Set(current);
			for (const group of allWorkspaceGroups) {
				if (group.sessions.length > 0) next.delete(group.id);
			}
			return next;
		});
	};

	useLayoutEffect(() => {
		if (groupExpansionInitialized.current || state.isLoading || workspaceFiltering || allWorkspaceGroups.length === 0) return;
		groupExpansionInitialized.current = true;
		setCollapsedGroups(new Set(allWorkspaceGroups.filter((group) => group.id !== wsActive.activeWorkspaceId).map((group) => group.id)));
	}, [allWorkspaceGroups.length, state.isLoading, workspaceFiltering, wsActive.activeWorkspaceId]);

	useEffect(() => {
		if (!groupExpansionInitialized.current || isCustomSorting) return;
		writeCollapsedGroups(collapsedGroups);
	}, [collapsedGroups, isCustomSorting]);

	useEffect(() => {
		writeCollapsedSections({
			pinned: pinnedSectionCollapsed,
			projects: projectSectionCollapsed,
			recent: recentSectionCollapsed,
		});
	}, [pinnedSectionCollapsed, projectSectionCollapsed, recentSectionCollapsed]);

	const latestRevealContextRef = useRef({
		pinnedGroups,
		groups,
		recentSessions,
		flatSessions,
		collapsedGroups,
		pinnedSectionCollapsed,
		projectSectionCollapsed,
		recentSectionCollapsed,
		visibleSessionCounts,
		recentVisibleCount,
	});
	latestRevealContextRef.current = {
		pinnedGroups,
		groups,
		recentSessions,
		flatSessions,
		collapsedGroups,
		pinnedSectionCollapsed,
		projectSectionCollapsed,
		recentSectionCollapsed,
		visibleSessionCounts,
		recentVisibleCount,
	};

	// Auto-expand collapsed sections/groups/pagination and scroll the active
	// session or workspace into view whenever the active target or view mode changes.
	useEffect(() => {
		if (state.isLoading) return;
		const sessionId = state.currentSessionId;
		const workspaceId = wsActive.activeWorkspaceId;
		if (!sessionId && !workspaceId) return;

		const revealKey = `${sidebarListMode}:${sessionId ?? ""}:${workspaceId ?? ""}`;
		if (lastRevealedKeyRef.current === revealKey) return;

		const ctx = latestRevealContextRef.current;
		let foundTarget = false;
		let expanded = false;
		let targetSelector: string | null = null;

		if (sidebarListMode === "sessions") {
			if (sessionId) {
				const archivedGroup = ctx.groups.find((group) => group.section === "archived");
				const archivedIndex = archivedGroup?.sessions.findIndex((session) => session.id === sessionId) ?? -1;
				if (archivedGroup && archivedIndex >= 0) {
					foundTarget = true;
					targetSelector = `[data-session-id="${escapeAttrValue(sessionId)}"]`;
					if (ctx.collapsedGroups.has(archivedGroup.id)) {
						expanded = true;
						setCollapsedGroups((current) => {
							if (!current.has(archivedGroup.id)) return current;
							const next = new Set(current);
							next.delete(archivedGroup.id);
							return next;
						});
					}
					const currentVisible = ctx.visibleSessionCounts[archivedGroup.id] ?? SESSIONS_PAGE_SIZE;
					if (archivedIndex >= currentVisible) {
						expanded = true;
						const nextVisible = Math.ceil((archivedIndex + 1) / SESSIONS_PAGE_SIZE) * SESSIONS_PAGE_SIZE;
						setVisibleSessionCounts((current) => ({ ...current, [archivedGroup.id]: Math.max(current[archivedGroup.id] ?? SESSIONS_PAGE_SIZE, nextVisible) }));
					}
				} else if (ctx.flatSessions.some((session) => session.id === sessionId)) {
					foundTarget = true;
					targetSelector = `[data-session-id="${escapeAttrValue(sessionId)}"]`;
				}
			}
		} else {
			if (sessionId) {
				const recentIndex = ctx.recentSessions.findIndex((session) => session.id === sessionId);
				if (recentIndex >= 0) {
					foundTarget = true;
					targetSelector = `[data-session-id="${escapeAttrValue(sessionId)}"]`;
					if (ctx.recentSectionCollapsed) {
						expanded = true;
						setRecentSectionCollapsed(false);
					}
					if (recentIndex >= ctx.recentVisibleCount) {
						expanded = true;
						const nextVisible = Math.ceil((recentIndex + 1) / SESSIONS_PAGE_SIZE) * SESSIONS_PAGE_SIZE;
						setRecentVisibleCount((current) => Math.max(current, nextVisible));
					}
				} else {
					const pinnedGroup = ctx.pinnedGroups.find((group) => group.sessions.some((session) => session.id === sessionId));
					const otherGroup = pinnedGroup ? undefined : ctx.groups.find((group) => group.sessions.some((session) => session.id === sessionId));
					const ownerGroup = pinnedGroup ?? otherGroup;
					if (ownerGroup) {
						foundTarget = true;
						targetSelector = `[data-session-id="${escapeAttrValue(sessionId)}"]`;
						if (pinnedGroup && ctx.pinnedSectionCollapsed) {
							expanded = true;
							setPinnedSectionCollapsed(false);
						} else if (otherGroup?.section === "projects" && ctx.projectSectionCollapsed) {
							expanded = true;
							setProjectSectionCollapsed(false);
						}
						if (ctx.collapsedGroups.has(ownerGroup.id)) {
							expanded = true;
							setCollapsedGroups((current) => {
								if (!current.has(ownerGroup.id)) return current;
								const next = new Set(current);
								next.delete(ownerGroup.id);
								return next;
							});
						}
						const sessionIndex = ownerGroup.sessions.findIndex((session) => session.id === sessionId);
						const currentVisible = ctx.visibleSessionCounts[ownerGroup.id] ?? SESSIONS_PAGE_SIZE;
						if (sessionIndex >= currentVisible) {
							expanded = true;
							const nextVisible = Math.ceil((sessionIndex + 1) / SESSIONS_PAGE_SIZE) * SESSIONS_PAGE_SIZE;
							setVisibleSessionCounts((current) => ({ ...current, [ownerGroup.id]: Math.max(current[ownerGroup.id] ?? SESSIONS_PAGE_SIZE, nextVisible) }));
						}
					}
				}
			}

			if (!foundTarget && workspaceId) {
				const pinnedGroup = ctx.pinnedGroups.find((group) => group.id === workspaceId);
				const otherGroup = pinnedGroup ? undefined : ctx.groups.find((group) => group.id === workspaceId);
				const targetGroup = pinnedGroup ?? otherGroup;
				if (targetGroup) {
					foundTarget = true;
					targetSelector = `[data-workspace-id="${escapeAttrValue(targetGroup.id)}"]`;
					if (pinnedGroup && ctx.pinnedSectionCollapsed) {
						expanded = true;
						setPinnedSectionCollapsed(false);
					} else if (otherGroup?.section === "projects" && ctx.projectSectionCollapsed) {
						expanded = true;
						setProjectSectionCollapsed(false);
					}
					if (ctx.collapsedGroups.has(targetGroup.id)) {
						expanded = true;
						setCollapsedGroups((current) => {
							if (!current.has(targetGroup.id)) return current;
							const next = new Set(current);
							next.delete(targetGroup.id);
							return next;
						});
					}
				}
			}
		}

		if (!foundTarget || !targetSelector) return;
		lastRevealedKeyRef.current = revealKey;

		const scrollTargetIntoView = () => {
			const container = sessionListScrollRef.current;
			if (!container) return;
			const target = container.querySelector<HTMLElement>(`[data-sidebar-list-view="${sidebarListMode}"] ${targetSelector}`);
			if (!target) return;
			const containerRect = container.getBoundingClientRect();
			const targetRect = target.getBoundingClientRect();
			const bottomMargin = expanded && !sessionId ? Math.min(120, containerRect.height * 0.25) : 0;
			const comfortablyVisible = containerRect.height > 0
				&& targetRect.height > 0
				&& targetRect.top >= containerRect.top
				&& targetRect.bottom <= containerRect.bottom - bottomMargin;
			if (comfortablyVisible) return;

			const reducedMotion = typeof window !== "undefined"
				&& typeof window.matchMedia === "function"
				&& window.matchMedia("(prefers-reduced-motion: reduce)").matches;
			const behavior: ScrollBehavior = reducedMotion ? "auto" : "smooth";

			// Center the target in the sidebar scroll viewport; if remaining content
			// below is too short to center, clamp cleanly to the bottom.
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
		let settleTimer: number | null = null;
		if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
			frameId = window.requestAnimationFrame(() => {
				frameId = null;
				scrollTargetIntoView();
			});
		} else {
			scrollTargetIntoView();
		}
		if (expanded && typeof window !== "undefined") {
			// Re-check after Collapsible finishes its 0fr -> 1fr grid animation.
			settleTimer = window.setTimeout(scrollTargetIntoView, 250);
		}
		return () => {
			if (frameId !== null) window.cancelAnimationFrame(frameId);
			if (settleTimer !== null) window.clearTimeout(settleTimer);
		};
	}, [state.isLoading, state.currentSessionId, wsActive.activeWorkspaceId, sidebarListMode, state.filteredSessions, wsState.list]);

	const sortableGroupIds = useMemo(() => groups.filter((group) => group.sortable).map((group) => group.id), [groups]);

	const chooseWorkspaceSort = useCallback((sort: Exclude<WorkspaceSort, "custom">) => {
		setWorkspaceSort(sort);
		setIsCustomSorting(false);
		setSortMenuOpen(false);
		window.localStorage.setItem(WORKSPACE_SORT_STORAGE_KEY, sort);
	}, []);

	const beginCustomSort = useCallback(() => {
		setCustomOrderDraft(sortableGroupIds);
		collapsedGroupsBeforeCustomSort.current = new Set(collapsedGroups);
		setCollapsedGroups(new Set(groups.map((group) => group.id)));
		setIsCustomSorting(true);
		setSortMenuOpen(false);
	}, [collapsedGroups, groups, sortableGroupIds]);

	const finishCustomSort = useCallback(() => {
		const nextCustomOrder = customOrder.slice();
		const pinned = new Set(pinnedWorkspaceIds);
		let cursor = 0;
		for (let index = 0; index < nextCustomOrder.length && cursor < customOrderDraft.length; index++) {
			if (!pinned.has(nextCustomOrder[index])) nextCustomOrder[index] = customOrderDraft[cursor++];
		}
		nextCustomOrder.push(...customOrderDraft.slice(cursor));
		setCustomOrder(nextCustomOrder);
		setWorkspaceSort("custom");
		setIsCustomSorting(false);
		setCollapsedGroups(new Set(collapsedGroupsBeforeCustomSort.current ?? []));
		collapsedGroupsBeforeCustomSort.current = null;
		window.localStorage.setItem(WORKSPACE_SORT_STORAGE_KEY, "custom");
		window.localStorage.setItem(WORKSPACE_CUSTOM_ORDER_STORAGE_KEY, JSON.stringify(nextCustomOrder));
	}, [customOrder, customOrderDraft, pinnedWorkspaceIds]);

	const cancelCustomSort = useCallback(() => {
		setIsCustomSorting(false);
		setCollapsedGroups(new Set(collapsedGroupsBeforeCustomSort.current ?? []));
		collapsedGroupsBeforeCustomSort.current = null;
		setCustomOrderDraft([]);
	}, []);

	const moveCustomWorkspace = useCallback((workspaceId: string, targetIndex: number) => {
		setCustomOrderDraft((current) => {
			const fromIndex = current.indexOf(workspaceId);
			if (fromIndex < 0 || targetIndex < 0 || targetIndex >= current.length || fromIndex === targetIndex) return current;
			const next = [...current];
			next.splice(fromIndex, 1);
			next.splice(targetIndex, 0, workspaceId);
			return next;
		});
	}, []);

	const togglePinnedWorkspace = useCallback((id: string) => {
		setPinnedWorkspaceIds((current) => {
			const next = current.includes(id) ? current.filter((workspaceId) => workspaceId !== id) : [...current, id];
			try {
				window.localStorage.setItem(PINNED_WORKSPACES_STORAGE_KEY, JSON.stringify(next));
			} catch {
				// Pinning is a local UI preference; keep the in-memory state if storage is unavailable.
			}
			return next;
		});
	}, []);

	const movePinnedWorkspace = useCallback((id: string, targetId: string | undefined) => {
		if (!targetId || id === targetId) return;
		setPinnedWorkspaceIds((current) => {
			const from = current.indexOf(id);
			const to = current.indexOf(targetId);
			if (from < 0 || to < 0) return current;
			const next = [...current];
			next.splice(from, 1);
			next.splice(to, 0, id);
			try {
				window.localStorage.setItem(PINNED_WORKSPACES_STORAGE_KEY, JSON.stringify(next));
			} catch {
				// Keep the in-memory order if storage is unavailable.
			}
			return next;
		});
	}, []);

	function finishWorkspaceGroupDrag({ operation: { source }, canceled }: DragEndEvent, visibleGroups: WsGroup[], pinned: boolean) {
		if (canceled || !isSortable(source) || source.index === source.initialIndex) return;
		const group = visibleGroups[source.initialIndex];
		const target = visibleGroups[source.index];
		if (!group || !target || group.id !== source.id) return;
		if (pinned) movePinnedWorkspace(group.id, target.id);
		else moveCustomWorkspace(group.id, customOrderDraft.indexOf(target.id));
	}

	// Page navigation at narrow widths: the sidebar is an overlay drawer there,
	// so dismiss it once the destination page is shown.
	const navigateTo = useCallback((destination: AppPage) => {
		if (workbenchSidebar && destination !== "chat" && railExpanded) {
			setHoldRailExpanded(true);
		} else {
			setHoldRailExpanded(false);
		}
		if (destination !== "chat") preview.closePreview();
		if (destination !== page) onDismissOverlay?.();
		appStore.setPage(destination);
		if (!workbenchSidebar) {
			appStore.setSidebarCollapsed(true);
		}
	}, [workbenchSidebar, preview.closePreview, railExpanded, page, onDismissOverlay]);
	const selectSidebarView = useCallback((view: SidebarView) => {
		setSidebarView(view);
		setPreviewView(view);
		setPreviewSource("chat");
		if (view === "files") setHasOpenedFiles(true);
		if (!workbenchSidebar) return;
		if (!collapsed || !isDesktopWindow) preview.closePreview();
		navigateTo("chat");
		if (!isDesktopWindow && collapsed) onExpandSidebar?.();
	}, [collapsed, isDesktopWindow, workbenchSidebar, navigateTo, onExpandSidebar, preview.closePreview]);
	const forceReturnHome = useCallback(() => {
		setSidebarView("messages");
		setPreviewView("messages");
		setPreviewSource("chat");
		preview.closePreview();
		onDismissOverlay?.();
		startNewChat();
	}, [onDismissOverlay, preview.closePreview]);
	const previewSidebarView = useCallback((view: SidebarView) => {
		setPreviewView(view);
		setPreviewSource("chat");
		if (view === "files") setHasOpenedFiles(true);
	}, []);
	const openNotebookPageFromSidebar = useCallback(() => {
		if (page !== "notebook") {
			preview.closePreview();
			appStore.setPage("notebook");
		} else if (collapsed) {
			preview.closePreview();
		}
		onDismissOverlay?.();
	}, [collapsed, onDismissOverlay, page, preview.closePreview]);
	const openSidebarFile = useCallback((minimumWidth: number) => {
		setSidebarView("files");
		navigateTo("chat");
		onDismissOverlay?.();
		return onPreviewFile(minimumWidth);
	}, [navigateTo, onDismissOverlay, onPreviewFile]);

	const togglePinned = useCallback((id: string) => {
		setPinnedSessionIds((current) => {
			const next = new Set(current);
			if (next.has(id)) next.delete(id);
			else next.add(id);
			try {
				window.localStorage.setItem(PINNED_SESSIONS_STORAGE_KEY, JSON.stringify([...next]));
			} catch {
				// Pinning is a local UI preference; keep the in-memory state if storage is unavailable.
			}
			return next;
		});
	}, []);

	// Start a new chat pre-bound to this workspace without auto-opening the
	// right file panel or collapsing the desktop session sidebar.
	const newChatIn = useCallback((workspaceId: string | null) => {
		appStore.setPage("chat");
		sessionsStore.beginNewSessionIn(workspaceId);
		const previewWorkspaceId = workspaceId ?? workspacesStore.workspaces.find((workspace) => workspace.isTemp)?.id ?? null;
		void workspaceStore.setActiveWorkspace(previewWorkspaceId);
		// Only narrow browser layouts render the sidebar as a scrim overlay drawer.
		if (!workbenchSidebar) {
			appStore.setSidebarCollapsed(true);
		}
		onDismissOverlay?.();
	}, [onDismissOverlay, workbenchSidebar]);

	// Open a session without auto-opening the right file panel or collapsing
	// the desktop session sidebar at narrow window widths.
	const openSession = useCallback((session: SessionMeta) => {
		appStore.setPage("chat");
		// Only narrow browser layouts render the sidebar as a scrim overlay drawer.
		if (!workbenchSidebar) {
			appStore.setSidebarCollapsed(true);
		}
		if ((!isDesktopWindow || overlayOpen) && appStore.workspaceMode === "full") {
			workspaceStore.setActiveSurface("conversation");
		}
		onDismissOverlay?.();
		void sessionsStore.openSession(session.id);
	}, [isDesktopWindow, onDismissOverlay, overlayOpen, workbenchSidebar]);

	const saveName = useCallback(
		(id: string) => {
			const name = editingName.trim();
			if (!name) {
				setEditingId(null);
				return;
			}
			void sessionsStore.renameSession(id, name);
			setEditingId(null);
		},
		[editingName],
	);

	const startSessionRename = useCallback((session: SessionMeta) => {
		setEditingId(session.id);
		setEditingName(session.name);
	}, []);
	const cancelSessionRename = useCallback(() => setEditingId(null), []);

	const generateName = useCallback((session: SessionMeta) => {
		setGeneratingId(session.id);
		void sessionsStore.generateSessionName(session.id).finally(() => setGeneratingId(null));
	}, []);

	const handleArchive = useCallback((session: SessionMeta) => {
		if (session.archived) {
			void sessionsStore.unarchiveSession(session.id);
		} else {
			void sessionsStore.archiveSession(session.id);
		}
	}, []);

	const handleExport = useCallback((session: SessionMeta) => {
		// Hits the backend export endpoint, which streams a `text/markdown`
		// attachment built from the session's merged messages. The browser
		// follows the Content-Disposition header to name the file.
		triggerDownload(`/api/sessions/${encodeURIComponent(session.id)}/export.md`);
	}, []);

	const handleExportShowcase = useCallback((session: SessionMeta) => {
		void (async () => {
			try {
				const result = await exportSessionShowcase(session.id);
				await promptAlert({
					message: t("sessions.exportShowcaseDone", { title: result.title, dir: result.casesDir }),
					variant: "success",
				});
			} catch (err) {
				await promptAlert({
					message: t("sessions.exportShowcaseFailed", { message: err instanceof Error ? err.message : String(err) }),
					danger: true,
				});
			}
		})();
	}, [t]);

	const handleDelete = useCallback((session: SessionMeta) => {
		void (async () => {
			const confirmed = await promptConfirm({
				message: t("sidebar.confirmDeleteSession", { name: session.name }),
				confirmLabel: t("common.delete", "删除"),
				danger: true,
			});
			if (!confirmed) return;
			setPinnedSessionIds((current) => {
				if (!current.has(session.id)) return current;
				const next = new Set(current);
				next.delete(session.id);
				try {
					window.localStorage.setItem(PINNED_SESSIONS_STORAGE_KEY, JSON.stringify([...next]));
				} catch {
					// The session is still removed from the in-memory pin list.
				}
				return next;
			});
			void sessionsStore.deleteSession(session.id);
		})();
	}, [t]);

	const toggleGroup = useCallback((key: string) => {
		const collapsing = !collapsedGroups.has(key);
		setCollapsedGroups((prev) => {
			const next = new Set(prev);
			if (next.has(key)) next.delete(key);
			else next.add(key);
			return next;
		});
		if (collapsing) {
			setVisibleSessionCounts((current) => {
				if (!(key in current)) return current;
				const next = { ...current };
				delete next[key];
				return next;
			});
		}
	}, [collapsedGroups]);

	const saveWsName = useCallback((id: string) => {
		const name = editingWsName.trim();
		setEditingWsId(null);
		if (!name) return;
		void workspacesStore.rename(id, name);
	}, [editingWsName]);

	const handleDeleteWorkspace = useCallback((group: WsGroup) => {
		const detail = group.sessions.length > 0
			? t("sidebar.deleteWsWithSessions", { count: group.sessions.length })
			: t("sidebar.deleteWsEmpty");
		void (async () => {
			const confirmed = await promptConfirm({
				message: t("sidebar.confirmDeleteWorkspace", { name: group.name, detail }),
				confirmLabel: t("common.delete", "删除"),
				danger: true,
			});
			if (!confirmed) return;
			if (pinnedWorkspaceIds.includes(group.id)) togglePinnedWorkspace(group.id);
			await workspacesStore.remove(group.id);
			await Promise.all([workspacesStore.load(), sessionsStore.refresh()]);
		})();
	}, [pinnedWorkspaceIds, t, togglePinnedWorkspace]);

	const changeSidebarListMode = useCallback((mode: SidebarListMode) => {
		if (mode === "sessions" && isCustomSorting) cancelCustomSort();
		if (mode === "sessions") setHasOpenedFlatSessions(true);
		setSidebarListMode(mode);
		try {
			window.localStorage.setItem(SIDEBAR_LIST_MODE_STORAGE_KEY, mode);
		} catch {
			// View mode is a local UI preference.
		}
	}, [cancelCustomSort, isCustomSorting]);

	const recentVisibleSessions = useMemo(
		() => recentSessions.slice(0, recentVisibleCount),
		[recentSessions, recentVisibleCount],
	);

	// Pass stable actions to the memoized cards so a stream or selection
	// update only re-renders cards whose visible state actually changed.
	const renderSession = (session: SessionMeta, showWorkspaceBadge = false) => {
		const queueIndex = chatLive.chatQueue.findIndex((item) => item.sessionId === session.id);
		const queueItem = queueIndex >= 0 ? chatLive.chatQueue[queueIndex] : undefined;
		const isCurrent = state.currentSessionId === session.id;
		const isCompleted = !isCurrent && chatLive.completedSessions.has(session.id);
		let liveStatus: SessionLiveStatus | undefined;
		if (
			queueItem?.questionPending
			|| (isCurrent && (chatLive.pendingQuestionSessionId === session.id || chatLive.pendingPermissionSessionId === session.id))
			|| (!isCurrent && session.hasPendingQuestion && !isCompleted)
		) {
			liveStatus = "waiting_answer";
		} else if (queueItem?.status === "running") {
			liveStatus = "running";
		} else if (queueItem?.status === "queued") {
			liveStatus = "queued";
		} else if (isCurrent && chatLive.isSending) {
			liveStatus = "running";
		} else if (typeof chatStore.hasPendingBlockedSend === "function" && chatStore.hasPendingBlockedSend(session.id)) {
			liveStatus = "pending_takeover";
		} else if (isCompleted) {
			liveStatus = "completed";
		}
		const isRuntimeActive = Boolean(queueItem) || (isCurrent && chatLive.isSending);
		return (
			<SessionCard
				key={session.id}
				session={session}
				active={isCurrent}
				opening={state.openingSessionId === session.id}
				liveStatus={liveStatus}
				highlightActiveSurface={isRuntimeActive}
				queueIndex={queueIndex >= 0 ? queueIndex + 1 : undefined}
				pinned={pinnedSessionIds.has(session.id)}
				workspaceBadge={showWorkspaceBadge ? sessionWorkspaceBadges.get(session.id) : undefined}
				editing={editingId === session.id}
				editingName={editingId === session.id ? editingName : ""}
				generating={generatingId === session.id}
				onOpen={openSession}
				onStartEdit={startSessionRename}
				onEditChange={setEditingName}
				onEditSave={saveName}
				onEditCancel={cancelSessionRename}
				onGenerate={generateName}
				onArchive={handleArchive}
				onTogglePin={togglePinned}
				onDelete={handleDelete}
				onExport={handleExport}
				onExportShowcase={handleExportShowcase}
		/>
		);
	};

	const renderWorkspaceGroup = (group: WsGroup, isPinned = false, topSpacing = "mt-0.5", showWorkspaceBadges = false, sortIndex?: number) => {
		const isGroupCollapsed = collapsedGroups.has(group.id);
		const customIndex = customOrderDraft.indexOf(group.id);
		const pinnedIndex = pinnedWorkspaceIds.indexOf(group.id);
		const canMoveUp = isPinned ? pinnedIndex > 0 : customIndex > 0;
		const canMoveDown = isPinned
			? pinnedIndex >= 0 && pinnedIndex < pinnedWorkspaceIds.length - 1
			: customIndex >= 0 && customIndex < customOrderDraft.length - 1;
		const visibleCount = visibleSessionCounts[group.id] ?? SESSIONS_PAGE_SIZE;
		const content = (handleRef?: (element: Element | null) => void) => (
			<>
				<GroupHeader
					group={group}
					collapsed={isGroupCollapsed}
					isPinned={isPinned}
					onToggle={() => {
						toggleGroup(group.id);
						// Only the welcome draft follows sidebar expansion. Open conversations use their active workspace for the header and files.
						if (!isGroupCollapsed) return;
						if (page === "chat" && sessionsStore.isWelcomeView && group.section === "projects") {
							sessionsStore.setPreselectedWorkspace(group.id);
						}
					}}
					onNewChat={() => newChatIn(group.id)}
					onTogglePin={() => togglePinnedWorkspace(group.id)}
					editing={editingWsId === group.id}
					editingName={editingWsName}
					onStartEdit={() => { setEditingWsId(group.id); setEditingWsName(group.name); }}
					onEditChange={setEditingWsName}
					onEditSave={() => saveWsName(group.id)}
					onEditCancel={() => setEditingWsId(null)}
					onConfigure={() => {
						const ws = wsState.list.find((item) => item.id === group.id);
						if (ws) setConfiguringWorkspace(ws);
					}}
					onDelete={() => handleDeleteWorkspace(group)}
					reorderMode={isCustomSorting && group.sortable}
					dragHandleRef={editingWsId === group.id ? undefined : handleRef}
					canMoveUp={canMoveUp}
					canMoveDown={canMoveDown}
					onMoveUp={() => isPinned
						? movePinnedWorkspace(group.id, pinnedWorkspaceIds[pinnedIndex - 1])
						: moveCustomWorkspace(group.id, customIndex - 1)}
					onMoveDown={() => isPinned
						? movePinnedWorkspace(group.id, pinnedWorkspaceIds[pinnedIndex + 1])
						: moveCustomWorkspace(group.id, customIndex + 1)}
				/>
				<Collapsible open={!isGroupCollapsed} duration="ui">
					<div className="inno-sidebar-group-sessions relative pl-[19px]">
						{group.sessions.slice(0, visibleCount).map((session) => renderSession(session, showWorkspaceBadges))}
						{group.section === "projects" && group.sessions.length > visibleCount ? (
							<button
								type="button"
								className="pl-[7px] pr-2.5 py-1 text-left text-xs text-[var(--inno-text-subtle)] transition-colors hover:text-[var(--inno-text)]"
								onClick={() => setVisibleSessionCounts((current) => ({
									...current,
									[group.id]: Math.min(group.sessions.length, visibleCount + SESSIONS_PAGE_SIZE),
								}))}
							>
								{t("sidebar.showMore")}
							</button>
						) : null}
					</div>
				</Collapsible>
			</>
		);
		if (sortIndex === undefined) return <div key={group.id} className={topSpacing}>{content()}</div>;
		return (
			<SortableWorkspaceGroup key={group.id} id={group.id} index={sortIndex} className={topSpacing}
				disabled={workspaceFiltering || !(isPinned || (isCustomSorting && group.sortable))}>
				{content}
			</SortableWorkspaceGroup>
		);
	};

	const viewModeToggleLabel = t(sidebarListMode === "workspaces" ? "sidebar.switchToSessions" : "sidebar.switchToWorkspaces");
	const viewModeToggleControl = (
		<IconButton
			size="xs"
			aria-label={viewModeToggleLabel}
			title={viewModeToggleLabel}
			onClick={() => changeSidebarListMode(sidebarListMode === "workspaces" ? "sessions" : "workspaces")}
		>
			{sidebarListMode === "workspaces" ? <FolderClosed size={14} /> : <MessageSquare size={14} />}
		</IconButton>
	);

	const workspaceSortControl = isCustomSorting ? (
		<div className="flex shrink-0 items-center gap-0.5">
			<Button variant="ghost" size="xs" className="inno-sidebar-meta" onClick={cancelCustomSort}>
				{t("common.cancel")}
			</Button>
			<Button variant="primary" size="xs" className="inno-sidebar-meta" onClick={finishCustomSort}>
				{t("common.done")}
			</Button>
		</div>
	) : (
		<DropdownMenu open={sortMenuOpen} onOpenChange={setSortMenuOpen}>
			<DropdownMenuTrigger asChild>
				<IconButton size="xs" aria-label={t("sidebar.sortWorkspaces")} title={t("sidebar.sortWorkspaces")}>
					<ArrowUpDown size={13} />
				</IconButton>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" side="bottom" sideOffset={4} aria-label={t("sidebar.sortWorkspaces")} className="inno-workspace-sort-menu">
				<DropdownMenuRadioGroup
					value={workspaceSort}
					onValueChange={(value) => {
						if (value === "custom") beginCustomSort();
						else chooseWorkspaceSort(value as Exclude<WorkspaceSort, "custom">);
					}}
				>
					{([
						["recent", t("sidebar.sortRecent")],
						["oldest", t("sidebar.sortOldest")],
						["nameAsc", t("sidebar.sortNameAsc")],
						["nameDesc", t("sidebar.sortNameDesc")],
					] as const).map(([sort, label]) => (
						<DropdownMenuOptionItem key={sort} value={sort} label={label} className="inno-workspace-sort-option" />
					))}
					<DropdownMenuSeparator />
					<DropdownMenuOptionItem
						value="custom"
						label={t("sidebar.sortCustom")}
						className="inno-workspace-sort-option"
						disabled={workspaceFiltering}
						title={workspaceFiltering ? t("sidebar.sortCustomClearFilter") : undefined}
					/>
				</DropdownMenuRadioGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);

	const projectCreateControl = (
		<Popover
			open={projectCreateOpen}
			onOpenChange={(open) => {
				setProjectCreateOpen(open);
				if (open) setProjectCreateError("");
			}}
		>
			<PopoverTrigger asChild title={t("sidebar.newProject")}>
				<IconButton size="xs" aria-label={t("sidebar.newProject")} disabled={isCustomSorting}>
					<Plus size={13} />
				</IconButton>
			</PopoverTrigger>
			<PopoverContent align="end" side="bottom" sideOffset={4} className="inno-sidebar-project-create-popover">
				<form
					className="inno-workspace-create-form"
					onSubmit={(event) => {
						event.preventDefault();
						const name = projectName.trim();
						if (!name || projectCreating) return;
						setProjectCreating(true);
						setProjectCreateError("");
						void workspacesStore.create({ name, isTemp: false }).then(() => {
							setProjectName("");
							setProjectCreateOpen(false);
						}).catch((error: unknown) => {
							setProjectCreateError(error instanceof Error ? error.message : t("sidebar.createProjectFailed"));
						}).finally(() => setProjectCreating(false));
					}}
				>
					<div className="inno-workspace-menu-heading">{t("sidebar.newProject")}</div>
					<div className="inno-workspace-create-row">
						<Input
							size="sm"
							autoFocus
							value={projectName}
							placeholder={t("sidebar.newProjectPlaceholder")}
							aria-label={t("sidebar.newProjectPlaceholder")}
							className="inno-workspace-search-input"
							onChange={(event) => setProjectName(event.target.value)}
						/>
						<button
							type="submit"
							className="inno-workspace-create-submit"
							disabled={!projectName.trim() || projectCreating}
							aria-label={t("sidebar.newProject")}
						>
							{projectCreating ? <Spinner size={14} /> : <Check size={14} />}
						</button>
					</div>
					{projectCreateError ? <div className="inno-sidebar-project-create-error" role="alert">{projectCreateError}</div> : null}
					<button
						type="button"
						className="inno-workspace-menu-back"
						onClick={() => {
							setProjectCreateOpen(false);
							setProjectName("");
							setProjectCreateError("");
						}}
					>
						<span>{t("common.cancel")}</span>
					</button>
				</form>
			</PopoverContent>
		</Popover>
	);

	const projectGroups = groups.filter((group) => group.section === "projects");
	const sidebarDndVisible = !workbenchSidebar || chatPanelVisible;
	const projectGroupsSortable = sidebarDndVisible && isCustomSorting && !workspaceFiltering && projectGroups.length > 1;
	const pinnedGroupsSortable = sidebarDndVisible && !workspaceFiltering && pinnedGroups.length > 1;
	const compactNewChatSectionSpacing = workbenchSidebar;
	const projectSection = (
			<section aria-label={t("sidebar.projects")}>
			<div className="inno-sidebar-section-header flex h-8 min-h-8 items-center justify-between pl-1.5 pr-0 text-sm font-medium text-[var(--inno-text-muted)]">
				<button
					type="button"
					className="flex min-w-0 items-center gap-1.5 text-left text-sm font-medium text-[var(--inno-text-muted)] transition-colors hover:text-[var(--inno-text)]"
					aria-expanded={!projectSectionCollapsed}
					onClick={() => setProjectSectionCollapsed((value) => !value)}
				>
					<span className="text-sm">{t("sidebar.projects")}</span>
					<motion.span
						className="inline-flex shrink-0"
						animate={{ rotate: projectSectionCollapsed ? -90 : 0 }}
						transition={uiTransition}
					>
						<ChevronDown size={14} aria-hidden="true" />
					</motion.span>
				</button>
				<div className="flex shrink-0 items-center gap-0.5">
					{projectCreateControl}
					{workspaceSortControl}
				</div>
			</div>
			<Collapsible open={!projectSectionCollapsed} duration="modal">
				{projectGroupsSortable ? (
					<DragDropProvider sensors={panelDragSensors} onDragEnd={(event) => finishWorkspaceGroupDrag(event, projectGroups, false)}>
						<div className="mt-0.5 flex flex-col">
							{projectGroups.map((group, index) => renderWorkspaceGroup(group, false, "mt-0", false, index))}
						</div>
					</DragDropProvider>
				) : (
					<div className="mt-0.5 flex flex-col">
						{projectGroups.map((group) => renderWorkspaceGroup(group, false, "mt-0", false))}
					</div>
				)}
			</Collapsible>
		</section>
	);

	// Keep the conversation and editor at the same position in every sidebar layout.
	const workbenchContent = chatContent || notebookContent ? (
		<div
			className={`inno-desktop-chat-shell inno-desktop-panel-surface ${collapsed ? "is-collapsed" : "is-expanded"}${isSidebarGridTransitioning || startingSidebarGridTransition ? " is-sidebar-grid-transitioning" : ""}`}
			onTransitionEnd={(event) => {
				if (event.target === event.currentTarget && event.propertyName === "grid-template-columns") {
					if (sidebarGridTimerRef.current !== null) {
						window.clearTimeout(sidebarGridTimerRef.current);
						sidebarGridTimerRef.current = null;
					}
					setIsSidebarGridTransitioning(false);
					handleCollapseTransitionEnd("chatTrack");
				}
			}}
		>
			<section
				id="session-sidebar-history"
				className="inno-desktop-chat-history"
				aria-label={t(page === "notebook" ? "nav.notebook" : "nav.chat")}
				aria-hidden="true"
				inert
			/>
			{chatContent ? (
				<DesktopWorkbench mode={layout.workspaceMode} workspaceWidth={layout.workspaceWidth} conversationActive={wsActive.activeSurface === "conversation" && Boolean(state.currentSessionId) && !state.isWelcome} chatContent={chatContent} workspaceContent={workspaceContent} />
			) : (
				<main className="inno-desktop-notebook-content">
					{notebookContent}
				</main>
			)}
		</div>
	) : null;

	if (collapsed && !workbenchSidebar) {
		return (
			<>
				<aside id="session-sidebar" className="relative h-full w-0 overflow-visible" />
				{workbenchContent}
			</>
		);
	}

	/* ── Simple Mode sidebar (P7): minimal recent list + explicit mode switch ── */


	/* ── Expanded sidebar ── */

	const sidebarContent = (
		<>
			{/* Header */}
			<div className={`inno-sidebar-header px-3 pt-2.5 ${compactNewChatSectionSpacing ? "pb-1" : "pb-2.5"}`}>
				<div className="flex items-center justify-between gap-2">
					<div className="flex items-center gap-2 min-w-0">
						{!workbenchSidebar ? (
							<div className="flex h-7 w-7 shrink-0 select-none items-center justify-center rounded-lg border border-[var(--inno-border)] bg-[var(--inno-surface)] text-[length:var(--inno-font-size-2xs)] font-semibold text-[var(--inno-text)] shadow-sm">
								IA
							</div>
						) : null}
						<div className="min-w-0">
							<h1 className="truncate text-base font-semibold tracking-tight text-[var(--inno-text)]">
								Inno Agent
							</h1>
						</div>
					</div>
					<div className="flex items-center gap-1">
						{workbenchSidebar ? (
							<IconButton size="xs" title={t("globalSearch.open")} aria-label={t("globalSearch.open")} onClick={onOpenSearch}>
								<Search size={14} />
							</IconButton>
						) : null}
						{viewModeToggleControl}
						<DropdownMenu>
							<DropdownMenuTrigger asChild>
								<IconButton size="xs" title={t("sidebar.actions")} aria-label={t("sidebar.actions")}>
									<MoreHorizontal size={14} aria-hidden="true" />
								</IconButton>
							</DropdownMenuTrigger>
							<DropdownMenuContent align="end">
								<DropdownMenuActionItem
									icon={<RefreshCw size={14} />}
									label={t("common.refresh")}
									onSelect={() => void sessionsStore.load()}
								/>
								<DropdownMenuActionItem
									icon={hasExpandedConversations ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
									label={t(hasExpandedConversations ? "sidebar.collapseAllConversations" : "sidebar.expandAllConversations")}
									disabled={sidebarListMode !== "workspaces" || isCustomSorting}
									onSelect={toggleAllConversations}
								/>
							</DropdownMenuContent>
						</DropdownMenu>
					</div>
				</div>
			</div>

			{/* New chat stays in the Chat panel; desktop destinations live in the icon rail. */}
			<nav className={`space-y-0.5 px-2 ${compactNewChatSectionSpacing ? "pt-1 pb-1" : "py-1.5"}`}>
				<NavItem
					icon={<SquarePen size={16} />}
					label={t("nav.newChat")}
					// New chat is an action, not a persistent destination. The chat
					// page remains the active destination for real sessions below.
					active={false}
					onClick={startNewChat}
				/>
				{!workbenchSidebar ? <>
					<div className="px-3.5 pb-1 pt-3 text-[length:var(--inno-font-size-micro)] text-[var(--inno-text-subtle)]">{t("nav.workbench")}</div>
					<NavItem icon={<NotebookText size={16} strokeWidth={1.85} />} label={t("nav.notebook")} active={page === "notebook"} onClick={() => navigateTo("notebook")} />
					<NavItem icon={<WandSparkles size={16} strokeWidth={1.85} />} label={t("nav.skills")} active={page === "skills"} onClick={() => navigateTo("skills")} />
					<NavItem icon={<Puzzle size={16} strokeWidth={1.85} />} label={t("nav.plugins")} active={page === "plugins"} onClick={() => navigateTo("plugins")} />
					<NavItem icon={<CircleUserRound size={16} strokeWidth={1.85} />} label={t("nav.learner")} active={page === "learner"} onClick={() => navigateTo("learner")} />
					<NavItem icon={<Clock size={16} strokeWidth={1.85} />} label={t("nav.jobs")} active={page === "jobs"} onClick={() => navigateTo("jobs")} />
				</> : null}
			</nav>

			{/* Session list */}
			<div className="relative flex-1 min-h-0">
				{sessionListScrolled ? (
					<div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 z-20 h-px bg-[var(--inno-border)]" />
				) : null}
				<div
					ref={sessionListScrollRef}
					className="h-full overflow-y-auto pl-[5px] pr-1 pb-[var(--inno-scroll-bottom-fade-size)] sidebar-scroll inno-scroll-bottom-fade"
					onScroll={(event) => setSessionListScrolled(event.currentTarget.scrollTop > 0)}
				>
				{state.isLoading ? (
					<div className="flex items-center justify-center py-8">
						<Spinner size={16} className="text-[var(--inno-border-strong)]" />
					</div>
				) : (
					<>
						<div data-sidebar-list-view="workspaces" hidden={sidebarListMode !== "workspaces"}>
							{([
								pinnedGroups.length > 0 ? (
									<section key="pinned" aria-label={t("sidebar.pinnedProjects")}>
										<div className="inno-sidebar-section-header flex h-8 min-h-8 items-center justify-between pl-1.5 pr-0 text-sm font-medium text-[var(--inno-text-muted)]">
											<button
												type="button"
												className="flex min-w-0 items-center gap-1.5 text-left text-sm font-medium text-[var(--inno-text-muted)] transition-colors hover:text-[var(--inno-text)]"
												aria-expanded={!pinnedSectionCollapsed}
												onClick={() => setPinnedSectionCollapsed((value) => !value)}
											>
												<span className="text-sm">{t("sidebar.pinnedProjects")}</span>
												<motion.span
													className="inline-flex shrink-0"
													animate={{ rotate: pinnedSectionCollapsed ? -90 : 0 }}
													transition={uiTransition}
												>
													<ChevronDown size={14} aria-hidden="true" />
												</motion.span>
											</button>
										</div>
										<Collapsible open={!pinnedSectionCollapsed} duration="modal">
											{pinnedGroupsSortable ? (
												<DragDropProvider sensors={panelDragSensors} onDragEnd={(event) => finishWorkspaceGroupDrag(event, pinnedGroups, true)}>
													<div className="mt-0.5 flex flex-col">
														{pinnedGroups.map((group, index) => renderWorkspaceGroup(group, true, "mt-0", false, index))}
													</div>
												</DragDropProvider>
											) : (
												<div className="mt-0.5 flex flex-col">
													{pinnedGroups.map((group) => renderWorkspaceGroup(group, true, "mt-0", false))}
												</div>
											)}
										</Collapsible>
									</section>
								) : null,
								<Fragment key="projects">{projectSection}</Fragment>,
								<section key="recent" aria-label={t("sidebar.recent")}>
									<div className="inno-sidebar-section-header flex h-8 min-h-8 items-center justify-between pl-1.5 pr-0 text-sm font-medium text-[var(--inno-text-muted)]">
										{recentSessions.length > 0 ? (
											<button
												type="button"
												className="flex min-w-0 items-center gap-1.5 text-left text-sm font-medium text-[var(--inno-text-muted)] transition-colors hover:text-[var(--inno-text)]"
												aria-expanded={!recentSectionCollapsed}
												onClick={() => {
													setRecentSectionCollapsed((currentCollapsed) => {
														const nextCollapsed = !currentCollapsed;
														if (nextCollapsed) setRecentVisibleCount(SESSIONS_PAGE_SIZE);
														return nextCollapsed;
													});
												}}
											>
												<span className="text-sm">{t("sidebar.recent")}</span>
												<motion.span
													className="inline-flex shrink-0"
													animate={{ rotate: recentSectionCollapsed ? -90 : 0 }}
													transition={uiTransition}
												>
													<ChevronDown size={14} aria-hidden="true" />
												</motion.span>
											</button>
										) : <span>{t("sidebar.recent")}</span>}
										<IconButton
											size="xs"
											title={t("sidebar.newTemporaryChat")}
											aria-label={t("sidebar.newTemporaryChat")}
											onClick={() => newChatIn(null)}
										>
											<Plus size={13} aria-hidden="true" />
										</IconButton>
									</div>
									<Collapsible open={!recentSectionCollapsed} duration="modal">
										<div className="mt-0.5">{recentVisibleSessions.map((session) => renderSession(session))}</div>
										{recentSessions.length > recentVisibleCount ? (
											<button
												type="button"
												className="mb-1 pl-1.5 pr-3.5 py-1 text-left text-xs text-[var(--inno-text-subtle)] transition-colors hover:text-[var(--inno-text)]"
												onClick={() => setRecentVisibleCount((count) => Math.min(recentSessions.length, count + SESSIONS_PAGE_SIZE))}
											>
												{t("sidebar.showMore")}
											</button>
										) : null}
									</Collapsible>
								</section>,
								groups.some((group) => group.section === "channels") ? (
									<section key="channels" aria-label={t("sidebar.channels")}>
										<div className="inno-sidebar-section-header flex h-8 min-h-8 items-center justify-between pl-1.5 pr-0 text-sm font-medium text-[var(--inno-text-muted)]">
											<span className="text-sm">{t("sidebar.channels")}</span>
										</div>
										<div className="mt-0.5">
											{groups.filter((group) => group.section === "channels").map((group) => renderWorkspaceGroup(group, false, "mt-0"))}
										</div>
									</section>
								) : null,
								groups.some((group) => group.section === "archived") ? (
									<Fragment key="archived">
										{groups.filter((group) => group.section === "archived").map((group) => renderWorkspaceGroup(group, false, "mt-0"))}
									</Fragment>
								) : null,
							] as ReactNode[])
								.filter(Boolean)
								.map((section, index) => (
									<Fragment key={index}>
										{index > 0 ? (
											<div
												aria-hidden="true"
												className="mx-[11px] my-1.5 h-px bg-[var(--inno-border)]"
											/>
										) : null}
										{section}
									</Fragment>
								))}
							{allWorkspaceGroups.length === 0 && recentSessions.length === 0 ? (
								<div className="inno-sidebar-text px-2 py-8 text-center text-[var(--inno-text-subtle)]">
									{workspaceFiltering ? t("sidebar.noMatch") : t("sidebar.noSessions")}
								</div>
							) : null}
						</div>
						{hasOpenedFlatSessions ? (
							<div data-sidebar-list-view="sessions" hidden={sidebarListMode !== "sessions"}>
								{flatSessions.length === 0 && !groups.some((group) => group.section === "archived") ? (
									<div className="inno-sidebar-text px-2 py-8 text-center text-[var(--inno-text-subtle)]">
										{state.searchQuery || state.channelFilter ? t("sidebar.noMatch") : t("sidebar.noSessions")}
									</div>
								) : (
									<>
										<div className="mt-0.5 flex flex-col">
											{flatSessions.map((session) => renderSession(session, true))}
										</div>
										{groups.filter((group) => group.section === "archived").map((group) => renderWorkspaceGroup(group, false, "mt-2", true))}
									</>
								)}
							</div>
						) : null}
					</>
				)}
				</div>
			</div>

			{/* Footer: user menu (theme / language / settings) */}
			{!workbenchSidebar ? (
				<div className="border-t border-[var(--inno-border)] p-2">
					<SidebarUserMenu />
				</div>
			) : null}

			{configuringWorkspace ? (
				<WorkspaceConfigurationDialog
					workspace={configuringWorkspace}
					workspaces={wsState.list}
					onClose={() => setConfiguringWorkspace(null)}
					onSaved={() => setConfiguringWorkspace(null)}
				/>
			) : null}
		</>
	);

	const sidebarFiles = (
		<Suspense fallback={<div className="flex h-full items-center justify-center"><Spinner size={18} /></div>}>
			<SidebarWorkspaceBrowser variant="sidebar" dndManager={dndManager} onPreviewFile={openSidebarFile} />
		</Suspense>
	);
	const isHomePage = page === "chat" && state.isWelcome;
	const chatLongPressHint = !isHomePage ? t("nav.chatLongPressHome") : undefined;
	const returnHomeHint = !isHomePage ? t("nav.returnHome") : undefined;
	const sidebarViewOptions = [
		{
			value: "messages" as const,
			label: t("nav.chat"),
			title: chatLongPressHint,
			longPressHintTitle: returnHomeHint,
			onLongPress: isHomePage ? undefined : forceReturnHome,
			longPressLabel: isHomePage ? undefined : <Home size={14} strokeWidth={1.85} />,
		},
		{ value: "files" as const, label: t("nav.files") },
	];

	if (workbenchSidebar) {
		const desktopRail = (
			<div
				className="inno-desktop-sidebar-rail"
				onPointerLeave={() => setHoldRailExpanded(false)}
			>
				<nav ref={desktopRailRef} className="inno-desktop-sidebar-rail-nav" aria-label={t("nav.primary")}>
					<div
						className="inno-desktop-sidebar-segment"
						data-rail-active={page === "chat" ? "true" : undefined}
						data-rail-preview={chatPreviewOpen ? "true" : undefined}
						onPointerEnter={openChatPreview}
						onPointerLeave={(event) => {
							// Keep the chat/files segment expanded while the pointer moves
							// from the previewed segment to other icons within the rail,
							// so lower rail icons do not jump upward under the cursor.
							if (railExpanded && page !== "chat") {
								const nextTarget = event.relatedTarget;
								if (nextTarget instanceof Node && event.currentTarget.closest(".inno-desktop-sidebar-rail")?.contains(nextTarget)) {
									setHoldRailExpanded(true);
								}
							}
							schedulePreviewPointerClose();
						}}
						onFocusCapture={openChatPreviewForFocus}
						onBlurCapture={preview.scheduleClose}
						onDoubleClick={() => {
							if (collapsed) {
								preview.closePreview();
								if (onExpandSidebar) onExpandSidebar();
								else appStore.setSidebarCollapsed(false);
							}
						}}
					>
						<SegmentedControl<SidebarView>
							variant="rail"
							orientation="vertical"
							collapsed={!railExpanded}
							value={visibleSidebarView}
							ariaLabel={t("nav.sidebarViews")}
							onValueChange={selectSidebarView}
							onValuePreview={canPreviewChat ? previewSidebarView : undefined}
							tooltipSide="right"
							tooltipSideOffset={8}
							suppressTooltip={chatPreviewOpen}
							items={[
								{
									value: "messages",
									label: <MessageSquareText size={18} strokeWidth={1.85} />,
									longPressLabel: <Home size={18} strokeWidth={1.85} />,
									showLongPressLabel: isHomePage,
									title: isHomePage ? t("nav.chat") : t("nav.chatLongPressHome"),
									longPressHintTitle: returnHomeHint,
									ariaLabel: t("nav.chat"),
									onLongPress: isHomePage ? undefined : forceReturnHome,
								},
								{ value: "files", label: <Folder size={18} strokeWidth={1.85} />, title: t("nav.files"), ariaLabel: t("nav.files") },
							]}
						/>
					</div>
					{([
						["notebook", t("nav.notebook"), <NotebookText size={17} strokeWidth={1.85} />],
						["skills", t("nav.skills"), <WandSparkles size={17} strokeWidth={1.85} />],
						["plugins", t("nav.plugins"), <Puzzle size={17} strokeWidth={1.85} />],
						["learner", t("nav.learner"), <CircleUserRound size={17} strokeWidth={1.85} />],
						["jobs", t("nav.jobs"), <Clock size={17} strokeWidth={1.85} />],
					] as const).map(([destination, label, icon]) => (
						<Tooltip
							key={destination}
							label={label}
							side="right"
							sideOffset={8}
							open={destination === "notebook" && (canPreviewNotebook || notebookPreviewOpen) ? false : undefined}
						>
							<button
								type="button"
								className="inno-desktop-sidebar-rail-button"
								aria-label={label}
								aria-current={page === destination ? "page" : undefined}
								onPointerEnter={() => {
									prefetchPage(destination);
									if (destination === "notebook") openNotebookPreview();
									else schedulePreviewPointerClose();
								}}
								onPointerLeave={destination === "notebook" ? schedulePreviewPointerClose : undefined}
								onFocus={(event) => {
									prefetchPage(destination);
									if (destination === "notebook") openNotebookPreviewForFocus(event);
									else preview.scheduleClose();
								}}
								onBlur={destination === "notebook" ? preview.scheduleClose : undefined}
								onClick={() => navigateTo(destination)}
								onDoubleClick={destination === "notebook" ? () => {
									if (collapsed) {
										preview.closePreview();
										if (onExpandSidebar) onExpandSidebar();
										else appStore.setSidebarCollapsed(false);
									}
								} : undefined}
							>
								{icon}
							</button>
						</Tooltip>
					))}
				</nav>
				<div className="inno-desktop-sidebar-rail-account">
					<SidebarUserMenu compact />
				</div>
			</div>
		);
		const sidebarPreview = (
			<>
				<DesktopSidebarPreview
					id="session-sidebar-panel"
					panelRef={desktopPanelRef}
					label={t(visibleSidebarView === "files" ? "nav.files" : "nav.chat")}
					isPreview={chatPanelPreview}
					isImmediateDismiss={isImmediateSidebarDismiss && page !== "chat"}
					isCollapsing={isCollapsing && page === "chat"}
					isCollapseSettled={suppressSidebarFade && collapsed && page === "chat" && !isCollapsing && !chatPreviewOpen && !chatOverlayOpen}
					isExpanding={isExpanding && page === "chat"}
					visible={chatPanelVisible}
					onCollapseTransitionEnd={handleCollapseTransitionEnd}
					onExpandAnimationEnd={handleExpandAnimationEnd}
					onPointerEnter={preview.cancelClose}
					onPointerLeave={schedulePreviewPointerClose}
					onFocusLeave={preview.scheduleClose}
					resizeHandle={chatPanelVisible && !(isCollapsing && page === "chat") ? (
						<ResizeHandle
							value={layout.sidebarWidth}
							min={DESKTOP_SIDEBAR_MIN_WIDTH}
							max={maximumChatSidebarWidth}
							onValueChange={previewSidebarWidth}
							onValueCommit={commitSidebarWidth}
							onResizeStart={startSidebarResize}
							onResizeEnd={finishSidebarResize}
							aria-label={t("sidebar.resize")}
							aria-controls="session-sidebar-panel"
						/>
					) : null}
				>
					<div className="inno-sidebar-view" hidden={visibleSidebarView !== "messages"}>
						{sidebarContent}
					</div>
					{hasOpenedFiles ? (
						<div className="inno-sidebar-view" hidden={visibleSidebarView !== "files"}>
							{sidebarFiles}
						</div>
					) : null}
				</DesktopSidebarPreview>
				{hasOpenedNotebook ? (
					<DesktopSidebarPreview
						id="notebook-sidebar-panel"
						panelRef={notebookPanelRef}
						label={t("nav.notebook")}
						isPreview={notebookPanelPreview}
						isImmediateDismiss={isImmediateSidebarDismiss && page !== "notebook"}
						isCollapsing={isCollapsing && page === "notebook"}
						isCollapseSettled={suppressSidebarFade && collapsed && page === "notebook" && !isCollapsing && !notebookPreviewOpen && !notebookOverlayOpen}
						isExpanding={isExpanding && page === "notebook"}
						visible={notebookPanelVisible}
						onCollapseTransitionEnd={handleCollapseTransitionEnd}
						onExpandAnimationEnd={handleExpandAnimationEnd}
						onPointerEnter={preview.cancelClose}
						onPointerLeave={schedulePreviewPointerClose}
						onFocusLeave={preview.scheduleClose}
						resizeHandle={notebookPanelVisible && !(isCollapsing && page === "notebook") ? (
							<ResizeHandle
								value={layout.sidebarWidth}
								min={DESKTOP_SIDEBAR_MIN_WIDTH}
								max={maximumNotebookSidebarWidth}
								onValueChange={previewSidebarWidth}
								onValueCommit={commitSidebarWidth}
								onResizeStart={startSidebarResize}
								onResizeEnd={finishSidebarResize}
								aria-label={t("sidebar.resize")}
								aria-controls="notebook-sidebar-panel"
							/>
						) : null}
					>
						<div className="inno-sidebar-view">
							<Suspense fallback={<div className="flex h-full items-center justify-center"><Spinner size={18} /></div>}>
								<DesktopNotebookSidebar visible={notebookPanelVisible} onSelectPage={openNotebookPageFromSidebar} />
							</Suspense>
						</div>
					</DesktopSidebarPreview>
				) : null}
			</>
		);

		return (
			<>
				<aside
					id="session-sidebar"
					className={`inno-desktop-sidebar${collapsed ? " is-collapsed" : " is-expanded"}`}
					onPointerLeave={schedulePreviewPointerClose}
					onKeyDown={(event) => {
						if (event.key === "Escape" && !event.defaultPrevented && overlayOpen) {
							event.preventDefault();
							onDismissOverlay?.();
							return;
						}
						preview.handleKeyDown(event.nativeEvent);
					}}
				>
					{desktopRail}
					{sidebarPreview}
				</aside>
				{workbenchContent}
			</>
		);
	}

	return (
		<>
			<aside id="session-sidebar" className="inno-sidebar-scope flex h-full min-h-0 flex-col overflow-hidden border-r border-[var(--inno-border)] bg-[var(--inno-sidebar-bg)]">
				<div className="inno-sidebar-drawer-toolbar flex shrink-0 items-center justify-between gap-2 border-b border-[var(--inno-border)] px-3 py-2">
					<SegmentedControl value={sidebarView} onValueChange={selectSidebarView} ariaLabel={t("nav.sidebarViews")} items={sidebarViewOptions} />
					<div className="flex items-center gap-1">
						<IconButton size="sm" title={t("globalSearch.open")} aria-label={t("globalSearch.open")} onClick={onOpenSearch}>
							<Search size={16} />
						</IconButton>
						<IconButton size="sm" title={t("sidebar.collapse")} aria-label={t("sidebar.collapse")} onClick={() => appStore.setSidebarCollapsed(true)}>
							<PanelLeftClose size={16} />
						</IconButton>
					</div>
				</div>
				<div className="inno-sidebar-view" hidden={sidebarView !== "messages"}>{sidebarContent}</div>
				{hasOpenedFiles ? <div className="inno-sidebar-view" hidden={sidebarView !== "files"}>{sidebarFiles}</div> : null}
			</aside>
			{workbenchContent}
		</>
	);
}
