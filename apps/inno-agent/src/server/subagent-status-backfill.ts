import { createReadStream } from "node:fs";
import { open, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { scrubEmbeddedHostPaths } from "../agent/subagent-bridge.js";
import { isGuardedSubagentTool } from "../shared/subagent-tools.js";
import { resolveContainedPathAsync } from "../utils/path-safety.js";

type TerminalState = "completed" | "failed" | "stopped";

export interface BackfilledCompletion {
	runId: string;
	state: TerminalState;
	results?: Array<{ state: TerminalState }>;
}

const SAFE_RUN_ID_RE = /^[A-Za-z0-9_-]{8,128}$/;
const MAX_CANDIDATE_RUNS = 32;
const MAX_STATUS_FILE_BYTES = 512 * 1024;
const MAX_STEPS = 64;

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function asFiniteNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function boundedText(value: unknown, maxLen: number): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed ? trimmed.slice(0, maxLen) : undefined;
}

function normalizeTerminalState(raw: unknown): TerminalState | undefined {
	if (typeof raw !== "string") return undefined;
	const s = raw.trim().toLowerCase();
	if (s === "complete" || s === "completed" || s === "done" || s === "succeeded" || s === "success") return "completed";
	if (s === "failed" || s === "error" || s === "rejected" || s === "partial") return "failed";
	if (s === "stopped" || s === "aborted" || s === "cancelled" || s === "canceled") return "stopped";
	return undefined;
}

function normalizeTokens(raw: unknown): { input: number; output: number; total: number } | undefined {
	const rec = asRecord(raw);
	if (!rec) return undefined;
	const input = asFiniteNumber(rec.input) ?? 0;
	const output = asFiniteNumber(rec.output) ?? 0;
	const total = asFiniteNumber(rec.total) ?? (input + output);
	if (input === 0 && output === 0 && total === 0) return undefined;
	return { input, output, total };
}

function sanitizeTempScopeSegment(value: string): string {
	return value.trim().replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "unknown";
}

/** Matches `pi-subagents` `ASYNC_DIR` scoping across POSIX and Windows. */
function resolveSubagentAsyncRunsDir(): string {
	const configured = process.env.PI_SUBAGENTS_TEMP_ROOT?.trim();
	if (configured) return path.join(path.resolve(configured), "async-subagent-runs");
	let scopeId = "shared";
	if (typeof process.getuid === "function") {
		scopeId = `uid-${process.getuid()}`;
	} else {
		const user = process.env.USERNAME || process.env.USER || process.env.LOGNAME;
		if (user) {
			scopeId = `user-${sanitizeTempScopeSegment(user)}`;
		} else {
			try {
				const name = os.userInfo().username;
				if (name) scopeId = `user-${sanitizeTempScopeSegment(name)}`;
			} catch {
				const home = process.env.USERPROFILE ?? process.env.HOME;
				if (home) scopeId = `home-${sanitizeTempScopeSegment(home)}`;
			}
		}
	}
	return path.join(os.tmpdir(), `pi-subagents-${scopeId}`, "async-subagent-runs");
}

async function matchesSessionOwner(ownerSessionId: string, sessionPath: string): Promise<boolean> {
	const resolvedOwner = path.resolve(ownerSessionId);
	const resolvedSession = path.resolve(sessionPath);
	if (resolvedOwner === resolvedSession) return true;
	// Handle symlinked roots (e.g. macOS /var -> /private/var) without loosening ownership.
	const [realOwner, realSession] = await Promise.all([
		realpath(resolvedOwner).catch(() => null),
		realpath(resolvedSession).catch(() => null),
	]);
	return Boolean(realOwner && realSession && realOwner === realSession);
}

