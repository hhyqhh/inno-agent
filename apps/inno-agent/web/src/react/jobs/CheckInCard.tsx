import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, ChevronRight, Flame } from "lucide-react";
import { getCheckInHistory, getCheckInStatus, skipOccurrence } from "../../api/checkins.js";
import type { CheckInHistoryDay, CheckInOccurrence, CheckInStatus } from "../../../../src/shared/checkin-contract.js";
import type { JobRunRecord, ScheduledJob } from "../../types/jobs.js";
import { useJobsStore } from "../../stores/jobs-store.js";
import { findJobById, runJobInConversation } from "./runJobInConversation.js";
import { Button, CheckInHeroSkeleton, PAGE_BANNER, PAGE_BANNER_WASH, pushNotice, Tooltip } from "../ui/index.js";
import { CheckInCalendarDialog, CheckInDayDialog } from "./CheckInDialogs.js";
import {
	buildCheckInHistoryMap,
	getBrowserTimezone,
	JOB_HERO_ART,
	localTodayKey,
	shiftDateKey,
} from "./job-meta.js";

export interface CheckInCardProps {
	onStatusChange?: (status: CheckInStatus) => void;
	refreshSignal?: number;
	jobs?: readonly ScheduledJob[];
	runs?: readonly JobRunRecord[];
	onOpenRun?: (run: JobRunRecord) => void;
}

type CheckInModalState =
	| null
	| { kind: "calendar" }
	| { kind: "day"; date: string };

const SKELETON_DELAY_MS = 150;

// Module-level SWR cache so revisiting the Jobs page renders the last known
// progress and streak counts immediately instead of flashing a skeleton / 0 days.
let cachedStatus: CheckInStatus | null = null;
let cachedHistory: CheckInHistoryDay[] = [];

/** Test helper to clear the module-level check-in card cache. */
export function resetCheckInCardCache(): void {
	cachedStatus = null;
	cachedHistory = [];
}

