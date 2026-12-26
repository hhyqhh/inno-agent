import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScheduledRunBanner } from "./ScheduledRunBanner.js";
import * as checkinsApi from "../../api/checkins.js";
import * as runJobModule from "../jobs/runJobInConversation.js";
import * as uiModule from "../ui/index.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, fallbackOrVars?: string | Record<string, unknown>, maybeVars?: Record<string, unknown>) => {
			const vars = typeof fallbackOrVars === "object" ? fallbackOrVars : maybeVars;
			const base = typeof fallbackOrVars === "string" ? fallbackOrVars : key;
			if (!vars) return base;
			return base.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(vars[name] ?? ""));
		},
	}),
}));

vi.mock("../../api/checkins.js", async () => {
	const actual = await vi.importActual<typeof import("../../api/checkins.js")>("../../api/checkins.js");
	return {
		...actual,
		getPendingRuns: vi.fn(),
		skipOccurrence: vi.fn(),
		claimOccurrence: vi.fn(),
	};
});

vi.mock("../jobs/runJobInConversation.js", () => ({
	findJobById: vi.fn(),
	runJobInConversation: vi.fn(),
}));

vi.mock("../../stores/sessions-store.js", () => ({
	sessionsStore: { refresh: vi.fn() },
}));

vi.mock("../../stores/chat-store.js", () => ({
	chatStore: {
		isSending: false,
		jobStreaming: false,
		cancel: vi.fn(),
		cancelJobStream: vi.fn(),
	},
}));

vi.mock("../ui/index.js", () => ({
	upsertNotice: vi.fn(),
	dismissNotice: vi.fn(),
	morphNotice: vi.fn(),
}));

describe("ScheduledRunBanner", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-12-25T01:00:00.000Z"));
		vi.clearAllMocks();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	async function flushAsync(): Promise<void> {
		await act(async () => {
			await Promise.resolve();
			await Promise.resolve();
		});
	}

	it("never auto-executes on countdown expiry and resurfaces the same occurrence on repeat reminder", async () => {
		const occurrenceId = "job_1:2026-12-25T01:00:00.000Z";
		const firstDeadline = new Date(Date.now() + 60_000).toISOString();
		vi.mocked(checkinsApi.getPendingRuns).mockResolvedValue([
			{
				jobId: "job_1",
				jobName: "每日复习",
				occurrenceId,
				scheduledAt: "2026-12-25T01:00:00.000Z",
				deadline: firstDeadline,
				followUpCount: 0,
				isFinalReminder: false,
			},
		]);

		render(<ScheduledRunBanner />);
		await flushAsync();

		expect(uiModule.upsertNotice).toHaveBeenCalledWith(
			`scheduled:${occurrenceId}`,
			expect.objectContaining({
				title: "定时任务「每日复习」已到时间",
				description: "60 秒后收起提醒",
				meta: "未处理将每 15 分钟再提醒",
				duration: 60_000,
			}),
		);

		// Advance to countdown end: no claim or auto-run, banner dismissed.
		await act(async () => {
			vi.advanceTimersByTime(60_000);
		});
		await flushAsync();
		expect(checkinsApi.claimOccurrence).not.toHaveBeenCalled();
		expect(runJobModule.runJobInConversation).not.toHaveBeenCalled();
		expect(uiModule.dismissNotice).toHaveBeenCalledWith(`scheduled:${occurrenceId}`);

		// Stale expired deadline from poll is ignored (no flicker back).
		vi.mocked(uiModule.upsertNotice).mockClear();
		await act(async () => {
			vi.advanceTimersByTime(2_000);
		});
		await flushAsync();
		expect(uiModule.upsertNotice).not.toHaveBeenCalled();

		// 15 minutes later the server returns the same occurrenceId with followUpCount=1 and a fresh deadline.
		vi.mocked(checkinsApi.getPendingRuns).mockResolvedValue([
			{
				jobId: "job_1",
				jobName: "每日复习",
				occurrenceId,
				scheduledAt: "2026-12-25T01:00:00.000Z",
				deadline: new Date(Date.now() + 60_000).toISOString(),
				followUpCount: 1,
				isFinalReminder: true,
			},
		]);
		await act(async () => {
			vi.advanceTimersByTime(2_000);
		});
		await flushAsync();
		expect(uiModule.upsertNotice).toHaveBeenCalledWith(
			`scheduled:${occurrenceId}`,
			expect.objectContaining({
				title: "再次提醒：「每日复习」待开始（第 1 次）",
				meta: "本次为最后一次提醒，未处理将记为未完成",
			}),
		);
	});

	it("still supports manual run now and skip actions", async () => {
		const runOccurrenceId = "job_run:2026-12-25T01:00:00.000Z";
		const skipOccurrenceId = "job_2:2026-12-25T01:00:00.000Z";
		const fakeJob = { id: "job_run", name: "数学复习" };
		vi.mocked(checkinsApi.getPendingRuns).mockResolvedValue([
			{
				jobId: "job_run",
				jobName: "数学复习",
				occurrenceId: runOccurrenceId,
				scheduledAt: "2026-12-25T01:00:00.000Z",
				deadline: new Date(Date.now() + 60_000).toISOString(),
				followUpCount: 0,
			},
			{
				jobId: "job_2",
				jobName: "英语打卡",
				occurrenceId: skipOccurrenceId,
				scheduledAt: "2026-12-25T01:00:00.000Z",
				deadline: new Date(Date.now() + 60_000).toISOString(),
				followUpCount: 0,
			},
		]);
		vi.mocked(runJobModule.findJobById).mockResolvedValue(fakeJob as never);
		vi.mocked(runJobModule.runJobInConversation).mockResolvedValue();
		vi.mocked(checkinsApi.skipOccurrence).mockResolvedValue();

		render(<ScheduledRunBanner />);
		await flushAsync();

		const runNotice = vi.mocked(uiModule.upsertNotice).mock.calls
			.findLast(([id]) => id === `scheduled:${runOccurrenceId}`)?.[1];
		expect(runNotice?.action?.label).toBe("jobs.pending.runNow");
		await act(async () => {
			runNotice?.action?.onClick?.(1);
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(runJobModule.findJobById).toHaveBeenCalledWith("job_run");
		expect(runJobModule.runJobInConversation).toHaveBeenCalledWith(fakeJob, expect.any(Function), runOccurrenceId);
		expect(uiModule.morphNotice).toHaveBeenCalledWith(
			`scheduled:${runOccurrenceId}`,
			expect.objectContaining({ title: "已开启新对话执行「数学复习」" }),
		);

		const skipNotice = vi.mocked(uiModule.upsertNotice).mock.calls
			.findLast(([id]) => id === `scheduled:${skipOccurrenceId}`)?.[1];
		expect(skipNotice?.secondaryAction?.label).toBe("jobs.pending.skip");
		await act(async () => {
			skipNotice?.secondaryAction?.onClick?.(1);
			await Promise.resolve();
		});
		expect(checkinsApi.skipOccurrence).toHaveBeenCalledWith(skipOccurrenceId);
		expect(uiModule.morphNotice).toHaveBeenCalledWith(
			`scheduled:${skipOccurrenceId}`,
			expect.objectContaining({ title: "已跳过本次学习计划时段" }),
		);
	});
});
