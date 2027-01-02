import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { occurrenceIdFor } from "../shared/checkin-contract.js";
import { CheckInStore } from "./check-in-store.js";
import { dateKeyForTimeZone } from "../scheduler/cron-utils.js";
import { JobStore } from "../scheduler/job-store.js";
import { updateJsonLockedAsync, writeJson } from "../storage/file-store.js";

let dir: string;
let jobStore: JobStore;
let checkInStore: CheckInStore;

const TODAY = new Date("2026-09-10T02:00:00.000Z"); // 10:00 Asia/Shanghai

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "inno-checkins-"));
	jobStore = new JobStore(join(dir, "jobs"), "Asia/Shanghai");
	checkInStore = new CheckInStore(join(dir, "data"), "Asia/Shanghai", jobStore);
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

function createJob(overrides: Partial<Parameters<JobStore["create"]>[0]> = {}) {
	return jobStore.create({
		name: "daily review",
		cron: "0 9 * * *",
		timezone: "Asia/Shanghai",
		enabled: true,
		taskType: "daily_review",
		prompt: "review my notes",
		...overrides,
	});
}

function completeOccurrence(occurrence: { occurrenceId: string; jobId: string; scheduledAt: string }, runId = "run-success") {
	return checkInStore.recordOccurrence({
		occurrenceId: occurrence.occurrenceId,
		jobId: occurrence.jobId,
		scheduledAt: occurrence.scheduledAt,
		status: "success",
		runId,
		finishedAt: TODAY.toISOString(),
	});
}

