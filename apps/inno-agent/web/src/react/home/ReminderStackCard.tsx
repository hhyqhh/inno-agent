import type { TFunction } from "i18next";
import { Bell, Check, ChevronRight, Pencil, Play, Plus, X } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { ScheduledJob } from "../../types/jobs.js";
import { useJobsStore } from "../../stores/jobs-store.js";
import { Button, Dialog, IconButton, Tooltip, pushNotice } from "../ui/index.js";
import {
	type CompletedReminderUndo,
	formatReminderWhen,
	sortUpcomingReminders,
} from "./ReminderTimelineDialog.js";
import { ShortcutTurners } from "./ShortcutShelf.js";

export type DeckTransition = "none" | "rise" | "prev" | "next";

function getCalendarTearLabel(date: Date, language: string): { month: string; day: number } {
	const day = date.getDate();
	if (language.startsWith("zh")) {
		return { month: `${date.getMonth() + 1} 月`, day };
	}
	return {
		month: new Intl.DateTimeFormat(language, { month: "short" }).format(date).toUpperCase(),
		day,
	};
}

export interface ReminderQuickActionDialogProps {
	job: ScheduledJob | null;
	completing: boolean;
	onClose: () => void;
	onStartTask: (job: ScheduledJob) => void;
	onComplete: (job: ScheduledJob) => void;
	onEdit: (job: ScheduledJob) => void;
	onOpenTimeline: () => void;
}

/** Focused action sheet when clicking a reminder in the stack or timeline. */
export function ReminderQuickActionDialog({
	job,
	completing,
	onClose,
	onStartTask,
	onComplete,
	onEdit,
	onOpenTimeline,
}: ReminderQuickActionDialogProps) {
	const { t, i18n } = useTranslation();
	if (!job) return null;

	const when = formatReminderWhen(job.nextRunAt, i18n.language);
	const isRecurring = !job.runAt;

	return (
		<Dialog
			label={job.name}
			onClose={onClose}
			className="w-[min(400px,92vw)] rounded-2xl border border-inno-border bg-inno-bg p-5 text-inno-text shadow-inno-panel"
		>
			<div className="flex flex-col gap-3.5">
				<header className="flex items-start justify-between gap-3">
					<div className="min-w-0">
						<h2 className="text-base font-semibold text-inno-text">{job.name}</h2>
						<p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-inno-text-subtle">
							{when ? <span>{when}</span> : null}
							<span>·</span>
							<span>{isRecurring ? t("home.recurringReminder", "周期提醒") : t("home.oneTimeReminder", "单次提醒")}</span>
						</p>
					</div>
					<IconButton size="xs" shape="pill" aria-label={t("common.close")} onClick={onClose}>
						<X size={16} />
					</IconButton>
				</header>

				{job.prompt?.trim() && job.prompt.trim() !== job.name.trim() ? (
					<p className="rounded-xl border border-inno-border bg-inno-surface-muted px-3 py-2 text-xs leading-relaxed text-inno-text-muted">
						{job.prompt.trim()}
					</p>
				) : null}

				<div className="flex flex-col gap-2">
					<Button
						type="button"
						variant="primary"
						size="md"
						shape="pill"
						onClick={() => {
							onClose();
							onStartTask(job);
						}}
						className="w-full justify-start"
					>
						<Play size={14} aria-hidden="true" />
						<span>{t("home.startReminderTask", "开始这项任务")}</span>
					</Button>
					<Button
						type="button"
						variant="secondary"
						size="md"
						shape="pill"
						disabled={completing}
						onClick={() => {
							onClose();
							onComplete(job);
						}}
						className="w-full justify-start"
					>
						<Check size={14} aria-hidden="true" />
						<span>{isRecurring ? t("home.markCycleDone", "标记本轮已完成") : t("home.markReminderDone", "标记完成")}</span>
					</Button>
					<div className="grid grid-cols-2 gap-2">
						<Button
							type="button"
							variant="secondary"
							size="sm"
							shape="pill"
							onClick={() => {
								onClose();
								onEdit(job);
							}}
						>
							<Pencil size={13} aria-hidden="true" />
							<span>{t("home.editReminder", "编辑提醒")}</span>
						</Button>
						<Button
							type="button"
							variant="secondary"
							size="sm"
							shape="pill"
							onClick={() => {
								onClose();
								onOpenTimeline();
							}}
						>
							<span>{t("home.viewAllReminders", "查看全部提醒")}</span>
							<ChevronRight size={13} aria-hidden="true" />
						</Button>
					</div>
				</div>
			</div>
		</Dialog>
	);
}

export interface ReminderStackCardProps {
	jobs: ScheduledJob[];
	focusedReminderId: string | null;
	transition: DeckTransition;
	completingId: string | null;
	onFocusReminder: (id: string | null, transition: DeckTransition) => void;
	onSelectReminder: (job: ScheduledJob) => void;
	onCompleteReminder: (job: ScheduledJob) => void;
	onOpenTimeline: () => void;
	onCreateReminder: () => void;
	onTransitionEnd?: () => void;
}

