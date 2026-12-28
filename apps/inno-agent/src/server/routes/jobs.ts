import { RESPONSE_ALREADY_SENT } from "@hono/node-server/utils/response";
import { randomUUID } from "node:crypto";
import type { ChannelRegistry } from "../../channels/channel.js";
import type { JobStore } from "../../scheduler/job-store.js";
import type { ScheduledJob } from "../../scheduler/types.js";
import { executeJob, type JobRunResult } from "../../scheduler/job-runner.js";
import { computeNextRunAt, resolveReminderRunAt, validateCron } from "../../scheduler/cron-utils.js";
import { honoJson, type HttpApp, parseHonoValidatedBody, requireAgent } from "../hono-helpers.js";
import { JsonObjectSchema } from "../route-schemas.js";
import { openSse, type SseStream } from "../sse.js";
import type { CheckInStore } from "../../checkins/check-in-store.js";
import { isLearningJob, resolveSlotReferenceDate } from "../../shared/checkin-contract.js";
import { logger } from "../../logger.js";
import { questionBridge } from "../../agent/question-bridge.js";
import { permissionBridge } from "../../agent/permission-bridge.js";
import { streamRegistry } from "../../chat/stream-registry.js";
import { cancelDeferredRun, cancelDeferredRunsForJob, isDeferredExecuting } from "../../scheduler/deferred-runs.js";
import { getAgentExecutor } from "../../agent/executor.js";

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

export interface JobsRouteContext {
	jobStore: JobStore;
	channelRegistry: ChannelRegistry;
	checkInStore?: CheckInStore;
	resolveSessionPath?: (sessionId: string) => string | null | Promise<string | null>;
	/** Verify that a job's configured workspace still exists before saving or running. */
	workspaceExists?: (workspaceId: string) => boolean | Promise<boolean>;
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
function reminderRunAt(value: unknown, job: Pick<ScheduledJob, "cron" | "timezone" | "taskType">, fallbackTimezone: string): string | undefined {
	if (typeof value !== "string" || (job.taskType !== "push_reminder" && job.taskType !== "check_in_reminder")) return undefined;
	const runAt = resolveReminderRunAt(value, job.cron, job.timezone || fallbackTimezone);
	return runAt && +new Date(runAt) > Date.now() ? runAt : undefined;
}

export function registerJobsRoutes(app: HttpApp, ctx: JobsRouteContext) {
	app.get("/api/jobs", async (c) => honoJson(c, 200, await ctx.jobStore.listAsync()));
	app.get("/api/jobs/status", async (c) => honoJson(c, 200, await ctx.jobStore.getStatusAsync()));
	app.get("/api/jobs/runs", async (c) => honoJson(c, 200, await ctx.jobStore.listRunsAsync()));
	app.get("/api/jobs/in-app-reminders", async (c) => honoJson(c, 200, await ctx.jobStore.inAppReminders.listAsync()));
	app.post("/api/jobs/in-app-reminders/:id/dismiss", async (c) => {
		const dismissed = await ctx.jobStore.inAppReminders.dismissAsync(c.req.param("id"));
		return honoJson(c, 200, { dismissed });
	});

	app.post("/api/jobs", async (c) => {
		const { jobStore, channelRegistry } = ctx;
		const { scheduledDate, runAt: ignoredRunAt, ...body } = await parseHonoValidatedBody(c, JsonObjectSchema) as Parameters<JobStore["create"]>[0] & { scheduledDate?: unknown };
		void ignoredRunAt;
		if (typeof body.cron !== "string") return honoJson(c, 400, { error: "cron is required" });
		const cronCheck = validateCron(body.cron, typeof body.timezone === "string" ? body.timezone : undefined);
		if (!cronCheck.ok) return honoJson(c, 400, { error: `Invalid cron: ${cronCheck.error}` });
		if (body.channel && !channelRegistry.get(body.channel)) {
			return honoJson(c, 400, { error: `Channel not registered: ${body.channel}. Enable it in settings first.` });
		}
		const normalizedWorkspaceId = typeof body.workspaceId === "string" ? body.workspaceId.trim() : "";
		if (normalizedWorkspaceId && ctx.workspaceExists && !await ctx.workspaceExists(normalizedWorkspaceId)) {
			return honoJson(c, 400, { error: "指定的工作区不存在，请重新选择工作区。" });
		}
		const runAt = reminderRunAt(scheduledDate, body, jobStore.defaultTimezone);
		if (scheduledDate != null && !runAt) {
			return honoJson(c, 400, { error: "A future date matching the reminder schedule is required" });
		}
		const job = await jobStore.createAsync({ ...body, workspaceId: normalizedWorkspaceId || undefined, runAt });
		return honoJson(c, 201, job);
	});

	app.post("/api/jobs/run/stop", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
		if (!sessionId) return honoJson(c, 400, { error: "sessionId is required" });
		const stopped = ctx.abortJobRun ? await ctx.abortJobRun(sessionId) : false;
		if (stopped) logger.info({ sessionId }, "Manual job run stop requested");
		else logger.warn({ sessionId }, "Job stop request not applied: no matching in-flight run");
		return honoJson(c, 200, { stopped });
	});

