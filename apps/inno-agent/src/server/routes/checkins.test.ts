import { routeTestApp, requestJson } from "../http-test-helpers.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CheckInStore } from "../../checkins/check-in-store.js";
import { ChannelRegistry } from "../../channels/channel.js";
import {
	cancelDeferredRunsForJob,
	configureDeferredRuns,
	deferScheduledRun,
	isDeferredExecuting,
} from "../../scheduler/deferred-runs.js";
import { JobStore } from "../../scheduler/job-store.js";
import { registerCheckInsRoutes } from "./checkins.js";

vi.mock("../../scheduler/deferred-runs.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../scheduler/deferred-runs.js")>();
	return {
		...actual,
		isDeferredExecuting: vi.fn(actual.isDeferredExecuting),
	};
});

let dir: string;
let jobStore: JobStore;
let checkInStore: CheckInStore;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "inno-checkins-route-"));
	jobStore = new JobStore(join(dir, "jobs"), "Asia/Shanghai");
	checkInStore = new CheckInStore(join(dir, "data"), "Asia/Shanghai", jobStore);
});

afterEach(() => {
	vi.restoreAllMocks();
	rmSync(dir, { recursive: true, force: true });
});

/** Create an enabled daily learning job and return today's planned slot. */
function plannedOccurrence() {
	const job = jobStore.create({
		name: "daily review",
		cron: "0 9 * * *",
		timezone: "Asia/Shanghai",
		enabled: true,
		taskType: "daily_review",
		prompt: "review my notes",
	});
	const occurrence = checkInStore.getTodayPlan().jobs
		.find((candidate) => candidate.jobId === job.id)?.occurrences[0];
	if (!occurrence) throw new Error("expected a planned occurrence for today");
	return { job, occurrence };
}

function skipOccurrence(occurrenceId: string) {
	checkInStore.recordOccurrence({
		occurrenceId,
		jobId: "job",
		scheduledAt: new Date().toISOString(),
		status: "skipped",
		runId: "skip_test",
		finishedAt: new Date().toISOString(),
	});
}

