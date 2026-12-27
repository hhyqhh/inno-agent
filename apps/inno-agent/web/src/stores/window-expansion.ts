import { useAppStore, type WorkspaceMode } from "./app-store.js";
import { useSettingsStore } from "./settings-store.js";
import {
	CHAT_BASELINE_WIDTH,
	getEffectiveWorkspaceWidth,
	getSidebarLayoutWidth,
} from "./app-layout.js";

export type WindowExpansionSide = "left" | "right";
export type PanelSpaceResult = "ready" | "busy" | "unavailable";
export interface WindowExpansionPlan {
	side: WindowExpansionSide;
	additionalWidth: number;
	targetViewportWidth: number;
}

let pendingExpansion: WindowExpansionSide | null = null;
// Native OS resize events from expandWindowWidth can arrive a frame or two
// after the IPC promise settles; keep a short grace window so those trailing
// events never trigger window-layout-resizing and cancel the panel's opening animation.
let expansionGraceUntil = 0;
const EXPANSION_GRACE_MS = 250;

/** True while the app is programmatically expanding the native window to make room for a panel. */
export function isProgrammaticWindowExpanding(): boolean {
	return pendingExpansion !== null || performance.now() < expansionGraceUntil;
}

function waitForViewportWidth(minWidth: number): Promise<boolean> {
	if (typeof window === "undefined" || window.innerWidth >= minWidth) return Promise.resolve(true);

	return new Promise((resolve) => {
		const startedAt = performance.now();
		const check = () => {
			if (window.innerWidth >= minWidth) {
				resolve(true);
				return;
			}
			if (performance.now() - startedAt >= 600) {
				resolve(false);
				return;
			}
			window.requestAnimationFrame(check);
		};
		check();
	});
}

async function expandPanelWindow(
	side: WindowExpansionSide,
	requiredWidth: number,
	additionalWidth: number,
	preserveRightEdge: boolean,
	onExpansionStart?: (plan: WindowExpansionPlan) => void,
): Promise<boolean> {
	if (typeof window === "undefined") return false;
	const expandWindowWidth = window.innoDesktop?.expandWindowWidth;
	if (!expandWindowWidth) return false;

	const getWindowWidthCapacity = window.innoDesktop?.getWindowWidthCapacity;
	if (!getWindowWidthCapacity) {
		onExpansionStart?.({
			side,
			additionalWidth,
			targetViewportWidth: window.innerWidth + additionalWidth,
		});
		const expanded = await expandWindowWidth(preserveRightEdge ? "left" : "right", additionalWidth);
		return expanded && await waitForViewportWidth(requiredWidth);
	}

	const [rightCapacity, leftCapacity] = await Promise.all([
		getWindowWidthCapacity("right").catch(() => 0),
		getWindowWidthCapacity("left").catch(() => 0),
	]);
	let remainingWidth = additionalWidth;

	// Unified policy for both left and right panels:
	// 1. If the right side alone can fit the needed growth, prefer growing
	//    rightward (fixed x, single-edge width growth) to avoid macOS top-left
	//    surface anchoring wobble.
	// 2. Otherwise, expand toward whichever side has more room first, then
	//    borrow from the other side if needed.
	// Only preserveRightEdge restricts expansion to the left side.
	const expansions: ReadonlyArray<readonly [WindowExpansionSide, number]> = preserveRightEdge
		? [["left", leftCapacity]]
		: rightCapacity >= additionalWidth
			? [["right", rightCapacity]]
			: leftCapacity > rightCapacity
				? [["left", leftCapacity], ["right", rightCapacity]]
				: [["right", rightCapacity], ["left", leftCapacity]];
	const plannedSteps: Array<readonly [WindowExpansionSide, number]> = [];
	let plannedTotal = 0;
	for (const [expansionSide, capacity] of expansions) {
		if (remainingWidth <= 0) break;
		const expansionWidth = Math.min(remainingWidth, Math.max(0, Math.round(capacity)));
		if (expansionWidth <= 0) continue;
		plannedSteps.push([expansionSide, expansionWidth]);
		plannedTotal += expansionWidth;
		remainingWidth -= expansionWidth;
	}

	// Notify the caller right before native expansion begins so the panel can
	// reveal directly into the newly exposed space while keeping chat width fixed.
	if (plannedTotal > 0) {
		onExpansionStart?.({
			side,
			additionalWidth: plannedTotal,
			targetViewportWidth: window.innerWidth + plannedTotal,
		});
	}

	let unfulfilledWidth = additionalWidth;
	for (const [expansionSide, expansionWidth] of plannedSteps) {
		const viewportBeforeExpansion = window.innerWidth;
		const expanded = await expandWindowWidth(expansionSide, expansionWidth);
		if (!expanded) continue;
		const viewportReady = await waitForViewportWidth(viewportBeforeExpansion + expansionWidth);
		if (!viewportReady) continue;
		unfulfilledWidth -= expansionWidth;
	}

	return unfulfilledWidth <= 0 && await waitForViewportWidth(requiredWidth);
}

