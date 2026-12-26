import type { IncomingMessage as HttpReq, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import type { ChannelRegistry } from "../../channels/channel.js";
import type { JobStore } from "../../scheduler/job-store.js";
import type { ScheduledJob } from "../../scheduler/types.js";
import { executeJob, type JobRunResult } from "../../scheduler/job-runner.js";
import { resolveReminderRunAt, validateCron } from "../../scheduler/cron-utils.js";
import { json, matchRoute, readBody } from "../http-helpers.js";
import type { CheckInStore } from "../../checkins/check-in-store.js";
import { isLearningJob, resolveSlotReferenceDate } from "../../shared/checkin-contract.js";
import { logger } from "../../logger.js";
import { questionBridge } from "../../agent/question-bridge.js";
import { permissionBridge } from "../../agent/permission-bridge.js";
import { streamRegistry } from "../../chat/stream-registry.js";
import { cancelDeferredRun, cancelDeferredRunsForJob, isDeferredExecuting } from "../../scheduler/deferred-runs.js";

type JobRunStreamEvent =
	| { type: "job_state"; status: "queued" | "running" }
	| { type: "text_start"; contentIndex?: number }
	| { type: "text_delta"; delta: string; contentIndex?: number }
	| { type: "text_end"; contentIndex?: number }
	| { type: "thinking_start"; contentIndex?: number }
	| { type: "thinking_delta"; delta: string; contentIndex?: number }
	| { type: "thinking_end"; contentIndex?: number }
	| { type: "tool_start"; toolCallId: string; toolName: string; args?: unknown }
	| { type: "tool_update"; toolCallId: string; toolName: string; args?: unknown; partialResult?: unknown }
	| { type: "tool_end"; toolCallId: string; toolName: string; result?: unknown; isError?: boolean }
	| { type: "question"; questionId: string; params: unknown; turnId?: string; toolCallId?: string }
	| { type: "question_resolved"; questionId: string; cancelled?: boolean; error?: string }
	| { type: "permission_request"; requestId: string; turnId?: string; [key: string]: unknown }
	| { type: "permission_resolved"; requestId: string; decision?: string; allowed?: boolean }
	| { type: "job_result"; result: JobRunResult }
	| { type: "error"; message: string };

const MAX_TOOL_PAYLOAD = 8_000;

/** Tool args/results can be huge (file reads, command output); keep the SSE frame small. */
function compactToolPayload(value: unknown): unknown {
	if (typeof value === "string") {
		return value.length > MAX_TOOL_PAYLOAD ? `${value.slice(0, MAX_TOOL_PAYLOAD)}…[truncated]` : value;
	}
	if (value === undefined || value === null) return undefined;
	try {
		const json = JSON.stringify(value);
		if (typeof json === "string" && json.length > MAX_TOOL_PAYLOAD) {
			return { truncated: true, preview: json.slice(0, MAX_TOOL_PAYLOAD) };
		}
	} catch {
		return String(value).slice(0, MAX_TOOL_PAYLOAD);
	}
	return value;
}

/**
 * Map a raw pi AgentSessionEvent to the job-run SSE vocabulary. Returns null
 * for events the job chat bubble does not render. Exported for tests.
 */
export function jobStreamEventFromAgent(event: unknown): JobRunStreamEvent | null {
	if (!event || typeof event !== "object") return null;
	const record = event as Record<string, unknown>;
	if (typeof record.toolCallId === "string" && record.toolCallId) {
		const toolName = typeof record.toolName === "string" && record.toolName ? record.toolName : "tool";
		if (record.type === "tool_execution_start") {
			const args = compactToolPayload(record.args);
			return { type: "tool_start", toolCallId: record.toolCallId, toolName, ...(args === undefined ? {} : { args }) };
		}
		if (record.type === "tool_execution_update") {
			const args = compactToolPayload(record.args);
			const partialResult = compactToolPayload(record.partialResult);
			return {
				type: "tool_update",
				toolCallId: record.toolCallId,
				toolName,
				...(args === undefined ? {} : { args }),
				...(partialResult === undefined ? {} : { partialResult }),
			};
		}
		if (record.type === "tool_execution_end") {
			const result = compactToolPayload(record.result);
			return {
				type: "tool_end",
				toolCallId: record.toolCallId,
				toolName,
				...(result === undefined ? {} : { result }),
				isError: record.isError === true,
			};
		}
	}
	const assistantMessageEvent = record.assistantMessageEvent as {
		type?: unknown;
		delta?: unknown;
		contentIndex?: unknown;
	} | undefined;
	if (record.type !== "message_update" || !assistantMessageEvent) return null;
	const assistant = assistantMessageEvent;
	const contentIndex = typeof assistant.contentIndex === "number" ? assistant.contentIndex : undefined;
	switch (assistant.type) {
		case "text_start":
			return { type: "text_start", ...(contentIndex === undefined ? {} : { contentIndex }) };
		case "text_delta":
			return typeof assistant.delta === "string"
				? { type: "text_delta", delta: assistant.delta, ...(contentIndex === undefined ? {} : { contentIndex }) }
				: null;
		case "text_end":
			return { type: "text_end", ...(contentIndex === undefined ? {} : { contentIndex }) };
		case "thinking_start":
			return { type: "thinking_start", ...(contentIndex === undefined ? {} : { contentIndex }) };
		case "thinking_delta":
			return typeof assistant.delta === "string"
				? { type: "thinking_delta", delta: assistant.delta, ...(contentIndex === undefined ? {} : { contentIndex }) }
				: null;
		case "thinking_end":
			return { type: "thinking_end", ...(contentIndex === undefined ? {} : { contentIndex }) };
		default:
			return null;
	}
}

function writeJobStreamEvent(res: ServerResponse, event: JobRunStreamEvent): boolean {
	if (res.writableEnded || res.destroyed) return false;
	try {
		res.write(`data: ${JSON.stringify(event)}\n\n`);
		return true;
	} catch {
		return false;
	}
}

export interface JobsRouteContext {
	jobStore: JobStore;
	channelRegistry: ChannelRegistry;
	checkInStore?: CheckInStore;
	resolveSessionPath?: (sessionId: string) => string | null;
	/** Verify that a job's configured workspace still exists before saving or running. */
	workspaceExists?: (workspaceId: string) => boolean;
	/** Tag the target session as scheduler-born so the sidebar badges it. */
	recordJobRunSession?: (sessionId: string) => void;
	/** Abort the in-flight manual job run streaming into this session. */
	abortJobRun?: (sessionId: string) => Promise<boolean>;
}

/**
 * /api/jobs* route domain. Returns true when the request was handled.
 * Extracted verbatim from server.ts during the P2 route split (blocks were
 * originally at two sites in the giant handler; relative order within the
 * domain is preserved) — behavior unchanged.
 */
export async function handleJobsRoutes(
	req: HttpReq,
	res: ServerResponse,
	method: string,
	url: string,
	ctx: JobsRouteContext,
): Promise<boolean> {
	const { jobStore, channelRegistry } = ctx;

	if (method === "GET" && url === "/api/jobs") {
		json(res, 200, await jobStore.listAsync());
		return true;
	}

	if (method === "GET" && url === "/api/jobs/status") {
		json(res, 200, await jobStore.getStatusAsync());
		return true;
	}

	if (method === "GET" && url === "/api/jobs/runs") {
		json(res, 200, await jobStore.listRunsAsync());
		return true;
	}

	if (method === "POST" && url === "/api/jobs") {
		const { scheduledDate, runAt: ignoredRunAt, ...body } = await readBody(req) as Parameters<JobStore["create"]>[0] & { scheduledDate?: unknown };
		void ignoredRunAt;
		if (typeof body.cron !== "string") {
			json(res, 400, { error: "cron is required" });
			return true;
		}
		const cronCheck = validateCron(body.cron, typeof body.timezone === "string" ? body.timezone : undefined);
		if (!cronCheck.ok) {
			json(res, 400, { error: `Invalid cron: ${cronCheck.error}` });
			return true;
		}
		if (body.channel && !channelRegistry.get(body.channel)) {
			json(res, 400, { error: `Channel not registered: ${body.channel}. Enable it in settings first.` });
			return true;
		}
		const normalizedWorkspaceId = typeof body.workspaceId === "string" ? body.workspaceId.trim() : "";
		if (normalizedWorkspaceId && ctx.workspaceExists && !ctx.workspaceExists(normalizedWorkspaceId)) {
			json(res, 400, { error: "指定的工作区不存在，请重新选择工作区。" });
			return true;
		}
		const runAt = reminderRunAt(scheduledDate, body, jobStore.defaultTimezone);
		if (scheduledDate != null && !runAt) {
			json(res, 400, { error: "A future date matching the reminder schedule is required" });
			return true;
		}
		const job = await jobStore.createAsync({ ...body, workspaceId: normalizedWorkspaceId || undefined, runAt });
		json(res, 201, job);
		return true;
	}

	const runsMatch = matchRoute("GET", method, url, "/api/jobs/:id/runs");
	if (runsMatch) {
		json(res, 200, jobStore.listRuns(runsMatch.id));
		return true;
	}

	const stopMatch = matchRoute("POST", method, url, "/api/jobs/run/stop");
	if (stopMatch) {
		const body = await readBody(req) as Record<string, unknown>;
		const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
		if (!sessionId) {
			json(res, 400, { error: "sessionId is required" });
			return true;
		}
		const stopped = ctx.abortJobRun ? await ctx.abortJobRun(sessionId) : false;
		if (stopped) logger.info({ sessionId }, "Manual job run stop requested");
		else logger.warn({ sessionId }, "Job stop request not applied: no matching in-flight run");
		json(res, 200, { stopped });
		return true;
	}

	const runStreamMatch = matchRoute("POST", method, url, "/api/jobs/:id/run/stream");
	if (runStreamMatch) {
		const job = jobStore.get(runStreamMatch.id);
		if (!job) {
			json(res, 404, { error: "Job not found" });
			return true;
		}
		if (job.workspaceId && ctx.workspaceExists && !ctx.workspaceExists(job.workspaceId)) {
			json(res, 409, { error: "该任务指定的工作区已不存在，请在编辑任务中重新选择工作区。" });
			return true;
		}
		const body = await readBody(req) as Record<string, unknown>;
		const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
		if (!sessionId) {
			json(res, 400, { error: "sessionId is required for streaming job runs" });
			return true;
		}
		const explicitOccurrenceId = typeof body.occurrenceId === "string" ? body.occurrenceId.trim() : "";
		// Resolve the target session BEFORE claiming the slot: a 404 here must
		// not leak the claim, which would wedge the occurrence (auto-exec is
		// blocked by isOccurrenceClaimed, manual retries 409) until restart.
		const sessionPath = ctx.resolveSessionPath?.(sessionId);
		if (!sessionPath) {
			json(res, 404, { error: "Session not found" });
			return true;
		}
		// Reserve the session before claiming any occurrence so concurrent chat
		// turns or session deletions cannot race with this manual job stream.
		const runTurnId = randomUUID();
		if (!streamRegistry.acquireSessionRun(sessionId, runTurnId)) {
			json(res, 409, { error: "Session already has an active chat or job turn" });
			return true;
		}
		// Resolve the slot even when the caller omits occurrenceId (e.g. "Run"
		// from the job list) so we still cancel any pending deferred timer and
		// acquire the per-slot execution lock instead of double-running.
		const effectiveOccurrenceId = explicitOccurrenceId
			|| (isLearningJob(job) && ctx.checkInStore
				? (await (ctx.checkInStore.resolveOccurrenceAsync
					? ctx.checkInStore.resolveOccurrenceAsync(job.id)
					: Promise.resolve(ctx.checkInStore.resolveOccurrence(job.id))))?.occurrenceId ?? ""
				: "");
		let claimedOccurrenceId = "";
		if (effectiveOccurrenceId) {
			cancelDeferredRun(effectiveOccurrenceId);
			if (isDeferredExecuting(effectiveOccurrenceId)) {
				streamRegistry.releaseSessionRun(sessionId, runTurnId);
				json(res, 409, { error: "This slot's auto-execution already started." });
				return true;
			}
			if (isLearningJob(job) && ctx.checkInStore) {
				const claimed = ctx.checkInStore.claimOccurrenceAsync
					? await ctx.checkInStore.claimOccurrenceAsync(effectiveOccurrenceId)
					: ctx.checkInStore.claimOccurrence(effectiveOccurrenceId);
				if (!claimed) {
					streamRegistry.releaseSessionRun(sessionId, runTurnId);
					json(res, 409, { error: "This slot is already being handled." });
					return true;
				}
				const slotReferenceDate = resolveSlotReferenceDate(effectiveOccurrenceId);
				const resolved = ctx.checkInStore.resolveOccurrenceAsync
					? await ctx.checkInStore.resolveOccurrenceAsync(job.id, effectiveOccurrenceId, slotReferenceDate)
					: ctx.checkInStore.resolveOccurrence(job.id, effectiveOccurrenceId, slotReferenceDate);
				if (!resolved) {
					try {
						if (ctx.checkInStore.releaseOccurrenceClaimAsync) await ctx.checkInStore.releaseOccurrenceClaimAsync(effectiveOccurrenceId);
						else ctx.checkInStore.releaseOccurrenceClaim(effectiveOccurrenceId);
					} finally {
						streamRegistry.releaseSessionRun(sessionId, runTurnId);
					}
					json(res, 409, { error: "Learning schedule slot is no longer pending." });
					return true;
				}
				claimedOccurrenceId = effectiveOccurrenceId;
			}
		}
		ctx.recordJobRunSession?.(sessionId);

		res.writeHead(200, {
			"Content-Type": "text/event-stream",
			"Cache-Control": "no-cache",
			"Connection": "keep-alive",
			"X-Accel-Buffering": "no",
		});
		let disconnected = false;
		let responseEnded = false;
		const heartbeat = setInterval(() => {
			if (disconnected || responseEnded) return;
			try {
				res.write(": heartbeat\n\n");
			} catch {
				disconnected = true;
			}
		}, 15_000);
		const finish = () => {
			if (responseEnded) return;
			responseEnded = true;
			clearInterval(heartbeat);
			if (!disconnected && !res.writableEnded) {
				res.write("data: [DONE]\n\n");
				res.end();
			}
		};
		writeJobStreamEvent(res, { type: "job_state", status: "queued" });
		logger.info({ jobId: job.id, sessionId }, "Manual job run stream opened");
		// Bind question/permission bridges ONLY when this run actually acquires
		// the pi-runner queue slot (onStart). Binding earlier while queued would
		// supersede and cancel a currently active chat turn's pending card.
		const bindInteractiveBridges = () => {
			if (disconnected) return;
			writeJobStreamEvent(res, { type: "job_state", status: "running" });
			questionBridge.bindTurn({
				sessionId,
				turnId: runTurnId,
				timeoutMs: 30 * 60_000,
				emit: (event) => {
					const forwarded = event.type === "question" ? { ...event, turnId: runTurnId } : event;
					writeJobStreamEvent(res, forwarded as JobRunStreamEvent);
				},
			});
			permissionBridge.bindTurn({
				sessionId,
				turnId: runTurnId,
				timeoutMs: 30 * 60_000,
				emit: (event) => {
					const forwarded = event.type === "permission_request" ? { ...event, turnId: runTurnId } : event;
					writeJobStreamEvent(res, forwarded as JobRunStreamEvent);
				},
			});
		};
		const unbindInteractiveBridges = (reason: string) => {
			questionBridge.unbindTurn({ sessionId, turnId: runTurnId, reason });
			permissionBridge.unbindTurn({ sessionId, turnId: runTurnId, reason });
		};
		const onStreamClosed = () => {
			if (disconnected) return;
			disconnected = true;
			clearInterval(heartbeat);
			// The run itself keeps going server-side; only the live view is lost.
			logger.info({ jobId: job.id, sessionId }, "Manual job run stream disconnected");
			// Nobody can answer a question with the stream gone — release if bound to this turn.
			unbindInteractiveBridges("client_disconnected");
		};
		res.on("close", onStreamClosed);
		res.on("error", onStreamClosed);
		try {
			const result = await executeJob(
				job,
				jobStore,
				channelRegistry,
				"api",
				ctx.checkInStore,
				{
					sessionPath,
					occurrenceId: effectiveOccurrenceId || undefined,
					turnToken: runTurnId,
					externalSessionRun: true,
					onStart: bindInteractiveBridges,
					onFinish: () => unbindInteractiveBridges("finished"),
					onEvent: (event) => {
						const normalized = jobStreamEventFromAgent(event);
						if (normalized && !writeJobStreamEvent(res, normalized)) disconnected = true;
					},
				},
			);
			logger.info({ jobId: job.id, sessionId, runId: result.runId, success: result.success }, "Manual job run stream finished");
			// A fulfilled slot keeps its claim; a failed one is released so the
			// check-in card can retry it.
			if (claimedOccurrenceId && !result.success) {
				if (ctx.checkInStore?.releaseOccurrenceClaimAsync) await ctx.checkInStore.releaseOccurrenceClaimAsync(claimedOccurrenceId);
				else ctx.checkInStore?.releaseOccurrenceClaim(claimedOccurrenceId);
			}
			if (!disconnected) writeJobStreamEvent(res, { type: "job_result", result });
		} catch (err) {
			logger.error({ err, jobId: job.id, sessionId }, "Manual job run stream failed");
			if (claimedOccurrenceId) {
				if (ctx.checkInStore?.releaseOccurrenceClaimAsync) await ctx.checkInStore.releaseOccurrenceClaimAsync(claimedOccurrenceId);
				else ctx.checkInStore?.releaseOccurrenceClaim(claimedOccurrenceId);
			}
			if (!disconnected) {
				writeJobStreamEvent(res, { type: "error", message: err instanceof Error ? err.message : String(err) });
			}
		} finally {
			unbindInteractiveBridges("finished");
			streamRegistry.releaseSessionRun(sessionId, runTurnId);
			finish();
		}
		return true;
	}

	const runMatch = matchRoute("POST", method, url, "/api/jobs/:id/run");
	if (runMatch) {
		const job = jobStore.get(runMatch.id);
		if (!job) {
			json(res, 404, { error: "Job not found" });
			return true;
		}
		if (job.workspaceId && ctx.workspaceExists && !ctx.workspaceExists(job.workspaceId)) {
			json(res, 409, { error: "该任务指定的工作区已不存在，请在编辑任务中重新选择工作区。" });
			return true;
		}
		const body = await readBody(req) as Record<string, unknown>;
		const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
		const explicitOccurrenceId = typeof body.occurrenceId === "string" ? body.occurrenceId.trim() : "";
		const sessionPath = sessionId ? ctx.resolveSessionPath?.(sessionId) : undefined;
		if (sessionId && !sessionPath) {
			json(res, 404, { error: "Session not found" });
			return true;
		}
		const runTurnId = sessionId ? randomUUID() : "";
		if (sessionId && !streamRegistry.acquireSessionRun(sessionId, runTurnId)) {
			json(res, 409, { error: "Session already has an active chat or job turn" });
			return true;
		}
		const effectiveOccurrenceId = explicitOccurrenceId
			|| (isLearningJob(job) && ctx.checkInStore
				? (await (ctx.checkInStore.resolveOccurrenceAsync
					? ctx.checkInStore.resolveOccurrenceAsync(job.id)
					: Promise.resolve(ctx.checkInStore.resolveOccurrence(job.id))))?.occurrenceId ?? ""
				: "");
		let claimedOccurrenceId = "";
		if (effectiveOccurrenceId) {
			cancelDeferredRun(effectiveOccurrenceId);
			if (isDeferredExecuting(effectiveOccurrenceId)) {
				if (sessionId) streamRegistry.releaseSessionRun(sessionId, runTurnId);
				json(res, 409, { error: "This slot's auto-execution already started." });
				return true;
			}
			if (isLearningJob(job) && ctx.checkInStore) {
				const claimed = ctx.checkInStore.claimOccurrenceAsync
					? await ctx.checkInStore.claimOccurrenceAsync(effectiveOccurrenceId)
					: ctx.checkInStore.claimOccurrence(effectiveOccurrenceId);
				if (!claimed) {
					if (sessionId) streamRegistry.releaseSessionRun(sessionId, runTurnId);
					json(res, 409, { error: "This slot is already being handled." });
					return true;
				}
				const slotReferenceDate = resolveSlotReferenceDate(effectiveOccurrenceId);
				const resolved = ctx.checkInStore.resolveOccurrenceAsync
					? await ctx.checkInStore.resolveOccurrenceAsync(job.id, effectiveOccurrenceId, slotReferenceDate)
					: ctx.checkInStore.resolveOccurrence(job.id, effectiveOccurrenceId, slotReferenceDate);
				if (!resolved) {
					try {
						if (ctx.checkInStore.releaseOccurrenceClaimAsync) await ctx.checkInStore.releaseOccurrenceClaimAsync(effectiveOccurrenceId);
						else ctx.checkInStore.releaseOccurrenceClaim(effectiveOccurrenceId);
					} finally {
						if (sessionId) streamRegistry.releaseSessionRun(sessionId, runTurnId);
					}
					json(res, 409, { error: "Learning schedule slot is no longer pending." });
					return true;
				}
				claimedOccurrenceId = effectiveOccurrenceId;
			}
		}
		if (sessionId) ctx.recordJobRunSession?.(sessionId);
		try {
			const result = await executeJob(
				job,
				jobStore,
				channelRegistry,
				"api",
				ctx.checkInStore,
				sessionPath || effectiveOccurrenceId
					? {
						sessionPath: sessionPath || undefined,
						occurrenceId: effectiveOccurrenceId || undefined,
						externalSessionRun: Boolean(sessionId),
					}
					: undefined,
			);
			if (claimedOccurrenceId && !result.success) {
				if (ctx.checkInStore?.releaseOccurrenceClaimAsync) await ctx.checkInStore.releaseOccurrenceClaimAsync(claimedOccurrenceId);
				else ctx.checkInStore?.releaseOccurrenceClaim(claimedOccurrenceId);
			}
			json(res, 200, result);
		} catch (err) {
			if (claimedOccurrenceId) {
				if (ctx.checkInStore?.releaseOccurrenceClaimAsync) await ctx.checkInStore.releaseOccurrenceClaimAsync(claimedOccurrenceId);
				else ctx.checkInStore?.releaseOccurrenceClaim(claimedOccurrenceId);
			}
			throw err;
		} finally {
			if (sessionId) streamRegistry.releaseSessionRun(sessionId, runTurnId);
		}
		return true;
	}

	const patchMatch = matchRoute("PATCH", method, url, "/api/jobs/:id");
	if (patchMatch) {
		const { scheduledDate, runAt: ignoredRunAt, ...body } = await readBody(req) as Partial<ScheduledJob> & { scheduledDate?: unknown };
		void ignoredRunAt;
		const patch: Partial<ScheduledJob> = body;
		const current = jobStore.get(patchMatch.id);
		if (!current) {
			json(res, 404, { error: "Job not found" });
			return true;
		}
		if (scheduledDate !== undefined) {
			const runAt = reminderRunAt(scheduledDate, { ...current, ...body }, jobStore.defaultTimezone);
			if (scheduledDate !== null && !runAt) {
				json(res, 400, { error: "A future date matching the reminder schedule is required" });
				return true;
			}
			patch.runAt = runAt ?? null;
		} else if (current.runAt && ((body.cron !== undefined && body.cron !== current.cron)
			|| (body.timezone !== undefined && body.timezone !== current.timezone)
			|| (body.taskType !== undefined && body.taskType !== current.taskType)
			|| (body.enabled && !current.enabled && +new Date(current.runAt) <= Date.now()))) {
			json(res, 400, { error: "Set a new date or select a repeating schedule" });
			return true;
		}
		if (typeof body.cron === "string") {
			const cronCheck = validateCron(body.cron, body.timezone ?? current.timezone);
			if (!cronCheck.ok) {
				json(res, 400, { error: `Invalid cron: ${cronCheck.error}` });
				return true;
			}
		}
		if (body.channel && !channelRegistry.get(body.channel)) {
			json(res, 400, { error: `Channel not registered: ${body.channel}. Enable it in settings first.` });
			return true;
		}
		if ("workspaceId" in body) {
			const normalizedWorkspaceId = typeof body.workspaceId === "string" ? body.workspaceId.trim() : "";
			if (normalizedWorkspaceId && ctx.workspaceExists && !ctx.workspaceExists(normalizedWorkspaceId)) {
				json(res, 400, { error: "指定的工作区不存在，请重新选择工作区。" });
				return true;
			}
			patch.workspaceId = normalizedWorkspaceId || undefined;
		}
		const updated = await jobStore.mutate(patchMatch.id, () => patch);
		if (!updated) {
			json(res, 404, { error: "Job not found" });
			return true;
		}
		if (!updated.enabled || patch.cron !== undefined || patch.timezone !== undefined || patch.taskType !== undefined) {
			cancelDeferredRunsForJob(patchMatch.id);
		}
		json(res, 200, updated);
		return true;
	}

	const deleteMatch = matchRoute("DELETE", method, url, "/api/jobs/:id");
	if (deleteMatch) {
		const deleted = await jobStore.deleteAsync(deleteMatch.id);
		if (!deleted) {
			json(res, 404, { error: "Job not found" });
			return true;
		}
		cancelDeferredRunsForJob(deleteMatch.id);
		json(res, 204, null);
		return true;
	}

	return false;
}

function reminderRunAt(value: unknown, job: Pick<ScheduledJob, "cron" | "timezone" | "taskType">, fallbackTimezone: string): string | undefined {
	if (typeof value !== "string" || (job.taskType !== "push_reminder" && job.taskType !== "check_in_reminder")) return undefined;
	const runAt = resolveReminderRunAt(value, job.cron, job.timezone || fallbackTimezone);
	return runAt && +new Date(runAt) > Date.now() ? runAt : undefined;
}
