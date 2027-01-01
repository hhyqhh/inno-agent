import { useAppStore } from "./app-store.js";
import { resolveBtwSessionId, useBtwStore } from "./btw-store.js";
import { useSessionsStore } from "./sessions-store.js";
import { useSubagentStore } from "./subagent-store.js";
import { useTerminalStore } from "./terminal-store.js";
import {
	btwTabIdFromKey,
	btwTabKey,
	isBtwTabKey,
	isSubagentTabKey,
	isTerminalTabKey,
	previewTabKey,
	terminalTabIdFromKey,
	terminalTabKey,
	useWorkspaceStore,
	WORKSPACE_CONVERSATION_TAB,
} from "./workspace-store.js";

export const WORKSPACE_STREAM_TAB = "__generated-preview__";

let tabActivationSeq = 0;
let lastActiveTabKey: string | null = null;
const tabActivatedSeq = new Map<string, number>();

function getWorkspaceSurfaceAvailability(sessionId: string | null = useSessionsStore.getState().currentSessionId) {
	const workspace = useWorkspaceStore.getState();
	const btw = useBtwStore.getState();
	const hasFiles = workspace.previewTabs.length > 0 || Boolean(workspace.streamingPreview);
	const btwSessionId = resolveBtwSessionId(sessionId, useSessionsStore.getState().isWelcomeView());
	const hasBtw = btw.docked && btw.dockedTabsFor(btwSessionId).length > 0;
	const hasTerminal = useTerminalStore.getState().dockedTabs.length > 0;
	const hasSubagent = useSubagentStore.getState().tabsFor(sessionId).length > 0;
	return { hasFiles, hasBtw, hasTerminal, hasSubagent, btwSessionId };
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
		...useSubagentStore.getState().tabsFor(sessionId).map((tab) => tab.key),
	];
	return workspace.syncTabOrder(liveKeys);
}

function resolveActiveWorkspaceTabKey(
	sessionId: string | null = useSessionsStore.getState().currentSessionId,
): string | null {
	const workspace = useWorkspaceStore.getState();
	const welcome = useSessionsStore.getState().isWelcomeView();
	const hasConversation = Boolean(sessionId) && !welcome;
	if (useAppStore.getState().workspaceMode === "full" && hasConversation && workspace.activeSurface === "conversation") {
		return WORKSPACE_CONVERSATION_TAB;
	}
	const btw = useBtwStore.getState();
	const btwSessionId = resolveBtwSessionId(sessionId, welcome);
	const dockedBtw = btw.docked ? btw.dockedTabsFor(btwSessionId) : [];
	if (workspace.activeSurface === "btw" && dockedBtw.length > 0) {
		const activeId = btw.activeTabFor(btwSessionId)?.id;
		const resolved = dockedBtw.some((tab) => tab.id === activeId) ? activeId : dockedBtw[0]?.id;
		return resolved ? btwTabKey(resolved) : null;
	}
	const dockedTerminal = useTerminalStore.getState().dockedTabs;
	if (workspace.activeSurface === "terminal" && dockedTerminal.length > 0) {
		const activeTerminalId = useTerminalStore.getState().activeDockedTab?.id ?? dockedTerminal[0]?.id;
		return activeTerminalId ? terminalTabKey(activeTerminalId) : null;
	}
	const subagentTabs = useSubagentStore.getState().tabsFor(sessionId);
	if (workspace.activeSurface === "subagent" && subagentTabs.length > 0) {
		return useSubagentStore.getState().activeTabFor(sessionId)?.key ?? subagentTabs[0]?.key ?? null;
	}
	if (workspace.streamingPreview) return WORKSPACE_STREAM_TAB;
	return workspace.activePreviewPath;
}

function syncTabRecency(
	liveKeys: readonly string[],
	sessionId: string | null = useSessionsStore.getState().currentSessionId,
): void {
	const workspace = useWorkspaceStore.getState();
	const welcome = useSessionsStore.getState().isWelcomeView();
	const liveSet = new Set(liveKeys);
	if (useAppStore.getState().workspaceMode === "full" && Boolean(sessionId) && !welcome) {
		liveSet.add(WORKSPACE_CONVERSATION_TAB);
	}
	if (workspace.streamingPreview) liveSet.add(WORKSPACE_STREAM_TAB);
	for (const key of tabActivatedSeq.keys()) {
		if (!liveSet.has(key)) tabActivatedSeq.delete(key);
	}
	const activeKey = resolveActiveWorkspaceTabKey(sessionId);
	if (activeKey && liveSet.has(activeKey)) {
		if (activeKey !== lastActiveTabKey || !tabActivatedSeq.has(activeKey)) {
			tabActivatedSeq.set(activeKey, ++tabActivationSeq);
		}
		lastActiveTabKey = activeKey;
	} else {
		lastActiveTabKey = null;
	}
}

