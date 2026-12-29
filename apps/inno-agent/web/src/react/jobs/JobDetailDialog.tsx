import { useTranslation } from "react-i18next";
import { ChevronRight, History, Pencil, Play, SkipForward, X } from "lucide-react";
import { requiresCheckIn, type ScheduledJob } from "../../types/jobs.js";
import type { CheckInOccurrence } from "../../../../src/shared/checkin-contract.js";
import { Button, Dialog, IconButton, Spinner, Switch } from "../ui/index.js";
import {
	formatShortDate,
	getJobStatusTone,
	isScheduledJobOneShot,
	JOB_TASK_TYPE_ICONS,
} from "./job-meta.js";

export interface JobDetailDialogProps {
	job: ScheduledJob | null;
	humanSchedule: string;
	workspaceLabel?: string;
	workspaceMissing?: boolean;
	actionableOccurrence?: CheckInOccurrence;
	isRunning: boolean;
	isSkipping: boolean;
	onClose: () => void;
	onToggle: (job: ScheduledJob, enabled: boolean) => void;
	onEdit: (job: ScheduledJob) => void;
	onRun: (job: ScheduledJob) => void;
	onSkip: (job: ScheduledJob, occurrence: CheckInOccurrence) => void;
	onViewHistory: (job: ScheduledJob) => void;
}

