import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getCheckInHistory, getCheckInStatus, skipOccurrence } from "../../api/checkins.js";
import type { CheckInHistoryDay, CheckInOccurrence, CheckInStatus } from "../../types/checkins.js";
import { jobsStore } from "../../stores/jobs-store.js";
import { findJobById, runJobInConversation } from "./runJobInConversation.js";
import { Spinner } from "../ui/Spinner.js";
import { pushNotice } from "../ui/index.js";
import { CheckInHeatmap, type CheckInFilterMode, type CheckInRange } from "./CheckInHeatmap.js";
import { CheckInDayDetail } from "./CheckInDayDetail.js";

interface CheckInCardProps {
	onStatusChange?: (status: CheckInStatus) => void;
	refreshSignal?: number;
}

const RANGE_OPTIONS: Array<{ value: CheckInRange; label: string }> = [
	{ value: "7d", label: "7天" },
	{ value: "30d", label: "1个月" },
	{ value: "1y", label: "1年" },
];

const MODE_OPTIONS: Array<{ value: CheckInFilterMode; label: string }> = [
	{ value: "all", label: "全部" },
	{ value: "checkin", label: "仅打卡" },
];

function localTodayKey(): string {
	const now = new Date();
	const y = now.getFullYear();
	const m = String(now.getMonth() + 1).padStart(2, "0");
	const d = String(now.getDate()).padStart(2, "0");
	return `${y}-${m}-${d}`;
}

