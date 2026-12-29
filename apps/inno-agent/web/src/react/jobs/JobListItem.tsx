import { memo } from "react";
import { useTranslation } from "react-i18next";
import {
	History,
	MoreHorizontal,
	Pencil,
	Play,
	SkipForward,
	Square,
	Trash2,
} from "lucide-react";
import { requiresCheckIn, type ScheduledJob } from "../../types/jobs.js";
import type { CheckInJobStatus, CheckInOccurrence } from "../../../../src/shared/checkin-contract.js";
import { cronToSchedule } from "../../utils/schedule.js";
import {
	Button,
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
	IconButton,
	Spinner,
	Switch,
} from "../ui/index.js";
import {
	formatShortTime,
	getJobStatusTone,
	isScheduledJobOneShot,
	JOB_TASK_TYPE_ICONS,
} from "./job-meta.js";

export type JobRowDisplayStatus = "running" | "success" | "error" | "next" | "pending" | "paused" | "skipped" | "ended";

interface JobListItemProps {
	job: ScheduledJob;
	displayTime: string;
	humanSchedule: string;
	workspaceLabel?: string;
	workspaceMissing?: boolean;
	todayPlanJob?: CheckInJobStatus;
	actionableOccurrence?: CheckInOccurrence;
	displayStatus: JobRowDisplayStatus;
	isRunning: boolean;
	canStop: boolean;
	isSkipping: boolean;
	onOpenDetail: (job: ScheduledJob) => void;
	onRun: (job: ScheduledJob) => void;
	onStop: () => void;
	onSkip: (job: ScheduledJob, occurrence: CheckInOccurrence) => void;
	onEdit: (job: ScheduledJob) => void;
	onViewHistory: (job: ScheduledJob) => void;
	onToggle: (job: ScheduledJob, enabled: boolean) => void;
	onDelete: (job: ScheduledJob) => void;
}

