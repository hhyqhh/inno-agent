import { useEffect } from "react";
import { type AppPage, useAppStore } from "../stores/app-store.js";
import {
	CHAT_BASELINE_WIDTH,
	CHAT_ONLY_BP,
	fitPanelLayout,
	getSidebarLayoutWidth,
	hasWorkbenchSidebar,
} from "../stores/app-layout.js";
import { isProgrammaticWindowExpanding } from "../stores/window-expansion.js";
import { applyLiveWorkspaceWidth, clearLiveWorkspaceWidth } from "./app-layout-vars.js";
import { subscribeLiveLayoutResizeEnd } from "./hooks.js";

const ACTIVE_OFFICE = ":is([data-pptx-viewport], .inno-pdf-scroll, .inno-word-editor):not([inert], :scope [inert] *)";

interface AppShellResizeOptions {
	/** Re-runs the fit whenever the page changes; the body itself reads stores imperatively. */
	page: AppPage;
	isDesktopWindow: boolean;
	setWorkbenchLayout: (hasRail: boolean) => void;
}

/**
 * At narrow widths keep the icon rail but fold the optional Chat panel so it
 * cannot squeeze the conversation. Browser sizing switches an open preview to a
 * full-width surface. We intentionally do not restore either column when the
 * window widens again; reopening a panel is an explicit user action. Also refit
 * an open workspace panel when the window narrows so chat is never squeezed
 * beside an oversized preview.
 */
export function useAppShellResize({ page, isDesktopWindow, setWorkbenchLayout }: AppShellResizeOptions) {
	useEffect(() => {
		let previousWidth = window.innerWidth;
		let resizeFrame = 0;
		let pendingWidth = previousWidth;
		let pendingWorkspaceWidth: number | null = null;
		const finishWindowResize = () => {
			if (pendingWorkspaceWidth === null) return;
			const width = pendingWorkspaceWidth;
			pendingWorkspaceWidth = null;
			const state = useAppStore.getState();
			if (state.page === "chat" && (state.workspaceMode === "half" || state.workspaceMode === "quarter")
				&& state.workspaceWidth !== width) {
				state.setWorkspaceWidth(width, undefined, false);
			}
			const layout = document.querySelector<HTMLElement>(".app-layout--desktop");
			if (layout && !document.body.classList.contains("workspace-resizing")) clearLiveWorkspaceWidth(layout);
		};
		let previousWorkbenchLayout = hasWorkbenchSidebar(previousWidth, isDesktopWindow);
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
			if (currentMode === "collapsed" || currentMode === "full") {
				finishWindowResize();
				return;
			}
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
				finishWindowResize();
				return;
			}
			if (fitted.sidebarCollapsed !== useAppStore.getState().sidebarCollapsed) {
				useAppStore.getState().setSidebarCollapsed(fitted.sidebarCollapsed);
			}
			const liveMode = fitted.workspaceMode;
			if (isDesktopWindow && document.body.hasAttribute("data-window-layout-resizing")
				&& !document.body.classList.contains("workspace-resizing")
				&& (liveMode === "half" || liveMode === "quarter")) {
				// setWorkspaceMode also clamps the stored width. Keep the initial
				// split as the upper bound through reversals past the 320px threshold.
				if (fitted.workspaceWidth === (pendingWorkspaceWidth ?? current.workspaceWidth)) return;
				const layout = document.querySelector<HTMLElement>(".app-layout--desktop");
				if (layout && (pendingWorkspaceWidth !== null || layout.querySelector(ACTIVE_OFFICE))) {
					pendingWorkspaceWidth = fitted.workspaceWidth;
					applyLiveWorkspaceWidth(layout, fitted.workspaceWidth, liveMode);
					return;
				}
			}
			if (fitted.workspaceMode !== useAppStore.getState().workspaceMode) {
				useAppStore.getState().setWorkspaceMode(fitted.workspaceMode);
			}
			if (fitted.workspaceWidth !== useAppStore.getState().workspaceWidth) {
				pendingWorkspaceWidth = null;
				useAppStore.getState().setWorkspaceWidth(fitted.workspaceWidth, undefined, false);
			}
		};
		const applyResize = () => {
			resizeFrame = 0;
			const width = pendingWidth;
			if (previousWidth === width) return;
			previousWidth = width;
			const nextWorkbenchLayout = hasWorkbenchSidebar(width, isDesktopWindow);
			if (nextWorkbenchLayout !== previousWorkbenchLayout) {
				previousWorkbenchLayout = nextWorkbenchLayout;
				setWorkbenchLayout(nextWorkbenchLayout);
			}
			// Do not fight an in-flight programmatic window expansion that has
			// already revealed the target panel into the growing window edge.
			if (isProgrammaticWindowExpanding()) return;
			enforceChatOnly();
			fitCurrentLayout();
		};
		const onResize = () => {
			pendingWidth = window.innerWidth;
			// Desktop resize events precede layout. Fit the shell now so its
			// document observer sees this frame's final width before paint.
			if (isDesktopWindow) {
				applyResize();
				return;
			}
			const activeHeavySurface = document.querySelector(ACTIVE_OFFICE);
			if (!activeHeavySurface) {
				applyResize();
				return;
			}
			if (resizeFrame === 0) resizeFrame = window.requestAnimationFrame(applyResize);
		};
		enforceChatOnly();
		fitCurrentLayout();
		const unsubscribeResizeEnd = subscribeLiveLayoutResizeEnd(finishWindowResize);
		window.addEventListener("resize", onResize);
		return () => {
			window.removeEventListener("resize", onResize);
			unsubscribeResizeEnd();
			if (resizeFrame) window.cancelAnimationFrame(resizeFrame);
			finishWindowResize();
		};
	}, [page, isDesktopWindow, setWorkbenchLayout]);
}
