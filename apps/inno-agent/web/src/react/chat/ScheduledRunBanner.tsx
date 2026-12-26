import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getPendingRuns, skipOccurrence, type PendingRun } from "../../api/checkins.js";
import { ApiError } from "../../api/client.js";
import { chatStore } from "../../stores/chat-store.js";
import { sessionsStore } from "../../stores/sessions-store.js";
import { findJobById, runJobInConversation } from "../jobs/runJobInConversation.js";
import { dismissNotice, morphNotice, upsertNotice } from "../ui/index.js";

const REMINDER_BANNER_DURATION_MS = 60_000;

function noticeIdFor(occurrenceId: string): string {
	return `scheduled:${occurrenceId}`;
}

/**
 * Headless controller that syncs fired interactive scheduled reminders into the
 * unified top-center `NoticeHost` as countdown Action Banners.
 *
 * Countdown expiry only dismisses the current reminder window — it never
 * auto-executes. Unanswered occurrences resurface when the server pushes the
 * next repeat reminder (same occurrenceId, fresh future deadline).
 */
export function ScheduledRunBanner() {
	const { t } = useTranslation();
	const [runs, setRuns] = useState<PendingRun[]>([]);
	const [busyId, setBusyId] = useState<string | null>(null);
	const busyRef = useRef<string | null>(null);
	const runsRef = useRef<PendingRun[]>([]);
	const handledRef = useRef<Set<string>>(new Set());
	const activeNoticeIdsRef = useRef<Set<string>>(new Set());
	const [tick, setTick] = useState(0);
	runsRef.current = runs;
	busyRef.current = busyId;

	const handleRun = useCallback(async (run: PendingRun): Promise<void> => {
		if (busyRef.current) return;
		handledRef.current.add(run.occurrenceId);
		setBusyId(run.occurrenceId);
		try {
			if (chatStore.isSending) chatStore.cancel();
			if (chatStore.jobStreaming) chatStore.cancelJobStream();
			const job = await findJobById(run.jobId);
			if (!job) {
				activeNoticeIdsRef.current.delete(run.occurrenceId);
				dismissNotice(noticeIdFor(run.occurrenceId));
				return;
			}
			activeNoticeIdsRef.current.delete(run.occurrenceId);
			morphNotice(noticeIdFor(run.occurrenceId), {
				tone: "success",
				title: t("jobs.pending.startedReceipt", "已开启新对话执行「{{name}}」", { name: run.jobName }),
				duration: 2200,
			});
			setRuns((prev) => prev.filter((candidate) => candidate.occurrenceId !== run.occurrenceId));
			await runJobInConversation(job, t, run.occurrenceId);
		} finally {
			setBusyId(null);
		}
	}, [t]);

	const handleSkip = useCallback(async (run: PendingRun): Promise<void> => {
		if (busyRef.current) return;
		handledRef.current.add(run.occurrenceId);
		setBusyId(run.occurrenceId);
		try {
			await skipOccurrence(run.occurrenceId);
			activeNoticeIdsRef.current.delete(run.occurrenceId);
			morphNotice(noticeIdFor(run.occurrenceId), {
				tone: "neutral",
				title: t("jobs.pending.skippedReceipt", "已跳过本次学习计划时段"),
				duration: 2000,
			});
			setRuns((prev) => prev.filter((candidate) => candidate.occurrenceId !== run.occurrenceId));
		} catch (error) {
			if (error instanceof ApiError && error.status === 409) {
				activeNoticeIdsRef.current.delete(run.occurrenceId);
				dismissNotice(noticeIdFor(run.occurrenceId));
				setRuns((prev) => prev.filter((candidate) => candidate.occurrenceId !== run.occurrenceId));
				void sessionsStore.refresh();
			} else {
				handledRef.current.delete(run.occurrenceId);
				setRuns((prev) => prev.some((candidate) => candidate.occurrenceId === run.occurrenceId)
					? prev
					: [...prev, run]);
			}
		} finally {
			setBusyId(null);
		}
	}, [t]);

	useEffect(() => {
		let disposed = false;
		const poll = async (): Promise<void> => {
			try {
				const now = Date.now();
				// Filter out expired deadlines instead of adding them to handledRef so
				// subsequent repeat reminders for the same occurrenceId can reappear.
				const next = (await getPendingRuns()).filter(
					(run) => !handledRef.current.has(run.occurrenceId) && Date.parse(run.deadline) > now,
				);
				if (disposed) return;
				const nextIds = new Set(next.map((run) => run.occurrenceId));
				const vanished = runsRef.current.some((run) => !nextIds.has(run.occurrenceId) && !handledRef.current.has(run.occurrenceId));
				if (vanished) void sessionsStore.refresh();
				setRuns(next);
			} catch {
				// transient — retry on the next tick
			}
		};
		void poll();
		const pollTimer = setInterval(poll, 2_000);
		const tickTimer = setInterval(() => {
			const now = Date.now();
			const hasExpired = runsRef.current.some(
				(run) => !handledRef.current.has(run.occurrenceId) && Date.parse(run.deadline) <= now,
			);
			if (hasExpired) {
				setRuns((prev) => prev.filter(
					(run) => handledRef.current.has(run.occurrenceId) || Date.parse(run.deadline) > now,
				));
			}
			setTick((value) => value + 1);
		}, 500);
		return () => {
			disposed = true;
			clearInterval(pollTimer);
			clearInterval(tickTimer);
		};
	}, []);

	// Sync active pending reminders into NoticeHost
	useEffect(() => {
		const liveIds = new Set(runs.map((run) => run.occurrenceId));
		for (const id of [...activeNoticeIdsRef.current]) {
			// Keep banners that are mid-action (skip/run) alive until the handler
			// settles them via morphNotice/dismissNotice; otherwise a 2s poll
			// filtering out handledRef ids dismisses the banner early and morphNotice
			// falls back to pushing a second toast below the collapsing banner.
			if (!liveIds.has(id) && !handledRef.current.has(id)) {
				activeNoticeIdsRef.current.delete(id);
				dismissNotice(noticeIdFor(id));
			}
		}
		for (const run of runs) {
			const deadlineMs = Date.parse(run.deadline);
			const secondsLeft = Math.max(0, Math.ceil((deadlineMs - Date.now()) / 1000));
			if (secondsLeft <= 0 && !handledRef.current.has(run.occurrenceId)) continue;
			const followUpCount = run.followUpCount ?? 0;
			activeNoticeIdsRef.current.add(run.occurrenceId);
			upsertNotice(noticeIdFor(run.occurrenceId), {
				kind: "banner",
				tone: "accent",
				title: followUpCount > 0
					? t("jobs.pending.repeatTitle", "再次提醒：「{{name}}」待开始（第 {{count}} 次）", {
						name: run.jobName,
						count: followUpCount,
					})
					: t("jobs.pending.title", "定时任务「{{name}}」已到时间", { name: run.jobName }),
				description: t("jobs.pending.countdown", "{{seconds}} 秒后收起提醒", { seconds: secondsLeft }),
				meta: run.isFinalReminder
					? t("jobs.pending.syncMetaFinal", "本次为最后一次提醒，未处理将记为未完成")
					: t("jobs.pending.syncMeta", "未处理将每 15 分钟再提醒"),
				deadlineMs,
				duration: REMINDER_BANNER_DURATION_MS,
				pauseOnHover: false,
				dismissible: false,
				action: {
					label: t("jobs.pending.runNow"),
					variant: "primary",
					disabled: Boolean(busyId),
					dismissOnClick: false,
					onClick: () => void handleRun(run),
				},
				secondaryAction: {
					label: t("jobs.pending.skip"),
					variant: "ghost",
					disabled: Boolean(busyId),
					dismissOnClick: false,
					onClick: () => void handleSkip(run),
				},
			});
		}
	}, [busyId, handleRun, handleSkip, runs, t, tick]);

	// Dismiss any leftover scheduled banners on unmount
	useEffect(() => () => {
		for (const id of activeNoticeIdsRef.current) {
			dismissNotice(noticeIdFor(id));
		}
		activeNoticeIdsRef.current.clear();
	}, []);

	return null;
}