	app.get("/api/jobs/:id/runs", async (c) => honoJson(c, 200, await ctx.jobStore.listRunsAsync(c.req.param("id"))));

	app.post("/api/jobs/:id/run", requireAgent, async (c) => {
		const { jobStore, channelRegistry } = ctx;
		const job = await jobStore.getAsync(c.req.param("id"));
		if (!job) return honoJson(c, 404, { error: "Job not found" });
		if (job.workspaceId && ctx.workspaceExists && !await ctx.workspaceExists(job.workspaceId)) {
			return honoJson(c, 409, { error: "该任务指定的工作区已不存在，请在编辑任务中重新选择工作区。" });
		}
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
		const explicitOccurrenceId = typeof body.occurrenceId === "string" ? body.occurrenceId.trim() : "";
		const sessionPath = sessionId ? await ctx.resolveSessionPath?.(sessionId) : undefined;
		if (sessionId && !sessionPath) return honoJson(c, 404, { error: "Session not found" });
		const runTurnId = sessionId ? randomUUID() : "";
		if (sessionId && !streamRegistry.acquireSessionRun(sessionId, runTurnId)) {
			return honoJson(c, 409, { error: "Session already has an active chat or job turn" });
		}
		const checkIns = isLearningJob(job) ? ctx.checkInStore : undefined;
		let effectiveOccurrenceId = explicitOccurrenceId;
		let claimedOccurrenceId = "";
		try {
			if (!effectiveOccurrenceId && checkIns) {
				if (checkIns.resolveOccurrenceAsync) {
					effectiveOccurrenceId = (await checkIns.resolveOccurrenceAsync(job.id))?.occurrenceId ?? "";
				} else if (checkIns.resolveOccurrence) {
					effectiveOccurrenceId = checkIns.resolveOccurrence(job.id)?.occurrenceId ?? "";
				} else {
					const plan = await checkIns.getTodayPlanAsync();
					const slots = plan.jobs.find((entry) => entry.jobId === job.id)?.occurrences;
					effectiveOccurrenceId = slots?.find((slot) => slot.status === "pending" || slot.status === "error")?.occurrenceId ?? "";
				}
			}
			if (effectiveOccurrenceId) {
				cancelDeferredRun(effectiveOccurrenceId);
				if (isDeferredExecuting(effectiveOccurrenceId)) {
					return honoJson(c, 409, { error: "This slot's auto-execution already started." });
				}
				if (checkIns) {
					const claimed = checkIns.claimOccurrenceAsync
						? await checkIns.claimOccurrenceAsync(effectiveOccurrenceId)
						: checkIns.claimOccurrence(effectiveOccurrenceId);
					if (!claimed) {
						return honoJson(c, 409, { error: "This slot is already being handled." });
					}
					claimedOccurrenceId = effectiveOccurrenceId;
					const slotReferenceDate = resolveSlotReferenceDate(effectiveOccurrenceId);
					const resolved = checkIns.resolveOccurrenceAsync
						? await checkIns.resolveOccurrenceAsync(job.id, effectiveOccurrenceId, slotReferenceDate)
						: checkIns.resolveOccurrence
							? checkIns.resolveOccurrence(job.id, effectiveOccurrenceId, slotReferenceDate)
							: await checkIns.getOccurrenceAsync(job.id, effectiveOccurrenceId, slotReferenceDate);
					if (!resolved || ("status" in resolved && (resolved.status === "success" || resolved.status === "skipped"))) {
						return honoJson(c, 409, { error: "Learning schedule slot is no longer pending." });
					}
				}
			}
			if (sessionId) ctx.recordJobRunSession?.(sessionId);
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
			if (claimedOccurrenceId && result.success) claimedOccurrenceId = "";
			return honoJson(c, 200, result);
		} finally {
			if (claimedOccurrenceId) {
				if (checkIns?.releaseOccurrenceClaimAsync) await checkIns.releaseOccurrenceClaimAsync(claimedOccurrenceId);
				else checkIns?.releaseOccurrenceClaim(claimedOccurrenceId);
			}
			if (sessionId) streamRegistry.releaseSessionRun(sessionId, runTurnId);
		}
	});