export function CheckInCard({
	onStatusChange,
	refreshSignal,
	jobs = [],
	runs = [],
	onOpenRun,
}: CheckInCardProps) {
	const { t } = useTranslation();
	const [status, setStatus] = useState<CheckInStatus | null>(() => cachedStatus);
	const [history, setHistory] = useState<CheckInHistoryDay[]>(() => cachedHistory);
	const [isLoading, setIsLoading] = useState(() => cachedStatus === null);
	const [showSkeleton, setShowSkeleton] = useState(false);
	const [selectedDate, setSelectedDate] = useState<string>(() => cachedStatus?.today ?? localTodayKey(getBrowserTimezone()));
	const [modal, setModal] = useState<CheckInModalState>(null);
	const [runningOccurrenceId, setRunningOccurrenceId] = useState<string | null>(null);
	const [skippingOccurrenceId, setSkippingOccurrenceId] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const lastDayStatus = useRef<CheckInStatus["dayStatus"] | null>(cachedStatus?.dayStatus ?? null);
	const lastTodayRef = useRef<string>(cachedStatus?.today ?? localTodayKey(getBrowserTimezone()));
	const lastStatusSigRef = useRef<string>(cachedStatus ? JSON.stringify(cachedStatus) : "");
	const lastHistorySigRef = useRef<string>(cachedHistory ? JSON.stringify(cachedHistory) : "");

	const applyStatus = useCallback((next: CheckInStatus): void => {
		const sig = JSON.stringify(next);
		if (sig === lastStatusSigRef.current && cachedStatus) return;
		lastStatusSigRef.current = sig;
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
			const nextHistorySig = JSON.stringify(nextHistory);
			if (nextHistorySig !== lastHistorySigRef.current) {
				lastHistorySigRef.current = nextHistorySig;
				cachedHistory = nextHistory;
				setHistory(nextHistory);
			}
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
		const timer = setInterval(() => {
			if (typeof document !== "undefined" && document.hidden) return;
			void refresh();
		}, 15_000);
		const unsubscribe = useJobsStore.subscribe((state, prevState) => {
			if (state.isLoading || state.jobs === prevState.jobs) return;
			void refresh();
		});
		return () => {
			clearInterval(timer);
			unsubscribe();
		};
	}, [refresh, refreshSignal]);

	const timezone = status?.timezone ?? getBrowserTimezone();
	const today = status?.today ?? localTodayKey(timezone);

	const historyByDate = useMemo(
		() => buildCheckInHistoryMap(history, status),
		[history, status],
	);

	const weekDays = useMemo(() => {
		return Array.from({ length: 7 }, (_, idx) => {
			const offset = idx - 6;
			const dateKey = shiftDateKey(today, offset);
			const [y, m, d] = dateKey.split("-").map(Number);
			const dow = new Date(Date.UTC(y, (m || 1) - 1, d || 1)).getUTCDay();
			const day = historyByDate.get(dateKey);
			const completedCount = day?.completedCount ?? 0;
			const totalCount = day?.totalCount ?? 0;
			const checkedIn = Boolean(day?.checkedIn);
			const isToday = offset === 0;
			return {
				dateKey,
				month: m,
				dayNum: d,
				dow,
				completedCount,
				totalCount,
				checkedIn,
				isToday,
			};
		});
	}, [historyByDate, today]);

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
			setModal(null);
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

	if (isLoading && !status) {
		return <CheckInHeroSkeleton shimmer={showSkeleton} />;
	}

	const requiredCount = status?.requiredCount ?? 0;
	const completedCount = status?.completedCount ?? 0;
	const todayCheckedIn = Boolean(status?.todayCheckedIn);
	const streak = status?.currentStreak;
	const totalSegments = requiredCount > 0 && requiredCount <= 10 ? requiredCount : 0;
	const progressRatio = requiredCount > 0 ? Math.min(100, Math.round((completedCount / requiredCount) * 100)) : 0;

	return (
		<>
			<section
				aria-live="polite"
				className={`${PAGE_BANNER.checkIn} ${PAGE_BANNER_WASH}`}
			>
				{/* Subtle dot-grid accent on the left matching the prototype surface rhythm */}
				<div
					aria-hidden="true"
					className="pointer-events-none absolute inset-y-0 left-0 -z-10 w-[40%] bg-[radial-gradient(color-mix(in_srgb,var(--inno-accent)_22%,transparent)_0.8px,transparent_1px)] [background-size:12px_12px] [mask-image:linear-gradient(90deg,black,transparent_85%)]"
				/>

				<Button
					variant="ghost"
					size="sm"
					aria-label={t("jobs.checkIn.openCalendar", "查看打卡记录")}
					title={t("jobs.checkIn.openCalendar", "查看打卡记录")}
					tooltipTier="action"
					onClick={() => setModal({ kind: "calendar" })}
					className="group/art hidden h-[140px] w-[22%] max-w-[214px] shrink-0 items-center justify-center rounded-xl border-0 p-0 pl-2 enabled:hover:bg-transparent @[760px]/jobs:flex"
				>
					<img
						src={JOB_HERO_ART}
						alt=""
						aria-hidden="true"
						draggable={false}
						className="h-full w-full select-none object-contain transition-transform duration-[var(--inno-dur-modal)] ease-inno-out [html[data-effective-motion=full]_&]:group-hover/art:-translate-y-1 [html[data-effective-motion=full]_&]:group-hover/art:rotate-2 [html[data-effective-motion=full]_&]:group-focus-visible/art:-translate-y-1 [html[data-effective-motion=full]_&]:group-focus-visible/art:rotate-2 [html[data-effective-motion=full]_&]:group-active/art:scale-[0.97] dark:brightness-95 dark:saturate-95"
					/>
				</Button>

				{/* Today's progress */}
				<div className="min-w-0 flex-1 @[620px]/jobs:w-[34%] @[620px]/jobs:flex-none @[620px]/jobs:pr-5 @[760px]/jobs:pl-1">
					<div className="flex flex-wrap items-center gap-2">
						<h2 className="text-lg font-semibold leading-snug text-[var(--inno-text)]">
							{t("jobs.checkIn.title", "今日打卡")}
						</h2>
						<span className="inline-flex items-center gap-1 rounded-full bg-[var(--inno-warning-bg)] px-2 py-0.5 text-xs font-medium text-[var(--inno-warning)]">
							<Flame size={13} aria-hidden="true" />
							<span>
								{t("jobs.checkIn.streakBadge", "连续 {{days}} 天", { days: streak ?? "—" })}
							</span>
						</span>
					</div>

					<Button
						variant="ghost"
						size="sm"
						onClick={() => {
							setSelectedDate(today);
							setModal({ kind: "day", date: today });
						}}
						className="-ml-1.5 mt-2.5 h-auto items-baseline justify-start gap-1.5 rounded-lg px-1.5 py-1 text-left enabled:hover:bg-[color-mix(in_srgb,var(--inno-surface)_55%,transparent)]"
					>
						{requiredCount > 0 ? (
							<>
								<strong className="text-2xl font-semibold leading-none tabular-nums text-[var(--inno-accent)]">
									{completedCount}
								</strong>
								<span className="text-base font-medium tabular-nums text-[var(--inno-text-subtle)]">
									/ {requiredCount}
								</span>
								<span className={`ml-0.5 text-xs font-medium ${todayCheckedIn ? "text-[var(--inno-success)]" : "text-[var(--inno-text-muted)]"}`}>
									{todayCheckedIn
										? t("jobs.checkIn.allDone", "已全部完成")
										: t("jobs.checkIn.itemsDone", "项已完成")}
								</span>
							</>
						) : (
							<span className="text-sm font-medium text-[var(--inno-text-muted)]">
								{t("jobs.checkIn.noTasks", "今日暂无必做学习任务")}
							</span>
						)}
						<ChevronRight size={14} aria-hidden="true" className="self-center text-[var(--inno-text-subtle)]" />
					</Button>

					<div className="mt-3 flex gap-1.5" aria-hidden="true">
						{totalSegments > 0 ? (
							Array.from({ length: totalSegments }, (_, idx) => (
								<span
									key={idx}
									className={`h-1.5 flex-1 rounded-full transition-colors duration-[var(--inno-dur-ui)] ${
										idx < completedCount
											? "bg-[var(--inno-accent)]"
											: "bg-[color-mix(in_srgb,var(--inno-accent)_18%,var(--inno-surface-muted))]"
									}`}
								/>
							))
						) : (
							<span className="h-1.5 w-full overflow-hidden rounded-full bg-[color-mix(in_srgb,var(--inno-accent)_18%,var(--inno-surface-muted))]">
								<span
									className="block h-full rounded-full bg-[var(--inno-accent)] transition-[width] duration-[var(--inno-dur-modal)]"
									style={{ width: `${progressRatio}%` }}
								/>
							</span>
						)}
					</div>
				</div>

				{/* Last 7 days strip */}
				<div className="mt-4 w-full border-t border-[color-mix(in_srgb,var(--inno-accent)_16%,var(--inno-border))] pt-3.5 @[620px]/jobs:mt-0 @[620px]/jobs:ml-auto @[620px]/jobs:w-[58%] @[620px]/jobs:border-t-0 @[620px]/jobs:border-l @[620px]/jobs:pt-0 @[620px]/jobs:pl-6 @[760px]/jobs:w-[44%]">
					<div className="mb-3 flex items-center justify-between gap-2">
						<span className="text-sm font-semibold text-[var(--inno-text)]">
							{t("jobs.checkIn.last7Days", "近 7 天")}
						</span>
						<Button
							variant="ghost"
							size="xs"
							shape="pill"
							onClick={() => setModal({ kind: "calendar" })}
							className="gap-0.5 px-2 text-xs text-[var(--inno-text-muted)] enabled:hover:bg-[color-mix(in_srgb,var(--inno-surface)_65%,transparent)] enabled:hover:text-[var(--inno-accent)]"
						>
							<span>{t("jobs.checkIn.calendarTitle", "打卡日历")}</span>
							<ChevronRight size={13} aria-hidden="true" />
						</Button>
					</div>

					<div className="grid grid-cols-7 gap-1">
						{weekDays.map((day) => {
							const weekdayLabel = day.isToday
								? t("jobs.relativeDay.today", "今天")
								: t(`jobs.weekdays.${day.dow}`);
							const dateCaption = day.dayNum === 1 ? `${day.month}/${day.dayNum}` : String(day.dayNum);
							const tipDesc = day.checkedIn
								? t("jobs.checkIn.tooltipCheckedIn", "已打卡 · 完成 {{done}}/{{total}} 项", {
									done: day.completedCount,
									total: day.totalCount,
								})
								: day.totalCount > 0
									? t("jobs.checkIn.tooltipProgress", "已完成 {{done}}/{{total}} 项", {
										done: day.completedCount,
										total: day.totalCount,
									})
									: t("jobs.checkIn.tooltipEmpty", "无必做任务");

							return (
								<Tooltip key={day.dateKey} label={day.dateKey} description={tipDesc} side="top">
									<Button
										variant="ghost"
										size="xs"
										aria-label={`${day.dateKey} ${weekdayLabel} ${tipDesc}`}
										onClick={() => {
											setSelectedDate(day.dateKey);
											setModal({ kind: "day", date: day.dateKey });
										}}
										className="group/day flex h-auto flex-col gap-1.5 rounded-xl px-1 py-1.5 enabled:hover:bg-[color-mix(in_srgb,var(--inno-surface)_60%,transparent)]"
									>
										<span className={`text-xs ${day.isToday ? "font-medium text-[var(--inno-accent)]" : "font-normal text-[var(--inno-text-subtle)]"}`}>
											{weekdayLabel}
										</span>
										<span
											className={`grid h-8 w-8 place-items-center rounded-full text-xs font-medium tabular-nums transition-transform duration-[var(--inno-dur-fast)] group-hover/day:-translate-y-0.5 ${
												day.checkedIn
													? "bg-[var(--inno-accent)] text-[var(--inno-primary-fg)] shadow-inno-soft"
													: day.isToday
														? "bg-[var(--inno-surface)] text-[var(--inno-accent)] ring-2 ring-[var(--inno-accent)]"
														: day.completedCount > 0
															? "bg-[var(--inno-accent-soft)] text-[var(--inno-accent)]"
															: "bg-[color-mix(in_srgb,var(--inno-surface)_76%,transparent)] text-[var(--inno-text-muted)]"
											}`}
										>
											{day.checkedIn ? (
												<Check size={16} strokeWidth={2.4} aria-hidden="true" />
											) : (
												<span className="h-1.5 w-1.5 rounded-full bg-current opacity-55" />
											)}
										</span>
										<span className={`text-inno-micro tabular-nums leading-none ${day.isToday ? "font-medium text-[var(--inno-accent)]" : "font-normal text-[var(--inno-text-subtle)]"}`}>
											{dateCaption}
										</span>
									</Button>
								</Tooltip>
							);
						})}
					</div>
				</div>
			</section>

			{error ? (
				<div className="mt-2 text-xs text-[var(--inno-danger)]">{error}</div>
			) : null}

			{modal?.kind === "calendar" ? (
				<CheckInCalendarDialog
					key="calendar"
					status={status}
					today={today}
					selectedDate={selectedDate}
					historyByDate={historyByDate}
					onSelectDate={(date) => {
						setSelectedDate(date);
						setModal({ kind: "day", date });
					}}
					onClose={() => setModal(null)}
				/>
			) : null}

			{modal?.kind === "day" ? (
				<CheckInDayDialog
					key={`day-${modal.date}`}
					date={modal.date}
					today={today}
					timezone={timezone}
					todayStatus={status}
					historyDay={historyByDate.get(modal.date)}
					jobs={jobs}
					runs={runs}
					runningOccurrenceId={runningOccurrenceId}
					skippingOccurrenceId={skippingOccurrenceId}
					onRunOccurrence={(occ) => void runOccurrence(occ)}
					onSkipOccurrence={(occ) => void handleSkipOccurrence(occ)}
					onOpenRun={(run) => {
						setModal(null);
						onOpenRun?.(run);
					}}
					onOpenCalendar={() => setModal({ kind: "calendar" })}
					onClose={() => setModal(null)}
				/>
			) : null}
		</>
	);
}
