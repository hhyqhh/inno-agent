import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Calendar, Check, ChevronRight, Flame, X } from "lucide-react";
import type { CheckInHistoryDay, CheckInOccurrence, CheckInStatus } from "../../../../src/shared/checkin-contract.js";
import { requiresCheckIn, type JobRunRecord, type ScheduledJob, type TaskType } from "../../types/jobs.js";
import { Button, Dialog, filterPillClass, IconButton, SegmentedControl, Spinner } from "../ui/index.js";
import { CheckInHeatmap, type CheckInRange } from "./CheckInHeatmap.js";
import { CheckInProgressRing } from "./CheckInProgressRing.js";
import {
	findRunForOccurrence,
	formatMonthDay,
	formatShortTime,
	getJobStatusTone,
	JOB_TASK_TYPE_ICONS,
	weekdayOfDateKey,
} from "./job-meta.js";

const RANGE_OPTIONS: ReadonlyArray<{ value: CheckInRange; labelKey: string; defaultLabel: string }> = [
	{ value: "7d", labelKey: "jobs.checkIn.range7d", defaultLabel: "7 天" },
	{ value: "30d", labelKey: "jobs.checkIn.range30d", defaultLabel: "1 个月" },
	{ value: "1y", labelKey: "jobs.checkIn.range1y", defaultLabel: "1 年" },
];

export interface CheckInCalendarDialogProps {
	status: CheckInStatus | null;
	today: string;
	selectedDate: string;
	historyByDate: Map<string, CheckInHistoryDay>;
	onSelectDate: (date: string) => void;
	onClose: () => void;
}

export function CheckInCalendarDialog({
	status,
	today,
	selectedDate,
	historyByDate,
	onSelectDate,
	onClose,
}: CheckInCalendarDialogProps) {
	const { t } = useTranslation();
	const [range, setRange] = useState<CheckInRange>("1y");
	const [onlyCheckedIn, setOnlyCheckedIn] = useState(false);

	const currentStreak = status?.currentStreak ?? 0;
	const stats = [
		{
			key: "current",
			label: t("jobs.checkIn.currentStreak", "当前连续"),
			value: status?.currentStreak,
			icon: (
				<Flame
					size={14}
					aria-hidden="true"
					className={currentStreak > 0 ? "text-[var(--inno-warning)]" : "text-[var(--inno-text-subtle)]"}
				/>
			),
		},
		{ key: "longest", label: t("jobs.checkIn.longestStreak", "最长连续"), value: status?.longestStreak },
		{ key: "total", label: t("jobs.checkIn.total", "累计天数"), value: status?.totalCount },
	];

	return (
		<Dialog
			label={t("jobs.checkIn.calendarTitle", "打卡日历")}
			onClose={onClose}
			className="m-auto flex max-h-[min(88vh,100%)] w-[min(960px,calc(100vw-32px))] flex-col overflow-hidden rounded-2xl border border-[var(--inno-border)] bg-[var(--inno-background)] p-0 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)]"
		>
			<div className="flex min-h-0 flex-1 flex-col">
				<div className="flex shrink-0 items-center justify-between gap-3 px-6 pb-3 pt-5">
					<h2 className="text-lg font-semibold text-[var(--inno-text)]">
						{t("jobs.checkIn.calendarTitle", "打卡日历")}
					</h2>
					<IconButton
						size="xs"
						shape="pill"
						aria-label={t("common.close", "关闭")}
						title={t("common.close", "关闭")}
						onClick={onClose}
					>
						<X size={16} />
					</IconButton>
				</div>

				<div className="inno-stable-scroll min-h-0 flex-1 space-y-5 overflow-y-auto px-6 pb-6">
					<div className="flex items-center border-b border-[var(--inno-border)] pb-5 pt-1">
						{stats.map((item, idx) => (
							<div key={item.key} className="flex min-w-0 flex-1 items-center">
								{idx > 0 ? (
									<span aria-hidden="true" className="h-8 w-px shrink-0 bg-[var(--inno-border)]" />
								) : null}
								<div className="min-w-0 flex-1 px-4 text-center">
									<div className="inline-flex items-center justify-center gap-1 text-xs text-[var(--inno-text-subtle)]">
										{item.icon}
										<span>{item.label}</span>
									</div>
									<div className="mt-1 flex items-baseline justify-center gap-1 tabular-nums">
										<span className="text-2xl font-semibold leading-none text-[var(--inno-text)]">
											{item.value ?? "—"}
										</span>
										<span className="text-xs font-normal text-[var(--inno-text-subtle)]">
											{t("jobs.checkIn.daysUnit", "天")}
										</span>
									</div>
								</div>
							</div>
						))}
					</div>

					<div className="flex flex-wrap items-center justify-between gap-3">
						<SegmentedControl<CheckInRange>
							shape="pill"
							size="compact"
							ariaLabel={t("jobs.checkIn.rangeLabel", "时间范围")}
							value={range}
							onValueChange={setRange}
							items={RANGE_OPTIONS.map((opt) => ({ value: opt.value, label: t(opt.labelKey, opt.defaultLabel) }))}
						/>
						<Button
							variant="ghost"
							size="xs"
							shape="pill"
							aria-pressed={onlyCheckedIn}
							className={filterPillClass(onlyCheckedIn)}
							onClick={() => setOnlyCheckedIn((prev) => !prev)}
						>
							<Check size={13} aria-hidden="true" />
							<span>{t("jobs.checkIn.onlyCheckedIn", "仅看已打卡")}</span>
						</Button>
					</div>

					<CheckInHeatmap
						today={today}
						range={range}
						mode={onlyCheckedIn ? "checkin" : "all"}
						selectedDate={selectedDate}
						historyByDate={historyByDate}
						onSelectDate={onSelectDate}
					/>
				</div>
			</div>
		</Dialog>
	);
}

