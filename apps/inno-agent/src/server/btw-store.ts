import { join } from "node:path";
import {
	getFileRevision,
	getFileRevisionAsync,
	hasPendingJsonWrite,
	readJson,
	readJsonAsync,
	scheduleJsonUpdate,
} from "../storage/file-store.js";
import type { BtwReference, BtwTraceStepState } from "./btw-investigator.js";
import type { ModelSwitchNotice, TurnModelConfig } from "../shared/session-model.js";

export const BTW_STATE_VERSION = 1 as const;
export const GLOBAL_BTW_SESSION_ID = "__global__";
export const BTW_INTERRUPTED_ERROR = "回答在应用关闭时中断，请重试";

export type BtwExchangeStatus = "pending" | "done" | "error";

export interface BtwExchangeState {
	id: string;
	question: string;
	answer: string;
	thinking?: string;
	startedAt?: string;
	finishedAt?: string;
	status: BtwExchangeStatus;
	error?: string;
	broughtBack?: boolean;
	traceSteps?: BtwTraceStepState[];
	refs?: BtwReference[];
	modelConfig?: TurnModelConfig;
	modelSwitch?: ModelSwitchNotice;
}

export interface BtwTabState {
	id: string;
	number: number;
	draft: string;
	scrollTop: number;
	exchanges: BtwExchangeState[];
	scope?: "session" | "global";
	investigate?: boolean;
	modelOverride?: { provider: string; id: string } | null;
	thinkingLevelOverride?: string | null;
}

export interface BtwSessionState {
	nextTabNumber: number;
	activeTabId: string | null;
	tabs: BtwTabState[];
}

export interface BtwWindowGeometry {
	x: number;
	y: number;
	width: number;
	height: number;
}

export interface BtwPersistedState {
	version: typeof BTW_STATE_VERSION;
	window: BtwWindowGeometry;
	windowInitialized: boolean;
	minimized: boolean;
	docked?: boolean;
	sessions: Record<string, BtwSessionState>;
}

export interface BtwStateResponse {
	session: BtwSessionState;
	window: BtwWindowGeometry;
	windowInitialized: boolean;
	minimized: boolean;
	docked?: boolean;
}

const DEFAULT_WINDOW: BtwWindowGeometry = {
	x: 0,
	y: 0,
	width: 520,
	height: 420,
};

let cache = new Map<string, { revision: string; state: BtwPersistedState }>();

export function btwStatePath(dataDir: string): string {
	return join(dataDir, "sessions", "btw.json");
}

function defaultSession(): BtwSessionState {
	return { nextTabNumber: 1, activeTabId: null, tabs: [] };
}

function defaultState(): BtwPersistedState {
	return {
		version: BTW_STATE_VERSION,
		window: { ...DEFAULT_WINDOW },
		windowInitialized: false,
		minimized: false,
		sessions: {},
	};
}

function finiteNumber(value: unknown, fallback: number): number {
	return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function normalizeModelConfig(raw: unknown): TurnModelConfig | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const item = raw as Record<string, unknown>;
	const provider = typeof item.provider === "string" && item.provider ? item.provider : undefined;
	const modelId = typeof item.modelId === "string" && item.modelId ? item.modelId : undefined;
	const thinkingLevel = typeof item.thinkingLevel === "string" && item.thinkingLevel ? item.thinkingLevel : undefined;
	if (!provider && !modelId && !thinkingLevel) return undefined;
	return {
		...(provider ? { provider } : {}),
		...(modelId ? { modelId } : {}),
		...(thinkingLevel ? { thinkingLevel } : {}),
	};
}

