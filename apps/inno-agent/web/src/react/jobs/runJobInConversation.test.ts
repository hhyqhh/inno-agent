import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ScheduledJob } from "../../types/jobs.js";
import type { SessionMeta } from "../../api/sessions.js";

const mocks = vi.hoisted(() => ({
	setPage: vi.fn(),
	loadHistory: vi.fn(),
	beginJobStream: vi.fn(),
	appendJobUserMessage: vi.fn(),
	applyJobStreamEvent: vi.fn(),
	settleJobStream: vi.fn(),
	settleJobStreamStopped: vi.fn(),
	discardJobStream: vi.fn(),
	createSessionWith: vi.fn(),
	refresh: vi.fn(),
	refreshUntilTopic: vi.fn(),
	showPendingSession: vi.fn(),
	deleteSession: vi.fn(),
	runStreaming: vi.fn(),
	getCheckInStatus: vi.fn(),
	workspacesLoad: vi.fn(),
	getById: vi.fn(),
}));

const sessionsState: { currentSessionId: string | null; preselectedWorkspaceId: string | null | undefined; sessions: SessionMeta[] } = {
	currentSessionId: null,
	preselectedWorkspaceId: undefined,
	sessions: [],
};

vi.mock("../../stores/app-store.js", () => ({
	useAppStore: { getState: () => ({ setPage: mocks.setPage }) },
}));
vi.mock("../../stores/chat-store.js", () => ({
	useChatStore: {
		getState: () => ({
			jobStreaming: true,
			jobStreamSignal: null,
			loadHistory: mocks.loadHistory,
			beginJobStream: mocks.beginJobStream,
			appendJobUserMessage: mocks.appendJobUserMessage,
			applyJobStreamEvent: mocks.applyJobStreamEvent,
			settleJobStream: mocks.settleJobStream,
			settleJobStreamStopped: mocks.settleJobStreamStopped,
			discardJobStream: mocks.discardJobStream,
		}),
	},
}));
vi.mock("../../stores/jobs-store.js", () => ({
	useJobsStore: { getState: () => ({ jobs: [], load: vi.fn(), runStreaming: mocks.runStreaming }) },
}));
vi.mock("../../stores/sessions-store.js", () => ({
	useSessionsStore: {
		getState: () => ({
			currentSessionId: sessionsState.currentSessionId,
			preselectedWorkspaceId: sessionsState.preselectedWorkspaceId,
			sessions: sessionsState.sessions,
			createSessionWith: mocks.createSessionWith,
			refresh: mocks.refresh,
			refreshUntilTopic: mocks.refreshUntilTopic,
			showPendingSession: mocks.showPendingSession,
			deleteSession: mocks.deleteSession,
		}),
	},
}));
vi.mock("../../stores/workspace-store.js", () => ({
	useWorkspaceStore: { getState: () => ({ activeWorkspaceId: "ws-1" }) },
}));
vi.mock("../../stores/workspaces-store.js", () => ({
	useWorkspacesStore: { getState: () => ({ hasLoaded: true, load: mocks.workspacesLoad, getById: mocks.getById }) },
}));
vi.mock("../../api/checkins.js", () => ({
	getCheckInStatus: mocks.getCheckInStatus,
}));

import { runJobInConversation } from "./runJobInConversation.js";

const job: ScheduledJob = {
	id: "job-1",
	name: "每日学习复习",
	prompt: "汇总昨日笔记中的核心概念，生成 5 道自测题。",
	cron: "29 21 * * *",
	timezone: "Asia/Shanghai",
	taskType: "daily_review",
	workspaceId: "ws-1",
	enabled: true,
	createdAt: "2026-12-20T00:00:00.000Z",
	updatedAt: "2026-12-20T00:00:00.000Z",
};

describe("runJobInConversation", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		sessionsState.currentSessionId = null;
		sessionsState.preselectedWorkspaceId = undefined;
		sessionsState.sessions = [];
		mocks.getById.mockReturnValue({ id: "ws-1", name: "Teaching Webpage" });
		mocks.createSessionWith.mockImplementation(async () => {
			sessionsState.currentSessionId = "s-job.jsonl";
			return "s-job.jsonl";
		});
		mocks.refresh.mockResolvedValue(undefined);
		mocks.refreshUntilTopic.mockResolvedValue(undefined);
	});

	it("shows the pending session immediately, skips job_state refresh, and preserves the row if disk is still empty", async () => {
		mocks.runStreaming.mockImplementation(async (_id, _sessionId, onEvent) => {
			// Synthetic queued/running events arrive before the prompt lands on disk.
			onEvent({ type: "job_state", status: "queued" });
			onEvent({ type: "job_state", status: "running" });
			expect(mocks.refresh).not.toHaveBeenCalled();

			// First real agent event triggers refresh, and an empty server row restores the optimistic entry.
			mocks.refresh.mockImplementationOnce(async () => {
				sessionsState.sessions = [{
					id: "s-job.jsonl",
					name: "s-job.jsonl",
					createdAt: "2026-12-25T13:29:14.000Z",
					updatedAt: "2026-12-25T13:29:14.000Z",
					messageCount: 0,
					preview: "",
					channels: ["scheduler"],
					origin: "scheduler",
					hasTopic: false,
				}];
			});
			onEvent({ type: "text_delta", delta: "I'll look at your notes." });
			await Promise.resolve();
			await Promise.resolve();

			return { jobId: "job-1", runId: "run-1", success: true, output: "done" };
		});

		await runJobInConversation(job, (key: string) => key);

		expect(mocks.showPendingSession).toHaveBeenNthCalledWith(1, "s-job.jsonl", job.prompt);
		expect(mocks.refresh).toHaveBeenCalledTimes(1);
		expect(mocks.showPendingSession).toHaveBeenNthCalledWith(2, "s-job.jsonl", job.prompt);
		expect(mocks.refreshUntilTopic).toHaveBeenCalledWith("s-job.jsonl");
	});

	it("restores the optimistic sidebar row when refresh() omits the newly created session", async () => {
		mocks.runStreaming.mockImplementation(async (_id, _sessionId, onEvent) => {
			mocks.refresh.mockImplementationOnce(async () => {
				sessionsState.sessions = [];
			});
			onEvent({ type: "text_delta", delta: "Starting..." });
			await Promise.resolve();
			await Promise.resolve();
			return { jobId: "job-1", runId: "run-2", success: true, output: "done" };
		});

		await runJobInConversation(job, (key: string) => key);

		expect(mocks.showPendingSession).toHaveBeenNthCalledWith(1, "s-job.jsonl", job.prompt);
		expect(mocks.refresh).toHaveBeenCalledTimes(1);
		expect(mocks.showPendingSession).toHaveBeenNthCalledWith(2, "s-job.jsonl", job.prompt);
	});

	it("settles the job bubble as stopped when the server returns aborted=true", async () => {
		mocks.runStreaming.mockResolvedValueOnce({
			jobId: "job-1",
			runId: "run-aborted",
			success: false,
			aborted: true,
			output: "partial output",
			error: "Stopped by user",
		});

		await runJobInConversation(job, (key: string) => key);

		expect(mocks.settleJobStreamStopped).toHaveBeenCalledWith("job-1", "jobs.chat.stopped");
		expect(mocks.settleJobStream).not.toHaveBeenCalled();
	});
});