/**
 * Make room for a non-overlay panel before changing the app layout.
 *
 * In a normal browser there is no native window to resize. The caller still
 * applies its requested layout when this returns "unavailable", allowing the
 * existing fitPanelLayout fallback to keep the chat usable.
 */
export async function ensureWindowForPanel(
	side: WindowExpansionSide,
	requestedWorkspaceWidth?: number,
	requestedWorkspaceMode?: WorkspaceMode,
	options: {
		preserveRightEdge?: boolean;
		onExpansionStart?: (plan: WindowExpansionPlan) => void;
	} = {},
): Promise<PanelSpaceResult> {
	const appState = useAppStore.getState();
	const currentSidebarCollapsed = appState.sidebarCollapsed;
	const currentWorkspaceMode = appState.workspaceMode;
	const workspaceWidth = requestedWorkspaceWidth ?? appState.workspaceWidth;
	const workspaceMode = requestedWorkspaceMode ?? currentWorkspaceMode;
	const isDesktop = Boolean(typeof window !== "undefined" && window.innoDesktop);
	const leftWidth = getSidebarLayoutWidth(
		currentSidebarCollapsed && side !== "left",
		isDesktop,
		appState.sidebarWidth,
	);
	// In desktop mode the merged workspace panel sits inside the chat shell
	// (right: 3px), so its actual width is effectiveWorkspaceWidth - 3px.
	// Subtracting the same 3px inset whenever a desktop workspace panel is open
	// or opening (left or right expansion) matches fitPanelLayout and avoids
	// over-expanding the window by 3px and shifting the chat content leftward
	// once data-window-expanding is cleared.
	const desktopWorkspaceInset = isDesktop ? 3 : 0;
	const rightWidth = currentWorkspaceMode === "collapsed" && side !== "right"
		? 0
		: Math.max(0, getEffectiveWorkspaceWidth(workspaceWidth, workspaceMode === "collapsed" ? "half" : workspaceMode) - desktopWorkspaceInset);
	const requiredWidth = CHAT_BASELINE_WIDTH + leftWidth + rightWidth;
	const viewportWidth = typeof window === "undefined" ? requiredWidth : window.innerWidth;
	// When opening the right workspace panel from a window narrower than
	// CHAT_BASELINE_WIDTH + leftWidth, cap expansion to rightWidth so the
	// chat container keeps its exact pre-expansion width instead of widening
	// and shifting centered content rightward when expansion ends.
	const rawAdditionalWidth = Math.max(0, requiredWidth - viewportWidth);
	const additionalWidth = isDesktop && side === "right" && currentWorkspaceMode === "collapsed"
		? Math.min(rawAdditionalWidth, rightWidth)
		: rawAdditionalWidth;
	if (additionalWidth === 0) return "ready";

	// When the user prefers opening panels directly in narrow desktop windows,
	// skip native window expansion and let callers fall back to overlay/full-width modes.
	if (isDesktop && useSettingsStore.getState().settings?.ui?.narrowWindowPanelMode === "direct") {
		return "unavailable";
	}

	if (pendingExpansion) return "busy";

	pendingExpansion = side;
	try {
		const expanded = await expandPanelWindow(
			side,
			requiredWidth,
			additionalWidth,
			options.preserveRightEdge === true,
			options.onExpansionStart,
		);
		if (!expanded) return "unavailable";
		return "ready";
	} catch {
		// A browser build, a closed Electron window, or a failed IPC request
		// should fall back to the renderer's fitted layout instead of blocking
		// the panel from opening.
		return "unavailable";
	} finally {
		pendingExpansion = null;
		expansionGraceUntil = performance.now() + EXPANSION_GRACE_MS;
	}
}
