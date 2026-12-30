import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { AnimatePresence, motion } from "motion/react";
import { AlertTriangle, Minimize2, MoreHorizontal, PanelRight, PictureInPicture2, Plus, RotateCcw, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { useAppStore } from "../stores/app-store.js";
import { WORKSPACE_MIN_WIDTH } from "../stores/app-layout.js";
import { GLOBAL_BTW_SESSION_ID, resolveBtwSessionId, useBtwStore } from "../stores/btw-store.js";
import { useChatStore } from "../stores/chat-store.js";
import { useSessionsStore } from "../stores/sessions-store.js";
import { useSettingsStore } from "../stores/settings-store.js";
import { ensureWindowForPanel } from "../stores/window-expansion.js";
import { useWorkspaceStore } from "../stores/workspace-store.js";
import { reconcileWorkspaceAfterTabRemoved } from "../stores/workspace-surface.js";
import {
	Button,
	ConfirmCard,
	Dialog,
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
	getTabTriggerId,
	IconButton,
	PromptButton,
	pushNotice,
	TabPanel,
} from "./ui/index.js";
import { getSession } from "../api/sessions.js";
import type { BtwExchange, BtwTabState, BtwWindowGeometry } from "../types/btw.js";
import type { InnoModelInfo } from "../types/settings.js";
import { formatBtwTabTitle, RESIZE_HANDLES } from "./btw/btw-helpers.js";
import { BtwComposer } from "./btw/BtwComposer.js";
import { BtwExchangeItem } from "./btw/BtwExchangeItem.js";
import { useBtwWindowGeometry } from "./btw/useBtwWindowGeometry.js";
import { WORKSPACE_TAB_ICONS } from "./workspace-tab-icons.js";

// Stable fallbacks so selectors do not allocate fresh objects/arrays while hidden
// or while settings === null on cold boot (avoids React #185 loop & hidden BTW churn).
const EMPTY_MODELS: InnoModelInfo[] = [];
const EMPTY_BTW_TABS: BtwTabState[] = [];
const HIDDEN_WINDOW_GEOMETRY: BtwWindowGeometry = { x: 0, y: 0, width: 0, height: 0 };
const HIDDEN_BTW_SLICE = {
	visible: false,
	loadError: null as string | null,
	tabs: EMPTY_BTW_TABS,
	activeTab: null as BtwTabState | null,
	geometry: HIDDEN_WINDOW_GEOMETRY,
	windowInitialized: false,
};
const HIDDEN_MODEL_STATE = {
	models: EMPTY_MODELS,
	defaultProvider: "",
	defaultModel: "",
	activeThinkingLevel: undefined,
};

/**
 * A floating side-question window. Its contents are deliberately rendered
 * outside the main composer flow so opening, focusing, dragging, and resizing
 * never move the primary conversation input.
 */
export function BtwPanel() {
	return <BtwPanelContent mode="floating" />;
}

/** Docked "随便问问" view rendered inside the right workspace tab pane. */
export function BtwDockedPanel() {
	return <BtwPanelContent mode="docked" />;
}

function BtwPanelContent({ mode }: { mode: "floating" | "docked" }) {
	const isDocked = mode === "docked";
	const { t } = useTranslation();
	const mainSession = useSessionsStore(
		useShallow((s) => ({
			id: s.currentSessionId,
			welcome: s.isWelcomeView(),
		})),
	);
	const hasRealSession = Boolean(mainSession.id) && !mainSession.welcome;
	const sessionId = resolveBtwSessionId(mainSession.id, mainSession.welcome);
	const btw = useBtwStore(
		useShallow((s) => {
			const boundToCurrent = s.activeSessionId === sessionId;
			const modeOpen = isDocked ? s.docked : s.isVisible;
			const loadError = boundToCurrent && (isDocked ? s.docked : (s.panelOpen && !s.minimized))
				? s.hydrationErrorFor(sessionId)
				: null;
			// Short-circuit while this panel mode is hidden so typing or 40ms
			// streaming in docked BTW never re-renders the hidden floating panel.
			if (!boundToCurrent || (!modeOpen && !loadError)) {
				return HIDDEN_BTW_SLICE;
			}
			const session = s.sessionFor(sessionId);
			const dockedTabs = s.dockedTabsFor(sessionId);
			const activeTab = isDocked
				? (dockedTabs.find((tab) => tab.id === session.activeTabId)
					?? dockedTabs[0]
					?? null)
				: s.floatingTabFor(sessionId);
			const visible = modeOpen && Boolean(activeTab);
			if (!visible && !loadError) {
				return HIDDEN_BTW_SLICE;
			}
			return {
				visible,
				// Initial state load failed: show a recovery card instead of tabs so a
				// fabricated empty state can never overwrite the persisted history.
				loadError,
				tabs: session.tabs,
				activeTab,
				geometry: s.windowGeometry,
				windowInitialized: s.windowInitialized,
			};
		}),
	);
	const panelActive = btw.visible || Boolean(btw.loadError);
	const modelState = useSettingsStore(
		useShallow((s) => {
			if (!panelActive) return HIDDEN_MODEL_STATE;
			const settings = s.settings;
			const models = settings?.availableModels ?? settings?.configuredModels ?? EMPTY_MODELS;
			return {
				models,
				defaultProvider: settings?.defaultProvider ?? "",
				defaultModel: settings?.defaultModel ?? "",
				activeThinkingLevel: settings?.activeThinkingLevel,
			};
		}),
	);
	const modelOptions = useMemo(() => {
		const seen = new Set<string>();
		return modelState.models.filter((model) => {
			const key = `${model.provider}:${model.id}`;
			if (seen.has(key)) return false;
			seen.add(key);
			return true;
		});
	}, [modelState.models]);
	const [bringingBackId, setBringingBackId] = useState<string | null>(null);
	const [savingNoteId, setSavingNoteId] = useState<string | null>(null);
	const [copiedKey, setCopiedKey] = useState<string | null>(null);
	const copyResetTimerRef = useRef<number | null>(null);
	const [confirmingTabId, setConfirmingTabId] = useState<string | null>(null);
	const [dockedMenuOpen, setDockedMenuOpen] = useState(false);
	const [modelPickerOpen, setModelPickerOpen] = useState(false);
	const [exitIntent, setExitIntent] = useState<"minimize" | "dock">("minimize");
	const inputRef = useRef<HTMLTextAreaElement | null>(null);
	const listRef = useRef<HTMLDivElement | null>(null);
	const tabStripRef = useRef<HTMLDivElement | null>(null);
	const focusTabsAfterCloseRef = useRef(false);
	const confirmCancelRef = useRef<HTMLButtonElement | null>(null);
	const confirmDeleteRef = useRef<HTMLButtonElement | null>(null);
	const focusBeforeConfirmRef = useRef<HTMLElement | null>(null);
	const nearBottomRef = useRef(true);

	const {
		windowRef,
		renderGeometry,
		beginDrag,
		moveDrag,
		endDrag,
		beginResize,
		moveResize,
		endResize,
		cancelInteractions,
	} = useBtwWindowGeometry({
		isDocked,
		visible: btw.visible,
		windowInitialized: btw.windowInitialized,
		geometry: btw.geometry,
		sessionId,
	});

	useEffect(() => () => {
		if (copyResetTimerRef.current !== null && typeof window !== "undefined") {
			window.clearTimeout(copyResetTimerRef.current);
		}
	}, []);

	const copyText = async (key: string, text: string) => {
		if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) return;
		try {
			await navigator.clipboard.writeText(text);
			setCopiedKey(key);
			if (copyResetTimerRef.current !== null) window.clearTimeout(copyResetTimerRef.current);
			copyResetTimerRef.current = window.setTimeout(() => {
				copyResetTimerRef.current = null;
				setCopiedKey(null);
			}, 1600);
		} catch {
			// Clipboard access can be denied by the browser; leave the action quiet.
		}
	};

	useEffect(() => {
		if (sessionId) void useBtwStore.getState().setMainSession(sessionId);
	}, [sessionId]);

	useLayoutEffect(() => {
		if (!btw.visible || !btw.activeTab) return;
		if (!tabStripRef.current?.contains(document.activeElement)) {
			inputRef.current?.focus({ preventScroll: true });
		}
		const list = listRef.current;
		if (list) {
			list.scrollTop = btw.activeTab.scrollTop;
			nearBottomRef.current = list.scrollHeight - list.scrollTop - list.clientHeight < 48;
		}
	}, [btw.visible, btw.activeTab?.id]);

	useEffect(() => {
		const list = listRef.current;
		if (!list || !btw.activeTab || !nearBottomRef.current) return;
		list.scrollTop = list.scrollHeight;
		useBtwStore.getState().setScrollTop(sessionId ?? "", btw.activeTab.id, list.scrollTop);
	}, [
		btw.activeTab?.id,
		btw.activeTab?.exchanges.length,
		btw.activeTab?.exchanges.at(-1)?.answer,
		btw.activeTab?.exchanges.at(-1)?.thinking,
		btw.activeTab?.exchanges.at(-1)?.traceSteps?.length,
	]);

	// Keep the active tab fully visible in the strip: creating or switching to
	// a tab beyond the scroll edge must not clip its label and close button.
	useLayoutEffect(() => {
		if (!btw.activeTab) {
			if (focusTabsAfterCloseRef.current) {
				document.querySelector<HTMLButtonElement>("[data-inno-btw-trigger]")?.focus({ preventScroll: true });
			}
			focusTabsAfterCloseRef.current = false;
			return;
		}
		const activeTrigger = tabStripRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]');
		activeTrigger?.scrollIntoView({ block: "nearest", inline: "nearest" });
		if (focusTabsAfterCloseRef.current) {
			activeTrigger?.focus({ preventScroll: true });
			focusTabsAfterCloseRef.current = false;
		}
	}, [btw.activeTab?.id, btw.tabs.length]);

	// Delete confirmation focus management: focus "Cancel" on open, keep Tab
	// cycling inside the dialog, Esc cancels, and focus returns to the trigger
	// on close.
	const confirmingTab = confirmingTabId ? btw.tabs.find((tab) => tab.id === confirmingTabId) : null;
	const confirmingTitle = confirmingTab ? formatBtwTabTitle(confirmingTab, btw.tabs, t, 16) : "";
	useEffect(() => {
		if (!confirmingTabId) return;
		focusBeforeConfirmRef.current = document.activeElement as HTMLElement | null;
		confirmCancelRef.current?.focus();
		return () => {
			focusBeforeConfirmRef.current?.focus?.();
			focusBeforeConfirmRef.current = null;
		};
	}, [confirmingTabId]);

	const showPanel = Boolean(sessionId && (btw.visible || btw.loadError));
	const activeTab = btw.activeTab;
	const pending = activeTab ? activeTab.exchanges.some((exchange) => exchange.status === "pending") : false;

	const dockToWorkspace = () => {
		if (!sessionId) return;
		setExitIntent("dock");
		void (async () => {
			if (useAppStore.getState().workspaceMode === "collapsed") {
				const requestedWidth = Math.max(useAppStore.getState().workspaceWidth, WORKSPACE_MIN_WIDTH);
				const result = await ensureWindowForPanel("right", requestedWidth, "half");
				if (result === "busy") return;
				if (useAppStore.getState().workspaceWidth < requestedWidth) useAppStore.getState().setWorkspaceWidth(requestedWidth, undefined, "none");
				useBtwStore.getState().dockFloatingTab(sessionId);
				useWorkspaceStore.getState().setActiveSurface("btw");
				useAppStore.getState().setWorkspaceMode("half");
				if (useAppStore.getState().workspaceMode === "collapsed" && useSettingsStore.getState().settings?.ui?.narrowWindowPanelMode === "direct") {
					useAppStore.getState().setWorkspaceMode("full");
				}
				return;
			}
			useBtwStore.getState().dockFloatingTab(sessionId);
			useWorkspaceStore.getState().setActiveSurface("btw");
		})();
	};

	const undockToFloating = () => {
		if (!sessionId || !activeTab) return;
		useBtwStore.getState().floatTab(activeTab.id, sessionId);
		reconcileWorkspaceAfterTabRemoved(sessionId);
	};

	const send = () => {
		if (!sessionId || !activeTab) return;
		const question = activeTab.draft.trim();
		if (!question || pending) return;
		void useBtwStore.getState().ask(sessionId, activeTab.id, question, useWorkspaceStore.getState().activeWorkspaceId);
	};

	const saveExchangeAsNote = async (exchange: BtwExchange) => {
		if (savingNoteId) return;
		setSavingNoteId(exchange.id);
		try {
			const slug = exchange.question.trim().replace(/[\\/:*?"<>|\s]+/g, "-").slice(0, 24) || "note";
			const fileName = `问问笔记-${slug}-${Date.now().toString().slice(-4)}.md`;
			const workspace = useWorkspaceStore.getState();
			await workspace.createItem("", fileName, "file");
			await workspace.selectFile(fileName, undefined, useWorkspaceStore.getState().activeWorkspaceId);
			const markdown = `# ${exchange.question.trim()}\n\n${exchange.answer.trim()}\n`;
			useWorkspaceStore.getState().startEditing();
			useWorkspaceStore.getState().updateEditBuffer(markdown);
			await useWorkspaceStore.getState().saveFile();
			pushNotice({
				id: "btw-save-note",
				scope: "workspace",
				tone: "success",
				title: t("btw.notices.savedNoteTitle", "已存为工作区笔记"),
				description: fileName,
				duration: 3200,
			});
		} catch (err) {
			pushNotice({
				id: "btw-save-note-error",
				scope: isDocked ? "workspace" : "btw",
				tone: "danger",
				title: t("btw.notices.saveNoteFailedTitle", "保存笔记失败"),
				description: err instanceof Error ? err.message : t("common.retryLater", "请稍后重试"),
				duration: 3600,
			});
		} finally {
			setSavingNoteId(null);
		}
	};

	const localModel = useMemo(() => {
		const override = activeTab?.modelOverride;
		const base = override
			? modelOptions.find((model) => model.provider === override.provider && model.id === override.id)
			: modelOptions.find((model) => model.provider === modelState.defaultProvider && model.id === modelState.defaultModel);
		if (!base) return undefined;
		if (!activeTab?.thinkingLevelOverride) return base;
		return { ...base, chatThinkingLevel: activeTab.thinkingLevelOverride };
	}, [activeTab?.modelOverride, activeTab?.thinkingLevelOverride, modelOptions, modelState.defaultModel, modelState.defaultProvider]);

	const bringBack = (exchange: BtwExchange) => {
		if (!sessionId || bringingBackId || !activeTab) return;
		setBringingBackId(exchange.id);
		const excerpt = exchange.question.trim().length > 22
			? `${exchange.question.trim().slice(0, 22)}…`
			: exchange.question.trim();
		void useBtwStore.getState()
			.bringBack(sessionId, activeTab.id, exchange.id)
			.then(async () => {
				pushNotice({
					id: "btw-bring-back",
					scope: isDocked ? "workspace" : "btw",
					tone: "success",
					title: t("btw.notices.broughtBackTitle", "已带回主对话"),
					description: t("btw.notices.broughtBackDesc", "已将「{{excerpt}}」的旁注问答同步至主对话上下文，后续提问可直接引用。", { excerpt }),
					duration: 3800,
					...(useAppStore.getState().workspaceMode === "full" ? {
						action: {
							label: t("btw.notices.viewMainChat", "查看主对话"),
							variant: "secondary",
							onClick: () => useWorkspaceStore.getState().setActiveSurface("conversation"),
						},
					} : {}),
				});
				const canReloadIntoCurrentChat = () => {
					const sess = useSessionsStore.getState();
					return sess.currentSessionId === sessionId
						&& !sess.openingSessionId
						&& !useChatStore.getState().isSending;
				};
				if (!canReloadIntoCurrentChat()) return;
				const session = await getSession(sessionId);
				if (!canReloadIntoCurrentChat()) return;
				useChatStore.getState().loadHistory(session.messages, sessionId);
				requestAnimationFrame(() => {
					const scrollEl = document.querySelector<HTMLElement>(".chat-scroll");
					if (scrollEl) scrollEl.scrollTo({ top: scrollEl.scrollHeight, behavior: "smooth" });
				});
			})
			.catch(() => {
				pushNotice({
					id: "btw-bring-back-error",
					scope: isDocked ? "workspace" : "btw",
					tone: "danger",
					title: t("btw.notices.bringBackFailedTitle", "带回主对话失败"),
					description: t("btw.notices.bringBackFailedDesc", "同步到主对话时出现异常，请稍后重试。"),
					duration: 3600,
				});
			})
			.finally(() => setBringingBackId(null));
	};

	const handleKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
		if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
			event.preventDefault();
			send();
		}
	};

	const afterCloseDockedTab = (targetSessionId: string) => {
		if (!isDocked) return;
		const btwState = useBtwStore.getState();
		if (btwState.dockedTabsFor(targetSessionId).length === 0 && !btwState.floatingTabId) {
			btwState.setDocked(false, targetSessionId);
		}
		reconcileWorkspaceAfterTabRemoved(targetSessionId);
	};
	const closeTab = (tab: BtwTabState) => {
		if (!sessionId) return;
		if (!tab.draft.trim() && tab.exchanges.length === 0) {
			focusTabsAfterCloseRef.current = true;
			useBtwStore.getState().closeTab(sessionId, tab.id);
			setConfirmingTabId(null);
			afterCloseDockedTab(sessionId);
			return;
		}
		setConfirmingTabId(tab.id);
	};
	const confirmClose = () => {
		if (!sessionId || !confirmingTabId) return;
		focusTabsAfterCloseRef.current = true;
		useBtwStore.getState().closeTab(sessionId, confirmingTabId);
		setConfirmingTabId(null);
		afterCloseDockedTab(sessionId);
	};
	const exchangeActionsRef = useRef({
		copyText: (_key: string, _text: string) => {},
		retry: (_exchangeId: string) => {},
		bringBack: (_exchange: BtwExchange) => {},
		saveAsNote: (_exchange: BtwExchange) => {},
	});
	exchangeActionsRef.current.copyText = (key, text) => { void copyText(key, text); };
	exchangeActionsRef.current.retry = (exchangeId) => { if (sessionId && activeTab) void useBtwStore.getState().retry(sessionId, activeTab.id, exchangeId); };
	exchangeActionsRef.current.bringBack = bringBack;
	exchangeActionsRef.current.saveAsNote = (exchange) => { void saveExchangeAsNote(exchange); };

	const handleExchangeCopy = useCallback((key: string, text: string) => exchangeActionsRef.current.copyText(key, text), []);
	const handleExchangeRetry = useCallback((exchangeId: string) => exchangeActionsRef.current.retry(exchangeId), []);
	const handleExchangeBringBack = useCallback((exchange: BtwExchange) => exchangeActionsRef.current.bringBack(exchange), []);
	const handleExchangeSaveAsNote = useCallback((exchange: BtwExchange) => exchangeActionsRef.current.saveAsNote(exchange), []);

	const bodyContent = (
		<>
			{btw.loadError ? (
				<div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 py-8 text-center">
					<p className="text-sm font-medium text-[var(--inno-text)]">{t("btw.loadErrorTitle")}</p>
					<p className="text-xs leading-5 text-[var(--inno-text-muted)]">{t("btw.loadErrorDetail")}</p>
					<div className="mt-1 flex items-center gap-2">
						<Button
							variant="secondary"
							size="xs"
							shape="pill"
							onClick={() => void useBtwStore.getState().openOrRestore(sessionId)}
						>
							<RotateCcw size={12} aria-hidden="true" />
							{t("btw.retry")}
						</Button>
						<Button
							variant="ghost"
							size="xs"
							shape="pill"
							onClick={() => useBtwStore.getState().togglePanel(false)}
						>
							{t("btw.cancel")}
						</Button>
					</div>
				</div>
			) : activeTab ? (
			<>
			{isDocked ? (
				<div className="pointer-events-none absolute right-4 top-3 z-10">
					<DropdownMenu open={dockedMenuOpen} onOpenChange={setDockedMenuOpen}>
						<DropdownMenuTrigger asChild>
							<IconButton
								size="xs"
								variant="ghost"
								className={`inno-btw-docked-more pointer-events-auto h-7 w-7 border border-[color-mix(in_srgb,var(--inno-border)_75%,transparent)] bg-[color-mix(in_srgb,var(--inno-surface)_85%,transparent)] backdrop-blur-sm opacity-[0.72] enabled:hover:opacity-100 enabled:hover:border-inno-border-strong enabled:hover:bg-inno-surface-muted enabled:hover:text-inno-text focus-visible:opacity-100 focus-visible:border-inno-border-strong focus-visible:bg-inno-surface-muted focus-visible:text-inno-text ${dockedMenuOpen ? "is-open opacity-100 border-inno-border-strong bg-inno-surface-muted text-inno-text" : ""}`}
								aria-label={t("btw.menu.moreActions", "更多操作")}
								title={t("btw.menu.moreActions", "更多操作")}
							>
								<MoreHorizontal size={16} strokeWidth={1.8} />
							</IconButton>
						</DropdownMenuTrigger>
						<DropdownMenuContent align="end" sideOffset={6} className="min-w-[164px]">
							<DropdownMenuItem onSelect={() => { if (sessionId) useBtwStore.getState().createTab(sessionId); }}>
								<Plus size={14} className="shrink-0 text-[var(--inno-text-subtle)]" />
								<span>{t("btw.newTab")}</span>
							</DropdownMenuItem>
							<DropdownMenuItem onSelect={undockToFloating}>
								<PictureInPicture2 size={14} className="shrink-0 text-[var(--inno-text-subtle)]" />
								<span>{t("btw.menu.popOutFloating", "弹出为悬浮窗")}</span>
							</DropdownMenuItem>
							<DropdownMenuSeparator />
							<DropdownMenuItem onSelect={() => closeTab(activeTab)} className="text-[var(--inno-danger)]">
								<X size={14} className="shrink-0" />
								<span>{t("btw.menu.closeCurrentTab", "关闭当前标签")}</span>
							</DropdownMenuItem>
						</DropdownMenuContent>
					</DropdownMenu>
				</div>
			) : null}

			<TabPanel
				id={isDocked ? "btw-docked-tabs-panel" : "btw-tabs-panel"}
				labelledBy={isDocked ? undefined : getTabTriggerId("btw-tabs", activeTab.id)}
				ref={listRef}
				className={`inno-btw-thread-list @container/btw-thread inno-stable-scroll flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain ${isDocked ? "px-6 pb-6 pt-8" : "px-4 py-4"}`}
				onScroll={(event) => {
					const list = event.currentTarget;
					nearBottomRef.current = list.scrollHeight - list.scrollTop - list.clientHeight < 48;
					if (sessionId) useBtwStore.getState().setScrollTop(sessionId, activeTab.id, list.scrollTop);
				}}
			>
				<div className={`mx-auto flex w-full flex-1 flex-col ${isDocked ? "max-w-[740px] gap-6" : "gap-5"}`}>
				{activeTab.exchanges.length === 0 ? (
					<div className="m-auto flex max-w-72 flex-col items-center gap-2 py-10 text-center">
						<img
							src={WORKSPACE_TAB_ICONS.ask}
							alt=""
							width={48}
							height={48}
							aria-hidden="true"
							draggable={false}
							className="mb-1 h-12 w-12 shrink-0 object-contain select-none drop-shadow-[0_6px_14px_rgba(103,67,236,0.18)] dark:drop-shadow-[0_6px_16px_rgba(0,0,0,0.4)]"
						/>
						<p className="text-sm font-medium text-[var(--inno-text)]">{t("btw.title")}</p>
						<p className="text-xs leading-relaxed text-[var(--inno-text-subtle)]">{t("btw.emptyHint")}</p>
					</div>
				) : null}
				{activeTab.exchanges.map((exchange) => (
					<BtwExchangeItem
						key={exchange.id}
						exchange={exchange}
						availableModels={modelOptions}
						isDocked={isDocked}
						pending={pending}
						copiedQuestion={copiedKey === `${exchange.id}:question`}
						copiedAnswer={copiedKey === `${exchange.id}:answer`}
						canBringBack={hasRealSession && sessionId !== GLOBAL_BTW_SESSION_ID}
						bringingBackBusy={bringingBackId !== null}
						isBringingBack={bringingBackId === exchange.id}
						savingNoteBusy={savingNoteId !== null}
						isSavingNote={savingNoteId === exchange.id}
						onCopy={handleExchangeCopy}
						onRetry={handleExchangeRetry}
						onBringBack={handleExchangeBringBack}
						onSaveAsNote={handleExchangeSaveAsNote}
					/>
				))}
				</div>
			</TabPanel>

			<BtwComposer
				isDocked={isDocked}
				sessionId={sessionId}
				activeTab={activeTab}
				pending={pending}
				inputRef={inputRef}
				modelOptions={modelOptions}
				localModel={localModel}
				activeThinkingLevel={activeTab.thinkingLevelOverride ?? (activeTab.modelOverride ? undefined : modelState.activeThinkingLevel)}
				modelPickerOpen={modelPickerOpen}
				setModelPickerOpen={setModelPickerOpen}
				onSend={send}
				onKeyDown={handleKeyDown}
			/>
			</>
			) : null}

			{confirmingTab ? (
				<Dialog
					scoped
					role="alertdialog"
					label={t("btw.closeConfirm", { name: confirmingTitle })}
					onClose={() => setConfirmingTabId(null)}
				>
					<ConfirmCard
						className="w-full max-w-[360px]"
						icon={<AlertTriangle size={20} className="shrink-0 text-[var(--inno-danger)]" />}
						title={t("btw.closeConfirm", { name: confirmingTitle })}
						titleId="btw-close-title"
						description={t("btw.closeConfirmDetail")}
						actions={
							<>
								<PromptButton
									ref={confirmCancelRef}
									variant="secondary"
									onClick={() => setConfirmingTabId(null)}
								>
									{t("btw.cancel")}
								</PromptButton>
								<PromptButton
									ref={confirmDeleteRef}
									variant="danger"
									data-autofocus
									onClick={confirmClose}
								>
									{t("btw.closeAndDelete")}
								</PromptButton>
							</>
						}
					/>
				</Dialog>
			) : null}
		</>
	);

	if (isDocked) {
		if (!showPanel) return null;
		return (
			<motion.div
				key={activeTab?.id ?? "btw-docked"}
				className="inno-btw-docked relative flex h-full min-h-0 min-w-0 flex-col bg-[var(--inno-chat-bg)]"
				initial={{ opacity: 0, y: -6, scale: 0.99 }}
				animate={{ opacity: 1, y: 0, scale: 1 }}
				transition={{ duration: 0.18, ease: [0.2, 0, 0, 1] }}
			>
				{bodyContent}
			</motion.div>
		);
	}

	return (
		<AnimatePresence>
			{showPanel ? (
				<motion.div
					ref={windowRef}
					key="btw-window"
					role="dialog"
					aria-label={t("btw.title")}
					className="inno-btw-window inno-btw-floating-card box-border [contain:layout_paint] absolute z-30 flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl bg-inno-chat border border-[color-mix(in_srgb,var(--inno-border-strong)_72%,transparent)] shadow-[0_16px_40px_-10px_rgba(15,23,42,0.16),0_4px_14px_-4px_rgba(15,23,42,0.08)] dark:shadow-[0_18px_46px_-8px_rgba(0,0,0,0.56),0_4px_16px_-4px_rgba(0,0,0,0.36)]"
					style={{
						left: renderGeometry.x,
						top: renderGeometry.y,
						width: renderGeometry.width,
						height: renderGeometry.height,
					}}
					initial={{ opacity: 0, scale: 0.98 }}
					animate={{ opacity: 1, scale: 1, x: 0, y: 0 }}
					exit={exitIntent === "dock" ? { opacity: 0, scale: 0.96, transition: { duration: 0.08 } } : { opacity: 0, y: -6, scale: 0.97, transition: { duration: 0.14, ease: [0.2, 0, 0, 1] } }}
					transition={{ duration: 0.14, ease: [0.2, 0, 0, 1] }}
					onKeyDown={(event) => {
						if (event.key === "Escape") {
							cancelInteractions();
						}
					}}
				>
					<div
						className="inno-btw-titlebar inno-btw-floating-header group/btw-hdr relative flex h-11 shrink-0 touch-none select-none cursor-grab items-center justify-between gap-2 px-3 bg-[color-mix(in_srgb,var(--inno-surface-raised)_82%,var(--inno-chat-bg))] border-b border-[color-mix(in_srgb,var(--inno-border)_65%,transparent)] active:cursor-grabbing"
						onPointerDown={beginDrag}
						onPointerMove={moveDrag}
						onPointerUp={endDrag}
						onPointerCancel={endDrag}
						onLostPointerCapture={endDrag}
					>
						<span className="inno-btw-drag-pill absolute top-[5px] left-1/2 w-7 h-[3px] rounded-full bg-[color-mix(in_srgb,var(--inno-text-subtle)_28%,transparent)] -translate-x-1/2 pointer-events-none transition-[background-color,width] duration-[140ms] ease group-hover/btw-hdr:w-9 group-hover/btw-hdr:bg-[color-mix(in_srgb,var(--inno-text-subtle)_48%,transparent)]" aria-hidden="true" />
						<div className="flex min-w-0 flex-1 items-center gap-1.5">
							<IconButton
								size="xs"
								className="inno-btw-window-button shrink-0"
								title={t("btw.minimize")}
								aria-label={t("btw.minimize")}
								onClick={() => {
									setExitIntent("minimize");
									useBtwStore.getState().minimizePanel();
								}}
							>
								<Minimize2 size={14} />
							</IconButton>
							<img
								src={WORKSPACE_TAB_ICONS.ask}
								alt=""
								width={18}
								height={18}
								aria-hidden="true"
								draggable={false}
								className="h-[18px] w-[18px] shrink-0 object-contain select-none"
							/>
							<span className="truncate text-[length:var(--inno-font-size-caption)] font-medium text-[var(--inno-text)]">
								{activeTab ? formatBtwTabTitle(activeTab, btw.tabs, t, 16) : t("btw.title")}
							</span>
						</div>
						<div className="flex shrink-0 items-center">
							<IconButton
								size="xs"
								className="inno-btw-window-button"
								title={t("btw.menu.dockToWorkspace", "收进右侧工作区")}
								aria-label={t("btw.menu.dockToWorkspace", "收进右侧工作区")}
								onClick={dockToWorkspace}
							>
								<PanelRight size={14} />
							</IconButton>
						</div>
					</div>

					{bodyContent}

					{RESIZE_HANDLES.map(({ edge, className }) => (
						<div
							key={edge}
							className={`inno-btw-resize-handle absolute z-10 touch-none ${className}`}
							role="presentation"
							aria-hidden="true"
							onPointerDown={(event) => beginResize(event, edge)}
							onPointerMove={moveResize}
							onPointerUp={endResize}
							onPointerCancel={endResize}
							onLostPointerCapture={endResize}
						/>
					))}
				</motion.div>
			) : null}
		</AnimatePresence>
	);
}
