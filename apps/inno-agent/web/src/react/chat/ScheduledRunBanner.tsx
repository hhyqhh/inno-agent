import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { claimOccurrence, getPendingRuns, skipOccurrence, type PendingRun } from "../../api/checkins.js";
import { ApiError } from "../../api/client.js";
import { chatStore } from "../../stores/chat-store.js";
import { sessionsStore } from "../../stores/sessions-store.js";
import { findJobById, runJobInConversation } from "../jobs/runJobInConversation.js";
import { dismissNotice, morphNotice, upsertNotice } from "../ui/index.js";

/** Claim the slot slightly before the deadline so the client wins the race
 *  against the server-side headless auto-execution. */
const TAKEOVER_LEAD_MS = 1_200;

function noticeIdFor(occurrenceId: string): string {
	return `scheduled:${occurrenceId}`;
}

/**
 * Headless controller that syncs fired interactive scheduled slots into the
 * unified top-center `NoticeHost` as countdown Action Banners.
 *
 * Uses Plan A in-place morph on 立即执行 / 跳过 so the banner transitions
 * smoothly into a compact receipt toast without jump or ghost gap.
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

	const takeOver = useCallback(async (run: PendingRun): Promise<void> => {
		setBusyId(run.occurrenceId);
		try {
			await claimOccurrence(run.occurrenceId);
			const job = await findJobById(run.jobId);
			if (!job) {
				activeNoticeIdsRef.current.delete(run.occurrenceId);
				dismissNotice(noticeIdFor(run.occurrenceId));
				void sessionsStore.refresh();
				return;
			}
			activeNoticeIdsRef.current.delete(run.occurrenceId);
			morphNotice(noticeIdFor(run.occurrenceId), {
				tone: "accent",
				title: t("jobs.pending.autoStartedReceipt", "倒计时结束，已自动开始执行「{{name}}」", { name: run.jobName }),
				duration: 2400,
			});
			setRuns((prev) => prev.filter((candidate) => candidate.occurrenceId !== run.occurrenceId));
			await runJobInConversation(job, t, run.occurrenceId);
		} catch {
			// Server already started it (or the slot settled) — just resync.
			activeNoticeIdsRef.current.delete(run.occurrenceId);
			dismissNotice(noticeIdFor(run.occurrenceId));
			setRuns((prev) => prev.filter((candidate) => candidate.occurrenceId !== run.occurrenceId));
			void sessionsStore.refresh();
		} finally {
			setBusyId(null);
		}
	}, [t]);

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
				const next = (await getPendingRuns()).filter((run) => !handledRef.current.has(run.occurrenceId));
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
			setTick((value) => value + 1);
			for (const run of runsRef.current) {
				if (handledRef.current.has(run.occurrenceId)) continue;
				if (Date.parse(run.deadline) - Date.now() > TAKEOVER_LEAD_MS) continue;
				if (chatStore.isSending || chatStore.jobStreaming || busyRef.current) continue;
				handledRef.current.add(run.occurrenceId);
				void takeOver(run);
			}
		}, 500);
		return () => {
			disposed = true;
			clearInterval(pollTimer);
			clearInterval(tickTimer);
		};
	}, [takeOver]);

	// Sync active pending runs into NoticeHost
	useEffect(() => {
		const liveIds = new Set(runs.map((run) => run.occurrenceId));
		for (const id of [...activeNoticeIdsRef.current]) {
			// Keep banners that are mid-action (skip/run/takeover) alive until the
			// handler settles them via morphNotice/dismissNotice; otherwise a 2s poll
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
			activeNoticeIdsRef.current.add(run.occurrenceId);
			upsertNotice(noticeIdFor(run.occurrenceId), {
				kind: "banner",
				tone: "accent",
				title: t("jobs.pending.title", { name: run.jobName }),
				description: secondsLeft > 0
					? t("jobs.pending.countdown", { seconds: secondsLeft })
					: t("jobs.pending.starting"),
				meta: t("jobs.pending.syncMeta", "服务端同步倒计时"),
				deadlineMs,
				duration: 15_000,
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
