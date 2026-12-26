import { EventEmitter } from "./event-emitter.js";
import { useSettingsStore } from "./settings-store.js";
import { askBtwStream, bringBackBtw, getBtwState, saveBtwState, type BtwAskOptions, type BtwStreamEvent } from "../api/btw.js";
import { diffModelConfigs, resolveEffectiveModelConfig } from "../utils/model-switch.js";
import type {
	BtwExchange,
	BtwSessionState,
	BtwStateResponse,
	BtwTabState,
	BtwThreadTurn,
	BtwWindowGeometry,
} from "../types/btw.js";
import type { InnoThinkingLevel } from "../types/settings.js";
import { BTW_DEFAULT_HEIGHT, BTW_DEFAULT_WIDTH } from "../utils/btw-window.js";

export const GLOBAL_BTW_SESSION_ID = "__global__";

export function resolveBtwSessionId(sessionId: string | null | undefined, isWelcomeView = false): string {
	return sessionId && !isWelcomeView ? sessionId : GLOBAL_BTW_SESSION_ID;
}

interface BtwStoreEvents {
	change: void;
}

const INTERRUPTED_ERROR = "回答在应用关闭时中断，请重试";
const STOPPED_ERROR = "已停止生成";
const BTW_STREAM_EMIT_MS = 40;
const BTW_SCROLL_PERSIST_MS = 1200;
const EMPTY_SESSION: BtwSessionState = { nextTabNumber: 1, activeTabId: null, tabs: [] };
let nextId = 1;

function createId(prefix: string): string {
	try {
		if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
			return `${prefix}-${crypto.randomUUID()}`;
		}
	} catch {
		// Fall back for older webviews and test environments without crypto.randomUUID.
	}
	return `${prefix}-${Date.now()}-${nextId++}`;
}

function defaultWindowGeometry(): BtwWindowGeometry {
	return { x: 0, y: 0, width: BTW_DEFAULT_WIDTH, height: BTW_DEFAULT_HEIGHT };
}

function cloneExchange(exchange: BtwExchange): BtwExchange {
	return {
		...exchange,
		...(exchange.modelConfig ? { modelConfig: { ...exchange.modelConfig } } : {}),
		...(exchange.modelSwitch ? { modelSwitch: { ...exchange.modelSwitch } } : {}),
	};
}

function cloneTab(tab: BtwTabState): BtwTabState {
	return { ...tab, exchanges: tab.exchanges.map(cloneExchange) };
}

function cloneSession(session: BtwSessionState): BtwSessionState {
	return { ...session, tabs: session.tabs.map(cloneTab) };
}

function compactTabNumbers(tabs: BtwTabState[]): BtwTabState[] {
	// Keep surviving tabs sequentially numbered 1..N so closing earlier tabs
	// does not leave inflated numbers like "随便问问 5" on a lone tab.
	return tabs.map((tab, index) => {
		const number = index + 1;
		return tab.number === number ? tab : { ...tab, number };
	});
}

function normalizeSession(raw: BtwSessionState | undefined): BtwSessionState {
	if (!raw || !Array.isArray(raw.tabs)) return cloneSession(EMPTY_SESSION);
	const tabs = compactTabNumbers(
		raw.tabs
			.filter((tab) => Boolean(tab) && typeof tab.id === "string" && tab.id.length > 0)
			.map((tab) => ({
				...cloneTab(tab),
				number: Math.max(1, Math.floor(Number(tab.number) || 1)),
				draft: typeof tab.draft === "string" ? tab.draft : "",
				scrollTop: Math.max(0, Number.isFinite(tab.scrollTop) ? tab.scrollTop : 0),
				exchanges: tab.exchanges
					.filter((exchange) => Boolean(exchange) && typeof exchange.id === "string")
					.map((exchange) => exchange.status === "pending"
						? { ...cloneExchange(exchange), status: "error" as const, error: INTERRUPTED_ERROR }
						: cloneExchange(exchange)),
			})),
	);
	const activeTabId = tabs.some((tab) => tab.id === raw.activeTabId) ? raw.activeTabId : (tabs[0]?.id ?? null);
	return {
		nextTabNumber: tabs.length + 1,
		activeTabId,
		tabs,
	};
}

function asThread(tab: BtwTabState): BtwThreadTurn[] {
	return tab.exchanges
		.filter((exchange) => exchange.status === "done")
		.map((exchange) => ({ question: exchange.question, answer: exchange.answer }));
}