	app.post("/api/jobs/:id/run/stream", requireAgent, async (c) => {
		const { jobStore, channelRegistry } = ctx;
		const job = await jobStore.getAsync(c.req.param("id"));
		if (!job) {
			return honoJson(c, 404, { error: "Job not found" });
		}
		if (job.workspaceId && ctx.workspaceExists && !await ctx.workspaceExists(job.workspaceId)) {
			return honoJson(c, 409, { error: "该任务指定的工作区已不存在，请在编辑任务中重新选择工作区。" });
		}
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
		if (!sessionId) {
			return honoJson(c, 400, { error: "sessionId is required for streaming job runs" });
		}
		const explicitOccurrenceId = typeof body.occurrenceId === "string" ? body.occurrenceId.trim() : "";
		// Resolve the target session BEFORE claiming the slot: a 404 here must
		// not leak the claim, which would wedge the occurrence (auto-exec is
		// blocked by isOccurrenceClaimed, manual retries 409) until restart.
		const sessionPath = await ctx.resolveSessionPath?.(sessionId);
		if (!sessionPath) {
			return honoJson(c, 404, { error: "Session not found" });
		}
		if (c.req.raw.signal.aborted) return RESPONSE_ALREADY_SENT;

		// Reserve the session before claiming its occurrence. Until execution takes
		// ownership, every early exit must release both reservations.
		const runTurnId = randomUUID();
		if (!streamRegistry.acquireSessionRun(sessionId, runTurnId)) {
			return honoJson(c, 409, { error: "Session already has an active chat or job turn" });
		}
		const checkIns = isLearningJob(job) ? ctx.checkInStore : undefined;
		let occurrenceId = explicitOccurrenceId;
		let claimed = false;
		let started = false;
		try {
			if (!occurrenceId && checkIns) {
				if (checkIns.resolveOccurrenceAsync) {
					occurrenceId = (await checkIns.resolveOccurrenceAsync(job.id))?.occurrenceId ?? "";
				} else if (checkIns.resolveOccurrence) {
					occurrenceId = checkIns.resolveOccurrence(job.id)?.occurrenceId ?? "";
				} else {
					const plan = await checkIns.getTodayPlanAsync();
					const slots = plan.jobs.find((entry) => entry.jobId === job.id)?.occurrences;
					occurrenceId = slots?.find((slot) => slot.status === "pending" || slot.status === "error")?.occurrenceId ?? "";
				}
				if (c.req.raw.signal.aborted) return RESPONSE_ALREADY_SENT;
			}
			if (occurrenceId) {
				cancelDeferredRun(occurrenceId);
				if (isDeferredExecuting(occurrenceId)) {
					return honoJson(c, 409, { error: "This slot's auto-execution already started." });
				}
				if (checkIns) {
					claimed = checkIns.claimOccurrenceAsync
						? await checkIns.claimOccurrenceAsync(occurrenceId)
						: checkIns.claimOccurrence(occurrenceId);
					if (!claimed) return honoJson(c, 409, { error: "This slot is already being handled." });
					const slotReferenceDate = resolveSlotReferenceDate(occurrenceId);
					const resolved = checkIns.resolveOccurrenceAsync
						? await checkIns.resolveOccurrenceAsync(job.id, occurrenceId, slotReferenceDate)
						: checkIns.resolveOccurrence
							? checkIns.resolveOccurrence(job.id, occurrenceId, slotReferenceDate)
							: await checkIns.getOccurrenceAsync(job.id, occurrenceId, slotReferenceDate);
					if (c.req.raw.signal.aborted) return RESPONSE_ALREADY_SENT;
					if (!resolved || ("status" in resolved && (resolved.status === "success" || resolved.status === "skipped"))) {
						return honoJson(c, 409, { error: "Learning schedule slot is no longer pending." });
					}
				}
			}
			ctx.recordJobRunSession?.(sessionId);
			const stream = openSse(c);
			if (stream.closed) return stream.response;
			started = true;
			void run(stream, job, sessionPath);
			return stream.response;
		} finally {
			if (!started) {
				if (claimed) {
					if (checkIns?.releaseOccurrenceClaimAsync) await checkIns.releaseOccurrenceClaimAsync(occurrenceId);
					else checkIns?.releaseOccurrenceClaim(occurrenceId);
				}
				streamRegistry.releaseSessionRun(sessionId, runTurnId);
			}
		}

		async function run(stream: SseStream, job: ScheduledJob, sessionPath: string) {
			const send = (event: JobRunStreamEvent) => stream.send(event);
			send({ type: "job_state", status: "queued" });
			logger.info({ jobId: job.id, sessionId }, "Manual job run stream opened");
			// Bind question/permission bridges ONLY when this run actually acquires
			// the pi-runner queue slot (onStart). Binding earlier while queued would
			// supersede and cancel a currently active chat turn's pending card.
			const bindInteractiveBridges = () => {
				if (!send({ type: "job_state", status: "running" })) return;
				const concurrentTurn = getAgentExecutor().mode === "worker-pool";
				questionBridge.bindTurn({
					sessionId,
					turnId: runTurnId,
					timeoutMs: 30 * 60_000,
					emit: (event) => {
						const forwarded = event.type === "question" ? { ...event, turnId: runTurnId } : event;
						send(forwarded as JobRunStreamEvent);
					},
				}, { concurrent: concurrentTurn });
				permissionBridge.bindTurn({
					sessionId,
					turnId: runTurnId,
					timeoutMs: 30 * 60_000,
					emit: (event) => {
						const forwarded = event.type === "permission_request" ? { ...event, turnId: runTurnId } : event;
						send(forwarded as JobRunStreamEvent);
					},
				}, { concurrent: concurrentTurn });
			};
			const unbindInteractiveBridges = (reason: string) => {
				questionBridge.unbindTurn({ sessionId, turnId: runTurnId, reason });
				permissionBridge.unbindTurn({ sessionId, turnId: runTurnId, reason });
			};
			stream.onClose(() => {
				if (!stream.signal.aborted) return;
				// The job continues, but nobody can answer a prompt on a detached view.
				logger.info({ jobId: job.id, sessionId }, "Manual job run stream disconnected");
				unbindInteractiveBridges("client_disconnected");
			});
			try {
				const result = await executeJob(
					job,
					jobStore,
					channelRegistry,
					"api",
					ctx.checkInStore,
					{
						sessionPath,
						occurrenceId: occurrenceId || undefined,
						turnToken: runTurnId,
						externalSessionRun: true,
						onStart: bindInteractiveBridges,
						onFinish: () => unbindInteractiveBridges("finished"),
						onEvent: (event) => {
							const normalized = jobStreamEventFromAgent(event);
							if (normalized) send(normalized);
						},
					},
				);
				logger.info({ jobId: job.id, sessionId, runId: result.runId, success: result.success }, "Manual job run stream finished");
				// A fulfilled slot keeps its claim; a failed one is released so the
				// check-in card can retry it.
				if (claimed && !result.success) {
					if (checkIns?.releaseOccurrenceClaimAsync) await checkIns.releaseOccurrenceClaimAsync(occurrenceId);
					else checkIns?.releaseOccurrenceClaim(occurrenceId);
				}
				if (!stream.closed) send({ type: "job_result", result });
			} catch (err) {
				logger.error({ err, jobId: job.id, sessionId }, "Manual job run stream failed");
				if (claimed) {
					if (checkIns?.releaseOccurrenceClaimAsync) await checkIns.releaseOccurrenceClaimAsync(occurrenceId);
					else checkIns?.releaseOccurrenceClaim(occurrenceId);
				}
				if (!stream.closed) {
					send({ type: "error", message: err instanceof Error ? err.message : String(err) });
				}
			} finally {
				unbindInteractiveBridges("finished");
				streamRegistry.releaseSessionRun(sessionId, runTurnId);
				stream.finish();
			}
		}
	});

