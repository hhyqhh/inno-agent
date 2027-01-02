import { create } from "zustand";
import {
	fetchSubagentOverview,
	fetchSubagentRunDetail,
	steerSubagentRun,
	stopSubagentRun,
	subscribeSubagentStream,
	type SubagentOverviewPayload,
} from "../api/subagents.js";
import type {
	SubagentCompletion,
	SubagentRunDetail,
	SubagentTabView,
	SubagentRunStatus,
	SubagentSessionOverview,
} from "../types/subagent.js";
import { isActiveSubagent, isRealSubagentRunId, normalizeSubagentStatus, scrubClientHostPaths } from "../utils/subagent-projection.js";
import { readCompletions, resolveRunStatus, terminalStatus } from "../utils/subagent-status.js";
import { subagentTabKey } from "./workspace-store-types.js";

export interface SubagentOpenTab {
	key: string;
	sessionId: string;
	runId: string;
	childId?: string;
	index?: number;
	agent: string;
	label?: string;
}

export interface SubagentDetailState {
	view?: SubagentTabView;
	detail: SubagentRunDetail | null;
	loading: boolean;
	error: string | null;
	updatedAt: number | null;
	actionBusy: boolean;
	steerNotice: string | null;
}

const EMPTY_DETAIL: SubagentDetailState = {
	detail: null,
	loading: false,
	error: null,
	updatedAt: null,
	actionBusy: false,
	steerNotice: null,
};

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function parseDetailResponse(
	runId: string,
	raw: unknown,
	fallback: { childId?: string; index?: number; agent?: string; label?: string },
): SubagentRunDetail {
	const rec = asRecord(raw) ?? {};
	const details = asRecord(rec.details) ?? {};
	const rawModel = asRecord(rec.resolvedModel ?? details.resolvedModel);
	const resolvedModel = rawModel && (typeof rawModel.provider === "string" || typeof rawModel.model === "string")
		? {
			...(typeof rawModel.provider === "string" ? { provider: rawModel.provider } : {}),
			...(typeof rawModel.model === "string" ? { model: rawModel.model } : {}),
		}
		: undefined;
	const rawTokens = asRecord(details.totalTokens ?? rec.totalTokens ?? details.tokens);
	const tokens = rawTokens
		? {
			input: typeof rawTokens.input === "number" ? rawTokens.input : 0,
			output: typeof rawTokens.output === "number" ? rawTokens.output : 0,
			total: typeof rawTokens.total === "number" ? rawTokens.total : 0,
		}
		: undefined;
	const notFound = rec.notFound === true || details.notFound === true;
	const statusRaw = notFound ? "stopped" : (rec.state ?? rec.status ?? details.state ?? details.status);
	const status: SubagentRunStatus | undefined = typeof statusRaw === "string"
		? normalizeSubagentStatus(statusRaw)
		: undefined;
	const steps = Array.isArray(details.steps)
		? details.steps
		: Array.isArray(rec.steps)
			? rec.steps
			: undefined;
	const entries = Array.isArray(rec.entries)
		? (rec.entries as SubagentRunDetail["entries"])
		: undefined;
	const turns = typeof rec.turns === "number"
		? rec.turns
		: typeof details.turns === "number"
			? details.turns
			: undefined;
	const toolCount = typeof rec.toolCount === "number"
		? rec.toolCount
		: typeof details.toolCount === "number"
			? details.toolCount
			: undefined;

	return {
		runId,
		...(fallback.childId ? { childId: fallback.childId } : {}),
		...(fallback.index !== undefined ? { index: fallback.index } : {}),
		...(typeof rec.agent === "string"
			? { agent: rec.agent }
			: typeof details.agent === "string"
				? { agent: details.agent }
				: fallback.agent
					? { agent: fallback.agent }
					: {}),
		...(typeof rec.label === "string"
			? { label: rec.label }
			: typeof details.label === "string"
				? { label: details.label }
				: fallback.label
					? { label: fallback.label }
					: {}),
		...(status ? { status } : {}),
		...(typeof rec.mode === "string" ? { mode: rec.mode } : typeof details.mode === "string" ? { mode: details.mode } : {}),
		...(typeof rec.context === "string" ? { context: rec.context } : {}),
		...(typeof rec.thinking === "string" ? { thinking: rec.thinking } : {}),
		...(typeof rec.tokensText === "string" ? { tokensText: rec.tokensText } : {}),
		text: typeof rec.text === "string" ? rec.text : typeof rec.output === "string" ? rec.output : "",
		...(typeof rec.task === "string" ? { task: rec.task } : {}),
		...(typeof rec.finalOutput === "string" ? { finalOutput: rec.finalOutput } : {}),
		...(entries ? { entries } : {}),
		...(resolvedModel ? { resolvedModel } : {}),
		...(typeof rec.model === "string" && !resolvedModel
			? { requestedModel: rec.model }
			: typeof details.requestedModel === "string"
				? { requestedModel: details.requestedModel }
				: typeof details.model === "string"
					? { requestedModel: details.model }
					: {}),
		...(rec.truncated === true ? { truncated: true } : {}),
		...(typeof rec.durationMs === "number" ? { durationMs: rec.durationMs } : typeof details.durationMs === "number" ? { durationMs: details.durationMs } : {}),
		...(turns !== undefined ? { turns } : {}),
		...(toolCount !== undefined ? { toolCount } : {}),
		...(tokens ? { tokens } : {}),
		...(typeof rec.error === "string" ? { error: rec.error } : typeof details.error === "string" ? { error: details.error } : {}),
		...(notFound ? { notFound: true } : {}),
		...(steps ? { steps: steps as SubagentRunDetail["steps"] } : {}),
	};
}