export class BtwStoreImpl extends EventEmitter<BtwStoreEvents> {
	private sessions = new Map<string, BtwSessionState>();
	private hydratedSessions = new Set<string>();
	private hydrationRequests = new Map<string, Promise<void>>();
	private hydrationFailures = new Map<string, string>();
	private persistTimers = new Map<string, ReturnType<typeof setTimeout>>();
	private persistQueue: Promise<void> = Promise.resolve();
	private requestControllers = new Map<string, AbortController>();
	private userStoppedExchanges = new Set<string>();
	private bootInitialized = false;
	private streamEmitTimer: ReturnType<typeof setTimeout> | null = null;
	private lastStreamEmitAt = -BTW_STREAM_EMIT_MS;

	panelOpen = false;
	minimized = false;
	docked = false;
	/** At most one btw tab floats at a time; popping another tab out returns the previous one to the right workspace tabs. */
	floatingTabId: string | null = null;
	windowGeometry = defaultWindowGeometry();
	windowInitialized = false;
	activeSessionId: string | null = null;

	/** True when the floating draggable btw window should be visible. */
	get isVisible(): boolean {
		const targetId = this.floatingTabId ?? (!this.docked ? this.activeTabFor(this.activeSessionId)?.id ?? null : null);
		return Boolean(targetId && this.panelOpen && !this.minimized && this.tabFor(this.activeSessionId, targetId));
	}

	floatingTabFor(sessionId: string | null | undefined): BtwTabState | null {
		if (!sessionId) return null;
		if (this.floatingTabId) return this.tabFor(sessionId, this.floatingTabId);
		return !this.docked ? this.activeTabFor(sessionId) : null;
	}

	dockedTabsFor(sessionId: string | null | undefined): BtwTabState[] {
		const tabs = this.tabsFor(sessionId);
		if (!this.docked && !this.floatingTabId) return [];
		const floatingId = this.floatingTabId;
		return floatingId ? tabs.filter((tab) => tab.id !== floatingId) : tabs;
	}

	get draft(): string {
		const tab = this.activeTabFor(this.activeSessionId);
		return tab?.draft ?? "";
	}

	sessionFor(sessionId: string | null | undefined): BtwSessionState {
		if (!sessionId) return EMPTY_SESSION;
		return this.sessions.get(sessionId) ?? EMPTY_SESSION;
	}

	tabsFor(sessionId: string | null | undefined): BtwTabState[] {
		return this.sessionFor(sessionId).tabs;
	}

	activeTabFor(sessionId: string | null | undefined): BtwTabState | null {
		const session = this.sessionFor(sessionId);
		return session.tabs.find((tab) => tab.id === session.activeTabId) ?? null;
	}

	tabFor(sessionId: string | null | undefined, tabId: string | null | undefined): BtwTabState | null {
		if (!sessionId || !tabId) return null;
		return this.sessionFor(sessionId).tabs.find((tab) => tab.id === tabId) ?? null;
	}

	/** Non-null when the initial state fetch failed for this session. A failed
	 *  load must never be treated as "no history": the panel shows a recovery
	 *  card instead of tabs, and persistence stays blocked until a retry
	 *  succeeds, so a transient network error cannot overwrite the persisted
	 *  tabs/drafts/exchanges with a fresh empty state. */
	hydrationErrorFor(sessionId: string | null | undefined): string | null {
		if (!sessionId) return null;
		return this.hydrationFailures.get(sessionId) ?? null;
	}

	/** Backwards-compatible view of the active tab's exchange list. */
	threadFor(sessionId: string | null | undefined): BtwExchange[] {
		return this.activeTabFor(sessionId)?.exchanges ?? [];
	}

	async setMainSession(sessionId: string | null): Promise<void> {
		if (!sessionId) return;
		this.activeSessionId = sessionId;
		await this.hydrateSession(sessionId);
		if (this.activeSessionId !== sessionId) return;
		this.emit("change", undefined);
	}