	app.patch("/api/jobs/:id", async (c) => {
		const { jobStore, channelRegistry } = ctx;
		const id = c.req.param("id");
		const { scheduledDate, runAt: ignoredRunAt, ...body } = await parseHonoValidatedBody(c, JsonObjectSchema) as Partial<ScheduledJob> & { scheduledDate?: unknown };
		void ignoredRunAt;
		const patch: Partial<ScheduledJob> = body;
		const current = await jobStore.getAsync(id);
		if (!current) return honoJson(c, 404, { error: "Job not found" });
		if (scheduledDate !== undefined) {
			const runAt = reminderRunAt(scheduledDate, { ...current, ...body }, jobStore.defaultTimezone);
			if (scheduledDate !== null && !runAt) {
				return honoJson(c, 400, { error: "A future date matching the reminder schedule is required" });
			}
			patch.runAt = runAt ?? null;
		} else if (current.runAt && ((body.cron !== undefined && body.cron !== current.cron)
			|| (body.timezone !== undefined && body.timezone !== current.timezone)
			|| (body.taskType !== undefined && body.taskType !== current.taskType)
			|| (body.enabled && !current.enabled && +new Date(current.runAt) <= Date.now()))) {
			return honoJson(c, 400, { error: "Set a new date or select a repeating schedule" });
		}
		if (typeof body.cron === "string") {
			const cronCheck = validateCron(body.cron, body.timezone ?? current.timezone);
			if (!cronCheck.ok) return honoJson(c, 400, { error: `Invalid cron: ${cronCheck.error}` });
		}
		if (body.channel && !channelRegistry.get(body.channel)) {
			return honoJson(c, 400, { error: `Channel not registered: ${body.channel}. Enable it in settings first.` });
		}
		if ("workspaceId" in body) {
			const normalizedWorkspaceId = typeof body.workspaceId === "string" ? body.workspaceId.trim() : "";
			if (normalizedWorkspaceId && ctx.workspaceExists && !await ctx.workspaceExists(normalizedWorkspaceId)) {
				return honoJson(c, 400, { error: "指定的工作区不存在，请重新选择工作区。" });
			}
			patch.workspaceId = normalizedWorkspaceId || undefined;
		}
		const updated = await jobStore.mutate(id, () => patch);
		if (!updated) return honoJson(c, 404, { error: "Job not found" });
		if (!updated.enabled || patch.cron !== undefined || patch.timezone !== undefined || patch.taskType !== undefined) {
			cancelDeferredRunsForJob(id);
		}
		return honoJson(c, 200, updated);
	});