export interface CheckInDayDialogProps {
	date: string;
	today: string;
	timezone: string;
	todayStatus: CheckInStatus | null;
	historyDay?: CheckInHistoryDay;
	jobs: readonly ScheduledJob[];
	runs: readonly JobRunRecord[];
	runningOccurrenceId: string | null;
	skippingOccurrenceId: string | null;
	onRunOccurrence: (occurrence: CheckInOccurrence) => void;
	onSkipOccurrence: (occurrence: CheckInOccurrence) => void;
	onOpenRun: (run: JobRunRecord) => void;
	onOpenCalendar: () => void;
	onClose: () => void;
}

interface DaySlotRow {
	id: string;
	jobId: string;
	jobName: string;
	taskType: TaskType;
	scheduledAt: string;
	status: "pending" | "success" | "error" | "skipped";
	error?: string;
	isLearning: boolean;
	occurrence?: CheckInOccurrence;
	run?: JobRunRecord;
}

export function CheckInDayDialog({
	date,
	today,
	timezone,
	todayStatus,
	historyDay,
	jobs,
	runs,
	runningOccurrenceId,
	skippingOccurrenceId,
	onRunOccurrence,
	onSkipOccurrence,
	onOpenRun,
	onOpenCalendar,
	onClose,
}: CheckInDayDialogProps) {
	const { t, i18n } = useTranslation();
	const isZh = i18n.language.toLowerCase().startsWith("zh");
	const [onlyLearning, setOnlyLearning] = useState(false);

	const isToday = date === today;
	const jobById = new Map(jobs.map((job) => [job.id, job]));

	const rows: DaySlotRow[] = isToday && todayStatus
		? todayStatus.jobs
			.flatMap((job) => job.occurrences)
			.map((occ) => ({
				id: occ.occurrenceId,
				jobId: occ.jobId,
				jobName: occ.jobName,
				taskType: (jobById.get(occ.jobId)?.taskType ?? (occ.taskType as TaskType) ?? "custom_prompt"),
				scheduledAt: occ.scheduledAt,
				status: occ.status,
				error: occ.error,
				isLearning: true,
				occurrence: occ,
				run: findRunForOccurrence(runs, occ.occurrenceId, occ.jobId),
			}))
		: (historyDay?.items ?? []).map((item) => {
			const job = jobById.get(item.jobId);
			const taskType: TaskType = job?.taskType ?? "custom_prompt";
			return {
				id: item.occurrenceId,
				jobId: item.jobId,
				jobName: item.jobName,
				taskType,
				scheduledAt: item.scheduledAt,
				status: item.status,
				error: item.error,
				isLearning: job ? requiresCheckIn(job.taskType) : true,
				run: findRunForOccurrence(runs, item.occurrenceId, item.jobId),
			};
		});

	rows.sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt));
	const visibleRows = onlyLearning ? rows.filter((row) => row.isLearning) : rows;
	const completedCount = isToday && todayStatus ? todayStatus.completedCount : (historyDay?.completedCount ?? 0);
	const totalCount = isToday && todayStatus ? todayStatus.requiredCount : (historyDay?.totalCount ?? 0);
	const checkedIn = isToday && todayStatus ? todayStatus.todayCheckedIn : Boolean(historyDay?.checkedIn);

	const title = `${formatMonthDay(date, isZh)} · ${t(`jobs.weekdays.${weekdayOfDateKey(date)}`)}`;
	const summary = checkedIn
		? t("jobs.checkIn.dayCheckedIn", "已打卡")
		: totalCount > 0
			? t("jobs.checkIn.dayProgress", "已完成 {{completed}} / {{total}} 项学习任务", { completed: completedCount, total: totalCount })
			: t("jobs.checkIn.noTasks", "今日暂无必做学习任务");

	return (
		<Dialog
			label={title}
			onClose={onClose}
			className="m-auto flex max-h-[min(86vh,100%)] w-[min(560px,calc(100vw-32px))] flex-col overflow-hidden rounded-2xl border border-[var(--inno-border)] bg-[var(--inno-background)] p-0 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)]"
		>
			<div className="flex min-h-0 flex-1 flex-col">
				<div className="flex shrink-0 items-center justify-between gap-3 px-6 pb-2 pt-5">
					<h2 className="text-lg font-semibold text-[var(--inno-text)]">{title}</h2>
					<IconButton
						size="xs"
						shape="pill"
						aria-label={t("common.close", "关闭")}
						title={t("common.close", "关闭")}
						onClick={onClose}
					>
						<X size={16} />
					</IconButton>
				</div>

				<div className="inno-stable-scroll min-h-0 flex-1 overflow-y-auto px-6 pb-5 pt-2">
					<div className="mb-3 flex items-center justify-between gap-3">
						<div className="flex items-center gap-2">
							{totalCount > 0 ? (
								<CheckInProgressRing done={completedCount} total={totalCount} completed={checkedIn} />
							) : null}
							<span className={`text-sm font-medium ${checkedIn ? "text-[var(--inno-success)]" : "text-[var(--inno-text)]"}`}>
								{summary}
							</span>
						</div>
						{rows.some((row) => !row.isLearning) ? (
							<Button
								variant="link"
								size="xs"
								onClick={() => setOnlyLearning((prev) => !prev)}
							>
								{onlyLearning
									? t("jobs.checkIn.showAll", "查看全部")
									: t("jobs.checkIn.onlyLearning", "只看学习")}
							</Button>
						) : null}
					</div>

					{visibleRows.length === 0 ? (
						<div className="rounded-xl border border-dashed border-[var(--inno-border)] py-8 text-center text-xs text-[var(--inno-text-subtle)]">
							{checkedIn
								? t("jobs.checkIn.historyCheckedInEmpty", "当日已完成学习打卡")
								: t("jobs.checkIn.historyEmpty", "当日无学习任务执行记录")}
						</div>
					) : (
						<div className="divide-y divide-[var(--inno-border)]">
							{visibleRows.map((row) => {
								const isRunning = runningOccurrenceId === row.id;
								const isSkipping = skippingOccurrenceId === row.id;
								const isBusy = Boolean(runningOccurrenceId || skippingOccurrenceId);
								const canAct = Boolean(isToday && row.occurrence && (row.status === "pending" || row.status === "error"));
								const tone = getJobStatusTone(row.status);
								const statusLabel = row.status === "success"
									? t("jobs.checkIn.slotSuccess", "已完成")
									: row.status === "error"
										? t("jobs.checkIn.slotFailed", "执行失败")
										: row.status === "skipped"
											? t("jobs.checkIn.slotSkipped", "已跳过")
											: t("jobs.checkIn.slotPending", "待完成");

								return (
									<div key={row.id} className="flex flex-col gap-1.5 py-3">
										<div className="flex items-center gap-3">
											<span className="w-11 shrink-0 text-xs font-medium tabular-nums text-[var(--inno-text-subtle)]">
												{formatShortTime(row.scheduledAt, timezone)}
											</span>
											<img
												src={JOB_TASK_TYPE_ICONS[row.taskType] ?? JOB_TASK_TYPE_ICONS.custom_prompt}
												alt=""
												width={28}
												height={28}
												aria-hidden="true"
												className="h-7 w-7 shrink-0 select-none object-contain"
											/>
											<div className="min-w-0 flex-1">
												<div className="truncate text-sm font-medium text-[var(--inno-text)]">{row.jobName}</div>
												<div className="text-xs text-[var(--inno-text-subtle)]">
													{row.isLearning
														? t("jobs.filters.learning", "学习打卡")
														: t("jobs.filters.reminder", "提醒推送")}
												</div>
											</div>
											{canAct && row.occurrence ? (
												<div className="flex shrink-0 items-center gap-1.5">
													<Button
														variant="ghost"
														size="xs"
														shape="pill"
														disabled={isBusy}
														onClick={() => onSkipOccurrence(row.occurrence!)}
													>
														{isSkipping ? <Spinner size={12} /> : null}
														<span>{t("jobs.actions.skip", "跳过")}</span>
													</Button>
													<Button
														variant="secondary"
														size="xs"
														shape="pill"
														disabled={isBusy}
														onClick={() => onRunOccurrence(row.occurrence!)}
													>
														{isRunning ? <Spinner size={12} /> : null}
														<span>
															{isRunning
																? t("jobs.actions.running", "运行中…")
																: row.status === "error"
																	? t("jobs.checkIn.retry", "重试")
																	: t("jobs.actions.run", "立即运行")}
														</span>
													</Button>
												</div>
											) : row.run ? (
												<Button
													variant="ghost"
													size="xs"
													shape="pill"
													onClick={() => onOpenRun(row.run!)}
													className="shrink-0 gap-1.5 px-2"
												>
													<span className={`h-1.5 w-1.5 rounded-full ${tone.dotClass}`} />
													<span className={tone.textClass}>{statusLabel}</span>
													<ChevronRight size={13} className="text-[var(--inno-text-subtle)]" aria-hidden="true" />
												</Button>
											) : (
												<span className={`inline-flex shrink-0 items-center gap-1.5 text-xs ${tone.textClass}`}>
													<span className={`h-1.5 w-1.5 rounded-full ${tone.dotClass}`} />
													<span>{statusLabel}</span>
												</span>
											)}
										</div>
										{row.status === "error" && row.error ? (
											<div className="pl-[88px] text-xs text-[var(--inno-danger)] [overflow-wrap:anywhere]">{row.error}</div>
										) : null}
									</div>
								);
							})}
						</div>
					)}

					<p className="mt-4 text-xs leading-relaxed text-[var(--inno-text-subtle)]">
						{t("jobs.checkIn.dayFooterHint", "学习任务全部完成后自动打卡。提醒推送、无任务日和已跳过时段不计入要求，也不会中断连续打卡。")}
					</p>
				</div>

				<div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--inno-border)] px-6 py-3.5">
					<Button variant="ghost" size="sm" shape="pill" onClick={onOpenCalendar}>
						<Calendar size={14} aria-hidden="true" />
						<span>{t("jobs.checkIn.calendarTitle", "打卡日历")}</span>
					</Button>
					<Button variant="secondary" size="sm" shape="pill" onClick={onClose}>
						{t("common.close", "关闭")}
					</Button>
				</div>
			</div>
		</Dialog>
	);
}