export function CheckInCard({ onStatusChange, refreshSignal }: CheckInCardProps) {
	const { t } = useTranslation();
	const [status, setStatus] = useState<CheckInStatus | null>(null);
	const [history, setHistory] = useState<CheckInHistoryDay[]>([]);
	const [isLoading, setIsLoading] = useState(true);
	const [range, setRange] = useState<CheckInRange>("1y");
	const [mode, setMode] = useState<CheckInFilterMode>("all");
	const [selectedDate, setSelectedDate] = useState<string>(localTodayKey);
	const [runningOccurrenceId, setRunningOccurrenceId] = useState<string | null>(null);
	const [skippingOccurrenceId, setSkippingOccurrenceId] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const lastDayStatus = useRef<CheckInStatus["dayStatus"] | null>(null);
	const lastTodayRef = useRef<string>(localTodayKey());

	const applyStatus = useCallback((next: CheckInStatus): void => {
		if (lastDayStatus.current !== null && lastDayStatus.current !== "completed" && next.dayStatus === "completed") {
			pushNotice({
				id: "checkin-auto-completed",
				tone: "success",
				title: t("jobs.checkIn.autoCompleted"),
				duration: 3800,
			});
		}
		lastDayStatus.current = next.dayStatus;
		const prevToday = lastTodayRef.current;
		lastTodayRef.current = next.today;
		onStatusChange?.(next);
		setStatus(next);
		setSelectedDate((prev) => (!prev || prev === prevToday ? next.today : prev));
	}, [onStatusChange, t]);

	const refresh = useCallback(async (): Promise<void> => {
		try {
			const [nextStatus, nextHistory] = await Promise.all([
				getCheckInStatus(),
				getCheckInHistory().catch(() => [] as CheckInHistoryDay[]),
			]);
			applyStatus(nextStatus);
			setHistory(nextHistory);
			setError(null);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setIsLoading(false);
		}
	}, [applyStatus]);

	useEffect(() => {
		void refresh();
		const timer = setInterval(() => void refresh(), 15_000);
		const unsubscribe = jobsStore.on("change", () => {
			// Skip the transient loading-start emission so a single jobsStore.load()
			// does not trigger two redundant check-in fetches.
			if (jobsStore.isLoading) return;
			void refresh();
		});
		return () => {
			clearInterval(timer);
			unsubscribe();
		};
	}, [refresh, refreshSignal]);

	const today = status?.today ?? localTodayKey();
	const timezone = status?.timezone ?? "Asia/Shanghai";

	const historyByDate = useMemo(() => {
		const map = new Map<string, CheckInHistoryDay>();
		for (const day of history) {
			map.set(day.date, day);
		}
		if (status) {
			const occurrences = status.jobs.flatMap((job) => job.occurrences);
			map.set(status.today, {
				date: status.today,
				checkedIn: status.todayCheckedIn,
				checkedInAt: status.checkedInAt,
				completedCount: status.completedCount,
				totalCount: status.requiredCount,
				items: occurrences.map((occ) => ({
					occurrenceId: occ.occurrenceId,
					jobId: occ.jobId,
					jobName: occ.jobName,
					scheduledAt: occ.scheduledAt,
					status: occ.status,
					error: occ.error,
				})),
			});
		}
		return map;
	}, [history, status]);

	async function runOccurrence(occurrence: CheckInOccurrence): Promise<void> {
		if (runningOccurrenceId) return;
		setRunningOccurrenceId(occurrence.occurrenceId);
		setError(null);
		try {
			const job = await findJobById(occurrence.jobId);
			if (!job) {
				setError(t("jobs.errors.jobNotFound"));
				return;
			}
			await runJobInConversation(job, t, occurrence.occurrenceId);
			await refresh();
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
			await refresh();
		} finally {
			setRunningOccurrenceId(null);
		}
	}

	async function handleSkipOccurrence(occurrence: CheckInOccurrence): Promise<void> {
		if (runningOccurrenceId || skippingOccurrenceId) return;
		setSkippingOccurrenceId(occurrence.occurrenceId);
		setError(null);
		try {
			await skipOccurrence(occurrence.occurrenceId, { manual: true });
			pushNotice({
				id: `checkin-skipped:${occurrence.occurrenceId}`,
				tone: "neutral",
				title: `已跳过今日「${occurrence.jobName}」`,
				duration: 2400,
			});
			await refresh();
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
			await refresh();
		} finally {
			setSkippingOccurrenceId(null);
		}
	}

	const headerStatusText = !status || status.dayStatus === "no_tasks"
		? ""
		: status.todayCheckedIn
			? `今日已打卡（${status.completedCount}/${status.requiredCount}）`
			: `今日已完成 ${status.completedCount}/${status.requiredCount} 项必做任务`;

	return (
		<section
			className="rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-5"
			aria-live="polite"
		>
			{/* 顶部单行：标题 + 今日状态 + 统计 + 时间范围与维度切换 */}
			<div className="mb-4 flex flex-wrap items-center justify-between gap-3">
				<div className="flex items-center gap-2.5">
					<h2 className="text-sm font-semibold text-[var(--inno-text)]">学习打卡</h2>
					{headerStatusText ? (
						<span className={`text-xs ${status?.todayCheckedIn ? "text-[var(--inno-success)]" : "text-[var(--inno-text-subtle)]"}`}>
							{headerStatusText}
						</span>
					) : null}
				</div>

				<div className="flex flex-wrap items-center gap-3 text-xs text-[var(--inno-text-subtle)]">
					<span>
						当前连续 <strong className="font-semibold tabular-nums text-[var(--inno-text)]">{status?.currentStreak ?? 0}</strong> 天
					</span>
					<span>
						累计 <strong className="font-semibold tabular-nums text-[var(--inno-text)]">{status?.totalCount ?? 0}</strong> 天
					</span>
					<span>
						最长 <strong className="font-semibold tabular-nums text-[var(--inno-text)]">{status?.longestStreak ?? 0}</strong> 天
					</span>
					<span className="h-3 w-px bg-[var(--inno-border)]" />

					{/* 时间范围：7天 / 1个月 / 1年 */}
					<div className="flex items-center gap-0.5 rounded-full bg-[var(--inno-surface-muted)] p-0.5">
						{RANGE_OPTIONS.map((opt) => {
							const active = range === opt.value;
							return (
								<button
									key={opt.value}
									type="button"
									onClick={() => setRange(opt.value)}
									className={`cursor-pointer rounded-full px-2.5 py-0.5 transition-colors ${
										active
											? "bg-[var(--inno-surface)] font-medium text-[var(--inno-text)]"
											: "text-[var(--inno-text-subtle)] hover:text-[var(--inno-text)]"
									}`}
								>
									{opt.label}
								</button>
							);
						})}
					</div>

					{/* 维度切换：全部 / 仅打卡 */}
					<div className="flex items-center gap-1">
						{MODE_OPTIONS.map((opt) => {
							const active = mode === opt.value;
							return (
								<button
									key={opt.value}
									type="button"
									onClick={() => setMode(opt.value)}
									className={`cursor-pointer rounded-full px-2 py-0.5 transition-colors ${
										active
											? "bg-[var(--inno-surface-muted)] font-medium text-[var(--inno-text)]"
											: "text-[var(--inno-text-subtle)] hover:text-[var(--inno-text)]"
									}`}
								>
									{opt.label}
								</button>
							);
						})}
					</div>
				</div>
			</div>

			{isLoading && !status ? (
				<div className="flex items-center py-6 text-xs text-[var(--inno-text-subtle)]">
					<Spinner size={14} className="mr-1.5" />
					{t("common.loading")}
				</div>
			) : (
				<>
					<CheckInHeatmap
						today={today}
						range={range}
						mode={mode}
						selectedDate={selectedDate}
						historyByDate={historyByDate}
						onSelectDate={setSelectedDate}
					/>

					<CheckInDayDetail
						selectedDate={selectedDate}
						today={today}
						timezone={timezone}
						todayStatus={status}
						historyDay={historyByDate.get(selectedDate)}
						runningOccurrenceId={runningOccurrenceId}
						skippingOccurrenceId={skippingOccurrenceId}
						onRunOccurrence={(occ) => void runOccurrence(occ)}
						onSkipOccurrence={(occ) => void handleSkipOccurrence(occ)}
					/>
				</>
			)}

			{error ? (
				<div className="mt-3 text-xs text-[var(--inno-danger)]">{error}</div>
			) : null}
		</section>
	);
}
