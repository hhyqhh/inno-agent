import { Component, lazy, memo, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ErrorInfo, type ReactNode } from "react";
import { createPortal, flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Maximize2, Minimize2, Terminal as TerminalIcon } from "lucide-react";
import { getDesktopBridge, isDesktopApp } from "../platform/desktop-bridge.js";
import { DESKTOP_SPLIT_BORDER_WIDTH, getEffectiveWorkspaceWidth, getMaximumWorkspaceWidth, getSidebarLayoutWidth, hasWorkbenchSidebar, WORKSPACE_MAX_WIDTH, WORKSPACE_MIN_WIDTH, WORKSPACE_QUARTER_MIN_WIDTH } from "../stores/app-layout.js";
import { useAppStore, type WorkspaceMode } from "../stores/app-store.js";
import { useSettingsStore } from "../stores/settings-store.js";
import { useSessionsStore } from "../stores/sessions-store.js";
import { useTerminalStore } from "../stores/terminal-store.js";
import { useWorkspaceStore } from "../stores/workspace-store.js";
import { ensureWindowForPanel } from "../stores/window-expansion.js";
import { createWebLogger } from "../utils/logger.js";
import { isReducedMotionPreferred } from "../utils/reduce-motion.js";

const workspacePanelLogger = createWebLogger("workspace-panel");
import {
	Button,
	IconButton,
	RESIZE_COLLAPSE_THRESHOLD,
	Tooltip,
	TabPanel,
	WorkspacePanelSkeleton,
	getTabTriggerId,
} from "./ui/index.js";
import { STREAMING_PREVIEW_TAB, WORKSPACE_PREVIEW_TABS_ID, WorkspacePreviewTabs } from "./WorkspacePreviewTabs.js";
import { BtwDockedPanel } from "./BtwPanel.js";
import { TerminalDockedPanel } from "./terminal/TerminalDrawer.js";
import { isDynamicImportError, recoverFromDynamicImportError } from "../utils/dynamic-import-recovery.js";

interface WorkspacePanelProps {
	mode: WorkspaceMode;
	width?: number;
	showFileTree?: boolean;
	merged?: boolean;
	showTerminalToggle?: boolean;
	conversationVisible?: boolean;
	onModeChange(mode: WorkspaceMode): void;
	onWidthChange(width: number): void;
	onResizingChange?(resizing: boolean): void;
	onPreviewFile(width: number): void | Promise<void>;
}

interface WorkspaceResizeStart {
	pointerId: number;
	clientX: number;
	width: number;
}

const RESIZE_FULLSCREEN_THRESHOLD = 24;
// Editors stay mounted under inert containers when another tab is selected.
const ACTIVE_PPTX_VIEWPORT = "[data-pptx-viewport]:not([inert] *)";

function clampResizeWidth(width: number, mode: WorkspaceMode, maxWidth: number): number {
	const minWidth = mode === "quarter" ? WORKSPACE_QUARTER_MIN_WIDTH : WORKSPACE_MIN_WIDTH;
	return Math.max(minWidth, Math.min(Math.max(minWidth, maxWidth), Math.round(width)));
}

function getBrowserFullscreenWidth(panel: HTMLElement | null): number {
	// Narrow session drawers overlay both panes and consume none of their width.
	const layoutWidth = panel?.parentElement?.getBoundingClientRect().width || window.innerWidth;
	const appState = useAppStore.getState();
	const sidebarWidth = hasWorkbenchSidebar(window.innerWidth, false)
		? getSidebarLayoutWidth(appState.sidebarCollapsed, true, appState.sidebarWidth) : 0;
	return layoutWidth - sidebarWidth;
}

function getMaximumSplitWidth(mode: WorkspaceMode, viewportWidth = window.innerWidth): number {
	const appState = useAppStore.getState();
	return getMaximumWorkspaceWidth(viewportWidth, appState.sidebarCollapsed, mode,
		hasWorkbenchSidebar(viewportWidth, isDesktopApp()), appState.sidebarWidth);
}

function waitForWindowLayoutToSettle(): Promise<void> {
	if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") return Promise.resolve();
	return new Promise((resolve) => {
		window.requestAnimationFrame(() => {
			window.requestAnimationFrame(() => resolve());
		});
	});
}

class WorkspaceContentErrorBoundary extends Component<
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

type PanelSurface = "preview" | "btw" | "terminal";

// Keep the default lazy wrapper at module scope so remounting after switching
// away from btw/terminal never resets React.lazy state and flashes the skeleton.
const DefaultWorkspaceBrowser = lazy(() => import("./WorkspaceBrowser.js").then((mod) => ({ default: mod.WorkspaceBrowser })));

// Drag tooltip updates must not reconcile the file tree and office editor.
// Their own store subscriptions still deliver content/selection changes.
const WorkspaceBrowserContent = memo(function WorkspaceBrowserContent({
	Browser,
	onPreviewFile,
	showFileTree,
}: {
	Browser: typeof DefaultWorkspaceBrowser;
	onPreviewFile: WorkspacePanelProps["onPreviewFile"];
	showFileTree: boolean;
}) {
	return (
		<Suspense fallback={<WorkspaceContentFallback />}>
			<Browser variant={showFileTree ? "workspace" : "preview"} onPreviewFile={onPreviewFile} />
		</Suspense>
	);
});

function WorkspaceContentFallback() {
	return <WorkspacePanelSkeleton />;
}