export function JobDetailDialog({
	job,
	humanSchedule,
	workspaceLabel,
	workspaceMissing,
	actionableOccurrence,
	isRunning,
	isSkipping,
	onClose,
	onToggle,
	onEdit,
	onRun,
	onSkip,
	onViewHistory,
}: JobDetailDialogProps) {
	const { t, i18n } = useTranslation();
	if (!job) return null;

	const isLearning = requiresCheckIn(job.taskType);
	const oneShot = isScheduledJobOneShot(job);
	const nextLabel = !job.enabled
		? (oneShot && job.lastStatus === "success"
			? t("jobs.status.ended", "已结束")
			: t("jobs.status.paused", "已暂停"))
		: job.nextRunAt
			? formatShortDate(job.nextRunAt, i18n.language, job.timezone)
			: t("jobs.status.ended", "已结束");
	const lastTone = job.lastStatus === "success"
		? getJobStatusTone("success")
		: job.lastStatus === "error"
			? getJobStatusTone("error")
			: job.lastStatus === "running"
				? getJobStatusTone("running")
				: getJobStatusTone("pending");

	return (
		<Dialog
			label={t("jobs.detail.title", "任务详情")}
			onClose={onClose}
			className="m-auto flex max-h-[min(86vh,100%)] w-[min(540px,calc(100vw-32px))] flex-col overflow-hidden rounded-2xl border border-[var(--inno-border)] bg-[var(--inno-background)] p-0 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)]"
		>
			<div className="flex min-h-0 flex-1 flex-col">
				<div className="flex shrink-0 items-center justify-between gap-3 px-6 pb-2 pt-5">
					<h2 className="text-lg font-semibold text-[var(--inno-text)]">
						{t("jobs.detail.title", "任务详情")}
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

				<div className="inno-stable-scroll min-h-0 flex-1 overflow-y-auto px-6 pb-5 pt-2">
					<div className="flex items-center gap-3">
						<img
							src={JOB_TASK_TYPE_ICONS[job.taskType]}
							alt=""
							width={40}
							height={40}
							aria-hidden="true"
							className="h-10 w-10 shrink-0 select-none object-contain"
						/>
						<div className="min-w-0 flex-1 text-base font-semibold text-[var(--inno-text)] [overflow-wrap:anywhere]">
							{job.name}
						</div>
						<Switch
							checked={job.enabled}
							aria-label={job.enabled ? t("jobs.actions.disable") : t("jobs.actions.enable")}
							onChange={(checked) => onToggle(job, checked)}
						/>
					</div>

					<dl className="mt-5 grid grid-cols-[96px_minmax(0,1fr)] gap-x-3 gap-y-3 border-y border-[var(--inno-border)] py-4 text-sm">
						<dt className="text-[var(--inno-text-subtle)]">{t("jobs.form.taskType", "任务类型")}</dt>
						<dd className="text-[var(--inno-text)]">
							{t(`jobs.taskTypes.${job.taskType}`)}
							<span className="mx-1.5 text-[var(--inno-text-subtle)]">·</span>
							<span className="text-xs text-[var(--inno-text-subtle)]">
								{isLearning
									? t("jobs.detail.checkInYes", "计入学习打卡")
									: t("jobs.detail.checkInNo", "仅提醒")}
							</span>
						</dd>

						<dt className="text-[var(--inno-text-subtle)]">{t("jobs.form.schedule", "运行时间")}</dt>
						<dd className="space-y-0.5 text-[var(--inno-text)]">
							<div>{humanSchedule}</div>
							<div className="font-mono text-xs text-[var(--inno-text-subtle)]">
								{job.cron} · {job.timezone}
							</div>
						</dd>

						<dt className="text-[var(--inno-text-subtle)]">{t("jobs.detail.nextRun", "下次执行")}</dt>
						<dd className="tabular-nums text-[var(--inno-text)]">{nextLabel}</dd>

						<dt className="text-[var(--inno-text-subtle)]">
							{isLearning
								? t("jobs.form.workspace", "执行工作区")
								: t("jobs.detail.delivery", "送达方式")}
						</dt>
						<dd className={workspaceMissing ? "text-[var(--inno-danger)]" : "text-[var(--inno-text)]"}>
							{isLearning
								? workspaceMissing
									? t("jobs.workspaceMissingShort", "已删除（需重新选择）")
									: workspaceLabel || t("jobs.defaultWorkspaceLabel", "默认工作区")
								: job.channel
									? t("jobs.detail.channelDelivery", "渠道推送：{{channel}}", { channel: job.channel })
									: t("jobs.runs.inApp", "应用内提醒")}
						</dd>

						<dt className="text-[var(--inno-text-subtle)]">{t("jobs.detail.lastRun", "最近执行")}</dt>
						<dd className="flex flex-wrap items-center gap-2">
							<span className={`inline-flex items-center gap-1.5 text-xs ${lastTone.textClass}`}>
								<span className={`h-1.5 w-1.5 rounded-full ${lastTone.dotClass}`} />
								<span>{job.lastRunAt ? formatShortDate(job.lastRunAt, i18n.language, job.timezone) : t("jobs.never", "从未")}</span>
							</span>
							{job.lastError ? (
								<span className="text-xs text-[var(--inno-danger)] [overflow-wrap:anywhere]">{job.lastError}</span>
							) : null}
						</dd>
					</dl>

					<div className="mt-5">
						<h3 className="text-xs font-medium text-[var(--inno-text-subtle)]">
							{isLearning
								? t("jobs.detail.promptHeading", "任务指令")
								: t("jobs.detail.reminderHeading", "提醒内容")}
						</h3>
						<p className="mt-2 whitespace-pre-wrap rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface-muted)]/60 p-3.5 text-sm leading-relaxed text-[var(--inno-text-muted)] [overflow-wrap:anywhere]">
							{job.prompt || job.name}
						</p>
					</div>

					<Button
						variant="link"
						size="xs"
						className="mt-4 gap-1 text-xs"
						onClick={() => onViewHistory(job)}
					>
						<History size={13} aria-hidden="true" />
						<span>{t("jobs.detail.viewHistory", "查看执行记录")}</span>
						<ChevronRight size={13} aria-hidden="true" />
					</Button>
				</div>

				<div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--inno-border)] px-6 py-3.5">
					<Button variant="ghost" size="sm" shape="pill" onClick={() => onEdit(job)}>
						<Pencil size={14} aria-hidden="true" />
						<span>{t("jobs.actions.editJob", "编辑任务")}</span>
					</Button>
					<div className="flex items-center gap-2">
						{isLearning && actionableOccurrence ? (
							<Button
								variant="secondary"
								size="sm"
								shape="pill"
								disabled={isRunning || isSkipping}
								onClick={() => onSkip(job, actionableOccurrence)}
							>
								{isSkipping ? <Spinner size={12} /> : <SkipForward size={13} aria-hidden="true" />}
								<span>{t("jobs.actions.skipToday", "跳过本次")}</span>
							</Button>
						) : null}
						<Button
							variant="primary"
							size="sm"
							shape="pill"
							disabled={isRunning || Boolean(workspaceMissing)}
							onClick={() => onRun(job)}
						>
							{isRunning ? <Spinner size={12} /> : <Play size={13} aria-hidden="true" />}
							<span>{isRunning ? t("jobs.actions.running", "运行中…") : t("jobs.actions.run", "立即运行")}</span>
						</Button>
					</div>
				</div>
			</div>
		</Dialog>
	);
}