interface SubagentStoreState {
	overviewsBySession: Record<string, SubagentSessionOverview>;
	openTabsBySession: Record<string, SubagentOpenTab[]>;
	activeTabKeyBySession: Record<string, string | null>;
	detailsByTabKey: Record<string, SubagentDetailState>;
	dismissedTurnKeyBySession: Record<string, string | null>;
	streamSessionId: string | null;

	connectSession: (sessionId: string | null, enabled: boolean) => void;
	disconnectStream: () => void;
	recordCompletions: (sessionId: string, completions: readonly SubagentCompletion[]) => void;
	refreshOverview: (sessionId: string) => Promise<void>;
	openTab: (
		sessionId: string,
		target: { runId: string; childId?: string; index?: number; agent: string; label?: string },
	) => string;
	selectTab: (sessionId: string, tabKey: string) => void;
	closeTab: (sessionId: string, tabKey: string) => void;
	tabsFor: (sessionId: string | null) => SubagentOpenTab[];
	activeTabFor: (sessionId: string | null) => SubagentOpenTab | null;
	saveTabView: (key: string, view: SubagentTabView) => void;
	detailFor: (tabKey: string | null) => SubagentDetailState;
	loadDetail: (sessionId: string, tab: SubagentOpenTab) => Promise<void>;
	stopRun: (sessionId: string, runId: string, opts?: { interrupt?: boolean; childId?: string }) => Promise<boolean>;
	steerRun: (sessionId: string, runId: string, message: string, opts?: { mode?: "steer" | "follow_up" | "auto"; index?: number; tabKey?: string }) => Promise<boolean>;
	dismissCompletedPill: (sessionId: string, turnKey: string) => void;
}

export function subagentTabSnapshot(tab: SubagentOpenTab, overview?: SubagentSessionOverview) {
	const rawRun = overview?.asyncSnapshot?.runs.find((item) => item.id === tab.runId);
	const outcome = overview?.completions?.get(tab.runId);
	const run = rawRun ? resolveRunStatus(rawRun, outcome) : undefined;
	const steps = run?.children?.length ? run.children : run?.steps;
	const step = steps?.find((item, i) => tab.childId && (item.id || item.childId)
		? (item.childId ?? item.id) === tab.childId
		: (item.index ?? i) === (tab.index ?? 0));
	const raw = step?.state ?? step?.status ?? outcome?.results?.[tab.index ?? 0]?.state ?? outcome?.state ?? run?.state ?? run?.status;
	return { steps, step, status: raw ? normalizeSubagentStatus(raw) : undefined };
}

