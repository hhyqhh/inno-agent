import { useCallback, useEffect, useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import { useAppStore, type AppPage, type WorkspaceMode } from "@inno-web/stores/app-store.js";
import { useSessionsStore } from "@inno-web/stores/sessions-store.js";
import { useSettingsStore } from "@inno-web/stores/settings-store.js";
import { useWorkspacesStore } from "@inno-web/stores/workspaces-store.js";
import { ChatCenter } from "@inno-web/react/ChatCenter.js";
import { FeaturePage } from "@inno-web/react/FeaturePage.js";
import { SessionSidebar } from "@inno-web/react/SessionSidebar.js";
import { NoticeHost, PromptHost } from "@inno-web/react/ui/index.js";
import { WorkspacePanel } from "@inno-web/react/WorkspacePanel.js";
import { fetchCaseIndex } from "./cases.js";
import { mockBackend } from "./mock/runtime.js";
import { ReplayTransport } from "./replay/Transport.js";

let initializationPromise: Promise<void> | null = null;

/**
 * Boot the real product stores against the mock backend, then open the case
 * from the URL hash (or the first case) so the replay starts immediately.
 */
function initializeShowcase(): Promise<void> {
	if (initializationPromise) return initializationPromise;
	initializationPromise = (async () => {
		const cases = await fetchCaseIndex();
		mockBackend.setCases(cases);
		// Preload every case doc so the sidebar/workspace names render from real
		// data and case switches are instant.
		await Promise.all(
			cases.map(async (c) => {
				const { fetchCase } = await import("./cases.js");
				mockBackend.registerDoc(await fetchCase(c.id));
			}),
		);
		await Promise.all([useSessionsStore.getState().load(), useWorkspacesStore.getState().load()]);
		void useSettingsStore.getState().load();
		const hashMatch = /^#\/case\/([^/]+)$/.exec(window.location.hash);
		const initialId = hashMatch ? decodeURIComponent(hashMatch[1]) : cases[0]?.id;
		if (initialId) await useSessionsStore.getState().openSession(initialId, { historyMode: "none" });
	})().catch((err) => {
		console.error("[showcase] init failed:", err);
	});
	return initializationPromise;
}

/**
 * The showcase shell: the product's REAL sidebar, chat center and workspace
 * panel, plus the replay transport overlay. Nothing here is a copy — every
 * pixel of the chat experience comes from apps/inno-agent/web source.
 */
export function App() {
	const app = useAppStore(
		useShallow((s) => ({
			page: s.page,
			sidebarCollapsed: s.sidebarCollapsed,
			workspaceMode: s.workspaceMode,
			workspaceWidth: s.workspaceWidth,
		})),
	);
	const currentSessionId = useSessionsStore((s) => s.currentSessionId);

	useEffect(() => {
		void initializeShowcase();
	}, []);

	// Keep the URL hash in sync so cases are deep-linkable.
	useEffect(() => {
		if (!currentSessionId) return;
		const target = `#/case/${encodeURIComponent(currentSessionId)}`;
		if (window.location.hash !== target) {
			window.history.replaceState(null, "", target);
		}
	}, [currentSessionId]);

	// Back/forward navigation between cases.
	useEffect(() => {
		const onHashChange = () => {
			const match = /^#\/case\/([^/]+)$/.exec(window.location.hash);
			const id = match ? decodeURIComponent(match[1]) : null;
			if (id && id !== useSessionsStore.getState().currentSessionId) {
				void useSessionsStore.getState().openSession(id, { historyMode: "none" });
			}
		};
		window.addEventListener("hashchange", onHashChange);
		return () => window.removeEventListener("hashchange", onHashChange);
	}, []);

	const setWorkspaceMode = useCallback((mode: WorkspaceMode) => useAppStore.getState().setWorkspaceMode(mode), []);
	const setWorkspaceWidth = useCallback((width: number) => useAppStore.getState().setWorkspaceWidth(width), []);
	const noopSearch = useCallback(() => {}, []);
	const openPreviewFile = useCallback((minimumWidth: number) => {
		const appState = useAppStore.getState();
		appState.setRightPanelTab("preview");
		appState.setWorkspaceWidth(Math.max(minimumWidth, appState.workspaceWidth));
		appState.setWorkspaceMode("half");
	}, []);

	// Same viewport breakpoint behavior as the product shell: collapse the
	// sidebar and workspace panel when the window narrows.
	const userExpandedSidebar = useRef(false);
	useEffect(() => {
		const mql = window.matchMedia("(max-width: 960px)");
		const handler = (e: MediaQueryListEvent | MediaQueryList) => {
			if (e.matches) {
				if (!useAppStore.getState().sidebarCollapsed) {
					userExpandedSidebar.current = false;
					useAppStore.getState().setSidebarCollapsed(true);
				}
			} else if (useAppStore.getState().sidebarCollapsed && !userExpandedSidebar.current) {
				useAppStore.getState().setSidebarCollapsed(false);
			}
		};
		handler(mql);
		mql.addEventListener("change", handler);
		return () => mql.removeEventListener("change", handler);
	}, []);

	useEffect(() => {
		const mql = window.matchMedia("(max-width: 820px)");
		const handler = (e: MediaQueryListEvent | MediaQueryList) => {
			if (e.matches && useAppStore.getState().workspaceMode === "half") {
				useAppStore.getState().setWorkspaceMode("collapsed");
			}
		};
		handler(mql);
		mql.addEventListener("change", handler);
		return () => mql.removeEventListener("change", handler);
	}, []);

	const chatVisible = app.page === "chat";
	const layoutWorkspaceMode = chatVisible ? app.workspaceMode : "collapsed";

	return (
		<div
			className={`relative app-layout app-layout--browser app-layout--sidebar-${app.sidebarCollapsed ? "collapsed" : "expanded"} app-layout--workspace-${layoutWorkspaceMode}`}
				style={{ "--inno-workspace-width": `${app.workspaceWidth}px` } as React.CSSProperties}
			>
				<SessionSidebar
					collapsed={app.sidebarCollapsed}
					isDesktopWindow={false}
					onOpenSearch={noopSearch}
					onPreviewFile={openPreviewFile}
					onExpandSidebar={() => {
						userExpandedSidebar.current = true;
						useAppStore.getState().setSidebarCollapsed(false);
					}}
					chatContent={<ChatCenter onPreviewFile={openPreviewFile} />}
					workspaceContent={chatVisible ? (
						<WorkspacePanel
							mode={app.workspaceMode}
							width={app.workspaceWidth}
							onModeChange={setWorkspaceMode}
							onWidthChange={setWorkspaceWidth}
							onPreviewFile={openPreviewFile}
						/>
					) : undefined}
				/>
				{!chatVisible && <FeaturePage page={app.page as Exclude<AppPage, "chat">} isDesktopWindow={false} />}
			<ReplayTransport />
			<NoticeHost />
			<PromptHost />
		</div>
	);
}
