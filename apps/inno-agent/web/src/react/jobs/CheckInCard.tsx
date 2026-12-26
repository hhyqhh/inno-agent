import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getCheckInHistory, getCheckInStatus, skipOccurrence } from "../../api/checkins.js";
import type { CheckInHistoryDay, CheckInOccurrence, CheckInStatus } from "../../../../src/shared/checkin-contract.js";
import { useJobsStore } from "../../stores/jobs-store.js";
import { findJobById, runJobInConversation } from "./runJobInConversation.js";
import { CheckInCardBodySkeleton, pushNotice, SegmentedControl } from "../ui/index.js";
import { CheckInHeatmap, type CheckInFilterMode, type CheckInRange } from "./CheckInHeatmap.js";
import { CheckInDayDetail } from "./CheckInDayDetail.js";

interface CheckInCardProps {
	onStatusChange?: (status: CheckInStatus) => void;
	refreshSignal?: number;
}

const RANGE_OPTIONS: Array<{ value: CheckInRange; labelKey: string; defaultLabel: string }> = [
	{ value: "7d", labelKey: "jobs.checkIn.range7d", defaultLabel: "7 天" },
	{ value: "30d", labelKey: "jobs.checkIn.range30d", defaultLabel: "1 个月" },
	{ value: "1y", labelKey: "jobs.checkIn.range1y", defaultLabel: "1 年" },
];

const MODE_OPTIONS: Array<{ value: CheckInFilterMode; labelKey: string; defaultLabel: string }> = [
	{ value: "all", labelKey: "jobs.checkIn.modeAll", defaultLabel: "全部" },
	{ value: "checkin", labelKey: "jobs.checkIn.modeCheckIn", defaultLabel: "仅打卡" },
];

const SKELETON_DELAY_MS = 150;

// Module-level SWR cache so revisiting the Jobs page renders the last known
// heatmap and streak counts immediately instead of flashing a skeleton / 0 days.
let cachedStatus: CheckInStatus | null = null;
let cachedHistory: CheckInHistoryDay[] = [];

/** Test helper to clear the module-level check-in card cache. */
export function resetCheckInCardCache(): void {
	cachedStatus = null;
	cachedHistory = [];
}

function localTodayKey(): string {
	const now = new Date();
	const y = now.getFullYear();
	const m = String(now.getMonth() + 1).padStart(2, "0");
	const d = String(now.getDate()).padStart(2, "0");
	return `${y}-${m}-${d}`;
}

