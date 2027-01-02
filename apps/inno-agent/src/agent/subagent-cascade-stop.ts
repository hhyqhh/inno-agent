import { logger } from "../logger.js";
import type { SubagentRpcMethod, SubagentRpcResult } from "../shared/subagent-protocol.js";

export const CASCADE_STOP_TIMEOUT_MS = 1_500;
const SAFE_RUN_ID_RE = /^[A-Za-z0-9_-]{8,128}$/;
const STOPPABLE_ASYNC_STATES: ReadonlySet<string> = new Set([
	"running",
	"queued",
	"pending",
	"waiting",
	"active",
	"in_progress",
]);

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

/** Collect top-level active async run IDs from a `status` RPC payload so stop cascades once per run. */
export function collectStoppableTopLevelRunIds(statusData: unknown): string[] {
	const rec = asRecord(statusData);
	const snap = asRecord(rec?.asyncSnapshot);
	const runs = Array.isArray(snap?.runs) ? snap.runs : [];
	if (runs.length === 0) return [];
	const nestedIds = new Set<string>();
	const visitNested = (nodes: unknown, parentId: string) => {
		if (!Array.isArray(nodes)) return;
		for (const raw of nodes) {
			const node = asRecord(raw);
			if (!node) continue;
			const id = typeof node.runId === "string" ? node.runId : typeof node.id === "string" ? node.id : undefined;
			if (node.kind !== "step" && id && id !== parentId && SAFE_RUN_ID_RE.test(id)) nestedIds.add(id);
			if (Array.isArray(node.children)) visitNested(node.children, parentId);
			if (Array.isArray(node.steps)) visitNested(node.steps, parentId);
		}
	};
	for (const raw of runs) {
		const run = asRecord(raw);
		const parentId = typeof run?.id === "string" ? run.id : "";
		const state = String(run?.state ?? run?.status ?? "").trim().toLowerCase();
		if (!parentId || !STOPPABLE_ASYNC_STATES.has(state)) continue;
		visitNested(run?.children, parentId);
		visitNested(run?.steps, parentId);
	}
	const ids: string[] = [];
	const seen = new Set<string>();
	for (const raw of runs) {
		const run = asRecord(raw);
		const id = typeof run?.id === "string" ? run.id : "";
		if (!id || !SAFE_RUN_ID_RE.test(id) || seen.has(id) || nestedIds.has(id)) continue;
		const state = String(run?.state ?? run?.status ?? "").trim().toLowerCase();
		if (!STOPPABLE_ASYNC_STATES.has(state)) continue;
		seen.add(id);
		ids.push(id);
	}
	return ids;
}

/** Query active top-level runs and request stop for each. Never throws. */
export async function stopActiveSubagentRuns(
	callRpc: (method: SubagentRpcMethod, params?: Record<string, unknown>, timeoutMs?: number) => Promise<SubagentRpcResult>,
	timeoutMs = CASCADE_STOP_TIMEOUT_MS,
): Promise<number> {
	try {
		const statusRes = await callRpc("status", {}, timeoutMs);
		if (!statusRes.ok) {
			logger.warn({ code: statusRes.error.code, err: statusRes.error.message }, "cascade subagent stop status query failed");
			return 0;
		}
		const runIds = collectStoppableTopLevelRunIds(statusRes.data);
		if (runIds.length === 0) return 0;
		logger.debug({ count: runIds.length }, "stopping active subagent runs on turn abort");
		const results = await Promise.allSettled(
			runIds.map((id) => callRpc("stop", { id }, timeoutMs)),
		);
		let stopped = 0;
		for (let i = 0; i < results.length; i += 1) {
			const item = results[i]!;
			if (item.status === "fulfilled") {
				if (item.value.ok) {
					stopped += 1;
				} else {
					logger.warn({ runId: runIds[i], code: item.value.error.code, err: item.value.error.message }, "cascade subagent stop failed");
				}
			} else {
				logger.warn({ runId: runIds[i], code: "rejected", err: String(item.reason) }, "cascade subagent stop failed");
			}
		}
		return stopped;
	} catch (err) {
		logger.warn({ err }, "cascade subagent stop failed unexpectedly");
		return 0;
	}
}