	async hydrateSession(sessionId: string): Promise<void> {
		if (!sessionId || this.hydratedSessions.has(sessionId)) return;
		const existing = this.hydrationRequests.get(sessionId);
		if (existing) return existing;

		const request = (async () => {
			if (!this.bootInitialized) {
				this.bootInitialized = true;
				// Persisted tabs are restored silently; the learner explicitly restores
				// the window with the main composer button.
				this.panelOpen = false;
				this.minimized = true;
			}
			try {
				const remote = await getBtwState(sessionId);
				this.sessions.set(sessionId, normalizeSession(remote.session));
				if (remote.windowInitialized && !this.windowInitialized) {
					this.windowGeometry = { ...remote.window };
					this.windowInitialized = true;
				}
				if (typeof remote.docked === "boolean") {
					this.docked = remote.docked;
				}
				this.hydrationFailures.delete(sessionId);
				this.hydratedSessions.add(sessionId);
			} catch (err) {
				// A failed GET says nothing about whether the server holds history.
				// Record the failure and leave the session unloaded (retryable via
				// hydrateSession/openOrRestore) instead of fabricating an empty
				// state that a later full-session PUT would persist over the real
				// tabs, drafts and exchanges.
				this.hydrationFailures.set(sessionId, err instanceof Error ? err.message : "Failed to load");
			}
			this.hydrationRequests.delete(sessionId);
			this.emit("change", undefined);
		})().catch((err) => {
			this.hydrationRequests.delete(sessionId);
			throw err;
		});
		this.hydrationRequests.set(sessionId, request);
		return request;
	}

	async openOrRestore(sessionId: string | null): Promise<void> {
		if (!sessionId) return;
		this.activeSessionId = sessionId;
		await this.hydrateSession(sessionId);
		if (this.activeSessionId !== sessionId) return;
		if (this.hydrationFailures.has(sessionId)) {
			// Surface the recovery card (the panel opens without any tab) and wait
			// for an explicit retry — creating a fresh tab here would eventually
			// overwrite the persisted history we failed to load.
			this.panelOpen = true;
			this.minimized = false;
			this.emit("change", undefined);
			return;
		}
		if (this.tabsFor(sessionId).length === 0) this.createTab(sessionId);
		const active = this.activeTabFor(sessionId);
		if (!this.docked && active) this.floatingTabId = active.id;
		this.panelOpen = true;
		this.minimized = false;
		this.emit("change", undefined);
		this.schedulePersist(sessionId, 0);
	}

	/** Open "随便问问" as a floating window (used when the right workspace is collapsed). */
	async openFloating(sessionId: string | null): Promise<void> {
		if (!sessionId) return;
		this.activeSessionId = sessionId;
		await this.hydrateSession(sessionId);
		if (this.activeSessionId !== sessionId) return;
		if (this.hydrationFailures.has(sessionId)) {
			this.docked = false;
			this.panelOpen = true;
			this.minimized = false;
			this.emit("change", undefined);
			return;
		}
		if (this.tabsFor(sessionId).length === 0) this.createTab(sessionId);
		const target = this.floatingTabFor(sessionId) ?? this.activeTabFor(sessionId) ?? this.tabsFor(sessionId)[0] ?? null;
		this.floatingTabId = target?.id ?? null;
		this.panelOpen = true;
		this.minimized = false;
		this.emit("change", undefined);
		this.schedulePersist(sessionId, 0);
	}

	/** Open "随便问问" inside the right workspace tab bar (used when the workspace is already open). */
	async openInWorkspace(sessionId: string | null): Promise<void> {
		if (!sessionId) return;
		this.activeSessionId = sessionId;
		await this.hydrateSession(sessionId);
		if (this.activeSessionId !== sessionId) return;
		if (this.hydrationFailures.has(sessionId)) {
			this.docked = true;
			this.floatingTabId = null;
			this.emit("change", undefined);
			return;
		}
		if (this.tabsFor(sessionId).length === 0) this.createTab(sessionId);
		this.docked = true;
		if (this.dockedTabsFor(sessionId).length === 0) {
			// If the only existing tab was floating, dock it into the workspace.
			this.floatingTabId = null;
		}
		this.emit("change", undefined);
		this.schedulePersist(sessionId, 0);
	}

	/** Retained for callers that used the old open/close toggle. */
	togglePanel(open?: boolean, sessionId?: string | null): void {
		if (open === false) {
			this.panelOpen = false;
			this.minimized = false;
			this.emit("change", undefined);
			return;
		}
		if (open === true || !this.isVisible) {
			void this.openOrRestore(sessionId ?? this.activeSessionId);
			return;
		}
		this.minimizePanel();
	}

