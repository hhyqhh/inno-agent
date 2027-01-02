import { motion, useReducedMotionConfig } from "motion/react";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { FileCode2, FileText, FolderOpen, Image, LoaderCircle, MessageCircleQuestion, MessageSquare, Plus, Sparkles, Terminal as TerminalIcon } from "lucide-react";
import { useWorkspaceStore, btwTabKey, isBtwTabKey, btwTabIdFromKey, isSubagentTabKey, terminalTabKey, isTerminalTabKey, terminalTabIdFromKey, WORKSPACE_CONVERSATION_TAB, isStartTab, isStartTabKey, previewTabKey, type StreamingWorkspacePreview, type WorkspacePreviewTab, type WorkspaceStoreState } from "../stores/workspace-store.js";
import { activateWorkspaceTabKey, getOrderedWorkspaceTabKeys, pickNeighborWorkspaceTabKey, reconcileWorkspaceAfterTabRemoved, WORKSPACE_STREAM_TAB } from "../stores/workspace-surface.js";
import { useWorkspacesStore } from "../stores/workspaces-store.js";
import { useAppStore } from "../stores/app-store.js";
import { resolveBtwSessionId, useBtwStore } from "../stores/btw-store.js";
import { subagentTabSnapshot, useSubagentStore, type SubagentOpenTab } from "../stores/subagent-store.js";
import { useTerminalStore } from "../stores/terminal-store.js";
import { subagentStatusLabel, SubagentRelayMark } from "./chat/SubagentMotionIcons.js";
import { formatTerminalTabTitle, TERMINAL_STATUS_DOT } from "./terminal/TerminalDrawer.js";
import { formatBtwTabTitle } from "./btw/btw-helpers.js";
import { useShallow } from "zustand/react/shallow";
import { useSessionsStore } from "../stores/sessions-store.js";
import { useChatStore } from "../stores/chat-store.js";
import { getConversationTitle } from "./chat/conversation-title.js";
import { isLiveLayoutResizing } from "./hooks.js";
import { WorkspaceTabSwitcher } from "./WorkspaceTabSwitcher.js";
import type { SwitcherBtwTabSummary, SwitcherFileTabInput, SwitcherStreamingPreviewInput } from "./workspace-tab-switcher-model.js";
import { ContextMenu, IconButton, promptConfirm, Tabs, focusWithoutTooltip, getTabTriggerId, type ContextMenuItem, useUITransition } from "./ui/index.js";

export const WORKSPACE_PREVIEW_TABS_ID = "workspace-previews";
export const STREAMING_PREVIEW_TAB = WORKSPACE_STREAM_TAB;

interface PreviewTabMeta extends SwitcherFileTabInput {
	key: string;
	isStart: boolean;
	isDirty: boolean;
}

const EMPTY_PREVIEW_TAB_METAS: PreviewTabMeta[] = [];
const EMPTY_BTW_TAB_SUMMARIES: SwitcherBtwTabSummary[] = [];
const EMPTY_SUBAGENT_TABS: SubagentOpenTab[] = [];

function samePreviewTabMetas(a: readonly PreviewTabMeta[], b: readonly PreviewTabMeta[]): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i += 1) {
		const x = a[i];
		const y = b[i];
		if (
			x.key !== y.key
			|| x.path !== y.path
			|| x.name !== y.name
			|| (x.workspaceId ?? null) !== (y.workspaceId ?? null)
			|| x.isStart !== y.isStart
			|| x.isLoading !== y.isLoading
			|| x.isDirty !== y.isDirty
		) {
			return false;
		}
	}
	return true;
}

function sameBtwTabSummaries(a: readonly SwitcherBtwTabSummary[], b: readonly SwitcherBtwTabSummary[]): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i += 1) {
		if (a[i].id !== b[i].id || a[i].title !== b[i].title || a[i].hasQuestion !== b[i].hasQuestion) {
			return false;
		}
	}
	return true;
}

type PreviewTabMetaProjector = (tabs: readonly WorkspacePreviewTab[]) => PreviewTabMeta[];
type BtwTabSummariesProjector = (
	dockedTabs: ReturnType<ReturnType<typeof useBtwStore.getState>["dockedTabsFor"]>,
	allTabs: ReturnType<ReturnType<typeof useBtwStore.getState>["tabsFor"]>,
	t: Parameters<typeof formatBtwTabTitle>[2],
) => SwitcherBtwTabSummary[];

