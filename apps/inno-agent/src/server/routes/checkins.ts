import type { IncomingMessage as HttpReq, ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import type { CheckInStore } from "../../checkins/check-in-store.js";
import type { JobStore } from "../../scheduler/job-store.js";
import { computeNextRunAt } from "../../scheduler/cron-utils.js";
import { cancelDeferredRun, listDeferredRuns } from "../../scheduler/deferred-runs.js";
import { resolveSlotReferenceDate } from "../../shared/checkin-contract.js";
import { json, readBody } from "../http-helpers.js";

export interface CheckInsRouteContext {
	checkInStore: CheckInStore;
	jobStore?: JobStore;
}

/** /api/checkins* route domain for the personal learning check-in MVP. */
export async function handleCheckInsRoutes(
	req: HttpReq,
	res: ServerResponse,
	method: string,
	url: string,
	ctx: CheckInsRouteContext,
): Promise<boolean> {
	// Read-only by design: check-in state is derived server-side from job runs;
	// clients cannot create or forge a check-in.
	if (method === "GET" && (url === "/api/checkins" || url === "/api/checkins/today")) {
		json(res, 200, await ctx.checkInStore.statusAsync());
		return true;
	}

	if (method === "GET" && url === "/api/checkins/history") {
		json(res, 200, await ctx.checkInStore.historyAsync());
		return true;
	}

	// Fired-but-not-yet-started interactive slots, for the in-app reminder banner.
	// Pass run.scheduledAt so post-midnight follow-ups still check the original day's slot.
	if (method === "GET" && url === "/api/checkins/pending-runs") {
		const pending = listDeferredRuns();
		const runs = (await Promise.all(pending.map(async (run) => {
			if (!ctx.checkInStore) return run;
			const occurrence = await ctx.checkInStore.getOccurrenceAsync(run.jobId, run.occurrenceId, new Date(run.scheduledAt));
			return !occurrence || (occurrence.status !== "success" && occurrence.status !== "skipped") ? run : null;
		}))).filter((run): run is NonNullable<typeof run> => run !== null);
		json(res, 200, runs);
		return true;
	}

	// 「立即执行」/ countdown takeover: the client cancels the deferred timer
	// and runs the slot itself in a fresh conversation (visible streaming).
	if (method === "POST" && url === "/api/checkins/claim") {
		const body = await readBody(req) as Record<string, unknown>;
		const occurrenceId = typeof body.occurrenceId === "string" ? body.occurrenceId.trim() : "";
		if (!occurrenceId) {
			json(res, 400, { error: "occurrenceId is required" });
			return true;
		}
		const cancelled = cancelDeferredRun(occurrenceId);
		if (!cancelled) {
			// A claim can race a completed skip (e.g. the countdown takeover in
			// another tab). The slot is already settled, so report success and
			// let the client's settled-slot pre-check quietly stand down instead
			// of surfacing a spurious failure.
			const occurrence = await ctx.checkInStore.getOccurrenceByIdAsync(occurrenceId, resolveSlotReferenceDate(occurrenceId));
			if (occurrence?.status === "skipped") {
				json(res, 200, { skipped: true, alreadySkipped: true });
				return true;
			}
			json(res, 409, { error: "This slot is no longer pending." });
			return true;
		}
		// Hold a short-lived cross-process handoff reservation so neither the 5s
		// scheduler tick nor a sibling process can re-arm/execute the slot before
		// the client opens /api/jobs/:id/run/stream.
		const reserved = ctx.checkInStore.reserveOccurrenceAsync
			? await ctx.checkInStore.reserveOccurrenceAsync(occurrenceId)
			: ctx.checkInStore.reserveOccurrence(occurrenceId);
		if (!reserved) {
			json(res, 409, { error: "This slot is already being handled." });
			return true;
		}
		json(res, 200, { claimed: true });
		return true;
	}

	// 「不执行」: cancel the pending auto-execution and mark the slot skipped.
	if (method === "POST" && url === "/api/checkins/skip") {
		const body = await readBody(req) as Record<string, unknown>;
		const occurrenceId = typeof body.occurrenceId === "string" ? body.occurrenceId.trim() : "";
		const manual = body.manual === true;
		if (!occurrenceId) {
			json(res, 400, { error: "occurrenceId is required" });
			return true;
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
				json(res, 200, { skipped: true, alreadySkipped: true });
				return true;
			}
			// Manual skip from the check-in list allows skipping any today's
			// pending/error slot even before its scheduled fire time.
			if (manual && occurrence && (occurrence.status === "pending" || occurrence.status === "error")) {
				targetJobId = occurrence.jobId;
				targetScheduledAt = occurrence.scheduledAt;
			} else {
				json(res, 409, { error: "This slot is no longer pending." });
				return true;
			}
		}
		if (ctx.checkInStore.releaseOccurrenceClaimAsync) await ctx.checkInStore.releaseOccurrenceClaimAsync(occurrenceId);
		else ctx.checkInStore.releaseOccurrenceClaim(occurrenceId);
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
		if (ctx.jobStore) {
			const liveJob = await ctx.jobStore.getAsync(targetJobId!);
			if (liveJob) {
				const nextRunAt = computeNextRunAt(liveJob.cron, liveJob.timezone, new Date(targetScheduledAt!));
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
						...(nextRunAt ? { nextRunAt } : {}),
					};
				});
			}
		}
		json(res, 200, { skipped: true });
		return true;
	}

	return false;
}
