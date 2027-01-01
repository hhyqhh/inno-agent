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
		const applyResize = () => {
			resizeFrame = 0;
			const width = pendingWidth;
			if (previousWidth === width) return;
			previousWidth = width;
			setWorkbenchLayout(hasWorkbenchSidebar(width, isDesktopWindow));
			// Do not fight an in-flight programmatic window expansion that has
			// already revealed the target panel into the growing window edge.
			if (isProgrammaticWindowExpanding()) return;
			enforceChatOnly();
			fitCurrentLayout();
		};
		const onResize = () => {
			pendingWidth = window.innerWidth;
			// Office engines have their own paginated layout. Let their ResizeObserver
			// coalesce the visual scale first, then refit the app once per frame.
			// Lightweight start/chat layouts retain the immediate breakpoint update.
			const activeHeavySurface = document.querySelector(":is([data-pptx-viewport], .inno-pdf-scroll, .inno-word-editor):not([inert], :scope [inert] *)");
			if (!activeHeavySurface) {
				applyResize();
				return;
			}
			if (resizeFrame === 0) resizeFrame = window.requestAnimationFrame(applyResize);
		};
		enforceChatOnly();
		fitCurrentLayout();
		window.addEventListener("resize", onResize);
		return () => {
			window.removeEventListener("resize", onResize);
			if (resizeFrame) window.cancelAnimationFrame(resizeFrame);
		};
	}, [page, isDesktopWindow, setWorkbenchLayout]);
}