export function CheckInCard({ onStatusChange, refreshSignal }: CheckInCardProps) {
	const { t } = useTranslation();
	const [status, setStatus] = useState<CheckInStatus | null>(() => cachedStatus);
	const [history, setHistory] = useState<CheckInHistoryDay[]>(() => cachedHistory);
	const [isLoading, setIsLoading] = useState(() => cachedStatus === null);
	const [showSkeleton, setShowSkeleton] = useState(false);
	const [range, setRange] = useState<CheckInRange>("1y");
	const [mode, setMode] = useState<CheckInFilterMode>("all");
	const [selectedDate, setSelectedDate] = useState<string>(() => cachedStatus?.today ?? localTodayKey());
	const [runningOccurrenceId, setRunningOccurrenceId] = useState<string | null>(null);
	const [skippingOccurrenceId, setSkippingOccurrenceId] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const lastDayStatus = useRef<CheckInStatus["dayStatus"] | null>(cachedStatus?.dayStatus ?? null);
	const lastTodayRef = useRef<string>(cachedStatus?.today ?? localTodayKey());

	const applyStatus = useCallback((next: CheckInStatus): void => {
		if (lastDayStatus.current !== null && lastDayStatus.current !== "completed" && next.dayStatus === "completed") {
			pushNotice({
				id: "checkin-auto-completed",
				tone: "success",
				title: t("jobs.checkIn.autoCompleted"),
				duration: 3800,
			});
		}
		cachedStatus = next;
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
				getCheckInHistory().catch(() => cachedHistory),
			]);
			applyStatus(nextStatus);
			cachedHistory = nextHistory;
			setHistory(nextHistory);
			setError(null);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setIsLoading(false);
		}
	}, [applyStatus]);

	useEffect(() => {
		if (cachedStatus) onStatusChange?.(cachedStatus);
	}, [onStatusChange]);

	useEffect(() => {
		if (!isLoading || status !== null) {
			setShowSkeleton(false);
			return;
		}
		const timer = setTimeout(() => setShowSkeleton(true), SKELETON_DELAY_MS);
		return () => clearTimeout(timer);
	}, [isLoading, status]);

	useEffect(() => {
		void refresh();
		const timer = setInterval(() => void refresh(), 15_000);
		const unsubscribe = useJobsStore.subscribe((state) => {
			// Skip the transient loading-start emission so a single jobsStore.load()
			// does not trigger two redundant check-in fetches.
			if (state.isLoading) return;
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
				title: t("jobs.checkIn.skippedNotice", "已跳过今日「{{name}}」", { name: occurrence.jobName }),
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
			? t("jobs.checkIn.todayCheckedIn", "今日已打卡（{{completed}}/{{required}}）", { completed: status.completedCount, required: status.requiredCount })
			: t("jobs.checkIn.todayProgress", "今日已完成 {{completed}}/{{required}} 项必做任务", { completed: status.completedCount, required: status.requiredCount });

	return (
		<section
			className="rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-5"
			aria-live="polite"
		>
			{/* 顶部单行：标题 + 今日状态 + 统计 + 时间范围与维度切换 */}
			<div className="mb-4 flex flex-wrap items-center justify-between gap-3">
				<div className="flex items-center gap-2.5">
					<h2 className="text-sm font-semibold text-[var(--inno-text)]">{t("jobs.checkIn.cardTitle", "学习打卡")}</h2>
					{headerStatusText ? (
						<span className={`text-xs ${status?.todayCheckedIn ? "text-[var(--inno-success)]" : "text-[var(--inno-text-subtle)]"}`}>
							{headerStatusText}
						</span>
					) : null}
				</div>

				<div className="flex flex-wrap items-center gap-3 text-xs text-[var(--inno-text-subtle)]">
					<span>
						{t("jobs.checkIn.currentStreakPrefix", "当前连续")} <strong className="font-semibold tabular-nums text-[var(--inno-text)]">{status?.currentStreak ?? "—"}</strong> {t("jobs.checkIn.daysUnit", "天")}
					</span>
					<span>
						{t("jobs.checkIn.totalCountPrefix", "累计")} <strong className="font-semibold tabular-nums text-[var(--inno-text)]">{status?.totalCount ?? "—"}</strong> {t("jobs.checkIn.daysUnit", "天")}
					</span>
					<span>
						{t("jobs.checkIn.longestStreakPrefix", "最长")} <strong className="font-semibold tabular-nums text-[var(--inno-text)]">{status?.longestStreak ?? "—"}</strong> {t("jobs.checkIn.daysUnit", "天")}
					</span>
					<span className="h-3 w-px bg-[var(--inno-border)]" />

					<SegmentedControl<CheckInRange>
						shape="pill"
						size="compact"
						ariaLabel={t("jobs.checkIn.rangeLabel", "时间范围")}
						value={range}
						onValueChange={setRange}
						items={RANGE_OPTIONS.map((opt) => ({ value: opt.value, label: t(opt.labelKey, opt.defaultLabel) }))}
					/>

					<SegmentedControl<CheckInFilterMode>
						shape="pill"
						size="compact"
						ariaLabel={t("jobs.checkIn.modeLabel", "统计维度")}
						value={mode}
						onValueChange={setMode}
						items={MODE_OPTIONS.map((opt) => ({ value: opt.value, label: t(opt.labelKey, opt.defaultLabel) }))}
					/>
				</div>
			</div>

			{isLoading && !status ? (
				<CheckInCardBodySkeleton shimmer={showSkeleton} />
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
