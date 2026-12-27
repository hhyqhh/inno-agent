import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { memo, useEffect, useRef, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { FileCode2, FileText, FolderOpen, Image, List, LoaderCircle, MessageCircleQuestion, MessageSquare, Plus, Search, Sparkles, Terminal as TerminalIcon, X } from "lucide-react";
import { useWorkspaceStore, btwTabKey, isBtwTabKey, btwTabIdFromKey, terminalTabKey, isTerminalTabKey, terminalTabIdFromKey, WORKSPACE_CONVERSATION_TAB, isStartTab, isStartTabKey, previewTabKey } from "../stores/workspace-store.js";
import { activateWorkspaceTabKey, getOrderedWorkspaceTabKeys, pickNeighborWorkspaceTabKey, reconcileWorkspaceAfterTabRemoved } from "../stores/workspace-surface.js";
import { useWorkspacesStore } from "../stores/workspaces-store.js";
import { useAppStore } from "../stores/app-store.js";
import { resolveBtwSessionId, useBtwStore } from "../stores/btw-store.js";
import { useTerminalStore } from "../stores/terminal-store.js";
import { formatTerminalTabTitle, TERMINAL_STATUS_DOT } from "./terminal/TerminalDrawer.js";
import { formatBtwTabTitle } from "./btw/btw-helpers.js";
import { useShallow } from "zustand/react/shallow";
import { useSessionsStore } from "../stores/sessions-store.js";
import { useChatStore } from "../stores/chat-store.js";
import { getConversationTitle } from "./chat/conversation-title.js";
import { isLiveLayoutResizing } from "./hooks.js";
import { ContextMenu, IconButton, Tabs, focusWithoutTooltip, getTabTriggerId, type ContextMenuItem, useUITransition } from "./ui/index.js";

export const WORKSPACE_PREVIEW_TABS_ID = "workspace-previews";
export const STREAMING_PREVIEW_TAB = "__generated-preview__";

const VERTICAL_GROUP_CLASS = "inno-workspace-vertical-group flex flex-col gap-px";
const VERTICAL_GROUP_LABEL_CLASS = "inno-workspace-vertical-group-label px-2.5 pt-0.5 pb-1 text-inno-micro font-medium tracking-[0.02em] text-inno-text-subtle";
const VERTICAL_ITEM_CLASS = "inno-workspace-vertical-item group/vtab relative flex h-8 items-center gap-2 rounded-[7px] pl-2.5 pr-2 text-inno-caption font-medium text-inno-text-muted cursor-pointer transition-[background-color,color] duration-[120ms] ease hover:bg-inno-surface-muted hover:text-inno-text";
const VERTICAL_ITEM_ACTIVE_CLASS = "is-active bg-[color-mix(in_srgb,var(--inno-text)_7%,transparent)] text-inno-text";
const VERTICAL_CLOSE_CLASS = "inno-workspace-vertical-close inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] text-inno-text-subtle opacity-0 transition-[opacity,background-color,color] duration-[120ms] ease group-hover/vtab:opacity-100 group-[.is-active]/vtab:opacity-100 hover:bg-inno-border hover:text-inno-text";
const VERTICAL_ACTION_CLASS = "inno-workspace-vertical-action flex h-[30px] w-full items-center justify-start gap-2 rounded-[7px] px-2.5 text-xs font-medium whitespace-nowrap text-inno-text-muted cursor-pointer transition-[background-color,color] duration-[120ms] ease hover:bg-inno-surface-muted hover:text-inno-text";

export const WorkspacePreviewTabs = memo(function WorkspacePreviewTabs({ resizing = false }: { resizing?: boolean }) {
	const { t } = useTranslation();
	const transition = useUITransition("layout");
	const reducedMotion = useReducedMotion();
	const root = useRef<HTMLDivElement>(null);
	const verticalTriggerRef = useRef<HTMLButtonElement>(null);
	const verticalPopoverRef = useRef<HTMLDivElement>(null);
	const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; path: string } | null>(null);
	const [verticalOpen, setVerticalOpen] = useState(false);
	const [verticalQuery, setVerticalQuery] = useState("");
	const [popoverPos, setPopoverPos] = useState<{ top: number; left: number }>({ top: 44, left: 12 });
	const [scrollFade, setScrollFade] = useState<{ left: boolean; right: boolean }>({ left: false, right: false });
	const state = useWorkspaceStore(
		useShallow((s) => ({
			tabs: s.previewTabs,
			active: s.activePreviewPath,
			stream: s.streamingPreview,
			surface: s.activeSurface,
		})),
	);
	const mode = useAppStore((s) => s.workspaceMode);
	const workspaces = useWorkspacesStore((s) => s.workspaces);
	const session = useSessionsStore(
		useShallow((s) => ({
			id: s.currentSessionId,
			welcome: s.isWelcomeView(),
			meta: s.sessions.find((item) => item.id === s.currentSessionId),
			opening: s.openingSessionId,
		})),
	);
	const btwState = useBtwStore(
		useShallow((s) => {
			const btwSessionId = resolveBtwSessionId(session.id, session.welcome);
			const dockedTabs = s.dockedTabsFor(btwSessionId);
			const currentActive = s.activeTabFor(btwSessionId)?.id ?? null;
			const activeDockedId = dockedTabs.some((tab) => tab.id === currentActive)
				? currentActive
				: (dockedTabs[0]?.id ?? null);
			return {
				sessionId: btwSessionId,
				docked: s.docked,
				tabs: dockedTabs,
				allTabs: s.tabsFor(btwSessionId),
				activeTabId: activeDockedId,
			};
		}),
	);
	const terminalState = useTerminalStore(
		useShallow((s) => ({
			tabs: s.dockedTabs,
			totalTabCount: s.tabs.length,
			activeTabId: s.activeDockedTab?.id ?? null,
		})),
	);
	const messages = useChatStore((s) => s.messages);
	const hasConversation = Boolean(session.id) && !session.welcome;
	const conversationTab = mode === "full" && hasConversation;
	const dockedBtwTabs = btwState.docked ? btwState.tabs : [];
	const btwTabVisible = dockedBtwTabs.length > 0;
	const dockedTerminalTabs = terminalState.tabs;
	const terminalTabVisible = dockedTerminalTabs.length > 0;
	const orderedTabKeys = getOrderedWorkspaceTabKeys(hasConversation ? session.id : null);
	const title = getConversationTitle(messages, session.meta?.name, session.meta?.hasTopic === true || session.opening === session.id, t("nav.newChat"));
	const value = conversationTab && state.surface === "conversation"
		? WORKSPACE_CONVERSATION_TAB
		: btwTabVisible && state.surface === "btw" && btwState.activeTabId
			? btwTabKey(btwState.activeTabId)
			: terminalTabVisible && state.surface === "terminal" && terminalState.activeTabId
				? terminalTabKey(terminalState.activeTabId)
				: state.stream
					? STREAMING_PREVIEW_TAB
					: state.active ?? "";
	const btwTabTitle = (tab: (typeof dockedBtwTabs)[number]) => formatBtwTabTitle(tab, btwState.allTabs, t, 14);
	const terminalTabTitle = (tab: (typeof dockedTerminalTabs)[number]) => formatTerminalTabTitle(tab, terminalState.totalTabCount, t);
	useEffect(() => {
		if (state.surface === "conversation" && (mode !== "full" || !hasConversation)) {
			useWorkspaceStore.getState().setActiveSurface("preview");
		}
		if (state.surface === "btw" && !btwTabVisible) {
			useWorkspaceStore.getState().setActiveSurface("preview");
		}
		if (state.surface === "terminal" && !terminalTabVisible) {
			useWorkspaceStore.getState().setActiveSurface("preview");
		}
	}, [mode, hasConversation, btwTabVisible, terminalTabVisible, state.surface]);
	useEffect(() => {
		if (resizing || isLiveLayoutResizing()) return;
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
		updateFade();
		strip.addEventListener("scroll", scheduleFade, { passive: true });
		strip.addEventListener("wheel", onWheel, { passive: false });
		let resizeObserver: ResizeObserver | null = null;
		if (typeof ResizeObserver === "function") {
			resizeObserver = new ResizeObserver(scheduleFade);
			resizeObserver.observe(strip);
		} else {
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
	}, [orderedTabKeys.length, state.stream, value]);
	useEffect(() => {
		if (!verticalOpen) return;
		const updatePosition = () => {
			const rect = verticalTriggerRef.current?.getBoundingClientRect();
			if (!rect) return;
			const maxLeft = Math.max(8, window.innerWidth - 280);
			setPopoverPos({
				top: Math.round(rect.bottom + 6),
				left: Math.min(Math.round(rect.left), maxLeft),
			});
		};
		updatePosition();
		const onPointerDown = (event: globalThis.MouseEvent) => {
			const target = event.target as Node | null;
			if (!target) return;
			if (verticalPopoverRef.current?.contains(target) || verticalTriggerRef.current?.contains(target)) return;
			setVerticalOpen(false);
		};
		const onKeyDown = (event: globalThis.KeyboardEvent) => {
			if (event.key === "Escape") {
				setVerticalOpen(false);
				verticalTriggerRef.current?.focus();
			}
		};
		window.addEventListener("resize", updatePosition);
		document.addEventListener("mousedown", onPointerDown);
		document.addEventListener("keydown", onKeyDown);
		return () => {
			window.removeEventListener("resize", updatePosition);
			document.removeEventListener("mousedown", onPointerDown);
			document.removeEventListener("keydown", onKeyDown);
		};
	}, [verticalOpen]);
	const activeSessionForReconcile = hasConversation ? session.id : null;
	const restoreFocusAfterClose = () => {
		requestAnimationFrame(() => {
			const btw = useBtwStore.getState();
			const workspace = useWorkspaceStore.getState();
			const btwSessionId = resolveBtwSessionId(activeSessionForReconcile, useSessionsStore.getState().isWelcomeView());
			const activeBtw = btw.docked && workspace.activeSurface === "btw"
				? (btw.dockedTabsFor(btwSessionId).find((tab) => tab.id === btw.activeTabFor(btwSessionId)?.id) ?? btw.dockedTabsFor(btwSessionId)[0])
				: null;
			const activeTerminal = workspace.activeSurface === "terminal"
				? useTerminalStore.getState().activeDockedTab
				: null;
			const next = useAppStore.getState().workspaceMode === "full" && hasConversation && workspace.activeSurface === "conversation"
				? WORKSPACE_CONVERSATION_TAB
				: activeBtw
					? btwTabKey(activeBtw.id)
					: activeTerminal
						? terminalTabKey(activeTerminal.id)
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
		setVerticalOpen(false);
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
		setVerticalOpen(false);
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
		if (path === STREAMING_PREVIEW_TAB) { workspace.setActiveSurface("preview"); return; }
		if (isStartTabKey(path)) { workspace.activatePreview(path); return; }
		// Switching loaded tabs keeps their previews stable. Explicit file
		// opens use selectFile to revalidate content after external writes.
		const tab = workspace.previewTabs.find((tab) => previewTabKey(tab) === path);
		if (tab?.file) workspace.activatePreview(path);
		else if (tab) void workspace.selectFile(tab.path, undefined, tab.workspaceId ?? null);
	};
	const close = (path: string) => {
		const neighborKey = value === path ? pickNeighborWorkspaceTabKey(orderedTabKeys, path) : null;
		useWorkspaceStore.getState().closePreview(path);
		if (useWorkspaceStore.getState().previewTabs.some((tab) => previewTabKey(tab) === path)) return;
		// Closing the last tab collapses the workspace instead of opening a start page.
		reconcileWorkspaceAfterTabRemoved(activeSessionForReconcile, neighborKey);
		restoreFocusAfterClose();
	};
	const closeTabKeys = (keys: readonly string[], anchorKey?: string) => {
		if (keys.length === 0) return;
		// Confirm once for the entire batch so closing multiple dirty tabs never
		// prompts repeatedly or leaves a half-closed tab strip on cancel.
		const hasDirtyText = keys.some((key) => !isBtwTabKey(key) && !isTerminalTabKey(key) && useWorkspaceStore.getState().isTabTextDirty(key));
		if (hasDirtyText && typeof window !== "undefined" && typeof window.confirm === "function") {
			if (!window.confirm(t("workspace.discardUnsavedChanges", "当前文件有未保存的修改，确定放弃并关闭吗？"))) {
				return;
			}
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
			} else {
				useWorkspaceStore.getState().closePreview(key, { skipDirtyConfirm: true });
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
				label: t("files.closePreview", { name: state.stream?.title ?? "" }),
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
				items.push({ label: t("files.closePreview", { name: btwTabTitle(btwTab) }), onSelect: () => closeBtwTab(btwTab.id) });
			} else if (isTerminalTabKey(ctxMenu.path)) {
				const termTab = dockedTerminalTabs.find((item) => terminalTabKey(item.id) === ctxMenu.path);
				if (!termTab) return [];
				items.push({ label: t("terminal.closeTab", { name: terminalTabTitle(termTab) }), onSelect: () => closeTerminalTab(termTab.id) });
			} else {
				const tab = state.tabs.find((item) => previewTabKey(item) === ctxMenu.path);
				if (!tab) return [];
				items.push({ label: t("files.closePreview", { name: isStartTab(tab) ? t("workspaceStart.tab") : tab.name }), onSelect: () => close(ctxMenu.path) });
			}
			if (orderedTabKeys.length > 1) {
				items.push({
					label: t("files.closeOtherTabs"),
					onSelect: () => closeTabKeys(orderedTabKeys.filter((key) => key !== ctxMenu.path), ctxMenu.path),
				});
			}
			if (index < orderedTabKeys.length - 1) {
				items.push({
					label: t("files.closeTabsToRight"),
					onSelect: () => closeTabKeys(orderedTabKeys.slice(index + 1), ctxMenu.path),
				});
			}
		}
		if (orderedTabKeys.length > 0) {
			items.push({
				label: t("files.closeAllTabs"),
				onSelect: () => closeTabKeys(orderedTabKeys),
			});
		}
		return items;
	};
	const previewTabsByKey = new Map(state.tabs.map((tab) => [previewTabKey(tab), tab] as const));
	const btwTabsByKey = new Map(dockedBtwTabs.map((tab) => [btwTabKey(tab.id), tab] as const));
	const terminalTabsByKey = new Map(dockedTerminalTabs.map((tab) => [terminalTabKey(tab.id), tab] as const));
	const orderedTabItems = orderedTabKeys.flatMap((key) => {
		const previewTab = previewTabsByKey.get(key);
		if (previewTab) {
			const isStart = isStartTab(previewTab);
			const name = isStart ? t("workspaceStart.tab") : previewTab.name;
			const Icon = previewTab.isLoading ? LoaderCircle : /\.(png|jpe?g|gif|webp|svg)$/i.test(previewTab.name) ? Image : /\.(tsx?|jsx?|py|json|css|sh|yaml|sql)$/i.test(previewTab.name) ? FileCode2 : FileText;
			const dirty = previewTab.isEditing && previewTab.editBuffer !== (previewTab.file?.content ?? "");
			const workspaceName = workspaces.find((workspace) => workspace.id === previewTab.workspaceId)?.name ?? t("workspace.tempWorkspaceLabel");
			const duplicateName = state.tabs.some((other) => other !== previewTab && other.name === previewTab.name);
			return [{
				value: key,
				ariaLabel: duplicateName ? `${name} · ${workspaceName}` : name,
				title: isStart ? name : `${workspaceName} / ${previewTab.path}`,
				label: <>{isStart ? <FolderOpen size={14} strokeWidth={1.75} /> : <Icon size={14} strokeWidth={1.75} className={previewTab.isLoading ? "animate-spin" : ""} />}<span className="truncate">{name}</span>{dirty ? <span className="inno-workspace-tab-dirty flex-none ml-px text-[length:calc(var(--inno-ui-font-size)+1px)] leading-none text-inno-accent" aria-label={t("files.unsavedChanges")}>•</span> : null}</>,
				close: { label: t("files.closePreview", { name }), onClose: () => close(key) },
				onContextMenu: (event: MouseEvent) => openMenu(event, key),
			}];
		}
		const btwTab = btwTabsByKey.get(key);
		if (btwTab) {
			const labelText = btwTabTitle(btwTab);
			return [{
				value: key,
				ariaLabel: labelText,
				// Avoid repeating "随便问问 · 随便问问" on unasked tabs; keep the prefix once titled by a question.
				title: btwTab.exchanges[0]?.question?.trim() ? `${t("btw.title")} · ${labelText}` : labelText,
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
		return [];
	});
	const normalizedQuery = verticalQuery.trim().toLowerCase();
	const filteredBtwTabs = dockedBtwTabs.filter((tab) => {
		if (!normalizedQuery) return true;
		return btwTabTitle(tab).toLowerCase().includes(normalizedQuery) || t("btw.title").toLowerCase().includes(normalizedQuery);
	});
	const filteredTerminalTabs = dockedTerminalTabs.filter((tab) => {
		if (!normalizedQuery) return true;
		return terminalTabTitle(tab).toLowerCase().includes(normalizedQuery)
			|| t("terminal.title").toLowerCase().includes(normalizedQuery)
			|| (tab.cwd?.toLowerCase().includes(normalizedQuery) ?? false);
	});
	const filteredFileTabs = state.tabs.filter((tab) => {
		if (!normalizedQuery) return true;
		const name = isStartTab(tab) ? t("workspaceStart.tab") : tab.name;
		return name.toLowerCase().includes(normalizedQuery) || tab.path.toLowerCase().includes(normalizedQuery);
	});
	const filteredStreamVisible = Boolean(state.stream) && (!normalizedQuery || state.stream!.title.toLowerCase().includes(normalizedQuery));
	const filteredConversationVisible = conversationTab && (
		!normalizedQuery
		|| title.toLowerCase().includes(normalizedQuery)
		|| t("workspaceTabs.conversation", "会话").toLowerCase().includes(normalizedQuery)
		|| t("nav.chat").toLowerCase().includes(normalizedQuery)
	);
	const totalOpenTabs = orderedTabKeys.length + (state.stream ? 1 : 0) + (conversationTab ? 1 : 0);

	return (
		<div className="inno-workspace-tabs flex flex-1 h-full min-w-0 items-center gap-1 overflow-x-hidden overflow-y-hidden [scrollbar-width:none]" ref={root}>
			<IconButton
				ref={verticalTriggerRef}
				size="xs"
				className={`inno-workspace-vertical-trigger shrink-0 ${verticalOpen ? "is-open bg-inno-accent-soft text-inno-accent [&[aria-expanded=true]:not([aria-pressed=true])]:bg-inno-accent-soft [&[aria-expanded=true]:not([aria-pressed=true])]:text-inno-accent" : ""}`}
				title={t("workspaceTabs.expandAll", "展开所有标签页")}
				aria-label={t("workspaceTabs.expandAll", "展开所有标签页")}
				aria-expanded={verticalOpen}
				aria-haspopup="dialog"
				onClick={() => setVerticalOpen((prev) => !prev)}
			>
				<List size={15} strokeWidth={1.8} />
			</IconButton>
			<Tabs
				className={`inno-workspace-tabs-strip${scrollFade.left ? " has-fade-left" : ""}${scrollFade.right ? " has-fade-right" : ""}`}
				id={WORKSPACE_PREVIEW_TABS_ID}
				ariaLabel={t("files.previewTabs")}
				variant="browser"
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
						className: "inno-workspace-conversation-tab",
					}] : []),
					...orderedTabItems,
					...(state.stream ? [{ value: STREAMING_PREVIEW_TAB, ariaLabel: state.stream.title, label: <><Sparkles size={14} strokeWidth={1.75} /><span className="truncate">{state.stream.title}</span></>, close: { label: t("files.closePreview", { name: state.stream.title }), onClose: () => { useWorkspaceStore.getState().clearStreamingPreview(); reconcileWorkspaceAfterTabRemoved(activeSessionForReconcile); } }, onContextMenu: (event: MouseEvent) => openMenu(event, STREAMING_PREVIEW_TAB) }] : []),
				]}
			/>
			<IconButton size="xs" className="inno-workspace-tabs-add shrink-0" title={t("workspaceStart.open")} aria-label={t("workspaceStart.open")} onClick={() => useWorkspaceStore.getState().newStartPage()}><Plus size={15} strokeWidth={1.8} /></IconButton>
			{typeof document !== "undefined" ? createPortal(
				<AnimatePresence>
					{verticalOpen ? (
						<motion.div
							ref={verticalPopoverRef}
							role="dialog"
							aria-label={t("workspaceTabs.openTabs", "打开的标签页")}
							className="inno-workspace-vertical-popover fixed z-[60] flex w-[272px] max-h-[min(460px,70vh)] flex-col overflow-hidden rounded-xl border border-inno-border bg-inno-bg shadow-inno-panel origin-top-left"
							style={{ top: popoverPos.top, left: popoverPos.left }}
							initial={reducedMotion ? { opacity: 1 } : { opacity: 0, y: -6, scale: 0.98 }}
							animate={reducedMotion ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
							exit={reducedMotion ? { opacity: 0 } : { opacity: 0, y: -6, scale: 0.98 }}
							transition={{ duration: reducedMotion ? 0 : 0.16, ease: [0.2, 0, 0, 1] }}
						>
							<div className="inno-workspace-vertical-search flex items-center gap-2 border-b border-inno-border px-3 py-[9px]">
								<Search size={13} strokeWidth={1.8} className="shrink-0 text-[var(--inno-text-subtle)]" aria-hidden="true" />
								<input
									type="text"
									className="inno-workspace-vertical-search-input min-w-0 flex-1 border-0 bg-transparent text-inno-caption font-normal text-inno-text outline-none placeholder:text-inno-text-subtle"
									value={verticalQuery}
									onChange={(event) => setVerticalQuery(event.target.value)}
									placeholder={t("workspaceTabs.searchPlaceholder", "搜索打开的标签页…")}
									aria-label={t("workspaceTabs.filterLabel", "筛选标签")}
								/>
								<span className="inno-workspace-vertical-count inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-[5px] border border-inno-border bg-inno-surface-raised px-[5px] text-inno-micro font-medium leading-none tabular-nums text-inno-text-subtle">{totalOpenTabs}</span>
							</div>
							<div className="inno-workspace-vertical-list flex flex-1 flex-col gap-2.5 overflow-y-auto [scrollbar-gutter:stable] p-1.5">
								{filteredConversationVisible ? (
									<div className={VERTICAL_GROUP_CLASS}>
										<div className={VERTICAL_GROUP_LABEL_CLASS}>{t("workspaceTabs.conversation", "会话")}</div>
										<div
											role="button"
											tabIndex={0}
											className={`${VERTICAL_ITEM_CLASS} ${value === WORKSPACE_CONVERSATION_TAB ? VERTICAL_ITEM_ACTIVE_CLASS : ""}`}
											onClick={() => { selectTabValue(WORKSPACE_CONVERSATION_TAB); setVerticalOpen(false); }}
											onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); selectTabValue(WORKSPACE_CONVERSATION_TAB); setVerticalOpen(false); } }}
										>
											<MessageSquare size={14} strokeWidth={1.75} className="shrink-0 text-[var(--inno-text-subtle)]" />
											<span className="min-w-0 flex-1 truncate">{title}</span>
										</div>
									</div>
								) : null}
								{filteredFileTabs.length > 0 || filteredStreamVisible ? (
									<div className={VERTICAL_GROUP_CLASS}>
										<div className={VERTICAL_GROUP_LABEL_CLASS}>{t("workspaceTabs.filesAndPages", "文件与页面")}</div>
										{filteredFileTabs.map((tab) => {
											const isStart = isStartTab(tab);
											const name = isStart ? t("workspaceStart.tab") : tab.name;
											const Icon = tab.isLoading ? LoaderCircle : /\.(png|jpe?g|gif|webp|svg)$/i.test(tab.name) ? Image : /\.(tsx?|jsx?|py|json|css|sh|yaml|sql)$/i.test(tab.name) ? FileCode2 : FileText;
											const key = previewTabKey(tab);
											return (
												<div
													key={key}
													role="button"
													tabIndex={0}
													className={`${VERTICAL_ITEM_CLASS} ${value === key ? VERTICAL_ITEM_ACTIVE_CLASS : ""}`}
													onClick={() => { selectTabValue(key); setVerticalOpen(false); }}
													onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); selectTabValue(key); setVerticalOpen(false); } }}
												>
													{isStart ? <FolderOpen size={14} strokeWidth={1.75} className="shrink-0 text-[var(--inno-text-subtle)]" /> : <Icon size={14} strokeWidth={1.75} className={`shrink-0 text-[var(--inno-text-subtle)] ${tab.isLoading ? "animate-spin" : ""}`} />}
													<span className="min-w-0 flex-1 truncate">{name}</span>
													<button
														type="button"
														className={VERTICAL_CLOSE_CLASS}
														aria-label={t("files.closePreview", { name })}
														onClick={(event) => { event.stopPropagation(); close(key); }}
													>
														<X size={12} />
													</button>
												</div>
											);
										})}
										{filteredStreamVisible && state.stream ? (
											<div
												key={STREAMING_PREVIEW_TAB}
												role="button"
												tabIndex={0}
												className={`${VERTICAL_ITEM_CLASS} ${value === STREAMING_PREVIEW_TAB ? VERTICAL_ITEM_ACTIVE_CLASS : ""}`}
												onClick={() => { selectTabValue(STREAMING_PREVIEW_TAB); setVerticalOpen(false); }}
												onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); selectTabValue(STREAMING_PREVIEW_TAB); setVerticalOpen(false); } }}
											>
												<Sparkles size={14} strokeWidth={1.75} className="shrink-0 text-[var(--inno-text-subtle)]" />
												<span className="min-w-0 flex-1 truncate">{state.stream.title}</span>
												<button
													type="button"
													className={VERTICAL_CLOSE_CLASS}
													aria-label={t("files.closePreview", { name: state.stream.title })}
													onClick={(event) => {
														event.stopPropagation();
														useWorkspaceStore.getState().clearStreamingPreview();
														reconcileWorkspaceAfterTabRemoved(activeSessionForReconcile);
													}}
												>
													<X size={12} />
												</button>
											</div>
										) : null}
									</div>
								) : null}
								{filteredBtwTabs.length > 0 ? (
									<div className={VERTICAL_GROUP_CLASS}>
										<div className={VERTICAL_GROUP_LABEL_CLASS}>{t("btw.title")}</div>
										{filteredBtwTabs.map((tab) => {
											const key = btwTabKey(tab.id);
											const labelText = btwTabTitle(tab);
											return (
												<div
													key={key}
													role="button"
													tabIndex={0}
													className={`${VERTICAL_ITEM_CLASS} ${value === key ? VERTICAL_ITEM_ACTIVE_CLASS : ""}`}
													onClick={() => { selectTabValue(key); setVerticalOpen(false); }}
													onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); selectTabValue(key); setVerticalOpen(false); } }}
												>
													<MessageCircleQuestion size={14} strokeWidth={1.75} className="shrink-0 text-[var(--inno-accent)]" />
													<span className="min-w-0 flex-1 truncate">{labelText}</span>
													<button
														type="button"
														className={VERTICAL_CLOSE_CLASS}
														aria-label={t("files.closePreview", { name: labelText })}
														onClick={(event) => { event.stopPropagation(); closeBtwTab(tab.id); }}
													>
														<X size={12} />
													</button>
												</div>
											);
										})}
									</div>
								) : null}
								{filteredTerminalTabs.length > 0 ? (
									<div className={VERTICAL_GROUP_CLASS}>
										<div className={VERTICAL_GROUP_LABEL_CLASS}>{t("terminal.title")}</div>
										{filteredTerminalTabs.map((tab) => {
											const key = terminalTabKey(tab.id);
											const labelText = terminalTabTitle(tab);
											return (
												<div
													key={key}
													role="button"
													tabIndex={0}
													className={`${VERTICAL_ITEM_CLASS} ${value === key ? VERTICAL_ITEM_ACTIVE_CLASS : ""}`}
													onClick={() => { selectTabValue(key); setVerticalOpen(false); }}
													onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); selectTabValue(key); setVerticalOpen(false); } }}
												>
													<TerminalIcon size={14} strokeWidth={1.75} className="shrink-0 text-[var(--inno-text-subtle)]" />
													<span className="min-w-0 flex-1 truncate">{labelText}</span>
													<button
														type="button"
														className={VERTICAL_CLOSE_CLASS}
														aria-label={t("terminal.closeTab", { name: labelText })}
														onClick={(event) => { event.stopPropagation(); closeTerminalTab(tab.id); }}
													>
														<X size={12} />
													</button>
												</div>
											);
										})}
									</div>
								) : null}
								{!filteredConversationVisible && filteredBtwTabs.length === 0 && filteredTerminalTabs.length === 0 && filteredFileTabs.length === 0 && !filteredStreamVisible ? (
									<div className="py-6 text-center text-xs text-[var(--inno-text-subtle)]">{t("workspaceTabs.noMatchingTabs", "没有匹配的标签页")}</div>
								) : null}
							</div>
							<div className="inno-workspace-vertical-footer flex flex-col items-stretch gap-0.5 border-t border-inno-border p-1.5">
								{hasConversation ? (
									<button
										type="button"
										className={VERTICAL_ACTION_CLASS}
										onClick={openNewBtwInWorkspace}
									>
										<MessageCircleQuestion size={13} strokeWidth={1.8} className="text-[var(--inno-accent)]" />
										<span>{t("workspaceTabs.newBtw", "新建随便问问")}</span>
									</button>
								) : null}
								<button
									type="button"
									className={VERTICAL_ACTION_CLASS}
									onClick={openNewTerminalInWorkspace}
								>
									<TerminalIcon size={13} strokeWidth={1.8} />
									<span>{t("terminal.newTab")}</span>
								</button>
								<button
									type="button"
									className={VERTICAL_ACTION_CLASS}
									onClick={() => { useWorkspaceStore.getState().newStartPage(); setVerticalOpen(false); }}
								>
									<Plus size={13} strokeWidth={1.8} />
									<span>{t("workspaceTabs.newStartPage", "新建起始页")}</span>
								</button>
							</div>
						</motion.div>
					) : null}
				</AnimatePresence>,
				document.body,
			) : null}
			{ctxMenu && <ContextMenu x={ctxMenu.x} y={ctxMenu.y} items={menuItems()} onClose={() => setCtxMenu(null)} />}
		</div>
	);
});
