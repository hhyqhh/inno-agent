import { createHash } from "node:crypto";
import { unlink } from "node:fs/promises";
import { join } from "node:path";
import {
	flushJsonWrite,
	getFileRevision,
	getFileRevisionAsync,
	hasPendingJsonWrite,
	readJson,
	readJsonAsync,
	scheduleJsonUpdate,
	scheduleJsonWrite,
	updateJsonLockedAsync,
} from "../storage/file-store.js";
import type { BtwReference, BtwTraceStepState } from "./btw-investigator.js";
import type { ModelSwitchNotice, TurnModelConfig } from "../shared/session-model.js";
import { resolveContainedPath, resolveContainedPathAsync } from "../utils/path-safety.js";
import { THINKING_LEVELS } from "../shared/thinking-settings.js";

const BTW_STATE_VERSION = 1 as const;
export const GLOBAL_BTW_SESSION_ID = "__global__";
export const BTW_INTERRUPTED_ERROR = "回答在应用关闭时中断，请重试";
export const MAX_CACHED_BTW_SESSIONS = 32;

type BtwExchangeStatus = "pending" | "done" | "error";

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
	thinkingLevelOverrides?: Record<string, string>;
}

export interface BtwSessionState {
	nextTabNumber: number;
	activeTabId: string | null;
	tabs: BtwTabState[];
}

interface BtwWindowGeometry {
	x: number;
	y: number;
	width: number;
	height: number;
}

interface BtwGlobalState {
	version: typeof BTW_STATE_VERSION;
	window: BtwWindowGeometry;
	windowInitialized: boolean;
	minimized: boolean;
	docked: boolean;
}

interface BtwPersistedState extends BtwGlobalState {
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

const globalCache = new Map<string, { revision: string; global: BtwGlobalState }>();
const sessionCache = new Map<string, { revision: string; state: BtwSessionState }>();
const deletedSessionPaths = new Set<string>();
const sessionWriteGen = new Map<string, number>();

function safeShardFileName(sessionId: string): string {
	const slug = sessionId.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "_").slice(0, 48) || "session";
	const hash = createHash("sha256").update(sessionId).digest("hex").slice(0, 16);
	return `${slug}-${hash}.json`;
}

/** Legacy monolithic sidecar path (`<dataDir>/sessions/btw.json`), retained for auto-migration. */
export function btwStatePath(dataDir: string): string {
	return join(dataDir, "sessions", "btw.json");
}

export function btwGlobalStatePath(dataDir: string): string {
	return join(dataDir, "sessions", "btw-global.json");
}

function btwSessionDir(dataDir: string): string {
	return join(dataDir, "sessions", "btw");
}

export function btwSessionStatePath(dataDir: string, sessionId: string): string {
	const resolved = resolveContainedPath(btwSessionDir(dataDir), safeShardFileName(sessionId));
	if (!resolved) {
		throw new Error("Invalid btw session shard path");
	}
	return resolved;
}

async function btwSessionStatePathAsync(dataDir: string, sessionId: string): Promise<string> {
	const resolved = await resolveContainedPathAsync(btwSessionDir(dataDir), safeShardFileName(sessionId));
	if (!resolved) {
		throw new Error("Invalid btw session shard path");
	}
	return resolved;
}

function defaultSession(): BtwSessionState {
	return { nextTabNumber: 1, activeTabId: null, tabs: [] };
}

function defaultGlobal(): BtwGlobalState {
	return {
		version: BTW_STATE_VERSION,
		window: { ...DEFAULT_WINDOW },
		windowInitialized: false,
		minimized: false,
		docked: false,
	};
}

function defaultState(): BtwPersistedState {
	return {
		...defaultGlobal(),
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

const UNSAFE_BTW_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const VALID_THINKING_LEVELS = new Set<string>(THINKING_LEVELS);

export function normalizeBtwThinkingLevelOverrides(raw: unknown): Record<string, string> | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
		if (!key || UNSAFE_BTW_KEYS.has(key) || typeof value !== "string" || !VALID_THINKING_LEVELS.has(value)) continue;
		out[key] = value;
	}
	return Object.keys(out).length > 0 ? out : undefined;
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
	const thinkingLevelOverrides = normalizeBtwThinkingLevelOverrides(item.thinkingLevelOverrides);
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
		...(thinkingLevelOverrides ? { thinkingLevelOverrides } : {}),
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

function normalizeGlobal(raw: unknown): BtwGlobalState {
	const base = defaultGlobal();
	if (!raw || typeof raw !== "object") return base;
	const item = raw as Record<string, unknown>;
	const rawWindow = item.window && typeof item.window === "object"
		? item.window as Record<string, unknown>
		: {};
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
	};
}

