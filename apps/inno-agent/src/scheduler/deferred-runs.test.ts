import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CheckInStore } from "../checkins/check-in-store.js";
import { ChannelRegistry } from "../channels/channel.js";
import type { ChatChannel } from "../channels/channel.js";
import {
	MIN_FOLLOW_UP_REMINDERS,
	REMINDER_COUNTDOWN_MS,
	REMINDER_REPEAT_INTERVAL_MS,
	cancelAllDeferredRuns,
	configureDeferredRuns,
	deferScheduledRun,
	isDeferredExecuting,
	listDeferredRuns,
} from "./deferred-runs.js";
import { CronScheduler } from "./cron-scheduler.js";
import { JobStore } from "./job-store.js";

let dir: string;
let jobStore: JobStore;
let checkInStore: CheckInStore;
let channelRegistry: ChannelRegistry;
let pushCalls: Array<{ text: string; title?: string; body?: string }>;
let createSessionSpy: ReturnType<typeof vi.fn>;

function createLearningJob(cron = "0 23 * * *") {
	return jobStore.create({
		name: "晚间复习",
		cron,
		timezone: "Asia/Shanghai",
		enabled: true,
		taskType: "daily_review",
		prompt: "review notes",
	});
}

beforeEach(() => {
	// Keep setImmediate real so fs/promises reads in isOccurrenceClaimedAsync /
	// getOccurrenceAsync flush cleanly without hanging under fake timers.
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
	dir = mkdtempSync(join(tmpdir(), "inno-deferred-runs-"));
	jobStore = new JobStore(join(dir, "jobs"), "Asia/Shanghai");
	checkInStore = new CheckInStore(join(dir, "data"), "Asia/Shanghai", jobStore);
	channelRegistry = new ChannelRegistry(join(dir, "default-targets.json"));
	pushCalls = [];
	const mockChannel: ChatChannel = {
		name: "feishu",
		async verify() { return true; },
		async parse() { return null; },
		async reply() {},
		async push(_target, text) {
			pushCalls.push({ text });
		},
		async pushNotification(_target, card, fallbackText) {
			pushCalls.push({ text: fallbackText, title: card.title, body: card.body });
		},
	};
	channelRegistry.register(mockChannel);
	channelRegistry.setDefaultTarget({ channel: "feishu", chatId: "chat_test" });
	createSessionSpy = vi.fn(async () => "/tmp/unused-session.jsonl");
	configureDeferredRuns({
		jobStore,
		channelRegistry,
		checkInStore,
		createSession: createSessionSpy as (job: unknown) => Promise<string | null>,
	});
});

afterEach(() => {
	cancelAllDeferredRuns();
	vi.useRealTimers();
	rmSync(dir, { recursive: true, force: true });
});

async function flushMicrotasks(): Promise<void> {
	// handleCountdownEnd / handleRepeatTick perform sequential fs/promises reads
	// (isOccurrenceClaimedAsync + getOccurrenceAsync). Drain real I/O ticks.
	for (let i = 0; i < 20; i++) {
		await new Promise<void>((resolve) => setImmediate(resolve));
	}
}

async function waitForCondition(predicate: () => boolean): Promise<void> {
	for (let i = 0; i < 500; i++) {
		if (predicate()) return;
		await new Promise<void>((resolve) => setImmediate(resolve));
	}
	throw new Error("Timed out waiting for async reminder transition");
}

