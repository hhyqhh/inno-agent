import { Component, useLayoutEffect, type ErrorInfo, type ReactNode, type RefObject } from "react";
import type { TFunction } from "i18next";
import { isDesktopApp } from "../platform/desktop-bridge.js";
import {
	DESKTOP_SPLIT_BORDER_WIDTH,
	getMaximumWorkspaceWidth,
	getSidebarLayoutWidth,
	hasWorkbenchSidebar,
	WORKSPACE_MIN_WIDTH,
	WORKSPACE_QUARTER_MIN_WIDTH,
} from "../stores/app-layout.js";
import { useAppStore, type WorkspaceMode } from "../stores/app-store.js";
import { isDynamicImportError, recoverFromDynamicImportError } from "../utils/dynamic-import-recovery.js";
import { createWebLogger } from "../utils/logger.js";
import { Button } from "./ui/index.js";

const workspacePanelLogger = createWebLogger("workspace-panel");

export interface WorkspaceResizeStart {
	pointerId: number;
	clientX: number;
	width: number;
}

export function clampResizeWidth(width: number, mode: WorkspaceMode, maxWidth: number): number {
	const minWidth = mode === "quarter" ? WORKSPACE_QUARTER_MIN_WIDTH : WORKSPACE_MIN_WIDTH;
	return Math.max(minWidth, Math.min(Math.max(minWidth, maxWidth), Math.round(width)));
}

export function getBrowserFullscreenWidth(panel: HTMLElement | null): number {
	// Narrow session drawers overlay both panes and consume none of their width.
	const layoutWidth = panel?.parentElement?.getBoundingClientRect().width || window.innerWidth;
	const appState = useAppStore.getState();
	const sidebarWidth = hasWorkbenchSidebar(window.innerWidth, false)
		? getSidebarLayoutWidth(appState.sidebarCollapsed, true, appState.sidebarWidth) : 0;
	return layoutWidth - sidebarWidth;
}

/** Keep the toolbar responsive while the moving panel clips a single HTML
 * viewport. Resizing an iframe each frame also lays out its entire document.
 * A reversal reuses the same width until the panel's slide actually settles. */
export function useHtmlSlideWidth(
	panelRef: RefObject<HTMLElement | null>,
	sliding: boolean,
	merged: boolean,
	activePreview: string | null | undefined,
) {
	useLayoutEffect(() => {
		const panel = panelRef.current;
		if (!sliding || !panel) return;
		const frame = panel.querySelector<HTMLIFrameElement>("iframe[data-workspace-html]:not([inert] *)");
		if (!frame) return;
		// The merged workbench already excludes the sidebar. Browser previews
		// can additionally reserve space for an internal file tree.
		const width = merged
			? (panel.parentElement?.clientWidth ?? 0) - panel.clientLeft
			: getBrowserFullscreenWidth(panel) - panel.clientLeft - (panel.clientWidth - frame.clientWidth);
		if (width <= 0) return;
		frame.style.width = `${width}px`;
		return () => { frame.style.removeProperty("width"); };
	}, [panelRef, sliding, merged, activePreview]);
}

export function getMaximumSplitWidth(mode: WorkspaceMode, viewportWidth = window.innerWidth): number {
	const appState = useAppStore.getState();
	return getMaximumWorkspaceWidth(
		viewportWidth,
		appState.sidebarCollapsed,
		mode,
		hasWorkbenchSidebar(viewportWidth, isDesktopApp()),
		appState.sidebarWidth,
	);
}

export function waitForWindowLayoutToSettle(): Promise<void> {
	if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") return Promise.resolve();
	return new Promise((resolve) => {
		window.requestAnimationFrame(() => {
			window.requestAnimationFrame(() => resolve());
		});
	});
}

export interface WorkspaceResizeBounds {
	top: number;
	right: number;
	bottom: number;
	widthOffset: number;
	layoutLeft: number;
	hasPptx: boolean;
	hasHeavyContent: boolean;
}

/** Snapshot panel/layout DOM references and geometry at the start of a workspace splitter drag. */
export function resolveWorkspaceResizeSnapshot(
	panel: HTMLElement | null,
	mode: WorkspaceMode,
	startWidth: number,
	bounds: DOMRect | undefined,
	hasPptx: boolean,
	hasHeavyContent: boolean,
) {
	const layout = panel?.closest<HTMLElement>(".app-layout") ?? null;
	const chrome = layout?.querySelector<HTMLElement>(":scope > .inno-window-chrome") ?? null;
	const workbench = panel?.parentElement?.classList.contains("inno-desktop-workbench") ? panel.parentElement : null;
	const fallbackChatPane = !workbench && layout && layout.children[1] instanceof HTMLElement
		&& layout.children[1] !== panel && !layout.children[1].classList.contains("inno-window-chrome")
		? layout.children[1]
		: null;
	const chatPane = workbench?.querySelector<HTMLElement>(":scope > .inno-desktop-chat-content") ?? fallbackChatPane;
	const resizeBounds: WorkspaceResizeBounds = {
		top: bounds?.top ?? 0,
		right: bounds?.width ? window.innerWidth - bounds.right : 0,
		bottom: bounds?.height ? window.innerHeight - bounds.bottom : 0,
		widthOffset: bounds?.width ? startWidth - bounds.width : 0,
		layoutLeft: layout?.getBoundingClientRect().left ?? 0,
		hasPptx,
		hasHeavyContent,
	};
	return { layout, chrome, chatPane, resizeBounds, mode };
}

