import { getAgentExecutor } from "../../agent/executor.js";
import { createLogger } from "../../logger.js";
import type { ConfigStore } from "../config-store.js";
import { honoJson, type HttpApp, parseHonoValidatedBody, requireAgent } from "../hono-helpers.js";
import { SubagentSteerRequestSchema, SubagentStopRequestSchema } from "../route-schemas.js";
import { openSse } from "../sse.js";
import type { SubagentEventHub } from "../subagent-event-hub.js";
import { backfillTerminalAsyncRuns } from "../subagent-status-backfill.js";
import {
	SUBAGENT_STEER_MAX_CHARS,
	SUBAGENT_TRANSCRIPT_MAX_LINES,
} from "../../shared/subagent-protocol.js";

export interface SubagentsRouteContext {
	sessionDir: string;
	configStore: ConfigStore;
	eventHub: SubagentEventHub;
	sessionFileFromId: (sessionDir: string, id: string) => Promise<string | null>;
	/** Override `pi-subagents` async runs root in tests. */
	asyncRunsRoot?: string;
}

const log = createLogger("subagents");

const VALID_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;

function isSafeId(raw: string | undefined): raw is string {
	return typeof raw === "string" && VALID_ID_RE.test(raw);
}

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

function countActiveFromStatus(data: unknown): number {
	const rec = asRecord(data);
	const fleet = asRecord(rec?.fleet);
	if (typeof fleet?.totalActive === "number" && Number.isFinite(fleet.totalActive)) {
		return fleet.totalActive;
	}
	const snap = asRecord(rec?.asyncSnapshot);
	const runs = Array.isArray(snap?.runs) ? snap.runs : [];
	return runs.filter((run) => {
		const r = asRecord(run);
		const st = String(r?.state ?? r?.status ?? "").toLowerCase();
		return st === "running" || st === "queued" || st === "pending" || st === "stopping";
	}).length;
}

function toOverview(data: unknown) {
	const rec = asRecord(data);
	const fleet = asRecord(rec?.fleet);
	const asyncSnapshot = asRecord(rec?.asyncSnapshot);
	return {
		enabled: true,
		ready: true,
		fleet: fleet
			? {
				...(typeof fleet.version === "number" ? { version: fleet.version } : {}),
				entries: Array.isArray(fleet.entries) ? fleet.entries : [],
				totalActive: typeof fleet.totalActive === "number" ? fleet.totalActive : 0,
				omitted: typeof fleet.omitted === "number" ? fleet.omitted : 0,
			}
			: null,
		asyncSnapshot: asyncSnapshot
			? {
				runs: Array.isArray(asyncSnapshot.runs) ? asyncSnapshot.runs : [],
			}
			: null,
		...(typeof rec?.text === "string" ? { text: rec.text } : {}),
		error: null,
	};
}

function statusCodeForRpcError(code: string): 400 | 403 | 404 | 409 | 503 | 502 {
	if (code === "invalid_params" || code === "invalid_request") return 400;
	if (code === "foreign_session") return 403;
	if (code === "not_found" || code === "stale") return 404;
	if (code === "invalid_state" || code === "worker_busy") return 409;
	if (code === "subagents_disabled" || code === "worker_unavailable") return 503;
	return 502;
}

/**
 * Observation and bounded control routes for `pi-subagents` runs belonging to
 * the caller's session. Deliberately omits `spawn` and `manage` so browsers
 * cannot launch arbitrary children or modify schedules outside the main agent.
 */