function sameTokens(
	a: { input: number; output: number; total: number; window?: number; windowPeak?: number } | undefined,
	b: { input: number; output: number; total: number; window?: number; windowPeak?: number } | undefined,
): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return a.input === b.input && a.output === b.output && a.total === b.total && a.window === b.window && a.windowPeak === b.windowPeak;
}

function sameActivity(
	a: { state?: string; currentTool?: string; turnCount?: number; toolCount?: number } | undefined,
	b: { state?: string; currentTool?: string; turnCount?: number; toolCount?: number } | undefined,
): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	return a.state === b.state && a.currentTool === b.currentTool && a.turnCount === b.turnCount && a.toolCount === b.toolCount;
}

function sameStep(
	a: NonNullable<SubagentSessionOverview["asyncSnapshot"]>["runs"][number]["steps"] extends Array<infer T> | undefined ? T : never,
	b: NonNullable<SubagentSessionOverview["asyncSnapshot"]>["runs"][number]["steps"] extends Array<infer T> | undefined ? T : never,
): boolean {
	if (a === b) return true;
	if (a.childId !== b.childId || a.id !== b.id || a.kind !== b.kind || a.index !== b.index
		|| a.runId !== b.runId || a.workflowKey !== b.workflowKey || a.agent !== b.agent
		|| a.label !== b.label || a.phase !== b.phase || a.status !== b.status || a.state !== b.state
		|| a.model !== b.model || a.thinking !== b.thinking || a.currentTool !== b.currentTool
		|| a.progressText !== b.progressText || a.error !== b.error || a.turns !== b.turns
		|| a.toolCount !== b.toolCount || a.durationMs !== b.durationMs
		|| a.startedAt !== b.startedAt || a.endedAt !== b.endedAt
		|| !sameTokens(a.tokens, b.tokens) || !sameActivity(a.activity, b.activity)) return false;
	const ac = a.children;
	const bc = b.children;
	if (ac === bc) return true;
	if (!ac || !bc || ac.length !== bc.length) return false;
	for (let i = 0; i < ac.length; i += 1) {
		if (!sameStep(ac[i]!, bc[i]!)) return false;
	}
	return true;
}

function sameOverview(a: SubagentSessionOverview, b: SubagentSessionOverview): boolean {
	if (a === b) return true;
	if (a.enabled !== b.enabled || a.ready !== b.ready || a.text !== b.text
		|| a.error?.code !== b.error?.code || a.error?.message !== b.error?.message) return false;
	if (a.completions !== b.completions) {
		if (!a.completions || !b.completions || a.completions.size !== b.completions.size) return false;
		for (const [id, ac] of a.completions) {
			const bc = b.completions.get(id);
			if (!bc || ac.state !== bc.state) return false;
			if ((ac.results?.length ?? 0) !== (bc.results?.length ?? 0)) return false;
			for (let i = 0; i < (ac.results?.length ?? 0); i += 1) {
				if (ac.results![i]?.state !== bc.results![i]?.state) return false;
			}
		}
	}
	if (a.fleet !== b.fleet) {
		if (!a.fleet || !b.fleet || a.fleet.version !== b.fleet.version
			|| a.fleet.totalActive !== b.fleet.totalActive || a.fleet.omitted !== b.fleet.omitted
			|| a.fleet.entries.length !== b.fleet.entries.length) return false;
		for (let i = 0; i < a.fleet.entries.length; i += 1) {
			const ae = a.fleet.entries[i]!;
			const be = b.fleet.entries[i]!;
			if (ae.key !== be.key || ae.agent !== be.agent || ae.role !== be.role
				|| ae.model !== be.model || ae.effort !== be.effort || ae.goal !== be.goal
				|| ae.activity !== be.activity || ae.startedAt !== be.startedAt
				|| !sameTokens(ae.tokens, be.tokens)) return false;
		}
	}
	if (a.asyncSnapshot !== b.asyncSnapshot) {
		if (!a.asyncSnapshot || !b.asyncSnapshot || a.asyncSnapshot.runs.length !== b.asyncSnapshot.runs.length) return false;
		for (let i = 0; i < a.asyncSnapshot.runs.length; i += 1) {
			const ar = a.asyncSnapshot.runs[i]!;
			const br = b.asyncSnapshot.runs[i]!;
			if (ar.id !== br.id || ar.kind !== br.kind || ar.mode !== br.mode || ar.state !== br.state
				|| ar.status !== br.status || ar.label !== br.label || ar.agent !== br.agent
				|| ar.startedAt !== br.startedAt || ar.updatedAt !== br.updatedAt || ar.endedAt !== br.endedAt
				|| ar.durationMs !== br.durationMs || ar.turns !== br.turns || ar.toolCount !== br.toolCount
				|| ar.error !== br.error || !sameTokens(ar.totalTokens, br.totalTokens)
				|| !sameActivity(ar.activity, br.activity)) return false;
			for (const key of ["steps", "children"] as const) {
				const as = ar[key];
				const bs = br[key];
				if (as === bs) continue;
				if (!as || !bs || as.length !== bs.length) return false;
				for (let j = 0; j < as.length; j += 1) {
					if (!sameStep(as[j]!, bs[j]!)) return false;
				}
			}
		}
	}
	return true;
}

