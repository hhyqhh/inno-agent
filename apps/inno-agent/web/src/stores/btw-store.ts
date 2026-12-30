import { create } from "zustand";
import { useSettingsStore } from "./settings-store.js";
import { askBtwStream, bringBackBtw, getBtwState, saveBtwState, type BtwAskOptions, type BtwStreamEvent } from "../api/btw.js";
import { diffModelConfigs, resolveEffectiveModelConfig } from "../utils/model-switch.js";
import { pruneLruMap, touchLruMap } from "../utils/bounded-cache.js";
import type { BtwExchange, BtwSessionState, BtwStateResponse, BtwTabState, BtwThreadTurn } from "../types/btw.js";
import {
	applyBtwStreamEvent,
	applyBtwTabModelOverride,
	applyBtwTabThinkingLevelOverride,
	asThread,
	type BtwStoreState,
	cloneExchange,
	cloneSession,
	compactTabNumbers,
	createBtwId as createId,
	defaultWindowGeometry,
	EMPTY_EXCHANGES,
	EMPTY_SESSION,
	EMPTY_TABS,
	normalizeSession,
} from "./btw-store-helpers.js";

export type { BtwStoreState };

export const GLOBAL_BTW_SESSION_ID = "__global__";
export const MAX_CACHED_BTW_SESSIONS = 24;

export function resolveBtwSessionId(sessionId: string | null | undefined, isWelcomeView = false): string {
	return sessionId && !isWelcomeView ? sessionId : GLOBAL_BTW_SESSION_ID;
}

