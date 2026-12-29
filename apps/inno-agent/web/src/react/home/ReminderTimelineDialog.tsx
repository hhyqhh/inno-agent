import { CalendarClock, Check, Plus, X } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { ReminderCompleteSnapshot, ScheduledJob } from "../../types/jobs.js";
import { Button, Dialog, IconButton, Tooltip } from "../ui/index.js";

export interface CompletedReminderUndo {
	jobId: string;
	name: string;
	recurring: boolean;
	snapshot: ReminderCompleteSnapshot;
}

function isUpcomingReminder(job: ScheduledJob): boolean {
	if (!job.enabled) return false;
	if (job.taskType !== "push_reminder" && job.taskType !== "check_in_reminder") return false;
	if (!job.nextRunAt) return false;
	return Number.isFinite(new Date(job.nextRunAt).getTime());
}

export function sortUpcomingReminders(jobs: readonly ScheduledJob[]): ScheduledJob[] {
	return jobs
		.filter(isUpcomingReminder)
		.sort((a, b) => new Date(a.nextRunAt!).getTime() - new Date(b.nextRunAt!).getTime());
}

export function formatReminderWhen(iso: string | undefined, language: string): string {
	if (!iso) return "";
	const target = new Date(iso);
	if (!Number.isFinite(target.getTime())) return "";
	const now = new Date();
	const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
	const startOfTarget = new Date(target.getFullYear(), target.getMonth(), target.getDate()).getTime();
	const diffDays = Math.round((startOfTarget - startOfToday) / 86_400_000);
	const timeText = new Intl.DateTimeFormat(language, {
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).format(target);
	const isZh = language.startsWith("zh");
	if (diffDays === 0) return `${isZh ? "今天" : "Today"} ${timeText}`;
	if (diffDays === 1) return `${isZh ? "明天" : "Tomorrow"} ${timeText}`;
	const dateText = isZh
		? `${target.getMonth() + 1} 月 ${target.getDate()} 日`
		: new Intl.DateTimeFormat(language, { month: "short", day: "numeric" }).format(target);
	return `${dateText} ${timeText}`;
}

function formatReminderClock(iso: string | undefined, language: string): string {
	if (!iso) return "";
	const target = new Date(iso);
	if (!Number.isFinite(target.getTime())) return "";
	return new Intl.DateTimeFormat(language, {
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).format(target);
}

function formatDayHeading(iso: string, language: string): { primary: string; secondary: string } {
	const target = new Date(iso);
	const now = new Date();
	const tomorrow = new Date(now);
	tomorrow.setDate(now.getDate() + 1);
	const targetDay = target.toDateString();
	const isZh = language.startsWith("zh");
	const primary = targetDay === now.toDateString()
		? (isZh ? "今天" : "Today")
		: targetDay === tomorrow.toDateString()
			? (isZh ? "明天" : "Tomorrow")
			: isZh
				? `星期${"日一二三四五六"[target.getDay()]}`
				: new Intl.DateTimeFormat(language, { weekday: "short" }).format(target);
	const secondary = isZh
		? `${target.getFullYear() !== now.getFullYear() ? `${target.getFullYear()} 年 ` : ""}${target.getMonth() + 1} 月 ${target.getDate()} 日`
		: new Intl.DateTimeFormat(language, {
			...(target.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
			month: "short",
			day: "numeric",
		}).format(target);
	return { primary, secondary };
}

export interface ReminderTimelineDialogProps {
	open: boolean;
	reminders: ScheduledJob[];
	completingId: string | null;
	lastUndo: CompletedReminderUndo | null;
	onClose: () => void;
	onSelectReminder: (job: ScheduledJob) => void;
	onCompleteReminder: (job: ScheduledJob) => void;
	onUndoComplete: (undo: CompletedReminderUndo) => void;
	onCreateReminder: () => void;
}

/** Chronological grouped list of all enabled upcoming reminders with inline completion and undo. */
export function ReminderTimelineDialog({
	open,
	reminders,
	completingId,
	lastUndo,
	onClose,
	onSelectReminder,
	onCompleteReminder,
	onUndoComplete,
	onCreateReminder,
}: ReminderTimelineDialogProps) {
	const { t, i18n } = useTranslation();

	const dayGroups = useMemo(() => {
		const groups = new Map<string, ScheduledJob[]>();
		for (const job of reminders) {
			if (!job.nextRunAt) continue;
			const dayKey = new Date(job.nextRunAt).toDateString();
			const existing = groups.get(dayKey);
			if (existing) existing.push(job);
			else groups.set(dayKey, [job]);
		}
		return Array.from(groups.values());
	}, [reminders]);

	if (!open) return null;

	return (
		<Dialog
			label={t("home.allReminders", "全部提醒")}
			onClose={onClose}
			className="flex max-h-[min(82dvh,100%)] w-[min(450px,92vw)] flex-col overflow-hidden rounded-[20px] border border-inno-border bg-inno-bg px-[23px] pt-[23px] pb-4 text-inno-text shadow-inno-panel"
		>
			<div className="flex min-h-0 flex-1 flex-col">
				<header className="mb-3.5 flex items-center justify-between gap-2">
					<h2 className="text-lg font-semibold tracking-tight">{t("home.allReminders", "全部提醒")}</h2>
					<IconButton size="xs" shape="pill" aria-label={t("common.close")} onClick={onClose}>
						<X size={16} />
					</IconButton>
				</header>

				<div className="inno-stable-scroll max-h-[53vh] flex-1 overflow-y-auto pr-1">
					{dayGroups.length > 0 ? (
						dayGroups.map((group) => {
							const first = group[0];
							const { primary, secondary } = formatDayHeading(first.nextRunAt!, i18n.language);
							return (
								<section key={new Date(first.nextRunAt!).toDateString()} className="mb-4 last:mb-1">
									<h3 className="flex items-baseline gap-2 py-1.5 text-sm font-semibold text-inno-text">
										<span>{primary}</span>
										<small className="text-xs font-normal text-inno-text-subtle">{secondary}</small>
									</h3>
									<div>
										{group.map((job) => {
											const busy = completingId === job.id;
											return (
												<div
													key={job.id}
													className="flex min-h-[45px] items-center gap-1.5 border-b border-inno-border last:border-b-0"
												>
													<Tooltip label={t("home.markReminderDone", "标记完成")}>
														<button
															type="button"
															disabled={busy}
															aria-label={t("home.completeReminderAria", { name: job.name, defaultValue: `完成提醒 · ${job.name}` })}
															onClick={() => onCompleteReminder(job)}
															className="group/done inline-flex h-[30px] w-[30px] shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-[var(--inno-reminder-check)] transition-colors hover:bg-[var(--inno-reminder-check-hover)] disabled:cursor-wait disabled:opacity-50"
														>
															<span className="inline-flex h-[19px] w-[19px] items-center justify-center rounded-full border-[1.6px] border-current">
																<Check size={12} strokeWidth={2.5} className="opacity-0 transition-opacity group-hover/done:opacity-100 group-focus-visible/done:opacity-100" aria-hidden="true" />
															</span>
														</button>
													</Tooltip>
													<button
														type="button"
														onClick={() => onSelectReminder(job)}
														className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 rounded-lg border-0 bg-transparent py-[9px] pr-1 text-start text-inno-text transition-colors hover:text-inno-accent"
													>
														<strong className="min-w-0 text-sm font-normal [overflow-wrap:anywhere]">
															{job.name}
														</strong>
														<time className="shrink-0 text-inno-caption tabular-nums text-inno-text-subtle">
															{formatReminderClock(job.nextRunAt, i18n.language)}
														</time>
													</button>
												</div>
											);
										})}
									</div>
								</section>
							);
						})
					) : (
						<div className="flex flex-col items-center justify-center gap-2 py-8 text-center text-sm text-inno-text-subtle">
							<CalendarClock size={22} strokeWidth={1.6} className="opacity-65" aria-hidden="true" />
							<p>{t("home.noRemindersEmpty", "暂时没有提醒")}</p>
						</div>
					)}
				</div>

				{lastUndo ? (
					<div
						role="status"
						className="mb-1.5 mt-2 flex items-center justify-between gap-2 rounded-xl bg-inno-surface-muted px-3 py-2 text-inno-caption text-inno-text"
					>
						<div className="flex min-w-0 items-center gap-2">
							<Check size={15} className="shrink-0 text-inno-success" aria-hidden="true" />
							<span className="truncate">
								{lastUndo.recurring
									? t("home.reminderCycleCompletedNotice", { name: lastUndo.name, defaultValue: `已完成本轮「${lastUndo.name}」` })
									: t("home.reminderCompletedNotice", { name: lastUndo.name, defaultValue: `已完成「${lastUndo.name}」` })}
							</span>
						</div>
						<button
							type="button"
							onClick={() => onUndoComplete(lastUndo)}
							className="shrink-0 cursor-pointer border-0 bg-transparent text-inno-caption font-medium text-inno-accent hover:underline"
						>
							{t("common.undo", "撤销")}
						</button>
					</div>
				) : null}

				<footer className="flex items-center justify-between border-t border-inno-border pt-2.5 text-xs text-inno-text-subtle">
					<span>{t("home.pendingRemindersCount", { count: reminders.length, defaultValue: `${reminders.length} 条待办提醒` })}</span>
					<Button
						type="button"
						variant="primary"
						size="sm"
						shape="pill"
						onClick={() => {
							onClose();
							onCreateReminder();
						}}
					>
						<Plus size={15} aria-hidden="true" />
						<span>{t("home.createReminder", "新建提醒")}</span>
					</Button>
				</footer>
			</div>
		</Dialog>
	);
}