/** Measure the toolbar drag plate bounds when a deferred preview crosses into chat. */
export function syncDeferredWorkspaceDragPlate(
	layout: HTMLElement,
	chrome: HTMLElement,
	edgeX: number,
	layoutLeft: number,
): void {
	let clusterLeft = edgeX - 4;
	for (const el of layout.querySelectorAll<HTMLElement>(".inno-conversation-header-actions, .inno-window-chrome-preview-terminal")) {
		const rect = el.getBoundingClientRect();
		if (rect.width > 0) clusterLeft = Math.min(clusterLeft, rect.left - 4);
	}
	const track = layout.querySelector<HTMLElement>(".inno-window-chrome-preview-tabs");
	const newTab = track?.querySelector<HTMLElement>(".inno-workspace-tabs > .inno-workspace-tabs-add, .inno-workspace-tabs > button:last-of-type");
	const trackRight = track?.getBoundingClientRect().right ?? edgeX + 11;
	const clusterRight = Math.min(newTab?.getBoundingClientRect().right ?? trackRight, trackRight) + 4;
	chrome.style.setProperty("--inno-drag-plate-left", `${clusterLeft - layoutLeft}px`);
	chrome.style.setProperty("--inno-drag-plate-width", `${Math.max(0, clusterRight - clusterLeft)}px`);
}

/** Measure a positive inner TabPanel width so mounted editors never get a 0px viewport while collapsed. */
export function measureWorkspaceTabPinWidth(panel: HTMLElement | null, fallbackWidth: number, merged: boolean): number {
	const currentWidth = panel?.querySelector<HTMLElement>(".inno-ui-tab-panel")?.getBoundingClientRect().width;
	return currentWidth || Math.max(1, fallbackWidth - (merged ? DESKTOP_SPLIT_BORDER_WIDTH : 0));
}

/** Write per-frame workspace drag CSS vars directly to pane hosts and chrome without React re-renders. */
export function writeWorkspaceDragVars(options: {
	layout: HTMLElement;
	chrome: HTMLElement;
	panel: HTMLElement | null;
	chatPane: HTMLElement | null;
	preview: HTMLElement | null;
	handle: HTMLElement | null;
	tooltipText: HTMLElement | null;
	bounds: WorkspaceResizeBounds;
	nextDragWidth: number;
	liveWidth: number;
	deferred: boolean;
	label: string;
}): void {
	const { layout, chrome, panel, chatPane, preview, handle, tooltipText, bounds, nextDragWidth, liveWidth, deferred, label } = options;
	const displayWidth = nextDragWidth - bounds.widthOffset;
	const edgeX = window.innerWidth - bounds.right - displayWidth;
	const layoutLeft = deferred ? layout.getBoundingClientRect().left : bounds.layoutLeft;
	chrome.style.setProperty("--inno-workspace-drag-width", `${nextDragWidth}px`);
	chrome.style.setProperty("--inno-workspace-drag-left", `${edgeX - layoutLeft}px`);
	const liveWidthPx = `${liveWidth}px`;
	panel?.style.setProperty("--inno-workspace-live-width", liveWidthPx);
	chatPane?.style.setProperty("--inno-workspace-live-width", liveWidthPx);
	if (deferred) chrome.style.setProperty("--inno-workspace-live-width", liveWidthPx);
	else chrome.style.removeProperty("--inno-workspace-live-width");
	if (!document.body.classList.contains("workspace-resizing")) document.body.classList.add("workspace-resizing");
	if (layout.hasAttribute("data-workspace-resize-overlay") !== deferred) layout.toggleAttribute("data-workspace-resize-overlay", deferred);
	if (preview) preview.style.width = `${displayWidth}px`;
	handle?.setAttribute("aria-valuenow", String(nextDragWidth));
	if (tooltipText && tooltipText.textContent !== label) tooltipText.textContent = label;
	if (deferred) syncDeferredWorkspaceDragPlate(layout, chrome, edgeX, layoutLeft);
}

