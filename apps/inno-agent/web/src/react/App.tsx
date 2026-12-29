import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Terminal as TerminalIcon } from "lucide-react";
import { LayoutGroup } from "motion/react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { getDesktopBridge, isDesktopApp } from "../platform/desktop-bridge.js";
import { pageFromSearch, useAppStore, type AppPage, type WorkspaceMode } from "../stores/app-store.js";
import { useSettingsStore } from "../stores/settings-store.js";
import { useThemeStore } from "../stores/theme-store.js";
import { DesktopWindowResizeHandles } from "./DesktopWindowResizeHandles.js";
import { DesktopCloseConfirmModal } from "./DesktopCloseConfirmModal.js";
import { useSessionsStore } from "../stores/sessions-store.js";
import { useWorkspacesStore } from "../stores/workspaces-store.js";
import { useChatStore } from "../stores/chat-store.js";
import { useTerminalStore } from "../stores/terminal-store.js";
import { useWorkspaceStore } from "../stores/workspace-store.js";
import { ensureWorkspaceOpenSurface, reconcileWorkspaceAfterTabRemoved } from "../stores/workspace-surface.js";
import { useNotebookStore } from "../stores/notebook-store.js";
import type { SearchResult } from "../../../src/shared/search.js";
import { ChatCenter } from "./ChatCenter.js";
import { ScheduledRunBanner } from "./chat/ScheduledRunBanner.js";
import type { ConversationSearchTarget } from "./chat/chat-scroll.js";
import { SessionSidebar, startNewChat, type SidebarView } from "./SessionSidebar.js";
import { formatSidebarContentWidth, subscribeSidebarContentWidth } from "./sidebar/SidebarChrome.js";
import { WorkspacePanel } from "./WorkspacePanel.js";
import { WorkspacePreviewTabs } from "./WorkspacePreviewTabs.js";
import { DesktopWindowChrome } from "./DesktopWindowChrome.js";
import { WindowsTitleBar } from "./WindowsTitleBar.js";
import { FeaturePage, PageSkeleton } from "./FeaturePage.js";
import { scheduleIdlePagePreload } from "./page-prefetch.js";
import { NoticeHost, PromptHost, pushNotice, Tooltip } from "./ui/index.js";
import {
	CHAT_ONLY_BP,
	CHAT_BASELINE_WIDTH,
	DESKTOP_SIDEBAR_RAIL_WIDTH,
	DESKTOP_SPLIT_BORDER_WIDTH,
	canPinDesktopSidebar,
	fitPanelLayout,
	getMaximumSidebarWidth,
	hasWorkbenchSidebar,
	getEffectiveWorkspaceWidth,
	getSidebarLayoutWidth,
	WORKSPACE_DEFAULT_WIDTH,
	WORKSPACE_MIN_WIDTH,
} from "../stores/app-layout.js";
import { ensureWindowForPanel, isProgrammaticWindowExpanding, type WindowExpansionSide } from "../stores/window-expansion.js";
import {
	getNavigationAvailability,
	initializeNavigationHistory,
	NAVIGATION_HISTORY_CHANGE_EVENT,
	type NavigationAvailability,
} from "../stores/navigation-history.js";

const SettingsOverlay = lazy(() => import("./settings/SettingsOverlay.js").then((module) => ({ default: module.SettingsOverlay })));
const Notebook = lazy(() => import("./Notebook.js").then((module) => ({ default: module.Notebook })));
const SearchPanel = lazy(() => import("./SearchPanel.js").then((module) => ({ default: module.SearchPanel })));

let initializationPromise: Promise<void> | null = null;

function initializeApp(): Promise<void> {
	if (initializationPromise) return initializationPromise;
	initializationPromise = (async () => {
		await Promise.all([useSessionsStore.getState().load(), useWorkspacesStore.getState().load()]);
		const requestedSession = new URL(window.location.href).searchParams.get("session");
		if (requestedSession) await useSessionsStore.getState().openSession(requestedSession, { historyMode: "none" });
	})();
	return initializationPromise;
}

// Self-subscribing terminal toggle so terminal/surface updates do not re-render MainApp.
const DesktopTerminalControl = memo(function DesktopTerminalControl() {
	const { t } = useTranslation();
	const terminalUi = useTerminalStore(useShallow((s) => ({ drawerOpen: s.drawerOpen, dockedCount: s.dockedTabs.length })));
	const surface = useWorkspaceStore((s) => s.activeSurface);
	const workspaceOpen = useAppStore((s) => s.workspaceMode !== "collapsed");
	const open = terminalUi.drawerOpen || (workspaceOpen && surface === "terminal" && terminalUi.dockedCount > 0);
	const label = t(open ? "terminal.collapse" : "terminal.expand");
	const onToggle = () => {
		const terminal = useTerminalStore.getState();
		if (useAppStore.getState().workspaceMode === "collapsed") {
			if (terminal.drawerOpen) terminal.setOpen(false);
			else terminal.openInDrawer();
		} else {
			terminal.openInWorkspace();
			useWorkspaceStore.getState().setActiveSurface("terminal");
		}
	};
	return (
		<Tooltip label={label} side="bottom">
			<button type="button" className={`inno-window-chrome-button inno-window-chrome-terminal-button ${open ? "is-active" : ""}`} aria-label={label ?? ""} aria-pressed={open} onClick={onToggle}>
				<TerminalIcon size={15} strokeWidth={1.8} />
			</button>
		</Tooltip>
	);
});