function normalizeState(raw: unknown, restorePending: boolean): BtwPersistedState {
	const base = defaultState();
	if (!raw || typeof raw !== "object") return base;
	const item = raw as Record<string, unknown>;
	const sessions: Record<string, BtwSessionState> = {};
	if (item.sessions && typeof item.sessions === "object") {
		for (const [sessionId, session] of Object.entries(item.sessions as Record<string, unknown>)) {
			if (sessionId) sessions[sessionId] = normalizeSession(session, restorePending);
		}
	}
	return {
		...normalizeGlobal(raw),
		sessions,
	};
}

function globalFieldsEqual(a: BtwGlobalState, b: BtwGlobalState): boolean {
	return a.window.x === b.window.x
		&& a.window.y === b.window.y
		&& a.window.width === b.window.width
		&& a.window.height === b.window.height
		&& a.windowInitialized === b.windowInitialized
		&& a.minimized === b.minimized
		&& a.docked === b.docked;
}

function getCachedSession(shardPath: string): { revision: string; state: BtwSessionState } | undefined {
	const cached = sessionCache.get(shardPath);
	if (!cached) return undefined;
	sessionCache.delete(shardPath);
	sessionCache.set(shardPath, cached);
	return cached;
}

function setCachedSession(shardPath: string, value: { revision: string; state: BtwSessionState }): void {
	sessionCache.delete(shardPath);
	while (sessionCache.size >= MAX_CACHED_BTW_SESSIONS) {
		const oldest = sessionCache.keys().next().value;
		if (oldest === undefined) break;
		sessionCache.delete(oldest);
	}
	sessionCache.set(shardPath, value);
}

function nextSessionGen(shardPath: string): number {
	const next = (sessionWriteGen.get(shardPath) ?? 0) + 1;
	sessionWriteGen.set(shardPath, next);
	if (sessionWriteGen.size > MAX_CACHED_BTW_SESSIONS * 4) {
		for (const key of sessionWriteGen.keys()) {
			if (!sessionCache.has(key) && !deletedSessionPaths.has(key)) {
				sessionWriteGen.delete(key);
			}
			if (sessionWriteGen.size <= MAX_CACHED_BTW_SESSIONS * 2) break;
		}
	}
	return next;
}

function persistGlobal(globalPath: string, nextGlobal: BtwGlobalState): void {
	globalCache.set(globalPath, { revision: globalCache.get(globalPath)?.revision ?? "missing", global: nextGlobal });
	void scheduleJsonWrite<BtwGlobalState>(globalPath, nextGlobal, { compact: true }).then(() => {
		if (globalCache.get(globalPath)?.global === nextGlobal) {
			globalCache.set(globalPath, { revision: getFileRevision(globalPath), global: nextGlobal });
		}
	});
}

function removeLegacySession(dataDir: string, sessionId: string, globalPath: string): void {
	const legacyPath = btwStatePath(dataDir);
	void scheduleJsonUpdate<BtwPersistedState>(
		legacyPath,
		defaultState(),
		(diskRaw) => {
			const normalized = normalizeState(diskRaw, false);
			if (!(sessionId in normalized.sessions)) return normalized;
			const sessions = { ...normalized.sessions };
			delete sessions[sessionId];
			return { ...normalized, sessions };
		},
		(merged) => {
			if (Object.keys(merged.sessions).length === 0) {
				void flushJsonWrite(globalPath).then(() => unlink(legacyPath).catch(() => {}));
			}
		},
		{ compact: true },
	);
}

async function removeLegacySessionAsync(dataDir: string, sessionId: string, globalPath: string): Promise<void> {
	const legacyPath = btwStatePath(dataDir);
	const merged = await updateJsonLockedAsync<BtwPersistedState>(
		legacyPath,
		defaultState(),
		(diskRaw) => {
			const normalized = normalizeState(diskRaw, false);
			if (!(sessionId in normalized.sessions)) return normalized;
			const sessions = { ...normalized.sessions };
			delete sessions[sessionId];
			return { ...normalized, sessions };
		},
		{ compact: true },
	);
	if (Object.keys(merged.sessions).length === 0) {
		await flushJsonWrite(globalPath);
		await unlink(legacyPath).catch(() => {});
	}
}

