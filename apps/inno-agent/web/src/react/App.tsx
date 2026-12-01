import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Terminal as TerminalIcon } from "lucide-react";
import { LayoutGroup } from "motion/react";
import { useTranslation } from "react-i18next";
import { appStore, pageFromSearch, type AppPage, type WorkspaceMode } from "../stores/app-store.js";
import { settingsStore } from "../stores/settings-store.js";
import { themeStore } from "../stores/theme-store.js";
import { DesktopWindowResizeHandles } from "./DesktopWindowResizeHandles.js";
import { DesktopCloseConfirmModal } from "./DesktopCloseConfirmModal.js";
import { sessionsStore } from "../stores/sessions-store.js";
import { workspacesStore } from "../stores/workspaces-store.js";
import { chatStore } from "../stores/chat-store.js";
import { terminalStore } from "../stores/terminal-store.js";
import { workspaceStore } from "../stores/workspace-store.js";
import { notebookStore } from "../stores/notebook-store.js";
import type { SearchResult } from "../../../src/shared/search.js";
import { useStoreSnapshot } from "./hooks.js";
import { InnoDndProvider } from "./ui/dnd-backend.js";
import { ChatCenter } from "./ChatCenter.js";
import type { ConversationSearchTarget } from "./chat/chat-scroll.js";
import { SessionSidebar, startNewChat } from "./SessionSidebar.js";
import { WorkspacePanel } from "./WorkspacePanel.js";
import { WorkspacePreviewTabs } from "./WorkspacePreviewTabs.js";
import { DesktopWindowChrome } from "./DesktopWindowChrome.js";
import { FeaturePage, PageSkeleton } from "./FeaturePage.js";
import { scheduleIdlePagePreload } from "./page-prefetch.js";
import { NoticeHost, PromptHost, pushNotice, Tooltip } from "./ui/index.js";
import {
	CHAT_ONLY_BP,
	CHAT_BASELINE_WIDTH,
	DESKTOP_SIDEBAR_RAIL_WIDTH,
	fitPanelLayout,
	getSidebarLayoutWidth,
	WORKSPACE_DEFAULT_WIDTH,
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
		await Promise.all([sessionsStore.load(), workspacesStore.load()]);
		const requestedSession = new URL(window.location.href).searchParams.get("session");
		if (requestedSession) await sessionsStore.openSession(requestedSession, { historyMode: "none" });
	})();
	return initializationPromise;
}

