import { create } from "zustand";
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

const INTERRUPTED_ERROR = "回答在应用关闭时中断，请重试";
const STOPPED_ERROR = "已停止生成";
const BTW_STREAM_EMIT_MS = 40;
const BTW_SCROLL_PERSIST_MS = 1200;
const EMPTY_TABS: BtwTabState[] = [];
const EMPTY_EXCHANGES: BtwExchange[] = [];
const EMPTY_SESSION: BtwSessionState = { nextTabNumber: 1, activeTabId: null, tabs: EMPTY_TABS };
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

export interface BtwStoreState {
	/** Monotonic version incremented on every visible state change (40ms throttled during streaming). */
	revision: number;
	panelOpen: boolean;
	minimized: boolean;
	docked: boolean;
	/** At most one btw tab floats at a time; popping another tab out returns the previous one to the right workspace tabs. */
	floatingTabId: string | null;
	windowGeometry: BtwWindowGeometry;
	windowInitialized: boolean;
	activeSessionId: string | null;
	/** True when the floating draggable btw window should be visible. */
	isVisible: boolean;
	draft: string;
	floatingTabFor: (sessionId: string | null | undefined) => BtwTabState | null;
	dockedTabsFor: (sessionId: string | null | undefined) => BtwTabState[];
	sessionFor: (sessionId: string | null | undefined) => BtwSessionState;
	tabsFor: (sessionId: string | null | undefined) => BtwTabState[];
	activeTabFor: (sessionId: string | null | undefined) => BtwTabState | null;
	tabFor: (sessionId: string | null | undefined, tabId: string | null | undefined) => BtwTabState | null;
	hydrationErrorFor: (sessionId: string | null | undefined) => string | null;
	threadFor: (sessionId: string | null | undefined) => BtwExchange[];
	setMainSession: (sessionId: string | null) => Promise<void>;
	hydrateSession: (sessionId: string) => Promise<void>;
	openOrRestore: (sessionId: string | null) => Promise<void>;
	openFloating: (sessionId: string | null) => Promise<void>;
	openInWorkspace: (sessionId: string | null) => Promise<void>;
	togglePanel: (open?: boolean, sessionId?: string | null) => void;
	createTab: (sessionId: string, options?: { scope?: "session" | "global"; investigate?: boolean }) => string | null;
	openGlobalQuestion: (
		sessionId: string,
		question: string,
		options?: { investigate?: boolean; activeWorkspaceId?: string | null },
	) => Promise<string | null>;
	setTabInvestigate: (sessionId: string, tabId: string, investigate: boolean) => void;
	setTabModelOverride: (sessionId: string, tabId: string, modelOverride: { provider: string; id: string } | null) => void;
	setTabThinkingLevelOverride: (sessionId: string, tabId: string, thinkingLevelOverride: InnoThinkingLevel | null) => void;
	selectTab: (sessionId: string, tabId: string) => void;
	setDraft: (sessionId: string, tabId: string, text: string) => void;
	setScrollTop: (sessionId: string, tabId: string, scrollTop: number) => void;
	setWindowGeometry: (geometry: BtwWindowGeometry) => void;
	minimizePanel: () => void;
	setDocked: (docked: boolean, sessionId?: string | null) => void;
	floatTab: (tabId: string, sessionId?: string | null) => void;
	dockFloatingTab: (sessionId?: string | null) => string | null;
	ask: (sessionId: string, tabIdOrQuestion: string, maybeQuestion?: string, activeWorkspaceId?: string | null) => Promise<void>;
	retry: (sessionId: string, tabIdOrExchangeId: string, maybeExchangeId?: string) => Promise<void>;
	stopGeneration: (sessionId: string, tabId?: string | null) => void;
	bringBack: (sessionId: string, tabIdOrExchangeId: string, maybeExchangeId?: string) => Promise<void>;
	closeTab: (sessionId: string, tabId: string) => void;
	flushPersistence: (sessionId?: string | null) => void;
}

