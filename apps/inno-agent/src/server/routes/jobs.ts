import { RESPONSE_ALREADY_SENT } from "@hono/node-server/utils/response";
import { randomUUID } from "node:crypto";
import type { ChannelRegistry } from "../../channels/channel.js";
import type { JobStore } from "../../scheduler/job-store.js";
import type { ScheduledJob } from "../../scheduler/types.js";
import { executeJob } from "../../scheduler/job-runner.js";
import { computeNextRunAt, resolveReminderRunAt, validateCron } from "../../scheduler/cron-utils.js";
import { honoJson, type HttpApp, parseHonoValidatedBody, requireAgent } from "../hono-helpers.js";
import { JsonObjectSchema } from "../route-schemas.js";
import type { CheckInStore } from "../../checkins/check-in-store.js";
import { isLearningJob, resolveSlotReferenceDate } from "../../shared/checkin-contract.js";
import { logger } from "../../logger.js";
import { getTurnOrchestrator, TurnConflictError } from "../../agent/turn-orchestrator.js";
import { streamRegistry, type SessionStreamState } from "../../chat/stream-registry.js";
import { cancelDeferredRun, cancelDeferredRunsForJob, isDeferredExecuting } from "../../scheduler/deferred-runs.js";
import { readSessionBaselineAsync, recordAgentCommandIfPresentAsync } from "../chat-helpers.js";
import { createChatTurnHooks, subscribeToTurn, type TurnSessionHelpers } from "../chat-turn-hooks.js";
import type { WorkspaceRegistry } from "../../workspace/workspace-registry.js";

export interface JobsRouteContext {
	jobStore: JobStore;
	channelRegistry: ChannelRegistry;
	checkInStore?: CheckInStore;
	resolveSessionPath?: (sessionId: string) => string | null | Promise<string | null>;
	/** Verify that a job's configured workspace still exists before saving or running. */
	workspaceExists?: (workspaceId: string) => boolean | Promise<boolean>;
	/** Tag the target session as scheduler-born so the sidebar badges it. */
	recordJobRunSession?: (sessionId: string) => void;
	/** Optional shared chat baseline/trace/workspace helpers for unified streaming job runs. */
	turnSessionDeps?: TurnSessionHelpers & {
		workspaceRegistry: Pick<WorkspaceRegistry, "getSessionWorkspaceIdAsync" | "resolveWorkspaceDirByIdAsync">;
	};
}

/**
 * /api/jobs* route domain. Returns true when the request was handled.
 * Extracted verbatim from server.ts during the P2 route split (blocks were
 * originally at two sites in the giant handler; relative order within the
 * domain is preserved) — behavior unchanged.
 */