	createTab(sessionId: string, options?: { scope?: "session" | "global"; investigate?: boolean }): string | null {
		if (!sessionId) return null;
		const current = cloneSession(this.sessionFor(sessionId));
		const existingTabs = compactTabNumbers(current.tabs);
		const tab: BtwTabState = {
			id: createId("btw-tab"),
			number: existingTabs.length + 1,
			draft: "",
			scrollTop: 0,
			exchanges: [],
			...(options?.scope ? { scope: options.scope } : {}),
			...(typeof options?.investigate === "boolean" ? { investigate: options.investigate } : {}),
		};
		current.tabs = [...existingTabs, tab];
		current.nextTabNumber = current.tabs.length + 1;
		current.activeTabId = tab.id;
		this.sessions.set(sessionId, current);
		this.activeSessionId = sessionId;
		this.panelOpen = true;
		this.minimized = false;
		this.emit("change", undefined);
		this.schedulePersist(sessionId, 0);
		return tab.id;
	}

	async openGlobalQuestion(
		sessionId: string,
		question: string,
		options?: { investigate?: boolean; activeWorkspaceId?: string | null },
	): Promise<string | null> {
		const targetSessionId = sessionId || GLOBAL_BTW_SESSION_ID;
		const trimmed = question.trim();
		if (!trimmed) return null;
		this.activeSessionId = targetSessionId;
		await this.hydrateSession(targetSessionId);
		if (this.hydrationFailures.has(targetSessionId)) {
			// Still allow starting a fresh local tab if hydration failed only on global key.
			if (targetSessionId !== GLOBAL_BTW_SESSION_ID) return null;
			this.hydrationFailures.delete(targetSessionId);
		}
		const tabId = this.createTab(targetSessionId, {
			scope: "global",
			investigate: options?.investigate ?? true,
		});
		if (!tabId) return null;
		this.docked = true;
		this.emit("change", undefined);
		this.schedulePersist(targetSessionId, 0);
		void this.ask(targetSessionId, tabId, trimmed, options?.activeWorkspaceId);
		return tabId;
	}

	setTabInvestigate(sessionId: string, tabId: string, investigate: boolean): void {
		this.updateTab(sessionId, tabId, (tab) => ({ ...tab, investigate }));
	}

	setTabModelOverride(sessionId: string, tabId: string, modelOverride: { provider: string; id: string } | null): void {
		this.updateTab(sessionId, tabId, (tab) => ({
			...tab,
			modelOverride,
			// Reset local thinking override when switching models so incompatible levels are not carried over.
			thinkingLevelOverride: null,
		}));
	}

	setTabThinkingLevelOverride(sessionId: string, tabId: string, thinkingLevelOverride: InnoThinkingLevel | null): void {
		this.updateTab(sessionId, tabId, (tab) => ({ ...tab, thinkingLevelOverride }));
	}

	selectTab(sessionId: string, tabId: string): void {
		const current = this.sessions.get(sessionId);
		if (!current || !current.tabs.some((tab) => tab.id === tabId)) return;
		if (current.activeTabId === tabId) return;
		this.sessions.set(sessionId, { ...current, activeTabId: tabId });
		this.activeSessionId = sessionId;
		this.emit("change", undefined);
		this.schedulePersist(sessionId);
	}

	setDraft(sessionId: string, tabId: string, text: string): void {
		this.updateTab(sessionId, tabId, (tab) => ({ ...tab, draft: text }));
	}

	setScrollTop(sessionId: string, tabId: string, scrollTop: number): void {
		const tab = this.tabFor(sessionId, tabId);
		if (!tab) return;
		const next = Math.max(0, Math.round(scrollTop));
		if (Math.abs(tab.scrollTop - next) < 1) return;
		// Mutate scrollTop in place instead of cloneTab() + immediate 180ms persist:
		// setScrollTop runs on every native scroll event and streaming auto-scroll,
		// and does not emit "change" to React subscribers.
		tab.scrollTop = next;
		const hasPending = tab.exchanges.some((exchange) => exchange.status === "pending");
		if (!hasPending) this.schedulePersist(sessionId, BTW_SCROLL_PERSIST_MS);
	}

	setWindowGeometry(geometry: BtwWindowGeometry): void {
		this.windowGeometry = { ...geometry };
		this.windowInitialized = true;
		this.emit("change", undefined);
		this.schedulePersist(this.activeSessionId);
	}

