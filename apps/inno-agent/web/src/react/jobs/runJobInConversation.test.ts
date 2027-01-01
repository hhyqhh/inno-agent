import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ScheduledJob } from "../../types/jobs.js";
import type { SessionMeta } from "../../api/sessions.js";

const mocks = vi.hoisted(() => ({
	setPage: vi.fn(),
	loadHistory: vi.fn(),
	runJobStream: vi.fn(),
	showError: vi.fn(),
	setRunningJob: vi.fn(),
	jobsLoad: vi.fn(),
	createSessionWith: vi.fn(),
	refresh: vi.fn(),
	refreshUntilTopic: vi.fn(),
	showPendingSession: vi.fn(),
	deleteSession: vi.fn(),
	getCheckInStatus: vi.fn(),
	workspacesLoad: vi.fn(),
	getById: vi.fn(),
	pushNotice: vi.fn(),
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
			loadHistory: mocks.loadHistory,
			runJobStream: mocks.runJobStream,
			showError: mocks.showError,
		}),
	},
}));
vi.mock("../../stores/jobs-store.js", () => ({
	useJobsStore: {
		getState: () => ({
			jobs: [],
			load: mocks.jobsLoad,
			setRunningJob: mocks.setRunningJob,
		}),
	},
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
vi.mock("../ui/index.js", () => ({
	pushNotice: mocks.pushNotice,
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

	it("shows the pending session immediately, skips stream_state refresh, and preserves the row if disk is still empty", async () => {
		mocks.runJobStream.mockImplementation(async ({ onEventEnvelope }) => {
			// Synthetic queued/running events arrive before the prompt lands on disk.
			onEventEnvelope?.({
				eventId: 1,
				sessionId: "s-job.jsonl",
				turnId: "turn-job-1",
				clientRequestId: "req-1",
				event: { type: "stream_state", status: "queued" },
			});
			onEventEnvelope?.({
				eventId: 2,
				sessionId: "s-job.jsonl",
				turnId: "turn-job-1",
				clientRequestId: "req-1",
				event: { type: "stream_state", status: "running" },
			});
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
			onEventEnvelope?.({
				eventId: 3,
				sessionId: "s-job.jsonl",
				turnId: "turn-job-1",
				clientRequestId: "req-1",
				event: { type: "text_delta", delta: "I'll look at your notes." },
			});
			await Promise.resolve();
			await Promise.resolve();
		});

		await runJobInConversation(job, (key: string) => key);

		expect(mocks.setRunningJob).toHaveBeenNthCalledWith(1, "job-1", "s-job.jsonl");
		expect(mocks.setRunningJob).toHaveBeenLastCalledWith(null);
		expect(mocks.showPendingSession).toHaveBeenNthCalledWith(1, "s-job.jsonl", job.prompt);
		expect(mocks.refresh).toHaveBeenCalledTimes(1);
		expect(mocks.showPendingSession).toHaveBeenNthCalledWith(2, "s-job.jsonl", job.prompt);
		expect(mocks.jobsLoad).toHaveBeenCalledTimes(1);
		expect(mocks.refreshUntilTopic).toHaveBeenCalledWith("s-job.jsonl");
	});

	it("restores the optimistic sidebar row when refresh() omits the newly created session", async () => {
		mocks.runJobStream.mockImplementation(async ({ onEventEnvelope }) => {
			mocks.refresh.mockImplementationOnce(async () => {
				sessionsState.sessions = [];
			});
			onEventEnvelope?.({
				eventId: 1,
				sessionId: "s-job.jsonl",
				turnId: "turn-job-2",
				clientRequestId: "req-2",
				event: { type: "text_delta", delta: "Starting..." },
			});
			await Promise.resolve();
			await Promise.resolve();
		});

		await runJobInConversation(job, (key: string) => key);

		expect(mocks.showPendingSession).toHaveBeenNthCalledWith(1, "s-job.jsonl", job.prompt);
		expect(mocks.refresh).toHaveBeenCalledTimes(1);
		expect(mocks.showPendingSession).toHaveBeenNthCalledWith(2, "s-job.jsonl", job.prompt);
	});

	it("cleans up the empty orphan session on pre-start slot or missing-workspace failures", async () => {
		mocks.deleteSession.mockResolvedValue(undefined);
		mocks.runJobStream.mockRejectedValueOnce(new Error("Occurrence is no longer pending"));

		await runJobInConversation(job, (key: string) => key, "job-1:2026-12-25");

		expect(mocks.deleteSession).toHaveBeenCalledWith("s-job.jsonl");
		expect(mocks.showError).not.toHaveBeenCalled();
		expect(mocks.setRunningJob).toHaveBeenLastCalledWith(null);

		mocks.deleteSession.mockClear();
		mocks.runJobStream.mockRejectedValueOnce(new Error("工作区已不存在"));

		await runJobInConversation(job, (key: string) => key);

		expect(mocks.deleteSession).toHaveBeenCalledWith("s-job.jsonl");
		expect(mocks.pushNotice).toHaveBeenCalledWith(expect.objectContaining({ tone: "danger", description: "工作区已不存在" }));
		expect(mocks.setRunningJob).toHaveBeenLastCalledWith(null);
	});
});
