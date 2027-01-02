import type { BtwStreamEvent } from "../api/btw.js";
import type { BtwExchange, BtwSessionState, BtwTabState, BtwThreadTurn, BtwWindowGeometry } from "../types/btw.js";
import type { InnoThinkingLevel } from "../types/settings.js";
import { BTW_DEFAULT_HEIGHT, BTW_DEFAULT_WIDTH } from "../utils/btw-window.js";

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
	forgetSession: (sessionId: string) => void;
	flushPersistence: (sessionId?: string | null) => void;
}

const INTERRUPTED_ERROR = "回答在应用关闭时中断，请重试";
export const EMPTY_TABS: BtwTabState[] = [];
export const EMPTY_EXCHANGES: BtwExchange[] = [];
export const EMPTY_SESSION: BtwSessionState = { nextTabNumber: 1, activeTabId: null, tabs: EMPTY_TABS };

let nextId = 1;

export function createBtwId(prefix: string): string {
	try {
		if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
			return `${prefix}-${crypto.randomUUID()}`;
		}
	} catch {
		// Fall back for older webviews and test environments without crypto.randomUUID.
	}
	return `${prefix}-${Date.now()}-${nextId++}`;
}

export function defaultWindowGeometry(): BtwWindowGeometry {
	return { x: 0, y: 0, width: BTW_DEFAULT_WIDTH, height: BTW_DEFAULT_HEIGHT };
}

export function cloneExchange(exchange: BtwExchange): BtwExchange {
	return {
		...exchange,
		...(exchange.modelConfig ? { modelConfig: { ...exchange.modelConfig } } : {}),
		...(exchange.modelSwitch ? { modelSwitch: { ...exchange.modelSwitch } } : {}),
	};
}

function cloneTab(tab: BtwTabState, copyExchange = cloneExchange): BtwTabState {
	return {
		...tab,
		exchanges: tab.exchanges.map(copyExchange),
		...(tab.thinkingLevelOverrides ? { thinkingLevelOverrides: { ...tab.thinkingLevelOverrides } } : {}),
	};
}

export function cloneSession(session: BtwSessionState, copyExchange = cloneExchange): BtwSessionState {
	return { ...session, tabs: session.tabs.map(tab => cloneTab(tab, copyExchange)) };
}

export function compactTabNumbers(tabs: BtwTabState[]): BtwTabState[] {
	// Keep surviving tabs sequentially numbered 1..N so closing earlier tabs
	// does not leave inflated numbers like "随便问问 5" on a lone tab.
	return tabs.map((tab, index) => {
		const number = index + 1;
		return tab.number === number ? tab : { ...tab, number };
	});
}

export function normalizeSession(raw: BtwSessionState | undefined): BtwSessionState {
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

export function asThread(tab: BtwTabState): BtwThreadTurn[] {
	return tab.exchanges
		.filter((exchange) => exchange.status === "done")
		.map((exchange) => ({ question: exchange.question, answer: exchange.answer }));
}

function btwModelKey(provider: string | undefined, id: string | undefined): string | null {
	return provider && id ? `${provider}:${id}` : null;
}

/** Switch a btw tab's local model override while preserving each model's own thinking level override. */
export function applyBtwTabModelOverride(
	tab: BtwTabState,
	modelOverride: { provider: string; id: string } | null,
	defaultModel: { provider?: string; id?: string },
): BtwTabState {
	const defaultKey = btwModelKey(defaultModel.provider, defaultModel.id);
	const prevKey = tab.modelOverride
		? btwModelKey(tab.modelOverride.provider, tab.modelOverride.id)
		: defaultKey;
	const nextKey = modelOverride
		? btwModelKey(modelOverride.provider, modelOverride.id)
		: defaultKey;
	const nextOverrides = { ...(tab.thinkingLevelOverrides ?? {}) };
	// Preserve legacy single-field overrides on the outgoing model before switching.
	if (prevKey && tab.thinkingLevelOverride && !Object.hasOwn(nextOverrides, prevKey)) {
		nextOverrides[prevKey] = tab.thinkingLevelOverride;
	}
	return {
		...tab,
		modelOverride,
		thinkingLevelOverride: nextKey ? (nextOverrides[nextKey] ?? null) : null,
		thinkingLevelOverrides: Object.keys(nextOverrides).length > 0 ? nextOverrides : undefined,
	};
}

/** Update a btw tab's active thinking level override and record it under the active model key. */
export function applyBtwTabThinkingLevelOverride(
	tab: BtwTabState,
	thinkingLevelOverride: InnoThinkingLevel | null,
	defaultModel: { provider?: string; id?: string },
): BtwTabState {
	const activeKey = tab.modelOverride
		? btwModelKey(tab.modelOverride.provider, tab.modelOverride.id)
		: btwModelKey(defaultModel.provider, defaultModel.id);
	const nextOverrides = { ...(tab.thinkingLevelOverrides ?? {}) };
	if (activeKey) {
		if (thinkingLevelOverride) nextOverrides[activeKey] = thinkingLevelOverride;
		else delete nextOverrides[activeKey];
	}
	return {
		...tab,
		thinkingLevelOverride,
		thinkingLevelOverrides: Object.keys(nextOverrides).length > 0 ? nextOverrides : undefined,
	};
}

export function applyBtwStreamEvent(
	ex: BtwExchange,
	event: BtwStreamEvent,
): { next: BtwExchange; throttle: boolean } | null {
	switch (event.type) {
		case "start":
			return { next: { ...ex, startedAt: event.startedAt }, throttle: false };
		case "trace_step":
			return {
				next: { ...ex, traceSteps: [...(ex.traceSteps ?? []).filter((step) => step.id !== event.step.id), event.step] },
				throttle: false,
			};
		case "refs":
			return { next: { ...ex, refs: event.refs }, throttle: false };
		case "thinking_delta":
			return { next: { ...ex, thinking: `${ex.thinking ?? ""}${event.delta}` }, throttle: true };
		case "text_delta":
			return { next: { ...ex, answer: `${ex.answer}${event.delta}` }, throttle: true };
		default:
			return null;
	}
}
