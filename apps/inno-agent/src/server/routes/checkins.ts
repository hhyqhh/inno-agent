import { randomUUID } from "node:crypto";
import type { CheckInStore } from "../../checkins/check-in-store.js";
import type { JobStore } from "../../scheduler/job-store.js";
import { computeNextRunAt, isOneShotCron } from "../../scheduler/cron-utils.js";
import { cancelDeferredRun, isDeferredExecuting, listDeferredRuns } from "../../scheduler/deferred-runs.js";
import { resolveSlotReferenceDate } from "../../shared/checkin-contract.js";
import { honoJson, parseHonoValidatedBody, type HttpApp, type HttpContext } from "../hono-helpers.js";
import { CheckInClaimSchema, CheckInSkipSchema } from "../route-schemas.js";

export interface CheckInsRouteContext {
	checkInStore: CheckInStore;
	jobStore?: JobStore;
}

export function registerCheckInsRoutes(app: HttpApp, ctx: CheckInsRouteContext) {
	// Read-only by design: check-in state is derived server-side from job runs;
	// clients cannot create or forge a check-in.
	const today = async (c: HttpContext) => {
		return honoJson(c, 200, await ctx.checkInStore.statusAsync());
	};
	app.get("/api/checkins", today);
	app.get("/api/checkins/today", today);

	app.get("/api/checkins/history", async (c) => {
		return honoJson(c, 200, await ctx.checkInStore.historyAsync());
	});

	// Fired-but-not-yet-started interactive slots, for the in-app reminder banner.
	// Pass run.scheduledAt so post-midnight follow-ups still check the original day's slot.
	app.get("/api/checkins/pending-runs", async (c) => {
		const pending = listDeferredRuns();
		const runs = (await Promise.all(pending.map(async (run) => {
			if (!ctx.checkInStore) return run;
			const occurrence = await ctx.checkInStore.getOccurrenceAsync(run.jobId, run.occurrenceId, new Date(run.scheduledAt));
			return !occurrence || (occurrence.status !== "success" && occurrence.status !== "skipped") ? run : null;
		}))).filter((run): run is NonNullable<typeof run> => run !== null);
		return honoJson(c, 200, runs);
	});

	// 「立即执行」/ countdown takeover: the client cancels the deferred timer
	// and runs the slot itself in a fresh conversation (visible streaming).
	app.post("/api/checkins/claim", async (c) => {
		const body = await parseHonoValidatedBody(c, CheckInClaimSchema);
		const occurrenceId = typeof body.occurrenceId === "string" ? body.occurrenceId.trim() : "";
		if (!occurrenceId) {
			return honoJson(c, 400, { error: "occurrenceId is required" });
		}
		const cancelled = cancelDeferredRun(occurrenceId);
		if (!cancelled) {
			// A claim can race a completed skip (e.g. the countdown takeover in
			// another tab). The slot is already settled, so report success and
			// let the client's settled-slot pre-check quietly stand down instead
			// of surfacing a spurious failure.
			const occurrence = await ctx.checkInStore.getOccurrenceByIdAsync(occurrenceId, resolveSlotReferenceDate(occurrenceId));
			if (occurrence?.status === "skipped") {
				return honoJson(c, 200, { skipped: true, alreadySkipped: true });
			}
			return honoJson(c, 409, { error: "This slot is no longer pending." });
		}
		// Hold a short-lived cross-process handoff reservation so neither the 5s
		// scheduler tick nor a sibling process can re-arm/execute the slot before
		// the client opens /api/jobs/:id/run/stream.
		const reserved = ctx.checkInStore.reserveOccurrenceAsync
			? await ctx.checkInStore.reserveOccurrenceAsync(occurrenceId)
			: ctx.checkInStore.reserveOccurrence(occurrenceId);
		if (!reserved) {
			return honoJson(c, 409, { error: "This slot is already being handled." });
		}
		return honoJson(c, 200, { claimed: true });
	});

	// 「不执行」: cancel the pending auto-execution and mark the slot skipped.
	app.post("/api/checkins/skip", async (c) => {
		const body = await parseHonoValidatedBody(c, CheckInSkipSchema);
		const occurrenceId = typeof body.occurrenceId === "string" ? body.occurrenceId.trim() : "";
		const manual = body.manual === true;
		if (!occurrenceId) {
			return honoJson(c, 400, { error: "occurrenceId is required" });
		}
		if (isDeferredExecuting(occurrenceId)) {
			return honoJson(c, 409, { error: "This slot's auto-execution already started." });
		}
		const cancelled = cancelDeferredRun(occurrenceId);
		let targetJobId = cancelled?.jobId;
		let targetScheduledAt = cancelled?.scheduledAt;
		if (!cancelled) {
			// The response to an earlier skip can be lost after the server has
			// already persisted the slot. Treat a repeated skip for that same
			// slot as success so the client cannot resurrect the banner by
			// retrying (a plain 409 would look like "auto-execution won").
			const occurrence = await ctx.checkInStore.getOccurrenceByIdAsync(occurrenceId, resolveSlotReferenceDate(occurrenceId));
			if (occurrence?.status === "skipped") {
				return honoJson(c, 200, { skipped: true, alreadySkipped: true });
			}
			// Manual skip from the check-in list allows skipping any today's
			// pending/error slot even before its scheduled fire time.
			if (manual && occurrence && (occurrence.status === "pending" || occurrence.status === "error")) {
				targetJobId = occurrence.jobId;
				targetScheduledAt = occurrence.scheduledAt;
			} else {
				return honoJson(c, 409, { error: "This slot is no longer pending." });
			}
		}

		// Acquire the slot claim instead of blindly releasing an active runner's
		// claim; release in `finally` only if this skip fails before recording.
		let claimed = false;
		let recorded = false;
		try {
			claimed = ctx.checkInStore.claimOccurrenceAsync
				? await ctx.checkInStore.claimOccurrenceAsync(occurrenceId)
				: ctx.checkInStore.claimOccurrence(occurrenceId);
			if (!claimed) {
				const latest = await ctx.checkInStore.getOccurrenceByIdAsync(occurrenceId, resolveSlotReferenceDate(occurrenceId));
				if (latest?.status === "skipped") {
					return honoJson(c, 200, { skipped: true, alreadySkipped: true });
				}
				return honoJson(c, 409, { error: "This slot is already being handled." });
			}
			const latest = await ctx.checkInStore.getOccurrenceByIdAsync(occurrenceId, resolveSlotReferenceDate(occurrenceId));
			if (latest?.status === "skipped") {
				return honoJson(c, 200, { skipped: true, alreadySkipped: true });
			}
			if (latest?.status === "success") {
				return honoJson(c, 409, { error: "This slot is no longer pending." });
			}

			const finishedAt = new Date().toISOString();
			const runId = `skip_${randomUUID().slice(0, 8)}`;
			await ctx.checkInStore.recordOccurrenceAsync({
				occurrenceId,
				jobId: targetJobId!,
				scheduledAt: targetScheduledAt!,
				status: "skipped",
				runId,
				finishedAt,
			});
			recorded = true;
			if (ctx.jobStore) {
				const liveJob = await ctx.jobStore.getAsync(targetJobId!);
				if (liveJob) {
					const oneShot = Boolean(liveJob.runAt) || isOneShotCron(liveJob.cron);
					const nextRunAt = oneShot ? undefined : computeNextRunAt(liveJob.cron, liveJob.timezone, new Date(targetScheduledAt!));
					ctx.jobStore.appendRun({
						id: runId,
						jobId: liveJob.id,
						jobName: liveJob.name,
						occurrenceId,
						scheduledAt: targetScheduledAt!,
						status: "skipped",
						startedAt: finishedAt,
						finishedAt,
						durationMs: 0,
						outputPreview: "用户已跳过本次学习计划时段。",
						trigger: "api",
					});
					await ctx.jobStore.mutate(liveJob.id, (current) => {
						const currentLast = current.lastRunAt ? +new Date(current.lastRunAt) : 0;
						const slotTime = +new Date(targetScheduledAt!);
						return {
							lastRunAt: currentLast >= slotTime ? current.lastRunAt : targetScheduledAt!,
							lastStatus: "skipped",
							lastError: undefined,
							...(oneShot && current.runAt === liveJob.runAt && current.cron === liveJob.cron ? { enabled: false } : {}),
							...(nextRunAt ? { nextRunAt } : {}),
						};
					});
				}
			}
			return honoJson(c, 200, { skipped: true });
		} finally {
			if (claimed && !recorded) {
				if (ctx.checkInStore.releaseOccurrenceClaimAsync) await ctx.checkInStore.releaseOccurrenceClaimAsync(occurrenceId);
				else ctx.checkInStore.releaseOccurrenceClaim(occurrenceId);
			}
		}
	});
}