function WorkspacePanelContent({ mode, width, onModeChange, onWidthChange, onResizingChange, onPreviewFile, showFileTree = true, merged = false, showTerminalToggle = true, conversationVisible = false }: WorkspacePanelProps) {
	const { t } = useTranslation();
	const resolvedWidth = width ?? useAppStore.getState().workspaceWidth;
	const [isResizing, setIsResizing] = useState(false);
	const [settledWidth, setSettledWidth] = useState<number | string | null>(null);
	// CSS moves the strip during a splitter gesture, including native expansion
	// after release. Disable its Motion projection for that whole interval:
	// hiding transforms in CSS left old projection offsets ready to reappear.
	useLayoutEffect(() => {
		onResizingChange?.(isResizing);
		return () => onResizingChange?.(false);
	}, [isResizing, onResizingChange]);
	const panelRef = useRef<HTMLElement | null>(null);
	const layoutRef = useRef<HTMLElement | null>(null);
	const resizeHandleRef = useRef<HTMLButtonElement | null>(null);
	const resizePreviewRef = useRef<HTMLDivElement | null>(null);
	const resizeTooltipTextRef = useRef<HTMLSpanElement | null>(null);
	const resizeChromeRef = useRef<HTMLElement | null>(null);
	const resizeBoundsRef = useRef({ top: 0, right: 0, bottom: 0, widthOffset: 0, layoutLeft: 0, hasPptx: false });
	const [resizeFullscreenReady, setResizeFullscreenReady] = useState(false);
	const resizeFullscreenReadyRef = useRef(false);
	const resizeDragWidthRef = useRef(resolvedWidth);
	const resizeRequestedWidthRef = useRef<number | null>(null);
	const resizeStartRef = useRef<WorkspaceResizeStart | null>(null);
	const resizePreviewWidthRef = useRef<number | null>(null);
	const resizeLiveWidthRef = useRef<number | null>(null);
	const resizeMaxWidthRef = useRef(WORKSPACE_MAX_WIDTH);
	const resizeCommitGenerationRef = useRef(0);
	const [contentRetryKey, setContentRetryKey] = useState(0);
	const [hasOpenedWorkspace, setHasOpenedWorkspace] = useState(mode !== "collapsed");
	const retryContent = useCallback(() => setContentRetryKey((key) => key + 1), []);

	const formatResizeLabel = useCallback((dragWidth: number, fullscreenReady: boolean) => {
		if (fullscreenReady) return t("workspace.releaseToFullscreen");
		const displayW = dragWidth - resizeBoundsRef.current.widthOffset;
		const appState = useAppStore.getState();
		const contentW = Math.max(1, window.innerWidth - getSidebarLayoutWidth(appState.sidebarCollapsed, hasWorkbenchSidebar(window.innerWidth, isDesktopApp()), appState.sidebarWidth));
		return `${t("workspace.resize")} (${Math.min(100, Math.round(displayW / contentW * 100))}%)`;
	}, [t]);
	// Keep writeDragGeometry referentially stable so re-renders (e.g. fullscreen
	// threshold toggle) never tear down the active drag effect and clear CSS vars.
	const formatResizeLabelRef = useRef(formatResizeLabel);
	formatResizeLabelRef.current = formatResizeLabel;

	// CSS owns transient drag widths. Calling onWidthChange or setState on every
	// frame re-rendered WorkspacePanel + Radix Tooltip at 60fps and janked PPT
	// dragging. Update DOM geometry, aria-valuenow and tooltip text directly via
	// refs during pointermove; commit through the owner only on release.
	const writeDragGeometry = useCallback((nextDragWidth: number) => {
		const layout = layoutRef.current;
		if (!layout) return;
		resizeDragWidthRef.current = nextDragWidth;
		const displayWidth = nextDragWidth - resizeBoundsRef.current.widthOffset;
		const edgeX = window.innerWidth - resizeBoundsRef.current.right - displayWidth;
		const deferred = resizePreviewWidthRef.current !== null;
		// The root origin is stable within a gesture (refreshed on window resize).
		// Only the visible deferred plate needs fresh layout measurements. Keep
		// that root read before writes to avoid an extra forced layout there too.
		const layoutLeft = deferred ? layout.getBoundingClientRect().left : resizeBoundsRef.current.layoutLeft;
		const chrome = resizeChromeRef.current ?? layout;
		// Safe-area moves always drive the live layout width directly, including
		// PPT (whose inner viewport stays pinned via settledWidth to avoid
		// per-frame SVG/iframe reflows).
		const liveWidth = resizeLiveWidthRef.current ?? nextDragWidth;
		// Only the toolbar consumes the changing drag coordinates. Writing
		// them on the layout root invalidated styles in the SVG and chat trees.
		chrome.style.setProperty("--inno-workspace-drag-width", `${nextDragWidth}px`);
		chrome.style.setProperty("--inno-workspace-drag-left", `${edgeX - layoutLeft}px`);
		layout.style.setProperty("--inno-workspace-live-width", `${liveWidth}px`);
		// Enable drag selectors only after every coordinate exists. The same
		// owner removes the selectors before deleting their variables below.
		document.body.classList.add("workspace-resizing");
		layout.toggleAttribute("data-workspace-resize-overlay", deferred);
		const preview = resizePreviewRef.current;
		if (preview) preview.style.width = `${displayWidth}px`;
		resizeHandleRef.current?.setAttribute("aria-valuenow", String(nextDragWidth));
		const nextLabel = formatResizeLabelRef.current(nextDragWidth, resizeFullscreenReadyRef.current);
		if (resizeTooltipTextRef.current && resizeTooltipTextRef.current.textContent !== nextLabel) {
			resizeTooltipTextRef.current.textContent = nextLabel;
		}
		// During ordinary live resizing the plate is hidden. Measuring it here
		// used to force a document layout immediately after every width write.
		if (!deferred) return;
		// Measure the controls without changing the tab track's layout. Padding
		// the track to paint a plate both covered its earlier siblings and let
		// long tab lists run into the fixed window buttons (the narrow case).
		// Only a deferred preview crosses the actual chat boundary; CSS reveals
		// the sibling plate then. These reads follow this frame's position write.
		{
			let clusterLeft = edgeX - 4;
			for (const el of layout.querySelectorAll<HTMLElement>(".inno-conversation-header-actions, .inno-window-chrome-preview-terminal")) {
				const rect = el.getBoundingClientRect();
				if (rect.width > 0) clusterLeft = Math.min(clusterLeft, rect.left - 4);
			}
			const track = layout.querySelector<HTMLElement>(".inno-window-chrome-preview-tabs");
			// Target the trailing "+" button explicitly; a leading vertical-tabs
			// trigger button also sits directly under .inno-workspace-tabs.
			const newTab = track?.querySelector<HTMLElement>(".inno-workspace-tabs > .inno-workspace-tabs-add, .inno-workspace-tabs > button:last-of-type");
			const trackRight = track?.getBoundingClientRect().right ?? edgeX + 11;
			const clusterRight = Math.min(newTab?.getBoundingClientRect().right ?? trackRight, trackRight) + 4;
			chrome.style.setProperty("--inno-drag-plate-left", `${clusterLeft - layoutLeft}px`);
			chrome.style.setProperty("--inno-drag-plate-width", `${Math.max(0, clusterRight - clusterLeft)}px`);
		}
	}, []);

	const clearDragGeometry = useCallback(() => {
		// React batches the end state, so passive-effect cleanup can run later.
		// Deleting drag-left while .workspace-resizing still matched made left
		// invalid (auto): the right-anchored tab strip flashed at the far right.
		document.body.classList.remove("workspace-resizing");
		resizeBoundsRef.current.hasPptx = false;
		const layout = layoutRef.current;
		const chrome = resizeChromeRef.current ?? layout;
		layout?.removeAttribute("data-workspace-resize-overlay");
		layout?.style.removeProperty("--inno-workspace-live-width");
		chrome?.style.removeProperty("--inno-workspace-drag-width");
		chrome?.style.removeProperty("--inno-workspace-drag-left");
		chrome?.style.removeProperty("--inno-drag-plate-left");
		chrome?.style.removeProperty("--inno-drag-plate-width");
	}, []);

	const activePreview = useWorkspaceStore((s) => (s.streamingPreview ? STREAMING_PREVIEW_TAB : s.activePreviewPath));
	const activeSurface = useWorkspaceStore((s) => s.activeSurface);
	const terminalOpen = useTerminalStore((s) =>
		!merged
			? s.drawerOpen || (activeSurface === "terminal" && s.dockedTabs.length > 0)
			: false,
	);
	// While activeSurface === "conversation" hides the fullscreen panel, keep rendering
	// the surface the user just left instead of falling through to WorkspaceBrowser and
	// cross-fading WorkspacePanelSkeleton over the main chat during the opacity exit.
	const [lastPanelSurface, setLastPanelSurface] = useState<PanelSurface>(
		activeSurface === "conversation" ? "preview" : activeSurface,
	);
	if (activeSurface !== "conversation" && activeSurface !== lastPanelSurface) {
		setLastPanelSurface(activeSurface);
	}
	const renderedSurface = activeSurface === "conversation" ? lastPanelSurface : activeSurface;
	// Scope manual-retry lazy wrappers to WorkspacePanelContent so toggling btw/terminal
	// while contentRetryKey > 0 also avoids creating a fresh uninitialized lazy wrapper.
	const browserComponent = useMemo(
		() => (contentRetryKey === 0
			? DefaultWorkspaceBrowser
			: lazy(() => import("./WorkspaceBrowser.js").then((mod) => ({ default: mod.WorkspaceBrowser })))),
		[contentRetryKey],
	);
	const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
	const hasOpenConversation = useSessionsStore(
		(s) => Boolean(s.currentSessionId) && !s.isWelcomeView(),
	);
	// Match SessionSidebar/DesktopWorkbench: never mark the workspace panel
	// inert when there is no active conversation (e.g. welcome view).
	const conversationActive = merged && mode === "full" && activeSurface === "conversation" && hasOpenConversation;
	const errorBoundaryResetKey = `${activeSurface}:${activeWorkspaceId ?? ""}:${activePreview ?? ""}:${contentRetryKey}`;

	const commitWorkspaceWidth = useCallback((nextWidth: number, fullscreen = false, animatePptxLanding = false) => {
		const panel = panelRef.current;
		flushSync(() => {
			if (fullscreen) {
				// Drag-to-fullscreen is a mode gesture (matching drag-to-collapse):
				// preserve the pre-drag split width so restoring from fullscreen or
				// cold-starting later never inherits the clamped max width.
				onModeChange("full");
				return;
			}
			if (animatePptxLanding && panel && !isReducedMotionPreferred()) {
				// Keep the PPT canvas pinned while the panel slides into its
				// post-expansion width so PPTist resizes once on landing.
				const inset = panel.clientLeft || (merged ? DESKTOP_SPLIT_BORDER_WIDTH : 0);
				setSettledWidth(`max(${panel.clientWidth}px, calc(var(--workspace-w) - ${inset}px))`);
			} else {
				// Direct safe-area release: the panel is already at nextWidth,
				// so release any drag-time PPT pin immediately to adapt once.
				setSettledWidth(null);
			}
			onWidthChange(nextWidth);
		});
	}, [merged, onModeChange, onWidthChange]);

	const commitResize = useCallback(async (nextWidth: number) => {
		const generation = ++resizeCommitGenerationRef.current;
		const hasPptx = resizeBoundsRef.current.hasPptx;
		try {
			// Growing right cancelled the panel's leftward move. Keep the native
			// right edge anchored so the released preview is also the body landing.
			await ensureWindowForPanel("right", nextWidth, mode, { preserveRightEdge: true });
			// Native expansion may emit a second resize/fit event. Keep the preview
			// visible throughout, then remove .workspace-resizing right before
			// committing the target width so CSS width transitions are not
			// suppressed by `.workspace-resizing { transition: none }`.
			await waitForWindowLayoutToSettle();
			if (generation !== resizeCommitGenerationRef.current) return;
			const liveWidth = resizeLiveWidthRef.current;
			clearDragGeometry();
			commitWorkspaceWidth(nextWidth, false, hasPptx && liveWidth !== nextWidth);
		} finally {
			if (generation === resizeCommitGenerationRef.current) {
				resizePreviewWidthRef.current = null;
				resizeLiveWidthRef.current = null;
				clearDragGeometry();
				setIsResizing(false);
			}
		}
	}, [clearDragGeometry, commitWorkspaceWidth, mode]);

	// A pending native resize must not commit into a closed/replaced panel.
	useEffect(() => {
		resizeStartRef.current = null;
		resizePreviewWidthRef.current = null;
		resizeLiveWidthRef.current = null;
		clearDragGeometry();
		setIsResizing(false);
		return () => { resizeCommitGenerationRef.current += 1; };
	}, [clearDragGeometry, mode]);

	useEffect(() => {
		if (!isResizing) return;

		let frame = 0;
		let latestClientX = 0;
		const cancelPendingMove = () => {
			if (frame !== 0) {
				cancelAnimationFrame(frame);
				frame = 0;
			}
		};
		const finishResize = (commit: boolean, collapse = false) => {
			cancelPendingMove();
			const start = resizeStartRef.current;
			if (!start) return;
			if (collapse && resizeHandleRef.current?.hasPointerCapture?.(start.pointerId)) {
				resizeHandleRef.current.releasePointerCapture(start.pointerId);
			}
			const deferredWidth = commit ? resizePreviewWidthRef.current : null;
			const nextWidth = resizeLiveWidthRef.current ?? start.width;
			const fullscreen = commit && resizeRequestedWidthRef.current !== null
				&& resizeRequestedWidthRef.current >= resizeMaxWidthRef.current + RESIZE_FULLSCREEN_THRESHOLD;
			resizeStartRef.current = null;
			resizeRequestedWidthRef.current = null;
			resizeMaxWidthRef.current = WORKSPACE_MAX_WIDTH;
			resizeFullscreenReadyRef.current = false;
			setResizeFullscreenReady(false);
			if (!fullscreen && deferredWidth !== null) {
				// The gesture ended, but its geometry stays until commitResize has
				// handed it to the real panel. Further pointer moves are ignored.
				void commitResize(deferredWidth);
			} else {
				// Clear .workspace-resizing (which sets transition: none) BEFORE
				// committing the final width so any post-release transition is not
				// swallowed.
				resizePreviewWidthRef.current = null;
				resizeLiveWidthRef.current = null;
				clearDragGeometry();
				if (collapse) {
					flushSync(() => { setSettledWidth(null); onModeChange("collapsed"); setIsResizing(false); });
					return;
				}
				if (commit) commitWorkspaceWidth(nextWidth, fullscreen, false);
				else setSettledWidth(null);
				setIsResizing(false);
			}
		};
		// Pointer events arrive at the input device's rate, faster than frames;
		// apply at most one local layout update per frame. The release lands on the pointer's
		// final position synchronously.
		const applyMove = (clientX: number) => {
			frame = 0;
			const start = resizeStartRef.current;
			if (!start) return;
			const maxWidth = resizeMaxWidthRef.current;
			const minWidth = mode === "quarter" ? WORKSPACE_QUARTER_MIN_WIDTH : WORKSPACE_MIN_WIDTH;
			// Clamping discards the overshoot; retain requested width for fullscreen
			// on release, while over-dragging past minWidth collapses immediately.
			const requestedWidth = start.width + start.clientX - clientX;
			if (requestedWidth <= minWidth - RESIZE_COLLAPSE_THRESHOLD) { finishResize(false, true); return; }
			resizeRequestedWidthRef.current = requestedWidth;
			const nextFullscreenReady = requestedWidth >= maxWidth + RESIZE_FULLSCREEN_THRESHOLD;
			if (resizeFullscreenReadyRef.current !== nextFullscreenReady) {
				resizeFullscreenReadyRef.current = nextFullscreenReady;
				setResizeFullscreenReady(nextFullscreenReady);
			}
			const nextWidth = clampResizeWidth(requestedWidth, mode, maxWidth);
			const directMaxWidth = Math.max(
				start.width,
				getMaximumSplitWidth(mode),
			);
			const deferred = nextWidth > directMaxWidth;
			if (deferred) {
				// The preview edge is the fallback for widths that cannot be
				// applied to the live layout yet.
				resizePreviewWidthRef.current = nextWidth;
			} else {
				// Keep the workspace attached to the pointer while the current
				// window has room for it.
				resizePreviewWidthRef.current = null;
				resizeLiveWidthRef.current = nextWidth;
			}
			writeDragGeometry(nextWidth);
		};
		const handlePointerMove = (event: PointerEvent) => {
			const start = resizeStartRef.current;
			if (!start || event.pointerId !== start.pointerId) return;
			event.preventDefault();
			latestClientX = event.clientX;
			if (frame === 0) frame = requestAnimationFrame(() => applyMove(latestClientX));
		};
		const handlePointerUp = (event: PointerEvent) => {
			if (resizeStartRef.current?.pointerId !== event.pointerId) return;
			cancelPendingMove();
			applyMove(event.clientX);
			finishResize(true);
		};
		const handlePointerCancel = (event: PointerEvent) => {
			if (resizeStartRef.current?.pointerId !== event.pointerId) return;
			finishResize(false);
		};
		const handleLostPointerCapture = (event: PointerEvent) => {
			// Chromium can drop capture with the button still pressed. The host
			// continues to receive the gesture while iframe hit testing is off.
			if (resizeBoundsRef.current.hasPptx && event.buttons === 0) handlePointerCancel(event);
		};
		const handleWindowBlur = () => finishResize(false);
		const handleKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") finishResize(false);
		};
		const handleWindowResize = () => {
			resizeBoundsRef.current.layoutLeft = layoutRef.current?.getBoundingClientRect().left ?? 0;
			// Left expansion moves the window origin. Recompute local coordinates
			// so toolbar, preview and the stationary screen-space right edge agree.
			if (!resizeStartRef.current && resizePreviewWidthRef.current !== null) {
				const targetWidth = resizePreviewWidthRef.current;
				// Let the body catch up as native space becomes available rather
				// than leaving it frozen until the entire expansion has finished.
				resizeLiveWidthRef.current = Math.min(targetWidth, getMaximumSplitWidth(mode));
				writeDragGeometry(targetWidth);
			}
		};

		window.addEventListener("pointermove", handlePointerMove);
		window.addEventListener("pointerup", handlePointerUp);
		window.addEventListener("pointercancel", handlePointerCancel);
		window.addEventListener("lostpointercapture", handleLostPointerCapture);
		window.addEventListener("blur", handleWindowBlur);
		window.addEventListener("keydown", handleKeyDown);
		window.addEventListener("resize", handleWindowResize);
		return () => {
			cancelPendingMove();
			// Unmounting mid-drag must not strand the vars on the layout root;
			// regular endings already cleared them in finishResize.
			clearDragGeometry();
			window.removeEventListener("pointermove", handlePointerMove);
			window.removeEventListener("pointerup", handlePointerUp);
			window.removeEventListener("pointercancel", handlePointerCancel);
			window.removeEventListener("lostpointercapture", handleLostPointerCapture);
			window.removeEventListener("blur", handleWindowBlur);
			window.removeEventListener("keydown", handleKeyDown);
			window.removeEventListener("resize", handleWindowResize);
		};
	}, [clearDragGeometry, commitResize, commitWorkspaceWidth, isResizing, mode, onModeChange, writeDragGeometry]);

	// Keep the workspace browser mounted after its first open. Collapsing the
	// panel should hide it, not restart its tree/preview lifecycle on reopen.
	// Do not auto-open a start page here: start pages are only opened when the
	// user explicitly opens an empty workspace or clicks "+".
	useEffect(() => {
		if (mode !== "collapsed") setHasOpenedWorkspace(true);
	}, [mode]);

	const startResize = useCallback((event: React.PointerEvent<HTMLButtonElement>) => {
		if (event.button !== 0 || resizeStartRef.current) return;
		event.preventDefault();
		// Invalidate a previous asynchronous commit if the user starts another
		// resize before a host-window expansion has finished.
		resizeCommitGenerationRef.current += 1;
		const panel = panelRef.current;
		const bounds = panel?.getBoundingClientRect();
		const hasPptx = Boolean(panel?.querySelector(ACTIVE_PPTX_VIEWPORT));
		const animatingPptx = hasPptx && settledWidth !== null && Boolean(bounds?.width);
		// A second drag grabs the visible edge while the previous release is
		// still animating. Starting at the saved target would jump on press.
		const renderedWidth = animatingPptx && bounds ? bounds.width : (width ?? useAppStore.getState().workspaceWidth);
		const layoutMaxWidth = getMaximumSplitWidth(mode);
		const liveWidth = resizeLiveWidthRef.current ?? renderedWidth;
		const startWidth = clampResizeWidth(liveWidth, mode, Math.max(liveWidth, layoutMaxWidth));
		resizeMaxWidthRef.current = Math.max(startWidth, layoutMaxWidth);
		layoutRef.current = panel?.closest<HTMLElement>(".app-layout") ?? null;
		resizeChromeRef.current = layoutRef.current?.querySelector<HTMLElement>(":scope > .inno-window-chrome") ?? null;
		resizeBoundsRef.current = {
			top: bounds?.top ?? 0,
			right: bounds?.width ? window.innerWidth - bounds.right : 0,
			bottom: bounds?.height ? window.innerHeight - bounds.bottom : 0,
			widthOffset: bounds?.width ? startWidth - bounds.width : 0,
			layoutLeft: layoutRef.current?.getBoundingClientRect().left ?? 0,
			hasPptx,
		};
		// Pin PPT's inner content width during the drag so the outer shell and
		// chat column resize live at 60fps while the PPT SVG/iframe avoids
		// per-frame reflows and re-rasterization.
		if (hasPptx) {
			const inset = panel?.clientLeft ?? 0;
			const pinnedPx = panel?.clientWidth && panel.clientWidth > 0
				? panel.clientWidth
				: Math.max(1, startWidth - inset);
			setSettledWidth(pinnedPx);
		}
		resizeDragWidthRef.current = startWidth;
		resizeStartRef.current = {
			pointerId: event.pointerId,
			clientX: event.clientX,
			width: startWidth,
		};
		resizePreviewWidthRef.current = null;
		resizeLiveWidthRef.current = startWidth;
		resizeRequestedWidthRef.current = null;
		resizeFullscreenReadyRef.current = false;
		writeDragGeometry(startWidth);
		setResizeFullscreenReady(false);
		setIsResizing(true);
		if (event.currentTarget.setPointerCapture) {
			event.currentTarget.setPointerCapture(event.pointerId);
		}

		// A splitter release anchors the native right edge. Only left-side room
		// is usable; counting right-side room offered a preview the body could
		// never reach without jumping back when the window grew to the right.
		// When narrowWindowPanelMode is "direct", automatic native expansion is
		// disabled (see window-expansion.ts), so skip capacity lookup and keep
		// the drag capped at the current window's split limit.
		const allowsWindowExpansion = useSettingsStore.getState().settings?.ui?.narrowWindowPanelMode !== "direct";
		const getWindowWidthCapacity = allowsWindowExpansion ? getDesktopBridge()?.getWindowWidthCapacity : undefined;
		if (getWindowWidthCapacity) {
			void getWindowWidthCapacity("left").catch(() => 0).then((leftCapacity) => {
				const active = resizeStartRef.current;
				if (!active || active.pointerId !== event.pointerId) return;
				const expandedViewportWidth = window.innerWidth
					+ Math.max(0, Math.round(leftCapacity));
				resizeMaxWidthRef.current = Math.min(
					WORKSPACE_MAX_WIDTH,
					Math.max(
						resizeMaxWidthRef.current,
						getMaximumSplitWidth(mode, expandedViewportWidth),
					),
				);
				const maxWidth = resizeMaxWidthRef.current;
				const nextFullscreenReady = resizeRequestedWidthRef.current !== null
					&& resizeRequestedWidthRef.current >= maxWidth + RESIZE_FULLSCREEN_THRESHOLD;
				if (resizeFullscreenReadyRef.current !== nextFullscreenReady) {
					resizeFullscreenReadyRef.current = nextFullscreenReady;
					setResizeFullscreenReady(nextFullscreenReady);
				}
			});
		}
	}, [merged, mode, settledWidth, width, writeDragGeometry]);

	const collapsed = mode === "collapsed";
	// The document engine (WordEditor stays mounted through collapse) relayouts
	// for every width the open slide animates through — heavy per-frame jank and
	// degenerate-canvas artifacts (a black edge line). Pin the content to the
	// final panel width for the duration of the slide: the engine lays out once,
	// the panel clips the over-wide content while sliding (no white pane), and
	// releasing the pin at the settled width changes nothing. Render-phase state
	// so the pin lands in the same commit as the mode flip — the engine's first
	// laid-out frame must never be width 0.
	const previousModeRef = useRef(mode);
	if (previousModeRef.current !== mode) {
		const previousMode = previousModeRef.current;
		previousModeRef.current = mode;
		const panel = panelRef.current;
		if (previousMode === "collapsed") {
			// `.workspace-panel--merged` is full-bleed with a 1px border-left, so its
			// settled inner TabPanel width is `workspaceWidth - DESKTOP_SPLIT_BORDER_WIDTH`.
			const inset = merged && mode !== "full" ? DESKTOP_SPLIT_BORDER_WIDTH : 0;
			const appState = useAppStore.getState();
			if (mode === "full") {
				const openWidth = merged
					? window.innerWidth - getSidebarLayoutWidth(appState.sidebarCollapsed, true, appState.sidebarWidth)
					: getBrowserFullscreenWidth(panel) - (panel?.clientLeft ?? 0);
				setSettledWidth(openWidth > 0 ? openWidth : null);
			} else {
				setSettledWidth(Math.max(0, getEffectiveWorkspaceWidth(appState.workspaceWidth, mode) - inset));
			}
		} else if (collapsed) {
			// display:none on close gave the still-mounted DOCX engine a zero
			// viewport; reopening invalidated its paint/zoom caches and produced
			// a black edge plus a burst of work. Keep its last positive viewport
			// while the owner clips/hides it, including rapid close/open reversals.
			const currentWidth = panelRef.current?.querySelector<HTMLElement>(".inno-ui-tab-panel")?.getBoundingClientRect().width;
			setSettledWidth(currentWidth && currentWidth > 0 ? currentWidth : settledWidth ?? Math.max(1, resolvedWidth - (merged ? DESKTOP_SPLIT_BORDER_WIDTH : 0)));
		} else if (mode === "full" || previousMode === "full") {
			if (panel?.querySelector(ACTIVE_PPTX_VIEWPORT) && !isReducedMotionPreferred()) {
				// PPTist resizes its canvas for each iframe width change. Keep the
				// fullscreen content width while the workbench clips the moving panel.
				const fullWidth = (merged ? panel?.parentElement?.getBoundingClientRect().width ?? 0
					: getBrowserFullscreenWidth(panel)) - (panel?.clientLeft ?? 0);
				setSettledWidth(fullWidth > 0 ? fullWidth : null);
			}
		}
	}
	useEffect(() => {
		// Keep the drag-time PPT pin active until the gesture finishes.
		if (settledWidth === null || mode === "collapsed" || isResizing) return;
		const panel = panelRef.current;
		const onEnd = (event: TransitionEvent) => {
			if (!panel || event.target !== panel || event.propertyName !== "width") return;
			if (!merged) {
				// A quick maximize/restore can deliver the old width event after
				// the new slide starts. Keep the canvas pinned until its new edge lands.
				const targetWidth = mode === "full" ? getBrowserFullscreenWidth(panel) : getEffectiveWorkspaceWidth(width ?? useAppStore.getState().workspaceWidth, mode);
				if (Math.abs(panel.getBoundingClientRect().width - targetWidth) > 1) return;
			}
			panel.removeEventListener("transitionend", onEnd);
			window.clearTimeout(fallback);
			setSettledWidth(null);
		};
		// Fallback for contexts without a running width transition (reduced
		// motion, an interrupted slide): never strand the pinned width.
		const fallback = window.setTimeout(() => {
			panel?.removeEventListener("transitionend", onEnd);
			setSettledWidth(null);
		}, 260);
		panel?.addEventListener("transitionend", onEnd);
		return () => {
			panel?.removeEventListener("transitionend", onEnd);
			window.clearTimeout(fallback);
		};
	}, [settledWidth, mode, isResizing, merged, width]);
	const shouldMountContent = hasOpenedWorkspace || !collapsed;
	const displayWidth = isResizing ? resizeDragWidthRef.current - resizeBoundsRef.current.widthOffset : resolvedWidth;
	const resizeLabel = formatResizeLabel(isResizing ? resizeDragWidthRef.current : resolvedWidth, resizeFullscreenReady);
	// Align hover and drag hints to the content's top edge. The hover hit target
	// extends 3px beyond the drag anchor, so its right-side gap is 3px smaller.

	const resizePreviewPortal = isResizing
		? createPortal(
			<div
				ref={resizePreviewRef}
				className="workspace-resize-preview"
				// The width below is re-applied by writeDragGeometry every pointer
				// frame; this style prop only seeds the first paint after mount.
				style={{ width: displayWidth, top: resizeBoundsRef.current.top, right: resizeBoundsRef.current.right, bottom: resizeBoundsRef.current.bottom }}
			>
				<Tooltip label={<span ref={resizeTooltipTextRef}>{resizeLabel}</span>} open side="right" align="start" contentClassName="workspace-resize-tooltip">
					<span className="workspace-resize-tooltip-anchor" />
				</Tooltip>
			</div>, document.body,
		)
		: null;

	const animateWidth = settledWidth !== null && !collapsed && !isResizing;
	// Sync the PPT instant-width flag onto .app-layout only when the active
	// tab, panel mode, or width-animation state changes, replacing a root :has()
	// selector that previously re-evaluated on every chat keystroke and stream chunk.
	useLayoutEffect(() => {
		const panel = panelRef.current;
		const layout = panel?.closest<HTMLElement>(".app-layout");
		if (!layout) return;
		const isSplit = mode === "half" || mode === "quarter";
		const instant = isSplit && !animateWidth && Boolean(panel?.querySelector(ACTIVE_PPTX_VIEWPORT));
		layout.toggleAttribute("data-pptx-instant-width", instant);
		return () => {
			layout.removeAttribute("data-pptx-instant-width");
		};
	}, [activePreview, animateWidth, mode]);

	return (
		<aside ref={panelRef} id="workspace-preview" data-state={collapsed ? "closed" : "open"} data-animate-width={animateWidth ? "" : undefined} aria-hidden={collapsed || conversationActive || undefined} inert={collapsed || conversationActive || undefined} className={`workspace-panel inno-workspace-scope ${merged ? "workspace-panel--merged" : collapsed ? "" : "inno-desktop-panel-surface"} relative flex h-full min-h-0 min-w-0 flex-col ${isResizing ? "workspace-resize-preview-active" : ""} ${collapsed ? "overflow-visible border-l-0 bg-transparent" : "overflow-hidden border-l border-[var(--inno-border)] bg-[var(--inno-workspace-bg)]"}`}>
			{resizePreviewPortal}
			{mode === "half" || mode === "quarter" ? (
				<Tooltip label={resizeLabel} side="right" align="start" sideOffset={3} contentClassName="workspace-resize-tooltip" open={isResizing ? false : undefined}>
					<button
						ref={resizeHandleRef}
						className="workspace-resize-handle"
						role="separator"
						aria-orientation="vertical"
						aria-valuenow={isResizing ? resizeDragWidthRef.current : resolvedWidth}
						aria-valuemin={mode === "quarter" ? WORKSPACE_QUARTER_MIN_WIDTH : WORKSPACE_MIN_WIDTH}
						aria-valuemax={getMaximumSplitWidth(mode)}
						aria-label={t("workspace.resize") ?? ""}
						onPointerDown={startResize}
						onKeyDown={(event) => {
							const step = event.shiftKey ? 32 : 8;
							if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
							event.preventDefault();
							const currentWidth = width ?? useAppStore.getState().workspaceWidth;
							onWidthChange(clampResizeWidth(currentWidth + (event.key === "ArrowLeft" ? step : -step), mode, getMaximumSplitWidth(mode)));
						}}
					/>
				</Tooltip>
			) : null}

			{!merged ? <div hidden={collapsed} className="inno-workspace-header inno-workspace-panel-header flex h-12 shrink-0 items-center justify-between gap-2 border-b border-[var(--inno-border)] bg-[var(--inno-workspace-bg)] px-3.5">
				<WorkspaceContentErrorBoundary resetKey={`tabs:${errorBoundaryResetKey}`} onRetry={retryContent} t={t} inline>
					<WorkspacePreviewTabs resizing={isResizing} />
				</WorkspaceContentErrorBoundary>
				<div className="inno-workspace-header-actions relative z-[1] flex flex-none h-8 items-center gap-1 p-0 border-0 bg-transparent">
					{showTerminalToggle && (mode !== "full" || conversationVisible) ? (
						<IconButton
							size="sm"
							className={`inno-workspace-header-button inline-flex h-8 w-8 flex-[0_0_32px] items-center justify-center p-0 border border-transparent rounded-lg bg-transparent text-inno-text-subtle leading-[0] touch-manipulation transition-[background-color,border-color,color] duration-[140ms] ease [&_svg]:block enabled:hover:border-inno-border enabled:hover:bg-inno-surface enabled:hover:text-inno-text focus-visible:outline-none focus-visible:shadow-inno-ring ${terminalOpen ? "is-active border-inno-border bg-inno-surface text-inno-text aria-[pressed=true]:border-inno-border aria-[pressed=true]:bg-inno-surface aria-[pressed=true]:text-inno-text aria-[pressed=true]:enabled:hover:border-inno-border aria-[pressed=true]:enabled:hover:bg-inno-surface aria-[pressed=true]:enabled:hover:text-inno-text" : ""}`}
							title={(terminalOpen ? t("terminal.collapse") : t("terminal.expand")) ?? ""}
							aria-label={(terminalOpen ? t("terminal.collapse") : t("terminal.expand")) ?? ""}
							aria-pressed={terminalOpen}
							onClick={() => {
								const terminal = useTerminalStore.getState();
								if (mode === "collapsed") {
									if (terminal.drawerOpen) terminal.setOpen(false);
									else terminal.openInDrawer();
								} else {
									terminal.openInWorkspace();
									useWorkspaceStore.getState().setActiveSurface("terminal");
								}
							}}
						>
							<TerminalIcon size={15} strokeWidth={1.8} />
						</IconButton>
					) : null}
					<IconButton
						size="sm"
						className={`inno-workspace-header-button inno-workspace-header-expand-button inline-flex h-8 w-8 flex-[0_0_32px] items-center justify-center p-0 border border-transparent rounded-lg bg-transparent text-inno-text-subtle leading-[0] touch-manipulation transition-[background-color,border-color,color] duration-[140ms] ease [&_svg]:block enabled:hover:border-inno-border enabled:hover:bg-inno-surface enabled:hover:text-inno-text focus-visible:outline-none focus-visible:shadow-inno-ring ${mode === "full" ? "is-active border-inno-border bg-inno-surface text-inno-text aria-[pressed=true]:border-inno-border aria-[pressed=true]:bg-inno-surface aria-[pressed=true]:text-inno-text aria-[pressed=true]:enabled:hover:border-inno-border aria-[pressed=true]:enabled:hover:bg-inno-surface aria-[pressed=true]:enabled:hover:text-inno-text" : ""}`}
						title={mode === "full" ? (t("workspace.half") ?? "") : (t("workspace.full") ?? "")}
						aria-label={mode === "full" ? (t("workspace.half") ?? "") : (t("workspace.full") ?? "")}
						aria-pressed={mode === "full"}
						onClick={() => onModeChange(mode === "full" ? "half" : "full")}
					>
						{mode === "full" ? <Minimize2 size={15} strokeWidth={1.8} /> : <Maximize2 size={15} strokeWidth={1.8} />}
					</IconButton>
				</div>
			</div> : null}

			<TabPanel
				id={`${WORKSPACE_PREVIEW_TABS_ID}-panel`}
				labelledBy={activePreview ? getTabTriggerId(WORKSPACE_PREVIEW_TABS_ID, activePreview) : undefined}
				aria-label={activePreview ? undefined : t("files.previewTabs")}
				aria-hidden={conversationVisible || undefined}
				inert={conversationVisible || undefined}
				className="flex-1 min-h-0 overflow-hidden bg-[var(--inno-workspace-bg)]"
				style={settledWidth !== null ? { width: settledWidth } : undefined}
			>
				{shouldMountContent ? (
					<WorkspaceContentErrorBoundary resetKey={errorBoundaryResetKey} onRetry={retryContent} t={t}>
						{renderedSurface === "btw" ? (
							<BtwDockedPanel />
						) : renderedSurface === "terminal" ? (
							<TerminalDockedPanel />
						) : (
							<WorkspaceBrowserContent Browser={browserComponent} onPreviewFile={onPreviewFile} showFileTree={showFileTree} />
						)}
					</WorkspaceContentErrorBoundary>
				) : null}
			</TabPanel>
		</aside>
	);
}

/**
 * The application owns one HTML5 drag-drop provider around the whole layout.
 * Keeping the manager above both the workspace panel and workbench prevents a
 * page transition from briefly registering two HTML5 backends on document.
 */
export const WorkspacePanel = memo(function WorkspacePanel(props: WorkspacePanelProps) {
	return <WorkspacePanelContent {...props} />;
});
