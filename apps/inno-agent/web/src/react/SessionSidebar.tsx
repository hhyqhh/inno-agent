import { isDesktopApp } from "../platform/desktop-bridge.js";
import {
	BrandLogo,
	Spinner,
	IconButton,
	DropdownMenu,
	DropdownMenuActionItem,
	DropdownMenuContent,
	DropdownMenuOptionItem,
	DropdownMenuRadioGroup,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
	SegmentedControl,
	Tooltip,
	hasOpenModalDialog,
	promptAlert,
	promptConfirm,
	useScrollEdgeFade,
	type ResizePoint,
} from "./ui/index.js";
import { lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
	Home,
	RefreshCw,
	Search,
	PanelLeftClose,
	ChevronUp,
	ChevronDown,
	Minus,
	Equal,
	SquarePen,
	NotebookText,
	WandSparkles,
	Puzzle,
	CircleUserRound,
	Clock,
} from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { useAppStore, type AppPage } from "../stores/app-store.js";
import { CHAT_ONLY_BP, DESKTOP_SIDEBAR_MIN_WIDTH, getEffectiveWorkspaceWidth, getMaximumSidebarWidth } from "../stores/app-layout.js";
import { useChatStore } from "../stores/chat-store.js";
import { filterSessions, useSessionsStore } from "../stores/sessions-store.js";
import { useSkillsStore } from "../stores/skills-store.js";
import { useWorkspacesStore } from "../stores/workspaces-store.js";
import { useWorkspaceStore } from "../stores/workspace-store.js";
import type { WorkspaceMeta } from "../api/workspaces.js";
import { triggerDownload } from "../api/workspace.js";
import { exportSessionShowcase, type SessionMeta } from "../api/sessions.js";
import { useSidebarPreview } from "./use-sidebar-preview.js";
import { DesktopWorkbench } from "./DesktopWorkbench.js";
import {
	SESSIONS_PAGE_SIZE,
	type SessionLiveStatus,
	type WsGroup,
} from "./sidebar/sidebar-prefs.js";
import { SidebarIcon } from "./sidebar/SidebarIcon.js";
import { DesktopSidebarPreview, SessionCard } from "./sidebar/SidebarItems.js";
import { applySidebarContentWidth, NavItem, SidebarUserMenu, SidebarWidthResizeHandle } from "./sidebar/SidebarChrome.js";
import { SidebarDialogs, type SidebarRenameTarget } from "./sidebar/SidebarDialogs.js";
import { SidebarRail, type SidebarView } from "./sidebar/SidebarRail.js"; import { SidebarUpdateButton } from "./sidebar/SidebarUpdateButton.js";
export type { SidebarView };
import { useSidebarGroups } from "./sidebar/useSidebarGroups.js";
import { WorkspaceGroupList } from "./sidebar/WorkspaceGroupList.js";
import {
	WELCOME_COMPOSER_SCOPE,
	useComposerDraftStore,
	composerScopeKey,
	deleteComposerRuntime,
} from "./chat/composer/composer-runtime.js";

const SidebarWorkspaceBrowser = lazy(() => import("./WorkspaceBrowser.js").then((module) => ({ default: module.WorkspaceBrowser })));
const DesktopNotebookSidebar = lazy(() => import("./notebook/NotebookSidebar.js").then((module) => ({ default: module.NotebookSidebar })));
type PreviewSource = "chat" | "notebook";

