import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getPendingRuns, skipOccurrence, type PendingRun } from "../../api/checkins.js";
import { dismissInAppReminder, listInAppReminders } from "../../api/jobs.js";
import { ApiError } from "../../api/client.js";
import { useAppStore } from "../../stores/app-store.js";
import { useChatStore } from "../../stores/chat-store.js";
import { useSessionsStore } from "../../stores/sessions-store.js";
import type { InAppReminder } from "../../types/jobs.js";
import { findJobById, runJobInConversation } from "../jobs/runJobInConversation.js";
import { dismissNotice, morphNotice, upsertNotice } from "../ui/index.js";

const REMINDER_BANNER_DURATION_MS = 60_000;
const inAppReminderRefreshListeners = new Set<() => void>();

/** Immediately re-sync persistent in-app reminders (e.g. after a manual trigger). */
export function refreshInAppReminders(): void {
	for (const listener of inAppReminderRefreshListeners) listener();
}

function noticeIdFor(occurrenceId: string): string {
	return `scheduled:${occurrenceId}`;
}

function inAppReminderNoticeId(reminderId: string): string {
	return `in-app-reminder:${reminderId}`;
}

function formatReminderTimestamp(iso: string): string {
	const parsed = Date.parse(iso);
	if (!Number.isFinite(parsed)) return "";
	const date = new Date(parsed);
	const month = date.getMonth() + 1;
	const day = date.getDate();
	const hours = String(date.getHours()).padStart(2, "0");
	const minutes = String(date.getMinutes()).padStart(2, "0");
	return `${month}月${day}日 ${hours}:${minutes}`;
}

function pendingRunsEqual(a: readonly PendingRun[], b: readonly PendingRun[]): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i += 1) {
		const x = a[i];
		const y = b[i];
		if (
			x.occurrenceId !== y.occurrenceId
			|| x.jobId !== y.jobId
			|| x.jobName !== y.jobName
			|| x.deadline !== y.deadline
			|| (x.followUpCount ?? 0) !== (y.followUpCount ?? 0)
			|| Boolean(x.isFinalReminder) !== Boolean(y.isFinalReminder)
		) {
			return false;
		}
	}
	return true;
}

