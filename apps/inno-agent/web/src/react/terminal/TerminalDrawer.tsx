import { Suspense, useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import {
	ArrowLeft,
	Check,
	Copy,
	Folder,
	History,
	Maximize2,
	Minimize2,
	PanelBottom,
	PanelRight,
	Plus,
	RotateCcw,
	Trash2,
	X,
} from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { RunsPanel } from "./RunsPanel.js";
import { useTerminalStore, type TerminalStatus, type TerminalTabSnapshot } from "../../stores/terminal-store.js";
import { useSessionsStore } from "../../stores/sessions-store.js";
import { useWorkspaceStore } from "../../stores/workspace-store.js";
import { reconcileWorkspaceAfterTabRemoved } from "../../stores/workspace-surface.js";
import { useAppStore } from "../../stores/app-store.js";
import { useSettingsStore } from "../../stores/settings-store.js";
import { WORKSPACE_MIN_WIDTH } from "../../stores/app-layout.js";
import { ensureWindowForPanel } from "../../stores/window-expansion.js";
import { Collapsible, IconButton, PanelErrorBoundary, retryableLazy, Tooltip } from "../ui/index.js";

const TerminalView = retryableLazy(() => import("./TerminalView.js").then((module) => ({ default: module.TerminalView })));

const DRAWER_HEIGHT_STORAGE_KEY = "inno.terminal.drawerHeight";
const DEFAULT_DRAWER_HEIGHT = 240;
const MIN_DRAWER_HEIGHT = 160;
const MAX_DRAWER_HEIGHT_RATIO = 0.65;

function readSavedDrawerHeight(): number {
	try {
		const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(DRAWER_HEIGHT_STORAGE_KEY);
		const parsed = raw ? Number.parseInt(raw, 10) : Number.NaN;
		if (Number.isFinite(parsed) && parsed >= MIN_DRAWER_HEIGHT && parsed <= 900) return parsed;
	} catch { /* ignore storage errors */ }
	return DEFAULT_DRAWER_HEIGHT;
}

function saveDrawerHeight(height: number): void {
	try {
		if (typeof localStorage !== "undefined") {
			localStorage.setItem(DRAWER_HEIGHT_STORAGE_KEY, String(Math.round(height)));
		}
	} catch { /* ignore storage errors */ }
}

type Translate = TFunction | ((key: string, options?: Record<string, unknown>) => string);

/** Omit the numeric suffix when only a single terminal tab exists; number 1..N for multiple tabs. */
export function formatTerminalTabTitle(
	tab: Pick<TerminalTabSnapshot, "number">,
	totalTabCount: number,
	t: Translate,
): string {
	return totalTabCount <= 1 ? t("terminal.title") : t("terminal.tabLabel", { number: tab.number });
}

/**
 * Compact absolute filesystem paths while keeping more context for the bottom
 * status bar (e.g. `~/Documents/.presets/ai4math-optimization`).
 */
export function formatCompactCwd(cwd: string): string {
	const normalized = cwd.replace(/\\/g, "/").replace(/\/+$/, "");
	if (!normalized) return cwd;
	const homeShortened = normalized.replace(/^\/Users\/[^/]+(?=\/|$)/, "~").replace(/^\/home\/[^/]+(?=\/|$)/, "~");
	const parts = homeShortened.split("/").filter(Boolean);
	if (parts.length <= 4) return homeShortened;
	return `${parts[0] === "~" ? "~/" : "…/"}…/${parts.slice(-3).join("/")}`;
}

/**
 * Touch accessory keys. Soft keyboards have no Esc/Tab/arrows/Ctrl, so coarse
 * pointers get a key bar (display gated by pointer: coarse CSS). Values are
 * the raw escape/control bytes sent straight to the PTY.
 */
const TOUCH_KEY_BAR: { label: string; data: string; title: string }[] = [
	{ label: "Esc", data: "\x1b", title: "Escape" },
	{ label: "Tab", data: "\t", title: "Tab" },
	{ label: "↑", data: "\x1b[A", title: "Arrow up" },
	{ label: "↓", data: "\x1b[B", title: "Arrow down" },
	{ label: "←", data: "\x1b[D", title: "Arrow left" },
	{ label: "→", data: "\x1b[C", title: "Arrow right" },
	{ label: "⌃C", data: "\x03", title: "Ctrl+C" },
	{ label: "⌃D", data: "\x04", title: "Ctrl+D" },
	{ label: "⌃L", data: "\x0c", title: "Ctrl+L" },
	{ label: "⌃Z", data: "\x1a", title: "Ctrl+Z" },
];

export const TERMINAL_STATUS_DOT: Record<TerminalStatus, string> = {
	idle: "bg-[var(--inno-border-strong)]",
	connecting: "bg-[var(--inno-warning)] animate-pulse",
	connected: "bg-[var(--inno-success)]",
	running: "bg-[var(--inno-accent)] animate-pulse",
	disconnected: "bg-[var(--inno-border-strong)]",
	error: "bg-[var(--inno-danger)]",
};

function TerminalCwdChip({ cwd }: { cwd: string }) {
	const { t } = useTranslation();
	const [copied, setCopied] = useState(false);
	const timerRef = useRef<number | null>(null);

	useEffect(() => () => {
		if (timerRef.current !== null) window.clearTimeout(timerRef.current);
	}, []);

	const copy = useCallback(() => {
		if (typeof navigator === "undefined" || !navigator.clipboard) return;
		void navigator.clipboard.writeText(cwd).then(() => {
			setCopied(true);
			if (timerRef.current !== null) window.clearTimeout(timerRef.current);
			timerRef.current = window.setTimeout(() => {
				setCopied(false);
				timerRef.current = null;
			}, 1400);
		}).catch(() => { /* ignore clipboard failure */ });
	}, [cwd]);

	return (
		<Tooltip label={copied ? t("terminal.copiedPath") : `${cwd} · ${t("terminal.copyPath")}`}>
			<button
				type="button"
				className="inno-terminal-cwd group/cwd inline-flex items-center gap-[5px] flex-[0_1_auto] min-w-0 max-w-full px-1.5 py-0.5 -ml-1.5 rounded-[5px] border-0 bg-transparent text-inno-text-subtle font-[ui-monospace,'SF_Mono',Menlo,Monaco,Consolas,monospace] text-inno-micro cursor-pointer transition-[background-color,color] duration-[var(--inno-dur-fast)] ease-inno-out hover:bg-[var(--inno-terminal-tab-hover-bg)] hover:text-inno-text"
				onClick={copy}
			>
				<Folder size={12} className="shrink-0 opacity-70" />
				<span className="truncate">{formatCompactCwd(cwd)}</span>
				{copied ? (
					<Check size={11} className="shrink-0 text-[var(--inno-success)]" />
				) : (
					<Copy size={11} className="inno-terminal-cwd-copy shrink-0 opacity-0 transition-opacity duration-[var(--inno-dur-fast)] ease-inno-out group-hover/cwd:opacity-70" />
				)}
			</button>
		</Tooltip>
	);
}

function TerminalStatusFooter({
	tab,
	statusLabel,
}: {
	tab: TerminalTabSnapshot | null;
	statusLabel: string;
}) {
	if (!tab || (!tab.cwd && !tab.error)) return null;
	return (
		<div className="inno-terminal-footer flex items-center gap-2.5 h-[26px] min-h-[26px] px-3 bg-[var(--inno-terminal-bg)] border-t border-[var(--inno-terminal-divider)] text-inno-micro text-inno-text-subtle select-none">
			{tab.cwd ? <TerminalCwdChip cwd={tab.cwd} /> : <span />}
			<div className="ml-auto flex shrink-0 items-center gap-2">
				{tab.error ? (
					<span className="truncate text-[length:var(--inno-font-size-micro)] text-[var(--inno-danger)]">{tab.error}</span>
				) : (
					<span className="text-[length:var(--inno-font-size-micro)] text-[var(--inno-text-subtle)]">{statusLabel}</span>
				)}
			</div>
		</div>
	);
}

function TouchKeyBar({ tabId }: { tabId: string }) {
	const { t } = useTranslation();
	return (
		<div className="inno-terminal-keybar hidden items-center gap-1.5 overflow-x-auto pb-1.5 [@media(pointer:coarse)]:flex" role="toolbar" aria-label={t("terminal.title")}>
			{TOUCH_KEY_BAR.map((key) => (
				<Tooltip key={key.label} label={key.title}>
					<button
						type="button"
						className="inno-terminal-key h-8 min-w-9 flex-none touch-manipulation rounded-md border border-inno-border bg-inno-surface px-2 font-[inherit] text-inno-caption text-inno-text-muted active:bg-inno-surface-muted active:text-inno-text"
						onClick={() => useTerminalStore.getState().input(key.data, tabId)}
					>
						{key.label}
					</button>
				</Tooltip>
			))}
		</div>
	);
}

/** Restore the right workspace surface after the last docked terminal tab leaves. */
function fallbackWorkspaceAfterTerminalLeaves(sessionId: string | null): void {
	reconcileWorkspaceAfterTabRemoved(sessionId);
}

/**
 * Bottom drawer hosting undocked terminal tabs. Supports multi-tab switching,
 * vertical drag-resize, docking individual tabs into the right workspace, and
 * A1 light/dark fusion styling.
 */
export function TerminalDrawer() {
	const { t } = useTranslation();
	const STATUS_LABEL: Record<TerminalStatus, string> = {
		idle: t("terminal.status.idle"),
		connecting: t("terminal.status.connecting"),
		connected: t("terminal.status.connected"),
		running: t("terminal.status.running"),
		disconnected: t("terminal.status.disconnected"),
		error: t("terminal.status.error"),
	};
	const term = useTerminalStore(
		useShallow((s) => ({
			isOpen: s.drawerOpen,
			tabs: s.drawerTabs,
			totalTabCount: s.tabs.length,
			activeTab: s.activeDrawerTab,
		})),
	);
	const currentSessionId = useSessionsStore((s) => s.currentSessionId);
	const sess = { currentSessionId };
	const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
	const ws = { activeWorkspaceId };

	const [showHistory, setShowHistory] = useState(false);
	const [drawerHeight, setDrawerHeight] = useState<number>(readSavedDrawerHeight);
	const [isExpanded, setIsExpanded] = useState(false);
	const [dragging, setDragging] = useState(false);
	const savedHeightBeforeExpandRef = useRef<number>(DEFAULT_DRAWER_HEIGHT);
	const bodyRef = useRef<HTMLDivElement>(null);
	const dragCleanupRef = useRef<(() => void) | null>(null);

	useEffect(() => () => {
		dragCleanupRef.current?.();
		dragCleanupRef.current = null;
		document.body.classList.remove("terminal-resizing");
	}, []);

	const activeTab: TerminalTabSnapshot | null = term.activeTab;

	const clampHeight = useCallback((next: number) => {
		const max = typeof window !== "undefined"
			? Math.max(MIN_DRAWER_HEIGHT + 80, Math.round(window.innerHeight * MAX_DRAWER_HEIGHT_RATIO))
			: 560;
		return Math.min(max, Math.max(MIN_DRAWER_HEIGHT, Math.round(next)));
	}, []);

	const onResizePointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
		if (event.button !== 0) return;
		event.preventDefault();
		dragCleanupRef.current?.();
		const startY = event.clientY;
		const startHeight = drawerHeight;
		let latestHeight = startHeight;
		let rafId = 0;
		setDragging(true);
		setIsExpanded(false);
		document.body.classList.add("terminal-resizing");

		// Drive transient drawer height directly on the DOM element via rAF
		// instead of calling setDrawerHeight on every raw pointermove event;
		// commit React state and localStorage once on pointerup.
		const applyHeight = () => {
			rafId = 0;
			if (bodyRef.current) bodyRef.current.style.height = `${latestHeight}px`;
		};
		const onMove = (moveEvent: PointerEvent) => {
			latestHeight = clampHeight(startHeight + (startY - moveEvent.clientY));
			if (rafId === 0) rafId = window.requestAnimationFrame(applyHeight);
		};
		const cleanup = () => {
			if (rafId !== 0) {
				window.cancelAnimationFrame(rafId);
				rafId = 0;
			}
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("pointercancel", onCancel);
			document.body.classList.remove("terminal-resizing");
			dragCleanupRef.current = null;
		};
		const onUp = (upEvent: PointerEvent) => {
			const finalHeight = clampHeight(startHeight + (startY - upEvent.clientY));
			cleanup();
			setDragging(false);
			setDrawerHeight(finalHeight);
			saveDrawerHeight(finalHeight);
		};
		// A cancelled pointer gesture (e.g. OS takeover or touch interrupt) must restore
		// the pre-drag height instead of persisting an arbitrary interrupted coordinate.
		const onCancel = () => {
			cleanup();
			setDragging(false);
			if (bodyRef.current) bodyRef.current.style.height = `${startHeight}px`;
		};
		dragCleanupRef.current = cleanup;
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
		window.addEventListener("pointercancel", onCancel);
	}, [clampHeight, drawerHeight]);

	const toggleExpandHeight = useCallback(() => {
		if (isExpanded) {
			setDrawerHeight(savedHeightBeforeExpandRef.current);
			setIsExpanded(false);
			return;
		}
		savedHeightBeforeExpandRef.current = drawerHeight;
		const target = typeof window !== "undefined" ? clampHeight(window.innerHeight * 0.52) : 420;
		setDrawerHeight(target);
		setIsExpanded(true);
	}, [clampHeight, drawerHeight, isExpanded]);

	const closeDrawer = useCallback(() => {
		useTerminalStore.getState().setOpen(false);
	}, []);

	const createDrawerTab = useCallback(() => {
		setShowHistory(false);
		useTerminalStore.getState().createTab("drawer");
	}, []);

	const dockActiveTab = useCallback(() => {
		if (!activeTab) return;
		const tabId = activeTab.id;
		setShowHistory(false);
		void (async () => {
			if (useAppStore.getState().workspaceMode === "collapsed") {
				const requestedWidth = Math.max(useAppStore.getState().workspaceWidth, WORKSPACE_MIN_WIDTH);
				const result = await ensureWindowForPanel("right", requestedWidth, "half");
				if (result === "busy") return;
				if (useAppStore.getState().workspaceWidth < requestedWidth) useAppStore.getState().setWorkspaceWidth(requestedWidth, undefined, "none");
				useTerminalStore.getState().dockTab(tabId);
				useWorkspaceStore.getState().setActiveSurface("terminal");
				useAppStore.getState().setWorkspaceMode("half");
				if (useAppStore.getState().workspaceMode === "collapsed" && useSettingsStore.getState().settings?.ui?.narrowWindowPanelMode === "direct") {
					useAppStore.getState().setWorkspaceMode("full");
				}
				return;
			}
			useTerminalStore.getState().dockTab(tabId);
			useWorkspaceStore.getState().setActiveSurface("terminal");
		})();
	}, [activeTab]);

	const effectiveSessionId = sess.currentSessionId || `workspace:${ws.activeWorkspaceId ?? "temp"}`;

	const restartActive = useCallback(async () => {
		if (!activeTab) return;
		await useTerminalStore.getState().restartTab(activeTab.id, effectiveSessionId, ws.activeWorkspaceId ?? undefined);
	}, [activeTab, effectiveSessionId, ws.activeWorkspaceId]);

	const clearActive = useCallback(() => {
		if (!activeTab) return;
		useTerminalStore.getState().clearTab(activeTab.id);
	}, [activeTab]);

	return (
		<Collapsible
			open={term.isOpen}
			duration="modal"
			className="shrink-0"
			innerClassName="inno-terminal-shell relative flex flex-col min-h-0 bg-[var(--inno-terminal-bg)] text-inno-text"
		>
			<div
				className="inno-terminal-resize-handle absolute inset-x-0 -top-[3px] h-[7px] cursor-row-resize z-[5] touch-none after:content-[''] after:absolute after:inset-x-0 after:top-[3px] after:h-px after:bg-inno-border after:transition-[background-color,height] after:duration-[var(--inno-dur-fast)] after:ease-inno-out hover:after:h-[2px] hover:after:[background:linear-gradient(90deg,transparent_0%,var(--inno-accent)_18%,var(--inno-accent)_82%,transparent_100%)] data-[dragging=true]:after:h-[2px] data-[dragging=true]:after:[background:linear-gradient(90deg,transparent_0%,var(--inno-accent)_18%,var(--inno-accent)_82%,transparent_100%)]"
				role="separator"
				tabIndex={0}
				aria-orientation="horizontal"
				aria-label={t("terminal.resize")}
				aria-valuemin={MIN_DRAWER_HEIGHT}
				aria-valuemax={clampHeight(typeof window !== "undefined" ? window.innerHeight * MAX_DRAWER_HEIGHT_RATIO : 560)}
				aria-valuenow={drawerHeight}
				data-dragging={dragging ? "true" : undefined}
				onPointerDown={onResizePointerDown}
				onDoubleClick={toggleExpandHeight}
				onKeyDown={(e) => {
					const step = e.shiftKey ? 48 : 16;
					let next: number | null = null;
					if (e.key === "ArrowUp") next = clampHeight(drawerHeight + step);
					else if (e.key === "ArrowDown") next = clampHeight(drawerHeight - step);
					if (next === null) return;
					e.preventDefault();
					setIsExpanded(false);
					setDrawerHeight(next);
					saveDrawerHeight(next);
				}}
			/>
			<div className="inno-terminal-header flex items-center gap-2 h-9 min-h-[36px] pl-3 pr-2.5 bg-[var(--inno-terminal-header-bg)] border-b border-[var(--inno-terminal-divider)] text-[length:var(--inno-font-size-body-xs)] text-inno-text-muted select-none">
				{showHistory ? (
					<>
						<IconButton
							size="xs"
							aria-label={t("terminal.backToTerminal")}
							title={t("terminal.backToTerminal")}
							onClick={() => setShowHistory(false)}
						>
							<ArrowLeft size={14} />
						</IconButton>
						<span className="font-medium text-[var(--inno-text)]">{t("terminal.runs.title")}</span>
					</>
				) : (
					<>
						<div className="inno-terminal-tabs flex items-center gap-0.5 min-w-0 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="tablist" aria-label={t("terminal.title")}>
							{term.tabs.map((tab) => {
								const isActive = tab.id === activeTab?.id;
								const label = formatTerminalTabTitle(tab, term.totalTabCount, t);
								return (
									<div
										key={tab.id}
										role="tab"
										tabIndex={isActive ? 0 : -1}
										aria-selected={isActive}
										className={`inno-terminal-tab group/tab inline-flex items-center gap-1.5 shrink-0 h-[26px] max-w-[156px] pl-[9px] pr-1.5 rounded-[6px] border text-[length:var(--inno-font-size-body-xs)] font-medium whitespace-nowrap cursor-pointer transition-[background-color,color,border-color,box-shadow] duration-[var(--inno-dur-fast)] ease-inno-out ${
											isActive
												? "is-active bg-[var(--inno-terminal-tab-active-bg)] border-inno-border-strong text-inno-text shadow-[0_1px_2px_rgba(15,23,42,0.06)]"
												: "border-transparent bg-transparent text-inno-text-subtle hover:bg-[var(--inno-terminal-tab-hover-bg)] hover:text-inno-text"
										}`}
										onClick={() => useTerminalStore.getState().selectTab(tab.id)}
										onKeyDown={(e) => {
											if (e.key === "Enter" || e.key === " ") {
												e.preventDefault();
												useTerminalStore.getState().selectTab(tab.id);
												return;
											}
											const idx = term.tabs.findIndex((candidate) => candidate.id === tab.id);
											if (idx < 0 || term.tabs.length <= 1) return;
											let targetIdx: number | null = null;
											if (e.key === "ArrowRight") targetIdx = (idx + 1) % term.tabs.length;
											else if (e.key === "ArrowLeft") targetIdx = (idx - 1 + term.tabs.length) % term.tabs.length;
											else if (e.key === "Home") targetIdx = 0;
											else if (e.key === "End") targetIdx = term.tabs.length - 1;
											if (targetIdx === null) return;
											e.preventDefault();
											const targetTab = term.tabs[targetIdx];
											useTerminalStore.getState().selectTab(targetTab.id);
											const tabNodes = e.currentTarget.parentElement?.querySelectorAll<HTMLElement>('[role="tab"]');
											tabNodes?.[targetIdx]?.focus();
										}}
									>
										<Tooltip label={STATUS_LABEL[tab.status]}>
											<span
												className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${TERMINAL_STATUS_DOT[tab.status]}`}
												aria-label={STATUS_LABEL[tab.status]}
											/>
										</Tooltip>
										<span className="truncate">{label}</span>
										<button
											type="button"
											className={`inno-terminal-tab-close inline-flex items-center justify-center w-4 h-4 rounded-[4px] text-inno-text-subtle transition-[opacity,background-color,color] duration-[var(--inno-dur-fast)] ease-inno-out hover:opacity-100! hover:bg-[var(--inno-terminal-tab-hover-bg)] hover:text-inno-text ${isActive ? "opacity-75" : "opacity-0 group-hover/tab:opacity-75"}`}
											aria-label={t("terminal.closeTab", { name: label })}
											onClick={(e) => {
												e.stopPropagation();
												void useTerminalStore.getState().closeTab(tab.id);
											}}
										>
											<X size={11} />
										</button>
									</div>
								);
							})}
						</div>
						<IconButton
							size="xs"
							aria-label={t("terminal.newTab")}
							title={t("terminal.newTab")}
							onClick={createDrawerTab}
						>
							<Plus size={14} />
						</IconButton>
					</>
				)}

				<div className="ml-auto flex shrink-0 items-center gap-0.5">
					{activeTab && !showHistory ? (
						<>
							<IconButton
								size="xs"
								aria-label={t("terminal.clear")}
								title={t("terminal.clear")}
								onClick={clearActive}
							>
								<Trash2 size={14} />
							</IconButton>
							<IconButton
								size="xs"
								aria-label={t("terminal.history")}
								aria-pressed={showHistory}
								title={t("terminal.history")}
								onClick={() => setShowHistory(true)}
							>
								<History size={14} />
							</IconButton>
							<IconButton
								size="xs"
								aria-label={t("terminal.restart")}
								title={t("terminal.restart")}
								onClick={() => void restartActive()}
							>
								<RotateCcw size={14} />
							</IconButton>
							<IconButton
								size="xs"
								aria-label={t("terminal.dockToWorkspace")}
								title={t("terminal.dockToWorkspace")}
								onClick={dockActiveTab}
							>
								<PanelRight size={14} />
							</IconButton>
						</>
					) : null}
					<IconButton
						size="xs"
						aria-label={isExpanded ? t("terminal.restoreHeight") : t("terminal.expandHeight")}
						title={isExpanded ? t("terminal.restoreHeight") : t("terminal.expandHeight")}
						onClick={toggleExpandHeight}
					>
						{isExpanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
					</IconButton>
					<IconButton
						size="xs"
						aria-label={t("terminal.collapse")}
						title={t("terminal.collapse")}
						onClick={closeDrawer}
					>
						<X size={14} />
					</IconButton>
				</div>
			</div>

			<div
				ref={bodyRef}
				className="flex min-h-0 flex-col max-md:h-[38dvh]"
				style={{ height: `${drawerHeight}px` }}
			>
				{showHistory && sess.currentSessionId ? (
					<div className="min-h-0 flex-1">
						<RunsPanel sessionId={sess.currentSessionId} onClose={() => setShowHistory(false)} embedded />
					</div>
				) : activeTab ? (
					<div className="flex min-h-0 flex-1 flex-col">
						<TouchKeyBar tabId={activeTab.id} />
						<PanelErrorBoundary resetKey={`${activeTab.id}:${effectiveSessionId}`}>
							<Suspense fallback={<div className="flex-1 bg-[var(--inno-terminal-bg)]" aria-busy="true" />}>
								<TerminalView
									key={`${activeTab.id}:${effectiveSessionId}:${ws.activeWorkspaceId ?? "default"}`}
									tabId={activeTab.id}
									innoSessionId={effectiveSessionId}
									workspaceId={ws.activeWorkspaceId ?? undefined}
								/>
							</Suspense>
						</PanelErrorBoundary>
						<TerminalStatusFooter tab={activeTab} statusLabel={STATUS_LABEL[activeTab.status]} />
					</div>
				) : null}
			</div>
		</Collapsible>
	);
}

/**
 * Docked terminal view rendered inside the right workspace tab pane, mirroring
 * BtwDockedPanel. Shares the same A1 surface and toolbar controls.
 */
export function TerminalDockedPanel() {
	const { t } = useTranslation();
	const STATUS_LABEL: Record<TerminalStatus, string> = {
		idle: t("terminal.status.idle"),
		connecting: t("terminal.status.connecting"),
		connected: t("terminal.status.connected"),
		running: t("terminal.status.running"),
		disconnected: t("terminal.status.disconnected"),
		error: t("terminal.status.error"),
	};
	const terminalState = useTerminalStore(
		useShallow((s) => ({
			activeTab: s.activeDockedTab,
			totalTabCount: s.tabs.length,
		})),
	);
	const activeTab = terminalState.activeTab;
	const currentSessionId = useSessionsStore((s) => s.currentSessionId);
	const sess = { currentSessionId };
	const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
	const ws = { activeWorkspaceId };

	const [showHistory, setShowHistory] = useState(false);

	const createDockedTab = useCallback(() => {
		setShowHistory(false);
		useTerminalStore.getState().createTab("docked");
		useWorkspaceStore.getState().setActiveSurface("terminal");
	}, []);

	const undockActiveTab = useCallback(() => {
		if (!activeTab) return;
		setShowHistory(false);
		useTerminalStore.getState().undockTab(activeTab.id);
		fallbackWorkspaceAfterTerminalLeaves(sess.currentSessionId);
	}, [activeTab, sess.currentSessionId]);

	const effectiveSessionId = sess.currentSessionId || `workspace:${ws.activeWorkspaceId ?? "temp"}`;

	const restartActive = useCallback(async () => {
		if (!activeTab) return;
		await useTerminalStore.getState().restartTab(activeTab.id, effectiveSessionId, ws.activeWorkspaceId ?? undefined);
	}, [activeTab, effectiveSessionId, ws.activeWorkspaceId]);

	const clearActive = useCallback(() => {
		if (!activeTab) return;
		useTerminalStore.getState().clearTab(activeTab.id);
	}, [activeTab]);

	return (
		<div className="inno-terminal-shell flex flex-col min-h-0 bg-[var(--inno-terminal-bg)] text-inno-text h-full w-full">
			<div className="inno-terminal-header flex items-center gap-2 h-9 min-h-[36px] pl-3 pr-2.5 bg-[var(--inno-terminal-header-bg)] border-b border-[var(--inno-terminal-divider)] text-[length:var(--inno-font-size-body-xs)] text-inno-text-muted select-none">
				{showHistory ? (
					<>
						<IconButton
							size="xs"
							aria-label={t("terminal.backToTerminal")}
							title={t("terminal.backToTerminal")}
							onClick={() => setShowHistory(false)}
						>
							<ArrowLeft size={14} />
						</IconButton>
						<span className="font-medium text-[var(--inno-text)]">{t("terminal.runs.title")}</span>
					</>
				) : (
					<>
						{activeTab ? (
							<Tooltip label={STATUS_LABEL[activeTab.status]}>
								<span
									className={`inline-block h-2 w-2 shrink-0 rounded-full ${TERMINAL_STATUS_DOT[activeTab.status]}`}
									aria-label={STATUS_LABEL[activeTab.status]}
								/>
							</Tooltip>
						) : null}
						<span className="font-medium text-[var(--inno-text)]">
							{activeTab ? formatTerminalTabTitle(activeTab, terminalState.totalTabCount, t) : t("terminal.title")}
						</span>
					</>
				)}

				<div className="ml-auto flex shrink-0 items-center gap-0.5">
					<IconButton
						size="xs"
						aria-label={t("terminal.newTab")}
						title={t("terminal.newTab")}
						onClick={createDockedTab}
					>
						<Plus size={14} />
					</IconButton>
					{activeTab && !showHistory ? (
						<>
							<IconButton
								size="xs"
								aria-label={t("terminal.clear")}
								title={t("terminal.clear")}
								onClick={clearActive}
							>
								<Trash2 size={14} />
							</IconButton>
							<IconButton
								size="xs"
								aria-label={t("terminal.history")}
								aria-pressed={showHistory}
								title={t("terminal.history")}
								onClick={() => setShowHistory(true)}
							>
								<History size={14} />
							</IconButton>
							<IconButton
								size="xs"
								aria-label={t("terminal.restart")}
								title={t("terminal.restart")}
								onClick={() => void restartActive()}
							>
								<RotateCcw size={14} />
							</IconButton>
							<IconButton
								size="xs"
								aria-label={t("terminal.moveToDrawer")}
								title={t("terminal.moveToDrawer")}
								onClick={undockActiveTab}
							>
								<PanelBottom size={14} />
							</IconButton>
						</>
					) : null}
				</div>
			</div>

			{showHistory && sess.currentSessionId ? (
				<div className="min-h-0 flex-1">
					<RunsPanel sessionId={sess.currentSessionId} onClose={() => setShowHistory(false)} embedded />
				</div>
			) : activeTab ? (
				<div className="flex min-h-0 flex-1 flex-col">
					<TouchKeyBar tabId={activeTab.id} />
					<Suspense fallback={<div className="flex-1 bg-[var(--inno-terminal-bg)]" aria-busy="true" />}>
						<TerminalView
							key={`${activeTab.id}:${effectiveSessionId}:${ws.activeWorkspaceId ?? "default"}`}
							tabId={activeTab.id}
							innoSessionId={effectiveSessionId}
							workspaceId={ws.activeWorkspaceId ?? undefined}
						/>
					</Suspense>
					<TerminalStatusFooter tab={activeTab} statusLabel={STATUS_LABEL[activeTab.status]} />
				</div>
			) : null}
		</div>
	);
}
