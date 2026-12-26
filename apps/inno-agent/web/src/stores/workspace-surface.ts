import { useAppStore } from "./app-store.js";
import { resolveBtwSessionId, useBtwStore } from "./btw-store.js";
import { useSessionsStore } from "./sessions-store.js";
import { useTerminalStore } from "./terminal-store.js";
import {
	btwTabIdFromKey,
	btwTabKey,
	isBtwTabKey,
	isTerminalTabKey,
	previewTabKey,
	terminalTabIdFromKey,
	terminalTabKey,
	useWorkspaceStore,
} from "./workspace-store.js";

function getWorkspaceSurfaceAvailability(sessionId: string | null = useSessionsStore.getState().currentSessionId) {
	const workspace = useWorkspaceStore.getState();
	const btw = useBtwStore.getState();
	const hasFiles = workspace.previewTabs.length > 0 || Boolean(workspace.streamingPreview);
	const btwSessionId = resolveBtwSessionId(sessionId, useSessionsStore.getState().isWelcomeView());
	const hasBtw = btw.docked && btw.dockedTabsFor(btwSessionId).length > 0;
	const hasTerminal = useTerminalStore.getState().dockedTabs.length > 0;
	return { hasFiles, hasBtw, hasTerminal, btwSessionId };
}

/**
 * Reconcile and return the unified browser-style tab order across files/start
 * pages, docked btw tabs, and docked terminal tabs. Newly opened/docked tabs
 * are appended to the right regardless of type.
 */
export function getOrderedWorkspaceTabKeys(sessionId: string | null = useSessionsStore.getState().currentSessionId): string[] {
	const workspace = useWorkspaceStore.getState();
	const btw = useBtwStore.getState();
	const btwSessionId = resolveBtwSessionId(sessionId, useSessionsStore.getState().isWelcomeView());
	const liveKeys: string[] = [
		...workspace.previewTabs.map((tab) => previewTabKey(tab)),
		...(btw.docked ? btw.dockedTabsFor(btwSessionId).map((tab) => btwTabKey(tab.id)) : []),
		...useTerminalStore.getState().dockedTabs.map((tab) => terminalTabKey(tab.id)),
	];
	return workspace.syncTabOrder(liveKeys);
}

// Keep tabOrder synchronized immediately when any participating store mutates
// so cross-store creation sequences preserve exact creation order even before
// React re-renders.
const syncOrderFromCurrentSession = () => {
	getOrderedWorkspaceTabKeys(useSessionsStore.getState().currentSessionId);
};
useWorkspaceStore.subscribe(syncOrderFromCurrentSession);
useBtwStore.subscribe(syncOrderFromCurrentSession);
useTerminalStore.subscribe(syncOrderFromCurrentSession);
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
		const btw = useBtwStore.getState();
		const btwSessionId = resolveBtwSessionId(sessionId, useSessionsStore.getState().isWelcomeView());
		const tabId = btwTabIdFromKey(key);
		if (!btw.docked || !btw.dockedTabsFor(btwSessionId).some((tab) => tab.id === tabId)) return false;
		btw.selectTab(btwSessionId, tabId);
		useWorkspaceStore.getState().setActiveSurface("btw");
		return true;
	}
	if (isTerminalTabKey(key)) {
		const tabId = terminalTabIdFromKey(key);
		if (!useTerminalStore.getState().dockedTabs.some((tab) => tab.id === tabId)) return false;
		useTerminalStore.getState().selectTab(tabId);
		useWorkspaceStore.getState().setActiveSurface("terminal");
		return true;
	}
	const workspace = useWorkspaceStore.getState();
	if (!workspace.previewTabs.some((tab) => previewTabKey(tab) === key)) return false;
	workspace.activatePreview(key);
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
	const workspace = useWorkspaceStore.getState();
	const { hasFiles, hasBtw, hasTerminal } = getWorkspaceSurfaceAvailability(sessionId);
	if (!hasFiles && !hasBtw && !hasTerminal) {
		workspace.setActiveSurface("preview");
		workspace.openStartPage();
		return true;
	}
	if (workspace.activeSurface === "btw" && hasBtw) return false;
	if (workspace.activeSurface === "terminal" && hasTerminal) return false;
	if (workspace.activeSurface === "preview" && hasFiles) return false;
	if (hasFiles) workspace.setActiveSurface("preview");
	else if (hasBtw) workspace.setActiveSurface("btw");
	else if (hasTerminal) workspace.setActiveSurface("terminal");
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
	const workspace = useWorkspaceStore.getState();
	const { hasFiles, hasBtw, hasTerminal } = getWorkspaceSurfaceAvailability(sessionId);
	const current = workspace.activeSurface;
	if (current === "conversation" && (hasFiles || hasBtw || hasTerminal)) return;
	if (current === "btw" && hasBtw) return;
	if (current === "terminal" && hasTerminal) return;
	if (current === "preview" && hasFiles) return;
	if (hasFiles) {
		workspace.setActiveSurface("preview");
	} else if (hasBtw) {
		workspace.setActiveSurface("btw");
	} else if (hasTerminal) {
		workspace.setActiveSurface("terminal");
	} else {
		workspace.setActiveSurface("preview");
		useAppStore.getState().setWorkspaceMode("collapsed");
	}
}