function normalizeModelSwitch(raw: unknown): ModelSwitchNotice | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const item = raw as Record<string, unknown>;
	const fromProvider = typeof item.fromProvider === "string" && item.fromProvider ? item.fromProvider : undefined;
	const fromModelId = typeof item.fromModelId === "string" && item.fromModelId ? item.fromModelId : undefined;
	const fromThinkingLevel = typeof item.fromThinkingLevel === "string" && item.fromThinkingLevel ? item.fromThinkingLevel : undefined;
	const toProvider = typeof item.toProvider === "string" && item.toProvider ? item.toProvider : undefined;
	const toModelId = typeof item.toModelId === "string" && item.toModelId ? item.toModelId : undefined;
	const toThinkingLevel = typeof item.toThinkingLevel === "string" && item.toThinkingLevel ? item.toThinkingLevel : undefined;
	if (!fromModelId && !toModelId && !fromThinkingLevel && !toThinkingLevel) return undefined;
	return {
		...(fromProvider ? { fromProvider } : {}),
		...(fromModelId ? { fromModelId } : {}),
		...(fromThinkingLevel ? { fromThinkingLevel } : {}),
		...(toProvider ? { toProvider } : {}),
		...(toModelId ? { toModelId } : {}),
		...(toThinkingLevel ? { toThinkingLevel } : {}),
	};
}

function normalizeExchange(raw: unknown, restorePending: boolean): BtwExchangeState | null {
	if (!raw || typeof raw !== "object") return null;
	const item = raw as Record<string, unknown>;
	const id = typeof item.id === "string" && item.id ? item.id : "";
	const question = typeof item.question === "string" ? item.question : "";
	const answer = typeof item.answer === "string" ? item.answer : "";
	const status = item.status === "pending" || item.status === "done" || item.status === "error"
		? item.status
		: null;
	if (!id || !question || !status) return null;

	const interrupted = restorePending && status === "pending";
	const modelConfig = normalizeModelConfig(item.modelConfig);
	const modelSwitch = normalizeModelSwitch(item.modelSwitch);
	return {
		id,
		question,
		answer,
		...(typeof item.thinking === "string" && item.thinking ? { thinking: item.thinking } : {}),
		...(typeof item.startedAt === "string" && item.startedAt ? { startedAt: item.startedAt } : {}),
		...(typeof item.finishedAt === "string" && item.finishedAt ? { finishedAt: item.finishedAt } : {}),
		status: interrupted ? "error" : status,
		...(typeof item.error === "string" && item.error ? { error: item.error } : {}),
		...(interrupted ? { error: BTW_INTERRUPTED_ERROR } : {}),
		...(item.broughtBack === true ? { broughtBack: true } : {}),
		...(Array.isArray(item.traceSteps) && item.traceSteps.length > 0 ? { traceSteps: item.traceSteps as BtwTraceStepState[] } : {}),
		...(Array.isArray(item.refs) && item.refs.length > 0 ? { refs: item.refs as BtwReference[] } : {}),
		...(modelConfig ? { modelConfig } : {}),
		...(modelSwitch ? { modelSwitch } : {}),
	};
}

function normalizeTab(raw: unknown, restorePending: boolean): BtwTabState | null {
	if (!raw || typeof raw !== "object") return null;
	const item = raw as Record<string, unknown>;
	const id = typeof item.id === "string" && item.id ? item.id : "";
	const number = finiteNumber(item.number, 0);
	if (!id || number < 1) return null;
	const rawExchanges = Array.isArray(item.exchanges) ? item.exchanges : [];
	const rawModel = item.modelOverride && typeof item.modelOverride === "object" ? item.modelOverride as Record<string, unknown> : null;
	const modelOverride = rawModel && typeof rawModel.provider === "string" && typeof rawModel.id === "string" && rawModel.provider && rawModel.id
		? { provider: rawModel.provider, id: rawModel.id }
		: undefined;
	return {
		id,
		number: Math.floor(number),
		draft: typeof item.draft === "string" ? item.draft : "",
		scrollTop: Math.max(0, finiteNumber(item.scrollTop, 0)),
		exchanges: rawExchanges
			.map((exchange) => normalizeExchange(exchange, restorePending))
			.filter((exchange): exchange is BtwExchangeState => exchange !== null),
		...(item.scope === "global" || item.scope === "session" ? { scope: item.scope } : {}),
		...(typeof item.investigate === "boolean" ? { investigate: item.investigate } : {}),
		...(modelOverride ? { modelOverride } : {}),
		...(typeof item.thinkingLevelOverride === "string" && item.thinkingLevelOverride ? { thinkingLevelOverride: item.thinkingLevelOverride } : {}),
	};
}