describe("deferred scheduled reminders (no auto-execute)", () => {
	it("restores the reminder window without repeating the initial delivery on restart", async () => {
		vi.setSystemTime(new Date("2026-12-25T01:00:05.000Z"));
		createLearningJob("0 9 * * *");
		const tick = async () => {
			const scheduler = new CronScheduler(jobStore, channelRegistry, checkInStore);
			await (scheduler as unknown as { tick(): Promise<void> }).tick();
		};
		await tick();
		expect(pushCalls).toHaveLength(1);
		cancelAllDeferredRuns();
		await tick();
		expect(pushCalls).toHaveLength(1);
		expect(listDeferredRuns()).toHaveLength(1);
	});

	it("arms a 60s reminder window and repeats every 15m without ever auto-executing", async () => {
		// 2026-12-25 09:00:00+08:00
		vi.setSystemTime(new Date("2026-12-25T01:00:00.000Z"));
		const job = createLearningJob("0 9 * * *");
		const scheduledAt = "2026-12-25T01:00:00.000Z";
		const occurrenceId = `${job.id}:${scheduledAt}`;

		deferScheduledRun(job, scheduledAt, occurrenceId);
		await flushMicrotasks();

		expect(REMINDER_COUNTDOWN_MS).toBe(60_000);
		expect(REMINDER_REPEAT_INTERVAL_MS).toBe(15 * 60_000);
		expect(MIN_FOLLOW_UP_REMINDERS).toBe(3);
		expect(pushCalls).toHaveLength(1);
		expect(pushCalls[0].title).toContain("已到时间");
		expect(pushCalls[0].text).toContain("不会自动执行");
		expect(listDeferredRuns()).toEqual([
			expect.objectContaining({
				jobId: job.id,
				occurrenceId,
				followUpCount: 0,
				isFinalReminder: false,
				deadline: new Date(Date.now() + 60_000).toISOString(),
			}),
		]);

		// Countdown ends: hides from active list, does NOT auto-execute, stays pending.
		vi.advanceTimersByTime(60_000);
		await waitForCondition(() => listDeferredRuns().length === 0);
		expect(createSessionSpy).not.toHaveBeenCalled();
		expect(isDeferredExecuting(occurrenceId)).toBe(false);
		expect(listDeferredRuns()).toEqual([]);
		expect(checkInStore.getOccurrence(job.id, occurrenceId, new Date(scheduledAt))?.status).toBe("pending");

		// Re-firing by CronScheduler during the waiting window must be suppressed.
		deferScheduledRun(job, scheduledAt, occurrenceId);
		await flushMicrotasks();
		expect(pushCalls).toHaveLength(1);

		// 14m59s later still waiting.
		vi.advanceTimersByTime(15 * 60_000 - 1);
		await flushMicrotasks();
		expect(pushCalls).toHaveLength(1);
		expect(listDeferredRuns()).toEqual([]);

		// At +15m after countdown end: sends follow-up #1.
		vi.advanceTimersByTime(1);
		await waitForCondition(() => pushCalls.length === 2);
		expect(pushCalls[1].title).toContain("第 1 次");
		expect(listDeferredRuns()).toEqual([
			expect.objectContaining({ occurrenceId, followUpCount: 1, isFinalReminder: false }),
		]);

		// Before 24:00 there is no cap at 3 follow-ups: #2, #3, #4 all fire.
		for (let expected = 2; expected <= 4; expected++) {
			vi.advanceTimersByTime(60_000);
			await waitForCondition(() => listDeferredRuns().length === 0);
			vi.advanceTimersByTime(15 * 60_000);
			await waitForCondition(() => pushCalls.length === 1 + expected);
			expect(listDeferredRuns()[0]?.followUpCount).toBe(expected);
		}
		expect(createSessionSpy).not.toHaveBeenCalled();
		expect(checkInStore.getOccurrence(job.id, occurrenceId, new Date(scheduledAt))?.status).toBe("pending");
	});

	it("stops at midnight once at least 3 follow-ups were sent and stays incomplete without re-firing", async () => {
		// 2026-12-25 22:30:00+08:00 (90 min before midnight -> initial + 5 follow-ups before 24:00)
		vi.setSystemTime(new Date("2026-12-25T14:30:00.000Z"));
		const job = createLearningJob("30 22 * * *");
		const scheduledAt = "2026-12-25T14:30:00.000Z";
		const occurrenceId = `${job.id}:${scheduledAt}`;

		deferScheduledRun(job, scheduledAt, occurrenceId);
		await flushMicrotasks();

		// 22:30 (#0) -> 22:46 (#1) -> 23:02 (#2) -> 23:18 (#3) -> 23:34 (#4) -> 23:50 (#5, final).
		for (let i = 1; i <= 5; i++) {
			vi.advanceTimersByTime(60_000);
			await waitForCondition(() => listDeferredRuns().length === 0);
			vi.advanceTimersByTime(15 * 60_000);
			await waitForCondition(() => pushCalls.length === 1 + i);
		}
		expect(pushCalls).toHaveLength(6);
		expect(listDeferredRuns()[0]).toEqual(expect.objectContaining({
			followUpCount: 5,
			isFinalReminder: true,
		}));
		expect(pushCalls[5].text).toContain("最后一次提醒");

		// Countdown ends at 23:51 -> next repeat would be 00:06 (>= 24:00) and followUpCount 5 >= 3 -> stop.
		vi.advanceTimersByTime(60_000);
		await waitForCondition(() => listDeferredRuns().length === 0);

		// Even hours later no more reminders fire, and CronScheduler re-entry is still suppressed.
		vi.advanceTimersByTime(2 * 60 * 60_000);
		deferScheduledRun(job, scheduledAt, occurrenceId);
		await flushMicrotasks();
		expect(pushCalls).toHaveLength(6);
		expect(createSessionSpy).not.toHaveBeenCalled();
		// Must stay "pending" (incomplete), never "skipped".
		expect(checkInStore.getOccurrence(job.id, occurrenceId, new Date(scheduledAt))?.status).toBe("pending");

		// Next day's new occurrence safely replaces the stopped entry.
		const nextDaySlot = "2026-12-26T14:30:00.000Z";
		const nextOccurrenceId = `${job.id}:${nextDaySlot}`;
		vi.setSystemTime(new Date(nextDaySlot));
		deferScheduledRun(job, nextDaySlot, nextOccurrenceId);
		await flushMicrotasks();
		expect(pushCalls).toHaveLength(7);
		expect(listDeferredRuns()[0]).toEqual(expect.objectContaining({
			occurrenceId: nextOccurrenceId,
			followUpCount: 0,
		}));
	});

	it("continues past midnight until 3 follow-up reminders have been sent when 24:00 arrives early", async () => {
		// 2026-12-25 23:40:00+08:00 (20 min before midnight)
		vi.setSystemTime(new Date("2026-12-25T15:40:00.000Z"));
		const job = createLearningJob("40 23 * * *");
		const scheduledAt = "2026-12-25T15:40:00.000Z";
		const occurrenceId = `${job.id}:${scheduledAt}`;

		deferScheduledRun(job, scheduledAt, occurrenceId);
		await flushMicrotasks();
		expect(pushCalls).toHaveLength(1);
		expect(listDeferredRuns()[0]?.isFinalReminder).toBe(false);

		// #1 at 23:56 (still < 24:00)
		vi.advanceTimersByTime(60_000);
		await waitForCondition(() => listDeferredRuns().length === 0);
		vi.advanceTimersByTime(15 * 60_000);
		await waitForCondition(() => pushCalls.length === 2);
		expect(listDeferredRuns()[0]).toEqual(expect.objectContaining({ followUpCount: 1, isFinalReminder: false }));

		// #2 at 00:12 (past midnight, followUpCount was 1 < 3 -> must continue)
		vi.advanceTimersByTime(60_000);
		await waitForCondition(() => listDeferredRuns().length === 0);
		vi.advanceTimersByTime(15 * 60_000);
		await waitForCondition(() => pushCalls.length === 3);
		expect(listDeferredRuns()[0]).toEqual(expect.objectContaining({ followUpCount: 2, isFinalReminder: false }));

		// #3 at 00:28 (final reminder)
		vi.advanceTimersByTime(60_000);
		await waitForCondition(() => listDeferredRuns().length === 0);
		vi.advanceTimersByTime(15 * 60_000);
		await waitForCondition(() => pushCalls.length === 4);
		expect(listDeferredRuns()[0]).toEqual(expect.objectContaining({ followUpCount: 3, isFinalReminder: true }));

		// After #3's countdown ends at 00:29, stop permanently for this occurrence.
		vi.advanceTimersByTime(60_000);
		await waitForCondition(() => listDeferredRuns().length === 0);
		vi.advanceTimersByTime(2 * 60 * 60_000);
		deferScheduledRun(job, scheduledAt, occurrenceId);
		await flushMicrotasks();
		expect(pushCalls).toHaveLength(4);
		expect(checkInStore.getOccurrence(job.id, occurrenceId, new Date(scheduledAt))?.status).toBe("pending");
	});

	it("aborts post-midnight follow-ups when the original day's slot was completed before midnight", async () => {
		// 2026-12-25 23:50:00+08:00
		vi.setSystemTime(new Date("2026-12-25T15:50:00.000Z"));
		const job = createLearningJob("50 23 * * *");
		const scheduledAt = "2026-12-25T15:50:00.000Z";
		const occurrenceId = `${job.id}:${scheduledAt}`;

		deferScheduledRun(job, scheduledAt, occurrenceId);
		await flushMicrotasks();
		expect(pushCalls).toHaveLength(1);

		// User completes the Dec 25 slot during the countdown window.
		checkInStore.recordOccurrence({
			occurrenceId,
			jobId: job.id,
			scheduledAt,
			status: "success",
			runId: "run_done",
			finishedAt: "2026-12-25T15:50:30.000Z",
		});

		vi.advanceTimersByTime(60_000);
		await waitForCondition(() => listDeferredRuns().length === 0);
		vi.advanceTimersByTime(15 * 60_000);
		await flushMicrotasks();
		expect(pushCalls).toHaveLength(1);
		expect(listDeferredRuns()).toEqual([]);
	});

	it("stops repeating when the job is disabled while waiting", async () => {
		vi.setSystemTime(new Date("2026-12-25T01:00:00.000Z"));
		const job = createLearningJob("0 9 * * *");
		const scheduledAt = "2026-12-25T01:00:00.000Z";
		const occurrenceId = `${job.id}:${scheduledAt}`;

		deferScheduledRun(job, scheduledAt, occurrenceId);
		await flushMicrotasks();
		vi.advanceTimersByTime(60_000);
		await flushMicrotasks();
		jobStore.update(job.id, { enabled: false });

		vi.advanceTimersByTime(15 * 60_000);
		await flushMicrotasks();
		expect(pushCalls).toHaveLength(1);
		expect(listDeferredRuns()).toEqual([]);
	});

	it("aborts repeat reminders when a sibling process claims the slot in claims.json", async () => {
		vi.setSystemTime(new Date("2026-12-25T01:00:00.000Z"));
		const job = createLearningJob("0 9 * * *");
		const scheduledAt = "2026-12-25T01:00:00.000Z";
		const occurrenceId = `${job.id}:${scheduledAt}`;
		const siblingStore = new CheckInStore(join(dir, "data"), "Asia/Shanghai", jobStore);

		deferScheduledRun(job, scheduledAt, occurrenceId);
		await flushMicrotasks();
		expect(pushCalls).toHaveLength(1);

		// Countdown ends while unclaimed -> transitions to waiting.
		vi.advanceTimersByTime(60_000);
		await flushMicrotasks();

		// Sibling process claims the slot on disk before the 15m repeat tick.
		expect(await siblingStore.claimOccurrenceAsync(occurrenceId)).toBe(true);
		vi.advanceTimersByTime(15 * 60_000);
		await flushMicrotasks();

		expect(pushCalls).toHaveLength(1);
		expect(listDeferredRuns()).toEqual([]);
		await siblingStore.releaseOccurrenceClaimAsync(occurrenceId);
	});

	it("expires stopped reminders past endOfDayMs + 24h even for one-off runAt jobs", async () => {
		vi.setSystemTime(new Date("2026-12-25T15:55:00.000Z"));
		const job = jobStore.create({
			name: "one-off",
			cron: "55 23 * * *",
			runAt: "2026-12-25T15:55:00.000Z",
			timezone: "Asia/Shanghai",
			enabled: true,
			taskType: "daily_review",
			prompt: "review",
		});
		const scheduledAt = "2026-12-25T15:55:00.000Z";
		const occurrenceId = `${job.id}:${scheduledAt}`;

		deferScheduledRun(job, scheduledAt, occurrenceId);
		await flushMicrotasks();
		// Complete initial + 3 follow-up reminders so entry enters "stopped" phase.
		for (let i = 0; i < 3; i++) {
			vi.advanceTimersByTime(60_000);
			await waitForCondition(() => listDeferredRuns().length === 0);
			vi.advanceTimersByTime(15 * 60_000);
			await waitForCondition(() => pushCalls.length === i + 2);
		}
		vi.advanceTimersByTime(60_000);
		await waitForCondition(() => listDeferredRuns().length === 0);

		// Within 24h after midnight, stopped entry still suppresses re-firing.
		deferScheduledRun(job, scheduledAt, occurrenceId);
		await flushMicrotasks();
		expect(pushCalls).toHaveLength(4);

		// After >24h past endOfDayMs/stoppedAtMs, stopped entry is pruned.
		vi.advanceTimersByTime(25 * 60 * 60_000);
		deferScheduledRun(job, scheduledAt, occurrenceId);
		await flushMicrotasks();
		expect(pushCalls).toHaveLength(5);
	});
});