	app.post("/api/jobs/:id/complete", async (c) => {
		const { jobStore } = ctx;
		const id = c.req.param("id");
		const current = await jobStore.getAsync(id);
		if (!current) return honoJson(c, 404, { error: "Job not found" });
		if (current.taskType !== "push_reminder" && current.taskType !== "check_in_reminder") {
			return honoJson(c, 400, { error: "Only reminders can be completed directly" });
		}
		const snapshot = {
			previousEnabled: current.enabled,
			previousNextRunAt: current.nextRunAt ?? null,
			previousLastRunAt: current.lastRunAt ?? null,
		};
		const updated = await jobStore.mutate(id, (fresh) => {
			if (fresh.runAt) {
				return { enabled: false };
			}
			const now = new Date();
			const anchor = fresh.nextRunAt ? new Date(fresh.nextRunAt) : now;
			const base = Number.isFinite(+anchor) && +anchor > +now ? anchor : now;
			const skippedIso = base.toISOString();
			const nextRunAt = computeNextRunAt(fresh.cron, fresh.timezone, base);
			const currentLast = fresh.lastRunAt ? +new Date(fresh.lastRunAt) : 0;
			return {
				lastRunAt: currentLast >= +base ? fresh.lastRunAt : skippedIso,
				nextRunAt,
			};
		});
		if (!updated) return honoJson(c, 404, { error: "Job not found" });
		cancelDeferredRunsForJob(id);
		await jobStore.inAppReminders.dismissForJobAsync(id);
		return honoJson(c, 200, { job: updated, snapshot });
	});