function MainApp() {
	const { t } = useTranslation();
	const isDesktopWindow = isDesktopApp();
	const [startupRevealed, setStartupRevealed] = useState(() => !(
		document.documentElement.dataset.innoElectronOverlay === "1"
		&& typeof getDesktopBridge()?.onStartupReveal === "function"
	));
	const [workbenchLayout, setWorkbenchLayout] = useState(() => hasWorkbenchSidebar(window.innerWidth, isDesktopWindow));
	const isWindowsDesktop = isDesktopWindow && /Win/i.test(window.navigator.platform);
	const [isMacFullScreen, setIsMacFullScreen] = useState(false);
	const [workspaceResizing, setWorkspaceResizing] = useState(false);
	const [sidebarResizing, setSidebarResizing] = useState(false);
	useEffect(() => {
		const desktop = getDesktopBridge();
		if (!desktop?.isFullScreen || !desktop.onFullScreenChange || !/Mac/i.test(window.navigator.platform)) return;
		let active = true;
		const unsubscribe = desktop.onFullScreenChange(setIsMacFullScreen);
		void desktop.isFullScreen().then((isFullScreen) => {
			if (active) setIsMacFullScreen(isFullScreen);
		});
		return () => {
			active = false;
			unsubscribe();
		};
	}, []);
	const [desktopHeaderHost, setDesktopHeaderHost] = useState<HTMLDivElement | null>(null);
	const setDesktopHeaderHostRef = useCallback((host: HTMLDivElement | null) => {
		setDesktopHeaderHost((current) => current === host ? current : host);
	}, []);
	const [searchOpen, setSearchOpen] = useState(false);
	const [navigation, setNavigation] = useState<NavigationAvailability>({ canGoBack: false, canGoForward: false });
	const showWorkspaceNarrowHint = useCallback(() => {
		pushNotice({
			id: "workspace-narrow-hint",
			scope: "window",
			tone: "warning",
			title: t("workspace.windowTooNarrow"),
			duration: 2800,
		});
	}, [t]);
	const app = useAppStore(useShallow((s) => ({
		page: s.page, settingsOpen: s.settingsOpen, sidebarCollapsed: s.sidebarCollapsed, workspaceMode: s.workspaceMode,
	})));
	const appLayoutRef = useRef<HTMLDivElement | null>(null);
	useEffect(() => {
		let prevWidth = useAppStore.getState().workspaceWidth;
		const unsubWorkspace = useAppStore.subscribe((state) => {
			if (state.workspaceWidth === prevWidth) return;
			prevWidth = state.workspaceWidth;
			appLayoutRef.current?.style.setProperty("--inno-workspace-width", `${prevWidth}px`);
		});
		const unsubSidebar = subscribeSidebarContentWidth(() => appLayoutRef.current);
		return () => { unsubWorkspace(); unsubSidebar(); };
	}, []);
	const narrowWindowPanelMode = useSettingsStore(
		(s) => s.settings?.ui?.narrowWindowPanelMode ?? "expand",
	);
	const isDirectNarrowMode = isDesktopWindow && narrowWindowPanelMode === "direct";
	const [sidebarOverlayOpen, setSidebarOverlayOpen] = useState(false);
	const [sidebarView, setSidebarView] = useState<SidebarView>("messages");
	const currentSessionId = useSessionsStore((s) => s.currentSessionId);
	const [searchTarget, setSearchTarget] = useState<ConversationSearchTarget | null>(null);
	const searchRequestIdRef = useRef(0);
	const clearSearchTarget = useCallback((target: ConversationSearchTarget) => {
		setSearchTarget((pending) => pending === target ? null : pending);
	}, []);
	useEffect(() => {
		if (searchTarget && (currentSessionId !== searchTarget.sessionId || app.page !== "chat")) {
			clearSearchTarget(searchTarget);
		}
	}, [app.page, clearSearchTarget, currentSessionId, searchTarget]);
	const hasOpenConversation = useSessionsStore((s) => Boolean(s.currentSessionId) && !s.isWelcomeView());
	useEffect(() => {
		const workspaceMode = useAppStore.getState().workspaceMode;
		if (workspaceMode === "collapsed") return;
		if (workspaceMode === "full" && useWorkspaceStore.getState().activeSurface === "conversation" && hasOpenConversation) return;
		reconcileWorkspaceAfterTabRemoved(hasOpenConversation ? currentSessionId : null);
	}, [currentSessionId, hasOpenConversation]);
	// Surface the chrome new-chat action whenever the messages sidebar (which hosts
	// its own new-chat row) is not visible — both when collapsed and on the files tab.
	const showNewChatControl = workbenchLayout && app.page === "chat" && currentSessionId !== null && ((app.sidebarCollapsed && !sidebarOverlayOpen) || sidebarView === "files");
	const desktopTerminalControl = useMemo(
		() => (workbenchLayout && app.page === "chat" ? <DesktopTerminalControl /> : undefined),
		[workbenchLayout, app.page],
	);
	const dismissSidebarOverlay = useCallback(() => setSidebarOverlayOpen(false), []);
	const navigateBack = useCallback(() => window.history.back(), []);
	const navigateForward = useCallback(() => window.history.forward(), []);
	useEffect(() => {
		let cancelled = false;
		let notified = false;
		let frameId = 0;
		let cancelIdlePreload: (() => void) | null = null;
		let revealFallbackTimer = 0;
		let unsubscribeReveal: (() => void) | undefined;
		const revealListener = getDesktopBridge()?.onStartupReveal;
		if (document.documentElement.dataset.innoElectronOverlay === "1" && typeof revealListener === "function") {
			const markRevealed = () => {
				if (cancelled) return;
				delete document.documentElement.dataset.innoElectronOverlay;
				setStartupRevealed(true);
			};
			unsubscribeReveal = revealListener(markRevealed);
			// Safety fallback in case the overlay is torn down without emitting reveal.
			revealFallbackTimer = window.setTimeout(markRevealed, 5000);
		}
		const notifyReady = () => {
			if (cancelled || notified) return;
			notified = true;
			getDesktopBridge()?.notifyStartupReady?.();
			// Warm lazy page chunks during idle time after first paint settles.
			cancelIdlePreload = scheduleIdlePagePreload();
		};
		const fallbackTimer = window.setTimeout(notifyReady, 1800);
		void initializeApp().finally(() => {
			if (cancelled || notified) return;
			// 等 store 数据落地后下一帧绘制完成再揭开 Electron 启动遮罩，避免列表二次跳变
			frameId = window.requestAnimationFrame(() => notifyReady());
		});
		const updateNavigation = () => setNavigation(getNavigationAvailability());
		const onPopState = () => {
			updateNavigation();
			// Restore the main-area page from the URL (back/forward navigation).
			useAppStore.getState().setPage(pageFromSearch(window.location.search), "none");
			const sessionId = new URL(window.location.href).searchParams.get("session");
			if (!sessionId) useSessionsStore.getState().showWelcomeFromHistory();
			else if (sessionId !== useSessionsStore.getState().currentSessionId) void useSessionsStore.getState().openSession(sessionId, { historyMode: "none" });
		};
		window.addEventListener(NAVIGATION_HISTORY_CHANGE_EVENT, updateNavigation);
		window.addEventListener("popstate", onPopState);
		initializeNavigationHistory();
		updateNavigation();
		return () => {
			cancelled = true;
			window.clearTimeout(fallbackTimer);
			if (revealFallbackTimer) window.clearTimeout(revealFallbackTimer);
			unsubscribeReveal?.();
			if (frameId) window.cancelAnimationFrame(frameId);
			cancelIdlePreload?.();
			window.removeEventListener(NAVIGATION_HISTORY_CHANGE_EVENT, updateNavigation);
			window.removeEventListener("popstate", onPopState);
		};
	}, []);

	useEffect(() => {
		const root = document.documentElement;
		const markPointerInput = () => { root.dataset.innoInputModality = "pointer"; };
		const markKeyboardInput = () => { root.dataset.innoInputModality = "keyboard"; };
		document.addEventListener("pointerdown", markPointerInput, true);
		document.addEventListener("keydown", markKeyboardInput, true);
		return () => {
			document.removeEventListener("pointerdown", markPointerInput, true);
			document.removeEventListener("keydown", markKeyboardInput, true);
			delete root.dataset.innoInputModality;
		};
	}, []);

	// Load settings once at boot so Simple Mode (tab hiding) is
	// available app-wide before the user ever opens the Settings panel.
	useEffect(() => {
		void useSettingsStore.getState().load();
		// After settings load, sync theme from backend if it differs from local.
		// localStorage is the instant source (FOWT prevention); backend keeps
		// theme consistent across devices.
		const unsubscribe = useSettingsStore.subscribe((state) => {
			const remote = state.settings?.ui?.theme;
			if (remote && remote !== useThemeStore.getState().preference) {
				useThemeStore.getState().apply(remote);
			}
		});
		return unsubscribe;
	}, []);

	// Re-arm live connections when a backgrounded page returns. Mobile browsers
	// suspend timers and kill in-flight streams/sockets while hidden, so both
	// the chat SSE stream and the terminal WebSocket get a resume hook.
	useEffect(() => {
		const onResume = () => {
			if (document.visibilityState !== "visible") return;
			void useChatStore.getState().handleAppResume();
			useTerminalStore.getState().handleAppResume();
		};
		document.addEventListener("visibilitychange", onResume);
		window.addEventListener("pageshow", onResume);
		window.addEventListener("online", onResume);
		return () => {
			document.removeEventListener("visibilitychange", onResume);
			window.removeEventListener("pageshow", onResume);
			window.removeEventListener("online", onResume);
		};
	}, []);

	const [windowExpanding, setWindowExpanding] = useState<{
		side: WindowExpansionSide;
		chatWidth?: number;
		splitLeft?: number;
		shellMainWidth?: number;
	} | null>(null);

	// At narrow widths keep the icon rail but fold the optional Chat panel so it
	// cannot squeeze the conversation. Browser sizing switches an open preview to a full-width surface.
	// We intentionally do not restore either column when the window widens again;
	// reopening a panel is an explicit user action. Also refit an open workspace
	// panel when the window narrows so chat is never squeezed beside an oversized preview.
	useEffect(() => {
		let previousWidth = window.innerWidth;
		const enforceChatOnly = () => {
			const appState = useAppStore.getState();
			const sidebarBreakpoint = isDesktopWindow
				? CHAT_BASELINE_WIDTH + getSidebarLayoutWidth(false, true, appState.sidebarWidth) - 1 : CHAT_ONLY_BP;
			if (window.innerWidth > sidebarBreakpoint) return;
			if (!appState.sidebarCollapsed) {
				appState.setSidebarCollapsed(true);
			}
			// The browser's narrow overlay keeps the same open files. Desktop
			// fitting owns its split minimum, including the native window rail.
			const mode = useAppStore.getState().workspaceMode;
			if (!isDesktopWindow && (mode === "half" || mode === "quarter")) {
				useAppStore.getState().setWorkspaceMode("full");
			}
		};
		const fitCurrentLayout = () => {
			if (useAppStore.getState().page !== "chat") return;
			const hasRail = hasWorkbenchSidebar(window.innerWidth, isDesktopWindow);
			if (hasRail && !useAppStore.getState().sidebarCollapsed
				&& window.innerWidth < CHAT_BASELINE_WIDTH + getSidebarLayoutWidth(false, true, useAppStore.getState().sidebarWidth)) {
				useAppStore.getState().setSidebarCollapsed(true);
			}
			const current = useAppStore.getState();
			const currentMode = current.workspaceMode;
			if (currentMode === "collapsed" || currentMode === "full") return;
			const fitted = fitPanelLayout(
				window.innerWidth,
				current.sidebarCollapsed,
				currentMode,
				current.workspaceWidth,
				hasRail,
				current.sidebarWidth,
			);
			if (!fitted) {
				useAppStore.getState().setWorkspaceMode("collapsed");
				return;
			}
			if (fitted.sidebarCollapsed !== useAppStore.getState().sidebarCollapsed) {
				useAppStore.getState().setSidebarCollapsed(fitted.sidebarCollapsed);
			}
			if (fitted.workspaceMode !== useAppStore.getState().workspaceMode) {
				useAppStore.getState().setWorkspaceMode(fitted.workspaceMode);
			}
			if (fitted.workspaceWidth !== useAppStore.getState().workspaceWidth) {
				useAppStore.getState().setWorkspaceWidth(fitted.workspaceWidth, undefined, false);
			}
		};
		const onResize = () => {
			if (previousWidth === window.innerWidth) return;
			previousWidth = window.innerWidth;
			setWorkbenchLayout(hasWorkbenchSidebar(previousWidth, isDesktopWindow));
			// Do not fight an in-flight programmatic window expansion that has
			// already revealed the target panel into the growing window edge.
			if (isProgrammaticWindowExpanding()) return;
			enforceChatOnly();
			fitCurrentLayout();
		};
		enforceChatOnly();
		fitCurrentLayout();
		window.addEventListener("resize", onResize);
		return () => window.removeEventListener("resize", onResize);
	}, [app.page, isDesktopWindow]);

	// Keep the app shell matched to the *visual* viewport. On iOS the virtual
	// keyboard shrinks the visual viewport without touching the layout viewport,
	// which would otherwise leave the bottom-docked composer hidden behind the
	// keyboard. Desktop Electron windows never show an iOS virtual keyboard, and
	// mutating a :root custom property on every resize forces a full-document
	// style recalculation during window dragging.
	useEffect(() => {
		if (isDesktopWindow) return;
		const vv = window.visualViewport;
		if (!vv) return;
		let lastHeight = -1;
		const apply = () => {
			if (vv.scale !== 1) return;
			const nextHeight = Math.round(vv.height);
			if (nextHeight === lastHeight) return;
			lastHeight = nextHeight;
			document.documentElement.style.setProperty("--inno-viewport-height", `${nextHeight}px`);
		};
		apply();
		vv.addEventListener("resize", apply);
		vv.addEventListener("scroll", apply);
		return () => {
			vv.removeEventListener("resize", apply);
			vv.removeEventListener("scroll", apply);
			document.documentElement.style.removeProperty("--inno-viewport-height");
		};
	}, [isDesktopWindow]);


	const beginRightWindowExpansion = useCallback((requestedWidth: number, targetMode: WorkspaceMode, ensureOpenSurface: boolean, targetViewportWidth: number, additionalWidth: number): boolean => {
		const appState = useAppStore.getState();
		const nextWorkspaceWidth = Math.max(appState.workspaceWidth, requestedWidth);
		const effectiveMode = targetMode === "full" ? "half" : targetMode;
		const effectiveWorkspaceWidth = getEffectiveWorkspaceWidth(nextWorkspaceWidth, effectiveMode);
		const reservedWidth = Math.max(0, effectiveWorkspaceWidth);
		// Only reveal during native window expansion when the expansion covers
		// the full workspace panel. For intermediate window widths, switching to
		// split mode before expansion finishes would squeeze chat into a narrow
		// sliver; wait until expansion completes and then transition smoothly.
		if (additionalWidth < reservedWidth) return false;
		const workbench = document.querySelector<HTMLElement>(".inno-desktop-workbench");
		const fallbackLeft = getSidebarLayoutWidth(appState.sidebarCollapsed, true, appState.sidebarWidth);
		// Lock to `.inno-desktop-workbench`'s content box (`clientWidth`, excluding
		// its 1px border-left) so releasing `data-window-expanding` lands on the
		// exact `calc(100% - var(--inno-chat-reserved-width))` width with 0px shift.
		const chatWidth = workbench && workbench.clientWidth > 0
			? workbench.clientWidth
			: Math.max(0, window.innerWidth - fallbackLeft - DESKTOP_SPLIT_BORDER_WIDTH);
		// Match the post-expansion divider line (`100% - var(--workspace-w)`) so
		// top toolbar controls align pixel-for-pixel with the splitter below.
		const splitLeft = Math.max(0, targetViewportWidth - effectiveWorkspaceWidth);
		flushSync(() => {
			if (useAppStore.getState().workspaceWidth < requestedWidth) {
				useAppStore.getState().setWorkspaceWidth(requestedWidth, targetViewportWidth, "none");
			}
			// Only open a start page when the user explicitly opens an empty workspace.
			if (ensureOpenSurface) ensureWorkspaceOpenSurface();
			useAppStore.getState().setWorkspaceMode(targetMode, targetViewportWidth);
			setWindowExpanding({ side: "right", chatWidth, splitLeft });
		});
		return true;
	}, []);

	const beginLeftWindowExpansion = useCallback((targetViewportWidth: number, additionalWidth: number) => {
		const shell = document.querySelector<HTMLElement>(".inno-desktop-chat-shell");
		const shellMainWidth = shell && shell.clientWidth > 0
			? Math.round(shell.clientWidth)
			: Math.max(0, Math.round(window.innerWidth - DESKTOP_SIDEBAR_RAIL_WIDTH));
		// Only lock the main track width when native expansion covers the full
		// sidebar width. For intermediate window widths (0 < additionalWidth <
		// sidebarWidth), locking the old main width causes a two-stage jump when
		// data-window-expanding="left" is cleared.
		const lockMainTrack = additionalWidth >= useAppStore.getState().sidebarWidth;
		flushSync(() => {
			useAppStore.getState().setSidebarCollapsed(false, targetViewportWidth);
			if (lockMainTrack) setWindowExpanding({ side: "left", shellMainWidth });
		});
	}, []);

	useEffect(() => {
		if (!isDirectNarrowMode || !app.sidebarCollapsed || (app.page !== "chat" && app.page !== "notebook")) {
			setSidebarOverlayOpen(false);
		}
	}, [app.page, app.sidebarCollapsed, isDirectNarrowMode]);

	useEffect(() => {
		if (!sidebarOverlayOpen) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape" || event.defaultPrevented) return;
			event.preventDefault();
			setSidebarOverlayOpen(false);
		};
		const onResize = () => {
			if (!isDirectNarrowMode) return;
			const appState = useAppStore.getState();
			const canPin = appState.workspaceMode === "collapsed" || appState.workspaceMode === "full"
				? canPinDesktopSidebar(window.innerWidth, appState.sidebarWidth)
				: fitPanelLayout(
					window.innerWidth,
					false,
					appState.workspaceMode,
					appState.workspaceWidth,
					true,
					appState.sidebarWidth,
				)?.sidebarCollapsed === false;
			if (canPin) {
				setSidebarOverlayOpen(false);
				useAppStore.getState().setSidebarCollapsed(false);
			}
		};
		window.addEventListener("keydown", onKeyDown);
		window.addEventListener("resize", onResize);
		return () => {
			window.removeEventListener("keydown", onKeyDown);
			window.removeEventListener("resize", onResize);
		};
	}, [isDirectNarrowMode, sidebarOverlayOpen]);

	const openFilePreview = useCallback(async (minimumWidth: number) => {
		setSidebarOverlayOpen(false);
		// Full mode is already the reading surface; selecting another file should
		// not unexpectedly return the user to a split layout.
		if (useAppStore.getState().workspaceMode === "full") return;
		// Electron can grow its native window before choosing a split layout.
		// The narrow-browser shortcut previously skipped that expansion entirely.
		if (!workbenchLayout) {
			useAppStore.getState().setWorkspaceMode("full");
			return;
		}
		const currentState = useAppStore.getState();
		const previewWidth = currentState.workspaceMode === "collapsed"
			? minimumWidth
			: Math.max(minimumWidth, currentState.workspaceWidth);
		const canRevealDuringExpansion = isDesktopWindow && currentState.workspaceMode === "collapsed";
		let revealedDuringExpansion = false;
		const result = await ensureWindowForPanel("right", previewWidth, "half", {
			onExpansionStart: canRevealDuringExpansion
				? (plan) => {
					revealedDuringExpansion = beginRightWindowExpansion(previewWidth, "half", false, plan.targetViewportWidth, plan.additionalWidth);
				}
				: undefined,
		});
		if (revealedDuringExpansion) {
			setWindowExpanding(null);
			if (result === "ready") return;
		}
		if (result === "busy") return;
		// Programmatic preview opens should not overwrite the user's saved manual drag width.
		useAppStore.getState().setWorkspaceWidth(previewWidth, undefined, "none");
		useAppStore.getState().setWorkspaceMode("half");
		// Native shrinking must not maximize a split, but an explicit file-open
		// still needs a reading surface when the display cannot fit any split.
		if (useAppStore.getState().workspaceMode === "collapsed") useAppStore.getState().setWorkspaceMode("full");
	}, [beginRightWindowExpansion, isDesktopWindow, workbenchLayout]);

	const openSearchResult = useCallback(async (result: SearchResult) => {
		const requestId = ++searchRequestIdRef.current;
		setSearchTarget(null);
		if (!workbenchLayout) useAppStore.getState().setSidebarCollapsed(true);
		if (result.category === "conversation") {
			if (!result.sessionId) return;
			useAppStore.getState().setPage("chat");
			const sessions = useSessionsStore.getState();
			if (result.sessionId !== sessions.currentSessionId || sessions.openingSessionId === result.sessionId) {
				await sessions.openSession(result.sessionId);
			}
			if (requestId !== searchRequestIdRef.current || useSessionsStore.getState().currentSessionId !== result.sessionId || useAppStore.getState().page !== "chat") return;
			// A fullscreen file hides the mounted chat. Reveal the conversation
			// before its search effect consumes the target and scrolls to the hit.
			if (useAppStore.getState().workspaceMode === "full") useWorkspaceStore.getState().setActiveSurface("conversation");
			if (result.entryId) setSearchTarget({ sessionId: result.sessionId, entryId: result.entryId, query: result.query });
			return;
		}
		if (result.category === "workspace" || result.category === "file") {
			const { workspaceId, path } = result;
			if (!workspaceId || (result.category === "file" && !path)) return;
			useAppStore.getState().setPage("chat");
			useAppStore.getState().setRightPanelTab("preview");
			// Start navigation before waiting for the tree. An older tree request
			// used to resume after a newer hit and open the path in its workspace.
			const tree = useWorkspaceStore.getState().setActiveWorkspace(workspaceId);
			const file = result.category === "file" && path
				? useWorkspaceStore.getState().selectFile(path, undefined, workspaceId)
				: useWorkspaceStore.getState().openStartPage();
			await Promise.all([tree, file, openFilePreview(WORKSPACE_DEFAULT_WIDTH)]);
			return;
		}
		useAppStore.getState().setPage("notebook");
		if (result.path) await useNotebookStore.getState().selectPage(result.path);
	}, [openFilePreview, workbenchLayout]);

	const openSearch = useCallback(() => {
		useSessionsStore.getState().setSearchQuery("");
		const desktop = getDesktopBridge();
		if (desktop) {
			void desktop.openSearchWindow(useThemeStore.getState().current);
			return;
		}
		setSearchOpen(true);
	}, []);
	const navigateFromSearch = useCallback((result: SearchResult) => {
		setSearchOpen(false);
		return openSearchResult(result);
	}, [openSearchResult]);

	useEffect(() => {
		if (isDesktopWindow) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.defaultPrevented || event.isComposing || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "k") return;
			event.preventDefault();
			event.stopPropagation();
			openSearch();
		};
		// Editors can bind Ctrl+K to an editing command. Capture the app
		// shortcut before it can modify the draft or consume the key.
		window.addEventListener("keydown", onKeyDown, true);
		return () => window.removeEventListener("keydown", onKeyDown, true);
	}, [isDesktopWindow, openSearch]);

	useEffect(() => getDesktopBridge()?.onSearchNavigation((result) => {
		void openSearchResult(result);
	}), [openSearchResult]);

	const openSidebar = useCallback(() => {
		if (!isDesktopWindow) {
			// A wide Web rail fits inside the viewport. Keep a remembered width
			// usable on narrower workbench screens without requesting native space.
			if (workbenchLayout) useAppStore.getState().setSidebarWidth(Math.min(useAppStore.getState().sidebarWidth, getMaximumSidebarWidth(window.innerWidth)));
			useAppStore.getState().setSidebarCollapsed(false);
			return;
		}
		if (isDirectNarrowMode) {
			const appState = useAppStore.getState();
			const canPinBesideCurrentLayout = appState.workspaceMode === "collapsed" || appState.workspaceMode === "full"
				? canPinDesktopSidebar(window.innerWidth, appState.sidebarWidth)
				: fitPanelLayout(
					window.innerWidth,
					false,
					appState.workspaceMode,
					appState.workspaceWidth,
					true,
					appState.sidebarWidth,
				)?.sidebarCollapsed === false;
			if (canPinBesideCurrentLayout) {
				setSidebarOverlayOpen(false);
				useAppStore.getState().setSidebarCollapsed(false);
			} else {
				setSidebarOverlayOpen(true);
			}
			return;
		}
		void (async () => {
			let revealedDuringExpansion = false;
			const appState = useAppStore.getState();
			const result = await ensureWindowForPanel("left", undefined, undefined, {
				onExpansionStart: isDesktopWindow && appState.sidebarCollapsed && appState.page === "chat"
					? (plan) => {
						revealedDuringExpansion = true;
						beginLeftWindowExpansion(plan.targetViewportWidth, plan.additionalWidth);
					}
					: undefined,
			});
			if (revealedDuringExpansion) {
				setWindowExpanding(null);
				if (result === "ready") return;
				if (isDesktopWindow && result === "unavailable") {
					useAppStore.getState().setSidebarCollapsed(true);
					return;
				}
			}
			if (result === "busy") return;
			if (isDesktopWindow && result === "unavailable") return;
			// If the display cannot fit both optional columns, the store fits the
			// workspace or closes it so the clicked panel still responds. Electron
			// keeps the icon rail when there is no room for its fixed-width panel.
			useAppStore.getState().setSidebarCollapsed(false);
		})();
	}, [beginLeftWindowExpansion, isDesktopWindow, isDirectNarrowMode, workbenchLayout]);
	const toggleSidebar = useCallback(() => {
		if (sidebarOverlayOpen) {
			setSidebarOverlayOpen(false);
			return;
		}
		if (useAppStore.getState().sidebarCollapsed) {
			void openSidebar();
			return;
		}
		useAppStore.getState().setSidebarCollapsed(true);
	}, [openSidebar, sidebarOverlayOpen]);

	const setWorkspaceMode = useCallback((mode: WorkspaceMode) => {
		if (mode === "collapsed" || app.workspaceMode !== "collapsed") {
			// A new maximize/restore action leaves the fullscreen-only conversation
			// tab without discarding an active docked terminal or btw surface.
			if (useWorkspaceStore.getState().activeSurface === "conversation") {
				useWorkspaceStore.getState().setActiveSurface("preview");
			}
			useAppStore.getState().setWorkspaceMode(mode);
			if (isDirectNarrowMode && mode !== "collapsed" && mode !== "full" && useAppStore.getState().workspaceMode === "full") {
				showWorkspaceNarrowHint();
			}
			return;
		}
		if (isDirectNarrowMode) {
			setSidebarOverlayOpen(false);
			const requestedWidth = Math.max(useAppStore.getState().workspaceWidth, WORKSPACE_MIN_WIDTH);
			if (useAppStore.getState().workspaceWidth < requestedWidth) useAppStore.getState().setWorkspaceWidth(requestedWidth, undefined, "none");
			ensureWorkspaceOpenSurface();
			useAppStore.getState().setWorkspaceMode(mode);
			// In direct narrow-window mode, open the workspace full-width when a split cannot fit.
			if (useAppStore.getState().workspaceMode === "collapsed") {
				useAppStore.getState().setWorkspaceMode("full");
			}
			return;
		}
		void (async () => {
			// Respect the user's saved narrower width instead of snapping back to
			// WORKSPACE_DEFAULT_WIDTH; only enforce the half-mode floor when the
			// previous width came from a narrow quarter-mode fallback.
			const requestedWidth = Math.max(useAppStore.getState().workspaceWidth, WORKSPACE_MIN_WIDTH);
			let revealedDuringExpansion = false;
			const result = await ensureWindowForPanel("right", requestedWidth, "half", {
				onExpansionStart: isDesktopWindow
					? (plan) => {
						revealedDuringExpansion = beginRightWindowExpansion(requestedWidth, mode, true, plan.targetViewportWidth, plan.additionalWidth);
					}
					: undefined,
			});
			if (revealedDuringExpansion) {
				setWindowExpanding(null);
				if (result === "ready") return;
			}
			if (result === "busy") return;
			// Do not force the sidebar closed here: setWorkspaceMode below already
			// collapses it if (and only if) that is what makes the panel fit, and
			// otherwise leaves the layout untouched instead of collapsing for nothing.
			if (useAppStore.getState().workspaceWidth < requestedWidth) useAppStore.getState().setWorkspaceWidth(requestedWidth, undefined, "none");
			// Only open a start page when the workspace has no open tabs of any kind;
			// otherwise restore the existing files/btw/terminal tabs directly.
			ensureWorkspaceOpenSurface();
			useAppStore.getState().setWorkspaceMode(mode);
			// The layout fitter can refuse the split when the viewport is too
			// narrow; a clickable button that silently does nothing is worse than
			// an explicit hint.
			if (useAppStore.getState().workspaceMode === "collapsed") showWorkspaceNarrowHint();
		})();
	}, [app.workspaceMode, beginRightWindowExpansion, isDesktopWindow, isDirectNarrowMode, showWorkspaceNarrowHint]);
	// Native menus send semantic actions back to the existing renderer owners.
	useEffect(() => getDesktopBridge()?.onDesktopMenuAction?.((action) => {
		switch (action) {
			case "newChat": startNewChat(); break;
			case "openWorkspace":
				useAppStore.getState().setPage("chat");
				if (useAppStore.getState().workspaceMode === "full") useWorkspaceStore.getState().setActiveSurface("conversation");
				window.setTimeout(() => document.querySelector<HTMLButtonElement>(".inno-workspace-switcher-trigger:not(:disabled)")?.click(), 0);
				break;
			case "sidebar": toggleSidebar(); break;
			case "workspace": setWorkspaceMode(useAppStore.getState().workspaceMode === "collapsed" ? "half" : "collapsed"); break;
			case "terminal": useTerminalStore.getState().setOpen(!useTerminalStore.getState().drawerOpen); break;
		}
	}), [setWorkspaceMode, toggleSidebar]);

	const toggleWorkspace = useCallback(() => {
		setWorkspaceMode(app.workspaceMode === "collapsed" ? "half" : "collapsed");
	}, [app.workspaceMode, setWorkspaceMode]);
	const setWorkspaceWidth = useCallback((width: number) => useAppStore.getState().setWorkspaceWidth(width), []);

	// Feature pages occupy the whole center column; the right workspace panel is
	// a chat-only surface. Its mode/width state is preserved (not mutated) so
	// returning to chat restores the exact previous layout.
	const chatVisible = app.page === "chat";
	const notebookVisible = app.page === "notebook";
	const notebookPageCount = useNotebookStore((s) => (workbenchLayout && notebookVisible ? s.pages.length : 0));
	const desktopSidebarPage = chatVisible || notebookVisible;
	const layoutWorkspaceMode = chatVisible ? app.workspaceMode : "collapsed";
	const workspaceSurface = useWorkspaceStore((s) => (!isDesktopWindow ? s.activeSurface : "preview"));
	const browserFullscreen = !workbenchLayout && layoutWorkspaceMode === "full";
	const chatElement = useMemo(() => (
		chatVisible
			? <ChatCenter onPreviewFile={openFilePreview} desktopHeaderHost={workbenchLayout ? desktopHeaderHost : undefined} searchTarget={searchTarget} onSearchTargetHandled={clearSearchTarget} introReady={startupRevealed} />
			: undefined
	), [chatVisible, openFilePreview, workbenchLayout, desktopHeaderHost, searchTarget, clearSearchTarget, startupRevealed]);
	const workspaceTabsElement = useMemo(() => (
		workbenchLayout ? <WorkspacePreviewTabs resizing={workspaceResizing || sidebarResizing} /> : undefined
	), [workbenchLayout, workspaceResizing, sidebarResizing]);
	const browserConversation = browserFullscreen && hasOpenConversation && workspaceSurface === "conversation";
	const workspacePanel = useMemo(() => (
		<WorkspacePanel
			mode={app.workspaceMode}
			merged={workbenchLayout}
			showFileTree={!workbenchLayout}
			showTerminalToggle={!workbenchLayout}
			conversationVisible={browserConversation}
			onModeChange={setWorkspaceMode}
			onWidthChange={setWorkspaceWidth}
			onResizingChange={setWorkspaceResizing}
			onPreviewFile={openFilePreview}
		/>
	), [app.workspaceMode, browserConversation, openFilePreview, setWorkspaceMode, setWorkspaceWidth, workbenchLayout]);

	return (
		<LayoutGroup id="inno-workbench">
			<DesktopWindowResizeHandles disabled={isMacFullScreen} />
			{isWindowsDesktop ? <WindowsTitleBar onNewChat={startNewChat} /> : null}
			<div
					ref={appLayoutRef}
					data-window-expanding={windowExpanding?.side}
					data-workspace-conversation={browserConversation || undefined}
					className={`app-layout app-layout--${workbenchLayout ? "desktop" : "browser"}${!isDesktopWindow && workbenchLayout ? " app-layout--browser-workbench" : ""}${isWindowsDesktop ? " app-layout--windows" : ""}${isDesktopWindow && /Mac/i.test(window.navigator.platform) ? " app-layout--macos" : ""}${isMacFullScreen ? " app-layout--macos-fullscreen" : ""}${chatVisible ? " app-layout--chat" : ""}${notebookVisible ? " app-layout--notebook" : ""} app-layout--sidebar-${app.sidebarCollapsed ? "collapsed" : "expanded"} app-layout--workspace-${layoutWorkspaceMode}`}
					style={{
						"--inno-workspace-width": `${useAppStore.getState().workspaceWidth}px`,
						"--sidebar-rail-w": `${DESKTOP_SIDEBAR_RAIL_WIDTH}px`,
						"--sidebar-content-w": formatSidebarContentWidth(useAppStore.getState().sidebarWidth),
						...(windowExpanding?.chatWidth !== undefined ? { "--inno-expanding-chat-w": `${windowExpanding.chatWidth}px` } : {}),
						...(windowExpanding?.splitLeft !== undefined ? { "--inno-expanding-split-left": `${windowExpanding.splitLeft}px` } : {}),
						...(windowExpanding?.shellMainWidth !== undefined ? { "--inno-expanding-shell-main-w": `${windowExpanding.shellMainWidth}px` } : {}),
					} as React.CSSProperties}
				>
					<SessionSidebar
						onResizingChange={setSidebarResizing}
						onSidebarViewChange={setSidebarView}
						onPreviewFile={openFilePreview}
						collapsed={app.sidebarCollapsed}
						overlayOpen={sidebarOverlayOpen}
						onDismissOverlay={dismissSidebarOverlay}
						isDesktopWindow={isDesktopWindow}
						workbenchSidebar={workbenchLayout}
						onExpandSidebar={openSidebar}
						onOpenSearch={openSearch}
						workspaceContent={chatVisible ? workspacePanel : undefined}
						chatContent={chatElement}
						notebookContent={workbenchLayout && notebookVisible
							? <Suspense fallback={<PageSkeleton page="notebook" />}><Notebook desktopManagedSidebar /></Suspense>
							: undefined}
					/>
					{!chatVisible && !(workbenchLayout && notebookVisible) ? (
						<FeaturePage page={app.page as Exclude<AppPage, "chat">} isDesktopWindow={workbenchLayout} />
					) : null}
					<DesktopWindowChrome
						showWorkspaceControl={chatVisible}
						showSidebarControl={desktopSidebarPage || !workbenchLayout}
						workbenchLayout={workbenchLayout}
						showNewChatControl={showNewChatControl}
						showChatHeader={chatVisible}
						showPageDragHeader={workbenchLayout && !chatVisible}
						pageTitle={workbenchLayout && notebookVisible ? t("notebook.title") : undefined}
						pageTitleCount={workbenchLayout && notebookVisible && notebookPageCount > 0 ? notebookPageCount : undefined}
						hasOpenConversation={hasOpenConversation}
						terminalControl={desktopTerminalControl}
						workspaceTabs={workspaceTabsElement}
						workspaceMode={app.workspaceMode}
						workspaceFullLabel={t("workspace.full")}
						workspaceRestoreLabel={t("workspace.half")}
						onWorkspaceModeChange={setWorkspaceMode}
						sidebarCollapsed={app.sidebarCollapsed && !sidebarOverlayOpen}
						newChatLabel={t("nav.newChat")}
						sidebarExpandLabel={t("sidebar.expandSidebar")}
						sidebarCollapseLabel={t("sidebar.collapseSidebar")}
						workspaceCollapsed={app.workspaceMode === "collapsed"}
						workspaceOpenLabel={t("workspace.openWorkspace")}
						workspaceCollapseLabel={t("workspace.collapseWorkspace")}
						backLabel={t("common.back")}
						forwardLabel={t("common.forward")}
						canNavigateBack={navigation.canGoBack}
						canNavigateForward={navigation.canGoForward}
						onHeaderHostChange={setDesktopHeaderHostRef}
						onToggleSidebar={toggleSidebar}
						onNewChat={startNewChat}
						onNavigateBack={navigateBack}
						onNavigateForward={navigateForward}
						onToggleWorkspace={toggleWorkspace}
					/>
					{/* Only browser drawers need a dismiss scrim. Electron keeps its
						desktop sidebar below the scrim's layer even at narrow widths,
						so rendering it there would cover the sidebar and block clicks. */}
					{!workbenchLayout && !app.sidebarCollapsed ? (
						<div
							className="app-layout-scrim"
							aria-hidden="true"
							onClick={() => useAppStore.getState().setSidebarCollapsed(true)}
						/>
					) : null}
					{isDesktopWindow && sidebarOverlayOpen ? (
						<div
							className="app-layout-desktop-sidebar-scrim fixed top-[calc(var(--inno-windows-titlebar-height,0px)+var(--inno-window-chrome-height))] right-0 bottom-0 left-[var(--sidebar-rail-w,52px)] z-[5] rounded-none bg-[rgba(15,23,42,0.16)] dark:bg-[rgba(2,6,23,0.36)]"
							aria-hidden="true"
							onClick={() => setSidebarOverlayOpen(false)}
						/>
					) : null}
				</div>
			{app.settingsOpen ? <Suspense fallback={null}><SettingsOverlay /></Suspense> : null}
			{searchOpen ? <Suspense fallback={null}><SearchPanel onClose={() => setSearchOpen(false)} onNavigate={navigateFromSearch} /></Suspense> : null}
			<DesktopCloseConfirmModal />
			<ScheduledRunBanner />
			<NoticeHost />
			<PromptHost />
		</LayoutGroup>
	);
}

function SearchWindow() {
	const close = useCallback(() => getDesktopBridge()?.closeSearchWindow(), []);
	const navigate = useCallback((result: SearchResult) => getDesktopBridge()?.openSearchResult(result), []);
	const macTitlebarInset = new URL(window.location.href).searchParams.get("macTitlebar") === "1";
	return (
		<Suspense fallback={null}>
			<SearchPanel standalone macTitlebarInset={macTitlebarInset} onClose={close} onNavigate={navigate} />
		</Suspense>
	);
}

export function App() {
	const isSearchWindow = isDesktopApp() && new URL(window.location.href).searchParams.get("window") === "search";
	return isSearchWindow ? <SearchWindow /> : <MainApp />;
}