describe("CheckInStore daily plan", () => {
	it("counts today's learning slots and ignores reminder jobs", () => {
		const learning = createJob();
		createJob({ name: "push", taskType: "push_reminder", cron: "0 10 * * *" });
		createJob({ name: "check-in reminder", taskType: "check_in_reminder", cron: "0 11 * * *" });

		const status = checkInStore.status(TODAY);
		expect(status.dayStatus).toBe("pending");
		expect(status.requiredCount).toBe(1);
		expect(status.requiredCount).toBe(1);
		expect(status.completedCount).toBe(0);
		expect(status.jobs.map((job) => job.jobId)).toEqual([learning.id]);
		expect(status.jobs[0].occurrences[0].scheduledAt).toBe("2026-09-10T01:00:00.000Z");
	});

	it("requires every planned occurrence when a job runs multiple times", () => {
		const job = createJob({ cron: "0 9,18 * * *" });
		const plan = checkInStore.getTodayPlan(TODAY);
		expect(plan.jobs.map((entry) => entry.jobId)).toContain(job.id);
		const occurrences = plan.jobs[0].occurrences;
		expect(occurrences).toHaveLength(2);

		completeOccurrence(occurrences[0], "run-morning");
		let status = checkInStore.status(TODAY);
		expect(status.completedCount).toBe(1);
		expect(status.remainingCount).toBe(1);
		expect(status.todayCheckedIn).toBe(false);

		const result = completeOccurrence(occurrences[1], "run-evening");
		expect(result.justCompleted).toBe(true);
		status = checkInStore.status(TODAY);
		expect(status.dayStatus).toBe("completed");
		expect(status.todayCheckedIn).toBe(true);
		expect(status.currentStreak).toBe(1);
	});

	it("supports weekly, monthly, and one-time schedules on their matching date", () => {
		createJob({ name: "weekly", cron: "0 10 * * 4" });
		createJob({ name: "monthly", cron: "0 11 10 * *" });
		createJob({ name: "once", cron: "0 12 10 9 *" });
		createJob({ name: "not today", cron: "0 12 * * 5" });

		const status = checkInStore.status(TODAY);
		expect(status.requiredCount).toBe(3);
		expect(status.jobs.map((job) => job.jobName)).toEqual(["weekly", "monthly", "once"]);
	});

	it("blocks on errors, but skipped slots do not block", () => {
		const first = createJob({ name: "first" });
		const second = createJob({ name: "second", cron: "0 10 * * *" });
		const [firstOccurrence] = checkInStore.getTodayPlan(TODAY).jobs.find((job) => job.jobId === first.id)!.occurrences;
		const [secondOccurrence] = checkInStore.getTodayPlan(TODAY).jobs.find((job) => job.jobId === second.id)!.occurrences;

		checkInStore.recordOccurrence({
			...firstOccurrence,
			status: "error",
			runId: "run-error",
			finishedAt: TODAY.toISOString(),
		});
		checkInStore.recordOccurrence({
			...secondOccurrence,
			status: "skipped",
			runId: "run-skipped",
			finishedAt: TODAY.toISOString(),
		});

		let status = checkInStore.status(TODAY);
		expect(status.failedCount).toBe(1);
		expect(status.skippedCount).toBe(1);
		expect(status.requiredCount).toBe(1);
		expect(status.remainingCount).toBe(1);
		expect(status.todayCheckedIn).toBe(false);

		checkInStore.recordOccurrence({
			...firstOccurrence,
			status: "success",
			runId: "run-retry",
			finishedAt: TODAY.toISOString(),
		});
		status = checkInStore.status(TODAY);
		expect(status.todayCheckedIn).toBe(true);
		expect(status.completedCount).toBe(1);
	});

	it("resolves a selected pending or failed slot and fills only that slot", () => {
		const job = createJob({ cron: "0 9,18 * * *" });
		const occurrences = checkInStore.getTodayPlan(TODAY).jobs[0].occurrences;

		expect(checkInStore.resolveOccurrence(job.id, occurrences[1].occurrenceId, TODAY)?.occurrenceId)
			.toBe(occurrences[1].occurrenceId);
		completeOccurrence(occurrences[1], "run-evening");
		expect(checkInStore.resolveOccurrence(job.id, occurrences[1].occurrenceId, TODAY)).toBeUndefined();
		expect(checkInStore.resolveOccurrence(job.id, undefined, TODAY)?.occurrenceId)
			.toBe(occurrences[0].occurrenceId);
	});

	it("reacts to current-day task changes", () => {
		const first = createJob({ name: "first" });
		completeOccurrence(checkInStore.getTodayPlan(TODAY).jobs[0].occurrences[0]);
		expect(checkInStore.status(TODAY).todayCheckedIn).toBe(true);

		const added = createJob({ name: "added", cron: "0 10 * * *" });
		expect(checkInStore.status(TODAY).todayCheckedIn).toBe(false);
		expect(checkInStore.status(TODAY).remainingCount).toBe(1);

		jobStore.update(added.id, { enabled: false });
		expect(checkInStore.status(TODAY).todayCheckedIn).toBe(true);
		jobStore.update(first.id, { enabled: false });
		expect(checkInStore.status(TODAY).dayStatus).toBe("no_tasks");
		expect(checkInStore.status(TODAY).totalCount).toBe(0);
	});

	it("does not create a check-in on a day with no learning tasks", () => {
		createJob({ cron: "0 9 * * 4" });
		const friday = new Date("2026-09-11T02:00:00.000Z");
		const status = checkInStore.status(friday);
		expect(status.dayStatus).toBe("no_tasks");
		expect(status.todayCheckedIn).toBe(false);
		expect(status.totalCount).toBe(0);
		expect(checkInStore.list()).toHaveLength(0);
	});

	it("preserves legacy history without allowing it to bypass today's plan", () => {
		createJob();
		writeJson(join(dir, "data", "checkins", "checkins.json"), [
			{ date: "2026-09-09", checkedInAt: "2026-09-09T12:00:00.000Z" },
			{ date: "2026-09-10", checkedInAt: "2026-09-10T01:30:00.000Z" },
		]);

		let status = checkInStore.status(TODAY);
		expect(status.todayCheckedIn).toBe(false);
		expect(status.totalCount).toBe(1);
		expect(status.currentStreak).toBe(1);

		const occurrence = checkInStore.getTodayPlan(TODAY).jobs[0].occurrences[0];
		completeOccurrence(occurrence);
		status = checkInStore.status(TODAY);
		expect(status.todayCheckedIn).toBe(true);
		expect(status.totalCount).toBe(2);
	});

	it("uses the global timezone for the day key and occurrence identity", () => {
		const atUtcBoundary = new Date("2026-09-09T16:00:00.000Z");
		expect(dateKeyForTimeZone(atUtcBoundary, "Asia/Shanghai")).toBe("2026-09-10");
		const job = createJob();
		const occurrence = checkInStore.getTodayPlan(TODAY).jobs[0].occurrences[0];
		expect(occurrence.occurrenceId).toBe(occurrenceIdFor(job.id, occurrence.scheduledAt));
	});

	it("does not count a day as checked in when every planned slot was skipped", () => {
		const job = createJob({ name: "only task" });
		const [occurrence] = checkInStore.getTodayPlan(TODAY).jobs.find((entry) => entry.jobId === job.id)!.occurrences;

		checkInStore.recordOccurrence({
			...occurrence,
			status: "skipped",
			runId: "skip-only",
			finishedAt: TODAY.toISOString(),
		});

		const status = checkInStore.status(TODAY);
		expect(status.dayStatus).toBe("no_tasks");
		expect(status.todayCheckedIn).toBe(false);
		expect(status.requiredCount).toBe(0);
		expect(status.completedCount).toBe(0);
		expect(status.skippedCount).toBe(1);
		expect(status.totalCount).toBe(0);
		expect(status.currentStreak).toBe(0);
		expect(checkInStore.list()).toHaveLength(0);
	});

	it("removes invalidated today check-in record so it does not resurface after midnight", () => {
		createJob({ name: "first" });
		completeOccurrence(checkInStore.getTodayPlan(TODAY).jobs[0].occurrences[0]);
		expect(checkInStore.status(TODAY).todayCheckedIn).toBe(true);
		expect(checkInStore.list()).toHaveLength(1);

		// Adding another required job today invalidates today's completion.
		createJob({ name: "second", cron: "0 18 * * *" });
		expect(checkInStore.status(TODAY).todayCheckedIn).toBe(false);
		expect(checkInStore.list()).toHaveLength(0);

		// Next day: yesterday must not be counted as checked-in.
		const tomorrow = new Date("2026-09-11T02:00:00.000Z");
		const nextStatus = checkInStore.status(tomorrow);
		expect(nextStatus.totalCount).toBe(0);
		expect(nextStatus.currentStreak).toBe(0);
	});

	it("promotes a handoff reservation into an execution claim without blocking the stream start", () => {
		const occId = "job_1:2026-09-10T01:00:00.000Z";
		expect(checkInStore.isOccurrenceClaimed(occId)).toBe(false);
		expect(checkInStore.reserveOccurrence(occId, 30_000)).toBe(true);
		// Scheduler tick sees the slot as claimed during the handoff window.
		expect(checkInStore.isOccurrenceClaimed(occId)).toBe(true);
		// Second reservation is rejected.
		expect(checkInStore.reserveOccurrence(occId, 30_000)).toBe(false);
		// Stream start promotes the reservation to an active execution claim.
		expect(checkInStore.claimOccurrence(occId)).toBe(true);
		// Concurrent execution attempt is rejected.
		expect(checkInStore.claimOccurrence(occId)).toBe(false);
		checkInStore.releaseOccurrenceClaim(occId);
		expect(checkInStore.isOccurrenceClaimed(occId)).toBe(false);
	});

	it("prevents duplicate claims across separate CheckInStore instances and reclaims dead-PID locks", async () => {
		const occId = "job_1:2026-09-10T13:29:00.000Z";
		const siblingStore = new CheckInStore(join(dir, "data"), "Asia/Shanghai", jobStore);
		expect(await checkInStore.reserveOccurrenceAsync(occId, 30_000)).toBe(true);
		expect(await siblingStore.isOccurrenceClaimedAsync(occId)).toBe(true);
		expect(await siblingStore.reserveOccurrenceAsync(occId, 30_000)).toBe(false);
		expect(await checkInStore.claimOccurrenceAsync(occId)).toBe(true);
		expect(await siblingStore.claimOccurrenceAsync(occId)).toBe(false);
		await checkInStore.releaseOccurrenceClaimAsync(occId);
		expect(await siblingStore.claimOccurrenceAsync(occId)).toBe(true);
		await siblingStore.releaseOccurrenceClaimAsync(occId);

		// A stale claim left behind by a dead PID must be reclaimable.
		const deadOccId = "job_1:2026-09-10T14:00:00.000Z";
		writeJson(join(dir, "data", "checkins", "claims.json"), {
			[deadOccId]: { pid: 999999, kind: "claimed", updatedAt: Date.now() },
		});
		expect(await checkInStore.claimOccurrenceAsync(deadOccId)).toBe(true);
		await checkInStore.releaseOccurrenceClaimAsync(deadOccId);
	});

	it("resolves a post-midnight slot against its original day's plan within the grace window", async () => {
		const job = createJob({ name: "late-review", cron: "40 23 * * *" });
		const dec25Slot = "2026-12-25T15:40:00.000Z"; // 2026-12-25 23:40+08:00
		const occurrenceId = occurrenceIdFor(job.id, dec25Slot);
		const afterMidnight = new Date("2026-12-25T16:12:00.000Z"); // 2026-12-26 00:12+08:00
		const { resolveSlotReferenceDate } = await import("../shared/checkin-contract.js");

		expect(await checkInStore.resolveOccurrenceAsync(job.id, occurrenceId, afterMidnight)).toBeUndefined();
		const refDate = resolveSlotReferenceDate(occurrenceId, afterMidnight);
		expect(refDate?.toISOString()).toBe(dec25Slot);
		expect((await checkInStore.resolveOccurrenceAsync(job.id, occurrenceId, refDate))?.occurrenceId).toBe(occurrenceId);
		// Historical IDs older than 24h are rejected instead of resolving old days.
		expect(resolveSlotReferenceDate(occurrenceId, new Date("2026-12-28T00:00:00.000Z"))).toBeUndefined();
	});

	it("serializes concurrent recordOccurrenceAsync updates under cross-process lock", async () => {
		const j1 = createJob({ name: "morning", cron: "0 9 * * *" });
		const j2 = createJob({ name: "evening", cron: "0 18 * * *" });
		const plan = await checkInStore.getTodayPlanAsync(TODAY);
		const occ1 = plan.jobs.find((j) => j.jobId === j1.id)!.occurrences[0];
		const occ2 = plan.jobs.find((j) => j.jobId === j2.id)!.occurrences[0];

		await Promise.all([
			checkInStore.recordOccurrenceAsync({
				occurrenceId: occ1.occurrenceId,
				jobId: occ1.jobId,
				scheduledAt: occ1.scheduledAt,
				status: "success",
				runId: "r1",
				finishedAt: TODAY.toISOString(),
			}),
			checkInStore.recordOccurrenceAsync({
				occurrenceId: occ2.occurrenceId,
				jobId: occ2.jobId,
				scheduledAt: occ2.scheduledAt,
				status: "success",
				runId: "r2",
				finishedAt: TODAY.toISOString(),
			}),
		]);

		const status = await checkInStore.statusAsync(TODAY);
		expect(status.todayCheckedIn).toBe(true);
		expect(status.completedCount).toBe(2);
	});

	it("does not report a stale or all-skipped today record as checked in from history()", async () => {
		const job = createJob({ name: "daily" });
		writeJson(join(dir, "data", "checkins", "checkins.json"), [
			{ date: "2026-09-09", checkedInAt: "2026-09-09T12:00:00.000Z" },
			{ date: "2026-09-10", checkedInAt: "2026-09-10T01:30:00.000Z" },
		]);

		const pendingHistory = await checkInStore.historyAsync(TODAY);
		expect(pendingHistory.find((day) => day.date === "2026-09-09")?.checkedIn).toBe(true);
		expect(pendingHistory.find((day) => day.date === "2026-09-10")?.checkedIn).toBeUndefined();

		const [occ] = checkInStore.getTodayPlan(TODAY).jobs.find((j) => j.jobId === job.id)!.occurrences;
		checkInStore.recordOccurrence({
			...occ,
			status: "skipped",
			runId: "skip-only",
			finishedAt: TODAY.toISOString(),
		});
		const skippedHistory = checkInStore.history(TODAY);
		expect(skippedHistory.find((day) => day.date === "2026-09-10")?.checkedIn).toBe(false);
	});

	it("bounds in-memory claimedOccurrences to 2000 entries", () => {
		for (let i = 0; i < 2_005; i++) {
			expect(checkInStore.claimOccurrence(`occ-${i}`)).toBe(true);
		}
		expect(checkInStore.isOccurrenceClaimed("occ-0")).toBe(false);
		expect(checkInStore.isOccurrenceClaimed("occ-4")).toBe(false);
		expect(checkInStore.isOccurrenceClaimed("occ-5")).toBe(true);
		expect(checkInStore.isOccurrenceClaimed("occ-2004")).toBe(true);
	});

	it("keeps check-in streaks intact across no-task days (e.g. weekends for weekday-only jobs) and all-skipped days", () => {
		const job = createJob({
			name: "weekday review",
			cron: "0 9 * * 1-5",
			createdAt: "2026-09-01T00:00:00.000Z",
		} as Partial<Parameters<JobStore["create"]>[0]>);
		// Ensure createdAt predates the simulated Friday/Monday window.
		writeJson(join(dir, "jobs", "jobs.json"), [{ ...job, createdAt: "2026-09-01T00:00:00.000Z" }]);

		const friday = new Date("2026-09-11T02:00:00.000Z"); // Fri
		const sunday = new Date("2026-09-13T02:00:00.000Z"); // Sun
		const monday = new Date("2026-09-14T02:00:00.000Z"); // Mon

		const [friOcc] = checkInStore.getTodayPlan(friday).jobs[0].occurrences;
		checkInStore.recordOccurrence({
			occurrenceId: friOcc.occurrenceId,
			jobId: friOcc.jobId,
			scheduledAt: friOcc.scheduledAt,
			status: "success",
			runId: "r-fri",
			finishedAt: friday.toISOString(),
		});

		expect(checkInStore.status(sunday).currentStreak).toBe(1);
		expect(checkInStore.status(monday).currentStreak).toBe(1);

		const [monOcc] = checkInStore.getTodayPlan(monday).jobs[0].occurrences;
		checkInStore.recordOccurrence({
			occurrenceId: monOcc.occurrenceId,
			jobId: monOcc.jobId,
			scheduledAt: monOcc.scheduledAt,
			status: "success",
			runId: "r-mon",
			finishedAt: monday.toISOString(),
		});
		expect(checkInStore.status(monday).currentStreak).toBe(2);
		expect(checkInStore.status(monday).longestStreak).toBe(2);

		// Missing Tuesday breaks the streak on Wednesday.
		const wednesday = new Date("2026-09-16T02:00:00.000Z"); // Wed
		expect(checkInStore.status(wednesday).currentStreak).toBe(0);
		expect(checkInStore.status(wednesday).longestStreak).toBe(2);

		// Skipping all slots on Tuesday restores continuity across Tuesday.
		const tuesday = new Date("2026-09-15T02:00:00.000Z"); // Tue
		const [tueOcc] = checkInStore.getTodayPlan(tuesday).jobs[0].occurrences;
		checkInStore.recordOccurrence({
			occurrenceId: tueOcc.occurrenceId,
			jobId: tueOcc.jobId,
			scheduledAt: tueOcc.scheduledAt,
			status: "skipped",
			runId: "s-tue",
			finishedAt: tuesday.toISOString(),
		});
		expect(checkInStore.status(wednesday).currentStreak).toBe(2);
	});

	it("respects runAt year for one-shot learning jobs and preserves today's check-in after auto-disable", () => {
		const nextYearJob = createJob({
			name: "next year once",
			cron: "0 12 10 9 *",
			runAt: "2027-09-10T04:00:00.000Z",
		});
		expect(checkInStore.getTodayPlan(TODAY).jobs.some((j) => j.jobId === nextYearJob.id)).toBe(false);

		const todayOnce = createJob({
			name: "today once",
			cron: "0 11 10 9 *",
			runAt: "2026-09-10T03:00:00.000Z",
		});
		const [occ] = checkInStore.getTodayPlan(TODAY).jobs.find((j) => j.jobId === todayOnce.id)!.occurrences;
		completeOccurrence(occ, "r-once");
		// Simulate job-runner disabling the completed one-shot job.
		jobStore.update(todayOnce.id, { enabled: false });

		const status = checkInStore.status(TODAY);
		expect(status.todayCheckedIn).toBe(true);
		expect(status.completedCount).toBe(1);
		expect(status.jobs.some((j) => j.jobId === todayOnce.id)).toBe(true);

		// On the following day, the completed one-shot job is no longer in the plan.
		const tomorrow = new Date("2026-09-11T02:00:00.000Z");
		expect(checkInStore.getTodayPlan(tomorrow).jobs).toHaveLength(0);
	});

	it("re-reads occurrences inside the lock so a stale statusAsync plan cannot erase a completed check-in", async () => {
		const job1 = createJob({ name: "job 1", cron: "0 9 * * *" });
		const [occ1] = checkInStore.getTodayPlan(TODAY).jobs.find((j) => j.jobId === job1.id)!.occurrences;
		completeOccurrence(occ1, "r-1");
		const job2 = createJob({ name: "job 2", cron: "0 9 * * *" });
		const [occ2] = checkInStore.getTodayPlan(TODAY).jobs.find((j) => j.jobId === job2.id)!.occurrences;

		const checkinsPath = join(dir, "data", "checkins", "checkins.json");
		let releaseLock!: () => void;
		const lockHeld = new Promise<void>((resolve) => { releaseLock = resolve; });
		let lockAcquired!: () => void;
		const lockReady = new Promise<void>((resolve) => { lockAcquired = resolve; });
		const holder = updateJsonLockedAsync(checkinsPath, [], async () => {
			lockAcquired();
			await lockHeld;
			// Commit occ2 to occurrences while statusAsync is blocked on the checkins lock.
			checkInStore.recordOccurrence({
				occurrenceId: occ2.occurrenceId,
				jobId: occ2.jobId,
				scheduledAt: occ2.scheduledAt,
				status: "success",
				runId: "r-2",
				finishedAt: TODAY.toISOString(),
			});
			return [{
				date: dateKeyForTimeZone(TODAY, "Asia/Shanghai"),
				checkedInAt: TODAY.toISOString(),
				completedOccurrenceIds: [occ1.occurrenceId, occ2.occurrenceId].sort(),
			}];
		});
		await lockReady;
		const staleStatus = checkInStore.statusAsync(TODAY);
		await new Promise((resolve) => setTimeout(resolve, 20));
		releaseLock();
		const [, status] = await Promise.all([holder, staleStatus]);

		const persisted = JSON.parse(readFileSync(checkinsPath, "utf-8")) as Array<{ completedOccurrenceIds: string[] }>;
		expect(status.dayStatus).toBe("completed");
		expect(persisted).toHaveLength(1);
		expect(persisted[0]?.completedOccurrenceIds).toEqual([occ1.occurrenceId, occ2.occurrenceId].sort());
	});
});