export const JobListItem = memo(function JobListItem({
	job,
	displayTime,
	humanSchedule,
	workspaceLabel,
	workspaceMissing,
	todayPlanJob,
	actionableOccurrence,
	displayStatus,
	isRunning,
	canStop,
	isSkipping,
	onOpenDetail,
	onRun,
	onStop,
	onSkip,
	onEdit,
	onViewHistory,
	onToggle,
	onDelete,
}: JobListItemProps) {
	const { t } = useTranslation();
	const isLearning = requiresCheckIn(job.taskType);
	const oneShot = isScheduledJobOneShot(job);
	const totalSlots = todayPlanJob?.occurrences.filter((occ) => occ.status !== "skipped").length ?? 0;
	const doneSlots = todayPlanJob?.occurrences.filter((occ) => occ.status === "success").length ?? 0;
	const showSlotCount = isLearning && totalSlots > 1;
	const isCustomCron = cronToSchedule(job.cron).frequency === "custom";

	const statusTone = getJobStatusTone(displayStatus === "ended" ? "paused" : displayStatus);
	const statusLabel = (() => {
		switch (displayStatus) {
			case "running":
				return t("jobs.runs.statusRunning", "运行中");
			case "success":
				return isLearning
					? t("jobs.checkIn.slotSuccess", "已完成")
					: t("jobs.status.sent", "已发送");
			case "error":
				return t("jobs.checkIn.slotFailed", "执行失败");
			case "next":
				return t("jobs.status.next", "下一项");
			case "skipped":
				return t("jobs.checkIn.slotSkipped", "已跳过");
			case "paused":
				return t("jobs.status.paused", "已暂停");
			case "ended":
				return t("jobs.status.ended", "已结束");
			default:
				return t("jobs.status.pending", "待执行");
		}
	})();

	const metaContext = isLearning
		? workspaceMissing
			? t("jobs.workspaceMissingShort", "工作区已删除")
			: workspaceLabel || t("jobs.defaultWorkspaceLabel", "默认工作区")
		: job.channel
			? job.channel
			: t("jobs.runs.inApp", "应用内提醒");

	const showLastFailure = displayStatus !== "error" && job.lastStatus === "error" && job.lastError;
	const muted = !job.enabled;

	return (
		<div
			className="group relative flex min-h-[72px] items-center gap-2 border-b border-[var(--inno-border)] px-2 transition-colors duration-[var(--inno-dur-fast)] hover:bg-[var(--inno-surface-muted)]/55 @[620px]/jobs:gap-5 @[620px]/jobs:px-3"
		>
			<Button
				variant="ghost"
				size="sm"
				onClick={() => onOpenDetail(job)}
				className={`flex h-auto min-w-0 flex-1 items-center justify-start gap-3 rounded-xl px-1 py-3 text-left whitespace-normal enabled:hover:bg-transparent @[620px]/jobs:gap-4 ${muted ? "opacity-60" : ""}`}
			>
				<span className="w-11 shrink-0 text-sm font-medium tabular-nums text-[var(--inno-text)] @[620px]/jobs:w-14 @[620px]/jobs:text-base">
					{displayTime}
					{showSlotCount ? (
						<span className="mt-0.5 block text-inno-micro font-normal text-[var(--inno-text-subtle)]">
							{doneSlots}/{totalSlots}
						</span>
					) : null}
				</span>

				<img
					src={JOB_TASK_TYPE_ICONS[job.taskType]}
					alt=""
					width={36}
					height={36}
					aria-hidden="true"
					className="h-8 w-8 shrink-0 select-none object-contain transition-transform duration-[var(--inno-dur-ui)] group-hover:-translate-y-0.5 @[620px]/jobs:h-9 @[620px]/jobs:w-9"
				/>

				<span className="min-w-0 flex-1">
					<span className="flex min-w-0 items-center gap-1.5">
						<span className="truncate text-sm font-medium text-[var(--inno-text)]">{job.name}</span>
						{oneShot ? (
							<span className="hidden shrink-0 rounded-full bg-[var(--inno-surface-muted)] px-1.5 py-0.5 text-inno-micro font-normal text-[var(--inno-text-subtle)] @[520px]/jobs:inline">
								{t("jobs.frequency.once", "仅一次")}
							</span>
						) : null}
					</span>
					<span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-normal text-[var(--inno-text-subtle)]">
						<span className="truncate">{humanSchedule}</span>
						<span aria-hidden="true" className="hidden @[520px]/jobs:inline">·</span>
						<span className={`truncate ${workspaceMissing ? "font-medium text-[var(--inno-danger)]" : ""}`}>
							{metaContext}
						</span>
						{isLearning && job.channel ? (
							<>
								<span aria-hidden="true" className="hidden @[680px]/jobs:inline">·</span>
								<span className="hidden truncate @[680px]/jobs:inline">{job.channel}</span>
							</>
						) : null}
						{isCustomCron ? (
							<code className="hidden font-mono text-inno-micro opacity-85 @[760px]/jobs:inline">{job.cron}</code>
						) : null}
						{showLastFailure ? (
							<span className="hidden text-[var(--inno-danger)] @[680px]/jobs:inline">
								· {t("jobs.status.lastFailed", "上次失败")}
							</span>
						) : null}
						{!isLearning && job.lastRunAt && displayStatus === "pending" ? (
							<span className="hidden @[760px]/jobs:inline">
								· {t("jobs.status.lastShort", "上次")} {formatShortTime(job.lastRunAt, job.timezone)}
							</span>
						) : null}
					</span>
				</span>

				<span className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap text-inno-micro font-normal @[620px]/jobs:min-w-[68px] @[620px]/jobs:text-xs ${statusTone.textClass}`}>
					{displayStatus === "running" ? (
						<Spinner size={12} />
					) : (
						<span aria-hidden="true" className={`hidden h-1.5 w-1.5 rounded-full @[620px]/jobs:inline-block ${statusTone.dotClass}`} />
					)}
					<span>{statusLabel}</span>
				</span>
			</Button>

			<div className="flex shrink-0 items-center gap-1 @[620px]/jobs:gap-2">
				{isLearning && actionableOccurrence ? (
					<IconButton
						size="xs"
						shape="pill"
						disabled={isRunning || isSkipping}
						aria-label={`${t("jobs.actions.skipToday", "跳过本次")} ${job.name}`}
						title={t("jobs.actions.skipToday", "跳过本次")}
						onClick={() => onSkip(job, actionableOccurrence)}
						className="hidden @[620px]/jobs:inline-flex"
					>
						{isSkipping ? <Spinner size={12} /> : <SkipForward size={14} />}
					</IconButton>
				) : null}

				{canStop ? (
					<IconButton
						size="xs"
						shape="pill"
						variant="danger"
						aria-label={`${t("jobs.actions.stop", "停止")} ${job.name}`}
						title={t("jobs.actions.stop", "停止")}
						onClick={onStop}
					>
						<Square size={13} />
					</IconButton>
				) : (
					<IconButton
						size="xs"
						shape="pill"
						disabled={isRunning || Boolean(workspaceMissing)}
						aria-label={`${t("jobs.actions.run", "立即运行")} ${job.name}`}
						title={workspaceMissing ? t("jobs.workspaceMissingShort", "工作区已删除") : t("jobs.actions.run", "立即运行")}
						onClick={() => onRun(job)}
						className="text-[var(--inno-text-muted)] enabled:hover:bg-[var(--inno-accent-soft)] enabled:hover:text-[var(--inno-accent)]"
					>
						{isRunning ? <Spinner size={13} /> : <Play size={14} />}
					</IconButton>
				)}

				<div className="px-0.5">
					<Switch
						checked={job.enabled}
						aria-label={job.enabled ? t("jobs.actions.disable") : t("jobs.actions.enable")}
						onChange={(checked) => onToggle(job, checked)}
						className="scale-90"
					/>
				</div>

				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<IconButton
							size="xs"
							shape="pill"
							aria-label={`${t("jobs.actions.more", "更多操作")} ${job.name}`}
							title={t("jobs.actions.more", "更多操作")}
						>
							<MoreHorizontal size={16} />
						</IconButton>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end" className="min-w-[152px]">
						<DropdownMenuItem onSelect={() => onEdit(job)}>
							<Pencil size={14} className="text-[var(--inno-text-subtle)]" aria-hidden="true" />
							<span>{t("jobs.actions.editJob", "编辑任务")}</span>
						</DropdownMenuItem>
						<DropdownMenuItem onSelect={() => onViewHistory(job)}>
							<History size={14} className="text-[var(--inno-text-subtle)]" aria-hidden="true" />
							<span>{t("jobs.detail.viewHistory", "查看执行记录")}</span>
						</DropdownMenuItem>
						{isLearning && actionableOccurrence ? (
							<DropdownMenuItem
								disabled={isRunning || isSkipping}
								onSelect={() => onSkip(job, actionableOccurrence)}
							>
								<SkipForward size={14} className="text-[var(--inno-text-subtle)]" aria-hidden="true" />
								<span>{t("jobs.actions.skipToday", "跳过本次")}</span>
							</DropdownMenuItem>
						) : null}
						<DropdownMenuSeparator />
						<DropdownMenuItem
							onSelect={() => onDelete(job)}
							className="text-[var(--inno-danger)] [&[data-highlighted]:not([data-disabled])]:text-[var(--inno-danger)]"
						>
							<Trash2 size={14} aria-hidden="true" />
							<span>{t("jobs.actions.deleteJob", "删除任务")}</span>
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			</div>
		</div>
	);
});