async function readSessionAsyncRunIds(sessionPath: string): Promise<string[]> {
	const ids: string[] = [];
	const seen = new Set<string>();
	const stream = createReadStream(sessionPath, { encoding: "utf8" });
	const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
	try {
		for await (const line of rl) {
			if (!line.includes("\"toolResult\"") || (!line.includes("\"asyncId\"") && !line.includes("\"runId\""))) continue;
			let rec: Record<string, unknown>;
			try {
				rec = JSON.parse(line) as Record<string, unknown>;
			} catch {
				continue;
			}
			const msg = asRecord(rec.message);
			if (msg?.role !== "toolResult") continue;
			const toolName = typeof msg.toolName === "string" ? msg.toolName : "";
			if (!isGuardedSubagentTool(toolName)) continue;
			const details = asRecord(msg.details);
			const candidate = boundedText(details?.asyncId ?? details?.runId, 128);
			if (!candidate || !SAFE_RUN_ID_RE.test(candidate) || seen.has(candidate)) continue;
			seen.add(candidate);
			ids.push(candidate);
		}
	} catch {
		return [];
	} finally {
		rl.close();
		stream.destroy();
	}
	return ids.slice(-MAX_CANDIDATE_RUNS);
}

async function readStatusJson(asyncRunsRoot: string, runId: string): Promise<Record<string, unknown> | null> {
	if (!SAFE_RUN_ID_RE.test(runId)) return null;
	const safePath = await resolveContainedPathAsync(asyncRunsRoot, path.join(runId, "status.json"));
	if (!safePath) return null;
	let handle: Awaited<ReturnType<typeof open>> | null = null;
	try {
		handle = await open(safePath, "r");
		const info = await handle.stat();
		if (!info.isFile() || info.size <= 0 || info.size > MAX_STATUS_FILE_BYTES) return null;
		const text = await handle.readFile({ encoding: "utf8" });
		return asRecord(JSON.parse(text));
	} catch {
		return null;
	} finally {
		await handle?.close().catch(() => {});
	}
}

function projectTerminalStep(raw: unknown, index: number, parentState: TerminalState): Record<string, unknown> | null {
	const step = asRecord(raw);
	if (!step) return null;
	const state = normalizeTerminalState(step.status ?? step.state) ?? parentState;
	const workflowKey = boundedText(step.workflowKey, 128);
	const stepRunId = boundedText(step.runId, 128);
	const startedAt = asFiniteNumber(step.startedAt);
	const endedAt = asFiniteNumber(step.endedAt);
	const durationMs = asFiniteNumber(step.durationMs)
		?? (startedAt !== undefined && endedAt !== undefined && endedAt >= startedAt ? endedAt - startedAt : undefined);
	const turns = asFiniteNumber(step.turnCount ?? step.turns);
	const toolCount = asFiniteNumber(step.toolCount);
	const tokens = normalizeTokens(step.tokens);
	const agent = boundedText(step.agent, 80);
	const label = boundedText(step.label, 120);
	const model = boundedText(step.model, 80);
	const thinking = boundedText(step.thinking, 32);
	const rawError = boundedText(step.error, 400);
	const error = rawError ? scrubEmbeddedHostPaths(rawError) : undefined;
	return {
		id: workflowKey ?? `step:${index}`,
		kind: "step",
		index,
		...(workflowKey ? { workflowKey } : {}),
		...(stepRunId && SAFE_RUN_ID_RE.test(stepRunId) ? { runId: stepRunId } : {}),
		...(agent ? { agent } : {}),
		...(label ? { label } : {}),
		...(model ? { model } : {}),
		...(thinking ? { thinking } : {}),
		state,
		status: state,
		...(startedAt !== undefined ? { startedAt } : {}),
		...(endedAt !== undefined ? { endedAt } : {}),
		...(durationMs !== undefined ? { durationMs } : {}),
		...(turns !== undefined ? { turns } : {}),
		...(toolCount !== undefined ? { toolCount } : {}),
		...(tokens ? { tokens } : {}),
		...(error ? { error } : {}),
	};
}