	minimizePanel(): void {
		this.panelOpen = true;
		this.minimized = true;
		this.emit("change", undefined);
		this.flushPersistence();
	}

	setDocked(docked: boolean, sessionId = this.activeSessionId): void {
		if (docked) {
			this.docked = true;
			this.floatingTabId = null;
		} else {
			const target = this.activeTabFor(sessionId) ?? this.tabsFor(sessionId)[0] ?? null;
			this.floatingTabId = target?.id ?? null;
			this.panelOpen = true;
			this.minimized = false;
			if (!this.docked && !target) this.docked = false;
		}
		this.emit("change", undefined);
		this.schedulePersist(sessionId, 0);
	}

	/** Pop a specific tab into the single floating window slot; any previously
	 *  floating tab automatically returns to the right workspace tab bar. */
	floatTab(tabId: string, sessionId = this.activeSessionId): void {
		if (!sessionId || !this.tabFor(sessionId, tabId)) return;
		const previousFloating = this.floatingTabId;
		this.docked = true;
		this.floatingTabId = tabId;
		this.panelOpen = true;
		this.minimized = false;
		const current = this.sessions.get(sessionId);
		if (current && current.activeTabId === tabId) {
			const fallbackDocked = (previousFloating && previousFloating !== tabId && this.tabFor(sessionId, previousFloating))
				? previousFloating
				: (current.tabs.find((tab) => tab.id !== tabId)?.id ?? current.activeTabId);
			this.sessions.set(sessionId, { ...current, activeTabId: fallbackDocked });
		}
		this.emit("change", undefined);
		this.schedulePersist(sessionId, 0);
	}

	/** Dock the currently floating tab back into the right workspace tab bar and activate it. */
	dockFloatingTab(sessionId = this.activeSessionId): string | null {
		const tabId = this.floatingTabId ?? this.activeTabFor(sessionId)?.id ?? null;
		this.docked = true;
		this.floatingTabId = null;
		if (sessionId && tabId) {
			const current = this.sessions.get(sessionId);
			if (current && current.tabs.some((tab) => tab.id === tabId)) {
				this.sessions.set(sessionId, { ...current, activeTabId: tabId });
			}
		}
		this.emit("change", undefined);
		this.schedulePersist(sessionId, 0);
		return tabId;
	}

	async ask(sessionId: string, tabIdOrQuestion: string, maybeQuestion?: string, activeWorkspaceId?: string | null): Promise<void> {
		const tabId = maybeQuestion ? tabIdOrQuestion : this.activeTabFor(sessionId)?.id ?? this.createTab(sessionId);
		if (!tabId) return;
		const question = maybeQuestion ?? tabIdOrQuestion;
		const trimmed = question.trim();
		const tab = this.tabFor(sessionId, tabId);
		if (!sessionId || !tab || !trimmed || tab.exchanges.some((exchange) => exchange.status === "pending")) return;

		const startedAt = new Date().toISOString();
		const previousModelConfig = tab.exchanges.at(-1)?.modelConfig;
		const currentModelConfig = resolveEffectiveModelConfig(useSettingsStore.getState().settings, {
			modelOverride: tab.modelOverride,
			thinkingLevelOverride: tab.thinkingLevelOverride,
		});
		const modelSwitch = diffModelConfigs(previousModelConfig, currentModelConfig);
		const exchange: BtwExchange = {
			id: createId("btw-exchange"),
			question: trimmed,
			answer: "",
			startedAt,
			status: "pending",
			...(currentModelConfig ? { modelConfig: currentModelConfig } : {}),
			...(modelSwitch ? { modelSwitch } : {}),
		};
		this.updateTab(sessionId, tabId, (current) => ({
			...current,
			draft: "",
			exchanges: [...current.exchanges, exchange],
		}));
		this.activeSessionId = sessionId;
		this.panelOpen = true;
		this.minimized = false;
		this.emit("change", undefined);

		const controller = new AbortController();
		this.requestControllers.set(exchange.id, controller);
		const hasAskOptions = Boolean(tab.investigate || tab.modelOverride || tab.thinkingLevelOverride || activeWorkspaceId !== undefined);
		const askOptions: BtwAskOptions | undefined = hasAskOptions
			? {
				investigate: tab.investigate === true,
				activeWorkspaceId,
				modelOverride: tab.modelOverride ?? undefined,
				thinkingLevelOverride: tab.thinkingLevelOverride ?? undefined,
			}
			: undefined;
		await this.runExchangeStream(sessionId, tabId, exchange.id, trimmed, asThread(tab), startedAt, controller, askOptions);
	}