function resolveScheduledRunAt(value: unknown, job: Pick<ScheduledJob, "cron" | "timezone">, fallbackTimezone: string): string | undefined {
	if (typeof value !== "string") return undefined;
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
		const runAt = resolveScheduledRunAt(scheduledDate, body, jobStore.defaultTimezone);
		if (scheduledDate != null && !runAt) {
			return honoJson(c, 400, { error: "A future date matching the schedule is required" });
		}
		const job = await jobStore.createAsync({ ...body, workspaceId: normalizedWorkspaceId || undefined, runAt });
		return honoJson(c, 201, job);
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
		if (sessionId && streamRegistry.hasActiveSessionWork(sessionId)) {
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
			let preparedState: SessionStreamState | undefined;
			const isReminder = job.taskType === "push_reminder" || job.taskType === "check_in_reminder";
			if (sessionPath && !isReminder) {
				const turnDeps = ctx.turnSessionDeps;
				const workspaceId = turnDeps
					? await turnDeps.workspaceRegistry.getSessionWorkspaceIdAsync(sessionId)
					: (job.workspaceId ?? "");
				const workspaceRoot = turnDeps
					? ((await turnDeps.workspaceRegistry.resolveWorkspaceDirByIdAsync(workspaceId)) ?? "")
					: "";
				try {
					preparedState = getTurnOrchestrator().prepareTurn({
						sessionId,
						clientRequestId: `job-${randomUUID()}`,
						workspaceId,
						workspaceRoot,
						inputSnapshot: {
							prompt: job.prompt,
							submittedAt: new Date().toISOString(),
							images: [],
						},
						baselineMessageCount: 0,
						baselineSessionRevision: "managed",
					});
				} catch (err) {
					if (err instanceof TurnConflictError) {
						return honoJson(c, 409, { error: "Session already has an active chat or job turn" });
					}
					throw err;
				}
				ctx.recordJobRunSession?.(sessionId);
				if (turnDeps) {
					await recordAgentCommandIfPresentAsync(turnDeps.dataDir, sessionId, job.prompt);
				}
			}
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
							lane: "background",
							interactiveUi: false,
							conflictPolicy: sessionId ? "reject" : undefined,
							preparedState,
						}
						: undefined,
				);
				if (preparedState && !preparedState.terminalEventPublished) {
					getTurnOrchestrator().abortPreparedTurn(preparedState, result.error || "Job run ended before execution");
				}
				if (claimedOccurrenceId && result.success) claimedOccurrenceId = "";
				return honoJson(c, 200, result);
			} catch (runErr) {
				if (preparedState && !preparedState.terminalEventPublished) {
					getTurnOrchestrator().abortPreparedTurn(
						preparedState,
						runErr instanceof Error ? runErr.message : String(runErr),
					);
				}
				throw runErr;
			}
		} catch (err) {
			if (err instanceof TurnConflictError) {
				return honoJson(c, 409, { error: "Session already has an active chat or job turn" });
			}
			throw err;
		} finally {
			if (claimedOccurrenceId) {
				if (checkIns?.releaseOccurrenceClaimAsync) await checkIns.releaseOccurrenceClaimAsync(claimedOccurrenceId);
				else checkIns?.releaseOccurrenceClaim(claimedOccurrenceId);
			}
		}
	});

	app.post("/api/jobs/:id/run/stream", requireAgent, async (c) => {
		const { jobStore, channelRegistry } = ctx;
		const job = await jobStore.getAsync(c.req.param("id"));
		if (!job) {
			return honoJson(c, 404, { error: "Job not found" });
		}
		if (job.taskType === "push_reminder" || job.taskType === "check_in_reminder") {
			return honoJson(c, 400, { error: "Reminder jobs must run via POST /api/jobs/:id/run" });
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
		const clientRequestId = typeof body.clientRequestId === "string" && body.clientRequestId.trim()
			? body.clientRequestId.trim()
			: `job-${randomUUID()}`;
		// Resolve the target session BEFORE claiming the slot so a 404 never leaks a claim.
		const sessionPath = await ctx.resolveSessionPath?.(sessionId);
		if (!sessionPath) {
			return honoJson(c, 404, { error: "Session not found" });
		}
		if (c.req.raw.signal.aborted) return RESPONSE_ALREADY_SENT;
		if (streamRegistry.hasActiveSessionWork(sessionId)) {
			return honoJson(c, 409, { error: "Session already has an active chat or job turn" });
		}

		const turnDeps = ctx.turnSessionDeps;
		const workspaceId = turnDeps
			? await turnDeps.workspaceRegistry.getSessionWorkspaceIdAsync(sessionId)
			: (job.workspaceId ?? "");
		const workspaceRoot = turnDeps
			? ((await turnDeps.workspaceRegistry.resolveWorkspaceDirByIdAsync(workspaceId)) ?? "")
			: "";
		const checkIns = isLearningJob(job) ? ctx.checkInStore : undefined;
		const orchestrator = getTurnOrchestrator();
		let occurrenceId = explicitOccurrenceId;
		let claimed = false;
		let preparedState: SessionStreamState | null = null;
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
			const baseline = turnDeps
				? await readSessionBaselineAsync(turnDeps, sessionPath)
				: { messageCount: 0, revision: "job" };
			if (c.req.raw.signal.aborted) return RESPONSE_ALREADY_SENT;

			try {
				preparedState = orchestrator.prepareTurn({
					sessionId,
					clientRequestId,
					workspaceId,
					workspaceRoot,
					inputSnapshot: {
						prompt: job.prompt,
						submittedAt: new Date().toISOString(),
						images: [],
					},
					baselineMessageCount: baseline.messageCount,
					baselineSessionRevision: baseline.revision,
				});
			} catch (err) {
				if (err instanceof TurnConflictError) {
					return honoJson(c, 409, { error: "Session already has an active chat or job turn" });
				}
				throw err;
			}

			ctx.recordJobRunSession?.(sessionId);
			if (turnDeps) {
				await recordAgentCommandIfPresentAsync(turnDeps.dataDir, sessionId, job.prompt);
			}
			orchestrator.announceQueued(preparedState);

			// Hold SSE `[DONE]` until `executeJob()` finishes settling `jobStore` and
			// check-in occurrences so post-stream client refreshes read settled state.
			const stream = subscribeToTurn(c, preparedState, 0, { autoFinishOnTerminal: false });
			const sharedHooks = turnDeps
				? createChatTurnHooks({
					dataDir: turnDeps.dataDir,
					sessionPath,
					workspaceRoot,
					prompt: job.prompt,
					maybeAutoGenerateTopic: turnDeps.maybeAutoGenerateTopic,
					parseSessionFile: turnDeps.parseSessionFile,
					parseSessionFileAsync: turnDeps.parseSessionFileAsync,
					parseSessionSummaryAsync: turnDeps.parseSessionSummaryAsync,
					sessionRevision: turnDeps.sessionRevision,
					sessionRevisionAsync: turnDeps.sessionRevisionAsync,
				})
				: undefined;

			started = true;
			const activeState = preparedState;
			const activeOccurrenceId = occurrenceId;
			const releaseOccurrenceClaim = async () => {
				if (!claimed || !activeOccurrenceId) return;
				if (checkIns?.releaseOccurrenceClaimAsync) await checkIns.releaseOccurrenceClaimAsync(activeOccurrenceId);
				else checkIns?.releaseOccurrenceClaim(activeOccurrenceId);
			};

			logger.info({ jobId: job.id, sessionId, turnId: activeState.turnId }, "Manual job run stream opened");
			void (async () => {
				try {
					const result = await executeJob(
						job,
						jobStore,
						channelRegistry,
						"api",
						ctx.checkInStore,
						{
							sessionPath,
							occurrenceId: activeOccurrenceId || undefined,
							lane: "interactive",
							interactiveUi: true,
							conflictPolicy: "reject",
							preparedState: activeState,
							hooks: sharedHooks?.hooks,
						},
					);
					logger.info({ jobId: job.id, sessionId, turnId: activeState.turnId, runId: result.runId, success: result.success }, "Manual job run stream finished");
					if (!result.success) {
						await releaseOccurrenceClaim();
					}
					if (!activeState.terminalEventPublished) {
						orchestrator.abortPreparedTurn(activeState, result.error || "Manual job run ended before execution");
					}
				} catch (err) {
					logger.error({ err, jobId: job.id, sessionId, turnId: activeState.turnId }, "Manual job run stream failed");
					await releaseOccurrenceClaim();
					orchestrator.abortPreparedTurn(activeState, err instanceof Error ? err.message : String(err));
				} finally {
					sharedHooks?.closeMonitor();
					if (!stream.closed) stream.finish();
				}
			})();
			return stream.response;
		} finally {
			if (!started) {
				if (preparedState && !preparedState.terminalEventPublished) {
					orchestrator.abortPreparedTurn(preparedState, "Manual job run cancelled before start");
				}
				if (claimed) {
					if (checkIns?.releaseOccurrenceClaimAsync) await checkIns.releaseOccurrenceClaimAsync(occurrenceId);
					else checkIns?.releaseOccurrenceClaim(occurrenceId);
				}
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
			const runAt = resolveScheduledRunAt(scheduledDate, { ...current, ...body }, jobStore.defaultTimezone);
			if (scheduledDate !== null && !runAt) {
				return honoJson(c, 400, { error: "A future date matching the schedule is required" });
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
		if (!updated.enabled || patch.cron !== undefined || patch.timezone !== undefined || patch.taskType !== undefined || patch.runAt !== undefined) {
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