export function createBtwStore() {
	const sessions = new Map<string, BtwSessionState>();
	const hydratedSessions = new Set<string>();
	const hydrationRequests = new Map<string, Promise<void>>();
	const hydrationFailures = new Map<string, string>();
	const persistTimers = new Map<string, ReturnType<typeof setTimeout>>();
	let persistQueue: Promise<void> = Promise.resolve();
	const requestControllers = new Map<string, AbortController>();
	const userStoppedExchanges = new Set<string>();
	let bootInitialized = false;
	let streamEmitTimer: ReturnType<typeof setTimeout> | null = null;
	let lastStreamEmitAt = -BTW_STREAM_EMIT_MS;
	const dockedFilterCache = new WeakMap<BtwTabState[], { floatingId: string; result: BtwTabState[] }>();

	let panelOpen = false;
	let minimized = false;
	let docked = false;
	let floatingTabId: string | null = null;
	let windowGeometry = defaultWindowGeometry();
	let windowInitialized = false;
	let activeSessionId: string | null = null;
	let revision = 0;

	const sessionFor = (sessionId: string | null | undefined): BtwSessionState => {
		if (!sessionId) return EMPTY_SESSION;
		return sessions.get(sessionId) ?? EMPTY_SESSION;
	};

	const tabsFor = (sessionId: string | null | undefined): BtwTabState[] => sessionFor(sessionId).tabs;

	const activeTabFor = (sessionId: string | null | undefined): BtwTabState | null => {
		const session = sessionFor(sessionId);
		return session.tabs.find((tab) => tab.id === session.activeTabId) ?? null;
	};

	const tabFor = (sessionId: string | null | undefined, tabId: string | null | undefined): BtwTabState | null => {
		if (!sessionId || !tabId) return null;
		return sessionFor(sessionId).tabs.find((tab) => tab.id === tabId) ?? null;
	};

	const floatingTabFor = (sessionId: string | null | undefined): BtwTabState | null => {
		if (!sessionId) return null;
		if (floatingTabId) return tabFor(sessionId, floatingTabId);
		return !docked ? activeTabFor(sessionId) : null;
	};

	const dockedTabsFor = (sessionId: string | null | undefined): BtwTabState[] => {
		const tabs = tabsFor(sessionId);
		if (!docked && !floatingTabId) return EMPTY_TABS;
		if (!floatingTabId) return tabs;
		const cached = dockedFilterCache.get(tabs);
		if (cached && cached.floatingId === floatingTabId) return cached.result;
		const result = tabs.filter((tab) => tab.id !== floatingTabId);
		dockedFilterCache.set(tabs, { floatingId: floatingTabId, result });
		return result;
	};

	const hydrationErrorFor = (sessionId: string | null | undefined): string | null => {
		if (!sessionId) return null;
		return hydrationFailures.get(sessionId) ?? null;
	};

	const threadFor = (sessionId: string | null | undefined): BtwExchange[] =>
		activeTabFor(sessionId)?.exchanges ?? EMPTY_EXCHANGES;

	const exchangeFor = (sessionId: string, tabId: string, exchangeId: string): BtwExchange | null =>
		tabFor(sessionId, tabId)?.exchanges.find((exchange) => exchange.id === exchangeId) ?? null;

	const computeIsVisible = (): boolean => {
		const targetId = floatingTabId ?? (!docked ? activeTabFor(activeSessionId)?.id ?? null : null);
		return Boolean(targetId && panelOpen && !minimized && tabFor(activeSessionId, targetId));
	};

	const persistNow = (sessionId: string): void => {
		if (hydrationFailures.has(sessionId)) return;
		const payload: BtwStateResponse = {
			session: cloneSession(sessionFor(sessionId)),
			window: { ...windowGeometry },
			windowInitialized,
			minimized,
			docked,
		};
		persistQueue = persistQueue
			.catch(() => undefined)
			.then(() => saveBtwState(sessionId, payload))
			.then(() => undefined)
			.catch(() => undefined);
	};

	const schedulePersist = (sessionId: string | null, delay = 180): void => {
		// Never write a session whose remote state we failed to load: any local
		// state would be fabricated and the full-session PUT would clobber the
		// persisted history.
		if (!sessionId || !sessions.has(sessionId) || hydrationFailures.has(sessionId)) return;
		const previous = persistTimers.get(sessionId);
		if (previous) clearTimeout(previous);
		const timer = setTimeout(() => {
			persistTimers.delete(sessionId);
			persistNow(sessionId);
		}, delay);
		persistTimers.set(sessionId, timer);
	};

	const flushPersistence = (sessionId = activeSessionId): void => {
		if (!sessionId) return;
		const timer = persistTimers.get(sessionId);
		if (timer) clearTimeout(timer);
		persistTimers.delete(sessionId);
		persistNow(sessionId);
	};

	return create<BtwStoreState>()((set) => {
		const publish = () => {
			revision += 1;
			set({
				revision,
				panelOpen,
				minimized,
				docked,
				floatingTabId,
				windowGeometry,
				windowInitialized,
				activeSessionId,
				isVisible: computeIsVisible(),
				draft: activeTabFor(activeSessionId)?.draft ?? "",
			});
		};

		const clearStreamEmit = () => {
			if (streamEmitTimer !== null) {
				clearTimeout(streamEmitTimer);
				streamEmitTimer = null;
			}
		};

		const scheduleStreamEmit = () => {
			const now = typeof performance !== "undefined" ? performance.now() : Date.now();
			const elapsed = now - lastStreamEmitAt;
			if (elapsed >= BTW_STREAM_EMIT_MS && streamEmitTimer === null) {
				lastStreamEmitAt = now;
				publish();
				return;
			}
			if (streamEmitTimer !== null) return;
			const delay = Math.max(0, BTW_STREAM_EMIT_MS - elapsed);
			streamEmitTimer = setTimeout(() => {
				streamEmitTimer = null;
				lastStreamEmitAt = typeof performance !== "undefined" ? performance.now() : Date.now();
				publish();
			}, delay);
		};

		const updateTab = (
			sessionId: string,
			tabId: string,
			update: (tab: BtwTabState) => BtwTabState,
			emit = true,
		): void => {
			const current = sessions.get(sessionId);
			if (!current) return;
			const index = current.tabs.findIndex((tab) => tab.id === tabId);
			if (index < 0) return;
			// Shallow-copy tab rather than deep-cloning every exchange so unchanged
			// historical exchange references stay stable for React.memo during typing
			// (setDraft) and streaming; every updateTab caller constructs new objects.
			const tabs = current.tabs.map((tab, tabIndex) => tabIndex === index ? update({ ...tab }) : tab);
			sessions.set(sessionId, { ...current, tabs });
			if (emit) publish();
			schedulePersist(sessionId);
		};

		const updateExchange = (sessionId: string, tabId: string, exchangeId: string, patch: Partial<BtwExchange>): void => {
			clearStreamEmit();
			updateTab(sessionId, tabId, (tab) => ({
				...tab,
				exchanges: tab.exchanges.map((exchange) => exchange.id === exchangeId ? { ...exchange, ...patch } : exchange),
			}));
		};

		const updateExchangeTransient = (
			sessionId: string,
			tabId: string,
			exchangeId: string,
			updater: (exchange: BtwExchange) => BtwExchange,
			throttleEmit = false,
		): void => {
			const current = sessions.get(sessionId);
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
			sessions.set(sessionId, { ...current, tabs });
			if (throttleEmit) {
				scheduleStreamEmit();
			} else {
				clearStreamEmit();
				publish();
			}
		};

		const finalizeStoppedExchange = (sessionId: string, tabId: string, exchangeId: string): void => {
			userStoppedExchanges.delete(exchangeId);
			const current = exchangeFor(sessionId, tabId, exchangeId);
			if (!current || current.status !== "pending") return;
			const hasAnswer = current.answer.trim().length > 0;
			if (hasAnswer) {
				updateExchange(sessionId, tabId, exchangeId, {
					status: "done",
					finishedAt: new Date().toISOString(),
				});
			} else {
				updateExchange(sessionId, tabId, exchangeId, {
					status: "error",
					error: STOPPED_ERROR,
					finishedAt: new Date().toISOString(),
				});
			}
		};

		const runExchangeStream = async (
			sessionId: string,
			tabId: string,
			exchangeId: string,
			question: string,
			history: BtwThreadTurn[],
			startedAt: string,
			controller: AbortController,
			askOptions?: BtwAskOptions,
		): Promise<void> => {
			const onEvent = (event: BtwStreamEvent) => {
				if (controller.signal.aborted || !exchangeFor(sessionId, tabId, exchangeId)) return;
				switch (event.type) {
					case "start":
						updateExchangeTransient(sessionId, tabId, exchangeId, (ex) => ({
							...ex,
							startedAt: event.startedAt,
						}));
						break;
					case "trace_step":
						updateExchangeTransient(sessionId, tabId, exchangeId, (ex) => ({
							...ex,
							traceSteps: [...(ex.traceSteps ?? []).filter((step) => step.id !== event.step.id), event.step],
						}));
						break;
					case "refs":
						updateExchangeTransient(sessionId, tabId, exchangeId, (ex) => ({
							...ex,
							refs: event.refs,
						}));
						break;
					case "thinking_delta":
						updateExchangeTransient(sessionId, tabId, exchangeId, (ex) => ({
							...ex,
							thinking: `${ex.thinking ?? ""}${event.delta}`,
						}), true);
						break;
					case "text_delta":
						updateExchangeTransient(sessionId, tabId, exchangeId, (ex) => ({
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
				if (userStoppedExchanges.has(exchangeId)) {
					finalizeStoppedExchange(sessionId, tabId, exchangeId);
					return;
				}
				if (controller.signal.aborted || !exchangeFor(sessionId, tabId, exchangeId)) return;
				updateExchange(sessionId, tabId, exchangeId, {
					status: "done",
					answer: res.answer,
					...(res.thinking ? { thinking: res.thinking } : {}),
					...(res.traceSteps?.length ? { traceSteps: res.traceSteps } : {}),
					...(res.refs?.length ? { refs: res.refs } : {}),
					startedAt: res.startedAt ?? startedAt,
					finishedAt: res.finishedAt ?? new Date().toISOString(),
				});
			} catch (err) {
				if (userStoppedExchanges.has(exchangeId)) {
					finalizeStoppedExchange(sessionId, tabId, exchangeId);
					return;
				}
				if (controller.signal.aborted || !exchangeFor(sessionId, tabId, exchangeId)) return;
				updateExchange(sessionId, tabId, exchangeId, {
					status: "error",
					error: err instanceof Error ? err.message : "Request failed",
				});
			} finally {
				requestControllers.delete(exchangeId);
				userStoppedExchanges.delete(exchangeId);
			}
		};

		const hydrateSession = async (sessionId: string): Promise<void> => {
			if (!sessionId || hydratedSessions.has(sessionId)) return;
			const existing = hydrationRequests.get(sessionId);
			if (existing) return existing;

			const request = (async () => {
				if (!bootInitialized) {
					bootInitialized = true;
					// Persisted tabs are restored silently; the learner explicitly restores
					// the window with the main composer button.
					panelOpen = false;
					minimized = true;
				}
				try {
					const remote = await getBtwState(sessionId);
					sessions.set(sessionId, normalizeSession(remote.session));
					if (remote.windowInitialized && !windowInitialized) {
						windowGeometry = { ...remote.window };
						windowInitialized = true;
					}
					if (typeof remote.docked === "boolean") {
						docked = remote.docked;
					}
					hydrationFailures.delete(sessionId);
					hydratedSessions.add(sessionId);
				} catch (err) {
					// A failed GET says nothing about whether the server holds history.
					// Record the failure and leave the session unloaded (retryable via
					// hydrateSession/openOrRestore) instead of fabricating an empty
					// state that a later full-session PUT would persist over the real
					// tabs, drafts and exchanges.
					hydrationFailures.set(sessionId, err instanceof Error ? err.message : "Failed to load");
				}
				hydrationRequests.delete(sessionId);
				publish();
			})().catch((err) => {
				hydrationRequests.delete(sessionId);
				throw err;
			});
			hydrationRequests.set(sessionId, request);
			return request;
		};

		const createTab = (sessionId: string, options?: { scope?: "session" | "global"; investigate?: boolean }): string | null => {
			if (!sessionId) return null;
			const current = cloneSession(sessionFor(sessionId));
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
			sessions.set(sessionId, current);
			activeSessionId = sessionId;
			panelOpen = true;
			minimized = false;
			publish();
			schedulePersist(sessionId, 0);
			return tab.id;
		};

		const openOrRestore = async (sessionId: string | null): Promise<void> => {
			if (!sessionId) return;
			activeSessionId = sessionId;
			await hydrateSession(sessionId);
			if (activeSessionId !== sessionId) return;
			if (hydrationFailures.has(sessionId)) {
				// Surface the recovery card (the panel opens without any tab) and wait
				// for an explicit retry — creating a fresh tab here would eventually
				// overwrite the persisted history we failed to load.
				panelOpen = true;
				minimized = false;
				publish();
				return;
			}
			if (tabsFor(sessionId).length === 0) createTab(sessionId);
			const active = activeTabFor(sessionId);
			if (!docked && active) floatingTabId = active.id;
			panelOpen = true;
			minimized = false;
			publish();
			schedulePersist(sessionId, 0);
		};

		const minimizePanel = (): void => {
			panelOpen = true;
			minimized = true;
			publish();
			flushPersistence();
		};

		const ask = async (
			sessionId: string,
			tabIdOrQuestion: string,
			maybeQuestion?: string,
			activeWorkspaceId?: string | null,
		): Promise<void> => {
			const tabId = maybeQuestion ? tabIdOrQuestion : activeTabFor(sessionId)?.id ?? createTab(sessionId);
			if (!tabId) return;
			const question = maybeQuestion ?? tabIdOrQuestion;
			const trimmed = question.trim();
			const tab = tabFor(sessionId, tabId);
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
			updateTab(sessionId, tabId, (current) => ({
				...current,
				draft: "",
				exchanges: [...current.exchanges, exchange],
			}));
			activeSessionId = sessionId;
			panelOpen = true;
			minimized = false;
			publish();

			const controller = new AbortController();
			requestControllers.set(exchange.id, controller);
			const hasAskOptions = Boolean(tab.investigate || tab.modelOverride || tab.thinkingLevelOverride || activeWorkspaceId !== undefined);
			const askOptions: BtwAskOptions | undefined = hasAskOptions
				? {
					investigate: tab.investigate === true,
					activeWorkspaceId,
					modelOverride: tab.modelOverride ?? undefined,
					thinkingLevelOverride: tab.thinkingLevelOverride ?? undefined,
				}
				: undefined;
			await runExchangeStream(sessionId, tabId, exchange.id, trimmed, asThread(tab), startedAt, controller, askOptions);
		};

		return {
			revision: 0,
			panelOpen: false,
			minimized: false,
			docked: false,
			floatingTabId: null,
			windowGeometry,
			windowInitialized: false,
			activeSessionId: null,
			isVisible: false,
			draft: "",

			floatingTabFor,
			dockedTabsFor,
			sessionFor,
			tabsFor,
			activeTabFor,
			tabFor,
			hydrationErrorFor,
			threadFor,

			setMainSession: async (sessionId) => {
				if (!sessionId) return;
				activeSessionId = sessionId;
				await hydrateSession(sessionId);
				if (activeSessionId !== sessionId) return;
				publish();
			},

			hydrateSession,
			openOrRestore,

			openFloating: async (sessionId) => {
				if (!sessionId) return;
				activeSessionId = sessionId;
				await hydrateSession(sessionId);
				if (activeSessionId !== sessionId) return;
				if (hydrationFailures.has(sessionId)) {
					docked = false;
					panelOpen = true;
					minimized = false;
					publish();
					return;
				}
				if (tabsFor(sessionId).length === 0) createTab(sessionId);
				const target = floatingTabFor(sessionId) ?? activeTabFor(sessionId) ?? tabsFor(sessionId)[0] ?? null;
				floatingTabId = target?.id ?? null;
				panelOpen = true;
				minimized = false;
				publish();
				schedulePersist(sessionId, 0);
			},

			openInWorkspace: async (sessionId) => {
				if (!sessionId) return;
				activeSessionId = sessionId;
				await hydrateSession(sessionId);
				if (activeSessionId !== sessionId) return;
				if (hydrationFailures.has(sessionId)) {
					docked = true;
					floatingTabId = null;
					publish();
					return;
				}
				if (tabsFor(sessionId).length === 0) createTab(sessionId);
				docked = true;
				if (dockedTabsFor(sessionId).length === 0) {
					// If the only existing tab was floating, dock it into the workspace.
					floatingTabId = null;
				}
				publish();
				schedulePersist(sessionId, 0);
			},

			togglePanel: (open, sessionId) => {
				if (open === false) {
					panelOpen = false;
					minimized = false;
					publish();
					return;
				}
				if (open === true || !computeIsVisible()) {
					void openOrRestore(sessionId ?? activeSessionId);
					return;
				}
				minimizePanel();
			},

			createTab,

			openGlobalQuestion: async (sessionId, question, options) => {
				const targetSessionId = sessionId || GLOBAL_BTW_SESSION_ID;
				const trimmed = question.trim();
				if (!trimmed) return null;
				activeSessionId = targetSessionId;
				await hydrateSession(targetSessionId);
				if (hydrationFailures.has(targetSessionId)) {
					// Still allow starting a fresh local tab if hydration failed only on global key.
					if (targetSessionId !== GLOBAL_BTW_SESSION_ID) return null;
					hydrationFailures.delete(targetSessionId);
				}
				const tabId = createTab(targetSessionId, {
					scope: "global",
					investigate: options?.investigate ?? true,
				});
				if (!tabId) return null;
				docked = true;
				publish();
				schedulePersist(targetSessionId, 0);
				void ask(targetSessionId, tabId, trimmed, options?.activeWorkspaceId);
				return tabId;
			},

			setTabInvestigate: (sessionId, tabId, investigate) => {
				updateTab(sessionId, tabId, (tab) => ({ ...tab, investigate }));
			},

			setTabModelOverride: (sessionId, tabId, modelOverride) => {
				updateTab(sessionId, tabId, (tab) => ({
					...tab,
					modelOverride,
					// Reset local thinking override when switching models so incompatible levels are not carried over.
					thinkingLevelOverride: null,
				}));
			},

			setTabThinkingLevelOverride: (sessionId, tabId, thinkingLevelOverride) => {
				updateTab(sessionId, tabId, (tab) => ({ ...tab, thinkingLevelOverride }));
			},

			selectTab: (sessionId, tabId) => {
				const current = sessions.get(sessionId);
				if (!current || !current.tabs.some((tab) => tab.id === tabId)) return;
				if (current.activeTabId === tabId) return;
				sessions.set(sessionId, { ...current, activeTabId: tabId });
				activeSessionId = sessionId;
				publish();
				schedulePersist(sessionId);
			},

			setDraft: (sessionId, tabId, text) => {
				updateTab(sessionId, tabId, (tab) => ({ ...tab, draft: text }));
			},

			setScrollTop: (sessionId, tabId, scrollTop) => {
				const tab = tabFor(sessionId, tabId);
				if (!tab) return;
				const next = Math.max(0, Math.round(scrollTop));
				if (Math.abs(tab.scrollTop - next) < 1) return;
				// Mutate scrollTop in place instead of cloneTab() + immediate 180ms persist:
				// setScrollTop runs on every native scroll event and streaming auto-scroll,
				// and does not notify Zustand subscribers.
				tab.scrollTop = next;
				const hasPending = tab.exchanges.some((exchange) => exchange.status === "pending");
				if (!hasPending) schedulePersist(sessionId, BTW_SCROLL_PERSIST_MS);
			},

			setWindowGeometry: (geometry) => {
				windowGeometry = { ...geometry };
				windowInitialized = true;
				publish();
				schedulePersist(activeSessionId);
			},

			minimizePanel,

			setDocked: (nextDocked, sessionId = activeSessionId) => {
				if (nextDocked) {
					docked = true;
					floatingTabId = null;
				} else {
					const target = activeTabFor(sessionId) ?? tabsFor(sessionId)[0] ?? null;
					floatingTabId = target?.id ?? null;
					panelOpen = true;
					minimized = false;
					if (!docked && !target) docked = false;
				}
				publish();
				schedulePersist(sessionId, 0);
			},

			floatTab: (tabId, sessionId = activeSessionId) => {
				if (!sessionId || !tabFor(sessionId, tabId)) return;
				const previousFloating = floatingTabId;
				docked = true;
				floatingTabId = tabId;
				panelOpen = true;
				minimized = false;
				const current = sessions.get(sessionId);
				if (current && current.activeTabId === tabId) {
					const fallbackDocked = (previousFloating && previousFloating !== tabId && tabFor(sessionId, previousFloating))
						? previousFloating
						: (current.tabs.find((tab) => tab.id !== tabId)?.id ?? current.activeTabId);
					sessions.set(sessionId, { ...current, activeTabId: fallbackDocked });
				}
				publish();
				schedulePersist(sessionId, 0);
			},

			dockFloatingTab: (sessionId = activeSessionId) => {
				const tabId = floatingTabId ?? activeTabFor(sessionId)?.id ?? null;
				docked = true;
				floatingTabId = null;
				if (sessionId && tabId) {
					const current = sessions.get(sessionId);
					if (current && current.tabs.some((tab) => tab.id === tabId)) {
						sessions.set(sessionId, { ...current, activeTabId: tabId });
					}
				}
				publish();
				schedulePersist(sessionId, 0);
				return tabId;
			},

			ask,

			retry: async (sessionId, tabIdOrExchangeId, maybeExchangeId) => {
				const tabId = maybeExchangeId ? tabIdOrExchangeId : activeTabFor(sessionId)?.id;
				const exchangeId = maybeExchangeId ?? tabIdOrExchangeId;
				if (!tabId) return;
				const exchange = exchangeFor(sessionId, tabId, exchangeId);
				if (!exchange || exchange.status !== "error") return;
				const tab = tabFor(sessionId, tabId);
				if (!tab) return;
				const startedAt = new Date().toISOString();
				updateExchange(sessionId, tabId, exchangeId, {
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
				requestControllers.set(exchangeId, controller);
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
				await runExchangeStream(sessionId, tabId, exchangeId, exchange.question, retryHistory, startedAt, controller, askOptions);
			},

			stopGeneration: (sessionId, tabId) => {
				const resolvedTabId = tabId ?? activeTabFor(sessionId)?.id ?? null;
				if (!sessionId || !resolvedTabId) return;
				const tab = tabFor(sessionId, resolvedTabId);
				if (!tab) return;
				const pendingExchange = tab.exchanges.find((exchange) => exchange.status === "pending");
				if (!pendingExchange) return;
				userStoppedExchanges.add(pendingExchange.id);
				const controller = requestControllers.get(pendingExchange.id);
				if (controller) {
					controller.abort();
				} else {
					finalizeStoppedExchange(sessionId, resolvedTabId, pendingExchange.id);
				}
			},

			bringBack: async (sessionId, tabIdOrExchangeId, maybeExchangeId) => {
				const tabId = maybeExchangeId ? tabIdOrExchangeId : activeTabFor(sessionId)?.id;
				const exchangeId = maybeExchangeId ?? tabIdOrExchangeId;
				if (!tabId) return;
				const exchange = exchangeFor(sessionId, tabId, exchangeId);
				if (!exchange || exchange.status !== "done" || exchange.broughtBack) return;
				await bringBackBtw(sessionId, exchange.question, exchange.answer);
				updateExchange(sessionId, tabId, exchangeId, { broughtBack: true });
			},

			closeTab: (sessionId, tabId) => {
				const current = sessions.get(sessionId);
				if (!current) return;
				const index = current.tabs.findIndex((tab) => tab.id === tabId);
				if (index < 0) return;
				const tab = current.tabs[index];
				for (const exchange of tab.exchanges) requestControllers.get(exchange.id)?.abort();
				const tabs = compactTabNumbers(current.tabs.filter((tabItem) => tabItem.id !== tabId));
				const nextActive = tabs.length === 0
					? null
					: (current.activeTabId === tabId
						? (tabs[index]?.id ?? tabs[index - 1]?.id ?? tabs[0].id)
						: current.activeTabId);
				sessions.set(sessionId, { ...current, nextTabNumber: tabs.length + 1, tabs, activeTabId: nextActive });
				if (floatingTabId === tabId) {
					floatingTabId = null;
				}
				if (tabs.length === 0) {
					panelOpen = false;
					minimized = false;
					floatingTabId = null;
				}
				publish();
				flushPersistence(sessionId);
			},

			flushPersistence,
		};
	});
}

export const useBtwStore = createBtwStore();