	async retry(sessionId: string, tabIdOrExchangeId: string, maybeExchangeId?: string): Promise<void> {
		const tabId = maybeExchangeId ? tabIdOrExchangeId : this.activeTabFor(sessionId)?.id;
		const exchangeId = maybeExchangeId ?? tabIdOrExchangeId;
		if (!tabId) return;
		const exchange = this.exchangeFor(sessionId, tabId, exchangeId);
		if (!exchange || exchange.status !== "error") return;
		const tab = this.tabFor(sessionId, tabId);
		if (!tab) return;
		const startedAt = new Date().toISOString();
		this.updateExchange(sessionId, tabId, exchangeId, {
			status: "pending",
			answer: "",
			error: undefined,
			thinking: undefined,
			traceSteps: undefined,
			refs: undefined,
			startedAt,
			finishedAt: undefined,
		});
		const controller = new AbortController();
		this.requestControllers.set(exchangeId, controller);
		const hasRetryOptions = Boolean(tab.investigate || tab.modelOverride || tab.thinkingLevelOverride);
		const askOptions: BtwAskOptions | undefined = hasRetryOptions
			? {
				investigate: tab.investigate === true,
				modelOverride: tab.modelOverride ?? undefined,
				thinkingLevelOverride: tab.thinkingLevelOverride ?? undefined,
			}
			: undefined;
		const retryHistory = tab.exchanges
			.filter((item) => item.status === "done" && item.id !== exchangeId)
			.map((item) => ({ question: item.question, answer: item.answer }));
		await this.runExchangeStream(sessionId, tabId, exchangeId, exchange.question, retryHistory, startedAt, controller, askOptions);
	}

	/** Abort the currently streaming exchange in a tab, preserving any partial output. */
	stopGeneration(sessionId: string, tabId?: string | null): void {
		const resolvedTabId = tabId ?? this.activeTabFor(sessionId)?.id ?? null;
		if (!sessionId || !resolvedTabId) return;
		const tab = this.tabFor(sessionId, resolvedTabId);
		if (!tab) return;
		const pendingExchange = tab.exchanges.find((exchange) => exchange.status === "pending");
		if (!pendingExchange) return;
		this.userStoppedExchanges.add(pendingExchange.id);
		const controller = this.requestControllers.get(pendingExchange.id);
		if (controller) {
			controller.abort();
		} else {
			this.finalizeStoppedExchange(sessionId, resolvedTabId, pendingExchange.id);
		}
	}

	private finalizeStoppedExchange(sessionId: string, tabId: string, exchangeId: string): void {
		this.userStoppedExchanges.delete(exchangeId);
		const current = this.exchangeFor(sessionId, tabId, exchangeId);
		if (!current || current.status !== "pending") return;
		const hasAnswer = current.answer.trim().length > 0;
		if (hasAnswer) {
			this.updateExchange(sessionId, tabId, exchangeId, {
				status: "done",
				finishedAt: new Date().toISOString(),
			});
		} else {
			this.updateExchange(sessionId, tabId, exchangeId, {
				status: "error",
				error: STOPPED_ERROR,
				finishedAt: new Date().toISOString(),
			});
		}
	}