function inAppRemindersEqual(a: readonly InAppReminder[], b: readonly InAppReminder[]): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i += 1) {
		const x = a[i];
		const y = b[i];
		if (
			x.id !== y.id
			|| x.jobName !== y.jobName
			|| x.body !== y.body
			|| x.taskType !== y.taskType
			|| x.createdAt !== y.createdAt
		) {
			return false;
		}
	}
	return true;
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
	const [inAppReminders, setInAppReminders] = useState<InAppReminder[]>([]);
	const [busyId, setBusyId] = useState<string | null>(null);
	const busyRef = useRef<string | null>(null);
	const runsRef = useRef<PendingRun[]>([]);
	const handledRef = useRef<Set<string>>(new Set());
	const activeNoticeIdsRef = useRef<Set<string>>(new Set());
	const dismissedInAppIdsRef = useRef<Set<string>>(new Set());
	const activeInAppNoticeIdsRef = useRef<Set<string>>(new Set());
	const [tick, setTick] = useState(0);
	runsRef.current = runs;
	busyRef.current = busyId;

	const handleDismissInAppReminder = useCallback(async (reminderId: string): Promise<void> => {
		dismissedInAppIdsRef.current.add(reminderId);
		activeInAppNoticeIdsRef.current.delete(reminderId);
		setInAppReminders((prev) => prev.filter((item) => item.id !== reminderId));
		try {
			await dismissInAppReminder(reminderId);
		} catch {
			// If the server request failed, keep it dismissed locally until the next
			// refresh unless the server still reports it; clear suppression so a retry
			// can resurface it if persistence failed.
			dismissedInAppIdsRef.current.delete(reminderId);
		}
	}, []);

	const handleRun = useCallback(async (run: PendingRun): Promise<void> => {
		if (busyRef.current) return;
		handledRef.current.add(run.occurrenceId);
		setBusyId(run.occurrenceId);
		try {
			const chat = useChatStore.getState();
			if (chat.isSending) chat.cancel();
			if (chat.jobStreaming) chat.cancelJobStream();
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
				void useSessionsStore.getState().refresh();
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
		let pollInFlight = false;
		const pollReminders = async (): Promise<void> => {
			try {
				const list = await listInAppReminders();
				if (disposed || !Array.isArray(list)) return;
				const filtered = list.filter((item) => !dismissedInAppIdsRef.current.has(item.id));
				setInAppReminders((prev) => (inAppRemindersEqual(prev, filtered) ? prev : filtered));
			} catch {
				// transient — retry on the next tick
			}
		};
		const poll = async (force = false): Promise<void> => {
			if (pollInFlight) return;
			if (!force && typeof document !== "undefined" && document.hidden) return;
			pollInFlight = true;
			try {
				const pendingTask = (async () => {
					try {
						// Read `Date.now()` after the async fetch resolves so an in-flight
						// poll can never resurrect a reminder whose deadline just passed.
						const fetched = await getPendingRuns();
						if (disposed) return;
						const now = Date.now();
						// Filter out expired deadlines instead of adding them to handledRef so
						// subsequent repeat reminders for the same occurrenceId can reappear.
						const next = fetched.filter(
							(run) => !handledRef.current.has(run.occurrenceId) && Date.parse(run.deadline) > now,
						);
						const nextIds = new Set(next.map((run) => run.occurrenceId));
						const vanished = runsRef.current.some((run) => !nextIds.has(run.occurrenceId) && !handledRef.current.has(run.occurrenceId));
						if (vanished) void useSessionsStore.getState().refresh();
						setRuns((prev) => (pendingRunsEqual(prev, next) ? prev : next));
					} catch {
						// transient — retry on the next tick
					}
				})();
				await Promise.all([pendingTask, pollReminders()]);
			} finally {
				pollInFlight = false;
			}
		};
		const refreshListener = () => { void pollReminders(); };
		const onVisibilityChange = () => {
			if (typeof document !== "undefined" && !document.hidden) {
				void poll(true);
			}
		};
		inAppReminderRefreshListeners.add(refreshListener);
		if (typeof document !== "undefined") {
			document.addEventListener("visibilitychange", onVisibilityChange);
		}
		void poll(true);
		const pollTimer = setInterval(() => { void poll(false); }, 2_000);
		return () => {
			disposed = true;
			inAppReminderRefreshListeners.delete(refreshListener);
			if (typeof document !== "undefined") {
				document.removeEventListener("visibilitychange", onVisibilityChange);
			}
			clearInterval(pollTimer);
		};
	}, []);

	// Only run the 500ms countdown ticker while at least one pending reminder is active.
	const hasActiveRuns = runs.length > 0;
	useEffect(() => {
		if (!hasActiveRuns) return;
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
		return () => clearInterval(tickTimer);
	}, [hasActiveRuns]);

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
					? t("jobs.pending.repeatTitle", "{{name}} · 第 {{count}} 次重复提醒", {
						name: run.jobName,
						count: followUpCount,
					})
					: t("jobs.pending.title", "{{name}}", { name: run.jobName }),
				description: t("jobs.pending.countdown", "{{seconds}} 秒后收起", { seconds: secondsLeft }),
				meta: run.isFinalReminder
					? t("jobs.pending.syncMetaFinal", "最后一次提醒，未处理将记为未完成")
					: t("jobs.pending.syncMeta", "如未处理，15 分钟后再次提醒"),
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

	// Sync persistent in-app reminders (`check_in_reminder` / `push_reminder`)
	// into NoticeHost. These stay visible until the user explicitly dismisses them.
	useEffect(() => {
		const liveIds = new Set(inAppReminders.map((item) => item.id));
		for (const id of [...activeInAppNoticeIdsRef.current]) {
			if (!liveIds.has(id)) {
				activeInAppNoticeIdsRef.current.delete(id);
				dismissNotice(inAppReminderNoticeId(id));
			}
		}
		for (const reminder of inAppReminders) {
			activeInAppNoticeIdsRef.current.add(reminder.id);
			const tag = reminder.taskType === "check_in_reminder"
				? t("jobs.inAppReminder.checkInTag", "打卡提醒")
				: t("jobs.inAppReminder.pushTag", "站内定时提醒");
			const timeLabel = formatReminderTimestamp(reminder.createdAt);
			upsertNotice(inAppReminderNoticeId(reminder.id), {
				kind: "banner",
				tone: "accent",
				title: reminder.jobName || tag,
				description: reminder.body,
				meta: timeLabel ? `${tag} · ${timeLabel}` : tag,
				duration: 0,
				pauseOnHover: false,
				dismissible: true,
				dismissOnEscape: false,
				onDismiss: () => {
					void handleDismissInAppReminder(reminder.id);
				},
				secondaryAction: {
					label: reminder.taskType === "check_in_reminder"
						? t("jobs.inAppReminder.viewCheckIn", "查看打卡")
						: t("jobs.inAppReminder.viewJobs", "查看任务"),
					variant: "ghost",
					dismissOnClick: false,
					onClick: () => useAppStore.getState().setPage("jobs"),
				},
				action: {
					label: t("jobs.inAppReminder.dismiss", "知道了"),
					variant: "primary",
					dismissOnClick: true,
					onClick: () => {
						void handleDismissInAppReminder(reminder.id);
					},
				},
			});
		}
	}, [handleDismissInAppReminder, inAppReminders, t]);

	// Dismiss any leftover scheduled banners on unmount
	useEffect(() => () => {
		for (const id of activeNoticeIdsRef.current) {
			dismissNotice(noticeIdFor(id));
		}
		activeNoticeIdsRef.current.clear();
		for (const id of activeInAppNoticeIdsRef.current) {
			dismissNotice(inAppReminderNoticeId(id));
		}
		activeInAppNoticeIdsRef.current.clear();
	}, []);

	return null;
}