const STOPPED_ERROR = "已停止生成";
const BTW_STREAM_EMIT_MS = 40;
const BTW_SCROLL_PERSIST_MS = 1200;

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

	const hasActiveExchange = (session: BtwSessionState): boolean =>
		session.tabs.some((tab) => tab.exchanges.some((exchange) => requestControllers.has(exchange.id)));

	const canEvictSession = (sessionId: string, session: BtwSessionState): boolean =>
		sessionId !== GLOBAL_BTW_SESSION_ID
		&& sessionId !== activeSessionId
		&& !hydrationRequests.has(sessionId)
		&& !persistTimers.has(sessionId)
		&& !hasActiveExchange(session);

	const evictInactiveSessions = (): void => {
		const evicted = pruneLruMap(sessions, MAX_CACHED_BTW_SESSIONS, canEvictSession);
		for (const id of evicted) {
			hydratedSessions.delete(id);
			hydrationFailures.delete(id);
		}
		pruneLruMap(
			hydrationFailures,
			MAX_CACHED_BTW_SESSIONS,
			(id) => id !== GLOBAL_BTW_SESSION_ID && id !== activeSessionId && !hydrationRequests.has(id),
		);
	};

	const setSession = (sessionId: string, next: BtwSessionState): void => {
		sessions.delete(sessionId);
		sessions.set(sessionId, next);
		evictInactiveSessions();
	};

	const sessionGenerations = new Map<string, number>();
	const exchangeWorkspaceIds = new Map<string, string | null | undefined>();
	let dockedInitialized = false;

	const persistNow = (sessionId: string): void => {
		if (hydrationFailures.has(sessionId) || !sessions.has(sessionId)) return;
		const expectedGen = sessionGenerations.get(sessionId) ?? 0;
		const payload: BtwStateResponse = {
			session: cloneSession(sessionFor(sessionId)),
			window: { ...windowGeometry },
			windowInitialized,
			minimized,
			docked,
		};
		persistQueue = persistQueue
			.catch(() => undefined)
			.then(() => {
				// Skip writing back if this session was forgotten/deleted while queued.
				if ((sessionGenerations.get(sessionId) ?? 0) !== expectedGen || !sessions.has(sessionId)) return;
				return saveBtwState(sessionId, payload);
			})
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
			sessions.delete(sessionId);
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
				if (controller.signal.aborted) return;
				const current = exchangeFor(sessionId, tabId, exchangeId);
				if (!current) return;
				const applied = applyBtwStreamEvent(current, event);
				if (!applied) return;
				updateExchangeTransient(sessionId, tabId, exchangeId, (ex) => applyBtwStreamEvent(ex, event)?.next ?? ex, applied.throttle);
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
			if (!sessionId) return;
			if (hydratedSessions.has(sessionId)) {
				touchLruMap(sessions, sessionId);
				return;
			}
			const existing = hydrationRequests.get(sessionId);
			if (existing) return existing;

			let request!: Promise<void>;
			request = (async () => {
				if (!bootInitialized) {
					bootInitialized = true;
					// Persisted tabs are restored silently; the learner explicitly restores
					// the window with the main composer button.
					panelOpen = false;
					minimized = true;
				}
				try {
					const remote = await getBtwState(sessionId);
					if (hydrationRequests.get(sessionId) !== request) return;
					setSession(sessionId, normalizeSession(remote.session));
					if (remote.windowInitialized && !windowInitialized) {
						windowGeometry = { ...remote.window };
						windowInitialized = true;
					}
					// Only initialize the global dock preference once so hydrating
					// another session never overrides the user's current dock state.
					if (typeof remote.docked === "boolean" && !dockedInitialized) {
						docked = remote.docked;
						dockedInitialized = true;
					}
					hydrationFailures.delete(sessionId);
					hydratedSessions.add(sessionId);
				} catch (err) {
					if (hydrationRequests.get(sessionId) !== request) return;
					// A failed GET says nothing about whether the server holds history.
					// Record the failure and leave the session unloaded (retryable via
					// hydrateSession/openOrRestore) instead of fabricating an empty
					// state that a later full-session PUT would persist over the real
					// tabs, drafts and exchanges.
					hydrationFailures.set(sessionId, err instanceof Error ? err.message : "Failed to load");
					evictInactiveSessions();
				}
				if (hydrationRequests.get(sessionId) === request) {
					hydrationRequests.delete(sessionId);
				}
				publish();
			})().catch((err) => {
				if (hydrationRequests.get(sessionId) === request) {
					hydrationRequests.delete(sessionId);
				}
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
			activeSessionId = sessionId;
			setSession(sessionId, current);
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
			if (activeWorkspaceId !== undefined) exchangeWorkspaceIds.set(exchange.id, activeWorkspaceId);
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
				touchLruMap(sessions, sessionId);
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
				dockedInitialized = true;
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
				// Bail out if the user switched sessions while hydrating.
				if (activeSessionId !== targetSessionId) return null;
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
				dockedInitialized = true;
				publish();
				schedulePersist(targetSessionId, 0);
				void ask(targetSessionId, tabId, trimmed, options?.activeWorkspaceId);
				return tabId;
			},

			setTabInvestigate: (sessionId, tabId, investigate) => {
				updateTab(sessionId, tabId, (tab) => ({ ...tab, investigate }));
			},

			setTabModelOverride: (sessionId, tabId, modelOverride) => {
				const s = useSettingsStore.getState().settings;
				updateTab(sessionId, tabId, (tab) => applyBtwTabModelOverride(tab, modelOverride, { provider: s?.defaultProvider, id: s?.defaultModel }));
			},

			setTabThinkingLevelOverride: (sessionId, tabId, thinkingLevelOverride) => {
				const s = useSettingsStore.getState().settings;
				updateTab(sessionId, tabId, (tab) => applyBtwTabThinkingLevelOverride(tab, thinkingLevelOverride, { provider: s?.defaultProvider, id: s?.defaultModel }));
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
				dockedInitialized = true;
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
				const savedWorkspaceId = exchangeWorkspaceIds.get(exchangeId);
				const hasRetryOptions = Boolean(tab.investigate || tab.modelOverride || tab.thinkingLevelOverride || savedWorkspaceId !== undefined);
				const askOptions: BtwAskOptions | undefined = hasRetryOptions
					? {
						investigate: tab.investigate === true,
						...(savedWorkspaceId !== undefined ? { activeWorkspaceId: savedWorkspaceId } : {}),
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

			forgetSession: (sessionId) => {
				if (!sessionId || sessionId === GLOBAL_BTW_SESSION_ID) return;
				sessionGenerations.set(sessionId, (sessionGenerations.get(sessionId) ?? 0) + 1);
				const timer = persistTimers.get(sessionId);
				if (timer) clearTimeout(timer);
				persistTimers.delete(sessionId);
				const current = sessions.get(sessionId);
				if (current) {
					for (const tab of current.tabs) {
						for (const exchange of tab.exchanges) {
							requestControllers.get(exchange.id)?.abort();
							userStoppedExchanges.delete(exchange.id);
							exchangeWorkspaceIds.delete(exchange.id);
						}
					}
				}
				sessions.delete(sessionId);
				hydratedSessions.delete(sessionId);
				hydrationFailures.delete(sessionId);
				hydrationRequests.delete(sessionId);
				if (activeSessionId === sessionId) {
					activeSessionId = null;
					floatingTabId = null;
					panelOpen = false;
					minimized = false;
					publish();
				}
			},

			flushPersistence,
		};
	});
}

export const useBtwStore = createBtwStore();