function createPreviewTabMetasProjector(): PreviewTabMetaProjector {
	let cached = EMPTY_PREVIEW_TAB_METAS;
	return (tabs) => {
		const next: PreviewTabMeta[] = tabs.length === 0
			? EMPTY_PREVIEW_TAB_METAS
			: tabs.map((tab) => ({
				key: previewTabKey(tab),
				path: tab.path,
				name: tab.name,
				workspaceId: tab.workspaceId ?? null,
				isStart: isStartTab(tab),
				isLoading: tab.isLoading,
				isDirty: Boolean(tab.isEditing && tab.editBuffer !== (tab.file?.content ?? "")),
			}));
		if (samePreviewTabMetas(cached, next)) return cached;
		cached = next;
		return cached;
	};
}

function selectWorkspacePreviewHeader(s: WorkspaceStoreState, projectTabs: PreviewTabMetaProjector) {
	return {
		tabs: projectTabs(s.previewTabs),
		active: s.activePreviewPath,
		// Only subscribe to streaming header metadata (never content chunks),
		// avoiding 25Hz re-renders and ResizeObserver teardown during file streaming.
		hasStream: Boolean(s.streamingPreview),
		streamTitle: s.streamingPreview?.title ?? "",
		streamPath: s.streamingPreview?.path ?? "",
		streamStatus: (s.streamingPreview?.status ?? "streaming") as StreamingWorkspacePreview["status"],
		surface: s.activeSurface,
	};
}

function createBtwTabSummariesProjector(): BtwTabSummariesProjector {
	let cached = EMPTY_BTW_TAB_SUMMARIES;
	return (dockedTabs, allTabs, t) => {
		const next: SwitcherBtwTabSummary[] = dockedTabs.length === 0
			? EMPTY_BTW_TAB_SUMMARIES
			: dockedTabs.map((tab) => ({
				id: tab.id,
				title: formatBtwTabTitle(tab, allTabs, t, 14),
				hasQuestion: Boolean(tab.exchanges[0]?.question?.trim()),
			}));
		if (sameBtwTabSummaries(cached, next)) return cached;
		cached = next;
		return cached;
	};
}

function selectDockedBtwHeader(
	s: ReturnType<typeof useBtwStore.getState>,
	sessionId: string | null,
	welcome: boolean,
	t: Parameters<typeof formatBtwTabTitle>[2],
	projectSummaries: BtwTabSummariesProjector,
) {
	const btwSessionId = resolveBtwSessionId(sessionId, welcome);
	if (!s.docked) {
		return {
			sessionId: btwSessionId,
			docked: false,
			tabs: EMPTY_BTW_TAB_SUMMARIES,
			activeTabId: null as string | null,
		};
	}
	const dockedTabs = s.dockedTabsFor(btwSessionId);
	const allTabs = s.tabsFor(btwSessionId);
	const currentActive = s.activeTabFor(btwSessionId)?.id ?? null;
	const activeDockedId = dockedTabs.some((tab) => tab.id === currentActive)
		? currentActive
		: (dockedTabs[0]?.id ?? null);
	return {
		sessionId: btwSessionId,
		docked: true,
		tabs: projectSummaries(dockedTabs, allTabs, t),
		activeTabId: activeDockedId,
	};
}

