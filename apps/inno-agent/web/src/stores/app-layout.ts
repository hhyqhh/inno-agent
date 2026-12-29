export type WorkspaceMode = "collapsed" | "quarter" | "half" | "full";

// Panel fitting and window expansion share this minimum (480px desktop minWidth
// minus the 52px rail). Keeping it aligned with the native window floor ensures
// opening a left or right panel from the minimum window expands by exactly that
// panel's width without leaving gaps or over-expanding.
export const CHAT_BASELINE_WIDTH = 428;
export const SIDEBAR_WIDTH = 264;
export const DESKTOP_SIDEBAR_RAIL_WIDTH = 52;
export const DESKTOP_SIDEBAR_CONTENT_WIDTH = 264;
export const DESKTOP_SIDEBAR_MIN_WIDTH = 220;
export const DESKTOP_SIDEBAR_MAX_WIDTH = 480;
export const DESKTOP_SIDEBAR_WIDTH = DESKTOP_SIDEBAR_RAIL_WIDTH + DESKTOP_SIDEBAR_CONTENT_WIDTH;
/** Single 1px hairline border separating adjacent panes in the full-bleed desktop split shell. */
export const DESKTOP_SPLIT_BORDER_WIDTH = 1;
export const WORKSPACE_QUARTER_MIN_WIDTH = 240;
export const WORKSPACE_MIN_WIDTH = 320;
// Keep the split view compact by default so the conversation stays primary
// while leaving enough room for the workspace tabs and preview column.
export const WORKSPACE_DEFAULT_WIDTH = 420;
// Unified target width when automatically opening a file preview split pane.
// Stays compact while remaining above the 455px start-page header & 446px tree-reveal thresholds.
export const WORKSPACE_PREVIEW_DEFAULT_WIDTH = 480;
// Cold-start ceiling for restoring a saved split width so a one-off wide drag
// in an earlier session never forces the 1200x800 default window to over-expand.
export const WORKSPACE_RESTORE_MAX_WIDTH = WORKSPACE_PREVIEW_DEFAULT_WIDTH;
export const WORKSPACE_MAX_WIDTH = 920;

/** At and below this viewport width the chat is the only column; other panels become overlays. */
export const CHAT_ONLY_BP = 960;

/** The browser switches to the workbench rail when the drawer breakpoint no longer applies. */
export function hasWorkbenchSidebar(viewportWidth: number, isDesktopWindow: boolean): boolean {
	return isDesktopWindow || viewportWidth > CHAT_ONLY_BP;
}

/** The desktop Chat panel may only stay pinned when it fits beside the chat. */
export const DESKTOP_SIDEBAR_EXPANDED_MIN_WIDTH = CHAT_BASELINE_WIDTH + DESKTOP_SIDEBAR_WIDTH;

/** Whether the desktop window is wide enough to pin the sidebar beside chat without overlapping. */
export function canPinDesktopSidebar(viewportWidth: number, sidebarWidth = DESKTOP_SIDEBAR_CONTENT_WIDTH): boolean {
	return viewportWidth >= CHAT_BASELINE_WIDTH + getSidebarLayoutWidth(false, true, sidebarWidth);
}

export function getEffectiveSidebarWidth(width: number): number {
	return Number.isFinite(width)
		? Math.max(DESKTOP_SIDEBAR_MIN_WIDTH, Math.min(DESKTOP_SIDEBAR_MAX_WIDTH, Math.round(width)))
		: DESKTOP_SIDEBAR_CONTENT_WIDTH;
}

/** Preview floats over the content; a pinned sidebar must leave room for chat and workspace. */
export function getMaximumSidebarWidth(viewportWidth: number, workspaceWidth = 0, isPreview = false): number {
	return getEffectiveSidebarWidth(viewportWidth - DESKTOP_SIDEBAR_RAIL_WIDTH - (isPreview ? 8 : CHAT_BASELINE_WIDTH + workspaceWidth));
}

export function getSidebarLayoutWidth(sidebarCollapsed: boolean, workbenchSidebar = false, sidebarWidth = DESKTOP_SIDEBAR_CONTENT_WIDTH): number {
	if (workbenchSidebar) {
		return DESKTOP_SIDEBAR_RAIL_WIDTH + (sidebarCollapsed ? 0 : getEffectiveSidebarWidth(sidebarWidth));
	}
	return sidebarCollapsed ? 0 : SIDEBAR_WIDTH;
}

export function getEffectiveWorkspaceWidth(width: number, mode: WorkspaceMode = "half"): number {
	const minWidth = mode === "quarter" ? WORKSPACE_QUARTER_MIN_WIDTH : WORKSPACE_MIN_WIDTH;
	return Math.max(minWidth, Math.min(WORKSPACE_MAX_WIDTH, Math.round(width)));
}

/**
 * Maximum workspace width that can fit in the current non-overlay layout
 * without squeezing the chat below its baseline width.
 */