describe("check-ins skip/claim idempotency", () => {
	it("treats a repeated skip of an already-skipped slot as success", async () => {
		const { occurrence } = plannedOccurrence();
		skipOccurrence(occurrence.occurrenceId);
		// No deferred run is registered, so the cancel misses and the route
		// falls back to the persisted slot state.

		const app = routeTestApp((router) => registerCheckInsRoutes(router, { checkInStore }));
		const res = await requestJson(app, "POST", "/api/checkins/skip", { occurrenceId: occurrence.occurrenceId });

		expect(res.status).toBe(200);
		expect(res.body).toEqual({ skipped: true, alreadySkipped: true });
	});

	it("returns 409 for a repeated skip of a slot that is still pending", async () => {
		const { occurrence } = plannedOccurrence();

		const app = routeTestApp((router) => registerCheckInsRoutes(router, { checkInStore }));
		const res = await requestJson(app, "POST", "/api/checkins/skip", { occurrenceId: occurrence.occurrenceId });

		expect(res.status).toBe(409);
	});

	it("returns 409 for an unknown slot", async () => {
		const app = routeTestApp((router) => registerCheckInsRoutes(router, { checkInStore }));
		const res = await requestJson(app, "POST", "/api/checkins/skip", { occurrenceId: "nope" });

		expect(res.status).toBe(409);
	});

	it("lets a late claim of an already-skipped slot stand down quietly", async () => {
		const { occurrence } = plannedOccurrence();
		skipOccurrence(occurrence.occurrenceId);

		const app = routeTestApp((router) => registerCheckInsRoutes(router, { checkInStore }));
		const res = await requestJson(app, "POST", "/api/checkins/claim", { occurrenceId: occurrence.occurrenceId });

		expect(res.status).toBe(200);
		expect(res.body).toEqual({ skipped: true, alreadySkipped: true });
	});

	it("reserves the slot on claim so scheduler ticks cannot re-arm it before stream start", async () => {
		const { job, occurrence } = plannedOccurrence();
		const channelRegistry = new ChannelRegistry(join(dir, "default-targets.json"));
		configureDeferredRuns({
			jobStore,
			channelRegistry,
			checkInStore,
			createSession: async () => null,
		});
		deferScheduledRun(job, occurrence.scheduledAt, occurrence.occurrenceId);

		const app = routeTestApp((router) => registerCheckInsRoutes(router, { checkInStore, jobStore }));
		const res = await requestJson(app, "POST", "/api/checkins/claim", { occurrenceId: occurrence.occurrenceId });
		cancelDeferredRunsForJob(job.id);

		expect(res.status).toBe(200);
		expect(res.body).toEqual({ claimed: true });
		expect(checkInStore.isOccurrenceClaimed(occurrence.occurrenceId)).toBe(true);
		// Stream handler can still promote the reservation into an execution claim.
		expect(checkInStore.claimOccurrence(occurrence.occurrenceId)).toBe(true);
	});

	it("advances job bookkeeping and records a user-skip run when skipping a deferred slot", async () => {
		const { job, occurrence } = plannedOccurrence();
		const channelRegistry = new ChannelRegistry(join(dir, "default-targets.json"));
		configureDeferredRuns({
			jobStore,
			channelRegistry,
			checkInStore,
			createSession: async () => null,
		});
		deferScheduledRun(job, occurrence.scheduledAt, occurrence.occurrenceId);

		const app = routeTestApp((router) => registerCheckInsRoutes(router, { checkInStore, jobStore }));
		const res = await requestJson(app, "POST", "/api/checkins/skip", { occurrenceId: occurrence.occurrenceId });

		expect(res.status).toBe(200);
		expect(res.body).toEqual({ skipped: true });
		const updated = jobStore.get(job.id)!;
		expect(updated.lastStatus).toBe("skipped");
		expect(updated.lastRunAt).toBe(occurrence.scheduledAt);
		const runs = jobStore.listRuns(job.id);
		expect(runs).toHaveLength(1);
		expect(runs[0].status).toBe("skipped");
		expect(runs[0].outputPreview).toContain("用户已跳过");
	});

	it("allows manual skip of a today's pending slot from the check-in list", async () => {
		const { job, occurrence } = plannedOccurrence();

		const app = routeTestApp((router) => registerCheckInsRoutes(router, { checkInStore, jobStore }));
		const res = await requestJson(app, "POST", "/api/checkins/skip", { occurrenceId: occurrence.occurrenceId, manual: true });

		expect(res.status).toBe(200);
		expect(res.body).toEqual({ skipped: true });
		expect(checkInStore.getOccurrence(job.id, occurrence.occurrenceId)?.status).toBe("skipped");
		expect(jobStore.listRuns(job.id)[0]?.outputPreview).toContain("用户已跳过");

		// Idempotent repeat stays 200 alreadySkipped even though the skip kept the claim.
		const repeat = await requestJson(app, "POST", "/api/checkins/skip", { occurrenceId: occurrence.occurrenceId, manual: true });
		expect(repeat.status).toBe(200);
		expect(repeat.body).toEqual({ skipped: true, alreadySkipped: true });
	});

	it("allows manual skip of an error slot when unclaimed", async () => {
		const { job, occurrence } = plannedOccurrence();
		await checkInStore.recordOccurrenceAsync({
			occurrenceId: occurrence.occurrenceId,
			jobId: job.id,
			scheduledAt: occurrence.scheduledAt,
			status: "error",
			runId: "err_1",
			finishedAt: new Date().toISOString(),
			error: "failed earlier",
		});

		const app = routeTestApp((router) => registerCheckInsRoutes(router, { checkInStore, jobStore }));
		const res = await requestJson(app, "POST", "/api/checkins/skip", { occurrenceId: occurrence.occurrenceId, manual: true });

		expect(res.status).toBe(200);
		expect(res.body).toEqual({ skipped: true });
		expect(checkInStore.getOccurrence(job.id, occurrence.occurrenceId)?.status).toBe("skipped");
	});

	it("rejects skip with 409 without releasing an active runner's claim", async () => {
		const { job, occurrence } = plannedOccurrence();
		expect(await checkInStore.claimOccurrenceAsync(occurrence.occurrenceId)).toBe(true);

		const app = routeTestApp((router) => registerCheckInsRoutes(router, { checkInStore, jobStore }));
		const res = await requestJson(app, "POST", "/api/checkins/skip", { occurrenceId: occurrence.occurrenceId, manual: true });

		expect(res.status).toBe(409);
		expect(await checkInStore.isOccurrenceClaimedAsync(occurrence.occurrenceId)).toBe(true);
		expect(checkInStore.getOccurrence(job.id, occurrence.occurrenceId)?.status).toBe("pending");
	});

	it("rejects skip with 409 when deferred auto-execution already started", async () => {
		const { occurrence } = plannedOccurrence();
		vi.mocked(isDeferredExecuting).mockReturnValueOnce(true);

		const app = routeTestApp((router) => registerCheckInsRoutes(router, { checkInStore, jobStore }));
		const res = await requestJson(app, "POST", "/api/checkins/skip", { occurrenceId: occurrence.occurrenceId, manual: true });

		expect(res.status).toBe(409);
	});

	it("releases the skip claim if recording the skipped occurrence fails", async () => {
		const { occurrence } = plannedOccurrence();
		vi.spyOn(checkInStore, "recordOccurrenceAsync").mockRejectedValueOnce(new Error("disk full"));

		const app = routeTestApp((router) => registerCheckInsRoutes(router, { checkInStore, jobStore }));
		const failed = await requestJson(app, "POST", "/api/checkins/skip", { occurrenceId: occurrence.occurrenceId, manual: true });
		expect(failed.status).toBe(500);
		expect(await checkInStore.isOccurrenceClaimedAsync(occurrence.occurrenceId)).toBe(false);

		const retry = await requestJson(app, "POST", "/api/checkins/skip", { occurrenceId: occurrence.occurrenceId, manual: true });
		expect(retry.status).toBe(200);
		expect(retry.body).toEqual({ skipped: true });
	});
});