function reconcileOverview(
	previous: SubagentSessionOverview | undefined,
	incoming: SubagentOverviewPayload | undefined,
	evidence: readonly SubagentCompletion[] = [],
): SubagentSessionOverview {
	let incomingCompletions: SubagentCompletion[] = [];
	let cleanIncoming: SubagentSessionOverview | undefined = incoming;
	if (incoming && "terminalCompletions" in incoming) {
		const { terminalCompletions, ...rest } = incoming;
		incomingCompletions = readCompletions(terminalCompletions);
		cleanIncoming = rest;
	}
	const base = cleanIncoming ?? previous ?? { enabled: true, ready: false, fleet: null, asyncSnapshot: null };
	let changes: Map<string, SubagentCompletion> | undefined;
	function remember(item: SubagentCompletion) {
		const prior = (changes ?? previous?.completions)?.get(item.runId);
		// A wait receipt includes individual outcomes, whereas the event and the
		// run-level snapshot may only know that the group ended.
		if (prior && (!item.results?.length || prior.results?.length)) return;
		changes ??= new Map(previous?.completions);
		changes.set(item.runId, item);
	}
	for (const item of evidence) remember(item);
	// Fold wire completions (with per-step results) before run-level snapshot states.
	for (const item of incomingCompletions) remember(item);
	for (const run of cleanIncoming?.asyncSnapshot?.runs ?? []) {
		const state = terminalStatus(run.state ?? run.status);
		if (state) remember({ runId: run.id, state });
	}
	const completions = changes ?? previous?.completions;
	const next = completions && base.completions !== completions ? { ...base, completions } : base;
	// Preserve the prior reference on identical snapshots so memoized chat rows never re-render.
	return previous && sameOverview(previous, next) ? previous : next;
}

const EMPTY_TABS: SubagentOpenTab[] = [];