export function registerSubagentsRoutes(app: HttpApp, ctx: SubagentsRouteContext): void {
	const resolveEnabledSession = async (sessionId: string): Promise<
		| { ok: true; enabled: true; sessionPath: string }
		| { ok: true; enabled: false }
		| { ok: false; status: 400 | 404; error: string }
	> => {
		if (!isSafeId(sessionId)) return { ok: false, status: 400, error: "Invalid sessionId" };
		if (ctx.configStore.get().subagents?.enabled !== true) {
			return { ok: true, enabled: false };
		}
		const sessionPath = await ctx.sessionFileFromId(ctx.sessionDir, sessionId);
		if (!sessionPath) return { ok: false, status: 404, error: "Session not found" };
		return { ok: true, enabled: true, sessionPath };
	};

	const fetchOverview = async (sessionId: string, sessionPath: string) => {
		const executor = getAgentExecutor();
		if (typeof executor.callSubagentRpc !== "function") {
			return {
				enabled: true,
				ready: false,
				fleet: null,
				asyncSnapshot: null,
				error: { code: "rpc_unavailable", message: "Executor does not support subagent RPC" },
			};
		}
		const res = await executor.callSubagentRpc(sessionId, sessionPath, "status", {});
		if (!res.ok) {
			return {
				enabled: true,
				ready: false,
				fleet: null,
				asyncSnapshot: null,
				error: res.error,
			};
		}
		const overview = toOverview(res.data);
		const { runs, completions } = await backfillTerminalAsyncRuns({
			sessionPath,
			existingRuns: overview.asyncSnapshot?.runs ?? [],
			asyncRunsRoot: ctx.asyncRunsRoot,
		});
		return {
			...overview,
			...(overview.asyncSnapshot ? { asyncSnapshot: { runs } } : {}),
			...(completions.length > 0 ? { terminalCompletions: completions } : {}),
		};
	};

	app.get("/api/subagents/:sessionId", async (c) => {
		const sessionId = c.req.param("sessionId");
		const resolved = await resolveEnabledSession(sessionId);
		if (!resolved.ok) return honoJson(c, resolved.status, { error: resolved.error });
		if (!resolved.enabled) {
			return honoJson(c, 200, { enabled: false, ready: false, fleet: null, asyncSnapshot: null, error: null });
		}
		const overview = await fetchOverview(sessionId, resolved.sessionPath);
		return honoJson(c, 200, overview);
	});

	app.get("/api/subagents/:sessionId/stream", async (c) => {
		const sessionId = c.req.param("sessionId");
		const resolved = await resolveEnabledSession(sessionId);
		if (!resolved.ok) return honoJson(c, resolved.status, { error: resolved.error });

		const sse = openSse(c);
		if (!resolved.enabled) {
			sse.send({ type: "snapshot", overview: { enabled: false, ready: false, fleet: null, asyncSnapshot: null, error: null } });
			sse.finish();
			return sse.response;
		}

		let refreshTimer: ReturnType<typeof setTimeout> | null = null;
		let pollTimer: ReturnType<typeof setTimeout> | null = null;
		let inFlight = false;
		let dirty = false;

		const clearTimers = () => {
			if (refreshTimer) { clearTimeout(refreshTimer); refreshTimer = null; }
			if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
		};

		const scheduleActivePoll = (activeCount: number) => {
			if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
			if (sse.closed || activeCount <= 0) return;
			// Fallback polling only runs while the session actually has live work,
			// because `subagent:jobs-changed` does not fire under headless SDK mode.
			pollTimer = setTimeout(() => {
				pollTimer = null;
				void runRefresh();
			}, 2_000);
			pollTimer.unref?.();
		};

		const runRefresh = async () => {
			if (sse.closed) return;
			if (inFlight) {
				dirty = true;
				return;
			}
			inFlight = true;
			try {
				const overview = await fetchOverview(sessionId, resolved.sessionPath);
				if (sse.closed) return;
				sse.send({ type: "snapshot", overview });
				const activeCount = countActiveFromStatus(overview);
				scheduleActivePoll(activeCount);
			} catch (err) {
				log.warn({ err, sessionId }, "subagent SSE refresh failed");
			} finally {
				inFlight = false;
				if (dirty && !sse.closed) {
					dirty = false;
					scheduleRefresh();
				}
			}
		};

		const scheduleRefresh = () => {
			if (sse.closed || refreshTimer) return;
			refreshTimer = setTimeout(() => {
				refreshTimer = null;
				void runRefresh();
			}, 250);
			refreshTimer.unref?.();
		};

		const unsubscribe = ctx.eventHub.subscribe(sessionId, (eventType, hint) => {
			if (sse.closed) return;
			sse.send({ type: "event", eventType, hint });
			scheduleRefresh();
		});

		sse.onClose(() => {
			clearTimers();
			unsubscribe();
		});

		void runRefresh();
		return sse.response;
	});

	app.get("/api/subagents/:sessionId/runs/:runId", requireAgent, async (c) => {
		const sessionId = c.req.param("sessionId");
		const runId = c.req.param("runId");
		if (!isSafeId(runId)) return honoJson(c, 400, { error: "Invalid runId" });
		const resolved = await resolveEnabledSession(sessionId);
		if (!resolved.ok) return honoJson(c, resolved.status, { error: resolved.error });
		if (!resolved.enabled) return honoJson(c, 503, { error: "Subagents are disabled" });

		const rawView = c.req.query("view");
		const view = rawView === "debug" ? "debug" : "transcript";
		const rawLines = Number(c.req.query("lines") ?? "80");
		const lines = Number.isFinite(rawLines) ? Math.max(1, Math.min(SUBAGENT_TRANSCRIPT_MAX_LINES, Math.floor(rawLines))) : 80;
		const rawIndex = c.req.query("index");
		const indexNum = rawIndex !== undefined ? Number(rawIndex) : undefined;
		const index = indexNum !== undefined && Number.isInteger(indexNum) && indexNum >= 0 ? indexNum : undefined;

		const executor = getAgentExecutor();
		if (typeof executor.callSubagentRpc !== "function") {
			return honoJson(c, 503, { error: "Subagent RPC unavailable" });
		}
		const res = await executor.callSubagentRpc(sessionId, resolved.sessionPath, "status", {
			id: runId,
			view,
			lines,
			...(index !== undefined ? { index } : {}),
		});
		if (!res.ok) {
			return honoJson(c, statusCodeForRpcError(res.error.code), { error: res.error.message, code: res.error.code });
		}
		return honoJson(c, 200, { runId, ...(index !== undefined ? { index } : {}), data: res.data });
	});

	app.post("/api/subagents/:sessionId/runs/:runId/stop", requireAgent, async (c) => {
		const sessionId = c.req.param("sessionId");
		const runId = c.req.param("runId");
		if (!isSafeId(runId)) return honoJson(c, 400, { error: "Invalid runId" });
		const resolved = await resolveEnabledSession(sessionId);
		if (!resolved.ok) return honoJson(c, resolved.status, { error: resolved.error });
		if (!resolved.enabled) return honoJson(c, 503, { error: "Subagents are disabled" });

		const body = await parseHonoValidatedBody(c, SubagentStopRequestSchema);
		const executor = getAgentExecutor();
		if (typeof executor.callSubagentRpc !== "function") {
			return honoJson(c, 503, { error: "Subagent RPC unavailable" });
		}
		const method = body.interrupt ? "interrupt" : "stop";
		const params: Record<string, unknown> = {
			id: runId,
			...(body.childId && isSafeId(body.childId) ? { childId: body.childId } : {}),
		};
		const res = await executor.callSubagentRpc(sessionId, resolved.sessionPath, method, params);
		if (!res.ok) {
			return honoJson(c, statusCodeForRpcError(res.error.code), { error: res.error.message, code: res.error.code });
		}
		return honoJson(c, 200, { ok: true, method, data: res.data });
	});

	app.post("/api/subagents/:sessionId/runs/:runId/steer", requireAgent, async (c) => {
		const sessionId = c.req.param("sessionId");
		const runId = c.req.param("runId");
		if (!isSafeId(runId)) return honoJson(c, 400, { error: "Invalid runId" });
		const resolved = await resolveEnabledSession(sessionId);
		if (!resolved.ok) return honoJson(c, resolved.status, { error: resolved.error });
		if (!resolved.enabled) return honoJson(c, 503, { error: "Subagents are disabled" });

		const body = await parseHonoValidatedBody(c, SubagentSteerRequestSchema);
		const message = typeof body.message === "string" ? body.message.trim() : "";
		if (!message) return honoJson(c, 400, { error: "Message is required" });
		if (message.length > SUBAGENT_STEER_MAX_CHARS) {
			return honoJson(c, 400, { error: `Message exceeds ${SUBAGENT_STEER_MAX_CHARS} characters` });
		}
		const index = typeof body.index === "number" && Number.isInteger(body.index) && body.index >= 0
			? body.index
			: undefined;

		const executor = getAgentExecutor();
		if (typeof executor.callSubagentRpc !== "function") {
			return honoJson(c, 503, { error: "Subagent RPC unavailable" });
		}
		const res = await executor.callSubagentRpc(sessionId, resolved.sessionPath, "steer", {
			id: runId,
			message,
			...(body.mode ? { mode: body.mode } : {}),
			...(index !== undefined ? { index } : {}),
		});
		if (!res.ok) {
			return honoJson(c, statusCodeForRpcError(res.error.code), { error: res.error.message, code: res.error.code });
		}
		return honoJson(c, 200, { ok: true, data: res.data });
	});
}