function readGlobal(dataDir: string): BtwGlobalState {
	const globalPath = btwGlobalStatePath(dataDir);
	const diskRev = getFileRevision(globalPath);
	const cached = globalCache.get(globalPath);
	if (cached && (hasPendingJsonWrite(globalPath) || cached.revision === diskRev)) {
		return cached.global;
	}
	if (diskRev !== "missing") {
		const loaded = normalizeGlobal(readJson<unknown>(globalPath, null));
		globalCache.set(globalPath, { revision: diskRev, global: loaded });
		return loaded;
	}
	const legacyPath = btwStatePath(dataDir);
	if (getFileRevision(legacyPath) !== "missing") {
		const legacyRaw = readJson<unknown>(legacyPath, null);
		if (legacyRaw && typeof legacyRaw === "object") {
			const loaded = normalizeGlobal(legacyRaw);
			persistGlobal(globalPath, loaded);
			return loaded;
		}
	}
	const fallback = defaultGlobal();
	globalCache.set(globalPath, { revision: "missing", global: fallback });
	return fallback;
}

async function readGlobalAsync(dataDir: string): Promise<BtwGlobalState> {
	const globalPath = btwGlobalStatePath(dataDir);
	const diskRev = await getFileRevisionAsync(globalPath);
	const cached = globalCache.get(globalPath);
	if (cached && (hasPendingJsonWrite(globalPath) || cached.revision === diskRev)) {
		return cached.global;
	}
	if (diskRev !== "missing") {
		const loaded = normalizeGlobal(await readJsonAsync<unknown>(globalPath, null));
		if (!hasPendingJsonWrite(globalPath)) {
			globalCache.set(globalPath, { revision: diskRev, global: loaded });
		}
		return globalCache.get(globalPath)?.global ?? loaded;
	}
	const legacyPath = btwStatePath(dataDir);
	if ((await getFileRevisionAsync(legacyPath)) !== "missing") {
		const legacyRaw = await readJsonAsync<unknown>(legacyPath, null);
		if (legacyRaw && typeof legacyRaw === "object" && !hasPendingJsonWrite(globalPath)) {
			const loaded = normalizeGlobal(legacyRaw);
			persistGlobal(globalPath, loaded);
			return loaded;
		}
	}
	const fallback = defaultGlobal();
	if (!hasPendingJsonWrite(globalPath)) {
		globalCache.set(globalPath, { revision: "missing", global: fallback });
	}
	return globalCache.get(globalPath)?.global ?? fallback;
}

function readSession(dataDir: string, sessionId: string, globalState: BtwGlobalState): BtwSessionState {
	const shardPath = btwSessionStatePath(dataDir, sessionId);
	if (deletedSessionPaths.has(shardPath)) return defaultSession();
	const diskRev = getFileRevision(shardPath);
	const cached = getCachedSession(shardPath);
	if (cached && (hasPendingJsonWrite(shardPath) || cached.revision === diskRev)) {
		return cached.state;
	}
	if (diskRev !== "missing") {
		const loaded = normalizeSession(readJson<unknown>(shardPath, null), true);
		setCachedSession(shardPath, { revision: diskRev, state: loaded });
		return loaded;
	}
	// Auto-migrate session tabs from legacy monolithic btw.json when shard is absent.
	const legacyPath = btwStatePath(dataDir);
	if (getFileRevision(legacyPath) !== "missing") {
		const legacyRaw = readJson<unknown>(legacyPath, null);
		if (legacyRaw && typeof legacyRaw === "object") {
			const legacySessions = (legacyRaw as { sessions?: unknown }).sessions;
			if (legacySessions && typeof legacySessions === "object" && Object.hasOwn(legacySessions, sessionId)) {
				const migrated = normalizeSession((legacySessions as Record<string, unknown>)[sessionId], true);
				setCachedSession(shardPath, { revision: "missing", state: migrated });
				const globalPath = btwGlobalStatePath(dataDir);
				if (getFileRevision(globalPath) === "missing" && !hasPendingJsonWrite(globalPath)) {
					persistGlobal(globalPath, globalState);
				}
				void scheduleJsonWrite<BtwSessionState>(shardPath, migrated, { compact: true });
				removeLegacySession(dataDir, sessionId, globalPath);
				return migrated;
			}
		}
	}
	const empty = defaultSession();
	setCachedSession(shardPath, { revision: "missing", state: empty });
	return empty;
}