export function startNewChat(): void {
	void (async () => {
		await useSessionsStore.getState().clearSelection();
		useChatStore.getState().clear();
		useAppStore.getState().setPage("chat");
		useAppStore.getState().setRightPanelTab("preview");
		useAppStore.getState().setWorkspaceMode("collapsed");
		if (typeof window !== "undefined" && !isDesktopApp() && window.matchMedia(`(max-width: ${CHAT_ONLY_BP}px)`).matches) {
			useAppStore.getState().setSidebarCollapsed(true);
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
	onSidebarViewChange?: (view: SidebarView) => void;
	chatContent?: ReactNode;
	workspaceContent?: ReactNode;
	notebookContent?: ReactNode;
	previewOpenDelay?: number;
}

/* ── Main sidebar ── */

export const SessionSidebar = memo(function SessionSidebar({ collapsed, overlayOpen = false, onDismissOverlay, isDesktopWindow, workbenchSidebar = isDesktopWindow, onExpandSidebar, onOpenSearch, onPreviewFile, onResizingChange, onSidebarViewChange, chatContent, workspaceContent, notebookContent, previewOpenDelay }: SessionSidebarProps) {
	const { t } = useTranslation();
	const [sidebarView, setSidebarView] = useState<SidebarView>("messages");
	const updateSidebarView = useCallback((view: SidebarView) => {
		setSidebarView(view);
		onSidebarViewChange?.(view);
	}, [onSidebarViewChange]);
	const [previewView, setPreviewView] = useState<SidebarView>("messages");
	const [previewSource, setPreviewSource] = useState<PreviewSource>("chat");
	const [hasOpenedFiles, setHasOpenedFiles] = useState(false);
	const [hasOpenedNotebook, setHasOpenedNotebook] = useState(() => useAppStore.getState().page === "notebook");
	const [holdRailExpanded, setHoldRailExpanded] = useState(false);
	const [renameTarget, setRenameTarget] = useState<SidebarRenameTarget | null>(null);
	const [generatingId, setGeneratingId] = useState<string | null>(null);
	const [configuringWorkspace, setConfiguringWorkspace] = useState<WorkspaceMeta | null>(null);
	const sessionListScrollRef = useScrollEdgeFade<HTMLDivElement>();

	const state = useSessionsStore(
		useShallow((s) => ({
			sessions: s.sessions,
			currentSessionId: s.currentSessionId,
			isLoading: s.isLoading,
			openingSessionId: s.openingSessionId,
			isWelcome: s.isWelcomeView(),
			searchQuery: s.searchQuery,
		})),
	);
	const filteredSessions = useMemo(
		() => filterSessions(state.sessions, state.searchQuery),
		[state.sessions, state.searchQuery],
	);
	const chatLive = useChatStore(
		useShallow((s) => ({
			chatQueue: s.chatQueue,
			completedSessions: s.backgroundCompletedSessionIds,
			unfinishedSessions: s.backgroundUnfinishedSessionIds,
			pendingBlockedSessions: s.pendingBlockedSessionIds,
			seenUnfinishedTurns: s.seenUnfinishedTurns,
			isSending: s.isSending,
			pendingQuestionSessionId: s.pendingQuestion?.sessionId ?? null,
			pendingQuestionRestored: s.pendingQuestion?.restored === true,
			pendingPermissionSessionId: s.pendingPermission?.sessionId ?? null,
			queueBlocker: s.queueBlocker,
		})),
	);
	useEffect(() => {
		if (!chatLive.isSending && chatLive.chatQueue.length === 0 && !chatLive.queueBlocker) return;
		const tick = () => { if (!document.hidden) void useChatStore.getState().refreshQueue(); };
		const timer = setInterval(tick, 2_500);
		document.addEventListener("visibilitychange", tick);
		return () => { clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
	}, [chatLive.isSending, chatLive.chatQueue.length, chatLive.queueBlocker]);
	const wsState = { list: useWorkspacesStore((s) => s.workspaces) };
	const wsActive = useWorkspaceStore(
		useShallow((s) => ({
			activeWorkspaceId: s.activeWorkspaceId,
			activeSurface: s.activeSurface,
		})),
	);
	const layout = useAppStore(
		useShallow((s) => ({
			page: s.page,
			workspaceMode: s.workspaceMode,
		})),
	);
	const draftScopes = useComposerDraftStore((s) => s.draftScopes);
	const hasWelcomeDraft = draftScopes.has(WELCOME_COMPOSER_SCOPE);
	const { page } = layout;

	const groupState = useSidebarGroups({
		workspaces: wsState.list,
		filteredSessions,
		isLoading: state.isLoading,
		currentSessionId: state.currentSessionId,
		activeWorkspaceId: wsActive.activeWorkspaceId,
		searchQuery: state.searchQuery,
		sessionListScrollRef,
	});

	const desktopRailRef = useRef<HTMLElement>(null);
	const desktopPanelRef = useRef<HTMLElement>(null);
	const notebookPanelRef = useRef<HTMLElement>(null);
	const sidebarResizingRef = useRef(false);
	const needsSidebarWidthRestoreRef = useRef(false);
	const previousCollapsed = useRef(collapsed);
	const previousPage = useRef(page);
	const previousWorkspaceMode = useRef(layout.workspaceMode);
	const previousPreviewOpenRef = useRef(false);
	const lastPreviewOpenAtRef = useRef(0);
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
		// Keep the hover-preview owner mounted while a body-portaled modal dialog (e.g. rename) holds focus.
		return Boolean(activeMenu) || hasOpenModalDialog();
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
	const getMaximumChatSidebarWidth = useCallback(() => {
		const occupiedWorkspaceWidth = page === "chat" && (layout.workspaceMode === "half" || layout.workspaceMode === "quarter")
			? getEffectiveWorkspaceWidth(useAppStore.getState().workspaceWidth, layout.workspaceMode) : 0;
		return getMaximumSidebarWidth(typeof window === "undefined" ? 1440 : window.innerWidth, occupiedWorkspaceWidth, chatPanelPreview);
	}, [chatPanelPreview, layout.workspaceMode, page]);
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
			try { isKeyboardFocus = target.matches(":focus-visible"); } catch { isKeyboardFocus = false; }
		}
		if (!isKeyboardFocus || !canPreviewChat) return;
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
			try { isKeyboardFocus = target.matches(":focus-visible"); } catch { isKeyboardFocus = false; }
		}
		if (!isKeyboardFocus || !canPreviewNotebook) return;
		setHasOpenedNotebook(true);
		setPreviewSource("notebook");
		preview.openPreview();
	}, [canPreviewNotebook, preview.openPreview]);

	useEffect(() => {
		if (!workbenchSidebar) return;
		const handleWindowBlur = () => {
			if (!sidebarResizingRef.current && !hasOpenModalDialog()) preview.closePreview();
		};
		window.addEventListener("blur", handleWindowBlur);
		return () => window.removeEventListener("blur", handleWindowBlur);
	}, [workbenchSidebar, preview.closePreview]);

	const schedulePreviewPointerClose = useCallback(() => {
		// Moving the pointer from a narrow hover-preview sidebar onto a portaled
		// context/dropdown menu leaves the sidebar DOM; keep the preview open
		// while a menu is active so the menu and its owner stay alive.
		if (sidebarResizingRef.current || document.querySelector("[role='menu'][data-state='open']") || hasOpenModalDialog()) return;
		preview.schedulePointerClose();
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
	const previewSidebarWidth = useCallback((width: number) => { applySidebarContentWidth((desktopPanelRef.current ?? notebookPanelRef.current ?? desktopRailRef.current)?.closest<HTMLElement>(".app-layout"), width); }, []);
	const commitSidebarWidth = useCallback((width: number) => { useAppStore.getState().setSidebarWidth(width); }, []);
	const collapseSidebarFromResize = useCallback((isPreviewPanel: boolean) => {
		needsSidebarWidthRestoreRef.current = true;
		if (overlayOpen) onDismissOverlay?.(); else if (isPreviewPanel) preview.closePreview(); else useAppStore.getState().setSidebarCollapsed(true);
	}, [onDismissOverlay, overlayOpen, preview.closePreview]);
	const handleExpandAnimationEnd = useCallback(() => {
		if (expandTimerRef.current !== null) { window.clearTimeout(expandTimerRef.current); expandTimerRef.current = null; }
		setIsExpanding(false);
	}, []);
	const handleCollapseTransitionEnd = useCallback((part: "panel" | "chatTrack") => {
		if (!collapsed || !isCollapsing || !hasPinnedSidebar) return;
		const ended = { ...collapseTransitionEndsRef.current, [part]: true };
		collapseTransitionEndsRef.current = ended;
		if (ended.panel && ended.chatTrack) {
			setIsCollapsing(false);
			if (needsSidebarWidthRestoreRef.current) { needsSidebarWidthRestoreRef.current = false; previewSidebarWidth(useAppStore.getState().sidebarWidth); }
		}
	}, [collapsed, hasPinnedSidebar, isCollapsing, previewSidebarWidth]);

	useLayoutEffect(() => {
		const wasCollapsed = previousCollapsed.current;
		const wasPinnedPage = previousPage.current === "chat" || previousPage.current === "notebook";
		const samePinnedPage = wasPinnedPage && previousPage.current === page;
		const prevWorkspaceMode = previousWorkspaceMode.current;
		const enteringPinnedPage = !wasPinnedPage && hasPinnedSidebar;
		const wasPreviewOpen = previousPreviewOpenRef.current || (performance.now() - lastPreviewOpenAtRef.current < 260);
		previousCollapsed.current = collapsed;
		previousPage.current = page;
		previousWorkspaceMode.current = layout.workspaceMode;
		previousPreviewOpenRef.current = preview.previewOpen;
		if (preview.previewOpen) lastPreviewOpenAtRef.current = performance.now();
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
			if (!collapsed && wasCollapsed && samePinnedPage && workbenchSidebar && !wasPreviewOpen) {
				if (expandTimerRef.current !== null) window.clearTimeout(expandTimerRef.current);
				setIsExpanding(true);
				expandTimerRef.current = window.setTimeout(() => {
					expandTimerRef.current = null;
					setIsExpanding(false);
				}, 260);
			} else if (collapsed || !hasPinnedSidebar || wasPreviewOpen) {
				if (expandTimerRef.current !== null) {
					window.clearTimeout(expandTimerRef.current);
					expandTimerRef.current = null;
				}
				setIsExpanding(false);
			}
			if (!collapsed || !hasPinnedSidebar) setSuppressSidebarFade(false);
			if (needsSidebarWidthRestoreRef.current) { needsSidebarWidthRestoreRef.current = false; previewSidebarWidth(useAppStore.getState().sidebarWidth); }
		}
	}, [collapsed, hasPinnedSidebar, layout.workspaceMode, page, preview.previewOpen, previewSidebarWidth, workbenchSidebar]);

	useEffect(() => {
		if (preview.previewOpen) setSuppressSidebarFade(false);
	}, [preview.previewOpen]);

	useEffect(() => () => {
		if (immediateDismissFrameRef.current !== null) window.cancelAnimationFrame(immediateDismissFrameRef.current);
		if (sidebarGridTimerRef.current !== null) window.clearTimeout(sidebarGridTimerRef.current);
		if (expandTimerRef.current !== null) window.clearTimeout(expandTimerRef.current);
	}, []);

	const navigateTo = useCallback((destination: AppPage) => {
		if (workbenchSidebar && destination !== "chat" && railExpanded) {
			setHoldRailExpanded(true);
		} else {
			setHoldRailExpanded(false);
		}
		if (destination !== "chat") preview.closePreview();
		if (destination !== page) onDismissOverlay?.();
		// Clicking the Skills nav icon always returns to the Skills Warehouse root
		// rather than sticking on a previously opened file-tree source view.
		if (destination === "skills") {
			if (useSkillsStore.getState().selectedSkill !== null) useSkillsStore.getState().deselectSkill();
			useSkillsStore.getState().clearSkillPreview();
		}
		useAppStore.getState().setPage(destination);
		if (!workbenchSidebar) useAppStore.getState().setSidebarCollapsed(true);
	}, [workbenchSidebar, preview.closePreview, railExpanded, page, onDismissOverlay]);
	const selectSidebarView = useCallback((view: SidebarView) => {
		updateSidebarView(view);
		setPreviewView(view);
		setPreviewSource("chat");
		if (view === "files") setHasOpenedFiles(true);
		if (!workbenchSidebar) return;
		if (!collapsed || !isDesktopWindow) preview.closePreview();
		navigateTo("chat");
		if (!isDesktopWindow && collapsed) onExpandSidebar?.();
	}, [collapsed, isDesktopWindow, workbenchSidebar, navigateTo, onExpandSidebar, preview.closePreview, updateSidebarView]);
	const forceReturnHome = useCallback(() => {
		updateSidebarView("messages");
		setPreviewView("messages");
		setPreviewSource("chat");
		preview.closePreview();
		onDismissOverlay?.();
		startNewChat();
	}, [onDismissOverlay, preview.closePreview, updateSidebarView]);
	const previewSidebarView = useCallback((view: SidebarView) => {
		setPreviewView(view);
		setPreviewSource("chat");
		if (view === "files") setHasOpenedFiles(true);
	}, []);
	const openNotebookPageFromSidebar = useCallback(() => {
		if (page !== "notebook") {
			preview.closePreview();
			useAppStore.getState().setPage("notebook");
		} else if (collapsed) {
			preview.closePreview();
		}
		onDismissOverlay?.();
	}, [collapsed, onDismissOverlay, page, preview.closePreview]);
	const openSidebarFile = useCallback((minimumWidth: number) => {
		updateSidebarView("files");
		navigateTo("chat");
		onDismissOverlay?.();
		return onPreviewFile(minimumWidth);
	}, [navigateTo, onDismissOverlay, onPreviewFile, updateSidebarView]);

	const newChatIn = useCallback((workspaceId: string | null) => {
		useAppStore.getState().setPage("chat");
		useSessionsStore.getState().beginNewSessionIn(workspaceId);
		const previewWorkspaceId = workspaceId ?? useWorkspacesStore.getState().workspaces.find((workspace) => workspace.isTemp)?.id ?? null;
		void useWorkspaceStore.getState().setActiveWorkspace(previewWorkspaceId);
		if (!workbenchSidebar) useAppStore.getState().setSidebarCollapsed(true);
		onDismissOverlay?.();
	}, [onDismissOverlay, workbenchSidebar]);

	const openSession = useCallback((session: SessionMeta) => {
		useAppStore.getState().setPage("chat");
		if (!workbenchSidebar) useAppStore.getState().setSidebarCollapsed(true);
		if ((!isDesktopWindow || overlayOpen) && useAppStore.getState().workspaceMode === "full") {
			useWorkspaceStore.getState().setActiveSurface("conversation");
		}
		onDismissOverlay?.();
		void useSessionsStore.getState().openSession(session.id);
	}, [isDesktopWindow, onDismissOverlay, overlayOpen, workbenchSidebar]);

	const startSessionRename = useCallback((session: SessionMeta) => {
		setRenameTarget({ kind: "session", id: session.id, name: session.name });
	}, []);
	const startWorkspaceRename = useCallback((group: WsGroup) => {
		setRenameTarget({ kind: "workspace", id: group.id, name: group.name });
	}, []);
	const closeRename = useCallback(() => setRenameTarget(null), []);
	const generateName = useCallback((session: SessionMeta) => {
		setGeneratingId(session.id);
		void useSessionsStore.getState().generateSessionName(session.id).finally(() => setGeneratingId(null));
	}, []);
	const handleArchive = useCallback((session: SessionMeta) => {
		if (session.archived) void useSessionsStore.getState().unarchiveSession(session.id);
		else void useSessionsStore.getState().archiveSession(session.id);
	}, []);
	const handleExport = useCallback((session: SessionMeta) => {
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
			groupState.unpinSession(session.id);
			void useSessionsStore.getState().deleteSession(session.id).then(() => {
				deleteComposerRuntime(composerScopeKey(false, session.id));
			});
		})();
	}, [groupState.unpinSession, t]);

	const handleDeleteWorkspace = useCallback((group: WsGroup) => {
		const wsMeta = useWorkspacesStore.getState().getById(group.id);
		const baseDetail = group.sessions.length > 0
			? t("sidebar.deleteWsWithSessions", { count: group.sessions.length })
			: t("sidebar.deleteWsEmpty");
		const detail = wsMeta?.externalPath
			? `${baseDetail}\n${t("workspace.deleteExternalNote")}`
			: baseDetail;
		void (async () => {
			const confirmed = await promptConfirm({
				message: t("sidebar.confirmDeleteWorkspace", { name: group.name, detail }),
				confirmLabel: t("common.delete", "删除"),
				danger: true,
			});
			if (!confirmed) return;
			if (groupState.pinnedWorkspaceIds.includes(group.id)) groupState.togglePinnedWorkspace(group.id);
			await useWorkspacesStore.getState().remove(group.id);
			await Promise.all([useWorkspacesStore.getState().load(), useSessionsStore.getState().refresh()]);
		})();
	}, [groupState.pinnedWorkspaceIds, groupState.togglePinnedWorkspace, t]);

	const queueBySessionId = useMemo(() => {
		const map = new Map<string, { item: (typeof chatLive.chatQueue)[number]; queuedRank: number }>();
		let rank = 0;
		for (const item of chatLive.chatQueue) {
			const queuedRank = item.status === "queued" ? ++rank : 0;
			if (!map.has(item.sessionId)) map.set(item.sessionId, { item, queuedRank });
		}
		return map;
	}, [chatLive.chatQueue]);

	const renderSession = (session: SessionMeta, showWorkspaceBadge = false) => {
		const queueEntry = queueBySessionId.get(session.id);
		const queueItem = queueEntry?.item;
		const queuedRank = queueEntry?.queuedRank ?? 0;
		const isCurrent = state.currentSessionId === session.id;
		const isOpening = state.openingSessionId === session.id;
		const isCompleted = !isCurrent && chatLive.completedSessions.has(session.id);
		const durableUnfinished = session.lastUnfinishedTurn;
		const isUnfinished = !isCurrent && !isCompleted && (
			chatLive.unfinishedSessions.has(session.id)
			|| Boolean(durableUnfinished && chatLive.seenUnfinishedTurns.get(session.id) !== durableUnfinished.turnId)
		);
		let liveStatus: SessionLiveStatus | undefined;
		let waitingRestored = false;
		const hasLiveWaitingAnswer = Boolean(
			queueItem?.questionPending
			|| (isCurrent && chatLive.pendingPermissionSessionId === session.id)
			|| (isCurrent && chatLive.pendingQuestionSessionId === session.id && !chatLive.pendingQuestionRestored),
		);
		if (hasLiveWaitingAnswer) {
			liveStatus = "waiting_answer";
		} else if (
			(isCurrent && chatLive.pendingQuestionSessionId === session.id && chatLive.pendingQuestionRestored)
			|| ((!isCurrent || isOpening) && session.hasPendingQuestion && !isCompleted)
		) {
			// Without a live server turn (queueItem.questionPending) or active
			// card, this pending question was restored after restarting the app.
			// Keep showing the restored badge while opening so detach() clearing
			// pendingQuestion before restorePendingQuestion() runs doesn't flash it.
			liveStatus = "waiting_answer";
			waitingRestored = true;
		} else if (queueItem?.status === "running") {
			liveStatus = "running";
		} else if (queueItem?.status === "queued") {
			liveStatus = "queued";
		} else if (isCurrent && chatLive.isSending) {
			liveStatus = "running";
		} else if (chatLive.pendingBlockedSessions?.has(session.id) || (typeof useChatStore.getState().hasPendingBlockedSend === "function" && useChatStore.getState().hasPendingBlockedSend(session.id))) {
			liveStatus = "pending_takeover";
		} else if (isCompleted) {
			liveStatus = "completed";
		} else if (isUnfinished) {
			liveStatus = "incomplete";
		} else if (draftScopes.has(composerScopeKey(false, session.id))) {
			liveStatus = "draft";
		}
		return (
			<SessionCard
				key={session.id}
				session={session}
				active={isCurrent}
				opening={state.openingSessionId === session.id}
				liveStatus={liveStatus}
				waitingRestored={waitingRestored || undefined}
				rowMode={groupState.rowMode}
				queueIndex={queuedRank > 0 ? queuedRank : undefined}
				pinned={groupState.pinnedSessionIds.has(session.id)}
				workspaceBadge={groupState.sessionWorkspaceBadges.get(session.id)}
				showWorkspaceBadge={showWorkspaceBadge}
				generating={generatingId === session.id}
				onOpen={openSession}
				onRename={startSessionRename}
				onGenerate={generateName}
				onArchive={handleArchive}
				onTogglePin={groupState.togglePinnedSession}
				onDelete={handleDelete}
				onExport={handleExport}
				onExportShowcase={handleExportShowcase}
			/>
		);
	};

	const viewModeToggleLabel = t(groupState.sidebarListMode === "workspaces" ? "sidebar.switchToSessions" : "sidebar.switchToWorkspaces");
	const viewModeToggleControl = (
		<IconButton
			size="xs"
			aria-label={viewModeToggleLabel}
			title={viewModeToggleLabel}
			onClick={() => groupState.changeSidebarListMode(groupState.sidebarListMode === "workspaces" ? "sessions" : "workspaces")}
		>
			<SidebarIcon name={groupState.sidebarListMode === "workspaces" ? "messages" : "workspaces"} />
		</IconButton>
	);

	const sidebarDndVisible = !workbenchSidebar || chatPanelVisible;
	const compactNewChatSectionSpacing = workbenchSidebar;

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
				className="inno-desktop-chat-history box-border min-w-0 min-h-0 overflow-hidden bg-inno-sidebar"
				aria-label={t(page === "notebook" ? "nav.notebook" : "nav.chat")}
				aria-hidden="true"
				inert
			/>
			{chatContent ? (
				<DesktopWorkbench
					mode={layout.workspaceMode}
					conversationActive={wsActive.activeSurface === "conversation" && Boolean(state.currentSessionId) && !state.isWelcome}
					chatContent={chatContent}
					workspaceContent={workspaceContent}
				/>
			) : (
				<main className="inno-desktop-notebook-content col-start-2 flex flex-col min-w-0 min-h-0 overflow-hidden bg-inno-chat">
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

	const sidebarContent = (
		<>
			<div className={`inno-sidebar-header pl-4 pr-3 pt-2.5 ${compactNewChatSectionSpacing ? "pb-1" : "pb-2.5"}`}>
				<div className="flex items-center justify-between gap-2">
					<div className="flex items-center gap-2 min-w-0">
						{!workbenchSidebar ? <BrandLogo className="h-7 w-7 rounded-lg" /> : null}
						<div className="min-w-0">
							<h1 className="inno-sidebar-app-title truncate text-[length:calc(var(--inno-ui-font-size)+2px)] font-semibold leading-[22px] tracking-[-0.025em] text-[var(--inno-text)] [html[data-ui-scale=compact]_&]:leading-[20px]">
								Inno Agent
							</h1>
						</div>
					</div>
					<div className="flex items-center gap-1">
						{workbenchSidebar ? (
							<IconButton size="xs" title={t("globalSearch.open")} aria-label={t("globalSearch.open")} onClick={onOpenSearch}>
								<SidebarIcon name="search" />
							</IconButton>
						) : null}
						{viewModeToggleControl}
						<DropdownMenu>
							<DropdownMenuTrigger asChild>
								<IconButton size="xs" title={t("sidebar.actions")} aria-label={t("sidebar.actions")}>
									<SidebarIcon name="more" />
								</IconButton>
							</DropdownMenuTrigger>
							<DropdownMenuContent align="end">
								<DropdownMenuActionItem
									icon={<RefreshCw size={14} />}
									label={t("common.refresh")}
									onSelect={() => void useSessionsStore.getState().load()}
								/>
								<DropdownMenuActionItem
									icon={groupState.hasExpandedConversations ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
									label={t(groupState.hasExpandedConversations ? "sidebar.collapseAllConversations" : "sidebar.expandAllConversations")}
									disabled={groupState.sidebarListMode !== "workspaces" || groupState.isCustomSorting}
									onSelect={groupState.toggleAllConversations}
								/>
								<DropdownMenuSeparator />
								<DropdownMenuRadioGroup value={groupState.rowMode} onValueChange={groupState.changeRowMode}>
									<DropdownMenuOptionItem icon={<Minus size={14} />} value="single" label={t("sidebar.singleLine")} />
									<DropdownMenuOptionItem icon={<Equal size={14} />} value="double" label={t("sidebar.doubleLine")} />
								</DropdownMenuRadioGroup>
							</DropdownMenuContent>
						</DropdownMenu>
					</div>
				</div>
			</div>

			<nav className={`space-y-0.5 pl-2 pr-3 ${compactNewChatSectionSpacing ? "pt-1 pb-1" : "py-1.5"}`}>
				{/* Keep the new-chat row flat on press instead of inheriting Button's active scale bounce. */}
				<NavItem
					icon={<SquarePen size={16} strokeWidth={1.65} />}
					label={t("nav.newChat")}
					active={false}
					className="inno-sidebar-new-chat-button text-[var(--inno-sidebar-title-active)] enabled:hover:text-[var(--inno-sidebar-title-active)] [&>span:first-child]:text-current active:enabled:scale-100"
					trailing={hasWelcomeDraft ? (
						<Tooltip label={t("sidebar.statusDraft")} side="right">
							<span className="inno-sidebar-draft-badge ml-auto inline-flex h-4 w-4 flex-none items-center justify-center text-[var(--inno-session-draft)]" data-live="draft">
								<SidebarIcon name="draft" size={14} />
								<span className="sr-only">{t("sidebar.statusDraft")}</span>
							</span>
						</Tooltip>
					) : undefined}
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

			<div
				ref={sessionListScrollRef}
				className="min-h-0 flex-1 overflow-y-auto pt-1 pl-2 pr-1.5 pb-[var(--inno-scroll-bottom-fade-size)] sidebar-scroll inno-scroll-edge-fade [--inno-scroll-fade-top-size:16px]"
			>
				<WorkspaceGroupList
					page={page}
					isLoading={state.isLoading}
					sidebarListMode={groupState.sidebarListMode}
					rowMode={groupState.rowMode}
					hasOpenedFlatSessions={groupState.hasOpenedFlatSessions}
					sidebarDndVisible={sidebarDndVisible}
					workspaceFiltering={groupState.workspaceFiltering}
					workspaces={wsState.list}
					pinnedGroups={groupState.pinnedGroups}
					groups={groupState.groups}
					allWorkspaceGroups={groupState.allWorkspaceGroups}
					recentSessions={groupState.recentSessions}
					recentVisibleSessions={groupState.recentVisibleSessions}
					recentVisibleCount={groupState.recentVisibleCount}
					flatSessions={groupState.flatSessions}
					flatCollapsed={groupState.flatCollapsed}
					onToggleFlat={() => groupState.setFlatCollapsed((value) => !value)}
					flatSortByName={groupState.flatSortByName}
					onFlatSortChange={groupState.setFlatSortByName}
					scrollContainerRef={sessionListScrollRef}
					collapsedGroups={groupState.collapsedGroups}
					visibleSessionCounts={groupState.visibleSessionCounts}
					pinnedSectionCollapsed={groupState.pinnedSectionCollapsed}
					projectSectionCollapsed={groupState.projectSectionCollapsed}
					recentSectionCollapsed={groupState.recentSectionCollapsed}
					workspaceSort={groupState.workspaceSort}
					sortMenuOpen={groupState.sortMenuOpen}
					isCustomSorting={groupState.isCustomSorting}
					isDraggingPinned={groupState.isDraggingPinned}
					customOrderDraft={groupState.customOrderDraft}
					pinnedWorkspaceIds={groupState.pinnedWorkspaceIds}
					renderSession={renderSession}
					onToggleGroup={groupState.toggleGroup}
					onNewChatIn={newChatIn}
					onTogglePinnedWorkspace={groupState.togglePinnedWorkspace}
					onRenameWorkspace={startWorkspaceRename}
					onConfigureWorkspace={setConfiguringWorkspace}
					onDeleteWorkspace={handleDeleteWorkspace}
					onMovePinnedWorkspace={groupState.movePinnedWorkspace}
					onMoveCustomWorkspace={groupState.moveCustomWorkspace}
					onBeginPinnedWorkspaceDrag={groupState.beginPinnedWorkspaceDrag}
					onFinishWorkspaceGroupDrag={groupState.finishWorkspaceGroupDrag}
					onShowMoreGroupSessions={(groupId, nextCount) => groupState.setVisibleSessionCounts((current) => ({ ...current, [groupId]: nextCount }))}
					onTogglePinnedSection={() => groupState.setPinnedSectionCollapsed((value) => !value)}
					onToggleProjectSection={() => groupState.setProjectSectionCollapsed((value) => !value)}
					onToggleRecentSection={() => {
						groupState.setRecentSectionCollapsed((currentCollapsed) => {
							const nextCollapsed = !currentCollapsed;
							if (nextCollapsed) groupState.setRecentVisibleCount(SESSIONS_PAGE_SIZE);
							return nextCollapsed;
						});
					}}
					onShowMoreRecent={() => groupState.setRecentVisibleCount((count) => Math.min(groupState.recentSessions.length, count + SESSIONS_PAGE_SIZE))}
					onSortMenuOpenChange={groupState.setSortMenuOpen}
					onChooseWorkspaceSort={groupState.chooseWorkspaceSort}
					onBeginCustomSort={groupState.beginCustomSort}
					onFinishCustomSort={groupState.finishCustomSort}
					onCancelCustomSort={groupState.cancelCustomSort}
				/>
			</div>

			{!workbenchSidebar ? (
				<div className="flex flex-col gap-1.5 border-t border-[var(--inno-border)] p-2"><SidebarUpdateButton /><SidebarUserMenu /></div>
			) : null}

			<SidebarDialogs
				configuringWorkspace={configuringWorkspace}
				workspaces={wsState.list}
				onCloseConfigure={() => setConfiguringWorkspace(null)}
				renameTarget={renameTarget}
				onCloseRename={closeRename}
			/>
		</>
	);

	const sidebarFiles = (
		<Suspense fallback={<div className="flex h-full items-center justify-center"><Spinner size={18} /></div>}>
			<SidebarWorkspaceBrowser variant="sidebar" onPreviewFile={openSidebarFile} />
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
						<SidebarWidthResizeHandle
							min={DESKTOP_SIDEBAR_MIN_WIDTH}
							max={getMaximumChatSidebarWidth}
							onValueChange={previewSidebarWidth}
							onValueCommit={commitSidebarWidth}
							onCollapse={() => collapseSidebarFromResize(chatPanelPreview)}
							onResizeStart={startSidebarResize}
							onResizeEnd={finishSidebarResize}
							aria-label={t("sidebar.resize")}
							aria-controls="session-sidebar-panel"
						/>
					) : null}
				>
					<div className="inno-sidebar-view inno-session-view flex w-full h-full min-h-0 flex-col overflow-hidden [animation:inno-sidebar-view-in_var(--inno-dur-ui)_var(--inno-ease-out)] [&[hidden]]:hidden text-inno-text" data-sidebar-row-mode={groupState.rowMode} hidden={visibleSidebarView !== "messages"}>
						{sidebarContent}
					</div>
					{hasOpenedFiles ? (
						<div className="inno-sidebar-view flex w-full h-full min-h-0 flex-col overflow-hidden [animation:inno-sidebar-view-in_var(--inno-dur-ui)_var(--inno-ease-out)] [&[hidden]]:hidden" hidden={visibleSidebarView !== "files"}>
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
							<SidebarWidthResizeHandle
								min={DESKTOP_SIDEBAR_MIN_WIDTH}
								max={maximumNotebookSidebarWidth}
								onValueChange={previewSidebarWidth}
								onValueCommit={commitSidebarWidth}
								onCollapse={() => collapseSidebarFromResize(notebookPanelPreview)}
								onResizeStart={startSidebarResize}
								onResizeEnd={finishSidebarResize}
								aria-label={t("sidebar.resize")}
								aria-controls="notebook-sidebar-panel"
							/>
						) : null}
					>
						<div className="inno-sidebar-view flex w-full h-full min-h-0 flex-col overflow-hidden [animation:inno-sidebar-view-in_var(--inno-dur-ui)_var(--inno-ease-out)] [&[hidden]]:hidden">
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
					className={`inno-desktop-sidebar select-none [&_input]:select-text [&_textarea]:select-text [&_[contenteditable=true]]:select-text${collapsed ? " is-collapsed" : " is-expanded"}`}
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
					<SidebarRail
						railRef={desktopRailRef}
						page={page}
						collapsed={collapsed}
						isHomePage={isHomePage}
						hasWelcomeDraft={hasWelcomeDraft}
						railExpanded={railExpanded}
						visibleSidebarView={visibleSidebarView}
						chatPreviewOpen={chatPreviewOpen}
						canPreviewChat={canPreviewChat}
						canPreviewNotebook={canPreviewNotebook}
						notebookPreviewOpen={notebookPreviewOpen}
						returnHomeHint={returnHomeHint}
						onHoldRailExpandedChange={setHoldRailExpanded}
						onSelectSidebarView={selectSidebarView}
						onPreviewSidebarView={previewSidebarView}
						onForceReturnHome={forceReturnHome}
						onOpenChatPreview={openChatPreview}
						onOpenChatPreviewForFocus={openChatPreviewForFocus}
						onOpenNotebookPreview={openNotebookPreview}
						onOpenNotebookPreviewForFocus={openNotebookPreviewForFocus}
						onSchedulePreviewPointerClose={schedulePreviewPointerClose}
						onSchedulePreviewClose={preview.scheduleClose}
						onClosePreview={preview.closePreview}
						onExpandSidebar={onExpandSidebar}
						onNavigateTo={navigateTo}
					/>
					{sidebarPreview}
				</aside>
				{workbenchContent}
			</>
		);
	}

	return (
		<>
			<aside id="session-sidebar" className="inno-sidebar-scope flex h-full min-h-0 flex-col overflow-hidden border-r border-[var(--inno-border)] bg-[var(--inno-sidebar-bg)] select-none [&_input]:select-text [&_textarea]:select-text [&_[contenteditable=true]]:select-text">
				<div className="inno-sidebar-drawer-toolbar flex shrink-0 items-center justify-between gap-2 border-b border-[var(--inno-border)] px-3 py-2">
					<SegmentedControl value={sidebarView} onValueChange={selectSidebarView} ariaLabel={t("nav.sidebarViews")} items={sidebarViewOptions} />
					<div className="flex items-center gap-1">
						<IconButton size="sm" title={t("globalSearch.open")} aria-label={t("globalSearch.open")} onClick={onOpenSearch}>
							<Search size={16} />
						</IconButton>
						<IconButton size="sm" title={t("sidebar.collapse")} aria-label={t("sidebar.collapse")} onClick={() => useAppStore.getState().setSidebarCollapsed(true)}>
							<PanelLeftClose size={16} />
						</IconButton>
					</div>
				</div>
				<div className="inno-sidebar-view inno-session-view flex w-full h-full min-h-0 flex-col overflow-hidden [animation:inno-sidebar-view-in_var(--inno-dur-ui)_var(--inno-ease-out)] [&[hidden]]:hidden bg-inno-sidebar text-inno-text" data-sidebar-row-mode={groupState.rowMode} hidden={sidebarView !== "messages"}>{sidebarContent}</div>
				{hasOpenedFiles ? <div className="inno-sidebar-view flex w-full h-full min-h-0 flex-col overflow-hidden [animation:inno-sidebar-view-in_var(--inno-dur-ui)_var(--inno-ease-out)] [&[hidden]]:hidden" hidden={sidebarView !== "files"}>{sidebarFiles}</div> : null}
			</aside>
			{workbenchContent}
		</>
	);
});