/** Stacked tear-off calendar reminder card (`data-depth="0..3"`) inside the welcome brief. */
export function ReminderStackCard({
	jobs,
	focusedReminderId,
	transition,
	completingId,
	onFocusReminder,
	onSelectReminder,
	onCompleteReminder,
	onOpenTimeline,
	onCreateReminder,
	onTransitionEnd,
}: ReminderStackCardProps) {
	const { t, i18n } = useTranslation();

	const upcoming = useMemo(() => sortUpcomingReminders(jobs), [jobs]);
	const total = upcoming.length;
	const currentIndex = Math.max(0, upcoming.findIndex((item) => item.id === focusedReminderId));
	const current = upcoming[currentIndex] ?? null;
	const nextDate = current?.nextRunAt ? new Date(current.nextRunAt) : null;
	const tear = nextDate && Number.isFinite(nextDate.getTime())
		? getCalendarTearLabel(nextDate, i18n.language)
		: null;

	const turn = (delta: number) => {
		if (total <= 1) return;
		const nextIdx = (currentIndex + delta + total) % total;
		onFocusReminder(upcoming[nextIdx].id, delta < 0 ? "prev" : "next");
	};

	const cardAnimationClass = transition === "prev"
		? "inno-task-card--prev"
		: transition === "next"
			? "inno-task-card--next"
			: transition === "rise"
				? "inno-task-card--rise"
				: "";

	return (
		<section
			className="flex min-w-0 flex-col"
			onKeyDown={(event) => {
				if (total <= 1) return;
				if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
					event.preventDefault();
					turn(event.key === "ArrowRight" ? 1 : -1);
				}
			}}
		>
			<div className="mb-2 flex h-[30px] items-center justify-between @max-[640px]/welcome:mb-1.5">
				<h2 className="text-base font-semibold tracking-[0.01em] text-inno-text @max-[600px]/welcome:text-sm @max-[460px]/welcome:text-inno-caption">
					{t("home.reminders")}
				</h2>
				<div className="flex items-center gap-[3px]">
					{total > 1 ? (
						<div className="mr-1 border-r border-inno-border pr-2 @max-[640px]/welcome:pr-1">
							<ShortcutTurners
								page={currentIndex}
								totalPages={total}
								onTurn={turn}
								prevLabel={t("home.prevReminder", "上一条提醒")}
								nextLabel={t("home.nextReminder", "下一条提醒")}
							/>
						</div>
					) : null}
					<IconButton
						size="xs"
						shape="pill"
						title={t("home.createReminder", "新建提醒")}
						aria-label={t("home.createReminder", "新建提醒")}
						onClick={onCreateReminder}
						className="h-[26px] w-[26px] min-h-0 text-inno-text-subtle"
					>
						<Plus size={16} aria-hidden="true" />
					</IconButton>
					<Button
						type="button"
						variant="ghost"
						size="xs"
						shape="pill"
						onClick={onOpenTimeline}
						className="-mr-1 min-h-0 gap-0.5 py-[5px] font-normal text-inno-text-subtle @max-[600px]/welcome:text-inno-micro"
					>
						<span>{t("home.allReminders", "全部提醒")}</span>
						<ChevronRight size={14} className="@max-[520px]/welcome:hidden" aria-hidden="true" />
					</Button>
				</div>
			</div>

			<div
				className="inno-task-stack relative isolate flex min-h-[76px] flex-1"
				data-depth={Math.min(total, 3)}
				aria-live="polite"
				aria-atomic="true"
			>
				<div
					key={current?.id ?? "empty"}
					onAnimationEnd={(event) => {
						if (
							event.target === event.currentTarget
							&& (event.animationName === "innoTaskDeckRise" || event.animationName === "innoTaskTurn")
						) {
							onTransitionEnd?.();
						}
					}}
					className={`relative z-[1] flex min-h-[76px] min-w-0 flex-1 items-center overflow-hidden rounded-[15px] border border-[var(--inno-reminder-border)] bg-[linear-gradient(103deg,var(--inno-reminder-bg-start),var(--inno-reminder-bg-end))] before:pointer-events-none before:absolute before:inset-0 before:rounded-[inherit] before:bg-[var(--inno-reminder-check-hover)] before:opacity-0 before:transition-opacity hover:before:opacity-100 @max-[640px]/welcome:min-h-[73px] ${total > 1 ? "shadow-[0_3px_6px_rgba(151,96,26,0.04)]" : ""}${cardAnimationClass ? ` ${cardAnimationClass}` : ""}`}
				>
					{current ? (
						<>
							<button
								type="button"
								title={current.name}
								onClick={() => onSelectReminder(current)}
								className="relative z-[1] flex min-w-0 flex-1 cursor-pointer items-center gap-[13px] self-stretch rounded-[inherit] border-0 bg-transparent py-2.5 pr-[54px] pl-3.5 text-start text-sm"
							>
								{tear ? (
									<span className="flex h-[43px] w-[39px] shrink-0 flex-col items-center overflow-hidden rounded-[9px] bg-inno-surface shadow-[0_2px_6px_rgba(156,84,21,0.1),0_0_0_1px_rgba(185,131,66,0.08)]" aria-hidden="true">
										<span className="w-full bg-[linear-gradient(100deg,var(--inno-reminder-tear-start),var(--inno-reminder-tear-end))] text-center text-inno-micro font-semibold leading-4 tracking-[0.04em] text-white">
											{tear.month}
										</span>
										<b className="text-lg font-semibold leading-[27px] text-inno-text">{tear.day}</b>
									</span>
								) : null}
								<span className="grid min-w-0 gap-[3px]">
									<strong className="truncate text-sm font-medium leading-[1.55] text-inno-text">
										{current.name}
									</strong>
									<small className="truncate text-xs font-normal leading-[1.5] text-inno-text-subtle">
										{formatReminderWhen(current.nextRunAt, i18n.language)}
									</small>
								</span>
							</button>

							<Tooltip label={t("home.markReminderDone", "标记完成")}>
								<button
									type="button"
									disabled={completingId === current.id}
									aria-label={t("home.completeReminderAria", { name: current.name, defaultValue: `完成提醒 · ${current.name}` })}
									onClick={() => onCompleteReminder(current)}
									className="group/done absolute top-1/2 right-3 z-[2] inline-flex h-[30px] w-[30px] -translate-y-1/2 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-[var(--inno-reminder-check)] transition-colors hover:bg-[var(--inno-reminder-check-hover)] disabled:cursor-wait disabled:opacity-50"
								>
									<span className="inline-flex h-[19px] w-[19px] items-center justify-center rounded-full border-[1.6px] border-current">
										<Check size={12} strokeWidth={2.5} className="opacity-0 transition-opacity group-hover/done:opacity-100 group-focus-visible/done:opacity-100" aria-hidden="true" />
									</span>
								</button>
							</Tooltip>
						</>
					) : (
						<button
							type="button"
							onClick={onCreateReminder}
							className="relative z-[1] flex min-w-0 flex-1 cursor-pointer items-center gap-3 self-stretch rounded-[inherit] border-0 bg-transparent px-4 py-2.5 text-start text-sm text-inno-text-subtle transition-colors hover:text-inno-text"
						>
							<Bell size={18} className="shrink-0" aria-hidden="true" />
							<span className="flex-1 truncate">{t("home.noUpcomingRemindersHint", "暂无提醒，点击添加")}</span>
							<Plus size={16} className="shrink-0" aria-hidden="true" />
						</button>
					)}
				</div>
			</div>
		</section>
	);
}