/** Visually collapse the workspace panel during an active drag while keeping the gesture alive. */
export function applyWorkspaceDragCollapsedVars(
	layout: HTMLElement | null,
	chrome: HTMLElement | null,
	panel: HTMLElement | null,
	chatPane: HTMLElement | null,
	preview: HTMLElement | null,
	handle: HTMLElement | null,
	minWidth: number,
): void {
	layout?.removeAttribute("data-workspace-resize-overlay");
	layout?.setAttribute("data-workspace-drag-collapsed", "");
	panel?.style.setProperty("--inno-workspace-live-width", "0px");
	chatPane?.style.setProperty("--inno-workspace-live-width", "0px");
	chrome?.style.removeProperty("--inno-workspace-live-width");
	chrome?.style.setProperty("--inno-workspace-drag-width", "0px");
	chrome?.style.setProperty("--inno-workspace-drag-left", "calc(100% - 51px)");
	if (preview) {
		preview.style.opacity = "0";
		preview.style.visibility = "hidden";
	}
	handle?.setAttribute("aria-valuenow", String(minWidth));
}

/** Remove all transient workspace drag CSS custom properties and state attributes. */
export function clearWorkspaceDragVars(
	layout: HTMLElement | null,
	chrome: HTMLElement | null,
	panel: HTMLElement | null,
	chatPane: HTMLElement | null,
	preview: HTMLElement | null,
): void {
	layout?.removeAttribute("data-workspace-resize-overlay");
	layout?.removeAttribute("data-workspace-drag-collapsed");
	layout?.removeAttribute("data-workspace-drag-restoring");
	panel?.style.removeProperty("--inno-workspace-live-width");
	chatPane?.style.removeProperty("--inno-workspace-live-width");
	chrome?.style.removeProperty("--inno-workspace-live-width");
	chrome?.style.removeProperty("--inno-workspace-drag-width");
	chrome?.style.removeProperty("--inno-workspace-drag-left");
	chrome?.style.removeProperty("--inno-drag-plate-left");
	chrome?.style.removeProperty("--inno-drag-plate-width");
	if (preview) {
		preview.style.removeProperty("opacity");
		preview.style.removeProperty("visibility");
	}
}

export class WorkspaceContentErrorBoundary extends Component<
	{
		resetKey: string;
		onRetry(): void;
		t: TFunction;
		inline?: boolean;
		children: ReactNode;
	},
	{ error: Error | null }
> {
	state: { error: Error | null } = { error: null };

	static getDerivedStateFromError(error: Error) {
		return { error };
	}

	componentDidCatch(error: Error, info: ErrorInfo) {
		if (recoverFromDynamicImportError(error)) return;
		workspacePanelLogger.error("failed to render lazy content", error, info);
	}

	componentDidUpdate(prevProps: { resetKey: string }) {
		if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
			this.setState({ error: null });
		}
	}

	render() {
		if (this.state.error) {
			const { t, inline } = this.props;
			if (inline) {
				return (
					<div className="flex min-w-0 flex-1 items-center gap-2 text-xs text-[var(--inno-danger)]">
						<span className="truncate">{t("workspacePanel.loadFailed", "面板加载失败")}</span>
						<Button
							variant="ghost"
							size="xs"
							shape="pill"
							onClick={() => {
								if (isDynamicImportError(this.state.error)) {
									window.location.reload();
									return;
								}
								this.setState({ error: null });
								this.props.onRetry();
							}}
						>
							{t("workspacePanel.retryPanel", "重试面板")}
						</Button>
					</div>
				);
			}
			return (
				<div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
					<div className="text-sm font-medium text-[var(--inno-text)]">{t("workspacePanel.loadFailed", "面板加载失败")}</div>
					<div className="max-w-sm text-xs text-[var(--inno-text-muted)]">
						{t("workspacePanel.loadFailedHint", "请切换标签页，或关闭后重新打开面板重试。")}
					</div>
					{this.state.error.message ? (
						<div className="max-w-sm break-words text-xs text-[var(--inno-danger)]">
							{this.state.error.message}
						</div>
					) : null}
					<Button
						variant="primary"
						size="xs"
						shape="pill"
						onClick={() => {
							// A failed dynamic import is cached by the browser for the
							// current document. Re-mounting React.lazy with the same
							// specifier only returns the same rejected module promise;
							// reload the document so Vite can provide a fresh chunk graph.
							if (isDynamicImportError(this.state.error)) {
								window.location.reload();
								return;
							}
							this.setState({ error: null });
							this.props.onRetry();
						}}
					>
						{t("workspacePanel.retryPanel", "重试面板")}
					</Button>
					<Button
						variant="ghost"
						size="xs"
						className="underline underline-offset-2"
						onClick={() => window.location.reload()}
					>
						{t("workspacePanel.refreshPage", "刷新页面")}
					</Button>
				</div>
			);
		}
		return this.props.children;
	}
}
