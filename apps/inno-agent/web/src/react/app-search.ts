import type { MutableRefObject } from "react";
import type { SearchResult } from "../../../src/shared/search.js";
import { WORKSPACE_DEFAULT_WIDTH } from "../stores/app-layout.js";
import { useAppStore } from "../stores/app-store.js";
import { useNotebookStore } from "../stores/notebook-store.js";
import { useSessionsStore } from "../stores/sessions-store.js";
import { useWorkspaceStore } from "../stores/workspace-store.js";
import { useWorkspacesStore } from "../stores/workspaces-store.js";
import type { ConversationSearchTarget } from "./chat/chat-scroll.js";

let initializationPromise: Promise<void> | null = null;

export function initializeApp(): Promise<void> {
	if (initializationPromise) return initializationPromise;
	initializationPromise = (async () => {
		await Promise.all([useSessionsStore.getState().load(), useWorkspacesStore.getState().load()]);
		const requestedSession = new URL(window.location.href).searchParams.get("session");
		if (requestedSession) await useSessionsStore.getState().openSession(requestedSession, { historyMode: "none" });
	})();
	return initializationPromise;
}

export async function navigateAppSearchResult(
	result: SearchResult,
	deps: {
		requestIdRef: MutableRefObject<number>;
		workbenchLayout: boolean;
		openFilePreview: (minimumWidth: number) => Promise<void>;
		setSearchTarget: (target: ConversationSearchTarget | null) => void;
	},
): Promise<void> {
	const { requestIdRef, workbenchLayout, openFilePreview, setSearchTarget } = deps;
	const requestId = ++requestIdRef.current;
	setSearchTarget(null);
	if (!workbenchLayout) useAppStore.getState().setSidebarCollapsed(true);
	if (result.category === "conversation") {
		if (!result.sessionId) return;
		useAppStore.getState().setPage("chat");
		const sessions = useSessionsStore.getState();
		if (result.sessionId !== sessions.currentSessionId || sessions.openingSessionId === result.sessionId) {
			await sessions.openSession(result.sessionId);
		}
		if (requestId !== requestIdRef.current || useSessionsStore.getState().currentSessionId !== result.sessionId || useAppStore.getState().page !== "chat") return;
		// A fullscreen file hides the mounted chat. Reveal the conversation
		// before its search effect consumes the target and scrolls to the hit.
		if (useAppStore.getState().workspaceMode === "full") useWorkspaceStore.getState().setActiveSurface("conversation");
		if (result.entryId) setSearchTarget({ sessionId: result.sessionId, entryId: result.entryId, query: result.query });
		return;
	}
	if (result.category === "workspace" || result.category === "file") {
		const { workspaceId, path } = result;
		if (!workspaceId || (result.category === "file" && !path)) return;
		useAppStore.getState().setPage("chat");
		useAppStore.getState().setRightPanelTab("preview");
		// Start navigation before waiting for the tree. An older tree request
		// used to resume after a newer hit and open the path in its workspace.
		const tree = useWorkspaceStore.getState().setActiveWorkspace(workspaceId);
		const file = result.category === "file" && path
			? useWorkspaceStore.getState().selectFile(path, undefined, workspaceId)
			: useWorkspaceStore.getState().openStartPage();
		await Promise.all([tree, file, openFilePreview(WORKSPACE_DEFAULT_WIDTH)]);
		return;
	}
	useAppStore.getState().setPage("notebook");
	if (result.path) await useNotebookStore.getState().selectPage(result.path);
}