export function getMaximumWorkspaceWidth(
	viewportWidth: number,
	sidebarCollapsed: boolean,
	mode: WorkspaceMode,
	workbenchSidebar = false,
	sidebarWidth = DESKTOP_SIDEBAR_CONTENT_WIDTH,
): number {
	const minWidth = mode === "quarter" ? WORKSPACE_QUARTER_MIN_WIDTH : WORKSPACE_MIN_WIDTH;
	const availableWidth = viewportWidth - CHAT_BASELINE_WIDTH - getSidebarLayoutWidth(sidebarCollapsed, workbenchSidebar, sidebarWidth);
	return Math.max(minWidth, Math.min(WORKSPACE_MAX_WIDTH, Math.round(availableWidth)));
}

export interface FittedPanelLayout {
	sidebarCollapsed: boolean;
	workspaceMode: WorkspaceMode;
	workspaceWidth: number;
}

/**
 * Fit a requested non-overlay layout into the current viewport.
 *
 * The left sidebar is optional when opening the workspace, and the workspace
 * can fall back from half to quarter mode when the viewport can only support
 * a narrower preview. Returning null means even the smallest useful layout
 * cannot coexist with the chat, so the requested workspace should stay closed.
 */
export function fitPanelLayout(
	viewportWidth: number,
	sidebarCollapsed: boolean,
	workspaceMode: WorkspaceMode,
	workspaceWidth: number,
	workbenchSidebar = false,
	sidebarWidth = DESKTOP_SIDEBAR_CONTENT_WIDTH,
): FittedPanelLayout | null {
	if (workspaceMode === "collapsed" || workspaceMode === "full") {
		return { sidebarCollapsed, workspaceMode, workspaceWidth };
	}

	let nextSidebarCollapsed = sidebarCollapsed;
	// Full-bleed split-pane desktop shells have zero outer gutter, so rendered
	// panel widths match workspaceWidth directly without a 3px inset offset.
	let availableWorkspaceWidth = viewportWidth
		- CHAT_BASELINE_WIDTH
		- getSidebarLayoutWidth(nextSidebarCollapsed, workbenchSidebar, sidebarWidth);

	// If the requested workspace would squeeze the chat, hide the optional
	// left column first. This is used by direct workspace-opening call sites
	// that do not go through the Electron window-expansion path.
	if (availableWorkspaceWidth < WORKSPACE_QUARTER_MIN_WIDTH && !nextSidebarCollapsed) {
		nextSidebarCollapsed = true;
		availableWorkspaceWidth = viewportWidth
			- CHAT_BASELINE_WIDTH
			- getSidebarLayoutWidth(true, workbenchSidebar, sidebarWidth);
	}

	let nextWorkspaceMode = workspaceMode;
	if (nextWorkspaceMode === "half" && availableWorkspaceWidth < WORKSPACE_MIN_WIDTH) {
		if (availableWorkspaceWidth >= WORKSPACE_QUARTER_MIN_WIDTH) {
			nextWorkspaceMode = "quarter";
		} else {
			return null;
		}
	}
	const minWidth = nextWorkspaceMode === "quarter" ? WORKSPACE_QUARTER_MIN_WIDTH : WORKSPACE_MIN_WIDTH;
	if (availableWorkspaceWidth < minWidth) return null;

	return {
		sidebarCollapsed: nextSidebarCollapsed,
		workspaceMode: nextWorkspaceMode,
		workspaceWidth: Math.min(
			getEffectiveWorkspaceWidth(workspaceWidth, nextWorkspaceMode),
			availableWorkspaceWidth,
		),
	};
}

/** Whether a quarter-width workspace can open while keeping the sidebar visible. */
export function canOpenWorkspaceBesideSidebar(viewportWidth: number, workspaceWidth: number, workbenchSidebar = false, sidebarWidth = DESKTOP_SIDEBAR_CONTENT_WIDTH): boolean {
	const fitted = fitPanelLayout(viewportWidth, false, "quarter", workspaceWidth, workbenchSidebar, sidebarWidth);
	return fitted?.sidebarCollapsed === false;
}

/**
 * Map a requested workspace mode to one that works at the current viewport.
 * At narrow widths there is no room for a side-by-side panel, so half/quarter
 * requests become the full-width overlay instead of being refused.
 */
export function resolveWorkspaceModeForViewport(mode: WorkspaceMode, viewportWidth: number, isDesktopWindow = false): WorkspaceMode {
	// Native window shrinking can downgrade half to quarter before reaching
	// the minimum width. Reapplying that mode must not invoke the browser's
	// mobile overlay fallback and unexpectedly maximize the desktop preview.
	if (isDesktopWindow || viewportWidth > CHAT_ONLY_BP) return mode;
	if (mode === "half" || mode === "quarter") return "full";
	return mode;
}
