import { appStore } from "./app-store.js";
import { btwStore, resolveBtwSessionId } from "./btw-store.js";
import { sessionsStore } from "./sessions-store.js";
import { terminalStore } from "./terminal-store.js";
import { workspaceStore } from "./workspace-store.js";

function getWorkspaceSurfaceAvailability(sessionId: string | null = sessionsStore.currentSessionId) {
	const hasFiles = workspaceStore.previewTabs.length > 0 || Boolean(workspaceStore.streamingPreview);
	const btwSessionId = resolveBtwSessionId(sessionId, sessionsStore.isWelcomeView);
	const hasBtw = btwStore.docked && btwStore.dockedTabsFor(btwSessionId).length > 0;
	const hasTerminal = terminalStore.dockedTabs.length > 0;
	return { hasFiles, hasBtw, hasTerminal };
}

/** Whether the right workspace currently holds any open file, stream, btw, or terminal tab. */
export function hasWorkspaceContent(sessionId: string | null = sessionsStore.currentSessionId): boolean {
	const { hasFiles, hasBtw, hasTerminal } = getWorkspaceSurfaceAvailability(sessionId);
	return hasFiles || hasBtw || hasTerminal;
}

/**
 * Prepare the workspace surface for an explicit user-triggered open action.
 * Opens a start page ONLY when the workspace has no open tabs of any kind;
 * otherwise restores an existing surface without injecting a start page.
 */
export function ensureWorkspaceOpenSurface(sessionId: string | null = sessionsStore.currentSessionId): boolean {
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
 * btw, or docked terminal) is closed or undocked. Falls back to another open
 * surface when one exists, or collapses the workspace once the last tab leaves.
 */
export function reconcileWorkspaceAfterTabRemoved(sessionId: string | null = sessionsStore.currentSessionId): void {
	const { hasFiles, hasBtw, hasTerminal } = getWorkspaceSurfaceAvailability(sessionId);
	const current = workspaceStore.activeSurface;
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