/** Perform reminder completion + undo notification through useJobsStore. */
export async function completeReminderWithUndo({
	job,
	upcoming,
	currentFocusedId,
	language,
	t,
	onFocusReminder,
	onLastUndo,
}: {
	job: ScheduledJob;
	upcoming: ScheduledJob[];
	currentFocusedId: string | null;
	language: string;
	t: TFunction;
	onFocusReminder: (id: string | null, transition: DeckTransition) => void;
	onLastUndo: (undo: CompletedReminderUndo | null) => void;
}): Promise<void> {
	const currentIdx = Math.max(0, upcoming.findIndex((item) => item.id === currentFocusedId));
	const remaining = upcoming.filter((item) => item.id !== job.id);
	const isRecurring = !job.runAt;

	const { job: updated, snapshot } = await useJobsStore.getState().completeReminder(job.id);
	if (currentFocusedId === job.id || !currentFocusedId) {
		onFocusReminder(remaining[currentIdx]?.id ?? remaining[0]?.id ?? updated.id ?? null, "rise");
	}
	const undoEntry: CompletedReminderUndo = {
		jobId: job.id,
		name: job.name,
		recurring: isRecurring,
		snapshot,
	};
	onLastUndo(undoEntry);

	const undoNow = async () => {
		try {
			await useJobsStore.getState().undoCompleteReminder(undoEntry.jobId, undoEntry.snapshot);
			onFocusReminder(undoEntry.jobId, "prev");
			onLastUndo(null);
		} catch (err) {
			pushNotice({
				scope: "chat",
				tone: "danger",
				title: language.startsWith("zh") ? "撤销失败" : "Undo failed",
				description: err instanceof Error ? err.message : undefined,
			});
		}
	};

	const title = isRecurring
		? String(t("home.reminderCycleCompletedNotice", {
			name: job.name,
			defaultValue: `已完成本轮「${job.name}」`,
		}))
		: String(t("home.reminderCompletedNotice", {
			name: job.name,
			defaultValue: `已完成「${job.name}」`,
		}));

	pushNotice({
		id: "home-reminder-complete",
		scope: "chat",
		tone: "success",
		title,
		duration: 5000,
		action: {
			label: String(t("common.undo", "撤销")),
			onClick: () => {
				void undoNow();
			},
		},
	});
}