function normalizeSession(raw: unknown, restorePending: boolean): BtwSessionState {
	if (!raw || typeof raw !== "object") return defaultSession();
	const item = raw as Record<string, unknown>;
	// Compact persisted tab numbers to 1..N so legacy sessions with inflated
	// counters self-heal on load instead of showing stale high numbers.
	const tabs = (Array.isArray(item.tabs) ? item.tabs : [])
		.map((tab) => normalizeTab(tab, restorePending))
		.filter((tab): tab is BtwTabState => tab !== null)
		.map((tab, index) => ({ ...tab, number: index + 1 }));
	const activeTabId = typeof item.activeTabId === "string" && tabs.some((tab) => tab.id === item.activeTabId)
		? item.activeTabId
		: (tabs[0]?.id ?? null);
	return {
		nextTabNumber: tabs.length + 1,
		activeTabId,
		tabs,
	};
}

function normalizeState(raw: unknown, restorePending: boolean): BtwPersistedState {
	const base = defaultState();
	if (!raw || typeof raw !== "object") return base;
	const item = raw as Record<string, unknown>;
	const rawWindow = item.window && typeof item.window === "object"
		? item.window as Record<string, unknown>
		: {};
	const sessions: Record<string, BtwSessionState> = {};
	if (item.sessions && typeof item.sessions === "object") {
		for (const [sessionId, session] of Object.entries(item.sessions as Record<string, unknown>)) {
			if (sessionId) sessions[sessionId] = normalizeSession(session, restorePending);
		}
	}
	return {
		version: BTW_STATE_VERSION,
		window: {
			x: finiteNumber(rawWindow.x, base.window.x),
			y: finiteNumber(rawWindow.y, base.window.y),
			width: Math.max(1, finiteNumber(rawWindow.width, base.window.width)),
			height: Math.max(1, finiteNumber(rawWindow.height, base.window.height)),
		},
		windowInitialized: item.windowInitialized === true,
		minimized: item.minimized === true,
		docked: item.docked === true,
		sessions,
	};
}

function read(dataDir: string): BtwPersistedState {
	const key = btwStatePath(dataDir);
	const diskRev = getFileRevision(key);
	const cached = cache.get(key);
	if (cached && (hasPendingJsonWrite(key) || cached.revision === diskRev)) {
		return cached.state;
	}
	const loaded = normalizeState(readJson<unknown>(key, null), true);
	cache.set(key, { revision: diskRev, state: loaded });
	return loaded;
}

async function readAsync(dataDir: string): Promise<BtwPersistedState> {
	const key = btwStatePath(dataDir);
	const diskRev = await getFileRevisionAsync(key);
	const cached = cache.get(key);
	if (cached && (hasPendingJsonWrite(key) || cached.revision === diskRev)) {
		return cached.state;
	}
	const loaded = normalizeState(await readJsonAsync<unknown>(key, null), true);
	if (!hasPendingJsonWrite(key)) {
		cache.set(key, { revision: diskRev, state: loaded });
	}
	return cache.get(key)?.state ?? loaded;
}

function formatBtwResponse(state: BtwPersistedState, sessionId: string): BtwStateResponse {
	return {
		session: state.sessions[sessionId] ?? defaultSession(),
		window: { ...state.window },
		windowInitialized: state.windowInitialized,
		minimized: state.minimized,
		...(state.docked === true ? { docked: true } : {}),
	};
}