function MainApp() {
	const { t } = useTranslation();
	const isDesktopWindow = Boolean(window.innoDesktop);
	const isWindowsDesktop = isDesktopWindow && /Win/i.test(window.navigator.platform);
	const [isMacFullScreen, setIsMacFullScreen] = useState(false);
	const [workspaceResizing, setWorkspaceResizing] = useState(false);
	const [sidebarResizing, setSidebarResizing] = useState(false);
	useEffect(() => {
		const desktop = window.innoDesktop;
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
			tone: "warning",
			title: t("workspace.windowTooNarrow"),
			duration: 2800,
		});
	}, [t]);
	const app = useStoreSnapshot(appStore, () => ({
		page: appStore.page,
		settingsOpen: appStore.settingsOpen,
		sidebarCollapsed: appStore.sidebarCollapsed,
		sidebarWidth: appStore.sidebarWidth,
		workspaceMode: appStore.workspaceMode,
		workspaceWidth: appStore.workspaceWidth,
	}));
	const currentSessionId = useStoreSnapshot(sessionsStore, () => sessionsStore.currentSessionId);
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
	const hasOpenConversation = useStoreSnapshot(sessionsStore, () => Boolean(sessionsStore.currentSessionId) && !sessionsStore.isWelcomeView);
	const showNewChatControl = isDesktopWindow && app.page === "chat" && app.sidebarCollapsed && currentSessionId !== null;
	const terminalOpen = useStoreSnapshot(terminalStore, () => terminalStore.isOpen);
	// The terminal toggle belongs beside "随便问问" in the chat title row.
	const desktopTerminalControl = isDesktopWindow && app.page === "chat" ? (
		<Tooltip label={t(terminalOpen ? "terminal.collapse" : "terminal.expand")} side="bottom">
			<button
				type="button"
				className={`inno-window-chrome-button inno-window-chrome-terminal-button ${terminalOpen ? "is-active" : ""}`}
				aria-label={t(terminalOpen ? "terminal.collapse" : "terminal.expand") ?? ""}
				aria-pressed={terminalOpen}
				onClick={() => terminalStore.setOpen(!terminalOpen)}
			>
				<TerminalIcon size={15} strokeWidth={1.8} />
			</button>
		</Tooltip>
	) : undefined;
	useEffect(() => {
		let cancelled = false;
		let notified = false;
		let frameId = 0;
		let cancelIdlePreload: (() => void) | null = null;
		const notifyReady = () => {
			if (cancelled || notified) return;
			notified = true;
			window.innoDesktop?.notifyStartupReady?.();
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
			appStore.setPage(pageFromSearch(window.location.search), "none");
			const sessionId = new URL(window.location.href).searchParams.get("session");
			if (!sessionId) sessionsStore.showWelcomeFromHistory();
			else if (sessionId !== sessionsStore.currentSessionId) void sessionsStore.openSession(sessionId, { historyMode: "none" });
		};
		window.addEventListener(NAVIGATION_HISTORY_CHANGE_EVENT, updateNavigation);
		window.addEventListener("popstate", onPopState);
		initializeNavigationHistory();
		updateNavigation();
		return () => {
			cancelled = true;
			window.clearTimeout(fallbackTimer);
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
		void settingsStore.load();
		// After settings load, sync theme from backend if it differs from local.
		// localStorage is the instant source (FOWT prevention); backend keeps
		// theme consistent across devices.
		const unsubscribe = settingsStore.on("change", () => {
			const remote = settingsStore.settings?.ui?.theme;
			if (remote && remote !== themeStore.preference) {
				themeStore.apply(remote);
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
			void chatStore.handleAppResume();
			terminalStore.handleAppResume();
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
	// cannot squeeze the conversation. Browser sizing retains its old breakpoint.
	// We intentionally do not restore either column when the window widens again;
	// reopening a panel is an explicit user action. Also refit an open workspace
	// panel when the window narrows so chat is never squeezed beside an oversized preview.
	useEffect(() => {
		let previousWidth = window.innerWidth;
		const enforceChatOnly = () => {
			const sidebarBreakpoint = isDesktopWindow
				? CHAT_BASELINE_WIDTH + getSidebarLayoutWidth(false, true, appStore.sidebarWidth) - 1 : CHAT_ONLY_BP;
			if (window.innerWidth > sidebarBreakpoint) return;
			if (!appStore.sidebarCollapsed) {
				appStore.setSidebarCollapsed(true);
			}
			// Desktop fitting owns the preview minimum (including its 52px rail).
			// Reusing the browser breakpoint here closed a still-fitting preview
			// before that owner could downgrade it to the narrow split.
			if (!isDesktopWindow && window.innerWidth <= CHAT_ONLY_BP && appStore.workspaceMode !== "collapsed") {
				appStore.setWorkspaceMode("collapsed");
			}
		};
		const fitCurrentLayout = () => {
			if (appStore.page !== "chat") return;
			if (isDesktopWindow && !appStore.sidebarCollapsed
				&& window.innerWidth < CHAT_BASELINE_WIDTH + getSidebarLayoutWidth(false, true, appStore.sidebarWidth)) {
				appStore.setSidebarCollapsed(true);
			}
			const currentMode = appStore.workspaceMode;
			if (currentMode === "collapsed" || currentMode === "full") return;
			const fitted = fitPanelLayout(
				window.innerWidth,
				appStore.sidebarCollapsed,
				currentMode,
				appStore.workspaceWidth,
				isDesktopWindow,
				appStore.sidebarWidth,
			);
			if (!fitted) {
				appStore.setWorkspaceMode("collapsed");
				return;
			}
			if (fitted.sidebarCollapsed !== appStore.sidebarCollapsed) {
				appStore.setSidebarCollapsed(fitted.sidebarCollapsed);
			}
			if (fitted.workspaceMode !== appStore.workspaceMode) {
				appStore.setWorkspaceMode(fitted.workspaceMode);
			}
			if (fitted.workspaceWidth !== appStore.workspaceWidth) {
				appStore.setWorkspaceWidth(fitted.workspaceWidth);
			}
		};
		const onResize = () => {
			if (previousWidth === window.innerWidth) return;
			previousWidth = window.innerWidth;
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

	// Track the narrow breakpoint so the drawer scrim only renders on small
	// viewports; desktop uses the side-by-side column layout instead.
	const [isNarrow, setIsNarrow] = useState(() =>
		typeof window !== "undefined" && window.matchMedia(`(max-width: ${CHAT_ONLY_BP}px)`).matches,
	);
	useEffect(() => {
		const mql = window.matchMedia(`(max-width: ${CHAT_ONLY_BP}px)`);
		const onChange = (e: MediaQueryListEvent) => setIsNarrow(e.matches);
		mql.addEventListener("change", onChange);
		return () => mql.removeEventListener("change", onChange);
	}, []);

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


	const beginRightWindowExpansion = useCallback((requestedWidth: number, targetMode: WorkspaceMode, openStartPage: boolean, targetViewportWidth: number) => {
		const workbench = document.querySelector<HTMLElement>(".inno-desktop-workbench");
		const fallbackLeft = getSidebarLayoutWidth(appStore.sidebarCollapsed, true, appStore.sidebarWidth);
		const chatWidth = workbench && workbench.clientWidth > 0
			? Math.round(workbench.clientWidth)
			: Math.max(0, Math.round(window.innerWidth - fallbackLeft - 3));
		const splitLeft = workbench && workbench.clientWidth > 0
			? Math.round(workbench.getBoundingClientRect().left + chatWidth)
			: Math.round(fallbackLeft + chatWidth);
		flushSync(() => {
			if (appStore.workspaceWidth < requestedWidth) {
				appStore.setWorkspaceWidth(requestedWidth, targetViewportWidth);
			}
			if (openStartPage) workspaceStore.openStartPage();
			appStore.setWorkspaceMode(targetMode, targetViewportWidth);
			setWindowExpanding({ side: "right", chatWidth, splitLeft });
		});
	}, []);

	const beginLeftWindowExpansion = useCallback((targetViewportWidth: number) => {
		const shell = document.querySelector<HTMLElement>(".inno-desktop-chat-shell");
		const shellMainWidth = shell && shell.clientWidth > 0
			? Math.round(shell.clientWidth)
			: Math.max(0, Math.round(window.innerWidth - DESKTOP_SIDEBAR_RAIL_WIDTH - 3));
		flushSync(() => {
			appStore.setSidebarCollapsed(false, targetViewportWidth);
			setWindowExpanding({ side: "left", shellMainWidth });
		});
	}, []);

	const openFilePreview = useCallback(async (minimumWidth: number) => {
		// Full mode is already the reading surface; selecting another file should
		// not unexpectedly return the user to a split layout.
		if (appStore.workspaceMode === "full") return;
		// Electron can grow its native window before choosing a split layout.
		// The narrow-browser shortcut previously skipped that expansion entirely.
		if (isNarrow && !isDesktopWindow) {
			appStore.setWorkspaceMode("full");
			return;
		}
		const previewWidth = appStore.workspaceMode === "collapsed"
			? minimumWidth
			: Math.max(minimumWidth, appStore.workspaceWidth);
		const canRevealDuringExpansion = isDesktopWindow && appStore.workspaceMode === "collapsed";
		let revealedDuringExpansion = false;
		const result = await ensureWindowForPanel("right", previewWidth, "half", {
			onExpansionStart: canRevealDuringExpansion
				? (plan) => {
					revealedDuringExpansion = true;
					beginRightWindowExpansion(previewWidth, "half", false, plan.targetViewportWidth);
				}
				: undefined,
		});
		if (revealedDuringExpansion) {
			setWindowExpanding(null);
			if (result === "ready") return;
		}
		if (result === "busy") return;
		// Do not force the sidebar closed here: setWorkspaceWidth/setWorkspaceMode
		// below already collapse it if (and only if) that is what makes the panel fit.
		appStore.setWorkspaceWidth(previewWidth);
		appStore.setWorkspaceMode("half");
		// Native shrinking must not maximize a split, but an explicit file-open
		// still needs a reading surface when the display cannot fit any split.
		if (appStore.workspaceMode === "collapsed") appStore.setWorkspaceMode("full");
	}, [beginRightWindowExpansion, isNarrow, isDesktopWindow]);

	const openSearchResult = useCallback(async (result: SearchResult) => {
		const requestId = ++searchRequestIdRef.current;
		setSearchTarget(null);
		if (!isDesktopWindow && isNarrow) appStore.setSidebarCollapsed(true);
		if (result.category === "conversation") {
			if (!result.sessionId) return;
			appStore.setPage("chat");
			if (result.sessionId !== sessionsStore.currentSessionId || sessionsStore.openingSessionId === result.sessionId) {
				await sessionsStore.openSession(result.sessionId);
			}
			if (result.entryId && requestId === searchRequestIdRef.current && sessionsStore.currentSessionId === result.sessionId && appStore.page === "chat") {
				setSearchTarget({ sessionId: result.sessionId, entryId: result.entryId, query: result.query });
			}
			return;
		}
		if (result.category === "workspace" || result.category === "file") {
			if (!result.workspaceId) return;
			appStore.setPage("chat");
			appStore.setRightPanelTab("preview");
			await workspaceStore.setActiveWorkspace(result.workspaceId);
			if (result.category === "file" && result.path) await workspaceStore.selectFile(result.path);
			await openFilePreview(WORKSPACE_DEFAULT_WIDTH);
			return;
		}
		appStore.setPage("notebook");
		if (result.path) await notebookStore.selectPage(result.path);
	}, [isDesktopWindow, isNarrow, openFilePreview]);

	const openSearch = useCallback(() => {
		sessionsStore.setSearchQuery("");
		if (window.innoDesktop) {
			void window.innoDesktop.openSearchWindow(themeStore.current);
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
			if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "k") return;
			event.preventDefault();
			openSearch();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [isDesktopWindow, openSearch]);

	useEffect(() => window.innoDesktop?.onSearchNavigation((result) => {
		void openSearchResult(result);
	}), [openSearchResult]);

	const openSidebar = useCallback(() => {
		void (async () => {
			let revealedDuringExpansion = false;
			const result = await ensureWindowForPanel("left", undefined, undefined, {
				onExpansionStart: isDesktopWindow && appStore.sidebarCollapsed && appStore.page === "chat"
					? (plan) => {
						revealedDuringExpansion = true;
						beginLeftWindowExpansion(plan.targetViewportWidth);
					}
					: undefined,
			});
			if (revealedDuringExpansion) {
				setWindowExpanding(null);
				if (result === "ready") return;
				if (isDesktopWindow && result === "unavailable") {
					appStore.setSidebarCollapsed(true);
					return;
				}
			}
			if (result === "busy") return;
			if (isDesktopWindow && result === "unavailable") return;
			// If the display cannot fit both optional columns, the store fits the
			// workspace or closes it so the clicked panel still responds. Electron
			// keeps the icon rail when there is no room for its fixed-width panel.
			appStore.setSidebarCollapsed(false);
		})();
	}, [beginLeftWindowExpansion, isDesktopWindow]);
	const toggleSidebar = useCallback(() => {
		if (appStore.sidebarCollapsed) {
			void openSidebar();
			return;
		}
		appStore.setSidebarCollapsed(true);
	}, [openSidebar]);

	const setWorkspaceMode = useCallback((mode: WorkspaceMode) => {
		// A new maximize/restore action starts with the existing file preview;
		// conversation selection belongs only to the current fullscreen view.
		workspaceStore.setActiveSurface("preview");
		if (mode === "collapsed" || app.workspaceMode !== "collapsed") {
			appStore.setWorkspaceMode(mode);
			return;
		}
		void (async () => {
			// Opening the file area is a deliberate transition into the split
			// workspace view. Restore the reference width when an older saved
			// value is only wide enough for the narrow single-pane fallback.
			const requestedWidth = Math.max(app.workspaceWidth, WORKSPACE_DEFAULT_WIDTH);
			let revealedDuringExpansion = false;
			const result = await ensureWindowForPanel("right", requestedWidth, "half", {
				onExpansionStart: isDesktopWindow
					? (plan) => {
						revealedDuringExpansion = true;
						beginRightWindowExpansion(requestedWidth, mode, true, plan.targetViewportWidth);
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
			if (appStore.workspaceWidth < requestedWidth) appStore.setWorkspaceWidth(requestedWidth);
			workspaceStore.openStartPage();
			appStore.setWorkspaceMode(mode);
			// The layout fitter can refuse the split when the viewport is too
			// narrow; a clickable button that silently does nothing is worse than
			// an explicit hint.
			if (appStore.workspaceMode === "collapsed") showWorkspaceNarrowHint();
		})();
	}, [app.workspaceMode, app.workspaceWidth, beginRightWindowExpansion, isDesktopWindow, showWorkspaceNarrowHint]);
	const toggleWorkspace = useCallback(() => {
		setWorkspaceMode(app.workspaceMode === "collapsed" ? "half" : "collapsed");
	}, [app.workspaceMode, setWorkspaceMode]);
	const setWorkspaceWidth = useCallback((width: number) => appStore.setWorkspaceWidth(width), []);

	// Feature pages occupy the whole center column; the right workspace panel is
	// a chat-only surface. Its mode/width state is preserved (not mutated) so
	// returning to chat restores the exact previous layout.
	const chatVisible = app.page === "chat";
	const notebookVisible = app.page === "notebook";
	const desktopSidebarPage = chatVisible || notebookVisible;
	const layoutWorkspaceMode = chatVisible ? app.workspaceMode : "collapsed";
	const workspacePanel = <WorkspacePanel
		mode={app.workspaceMode}
		width={app.workspaceWidth}
		merged={isDesktopWindow}
		showFileTree={!isDesktopWindow}
		showTerminalToggle={!isDesktopWindow}
		onModeChange={setWorkspaceMode}
		onWidthChange={setWorkspaceWidth}
		onResizingChange={setWorkspaceResizing}
		onPreviewFile={openFilePreview}
	/>;

	return (
		<LayoutGroup id="inno-workbench">
			<DesktopWindowResizeHandles disabled={isMacFullScreen} />
			<InnoDndProvider>
				<div
					data-window-expanding={windowExpanding?.side}
					className={`app-layout app-layout--${isDesktopWindow ? "desktop" : "browser"}${isWindowsDesktop ? " app-layout--windows" : ""}${isMacFullScreen ? " app-layout--macos-fullscreen" : ""}${chatVisible ? " app-layout--chat" : ""}${notebookVisible ? " app-layout--notebook" : ""} app-layout--sidebar-${app.sidebarCollapsed ? "collapsed" : "expanded"} app-layout--workspace-${layoutWorkspaceMode}`}
					style={{
						"--inno-workspace-width": `${app.workspaceWidth}px`,
						"--sidebar-rail-w": `${DESKTOP_SIDEBAR_RAIL_WIDTH}px`,
						"--sidebar-content-w": `min(${app.sidebarWidth}px, calc(100vw - ${DESKTOP_SIDEBAR_RAIL_WIDTH + 8}px))`,
						...(windowExpanding?.chatWidth !== undefined ? { "--inno-expanding-chat-w": `${windowExpanding.chatWidth}px` } : {}),
						...(windowExpanding?.splitLeft !== undefined ? { "--inno-expanding-split-left": `${windowExpanding.splitLeft}px` } : {}),
						...(windowExpanding?.shellMainWidth !== undefined ? { "--inno-expanding-shell-main-w": `${windowExpanding.shellMainWidth}px` } : {}),
					} as React.CSSProperties}
				>
					<SessionSidebar
						onResizingChange={setSidebarResizing}
						onPreviewFile={openFilePreview}
						collapsed={app.sidebarCollapsed}
						isDesktopWindow={isDesktopWindow}
						onOpenSearch={openSearch}
						workspaceContent={isDesktopWindow && chatVisible ? workspacePanel : undefined}
						chatContent={isDesktopWindow && chatVisible
							? <ChatCenter onPreviewFile={openFilePreview} desktopHeaderHost={desktopHeaderHost} searchTarget={searchTarget} onSearchTargetHandled={clearSearchTarget} />
							: undefined}
						notebookContent={isDesktopWindow && notebookVisible
							? <Suspense fallback={<PageSkeleton page="notebook" />}><Notebook desktopManagedSidebar /></Suspense>
							: undefined}
					/>
					{isDesktopWindow && desktopSidebarPage ? null : chatVisible ? (
						<ChatCenter onPreviewFile={openFilePreview} terminalControl={desktopTerminalControl} searchTarget={searchTarget} onSearchTargetHandled={clearSearchTarget} />
					) : (
						<FeaturePage page={app.page as Exclude<AppPage, "chat">} isDesktopWindow={isDesktopWindow} />
					)}
					{chatVisible && !isDesktopWindow ? workspacePanel : null}
					<DesktopWindowChrome
						showWorkspaceControl={chatVisible}
						showSidebarControl={desktopSidebarPage}
						showNewChatControl={showNewChatControl}
						showChatHeader={chatVisible}
						showPageDragHeader={isDesktopWindow && notebookVisible}
						pageTitle={isDesktopWindow && notebookVisible && app.sidebarCollapsed ? t("notebook.title") : undefined}
						hasOpenConversation={hasOpenConversation}
						isDesktopWindow={isDesktopWindow}
						terminalControl={desktopTerminalControl}
						workspaceTabs={<WorkspacePreviewTabs resizing={workspaceResizing || sidebarResizing} />}
						workspaceMode={app.workspaceMode}
						workspaceFullLabel={t("workspace.full")}
						workspaceRestoreLabel={t("workspace.half")}
						onWorkspaceModeChange={setWorkspaceMode}
						sidebarCollapsed={app.sidebarCollapsed}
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
						onNavigateBack={() => window.history.back()}
						onNavigateForward={() => window.history.forward()}
						onToggleWorkspace={toggleWorkspace}
					/>
					{/* Only browser drawers need a dismiss scrim. Electron keeps its
						desktop sidebar below the scrim's layer even at narrow widths,
						so rendering it there would cover the sidebar and block clicks. */}
					{!isDesktopWindow && isNarrow && !app.sidebarCollapsed ? (
						<div
							className="app-layout-scrim"
							aria-hidden="true"
							onClick={() => appStore.setSidebarCollapsed(true)}
						/>
					) : null}
				</div>
			</InnoDndProvider>
			{app.settingsOpen ? <Suspense fallback={null}><SettingsOverlay /></Suspense> : null}
			{searchOpen ? <Suspense fallback={null}><SearchPanel onClose={() => setSearchOpen(false)} onNavigate={navigateFromSearch} /></Suspense> : null}
			<DesktopCloseConfirmModal />
			<NoticeHost />
			<PromptHost />
		</LayoutGroup>
	);
}

function SearchWindow() {
	const close = useCallback(() => window.innoDesktop?.closeSearchWindow(), []);
	const navigate = useCallback((result: SearchResult) => window.innoDesktop?.openSearchResult(result), []);
	const macTitlebarInset = new URL(window.location.href).searchParams.get("macTitlebar") === "1";
	return (
		<Suspense fallback={null}>
			<SearchPanel standalone macTitlebarInset={macTitlebarInset} onClose={close} onNavigate={navigate} />
		</Suspense>
	);
}

export function App() {
	const isSearchWindow = Boolean(window.innoDesktop) && new URL(window.location.href).searchParams.get("window") === "search";
	return isSearchWindow ? <SearchWindow /> : <MainApp />;
}