export const WorkspacePreviewTabs = memo(function WorkspacePreviewTabs({ resizing = false }: { resizing?: boolean }) {
	const { t } = useTranslation();
	const transition = useUITransition("layout");
	const reducedMotion = useReducedMotionConfig();
	const root = useRef<HTMLDivElement>(null);
	const projectPreviewTabMetas = useMemo(createPreviewTabMetasProjector, []);
	const projectBtwTabSummaries = useMemo(createBtwTabSummariesProjector, []);
	const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; path: string } | null>(null);
	const [scrollFade, setScrollFade] = useState<{ left: boolean; right: boolean }>({ left: false, right: false });
	// Project previewTabs down to header metadata (excluding editBuffer) via an
	// external projector so editor keystrokes do not re-render the tab strip once
	// dirty state settles and Zustand selectors stay free of inline allocations.
	const state = useWorkspaceStore(
		useShallow((s) => selectWorkspacePreviewHeader(s, projectPreviewTabMetas)),
	);
	const mode = useAppStore((s) => s.workspaceMode);
	const workspaces = useWorkspacesStore((s) => s.workspaces);
	const session = useSessionsStore(
		useShallow((s) => ({
			id: s.currentSessionId,
			welcome: s.isWelcomeView(),
			metaName: s.sessions.find((item) => item.id === s.currentSessionId)?.name,
			metaHasTopic: s.sessions.find((item) => item.id === s.currentSessionId)?.hasTopic === true,
			opening: s.openingSessionId,
		})),
	);
	const btwState = useBtwStore(
		useShallow((s) => selectDockedBtwHeader(s, session.id, session.welcome, t, projectBtwTabSummaries)),
	);
	const terminalState = useTerminalStore(
		useShallow((s) => ({
			tabs: s.dockedTabs,
			totalTabCount: s.tabs.length,
			activeTabId: s.activeDockedTab?.id ?? null,
		})),
	);
	const subagentTabs = useSubagentStore((s) => (session.id && !session.welcome ? s.tabsFor(session.id) : EMPTY_SUBAGENT_TABS));
	const activeSubagentTabKey = useSubagentStore((s) => (session.id && !session.welcome ? s.activeTabFor(session.id)?.key ?? null : null));
	const subagentDetails = useSubagentStore((s) => s.detailsByTabKey);
	const overview = useSubagentStore((s) => session.id ? s.overviewsBySession[session.id] : undefined);
	const subagentSummaries = useMemo(() => subagentTabs.map((tab) => {
		const state = subagentDetails[tab.key];
		const status = subagentTabSnapshot(tab, overview).status ?? state?.detail?.status;
		const title = tab.label || tab.agent;
		const siblings = subagentTabs.filter((item) => (item.label || item.agent) === title);
		const label = siblings.length > 1 ? title + " · " + (siblings.indexOf(tab) + 1) : title;
		return { ...tab, label, status, error: Boolean(state?.error && !status) };
	}), [subagentTabs, subagentDetails, overview]);
	const hasConversation = Boolean(session.id) && !session.welcome;
	const conversationTab = mode === "full" && hasConversation;
	const newChatLabel = t("nav.newChat");
	const title = useChatStore((s) =>
		conversationTab
			? getConversationTitle(s.messages, session.metaName, session.metaHasTopic || session.opening === session.id, newChatLabel)
			: "",
	);
	const dockedBtwTabs = btwState.docked ? btwState.tabs : EMPTY_BTW_TAB_SUMMARIES;
	const btwTabVisible = dockedBtwTabs.length > 0;
	const dockedTerminalTabs = terminalState.tabs;
	const terminalTabVisible = dockedTerminalTabs.length > 0;
	const subagentTabVisible = subagentTabs.length > 0;
	const orderedTabKeys = getOrderedWorkspaceTabKeys(hasConversation ? session.id : null);
	const streamingPreviewMeta = useMemo<SwitcherStreamingPreviewInput | null>(
		() => (state.hasStream ? { title: state.streamTitle, path: state.streamPath, status: state.streamStatus } : null),
		[state.hasStream, state.streamPath, state.streamStatus, state.streamTitle],
	);
	const value = conversationTab && state.surface === "conversation"
		? WORKSPACE_CONVERSATION_TAB
		: btwTabVisible && state.surface === "btw" && btwState.activeTabId
			? btwTabKey(btwState.activeTabId)
			: terminalTabVisible && state.surface === "terminal" && terminalState.activeTabId
				? terminalTabKey(terminalState.activeTabId)
				: subagentTabVisible && state.surface === "subagent" && activeSubagentTabKey
					? activeSubagentTabKey
					: state.hasStream
						? STREAMING_PREVIEW_TAB
						: state.active ?? "";
	const terminalTabTitle = useCallback(
		(tab: (typeof dockedTerminalTabs)[number]) => formatTerminalTabTitle(tab, terminalState.totalTabCount, t),
		[t, terminalState.totalTabCount],
	);
	useEffect(() => {
		if (mode === "collapsed" || resizing) setCtxMenu(null);
	}, [mode, resizing]);
	useEffect(() => {
		if (state.surface === "conversation" && (mode !== "full" || !hasConversation)) {
			useWorkspaceStore.getState().setActiveSurface("preview");
		}
		if (state.surface === "btw" && !btwTabVisible) {
			useWorkspaceStore.getState().setActiveSurface("preview");
		}
		if (state.surface === "subagent" && !subagentTabVisible) {
			useWorkspaceStore.getState().setActiveSurface("preview");
		}
		if (state.surface === "terminal" && !terminalTabVisible) {
			useWorkspaceStore.getState().setActiveSurface("preview");
		}
	}, [mode, hasConversation, btwTabVisible, terminalTabVisible, subagentTabVisible, state.surface]);
	useEffect(() => {
		if (resizing || isLiveLayoutResizing() || (orderedTabKeys.length === 1 && isStartTabKey(value))) return;
		if (typeof document !== "undefined" && document.querySelector(".app-layout[data-window-expanding]")) return;
		const strip = root.current?.querySelector<HTMLElement>(".inno-workspace-tabs-strip");
		const activeEl = strip?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
		// Use inline: "center" so clicking the leftmost/rightmost visible tab
		// reveals adjacent off-screen tabs instead of stranding the user at the edge.
		activeEl?.scrollIntoView?.({
			block: "nearest",
			inline: "center",
			behavior: reducedMotion ? "auto" : "smooth",
		});
	}, [value, orderedTabKeys.length, reducedMotion, resizing]);
	useEffect(() => {
		const strip = root.current?.querySelector<HTMLElement>(".inno-workspace-tabs-strip");
		if (!strip) return;
		let settleTimer = 0;
		let frame = 0;
		const updateFade = () => {
			const left = strip.scrollLeft > 2;
			const right = strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 2;
			setScrollFade((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
		};
		const scheduleFade = () => {
			if (settleTimer) {
				window.clearTimeout(settleTimer);
				settleTimer = 0;
			}
			// Reading scrollLeft/clientWidth/scrollWidth on synchronous resize handlers forces a
			// full-document pre-layout reflow (60ms+ hitch on shrink); observe post-layout via
			// ResizeObserver and defer updates while the window is actively resizing or expanding.
			if (isLiveLayoutResizing() || strip.closest(".app-layout[data-window-expanding]")) {
				if (frame) {
					cancelAnimationFrame(frame);
					frame = 0;
				}
				settleTimer = window.setTimeout(() => {
					settleTimer = 0;
					updateFade();
				}, 150);
				return;
			}
			if (frame) return;
			frame = requestAnimationFrame(() => {
				frame = 0;
				updateFade();
			});
		};
		const onWheel = (event: WheelEvent) => {
			if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
			if (strip.scrollWidth <= strip.clientWidth) return;
			event.preventDefault();
			strip.scrollLeft += event.deltaY;
			updateFade();
		};
		// The initial ResizeObserver delivery already measures the strip.
		// Reading scrollWidth on mount forces layout of the opening workspace.
		strip.addEventListener("scroll", scheduleFade, { passive: true });
		strip.addEventListener("wheel", onWheel, { passive: false });
		let resizeObserver: ResizeObserver | null = null;
		if (typeof ResizeObserver === "function") {
			resizeObserver = new ResizeObserver(scheduleFade);
			resizeObserver.observe(strip);
		} else {
			scheduleFade();
			window.addEventListener("resize", scheduleFade);
		}
		return () => {
			if (frame) cancelAnimationFrame(frame);
			if (settleTimer) window.clearTimeout(settleTimer);
			strip.removeEventListener("scroll", scheduleFade);
			strip.removeEventListener("wheel", onWheel);
			resizeObserver?.disconnect();
			window.removeEventListener("resize", scheduleFade);
		};
	}, [orderedTabKeys.length, state.hasStream, value]);
	const activeSessionForReconcile = hasConversation ? session.id : null;
	const restoreFocusAfterClose = () => {
		requestAnimationFrame(() => {
			// When a tab is closed from the open switcher popover, keep focus
			// inside the switcher instead of stealing it back to the tab strip
			// on the next frame (which triggers DismissableLayer focusOutside
			// and unexpectedly closes the popover / sort menu).
			if (
				document.querySelector('.inno-workspace-vertical-popover[data-state="open"]')
				|| document.activeElement?.closest(".inno-workspace-vertical-popover, .inno-workspace-tab-sort-menu")
			) {
				return;
			}
			const btw = useBtwStore.getState();
			const workspace = useWorkspaceStore.getState();
			const btwSessionId = resolveBtwSessionId(activeSessionForReconcile, useSessionsStore.getState().isWelcomeView());
			const activeBtw = btw.docked && workspace.activeSurface === "btw"
				? (btw.dockedTabsFor(btwSessionId).find((tab) => tab.id === btw.activeTabFor(btwSessionId)?.id) ?? btw.dockedTabsFor(btwSessionId)[0])
				: null;
			const activeTerminal = workspace.activeSurface === "terminal"
				? useTerminalStore.getState().activeDockedTab
				: null;
			const activeSubagent = workspace.activeSurface === "subagent" && activeSessionForReconcile
				? useSubagentStore.getState().activeTabFor(activeSessionForReconcile)?.key ?? null
				: null;
			const next = useAppStore.getState().workspaceMode === "full" && hasConversation && workspace.activeSurface === "conversation"
				? WORKSPACE_CONVERSATION_TAB
				: activeBtw
					? btwTabKey(activeBtw.id)
					: activeTerminal
						? terminalTabKey(activeTerminal.id)
						: activeSubagent
							? activeSubagent
							: workspace.streamingPreview
								? STREAMING_PREVIEW_TAB
								: workspace.activePreviewPath;
			focusWithoutTooltip(next ? document.getElementById(getTabTriggerId(WORKSPACE_PREVIEW_TABS_ID, next))
				: document.querySelector<HTMLElement>(".inno-window-chrome-workspace-button"));
		});
	};
	const closeBtwTab = (tabId: string) => {
		const closingKey = btwTabKey(tabId);
		const neighborKey = value === closingKey ? pickNeighborWorkspaceTabKey(orderedTabKeys, closingKey) : null;
		const targetSessionId = btwState.sessionId;
		useBtwStore.getState().closeTab(targetSessionId, tabId);
		if (useBtwStore.getState().dockedTabsFor(targetSessionId).length === 0) {
			if (!useBtwStore.getState().floatingTabId) useBtwStore.getState().setDocked(false, targetSessionId);
		}
		// Collapse the workspace if this was the last remaining tab across all surfaces.
		reconcileWorkspaceAfterTabRemoved(activeSessionForReconcile, neighborKey);
		restoreFocusAfterClose();
	};
	const openNewBtwInWorkspace = () => {
		const targetSessionId = btwState.sessionId;
		useBtwStore.getState().createTab(targetSessionId, hasConversation ? undefined : { scope: "global", investigate: true });
		useBtwStore.getState().setDocked(true, targetSessionId);
		useWorkspaceStore.getState().setActiveSurface("btw");
	};
	const closeTerminalTab = (tabId: string) => {
		const closingKey = terminalTabKey(tabId);
		const neighborKey = value === closingKey ? pickNeighborWorkspaceTabKey(orderedTabKeys, closingKey) : null;
		void useTerminalStore.getState().closeTab(tabId).then(() => {
			reconcileWorkspaceAfterTabRemoved(activeSessionForReconcile, neighborKey);
			restoreFocusAfterClose();
		});
	};
	const openNewTerminalInWorkspace = () => {
		useTerminalStore.getState().createTab("docked");
		useWorkspaceStore.getState().setActiveSurface("terminal");
	};
	const closeSubagentTab = (tabKey: string) => {
		if (!activeSessionForReconcile) return;
		const neighborKey = value === tabKey ? pickNeighborWorkspaceTabKey(orderedTabKeys, tabKey) : null;
		useSubagentStore.getState().closeTab(activeSessionForReconcile, tabKey);
		reconcileWorkspaceAfterTabRemoved(activeSessionForReconcile, neighborKey);
		restoreFocusAfterClose();
	};
	const selectTabValue = (path: string) => {
		const workspace = useWorkspaceStore.getState();
		if (path === WORKSPACE_CONVERSATION_TAB) { workspace.setActiveSurface("conversation"); return; }
		if (isBtwTabKey(path)) {
			useBtwStore.getState().selectTab(btwState.sessionId, btwTabIdFromKey(path));
			workspace.setActiveSurface("btw");
			return;
		}
		if (isTerminalTabKey(path)) {
			useTerminalStore.getState().selectTab(terminalTabIdFromKey(path));
			workspace.setActiveSurface("terminal");
			return;
		}
		if (isSubagentTabKey(path)) {
			if (activeSessionForReconcile) useSubagentStore.getState().selectTab(activeSessionForReconcile, path);
			workspace.setActiveSurface("subagent");
			return;
		}
		if (path === STREAMING_PREVIEW_TAB) { workspace.setActiveSurface("preview"); return; }
		if (isStartTabKey(path)) { workspace.activatePreview(path); return; }
		// Switching loaded tabs keeps their previews stable. Explicit file
		// opens use selectFile to revalidate content after external writes.
		const tab = workspace.previewTabs.find((tab) => previewTabKey(tab) === path);
		if (tab?.file) workspace.activatePreview(path);
		else if (tab) void workspace.selectFile(tab.path, undefined, tab.workspaceId ?? null);
	};
	const close = async (path: string) => {
		if (useWorkspaceStore.getState().isTabTextDirty(path)) {
			const confirmed = await promptConfirm({
				message: t("workspace.discardUnsavedChanges", "当前文件有未保存的修改，确定放弃并关闭吗？"),
				confirmLabel: t("common.confirm", "确定"),
				cancelLabel: t("common.cancel", "取消"),
				danger: true,
			});
			if (!confirmed) return;
		}
		const neighborKey = value === path ? pickNeighborWorkspaceTabKey(orderedTabKeys, path) : null;
		useWorkspaceStore.getState().closePreview(path);
		if (useWorkspaceStore.getState().previewTabs.some((tab) => previewTabKey(tab) === path)) return;
		// Closing the last tab collapses the workspace instead of opening a start page.
		reconcileWorkspaceAfterTabRemoved(activeSessionForReconcile, neighborKey);
		restoreFocusAfterClose();
	};
	const closeTabKeys = async (keys: readonly string[], anchorKey?: string) => {
		if (keys.length === 0) return;
		// Confirm once for the entire batch so closing multiple dirty tabs never
		// prompts repeatedly or leaves a half-closed tab strip on cancel.
		const hasDirtyText = keys.some((key) => !isBtwTabKey(key) && !isTerminalTabKey(key) && !isSubagentTabKey(key) && useWorkspaceStore.getState().isTabTextDirty(key));
		if (hasDirtyText) {
			const confirmed = await promptConfirm({
				message: t("workspace.discardUnsavedChanges", "当前文件有未保存的修改，确定放弃并关闭吗？"),
				confirmLabel: t("common.confirm", "确定"),
				cancelLabel: t("common.cancel", "取消"),
				danger: true,
			});
			if (!confirmed) return;
		}
		const closingSet = new Set(keys);
		const activeWasClosed = closingSet.has(value);
		const terminalPromises: Array<Promise<void>> = [];
		let closedAnyBtw = false;
		for (const key of keys) {
			if (isBtwTabKey(key)) {
				useBtwStore.getState().closeTab(btwState.sessionId, btwTabIdFromKey(key));
				closedAnyBtw = true;
			} else if (isTerminalTabKey(key)) {
				terminalPromises.push(useTerminalStore.getState().closeTab(terminalTabIdFromKey(key)));
			} else if (isSubagentTabKey(key)) {
				if (activeSessionForReconcile) useSubagentStore.getState().closeTab(activeSessionForReconcile, key);
			} else {
				useWorkspaceStore.getState().closePreview(key);
			}
		}
		if (closedAnyBtw && useBtwStore.getState().dockedTabsFor(btwState.sessionId).length === 0 && !useBtwStore.getState().floatingTabId) {
			useBtwStore.getState().setDocked(false, btwState.sessionId);
		}
		const finalize = () => {
			if (anchorKey && activeWasClosed) {
				activateWorkspaceTabKey(anchorKey, activeSessionForReconcile);
			} else {
				reconcileWorkspaceAfterTabRemoved(activeSessionForReconcile);
			}
			restoreFocusAfterClose();
		};
		if (terminalPromises.length > 0) {
			void Promise.all(terminalPromises).then(finalize);
		} else {
			finalize();
		}
	};
	const openMenu = (event: MouseEvent, path: string) => {
		event.preventDefault();
		event.stopPropagation();
		setCtxMenu({ x: event.clientX, y: event.clientY, path });
	};
	const menuItems = (): ContextMenuItem[] => {
		if (!ctxMenu) return [];
		const items: ContextMenuItem[] = [];
		if (ctxMenu.path === STREAMING_PREVIEW_TAB) {
			items.push({
				label: t("files.closePreview", { name: state.streamTitle }),
				onSelect: () => {
					useWorkspaceStore.getState().clearStreamingPreview();
					reconcileWorkspaceAfterTabRemoved(activeSessionForReconcile);
				},
			});
		} else {
			const index = orderedTabKeys.indexOf(ctxMenu.path);
			if (index < 0) return [];
			if (isBtwTabKey(ctxMenu.path)) {
				const btwTab = dockedBtwTabs.find((item) => btwTabKey(item.id) === ctxMenu.path);
				if (!btwTab) return [];
				items.push({ label: t("files.closePreview", { name: btwTab.title }), onSelect: () => closeBtwTab(btwTab.id) });
			} else if (isTerminalTabKey(ctxMenu.path)) {
				const termTab = dockedTerminalTabs.find((item) => terminalTabKey(item.id) === ctxMenu.path);
				if (!termTab) return [];
				items.push({ label: t("terminal.closeTab", { name: terminalTabTitle(termTab) }), onSelect: () => closeTerminalTab(termTab.id) });
			} else if (isSubagentTabKey(ctxMenu.path)) {
				const saTab = subagentSummaries.find((item) => item.key === ctxMenu.path);
				if (!saTab) return [];
				const name = saTab.label || saTab.agent;
				items.push({ label: t("files.closePreview", { name }), onSelect: () => closeSubagentTab(saTab.key) });
			} else {
				const tab = state.tabs.find((item) => item.key === ctxMenu.path);
				if (!tab) return [];
				items.push({ label: t("files.closePreview", { name: tab.isStart ? t("workspaceStart.tab") : tab.name }), onSelect: () => { void close(ctxMenu.path); } });
			}
			if (orderedTabKeys.length > 1) {
				items.push({
					label: t("files.closeOtherTabs"),
					onSelect: () => { void closeTabKeys(orderedTabKeys.filter((key) => key !== ctxMenu.path), ctxMenu.path); },
				});
			}
			if (index < orderedTabKeys.length - 1) {
				items.push({
					label: t("files.closeTabsToRight"),
					onSelect: () => { void closeTabKeys(orderedTabKeys.slice(index + 1), ctxMenu.path); },
				});
			}
		}
		if (orderedTabKeys.length > 0) {
			items.push({
				label: t("files.closeAllTabs"),
				onSelect: () => { void closeTabKeys(orderedTabKeys); },
			});
		}
		return items;
	};
	const previewTabsByKey = new Map(state.tabs.map((tab) => [tab.key, tab] as const));
	const btwTabsByKey = new Map(dockedBtwTabs.map((tab) => [btwTabKey(tab.id), tab] as const));
	const terminalTabsByKey = new Map(dockedTerminalTabs.map((tab) => [terminalTabKey(tab.id), tab] as const));
	const subagentTabsByKey = new Map(subagentSummaries.map((tab) => [tab.key, tab] as const));
	const orderedTabItems = orderedTabKeys.flatMap((key) => {
		const previewTab = previewTabsByKey.get(key);
		if (previewTab) {
			const isStart = previewTab.isStart;
			const name = isStart ? t("workspaceStart.tab") : previewTab.name;
			const Icon = previewTab.isLoading ? LoaderCircle : /\.(png|jpe?g|gif|webp|svg)$/i.test(previewTab.name) ? Image : /\.(tsx?|jsx?|py|json|css|sh|yaml|sql)$/i.test(previewTab.name) ? FileCode2 : FileText;
			const dirty = previewTab.isDirty;
			const workspaceName = workspaces.find((workspace) => workspace.id === previewTab.workspaceId)?.name ?? t("workspace.tempWorkspaceLabel");
			const duplicateName = state.tabs.some((other) => other !== previewTab && other.name === previewTab.name);
			return [{
				value: key,
				ariaLabel: duplicateName ? `${name} · ${workspaceName}` : name,
				title: isStart ? name : `${workspaceName} / ${previewTab.path}`,
				label: <>{isStart ? <FolderOpen size={14} strokeWidth={1.75} /> : <Icon size={14} strokeWidth={1.75} className={previewTab.isLoading ? "animate-spin" : ""} />}<span className="truncate">{name}</span>{dirty ? <span className="inno-workspace-tab-dirty flex-none ml-px text-[length:calc(var(--inno-ui-font-size)+1px)] leading-none text-inno-accent" aria-label={t("files.unsavedChanges")}>•</span> : null}</>,
				close: { label: t("files.closePreview", { name }), onClose: () => { void close(key); } },
				onContextMenu: (event: MouseEvent) => openMenu(event, key),
			}];
		}
		const btwTab = btwTabsByKey.get(key);
		if (btwTab) {
			const labelText = btwTab.title;
			return [{
				value: key,
				ariaLabel: labelText,
				// Avoid repeating "随便问问 · 随便问问" on unasked tabs; keep the prefix once titled by a question.
				title: btwTab.hasQuestion ? `${t("btw.title")} · ${labelText}` : labelText,
				label: <><MessageCircleQuestion size={14} strokeWidth={1.8} className="shrink-0 text-[var(--inno-accent)]" /><span className="truncate">{labelText}</span></>,
				close: { label: t("files.closePreview", { name: labelText }), onClose: () => closeBtwTab(btwTab.id) },
				onContextMenu: (event: MouseEvent) => openMenu(event, key),
			}];
		}
		const terminalTab = terminalTabsByKey.get(key);
		if (terminalTab) {
			const labelText = terminalTabTitle(terminalTab);
			return [{
				value: key,
				ariaLabel: labelText,
				title: terminalTab.cwd ? `${labelText} · ${terminalTab.cwd}` : labelText,
				label: <>
					<span className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${TERMINAL_STATUS_DOT[terminalTab.status]}`} />
					<TerminalIcon size={14} strokeWidth={1.8} className="shrink-0 text-[var(--inno-text-muted)]" />
					<span className="truncate">{labelText}</span>
				</>,
				close: { label: t("terminal.closeTab", { name: labelText }), onClose: () => closeTerminalTab(terminalTab.id) },
				onContextMenu: (event: MouseEvent) => openMenu(event, key),
			}];
		}
		const saTab = subagentTabsByKey.get(key);
		if (saTab) {
			const labelText = saTab.label || saTab.agent;
			const status = saTab.status;
			const description = status ? subagentStatusLabel(status, t)
				: saTab.error ? t("subagent.pane.unavailable", "状态暂不可用") : t("subagent.pane.loading", "正在加载子代理记录…");
			const name = labelText === saTab.agent || labelText.startsWith(saTab.agent + " · ") ? labelText : saTab.agent + " · " + labelText;
			return [{
				value: key,
				ariaLabel: name + " · " + description,
				title: `${t("subagent.pane.tabPrefix", "子代理")} · ${name} · ${description}`,
				label: <>
					{status ? <SubagentRelayMark status={status} size={14} /> : <LoaderCircle size={14} className={saTab.error ? "text-inno-warning" : "motion-safe:animate-spin"} />}
					<span className="truncate">{labelText}</span>
				</>,
				close: { label: t("files.closePreview", { name: labelText }), onClose: () => closeSubagentTab(saTab.key) },
				onContextMenu: (event: MouseEvent) => openMenu(event, key),
			}];
		}
		return [];
	});
	const closeStreamTab = () => {
		useWorkspaceStore.getState().clearStreamingPreview();
		reconcileWorkspaceAfterTabRemoved(activeSessionForReconcile);
	};

	return (
		<div className="inno-workspace-tabs flex flex-1 h-full min-w-0 items-center gap-1 overflow-x-hidden overflow-y-hidden [scrollbar-width:none]" ref={root}>
			<WorkspaceTabSwitcher
				activeKey={value}
				orderedTabKeys={orderedTabKeys}
				conversationTab={conversationTab}
				conversationTitle={title}
				fileTabs={state.tabs}
				streamingPreview={streamingPreviewMeta}
				btwTabs={dockedBtwTabs}
				terminalTabs={dockedTerminalTabs}
				subagentTabs={subagentSummaries}
				onCloseSubagent={closeSubagentTab}
				terminalTabTitle={terminalTabTitle}
				workspaces={workspaces}
				hasConversation={hasConversation}
				sessionId={activeSessionForReconcile}
				collapsed={mode === "collapsed"}
				resizing={resizing}
				onSelect={selectTabValue}
				onClosePreview={(key) => { void close(key); }}
				onCloseStream={closeStreamTab}
				onCloseBtw={closeBtwTab}
				onCloseTerminal={closeTerminalTab}
				onNewBtw={openNewBtwInWorkspace}
				onNewTerminal={openNewTerminalInWorkspace}
				onNewStartPage={() => useWorkspaceStore.getState().newStartPage()}
			/>
			<Tabs
				className={`inno-workspace-tabs-strip${scrollFade.left ? " has-fade-left" : ""}${scrollFade.right ? " has-fade-right" : ""}`}
				id={WORKSPACE_PREVIEW_TABS_ID}
				ariaLabel={t("files.previewTabs")}
				variant="ghost"
				value={value}
				onValueChange={selectTabValue}
				items={[
					...(conversationTab ? [{
						value: WORKSPACE_CONVERSATION_TAB,
						ariaLabel: title,
						title: `${t("nav.chat")} · ${title}`,
						label: <>
							<MessageSquare size={14} strokeWidth={1.75} />
							{/* The CSS track carries the tab button. Project only its title
							    on mode changes so a sidebar move cannot offset the tab. */}
							<motion.span layout={resizing ? false : "position"} layoutId={resizing ? undefined : "inno-conversation-title"} layoutDependency={mode} transition={transition} className="truncate">{title}</motion.span>
						</>,
						panelId: "workspace-conversation-panel",
						className: "inno-workspace-conversation-tab max-w-[240px]",
					}] : []),
					...orderedTabItems,
					...(state.hasStream ? [{ value: STREAMING_PREVIEW_TAB, ariaLabel: state.streamTitle, label: <><Sparkles size={14} strokeWidth={1.75} /><span className="truncate">{state.streamTitle}</span></>, close: { label: t("files.closePreview", { name: state.streamTitle }), onClose: closeStreamTab }, onContextMenu: (event: MouseEvent) => openMenu(event, STREAMING_PREVIEW_TAB) }] : []),
				]}
			/>
			<IconButton size="xs" className="inno-workspace-tabs-add shrink-0" title={t("workspaceStart.open")} aria-label={t("workspaceStart.open")} onClick={() => useWorkspaceStore.getState().newStartPage()}><Plus size={15} strokeWidth={1.8} /></IconButton>
			{ctxMenu && <ContextMenu x={ctxMenu.x} y={ctxMenu.y} items={menuItems()} onClose={() => setCtxMenu(null)} />}
		</div>
	);
});
