import { appStore } from "./app-store.js";
import { btwStore, resolveBtwSessionId } from "./btw-store.js";
import { useSessionsStore } from "./sessions-store.js";
import { terminalStore } from "./terminal-store.js";
import {
	btwTabIdFromKey,
	btwTabKey,
	isBtwTabKey,
	isTerminalTabKey,
	previewTabKey,
	terminalTabIdFromKey,
	terminalTabKey,
	workspaceStore,
} from "./workspace-store.js";

function getWorkspaceSurfaceAvailability(sessionId: string | null = useSessionsStore.getState().currentSessionId) {
	const hasFiles = workspaceStore.previewTabs.length > 0 || Boolean(workspaceStore.streamingPreview);
	const btwSessionId = resolveBtwSessionId(sessionId, useSessionsStore.getState().isWelcomeView());
	const hasBtw = btwStore.docked && btwStore.dockedTabsFor(btwSessionId).length > 0;
	const hasTerminal = terminalStore.dockedTabs.length > 0;
	return { hasFiles, hasBtw, hasTerminal, btwSessionId };
}

/**
 * Reconcile and return the unified browser-style tab order across files/start
 * pages, docked btw tabs, and docked terminal tabs. Newly opened/docked tabs
 * are appended to the right regardless of type.
 */
export function getOrderedWorkspaceTabKeys(sessionId: string | null = useSessionsStore.getState().currentSessionId): string[] {
	const btwSessionId = resolveBtwSessionId(sessionId, useSessionsStore.getState().isWelcomeView());
	const liveKeys: string[] = [
		...workspaceStore.previewTabs.map((tab) => previewTabKey(tab)),
		...(btwStore.docked ? btwStore.dockedTabsFor(btwSessionId).map((tab) => btwTabKey(tab.id)) : []),
		...terminalStore.dockedTabs.map((tab) => terminalTabKey(tab.id)),
	];
	return workspaceStore.syncTabOrder(liveKeys);
}

// Keep tabOrder synchronized immediately when any participating store mutates
// so cross-store creation sequences preserve exact creation order even before
// React re-renders.
const syncOrderFromCurrentSession = () => {
	getOrderedWorkspaceTabKeys(useSessionsStore.getState().currentSessionId);
};
workspaceStore.on("change", syncOrderFromCurrentSession);
btwStore.on("change", syncOrderFromCurrentSession);
terminalStore.on("change", syncOrderFromCurrentSession);
useSessionsStore.subscribe(syncOrderFromCurrentSession);

/** Pick the visual neighbor (right first, else left) for a closing tab key. */
export function pickNeighborWorkspaceTabKey(orderedKeys: readonly string[], closingKey: string): string | null {
	const index = orderedKeys.indexOf(closingKey);
	if (index < 0) return null;
	return orderedKeys[index + 1] ?? orderedKeys[index - 1] ?? null;
}

/** Activate a closable workspace tab by its unified key if it is currently open. */
export function activateWorkspaceTabKey(key: string, sessionId: string | null = useSessionsStore.getState().currentSessionId): boolean {
	if (isBtwTabKey(key)) {
		const btwSessionId = resolveBtwSessionId(sessionId, useSessionsStore.getState().isWelcomeView());
		const tabId = btwTabIdFromKey(key);
		if (!btwStore.docked || !btwStore.dockedTabsFor(btwSessionId).some((tab) => tab.id === tabId)) return false;
		btwStore.selectTab(btwSessionId, tabId);
		workspaceStore.setActiveSurface("btw");
		return true;
	}
	if (isTerminalTabKey(key)) {
		const tabId = terminalTabIdFromKey(key);
		if (!terminalStore.dockedTabs.some((tab) => tab.id === tabId)) return false;
		terminalStore.selectTab(tabId);
		workspaceStore.setActiveSurface("terminal");
		return true;
	}
	if (!workspaceStore.previewTabs.some((tab) => previewTabKey(tab) === key)) return false;
	workspaceStore.activatePreview(key);
	return true;
}

/** Whether the right workspace currently holds any open file, stream, btw, or terminal tab. */
export function hasWorkspaceContent(sessionId: string | null = useSessionsStore.getState().currentSessionId): boolean {
	const { hasFiles, hasBtw, hasTerminal } = getWorkspaceSurfaceAvailability(sessionId);
	return hasFiles || hasBtw || hasTerminal;
}

/**
 * Prepare the workspace surface for an explicit user-triggered open action.
 * Opens a start page ONLY when the workspace has no open tabs of any kind;
 * otherwise restores an existing surface without injecting a start page.
 */
export function ensureWorkspaceOpenSurface(sessionId: string | null = useSessionsStore.getState().currentSessionId): boolean {
	const { hasFiles, hasBtw, hasTerminal } = getWorkspaceSurfaceAvailability(sessionId);
	if (!hasFiles && !hasBtw && !hasTerminal) {
		workspaceStore.setActiveSurface("preview");
		workspaceStore.openStartPage();
		return true;
	}
	if (workspaceStore.activeSurface === "btw" && hasBtw) return false;
	if (workspaceStore.activeSurface === "terminal" && hasTerminal) return false;
	if (workspaceStore.activeSurface === "preview" && hasFiles) return false;
	if (hasFiles) workspaceStore.setActiveSurface("preview");
	else if (hasBtw) workspaceStore.setActiveSurface("btw");
	else if (hasTerminal) workspaceStore.setActiveSurface("terminal");
	return false;
}

/**
 * Reconcile the right workspace after any tab (file, start page, stream, docked
 * btw, or docked terminal) is closed or undocked. Prefers the visual neighbor
 * when supplied, otherwise falls back to another open surface or collapses once
 * the last tab leaves.
 */
export function reconcileWorkspaceAfterTabRemoved(
	sessionId: string | null = useSessionsStore.getState().currentSessionId,
	preferredNextKey?: string | null,
): void {
	getOrderedWorkspaceTabKeys(sessionId);
	if (preferredNextKey && activateWorkspaceTabKey(preferredNextKey, sessionId)) {
		return;
	}
	const { hasFiles, hasBtw, hasTerminal } = getWorkspaceSurfaceAvailability(sessionId);
	const current = workspaceStore.activeSurface;
	if (current === "conversation" && (hasFiles || hasBtw || hasTerminal)) return;
	if (current === "btw" && hasBtw) return;
	if (current === "terminal" && hasTerminal) return;
	if (current === "preview" && hasFiles) return;
	if (hasFiles) {
		workspaceStore.setActiveSurface("preview");
	} else if (hasBtw) {
		workspaceStore.setActiveSurface("btw");
	} else if (hasTerminal) {
		workspaceStore.setActiveSurface("terminal");
	} else {
		workspaceStore.setActiveSurface("preview");
		appStore.setWorkspaceMode("collapsed");
	}
}