async function readSessionAsync(dataDir: string, sessionId: string, globalState: BtwGlobalState): Promise<BtwSessionState> {
	const shardPath = await btwSessionStatePathAsync(dataDir, sessionId);
	if (deletedSessionPaths.has(shardPath)) return defaultSession();
	const diskRev = await getFileRevisionAsync(shardPath);
	const cached = getCachedSession(shardPath);
	if (cached && (hasPendingJsonWrite(shardPath) || cached.revision === diskRev)) {
		return cached.state;
	}
	if (diskRev !== "missing") {
		const loaded = normalizeSession(await readJsonAsync<unknown>(shardPath, null), true);
		if (!deletedSessionPaths.has(shardPath) && !hasPendingJsonWrite(shardPath)) {
			setCachedSession(shardPath, { revision: diskRev, state: loaded });
		}
		return getCachedSession(shardPath)?.state ?? loaded;
	}
	const legacyPath = btwStatePath(dataDir);
	if ((await getFileRevisionAsync(legacyPath)) !== "missing") {
		const legacyRaw = await readJsonAsync<unknown>(legacyPath, null);
		if (legacyRaw && typeof legacyRaw === "object") {
			const legacySessions = (legacyRaw as { sessions?: unknown }).sessions;
			if (
				legacySessions
				&& typeof legacySessions === "object"
				&& Object.hasOwn(legacySessions, sessionId)
				&& !deletedSessionPaths.has(shardPath)
			) {
				const migrated = normalizeSession((legacySessions as Record<string, unknown>)[sessionId], true);
				if (!hasPendingJsonWrite(shardPath)) {
					setCachedSession(shardPath, { revision: "missing", state: migrated });
					const globalPath = btwGlobalStatePath(dataDir);
					if ((await getFileRevisionAsync(globalPath)) === "missing" && !hasPendingJsonWrite(globalPath)) {
						persistGlobal(globalPath, globalState);
					}
					void scheduleJsonWrite<BtwSessionState>(shardPath, migrated, { compact: true });
					removeLegacySession(dataDir, sessionId, globalPath);
				}
				return getCachedSession(shardPath)?.state ?? migrated;
			}
		}
	}
	const empty = defaultSession();
	if (!deletedSessionPaths.has(shardPath) && !hasPendingJsonWrite(shardPath)) {
		setCachedSession(shardPath, { revision: "missing", state: empty });
	}
	return empty;
}

function formatBtwResponse(globalState: BtwGlobalState, session: BtwSessionState): BtwStateResponse {
	return {
		session,
		window: { ...globalState.window },
		windowInitialized: globalState.windowInitialized,
		minimized: globalState.minimized,
		...(globalState.docked === true ? { docked: true } : {}),
	};
}

function normalizeGlobalFromInput(current: BtwGlobalState, input: BtwStateResponse): BtwGlobalState {
	return {
		version: BTW_STATE_VERSION,
		window: {
			x: finiteNumber(input.window.x, current.window.x),
			y: finiteNumber(input.window.y, current.window.y),
			width: Math.max(1, finiteNumber(input.window.width, current.window.width)),
			height: Math.max(1, finiteNumber(input.window.height, current.window.height)),
		},
		windowInitialized: input.windowInitialized === true,
		minimized: input.minimized === true,
		docked: input.docked === true,
	};
}

function writeSessionShard(shardPath: string, nextSession: BtwSessionState, revisionHint: string): void {
	deletedSessionPaths.delete(shardPath);
	const writeGen = nextSessionGen(shardPath);
	setCachedSession(shardPath, { revision: revisionHint, state: nextSession });
	void scheduleJsonWrite<BtwSessionState>(shardPath, nextSession, { compact: true }).then(() => {
		if (sessionWriteGen.get(shardPath) === writeGen && !deletedSessionPaths.has(shardPath)) {
			setCachedSession(shardPath, { revision: getFileRevision(shardPath), state: nextSession });
		}
	});
}