	private async runExchangeStream(
		sessionId: string,
		tabId: string,
		exchangeId: string,
		question: string,
		history: BtwThreadTurn[],
		startedAt: string,
		controller: AbortController,
		askOptions?: BtwAskOptions,
	): Promise<void> {
		const onEvent = (event: BtwStreamEvent) => {
			if (controller.signal.aborted || !this.exchangeFor(sessionId, tabId, exchangeId)) return;
			switch (event.type) {
				case "start":
					this.updateExchangeTransient(sessionId, tabId, exchangeId, (ex) => ({
						...ex,
						startedAt: event.startedAt,
					}));
					break;
				case "trace_step":
					this.updateExchangeTransient(sessionId, tabId, exchangeId, (ex) => ({
						...ex,
						traceSteps: [...(ex.traceSteps ?? []).filter((step) => step.id !== event.step.id), event.step],
					}));
					break;
				case "refs":
					this.updateExchangeTransient(sessionId, tabId, exchangeId, (ex) => ({
						...ex,
						refs: event.refs,
					}));
					break;
				case "thinking_delta":
					this.updateExchangeTransient(sessionId, tabId, exchangeId, (ex) => ({
						...ex,
						thinking: `${ex.thinking ?? ""}${event.delta}`,
					}), true);
					break;
				case "text_delta":
					this.updateExchangeTransient(sessionId, tabId, exchangeId, (ex) => ({
						...ex,
						answer: `${ex.answer}${event.delta}`,
					}), true);
					break;
				default:
					break;
			}
		};

		try {
			const res = askOptions
				? await askBtwStream(sessionId, question, history, onEvent, controller.signal, askOptions)
				: await askBtwStream(sessionId, question, history, onEvent, controller.signal);
			if (this.userStoppedExchanges.has(exchangeId)) {
				this.finalizeStoppedExchange(sessionId, tabId, exchangeId);
				return;
			}
			if (controller.signal.aborted || !this.exchangeFor(sessionId, tabId, exchangeId)) return;
			this.updateExchange(sessionId, tabId, exchangeId, {
				status: "done",
				answer: res.answer,
				...(res.thinking ? { thinking: res.thinking } : {}),
				...(res.traceSteps?.length ? { traceSteps: res.traceSteps } : {}),
				...(res.refs?.length ? { refs: res.refs } : {}),
				startedAt: res.startedAt ?? startedAt,
				finishedAt: res.finishedAt ?? new Date().toISOString(),
			});
		} catch (err) {
			if (this.userStoppedExchanges.has(exchangeId)) {
				this.finalizeStoppedExchange(sessionId, tabId, exchangeId);
				return;
			}
			if (controller.signal.aborted || !this.exchangeFor(sessionId, tabId, exchangeId)) return;
			this.updateExchange(sessionId, tabId, exchangeId, {
				status: "error",
				error: err instanceof Error ? err.message : "Request failed",
			});
		} finally {
			this.requestControllers.delete(exchangeId);
			this.userStoppedExchanges.delete(exchangeId);
		}
	}

	async bringBack(sessionId: string, tabIdOrExchangeId: string, maybeExchangeId?: string): Promise<void> {
		const tabId = maybeExchangeId ? tabIdOrExchangeId : this.activeTabFor(sessionId)?.id;
		const exchangeId = maybeExchangeId ?? tabIdOrExchangeId;
		if (!tabId) return;
		const exchange = this.exchangeFor(sessionId, tabId, exchangeId);
		if (!exchange || exchange.status !== "done" || exchange.broughtBack) return;
		await bringBackBtw(sessionId, exchange.question, exchange.answer);
		this.updateExchange(sessionId, tabId, exchangeId, { broughtBack: true });
	}

	closeTab(sessionId: string, tabId: string): void {
		const current = this.sessions.get(sessionId);
		if (!current) return;
		const index = current.tabs.findIndex((tab) => tab.id === tabId);
		if (index < 0) return;
		const tab = current.tabs[index];
		for (const exchange of tab.exchanges) this.requestControllers.get(exchange.id)?.abort();
		const tabs = compactTabNumbers(current.tabs.filter((tabItem) => tabItem.id !== tabId));
		const nextActive = tabs.length === 0
			? null
			: (current.activeTabId === tabId
				? (tabs[index]?.id ?? tabs[index - 1]?.id ?? tabs[0].id)
				: current.activeTabId);
		this.sessions.set(sessionId, { ...current, nextTabNumber: tabs.length + 1, tabs, activeTabId: nextActive });
		if (this.floatingTabId === tabId) {
			this.floatingTabId = null;
		}
		if (tabs.length === 0) {
			this.panelOpen = false;
			this.minimized = false;
			this.floatingTabId = null;
		}
		this.emit("change", undefined);
		this.flushPersistence(sessionId);
	}

	private exchangeFor(sessionId: string, tabId: string, exchangeId: string): BtwExchange | null {
		return this.tabFor(sessionId, tabId)?.exchanges.find((exchange) => exchange.id === exchangeId) ?? null;
	}

	private clearStreamEmit(): void {
		if (this.streamEmitTimer !== null) {
			clearTimeout(this.streamEmitTimer);
			this.streamEmitTimer = null;
		}
	}