function mutateBtwStateWithBase(
	key: string,
	base: BtwPersistedState,
	revisionHint: string,
	updater: (current: BtwPersistedState) => BtwPersistedState,
): BtwPersistedState {
	const next = updater(base);
	cache.set(key, { revision: revisionHint, state: next });
	void scheduleJsonUpdate<BtwPersistedState>(
		key,
		defaultState(),
		(diskRaw) => updater(normalizeState(diskRaw, false)),
		(merged) => {
			if (cache.has(key)) {
				cache.set(key, { revision: getFileRevision(key), state: merged });
			}
		},
	);
	return next;
}

function mutateBtwState(
	dataDir: string,
	updater: (current: BtwPersistedState) => BtwPersistedState,
): BtwPersistedState {
	const key = btwStatePath(dataDir);
	const current = read(dataDir);
	const currentRev = cache.get(key)?.revision ?? getFileRevision(key);
	return mutateBtwStateWithBase(key, current, currentRev, updater);
}

function applyBtwStateInput(state: BtwPersistedState, sessionId: string, input: BtwStateResponse): BtwPersistedState {
	const normalizedSession = normalizeSession(input.session, false);
	return {
		...state,
		window: {
			x: finiteNumber(input.window.x, state.window.x),
			y: finiteNumber(input.window.y, state.window.y),
			width: Math.max(1, finiteNumber(input.window.width, state.window.width)),
			height: Math.max(1, finiteNumber(input.window.height, state.window.height)),
		},
		windowInitialized: input.windowInitialized === true,
		minimized: input.minimized === true,
		docked: input.docked === true,
		sessions: {
			...state.sessions,
			[sessionId]: normalizedSession,
		},
	};
}

export function readBtwState(dataDir: string, sessionId: string): BtwStateResponse {
	return formatBtwResponse(read(dataDir), sessionId);
}

export async function readBtwStateAsync(dataDir: string, sessionId: string): Promise<BtwStateResponse> {
	return formatBtwResponse(await readAsync(dataDir), sessionId);
}

export function writeBtwState(dataDir: string, sessionId: string, input: BtwStateResponse): BtwStateResponse {
	const next = mutateBtwState(dataDir, (state) => applyBtwStateInput(state, sessionId, input));
	return formatBtwResponse(next, sessionId);
}

export async function writeBtwStateAsync(
	dataDir: string,
	sessionId: string,
	input: BtwStateResponse,
): Promise<BtwStateResponse> {
	const key = btwStatePath(dataDir);
	const current = await readAsync(dataDir);
	const currentRev = cache.get(key)?.revision ?? await getFileRevisionAsync(key);
	const next = mutateBtwStateWithBase(key, current, currentRev, (state) => applyBtwStateInput(state, sessionId, input));
	return formatBtwResponse(next, sessionId);
}

export function clearSessionBtw(dataDir: string, sessionId: string): void {
	const state = read(dataDir);
	if (!(sessionId in state.sessions)) return;
	mutateBtwState(dataDir, (current) => {
		if (!(sessionId in current.sessions)) return current;
		const sessions = { ...current.sessions };
		delete sessions[sessionId];
		return { ...current, sessions };
	});
}

export async function clearSessionBtwAsync(dataDir: string, sessionId: string): Promise<void> {
	const key = btwStatePath(dataDir);
	const state = await readAsync(dataDir);
	if (!(sessionId in state.sessions)) return;
	const currentRev = cache.get(key)?.revision ?? await getFileRevisionAsync(key);
	mutateBtwStateWithBase(key, state, currentRev, (current) => {
		if (!(sessionId in current.sessions)) return current;
		const sessions = { ...current.sessions };
		delete sessions[sessionId];
		return { ...current, sessions };
	});
}

export function resetBtwStoreForTests(): void {
	cache = new Map<string, { revision: string; state: BtwPersistedState }>();
}