	app.post("/api/jobs/:id/undo-complete", async (c) => {
		const { jobStore } = ctx;
		const id = c.req.param("id");
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		const current = await jobStore.getAsync(id);
		if (!current) return honoJson(c, 404, { error: "Job not found" });
		if (current.taskType !== "push_reminder" && current.taskType !== "check_in_reminder") {
			return honoJson(c, 400, { error: "Only reminders can undo completion" });
		}
		const previousEnabled = typeof body.previousEnabled === "boolean" ? body.previousEnabled : true;
		const previousNextRunAt = typeof body.previousNextRunAt === "string" && body.previousNextRunAt.trim()
			? body.previousNextRunAt
			: undefined;
		const previousLastRunAt = typeof body.previousLastRunAt === "string" && body.previousLastRunAt.trim()
			? body.previousLastRunAt
			: undefined;
		const updated = await jobStore.mutate(id, (fresh) => {
			if (fresh.runAt) {
				return {
					enabled: previousEnabled,
					...(previousEnabled ? { nextRunAt: previousNextRunAt ?? fresh.runAt } : {}),
				};
			}
			return {
				enabled: previousEnabled,
				lastRunAt: previousLastRunAt,
				nextRunAt: previousEnabled
					? (previousNextRunAt ?? computeNextRunAt(fresh.cron, fresh.timezone))
					: undefined,
			};
		});
		if (!updated) return honoJson(c, 404, { error: "Job not found" });
		return honoJson(c, 200, { job: updated });
	});

	app.delete("/api/jobs/:id", async (c) => {
		const id = c.req.param("id");
		const deleted = await ctx.jobStore.deleteAsync(id);
		if (!deleted) return honoJson(c, 404, { error: "Job not found" });
		cancelDeferredRunsForJob(id);
		return honoJson(c, 204, null);
	});
}
