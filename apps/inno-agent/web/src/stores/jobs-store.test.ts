import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ScheduledJob } from "../types/jobs.js";

const mocks = vi.hoisted(() => ({
	listJobs: vi.fn(),
	createJob: vi.fn(),
	updateJob: vi.fn(),
	deleteJob: vi.fn(),
	getChatStatus: vi.fn(),
	abortChat: vi.fn(),
}));

vi.mock("../api/chat.js", () => ({
	getChatStatus: mocks.getChatStatus,
	abortChat: mocks.abortChat,
}));

vi.mock("../api/jobs.js", () => ({
	listJobs: mocks.listJobs,
	createJob: mocks.createJob,
	updateJob: mocks.updateJob,
	deleteJob: mocks.deleteJob,
}));

import { useJobsStore } from "./jobs-store.js";

function job(id: string): ScheduledJob {
	return {
		id,
		name: `Job ${id}`,
		cron: "0 9 * * *",
		timezone: "Asia/Shanghai",
		prompt: "prompt",
		taskType: "custom_prompt",
		enabled: true,
		createdAt: "2026-09-10T00:00:00.000Z",
		updatedAt: "2026-09-10T00:00:00.000Z",
	};
}

describe("useJobsStore", () => {
	beforeEach(() => {
		useJobsStore.setState(useJobsStore.getInitialState(), true);
		useJobsStore.setState({ jobs: [job("a"), job("b"), job("c")] });
		mocks.deleteJob.mockReset().mockResolvedValue(undefined);
	});

	it("remove drops the deleted job and keeps the rest", async () => {
		await useJobsStore.getState().remove("b");
		expect(useJobsStore.getState().jobs.map((j) => j.id)).toEqual(["a", "c"]);
	});

	it("tracks runningJobSessionId and aborts queued/running job sessions via abortChat", async () => {
		mocks.getChatStatus.mockReset();
		mocks.abortChat.mockReset().mockResolvedValue(undefined);

		useJobsStore.getState().setRunningJob("a", "job-session.jsonl");
		expect(useJobsStore.getState().runningJobId).toBe("a");
		expect(useJobsStore.getState().runningJobSessionId).toBe("job-session.jsonl");

		mocks.getChatStatus.mockResolvedValueOnce({
			found: true,
			stream: { turnId: "turn-99", status: "queued" },
		});
		await useJobsStore.getState().abortJobSession("job-session.jsonl");
		expect(mocks.abortChat).toHaveBeenCalledWith("job-session.jsonl", "turn-99");

		mocks.abortChat.mockClear();
		mocks.getChatStatus.mockResolvedValueOnce({
			found: true,
			stream: { turnId: "turn-99", status: "completed" },
		});
		await useJobsStore.getState().abortJobSession("job-session.jsonl");
		expect(mocks.abortChat).not.toHaveBeenCalled();

		useJobsStore.getState().setRunningJob(null);
		expect(useJobsStore.getState().runningJobSessionId).toBeNull();
	});
});
