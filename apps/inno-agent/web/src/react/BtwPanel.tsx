import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { AnimatePresence, motion } from "motion/react";
import { AlertTriangle, ArrowUp, Check, Copy, CornerUpLeft, FileText, Loader2, MessageCircleQuestion, Minimize2, MoreHorizontal, PanelRight, PictureInPicture2, Plus, RotateCcw, Square, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { appStore } from "../stores/app-store.js";
import { WORKSPACE_DEFAULT_WIDTH } from "../stores/app-layout.js";
import { btwStore, GLOBAL_BTW_SESSION_ID, resolveBtwSessionId } from "../stores/btw-store.js";
import { chatStore } from "../stores/chat-store.js";
import { sessionsStore } from "../stores/sessions-store.js";
import { settingsStore } from "../stores/settings-store.js";
import { ensureWindowForPanel } from "../stores/window-expansion.js";
import { workspaceStore } from "../stores/workspace-store.js";
import { reconcileWorkspaceAfterTabRemoved } from "../stores/workspace-surface.js";
import { useStoreSnapshot } from "./hooks.js";
import { MarkdownArtifact } from "./MarkdownArtifact.js";
import { AgentTraceTimeline } from "./chat/AgentTraceTimeline.js";
import { ModelPicker } from "./chat/ModelPicker.js";
import {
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
	Tabs,
	Tooltip,
} from "./ui/index.js";
import { getSession } from "../api/sessions.js";
import {
	constrainBtwGeometry,
	defaultBtwGeometry,
	moveBtwGeometry,
	resizeBtwGeometry,
	type BtwResizeEdge,
	type BtwViewportSize,
} from "../utils/btw-window.js";
import type { BtwExchange, BtwTabState, BtwWindowGeometry } from "../types/btw.js";
import type { ChatTraceStep } from "../types/chat.js";

interface BtwExchangeItemProps {
	exchange: BtwExchange;
	isDocked: boolean;
	pending: boolean;
	copiedQuestion: boolean;
	copiedAnswer: boolean;
	canBringBack: boolean;
	bringingBackBusy: boolean;
	isBringingBack: boolean;
	savingNoteBusy: boolean;
	isSavingNote: boolean;
	onCopy: (key: string, text: string) => void;
	onRetry: (exchangeId: string) => void;
	onBringBack: (exchange: BtwExchange) => void;
	onSaveAsNote: (exchange: BtwExchange) => void;
}

const BtwExchangeItem = memo(function BtwExchangeItem({
	exchange,
	isDocked,
	pending,
	copiedQuestion,
	copiedAnswer,
	canBringBack,
	bringingBackBusy,
	isBringingBack,
	savingNoteBusy,
	isSavingNote,
	onCopy,
	onRetry,
	onBringBack,
	onSaveAsNote,
}: BtwExchangeItemProps) {
	const { t } = useTranslation();
	// Cache derived trace steps per exchange reference so completed turns do not
	// allocate fresh step arrays and re-diff AgentTraceTimeline during streaming.
	const traceSteps = useMemo(() => buildBtwTraceSteps(exchange), [exchange]);
	const questionCopyKey = `${exchange.id}:question`;
	const answerCopyKey = `${exchange.id}:answer`;
	const questionTime = formatExchangeTime(exchange.startedAt);
	const answerTime = formatExchangeTime(exchange.finishedAt ?? exchange.startedAt);
	const useTraceShell = exchange.status === "pending" || Boolean(exchange.thinking || exchange.traceSteps?.length);
	return (
		<div className="flex flex-col gap-5">
			<div className="flex justify-end">
				<div className={`inno-message-wrap group relative w-fit ${isDocked ? "max-w-[min(70%,38rem)] max-md:max-w-[88%]" : "max-w-[85%]"}`}>
					<div className={`inno-message inno-user-message whitespace-pre-wrap break-words bg-[var(--inno-user-bubble-bg)] text-[var(--inno-text)] shadow-none ${isDocked ? "rounded-[20px_20px_6px_20px] px-[17px] py-[11px] text-sm leading-[1.65]" : "rounded-2xl rounded-tr-sm px-3.5 py-2 text-[length:var(--inno-font-size-body-xs)] leading-relaxed"}`}>
						{exchange.question}
					</div>
					<div className="inno-message-actions">
						{questionTime ? (
							<time dateTime={exchange.startedAt}>{questionTime}</time>
						) : null}
						<IconButton
							size="xs"
							className="inno-message-action"
							title={copiedQuestion ? t("common.copied") : t("common.copy")}
							aria-label={copiedQuestion ? t("common.copied") : t("common.copy")}
							onClick={() => onCopy(questionCopyKey, exchange.question)}
						>
							{copiedQuestion ? <Check size={14} /> : <Copy size={14} />}
						</IconButton>
					</div>
				</div>
			</div>
			<div className={`inno-message inno-assistant-message inno-assistant-message--no-actions group relative min-w-0 w-full max-w-full overflow-visible px-0 py-0 text-[var(--inno-text)] ${isDocked ? "text-sm leading-[1.75]" : "text-[length:var(--inno-font-size-body-xs)] leading-relaxed"}`}>
				{exchange.status === "pending" ? (
					<div className="inno-trace-shell">
						<AgentTraceTimeline
							steps={traceSteps}
							isSending
							startedAt={exchange.startedAt}
							showText
							animateStreamingText
						/>
					</div>
				) : exchange.status === "error" ? (
					<span className="flex items-center gap-2 rounded-lg border border-[var(--inno-border)] bg-[var(--inno-surface-muted)] px-3 py-2 text-[var(--inno-danger)]">
						<span className="min-w-0 flex-1 text-xs">{t("btw.error", { message: exchange.error ?? "" })}</span>
						<button
							type="button"
							className="flex shrink-0 items-center gap-1 rounded-md border border-[var(--inno-border)] px-2 py-1 text-xs text-[var(--inno-text)] transition-colors hover:bg-[var(--inno-surface)]"
							onClick={() => onRetry(exchange.id)}
						>
							<RotateCcw size={12} aria-hidden="true" />
							{t("btw.retry")}
						</button>
					</span>
				) : (
					<>
						{useTraceShell ? (
							<div className="inno-trace-shell">
								<AgentTraceTimeline
									steps={traceSteps}
									startedAt={exchange.startedAt}
									finishedAt={exchange.finishedAt}
									showText
									fallbackText={exchange.answer}
								/>
							</div>
						) : (
							<MarkdownArtifact content={exchange.answer} />
						)}
						{exchange.refs?.length ? (
							<div className="mt-2 flex flex-wrap items-center gap-1.5">
								{exchange.refs.map((ref, idx) => (
									<button
										key={`${ref.type}-${ref.path ?? ref.sessionId ?? idx}`}
										type="button"
										className="inline-flex h-6 max-w-full items-center gap-1 rounded-md bg-[var(--inno-surface-muted)] px-2 text-xs text-[var(--inno-text-muted)] transition-colors hover:bg-[var(--inno-sidebar-active)] hover:text-[var(--inno-text)]"
										onClick={() => {
											if (ref.type === "file" && ref.path) {
												void workspaceStore.selectFile(ref.path, undefined, ref.workspaceId ?? null);
											} else if (ref.type === "session" && ref.sessionId) {
												void sessionsStore.openSession(ref.sessionId);
											}
										}}
									>
										<span className="truncate">{ref.type === "session" ? `↗ ${ref.label}` : ref.label}</span>
									</button>
								))}
							</div>
						) : null}
						<div className="mt-2 flex flex-wrap items-center gap-1 text-xs text-[var(--inno-text-muted)]">
							{exchange.answer.trim() ? (
								<IconButton
									size="xs"
									className="inno-message-action"
									title={copiedAnswer ? t("common.copied") : t("common.copy")}
									aria-label={copiedAnswer ? t("common.copied") : t("common.copy")}
									onClick={() => onCopy(answerCopyKey, exchange.answer)}
								>
									{copiedAnswer ? <Check size={14} /> : <Copy size={14} />}
								</IconButton>
							) : null}
							{!pending ? (
								<IconButton
									size="xs"
									className="inno-message-action"
									title={t("chat.retryLast", "重新生成")}
									aria-label={t("chat.retryLast", "重新生成")}
									onClick={() => onRetry(exchange.id)}
								>
									<RotateCcw size={14} />
								</IconButton>
							) : null}
							{answerTime ? (
								<time className="px-1 tabular-nums text-[var(--inno-text-subtle)]" dateTime={exchange.finishedAt ?? exchange.startedAt}>
									{answerTime}
								</time>
							) : null}
							{canBringBack ? (
								exchange.broughtBack ? (
									<span className="inline-flex items-center gap-1 px-1.5 text-xs text-[var(--inno-text-subtle)]">
										<Check size={13} aria-hidden="true" />
										{t("btw.broughtBack")}
									</span>
								) : (
									<Tooltip label={t("btw.bringBackHint")}>
										<button
											type="button"
											className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-[var(--inno-text-muted)] transition-colors hover:bg-[var(--inno-surface-muted)] hover:text-[var(--inno-text)] disabled:opacity-50"
											disabled={bringingBackBusy}
											title={bringingBackBusy ? t("btw.bringBackHint") : undefined}
											onClick={() => onBringBack(exchange)}
										>
											{isBringingBack ? <Loader2 size={12} className="animate-spin" aria-hidden="true" /> : <CornerUpLeft size={13} aria-hidden="true" />}
											{t("btw.bringBack")}
										</button>
									</Tooltip>
								)
							) : null}
							<button
								type="button"
								className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs text-[var(--inno-text-muted)] transition-colors hover:bg-[var(--inno-surface-muted)] hover:text-[var(--inno-text)] disabled:opacity-50"
								disabled={savingNoteBusy}
								onClick={() => onSaveAsNote(exchange)}
							>
								{isSavingNote ? <Loader2 size={12} className="animate-spin" aria-hidden="true" /> : <FileText size={12} aria-hidden="true" />}
								<span>{t("btw.saveAsNote", "存为笔记")}</span>
							</button>
						</div>
					</>
				)}
			</div>
		</div>
	);
});

// Restored legacy native pointer-capture drag threshold (replaced dnd-kit drag
// which had pointer/transform glitches in floating windows).
const BTW_DRAG_MOVE_THRESHOLD = 5;

function formatExchangeTime(iso?: string): string {
	if (!iso) return "";
	const timestamp = Date.parse(iso);
	if (!Number.isFinite(timestamp)) return "";
	const date = new Date(timestamp);
	if (Number.isNaN(date.getTime())) return "";
	return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function buildBtwTraceSteps(exchange: BtwExchange): ChatTraceStep[] {
	const steps: ChatTraceStep[] = [];
	const startedAtMs = exchange.startedAt ? Date.parse(exchange.startedAt) || Date.now() : Date.now();
	if (exchange.traceSteps?.length) {
		steps.push(...exchange.traceSteps);
	}
	if (exchange.status === "pending") {
		if (exchange.thinking) {
			steps.push({
				id: `${exchange.id}-thinking`,
				kind: "thinking",
				title: "",
				text: exchange.thinking,
				status: exchange.answer ? "completed" : "running",
				startedAt: startedAtMs,
			});
		}
		if (exchange.answer) {
			steps.push({
				id: `${exchange.id}-answer`,
				kind: "answer",
				title: "",
				text: exchange.answer,
				status: "running",
				startedAt: startedAtMs,
			});
		}
		if (!exchange.thinking && !exchange.answer) {
			steps.push({
				id: `${exchange.id}-thinking`,
				kind: "thinking",
				title: "",
				status: "running",
				startedAt: startedAtMs,
			});
		}
		return steps;
	}
	if (exchange.thinking) {
		steps.push({
			id: `${exchange.id}-thinking`,
			kind: "thinking",
			title: "",
			text: exchange.thinking,
			status: "completed",
			startedAt: startedAtMs,
		});
	}
	if (exchange.answer) {
		steps.push({
			id: `${exchange.id}-answer`,
			kind: "answer",
			title: "",
			text: exchange.answer,
			status: "completed",
			startedAt: startedAtMs,
		});
	}
	return steps;
}

interface GeometryInteractionState {
	pointerId: number;
	startX: number;
	startY: number;
	geometry: BtwWindowGeometry;
	latestGeometry: BtwWindowGeometry;
}

interface DragState extends GeometryInteractionState {
	active: boolean;
}

interface ResizeState extends GeometryInteractionState {
	edge: BtwResizeEdge;
}

const RESIZE_HANDLES: Array<{ edge: BtwResizeEdge; className: string }> = [
	{ edge: "n", className: "inno-btw-resize-handle-n" },
	{ edge: "ne", className: "inno-btw-resize-handle-ne" },
	{ edge: "e", className: "inno-btw-resize-handle-e" },
	{ edge: "se", className: "inno-btw-resize-handle-se" },
	{ edge: "s", className: "inno-btw-resize-handle-s" },
	{ edge: "sw", className: "inno-btw-resize-handle-sw" },
	{ edge: "w", className: "inno-btw-resize-handle-w" },
	{ edge: "nw", className: "inno-btw-resize-handle-nw" },
];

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
	const mainSession = useStoreSnapshot(sessionsStore, () => ({
		id: sessionsStore.currentSessionId,
		welcome: sessionsStore.isWelcomeView,
	}));
	const hasRealSession = Boolean(mainSession.id) && !mainSession.welcome;
	const sessionId = resolveBtwSessionId(mainSession.id, mainSession.welcome);
	const btw = useStoreSnapshot(btwStore, () => {
		const session = btwStore.sessionFor(sessionId);
		const activeTab = isDocked
			? (btwStore.dockedTabsFor(sessionId).find((tab) => tab.id === session.activeTabId)
				?? btwStore.dockedTabsFor(sessionId)[0]
				?? null)
			: btwStore.floatingTabFor(sessionId);
		const boundToCurrent = btwStore.activeSessionId === sessionId;
		return {
			visible: isDocked
				? (btwStore.docked && boundToCurrent && Boolean(activeTab))
				: (btwStore.isVisible && boundToCurrent && Boolean(activeTab)),
			// Initial state load failed: show a recovery card instead of tabs so a
			// fabricated empty state can never overwrite the persisted history.
			loadError: boundToCurrent && (isDocked ? btwStore.docked : (btwStore.panelOpen && !btwStore.minimized))
				? btwStore.hydrationErrorFor(sessionId)
				: null,
			tabs: session.tabs,
			activeTab,
			geometry: btwStore.windowGeometry,
			windowInitialized: btwStore.windowInitialized,
		};
	});
	const modelState = useStoreSnapshot(settingsStore, () => {
		const settings = settingsStore.settings;
		const models = settings?.availableModels ?? settings?.configuredModels ?? [];
		return {
			models,
			defaultProvider: settings?.defaultProvider ?? "",
			defaultModel: settings?.defaultModel ?? "",
			activeThinkingLevel: settings?.activeThinkingLevel,
		};
	});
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
	const windowRef = useRef<HTMLDivElement | null>(null);
	const inputRef = useRef<HTMLTextAreaElement | null>(null);
	const listRef = useRef<HTMLDivElement | null>(null);
	const tabStripRef = useRef<HTMLDivElement | null>(null);
	const focusTabsAfterCloseRef = useRef(false);
	const confirmCancelRef = useRef<HTMLButtonElement | null>(null);
	const confirmDeleteRef = useRef<HTMLButtonElement | null>(null);
	const focusBeforeConfirmRef = useRef<HTMLElement | null>(null);
	const dragRef = useRef<DragState | null>(null);
	const resizeRef = useRef<ResizeState | null>(null);
	const visualGeometryRef = useRef<BtwWindowGeometry | null>(null);
	const geometryFrameRef = useRef<number | null>(null);
	const nearBottomRef = useRef(true);

	useEffect(() => () => {
		dragRef.current = null;
		resizeRef.current = null;
		if (geometryFrameRef.current !== null && typeof window !== "undefined") {
			window.cancelAnimationFrame(geometryFrameRef.current);
		}
		if (copyResetTimerRef.current !== null && typeof window !== "undefined") {
			window.clearTimeout(copyResetTimerRef.current);
		}
		geometryFrameRef.current = null;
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
		if (sessionId) void btwStore.setMainSession(sessionId);
	}, [sessionId]);

	const getViewport = (): BtwViewportSize | null => {
		const layer = windowRef.current?.parentElement;
		if (!layer) return null;
		return {
			width: layer.clientWidth,
			height: layer.clientHeight,
			composerClearance: 88,
		};
	};

	const getInteractionGeometry = (): BtwWindowGeometry | null => {
		const source = visualGeometryRef.current ?? btwStore.windowGeometry;
		const viewport = getViewport();
		return viewport ? constrainBtwGeometry(source, viewport) : null;
	};

	// Pointer events can arrive much faster than React can reconcile a panel
	// containing markdown. Keep drag/resize frames local to the DOM and commit
	// one geometry update when the pointer is released.
	const applyVisualGeometry = (geometry: BtwWindowGeometry) => {
		const element = windowRef.current;
		if (!element) return;
		element.style.left = `${geometry.x}px`;
		element.style.top = `${geometry.y}px`;
		element.style.width = `${geometry.width}px`;
		element.style.height = `${geometry.height}px`;
	};

	const cancelGeometryFrame = () => {
		if (geometryFrameRef.current === null) return;
		if (typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
			window.cancelAnimationFrame(geometryFrameRef.current);
		}
		geometryFrameRef.current = null;
	};

	const scheduleVisualGeometry = (geometry: BtwWindowGeometry) => {
		visualGeometryRef.current = { ...geometry };
		if (geometryFrameRef.current !== null) return;
		if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
			applyVisualGeometry(geometry);
			return;
		}
		geometryFrameRef.current = window.requestAnimationFrame(() => {
			geometryFrameRef.current = null;
			if (visualGeometryRef.current) applyVisualGeometry(visualGeometryRef.current);
		});
	};

	const commitVisualGeometry = (geometry: BtwWindowGeometry) => {
		cancelGeometryFrame();
		visualGeometryRef.current = { ...geometry };
		applyVisualGeometry(geometry);
		btwStore.setWindowGeometry(geometry);
		visualGeometryRef.current = null;
	};

	useLayoutEffect(() => {
		if (!btw.visible) return;
		const layer = windowRef.current?.parentElement;
		if (!layer) return;
		let rafId = 0;
		const updateGeometry = () => {
			rafId = 0;
			const viewport = getViewport();
			if (!viewport) return;
			const current = btwStore.windowGeometry;
			const next = btwStore.windowInitialized
				? constrainBtwGeometry(current, viewport)
				: defaultBtwGeometry(viewport);
			if (
				current.x !== next.x || current.y !== next.y ||
				current.width !== next.width || current.height !== next.height
			) {
				btwStore.setWindowGeometry(next);
			}
		};
		updateGeometry();
		if (typeof ResizeObserver === "undefined") return;
		// Omit btw.geometry from dependencies so updating geometry does not tear
		// down and recreate the ResizeObserver on every resize frame; coalesce
		// observer callbacks into one rAF.
		const observer = new ResizeObserver(() => {
			if (rafId === 0) rafId = window.requestAnimationFrame(updateGeometry);
		});
		observer.observe(layer);
		return () => {
			if (rafId !== 0) window.cancelAnimationFrame(rafId);
			observer.disconnect();
		};
	}, [btw.visible, btw.windowInitialized]);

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
		btwStore.setScrollTop(sessionId ?? "", btw.activeTab.id, list.scrollTop);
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
			if (appStore.workspaceMode === "collapsed") {
				const requestedWidth = Math.max(appStore.workspaceWidth, WORKSPACE_DEFAULT_WIDTH);
				const result = await ensureWindowForPanel("right", requestedWidth, "half");
				if (result === "busy") return;
				if (appStore.workspaceWidth < requestedWidth) appStore.setWorkspaceWidth(requestedWidth);
				btwStore.dockFloatingTab(sessionId);
				workspaceStore.setActiveSurface("btw");
				appStore.setWorkspaceMode("half");
				if (appStore.workspaceMode === "collapsed" && settingsStore.settings?.ui?.narrowWindowPanelMode === "direct") {
					appStore.setWorkspaceMode("full");
				}
				return;
			}
			btwStore.dockFloatingTab(sessionId);
			workspaceStore.setActiveSurface("btw");
		})();
	};

	const undockToFloating = () => {
		if (!sessionId || !activeTab) return;
		btwStore.floatTab(activeTab.id, sessionId);
		reconcileWorkspaceAfterTabRemoved(sessionId);
	};

	const finishDrag = () => {
		const drag = dragRef.current;
		if (!drag) return;
		dragRef.current = null;
		if (!drag.active || !sessionId) return;
		commitVisualGeometry(drag.latestGeometry);
		btwStore.flushPersistence(sessionId);
	};

	const finishResize = () => {
		const resize = resizeRef.current;
		if (!resize) return;
		const geometry = resize.latestGeometry;
		resizeRef.current = null;
		if (!sessionId) return;
		commitVisualGeometry(geometry);
		btwStore.flushPersistence(sessionId);
	};

	// Always terminate drag/resize if pointer is released outside the chat pane
	// or window (prevents stale drag state from "re-attaching" on re-entry).
	useEffect(() => {
		if (isDocked) return;
		const onGlobalEnd = () => {
			if (dragRef.current) finishDrag();
			if (resizeRef.current) finishResize();
		};
		window.addEventListener("pointerup", onGlobalEnd, true);
		window.addEventListener("pointercancel", onGlobalEnd, true);
		window.addEventListener("blur", onGlobalEnd);
		return () => {
			window.removeEventListener("pointerup", onGlobalEnd, true);
			window.removeEventListener("pointercancel", onGlobalEnd, true);
			window.removeEventListener("blur", onGlobalEnd);
		};
	});

	const beginDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
		if (isDocked) return;
		const geometry = getInteractionGeometry();
		if (event.button !== 0 || !geometry || resizeRef.current) return;
		if ((event.target as HTMLElement).closest("button, input, textarea, a")) return;
		dragRef.current = {
			pointerId: event.pointerId,
			startX: event.clientX,
			startY: event.clientY,
			geometry,
			latestGeometry: { ...geometry },
			active: false,
		};
		event.currentTarget.setPointerCapture(event.pointerId);
		event.preventDefault();
	};

	const moveDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
		const drag = dragRef.current;
		if (!drag || drag.pointerId !== event.pointerId) return;
		if ((event.buttons & 1) === 0) {
			if (event.currentTarget.hasPointerCapture(event.pointerId)) {
				event.currentTarget.releasePointerCapture(event.pointerId);
			}
			finishDrag();
			return;
		}
		if (!drag.active) {
			const movedX = event.clientX - drag.startX;
			const movedY = event.clientY - drag.startY;
			if (Math.hypot(movedX, movedY) <= BTW_DRAG_MOVE_THRESHOLD) return;
			drag.active = true;
		}
		const viewport = getViewport();
		if (!viewport) return;
		const nextGeometry = moveBtwGeometry(
			drag.geometry,
			event.clientX - drag.startX,
			event.clientY - drag.startY,
			viewport,
		);
		drag.latestGeometry = nextGeometry;
		scheduleVisualGeometry(nextGeometry);
	};

	const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
		const drag = dragRef.current;
		if (!drag || drag.pointerId !== event.pointerId) return;
		if (event.currentTarget.hasPointerCapture(event.pointerId)) {
			event.currentTarget.releasePointerCapture(event.pointerId);
		}
		finishDrag();
	};

	const send = () => {
		if (!sessionId || !activeTab) return;
		const question = activeTab.draft.trim();
		if (!question || pending) return;
		void btwStore.ask(sessionId, activeTab.id, question, workspaceStore.activeWorkspaceId);
	};

	const saveExchangeAsNote = async (exchange: BtwExchange) => {
		if (savingNoteId) return;
		setSavingNoteId(exchange.id);
		try {
			const slug = exchange.question.trim().replace(/[\\/:*?"<>|\s]+/g, "-").slice(0, 24) || "note";
			const fileName = `问问笔记-${slug}-${Date.now().toString().slice(-4)}.md`;
			await workspaceStore.createItem("", fileName, "file");
			await workspaceStore.selectFile(fileName, undefined, workspaceStore.activeWorkspaceId);
			const markdown = `# ${exchange.question.trim()}\n\n${exchange.answer.trim()}\n`;
			workspaceStore.startEditing();
			workspaceStore.updateEditBuffer(markdown);
			await workspaceStore.saveFile();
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
		void btwStore
			.bringBack(sessionId, activeTab.id, exchange.id)
			.then(async () => {
				pushNotice({
					id: "btw-bring-back",
					scope: isDocked ? "workspace" : "btw",
					tone: "success",
					title: t("btw.notices.broughtBackTitle", "已带回主对话"),
					description: t("btw.notices.broughtBackDesc", "已将「{{excerpt}}」的旁注问答同步至主对话上下文，后续提问可直接引用。", { excerpt }),
					duration: 3800,
					...(appStore.workspaceMode === "full" ? {
						action: {
							label: t("btw.notices.viewMainChat", "查看主对话"),
							variant: "secondary",
							onClick: () => workspaceStore.setActiveSurface("conversation"),
						},
					} : {}),
				});
				if (chatStore.isSending) return;
				const session = await getSession(sessionId);
				chatStore.loadHistory(session.messages, sessionId);
				requestAnimationFrame(() => {
					const scrollEl = document.querySelector<HTMLElement>(".inno-chat-messages, .inno-chat-scroll");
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

	const beginResize = (event: ReactPointerEvent<HTMLDivElement>, edge: BtwResizeEdge) => {
		const geometry = getInteractionGeometry();
		if (event.button !== 0 || !geometry || dragRef.current) return;
		resizeRef.current = {
			pointerId: event.pointerId,
			startX: event.clientX,
			startY: event.clientY,
			geometry,
			latestGeometry: { ...geometry },
			edge,
		};
		event.currentTarget.setPointerCapture(event.pointerId);
		event.stopPropagation();
		event.preventDefault();
	};

	const moveResize = (event: ReactPointerEvent<HTMLDivElement>) => {
		const resize = resizeRef.current;
		if (!resize || resize.pointerId !== event.pointerId) return;
		if ((event.buttons & 1) === 0) {
			if (event.currentTarget.hasPointerCapture(event.pointerId)) {
				event.currentTarget.releasePointerCapture(event.pointerId);
			}
			finishResize();
			return;
		}
		const viewport = getViewport();
		if (!viewport) return;
		const nextGeometry = resizeBtwGeometry(
			resize.geometry,
			resize.edge,
			event.clientX - resize.startX,
			event.clientY - resize.startY,
			viewport,
		);
		resize.latestGeometry = nextGeometry;
		scheduleVisualGeometry(nextGeometry);
	};

	const endResize = (event: ReactPointerEvent<HTMLDivElement>) => {
		if (resizeRef.current?.pointerId !== event.pointerId) return;
		if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
		finishResize();
	};

	const afterCloseDockedTab = (targetSessionId: string) => {
		if (!isDocked) return;
		if (btwStore.dockedTabsFor(targetSessionId).length === 0 && !btwStore.floatingTabId) {
			btwStore.setDocked(false, targetSessionId);
		}
		reconcileWorkspaceAfterTabRemoved(targetSessionId);
	};
	const closeTab = (tab: BtwTabState) => {
		if (!sessionId) return;
		if (!tab.draft.trim() && tab.exchanges.length === 0) {
			focusTabsAfterCloseRef.current = true;
			btwStore.closeTab(sessionId, tab.id);
			setConfirmingTabId(null);
			afterCloseDockedTab(sessionId);
			return;
		}
		setConfirmingTabId(tab.id);
	};
	const confirmClose = () => {
		if (!sessionId || !confirmingTabId) return;
		focusTabsAfterCloseRef.current = true;
		btwStore.closeTab(sessionId, confirmingTabId);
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
	exchangeActionsRef.current.retry = (exchangeId) => { if (sessionId && activeTab) void btwStore.retry(sessionId, activeTab.id, exchangeId); };
	exchangeActionsRef.current.bringBack = bringBack;
	exchangeActionsRef.current.saveAsNote = (exchange) => { void saveExchangeAsNote(exchange); };

	const handleExchangeCopy = useCallback((key: string, text: string) => exchangeActionsRef.current.copyText(key, text), []);
	const handleExchangeRetry = useCallback((exchangeId: string) => exchangeActionsRef.current.retry(exchangeId), []);
	const handleExchangeBringBack = useCallback((exchange: BtwExchange) => exchangeActionsRef.current.bringBack(exchange), []);
	const handleExchangeSaveAsNote = useCallback((exchange: BtwExchange) => exchangeActionsRef.current.saveAsNote(exchange), []);

	const renderGeometry = visualGeometryRef.current ?? btw.geometry;

	const bodyContent = (
		<>
			{btw.loadError ? (
				<div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 py-8 text-center">
					<p className="text-sm font-medium text-[var(--inno-text)]">{t("btw.loadErrorTitle")}</p>
					<p className="text-xs leading-5 text-[var(--inno-text-muted)]">{t("btw.loadErrorDetail")}</p>
					<div className="mt-1 flex items-center gap-2">
						<button
							type="button"
							className="flex items-center gap-1.5 rounded-md border border-[var(--inno-border)] px-3 py-1.5 text-xs text-[var(--inno-text)] transition-colors hover:bg-[var(--inno-surface-muted)]"
							onClick={() => void btwStore.openOrRestore(sessionId)}
						>
							<RotateCcw size={12} aria-hidden="true" />
							{t("btw.retry")}
						</button>
						<button
							type="button"
							className="rounded-md px-3 py-1.5 text-xs text-[var(--inno-text-muted)] transition-colors hover:bg-[var(--inno-surface-muted)]"
							onClick={() => btwStore.togglePanel(false)}
						>
							{t("btw.cancel")}
						</button>
					</div>
				</div>
			) : activeTab ? (
			<>
			{isDocked ? (
				<div className="pointer-events-none absolute right-4 top-3 z-10">
					<DropdownMenu open={dockedMenuOpen} onOpenChange={setDockedMenuOpen}>
						<DropdownMenuTrigger asChild>
							<button
								type="button"
								className={`inno-btw-docked-more pointer-events-auto flex h-7 w-7 items-center justify-center rounded-lg text-[var(--inno-text-muted)] transition-all ${dockedMenuOpen ? "is-open" : ""}`}
								aria-label={t("btw.menu.moreActions", "更多操作")}
								title={t("btw.menu.moreActions", "更多操作")}
							>
								<MoreHorizontal size={16} strokeWidth={1.8} />
							</button>
						</DropdownMenuTrigger>
						<DropdownMenuContent align="end" sideOffset={6} className="min-w-[164px]">
							<DropdownMenuItem onSelect={() => { if (sessionId) btwStore.createTab(sessionId); }}>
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
				className={`inno-btw-thread-list inno-stable-scroll flex min-h-0 flex-1 flex-col overflow-y-auto ${isDocked ? "px-6 pb-6 pt-8" : "px-4 py-4"}`}
				onScroll={(event) => {
					const list = event.currentTarget;
					nearBottomRef.current = list.scrollHeight - list.scrollTop - list.clientHeight < 48;
					if (sessionId) btwStore.setScrollTop(sessionId, activeTab.id, list.scrollTop);
				}}
			>
				<div className={`mx-auto flex w-full flex-1 flex-col ${isDocked ? "max-w-[740px] gap-6" : "gap-5"}`}>
				{activeTab.exchanges.length === 0 ? (
					<div className="m-auto flex max-w-72 flex-col items-center gap-2 py-10 text-center">
						<div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--inno-surface-muted)] text-[var(--inno-accent)]">
							<MessageCircleQuestion size={20} strokeWidth={1.75} />
						</div>
						<p className="text-sm font-medium text-[var(--inno-text)]">{t("btw.title")}</p>
						<p className="text-xs leading-relaxed text-[var(--inno-text-subtle)]">{t("btw.emptyHint")}</p>
					</div>
				) : null}
				{activeTab.exchanges.map((exchange) => (
					<BtwExchangeItem
						key={exchange.id}
						exchange={exchange}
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

			<div className={`shrink-0 ${isDocked ? "px-6 pb-[calc(12px+env(safe-area-inset-bottom,0px))] pt-1" : "px-3 pb-3 pt-1.5"}`}>
				{isDocked ? (
					<div className="inno-btw-composer inno-btw-composer--docked mx-auto w-full max-w-[740px]">
						<textarea
							ref={inputRef}
							className="inno-btw-composer-input"
							placeholder={t("btw.placeholder")}
							rows={2}
							value={activeTab.draft}
							onChange={(event) => { if (sessionId) btwStore.setDraft(sessionId, activeTab.id, event.target.value); }}
							onKeyDown={handleKeyDown}
						/>
						<div className="flex items-center justify-between gap-2 pt-0.5">
							<button
								type="button"
								className="inline-flex h-7 shrink-0 items-center rounded-md px-2 text-xs text-[var(--inno-text-muted)] transition-colors hover:bg-[var(--inno-surface-muted)] hover:text-[var(--inno-text)]"
								title={t("btw.investigateHint", "开启后可只读检索全局工作区文件、历史会话与知识库，不会修改任何文件")}
								onClick={() => btwStore.setTabInvestigate(sessionId, activeTab.id, !activeTab.investigate)}
							>
								{activeTab.investigate ? t("btw.investigateOn", "全局调查（只读）") : t("btw.investigateOff", "纯快问")}
							</button>
							<div className="flex items-center gap-1">
								{modelOptions.length > 0 ? (
									<ModelPicker
										models={modelOptions}
										currentModel={localModel}
										activeThinkingLevel={activeTab.thinkingLevelOverride ?? modelState.activeThinkingLevel}
										open={modelPickerOpen}
										onOpenChange={setModelPickerOpen}
										onSelect={(model) => {
											// Scoped strictly to this btw tab — never mutates the main conversation model.
											btwStore.setTabModelOverride(sessionId, activeTab.id, { provider: model.provider, id: model.id });
										}}
										onThinkingLevelChange={(level) => {
											btwStore.setTabThinkingLevelOverride(sessionId, activeTab.id, level);
										}}
										isSavingModel={false}
										isSavingThinkingLevel={false}
										locked={pending}
										onOpenSettings={() => {
											setModelPickerOpen(false);
											appStore.openSettings("models");
										}}
									/>
								) : null}
								{pending ? (
									<Tooltip label={t("btw.stop", "停止生成")}>
										<button
											type="button"
											className="inno-composer-stop flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white transition-colors"
											aria-label={t("btw.stop", "停止生成")}
											onClick={() => { if (sessionId && activeTab) btwStore.stopGeneration(sessionId, activeTab.id); }}
										>
											<Square size={12} fill="currentColor" strokeWidth={0} aria-hidden="true" />
										</button>
									</Tooltip>
								) : (
									<Tooltip label={t("btw.send")}>
										<button
											type="button"
											className="inno-composer-send flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-35"
											aria-label={t("btw.send")}
											disabled={!activeTab.draft.trim()}
											title={!activeTab.draft.trim() ? t("btw.send") : undefined}
											onClick={send}
										>
											<ArrowUp size={16} strokeWidth={2.2} />
										</button>
									</Tooltip>
								)}
							</div>
						</div>
					</div>
				) : (
					<div className="inno-btw-composer inno-btw-composer--floating">
						<textarea
							ref={inputRef}
							className="inno-btw-composer-input"
							placeholder={t("btw.placeholder")}
							rows={1}
							value={activeTab.draft}
							onChange={(event) => { if (sessionId) btwStore.setDraft(sessionId, activeTab.id, event.target.value); }}
							onKeyDown={handleKeyDown}
						/>
						{pending ? (
							<Tooltip label={t("btw.stop", "停止生成")}>
								<button
									type="button"
									className="inno-composer-stop flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-white transition-colors"
									aria-label={t("btw.stop", "停止生成")}
									onClick={() => { if (sessionId && activeTab) btwStore.stopGeneration(sessionId, activeTab.id); }}
								>
									<Square size={11} fill="currentColor" strokeWidth={0} aria-hidden="true" />
								</button>
							</Tooltip>
						) : (
							<Tooltip label={t("btw.send")}>
								<button
									type="button"
									className="inno-composer-send flex h-7 w-7 shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-35"
									aria-label={t("btw.send")}
									disabled={!activeTab.draft.trim()}
									title={!activeTab.draft.trim() ? t("btw.send") : undefined}
									onClick={send}
								>
									<ArrowUp size={15} strokeWidth={2.2} />
								</button>
							</Tooltip>
						)}
					</div>
				)}
			</div>
			</>
			) : null}

			{confirmingTab ? (
				<Dialog
					scoped
					role="alertdialog"
					label={t("btw.closeConfirm", { number: confirmingTab.number })}
					onClose={() => setConfirmingTabId(null)}
				>
					<ConfirmCard
						className="w-full max-w-[360px]"
						icon={<AlertTriangle size={20} className="shrink-0 text-[var(--inno-danger)]" />}
						title={t("btw.closeConfirm", { number: confirmingTab.number })}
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
					className="inno-btw-window inno-btw-floating-card absolute z-30 flex min-h-0 min-w-0 flex-col overflow-hidden will-change-[transform,opacity]"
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
							dragRef.current = null;
							resizeRef.current = null;
						}
					}}
				>
					<div
						className="inno-btw-titlebar inno-btw-floating-header relative flex h-11 shrink-0 cursor-grab items-center justify-between gap-2 px-3 active:cursor-grabbing"
						onPointerDown={beginDrag}
						onPointerMove={moveDrag}
						onPointerUp={endDrag}
						onPointerCancel={endDrag}
						onLostPointerCapture={endDrag}
					>
						<span className="inno-btw-drag-pill" aria-hidden="true" />
						<div className="flex min-w-0 flex-1 items-center gap-1.5">
							<IconButton
								size="xs"
								className="inno-btw-window-button shrink-0"
								title={t("btw.minimize")}
								aria-label={t("btw.minimize")}
								onClick={() => {
									setExitIntent("minimize");
									btwStore.minimizePanel();
								}}
							>
								<Minimize2 size={14} />
							</IconButton>
							<span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[var(--inno-surface-muted)] text-[var(--inno-accent)]">
								<MessageCircleQuestion size={14} strokeWidth={1.85} aria-hidden="true" />
							</span>
							<span className="truncate text-[length:var(--inno-font-size-caption)] font-medium text-[var(--inno-text)]">
								{activeTab?.exchanges[0]?.question?.trim()
									? (activeTab.exchanges[0].question.trim().length > 16
										? `${activeTab.exchanges[0].question.trim().slice(0, 16)}…`
										: activeTab.exchanges[0].question.trim())
									: (activeTab ? t("btw.tabLabel", { number: activeTab.number }) : t("btw.title"))}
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
							className={`inno-btw-resize-handle ${className}`}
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