export function createSubagentStore() {
	const requests = new Map<string, symbol>();
	let streamAbort: AbortController | null = null;
	let activeStreamSession: string | null = null;

	return create<SubagentStoreState>()((set, get) => ({
		overviewsBySession: {},
		openTabsBySession: {},
		activeTabKeyBySession: {},
		detailsByTabKey: {},
		dismissedTurnKeyBySession: {},
		streamSessionId: null,

		connectSession: (sessionId, enabled) => {
			if (!sessionId || !enabled) {
				get().disconnectStream();
				return;
			}
			if (activeStreamSession === sessionId && streamAbort && !streamAbort.signal.aborted) {
				return;
			}
			get().disconnectStream();
			const controller = new AbortController();
			streamAbort = controller;
			activeStreamSession = sessionId;
			set({ streamSessionId: sessionId });

			void (async () => {
				try {
					for await (const msg of subscribeSubagentStream(sessionId, controller.signal)) {
						if (controller.signal.aborted) return;
						if (msg.type === "event" && msg.eventType === "async_complete") {
							get().recordCompletions(sessionId, readCompletions([msg.hint]));
						}
						if (msg.type === "snapshot" && msg.overview) {
							const tab = get().activeTabFor(sessionId);
							const previous = get().overviewsBySession[sessionId];
							const overview = reconcileOverview(previous, msg.overview);
							if (overview !== previous) {
								set((s) => ({ overviewsBySession: { ...s.overviewsBySession, [sessionId]: overview } }));
							}
							if (!tab) continue;
							const current = get().detailFor(tab.key);
							const nextStatus = subagentTabSnapshot(tab, overview).status;
							// A terminal step needs one final transcript, not another fetch on each sibling update.
							if (!current.actionBusy && !current.loading && (!current.detail || isActiveSubagent(nextStatus ?? current.detail.status)
								|| nextStatus !== undefined && nextStatus !== current.detail.status)) {
								void get().loadDetail(sessionId, tab);
							}
						}
					}
				} catch {
					// Stream errors fall back silently to L1 tool-derived state until reconnect.
				} finally {
					if (streamAbort === controller) {
						activeStreamSession = null;
						streamAbort = null;
						set({ streamSessionId: null });
					}
				}
			})();
		},

		disconnectStream: () => {
			if (streamAbort) {
				streamAbort.abort();
				streamAbort = null;
			}
			activeStreamSession = null;
			if (get().streamSessionId !== null) set({ streamSessionId: null });
		},

		recordCompletions: (sessionId, completions) => {
			if (!completions.length) return;
			const previous = get().overviewsBySession[sessionId];
			const overview = reconcileOverview(previous, undefined, completions);
			if (overview === previous) return;
			set((s) => ({ overviewsBySession: { ...s.overviewsBySession, [sessionId]: overview } }));
			const tab = get().activeTabFor(sessionId);
			if (tab && completions.some((item) => item.runId === tab.runId)) {
				// Supersede an in-flight partial transcript to collect the final message.
				void get().loadDetail(sessionId, tab);
			}
		},

		refreshOverview: async (sessionId) => {
			try {
				const previous = get().overviewsBySession[sessionId];
				const overview = reconcileOverview(previous, await fetchSubagentOverview(sessionId));
				if (overview === previous || get().overviewsBySession[sessionId] !== previous) return;
				set((s) => ({
					overviewsBySession: { ...s.overviewsBySession, [sessionId]: overview },
				}));
			} catch {
				// Leave previous snapshot intact on transient errors.
			}
		},

		openTab: (sessionId, target) => {
			if (!isRealSubagentRunId(target.runId)) return "";
			const existing = get().tabsFor(sessionId);
			const previous = existing.find((item) => item.runId === target.runId && (
				item.childId && target.childId ? item.childId === target.childId : (item.index ?? 0) === (target.index ?? 0)
			));
			const key = previous?.key ?? subagentTabKey(target.runId, target.childId, target.index, sessionId);
			const tab: SubagentOpenTab = {
				...target, key, sessionId, childId: target.childId ?? previous?.childId,
				label: target.label || previous?.label, index: target.index ?? previous?.index,
			};
			const nextTabs = previous ? existing.map((item) => item.key === key ? tab : item) : [...existing, tab];
			set((s) => ({
				openTabsBySession: { ...s.openTabsBySession, [sessionId]: nextTabs },
				activeTabKeyBySession: { ...s.activeTabKeyBySession, [sessionId]: key },
			}));
			const cached = get().detailFor(key);
			const status = subagentTabSnapshot(tab, get().overviewsBySession[sessionId]).status;
			const stale = status !== undefined && status !== cached.detail?.status;
			if (!cached.loading && !cached.actionBusy && (!cached.detail || cached.error || stale || previous?.index !== tab.index)) {
				void get().loadDetail(sessionId, tab);
			}
			return key;
		},

		selectTab: (sessionId, tabKey) => {
			const tabs = get().openTabsBySession[sessionId] ?? EMPTY_TABS;
			const tab = tabs.find((item) => item.key === tabKey);
			if (!tab) return;
			set((s) => ({
				activeTabKeyBySession: { ...s.activeTabKeyBySession, [sessionId]: tabKey },
			}));
			const cached = get().detailFor(tabKey);
			if (!cached.loading && (!cached.detail || cached.error || isActiveSubagent(cached.detail.status) || cached.detail.status === "paused")) {
				void get().loadDetail(sessionId, tab);
			}
		},

		closeTab: (sessionId, tabKey) => {
			const existing = get().openTabsBySession[sessionId] ?? EMPTY_TABS;
			if (!existing.some((item) => item.key === tabKey)) return;
			requests.delete(tabKey);
			const nextTabs = existing.filter((item) => item.key !== tabKey);
			const currentActive = get().activeTabKeyBySession[sessionId];
			const nextActive = currentActive === tabKey ? (nextTabs[0]?.key ?? null) : currentActive ?? null;
			set((s) => {
				const nextDetails = { ...s.detailsByTabKey };
				delete nextDetails[tabKey];
				return {
					openTabsBySession: { ...s.openTabsBySession, [sessionId]: nextTabs },
					activeTabKeyBySession: { ...s.activeTabKeyBySession, [sessionId]: nextActive },
					detailsByTabKey: nextDetails,
				};
			});
		},

		tabsFor: (sessionId) => (sessionId ? (get().openTabsBySession[sessionId] ?? EMPTY_TABS) : EMPTY_TABS),

		activeTabFor: (sessionId) => {
			if (!sessionId) return null;
			const tabs = get().openTabsBySession[sessionId] ?? EMPTY_TABS;
			if (tabs.length === 0) return null;
			const activeKey = get().activeTabKeyBySession[sessionId];
			return tabs.find((tab) => tab.key === activeKey) ?? tabs[0] ?? null;
		},

		saveTabView: (key, view) => {
			const state = get().detailsByTabKey[key];
			if (!state) return;
			set((s) => ({ detailsByTabKey: { ...s.detailsByTabKey, [key]: { ...state, view } } }));
		},

		detailFor: (tabKey) => (tabKey ? (get().detailsByTabKey[tabKey] ?? EMPTY_DETAIL) : EMPTY_DETAIL),

		loadDetail: async (sessionId, tab) => {
			if (!isRealSubagentRunId(tab.runId) || !get().tabsFor(sessionId).some((item) => item.key === tab.key)) return;
			// A reopened tab may reuse the same key while its previous request is in flight.
			const request = Symbol();
			requests.set(tab.key, request);
			set((s) => ({
				detailsByTabKey: {
					...s.detailsByTabKey,
					[tab.key]: { ...s.detailFor(tab.key), loading: true, error: null },
				},
			}));
			let detail: SubagentRunDetail | null = null;
			let error: string | null = null;
			try {
				const res = await fetchSubagentRunDetail(sessionId, tab.runId, {
					view: "transcript", lines: 120, index: tab.index,
				});
				detail = parseDetailResponse(tab.runId, res.data, tab);
			} catch (err) {
				const message = scrubClientHostPaths(err instanceof Error ? err.message : String(err));
				if (/No run matches\b|No active top-level async runs|Transcript target:/i.test(message)) {
					detail = parseDetailResponse(tab.runId, { notFound: true }, tab);
				} else error = message;
			}
			if (requests.get(tab.key) !== request) return;
			requests.delete(tab.key);
			const current = get().detailFor(tab.key);
			const previous = get().overviewsBySession[sessionId];
			const live = subagentTabSnapshot(tab, previous);
			const wholeRun = detail?.mode === "single" || (!detail?.mode && (live.steps?.length ?? detail?.steps?.length ?? 0) <= 1 && !tab.index);
			const verified = wholeRun && !detail?.notFound ? terminalStatus(detail?.status) : undefined;
			const overview = verified ? reconcileOverview(previous, undefined, [{ runId: tab.runId, state: verified }]) : previous;
			const snapshot = subagentTabSnapshot(tab, overview);
			if (detail && !detail.notFound && snapshot.status && (!terminalStatus(detail.status) || !isActiveSubagent(snapshot.status))) {
				detail.status = snapshot.status;
			}
			const next = detail ?? current.detail;
			const updated = next && (next.agent && next.agent !== tab.agent || next.label && next.label !== tab.label);
			set((s) => ({
				...(overview && overview !== previous ? { overviewsBySession: { ...s.overviewsBySession, [sessionId]: overview } } : {}),
				...(updated ? { openTabsBySession: {
					...s.openTabsBySession,
					[sessionId]: s.tabsFor(sessionId).map((item) => item.key === tab.key
						? { ...item, agent: next.agent || item.agent, label: next.label || item.label } : item),
				} } : {}),
				detailsByTabKey: {
					...s.detailsByTabKey,
					[tab.key]: { ...current, detail: next, loading: false, error, updatedAt: Date.now() },
				},
			}));
		},

		stopRun: async (sessionId, runId, opts) => {
			if (!isRealSubagentRunId(runId) || (opts?.childId && !/^[a-z0-9._:-]{1,128}$/i.test(opts.childId))) return false;
			const tabs = get().tabsFor(sessionId).filter((tab) => tab.runId === runId
				&& (!opts?.childId || opts.interrupt || (tab.childId ?? "step:" + tab.index) === opts.childId));
			if (tabs.some((tab) => get().detailFor(tab.key).actionBusy)) return false;
			const markBusy = (actionBusy: boolean, error: string | null = null) => {
				const detailsByTabKey = { ...get().detailsByTabKey };
				for (const tab of tabs) {
					const state = detailsByTabKey[tab.key];
					if (state && (actionBusy || state.actionBusy)) detailsByTabKey[tab.key] = { ...state, actionBusy, error };
				}
				set({ detailsByTabKey });
			};
			markBusy(true);
			try {
				await stopSubagentRun(sessionId, runId, opts);
				void get().refreshOverview(sessionId);
				for (const tab of tabs) void get().loadDetail(sessionId, tab);
				markBusy(false);
				return true;
			} catch (err) {
				markBusy(false, scrubClientHostPaths(err instanceof Error ? err.message : String(err)));
				return false;
			}
		},

		steerRun: async (sessionId, runId, message, opts) => {
			const key = opts?.tabKey ?? get().tabsFor(sessionId).find((tab) => tab.runId === runId && tab.index === opts?.index)?.key ?? "";
			const prev = get().detailsByTabKey[key];
			if (prev?.actionBusy) return false;
			if (prev) {
				set((s) => ({
					detailsByTabKey: { ...s.detailsByTabKey, [key]: { ...prev, actionBusy: true, steerNotice: null, error: null } },
				}));
			}
			try {
				await steerSubagentRun(sessionId, runId, {
					message,
					...(opts?.mode ? { mode: opts.mode } : {}),
					...(opts?.index !== undefined ? { index: opts.index } : {}),
				});
				const cur = get().detailsByTabKey[key];
				if (cur) {
					set((s) => ({
						detailsByTabKey: {
							...s.detailsByTabKey,
							[key]: { ...cur, actionBusy: false, steerNotice: "sent", view: { ...cur.view, draft: "" } },
						},
					}));
				}
				void get().refreshOverview(sessionId);
				return true;
			} catch {
				const cur = get().detailsByTabKey[key];
				if (cur) {
					set((s) => ({
						detailsByTabKey: {
							...s.detailsByTabKey,
							[key]: { ...cur, actionBusy: false, steerNotice: "failed" },
						},
					}));
				}
				return false;
			}
		},

		dismissCompletedPill: (sessionId, turnKey) => {
			set((s) => ({
				dismissedTurnKeyBySession: { ...s.dismissedTurnKeyBySession, [sessionId]: turnKey },
			}));
		},
	}));
}

export const useSubagentStore = createSubagentStore();