async function loadTerminalSnapshotRun(
	asyncRunsRoot: string,
	runId: string,
	sessionPath: string,
): Promise<Record<string, unknown> | null> {
	const rec = await readStatusJson(asyncRunsRoot, runId);
	if (!rec) return null;
	if (typeof rec.runId === "string" && rec.runId !== runId) return null;
	if (typeof rec.sessionId !== "string" || !(await matchesSessionOwner(rec.sessionId, sessionPath))) return null;
	const state = normalizeTerminalState(rec.state ?? rec.status);
	if (!state) return null;

	const mode = boundedText(rec.mode, 32)?.toLowerCase();
	const startedAt = asFiniteNumber(rec.startedAt);
	const endedAt = asFiniteNumber(rec.endedAt);
	const durationMs = asFiniteNumber(rec.durationMs)
		?? (startedAt !== undefined && endedAt !== undefined && endedAt >= startedAt ? endedAt - startedAt : undefined);
	const turns = asFiniteNumber(rec.turnCount ?? rec.turns);
	const toolCount = asFiniteNumber(rec.toolCount);
	const totalTokens = normalizeTokens(rec.totalTokens);
	const agent = boundedText(rec.agent, 80);
	const label = boundedText(rec.label, 120);
	const rawError = boundedText(rec.error, 400);
	const error = rawError ? scrubEmbeddedHostPaths(rawError) : undefined;
	const rawSteps = Array.isArray(rec.steps) ? rec.steps.slice(0, MAX_STEPS) : [];
	const children = rawSteps
		.map((step, index) => projectTerminalStep(step, index, state))
		.filter((step): step is Record<string, unknown> => step !== null);

	return {
		id: runId,
		...(mode === "workflow" ? { kind: "workflow" } : {}),
		...(mode ? { mode } : {}),
		state,
		status: state,
		...(agent ? { agent } : {}),
		...(label ? { label } : {}),
		...(startedAt !== undefined ? { startedAt } : {}),
		...(endedAt !== undefined ? { endedAt } : {}),
		...(durationMs !== undefined ? { durationMs } : {}),
		...(turns !== undefined ? { turns } : {}),
		...(toolCount !== undefined ? { toolCount } : {}),
		...(totalTokens ? { totalTokens } : {}),
		...(error ? { error } : {}),
		...(children.length > 0 ? { children } : {}),
	};
}

function toCompletion(run: Record<string, unknown>, id: string): BackfilledCompletion | null {
	const state = normalizeTerminalState(run.state ?? run.status);
	if (!state) return null;
	const children = Array.isArray(run.children) ? run.children : [];
	const results = children
		.map((child) => {
			const rec = asRecord(child);
			const childState = normalizeTerminalState(rec?.state ?? rec?.status) ?? state;
			return { state: childState };
		});
	return {
		runId: id,
		state,
		...(results.length > 0 ? { results } : {}),
	};
}

/**
 * Backfill missing or stale non-terminal runs from `pi-subagents`' persisted
 * `status.json` for this session. Existing non-terminal entries in
 * `asyncSnapshot.runs` are upgraded in place; missing historical runs are
 * returned solely in `completions` so they settle history cards and detail tabs
 * without inflating the current turn's live composer pill.
 */
export async function backfillTerminalAsyncRuns(params: {
	sessionPath: string;
	existingRuns: readonly unknown[];
	asyncRunsRoot?: string;
}): Promise<{ runs: unknown[]; completions: BackfilledCompletion[] }> {
	const asyncRunsRoot = params.asyncRunsRoot ?? resolveSubagentAsyncRunsDir();
	const result = [...params.existingRuns];
	const existingIndexById = new Map<string, number>();
	const toQuery: string[] = [];
	const queued = new Set<string>();

	for (let i = 0; i < result.length; i += 1) {
		const row = asRecord(result[i]);
		const id = boundedText(row?.id, 128);
		if (!id || !SAFE_RUN_ID_RE.test(id)) continue;
		existingIndexById.set(id, i);
		if (!normalizeTerminalState(row?.state ?? row?.status) && !queued.has(id)) {
			queued.add(id);
			toQuery.push(id);
		}
	}

	const sessionRunIds = await readSessionAsyncRunIds(params.sessionPath);
	for (const id of sessionRunIds) {
		if (!existingIndexById.has(id) && !queued.has(id)) {
			queued.add(id);
			toQuery.push(id);
		}
	}
	if (toQuery.length === 0) return { runs: result, completions: [] };

	const resolved = await Promise.all(
		toQuery.slice(-MAX_CANDIDATE_RUNS).map(async (id) => ({
			id,
			run: await loadTerminalSnapshotRun(asyncRunsRoot, id, params.sessionPath),
		})),
	);
	const completions: BackfilledCompletion[] = [];
	for (const { id, run } of resolved) {
		if (!run) continue;
		const completion = toCompletion(run, id);
		if (completion) completions.push(completion);
		const existingIdx = existingIndexById.get(id);
		if (existingIdx !== undefined) {
			result[existingIdx] = run;
		}
	}
	return { runs: result, completions };
}