/** Return the non-emitting MRU activation sequence map across all live workspace tabs. */
export function getWorkspaceTabRecency(
	sessionId: string | null = useSessionsStore.getState().currentSessionId,
): ReadonlyMap<string, number> {
	const liveKeys = getOrderedWorkspaceTabKeys(sessionId);
	syncTabRecency(liveKeys, sessionId);
	return tabActivatedSeq;
}

// Keep tabOrder and MRU activation sequence synchronized immediately when any
// participating store mutates so cross-store creation and switching preserve
// exact ordering even before React re-renders.
const syncOrderFromCurrentSession = () => {
	const sessionId = useSessionsStore.getState().currentSessionId;
	const liveKeys = getOrderedWorkspaceTabKeys(sessionId);
	syncTabRecency(liveKeys, sessionId);
};
useWorkspaceStore.subscribe(syncOrderFromCurrentSession);
useBtwStore.subscribe(syncOrderFromCurrentSession);
useSubagentStore.subscribe(syncOrderFromCurrentSession);
useTerminalStore.subscribe(syncOrderFromCurrentSession);
useSessionsStore.subscribe(syncOrderFromCurrentSession);
useAppStore.subscribe((state, prevState) => {
	if (state.workspaceMode !== prevState.workspaceMode) syncOrderFromCurrentSession();
});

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
	if (isSubagentTabKey(key)) {
		if (!useSubagentStore.getState().tabsFor(sessionId).some((tab) => tab.key === key)) return false;
		if (sessionId) useSubagentStore.getState().selectTab(sessionId, key);
		useWorkspaceStore.getState().setActiveSurface("subagent");
		return true;
	}
	const workspace = useWorkspaceStore.getState();
	if (!workspace.previewTabs.some((tab) => previewTabKey(tab) === key)) return false;
	workspace.activatePreview(key);
	return true;
}

/** Whether the right workspace currently holds any open file, stream, btw, or terminal tab. */
export function hasWorkspaceContent(sessionId: string | null = useSessionsStore.getState().currentSessionId): boolean {
	const { hasFiles, hasBtw, hasTerminal, hasSubagent } = getWorkspaceSurfaceAvailability(sessionId);
	return hasFiles || hasBtw || hasTerminal || hasSubagent;
}

/**
 * Prepare the workspace surface for an explicit user-triggered open action.
 * Opens a start page ONLY when the workspace has no open tabs of any kind;
 * otherwise restores an existing surface without injecting a start page.
 */
export function ensureWorkspaceOpenSurface(sessionId: string | null = useSessionsStore.getState().currentSessionId): boolean {
	const workspace = useWorkspaceStore.getState();
	const { hasFiles, hasBtw, hasTerminal, hasSubagent } = getWorkspaceSurfaceAvailability(sessionId);
	if (!hasFiles && !hasBtw && !hasTerminal && !hasSubagent) {
		workspace.setActiveSurface("preview");
		workspace.openStartPage();
		return true;
	}
	if (workspace.activeSurface === "btw" && hasBtw) return false;
	if (workspace.activeSurface === "terminal" && hasTerminal) return false;
	if (workspace.activeSurface === "subagent" && hasSubagent) return false;
	if (workspace.activeSurface === "preview" && hasFiles) return false;
	if (hasFiles) workspace.setActiveSurface("preview");
	else if (hasBtw) workspace.setActiveSurface("btw");
	else if (hasTerminal) workspace.setActiveSurface("terminal");
	else if (hasSubagent) workspace.setActiveSurface("subagent");
	return false;
}

/**
 * Reconcile the right workspace after any tab (file, start page, stream, docked
 * btw, docked terminal, or subagent) is closed or undocked. Prefers the visual neighbor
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
	const { hasFiles, hasBtw, hasTerminal, hasSubagent } = getWorkspaceSurfaceAvailability(sessionId);
	const current = workspace.activeSurface;
	if (current === "conversation" && (hasFiles || hasBtw || hasTerminal || hasSubagent)) return;
	if (current === "btw" && hasBtw) return;
	if (current === "terminal" && hasTerminal) return;
	if (current === "subagent" && hasSubagent) return;
	if (current === "preview" && hasFiles) return;
	if (hasFiles) {
		workspace.setActiveSurface("preview");
	} else if (hasBtw) {
		workspace.setActiveSurface("btw");
	} else if (hasTerminal) {
		workspace.setActiveSurface("terminal");
	} else if (hasSubagent) {
		workspace.setActiveSurface("subagent");
	} else {
		workspace.setActiveSurface("preview");
		useAppStore.getState().setWorkspaceMode("collapsed");
	}
}

/**
 * Bring the conversation surface back in front of a full-screen workspace when a
 * session is opened from the sidebar. Returns false when that session is already
 * the mounted conversation, so the caller skips re-opening it and keeps its live
 * stream attached.
 */
export function revealConversationForSession(sessionId: string): boolean {
	if (useAppStore.getState().workspaceMode !== "full") return true;
	useWorkspaceStore.getState().setActiveSurface("conversation");
	const sessions = useSessionsStore.getState();
	return sessions.currentSessionId !== sessionId || sessions.isWelcomeView();
}