	private scheduleStreamEmit(): void {
		const now = typeof performance !== "undefined" ? performance.now() : Date.now();
		const elapsed = now - this.lastStreamEmitAt;
		if (elapsed >= BTW_STREAM_EMIT_MS && this.streamEmitTimer === null) {
			this.lastStreamEmitAt = now;
			this.emit("change", undefined);
			return;
		}
		if (this.streamEmitTimer !== null) return;
		const delay = Math.max(0, BTW_STREAM_EMIT_MS - elapsed);
		this.streamEmitTimer = setTimeout(() => {
			this.streamEmitTimer = null;
			this.lastStreamEmitAt = typeof performance !== "undefined" ? performance.now() : Date.now();
			this.emit("change", undefined);
		}, delay);
	}

	private updateExchange(sessionId: string, tabId: string, exchangeId: string, patch: Partial<BtwExchange>): void {
		this.clearStreamEmit();
		this.updateTab(sessionId, tabId, (tab) => ({
			...tab,
			exchanges: tab.exchanges.map((exchange) => exchange.id === exchangeId ? { ...exchange, ...patch } : exchange),
		}));
	}

	/** Update an exchange in memory during streaming without scheduling a PUT on every token. */
	private updateExchangeTransient(
		sessionId: string,
		tabId: string,
		exchangeId: string,
		updater: (exchange: BtwExchange) => BtwExchange,
		throttleEmit = false,
	): void {
		const current = this.sessions.get(sessionId);
		if (!current) return;
		const index = current.tabs.findIndex((tab) => tab.id === tabId);
		if (index < 0) return;
		// Shallow-copy only the affected tab and target exchange so historical
		// exchange object references stay stable for React.memo row components.
		const tabs = current.tabs.map((tab, tabIndex) => tabIndex === index
			? {
				...tab,
				exchanges: tab.exchanges.map((exchange) => exchange.id === exchangeId ? updater(cloneExchange(exchange)) : exchange),
			}
			: tab);
		this.sessions.set(sessionId, { ...current, tabs });
		if (throttleEmit) {
			this.scheduleStreamEmit();
		} else {
			this.clearStreamEmit();
			this.emit("change", undefined);
		}
	}

	private updateTab(
		sessionId: string,
		tabId: string,
		update: (tab: BtwTabState) => BtwTabState,
		emit = true,
	): void {
		const current = this.sessions.get(sessionId);
		if (!current) return;
		const index = current.tabs.findIndex((tab) => tab.id === tabId);
		if (index < 0) return;
		// Shallow-copy tab rather than deep-cloning every exchange so unchanged
		// historical exchange references stay stable for React.memo during typing
		// (setDraft) and streaming; every updateTab caller constructs new objects.
		const tabs = current.tabs.map((tab, tabIndex) => tabIndex === index ? update({ ...tab }) : tab);
		this.sessions.set(sessionId, { ...current, tabs });
		if (emit) this.emit("change", undefined);
		this.schedulePersist(sessionId);
	}

	private schedulePersist(sessionId: string | null, delay = 180): void {
		// Never write a session whose remote state we failed to load: any local
		// state would be fabricated and the full-session PUT would clobber the
		// persisted history.
		if (!sessionId || !this.sessions.has(sessionId) || this.hydrationFailures.has(sessionId)) return;
		const previous = this.persistTimers.get(sessionId);
		if (previous) clearTimeout(previous);
		const timer = setTimeout(() => {
			this.persistTimers.delete(sessionId);
			this.persistNow(sessionId);
		}, delay);
		this.persistTimers.set(sessionId, timer);
	}

	flushPersistence(sessionId = this.activeSessionId): void {
		if (!sessionId) return;
		const timer = this.persistTimers.get(sessionId);
		if (timer) clearTimeout(timer);
		this.persistTimers.delete(sessionId);
		this.persistNow(sessionId);
	}

	private persistNow(sessionId: string): void {
		if (this.hydrationFailures.has(sessionId)) return;
		const payload: BtwStateResponse = {
			session: cloneSession(this.sessionFor(sessionId)),
			window: { ...this.windowGeometry },
			windowInitialized: this.windowInitialized,
			minimized: this.minimized,
			docked: this.docked,
		};
		this.persistQueue = this.persistQueue
			.catch(() => undefined)
			.then(() => saveBtwState(sessionId, payload))
			.then(() => undefined)
			.catch(() => undefined);
	}
}

export const btwStore = new BtwStoreImpl();