export function readBtwState(dataDir: string, sessionId: string): BtwStateResponse {
	const globalState = readGlobal(dataDir);
	const session = readSession(dataDir, sessionId, globalState);
	return formatBtwResponse(globalState, session);
}

export async function readBtwStateAsync(dataDir: string, sessionId: string): Promise<BtwStateResponse> {
	const globalState = await readGlobalAsync(dataDir);
	const session = await readSessionAsync(dataDir, sessionId, globalState);
	return formatBtwResponse(globalState, session);
}

export function writeBtwState(dataDir: string, sessionId: string, input: BtwStateResponse): BtwStateResponse {
	const globalPath = btwGlobalStatePath(dataDir);
	const currentGlobal = readGlobal(dataDir);
	const nextGlobal = normalizeGlobalFromInput(currentGlobal, input);
	if (!globalFieldsEqual(currentGlobal, nextGlobal) || getFileRevision(globalPath) === "missing") {
		persistGlobal(globalPath, nextGlobal);
	}
	const shardPath = btwSessionStatePath(dataDir, sessionId);
	const nextSession = normalizeSession(input.session, false);
	const revHint = getCachedSession(shardPath)?.revision ?? getFileRevision(shardPath);
	writeSessionShard(shardPath, nextSession, revHint);
	return formatBtwResponse(nextGlobal, nextSession);
}

export async function writeBtwStateAsync(
	dataDir: string,
	sessionId: string,
	input: BtwStateResponse,
): Promise<BtwStateResponse> {
	const globalPath = btwGlobalStatePath(dataDir);
	const currentGlobal = await readGlobalAsync(dataDir);
	const nextGlobal = normalizeGlobalFromInput(currentGlobal, input);
	if (!globalFieldsEqual(currentGlobal, nextGlobal) || (await getFileRevisionAsync(globalPath)) === "missing") {
		persistGlobal(globalPath, nextGlobal);
	}
	const shardPath = await btwSessionStatePathAsync(dataDir, sessionId);
	const nextSession = normalizeSession(input.session, false);
	const revHint = getCachedSession(shardPath)?.revision ?? await getFileRevisionAsync(shardPath);
	writeSessionShard(shardPath, nextSession, revHint);
	return formatBtwResponse(nextGlobal, nextSession);
}

export function clearSessionBtw(dataDir: string, sessionId: string): void {
	if (!sessionId) return;
	const shardPath = btwSessionStatePath(dataDir, sessionId);
	const deleteGen = nextSessionGen(shardPath);
	deletedSessionPaths.add(shardPath);
	sessionCache.delete(shardPath);
	void flushJsonWrite(shardPath).then(async () => {
		if (sessionWriteGen.get(shardPath) !== deleteGen) return;
		await unlink(shardPath).catch(() => {});
		if (sessionWriteGen.get(shardPath) === deleteGen) {
			deletedSessionPaths.delete(shardPath);
		}
	});
	if (getFileRevision(btwStatePath(dataDir)) !== "missing") {
		removeLegacySession(dataDir, sessionId, btwGlobalStatePath(dataDir));
	}
}

export async function clearSessionBtwAsync(dataDir: string, sessionId: string): Promise<void> {
	if (!sessionId) return;
	const shardPath = await btwSessionStatePathAsync(dataDir, sessionId);
	const deleteGen = nextSessionGen(shardPath);
	deletedSessionPaths.add(shardPath);
	sessionCache.delete(shardPath);
	await flushJsonWrite(shardPath);
	if (sessionWriteGen.get(shardPath) === deleteGen) {
		await unlink(shardPath).catch(() => {});
		if (sessionWriteGen.get(shardPath) === deleteGen) {
			deletedSessionPaths.delete(shardPath);
		}
	}
	if ((await getFileRevisionAsync(btwStatePath(dataDir))) !== "missing") {
		await removeLegacySessionAsync(dataDir, sessionId, btwGlobalStatePath(dataDir));
	}
}

export function resetBtwStoreForTests(): void {
	globalCache.clear();
	sessionCache.clear();
	deletedSessionPaths.clear();
	sessionWriteGen.clear();
}

export function getBtwCacheStatsForTests(): { sessions: number; globals: number } {
	return { sessions: sessionCache.size, globals: globalCache.size };
}
