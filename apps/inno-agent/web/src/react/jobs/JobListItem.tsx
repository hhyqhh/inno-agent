import { useTranslation } from "react-i18next";
import { Pencil, Play, Trash2 } from "lucide-react";
import { requiresCheckIn, type ScheduledJob } from "../../types/jobs.js";
import type { CheckInJobStatus } from "../../../../src/shared/checkin-contract.js";
import { Button, IconButton, Switch } from "../ui/index.js";
import { Spinner } from "../ui/Spinner.js";

interface JobListItemProps {
	job: ScheduledJob;
	humanSchedule: string;
	workspaceLabel?: string;
	workspaceMissing?: boolean;
	todayPlanJob?: CheckInJobStatus;
	isRunning: boolean;
	onRun: (job: ScheduledJob) => void;
	onEdit: (job: ScheduledJob) => void;
	onToggle: (job: ScheduledJob, enabled: boolean) => void;
	onDelete: (job: ScheduledJob) => void;
}

function formatShortDate(iso?: string): string {
	if (!iso) return "";
	try {
		return new Date(iso).toLocaleString("zh-CN", {
			month: "numeric",
			day: "numeric",
			hour: "2-digit",
			minute: "2-digit",
			hour12: false,
		});
	} catch {
		return iso;
	}
}

export function JobListItem({
	job,
	humanSchedule,
	workspaceLabel,
	workspaceMissing,
	todayPlanJob,
	isRunning,
	onRun,
	onEdit,
	onToggle,
	onDelete,
}: JobListItemProps) {
	const { t } = useTranslation();
	const isLearning = requiresCheckIn(job.taskType);
	const requiredOccurrences = todayPlanJob?.occurrences.filter((occ) => occ.status !== "skipped") ?? [];
	const completedCount = requiredOccurrences.filter((occ) => occ.status === "success").length;
	const todayDone = Boolean(todayPlanJob) && requiredOccurrences.length > 0 && completedCount === requiredOccurrences.length;
	const todayFailed = requiredOccurrences.some((occ) => occ.status === "error");

	const dotColor = job.lastStatus === "success"
		? "bg-[var(--inno-success)]"
		: job.lastStatus === "error"
			? "bg-[var(--inno-danger)]"
			: "bg-[var(--inno-text-subtle)]";

	return (
		<div
			className={`flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 transition-colors hover:bg-[var(--inno-surface-raised)] ${
				job.enabled ? "" : "opacity-60"
			}`}
		>
			<div className="min-w-0 flex-1 space-y-1">
				<div className="flex min-w-0 flex-wrap items-center gap-1.5">
					<span className="truncate text-sm font-medium text-[var(--inno-text)]">{job.name}</span>
					{isLearning ? (
						todayDone ? (
							<span className="text-xs text-[var(--inno-success)]">· 今日已打卡</span>
						) : todayFailed ? (
							<span className="text-xs text-[var(--inno-danger)]">· 今日执行失败</span>
						) : (
							<span className="text-xs text-[var(--inno-text-subtle)]">· 计入打卡</span>
						)
					) : null}
				</div>

				<div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-[var(--inno-text-subtle)]">
					<span>{humanSchedule}</span>
					<code className="font-mono text-xs">{job.cron}</code>
					<span>下次：{job.enabled ? (job.nextRunAt ? formatShortDate(job.nextRunAt) : "-") : "已暂停"}</span>
					{isLearning ? (
						workspaceMissing ? (
							<span className="text-[var(--inno-danger)]">工作区：已删除（需重新选择）</span>
						) : (
							<span>工作区：{workspaceLabel || "默认工作区"}</span>
						)
					) : null}
					{job.channel ? <span>推送：{job.channel}</span> : null}
					<span className="inline-flex items-center gap-1.5">
						<span className={`h-1.5 w-1.5 rounded-full ${dotColor}`} />
						上次：{job.lastRunAt ? formatShortDate(job.lastRunAt) : t("jobs.never")}
					</span>
				</div>
			</div>

			<div className="flex shrink-0 items-center gap-1.5">
				<Button
					variant="secondary"
					size="xs"
					shape="pill"
					disabled={isRunning}
					title={t("jobs.actions.run")}
					onClick={() => onRun(job)}
					className="whitespace-nowrap"
				>
					{isRunning ? <Spinner size={12} /> : <Play size={12} />}
					<span>{isRunning ? t("jobs.actions.running") : t("jobs.actions.run")}</span>
				</Button>
				<IconButton
					size="xs"
					aria-label={t("jobs.actions.edit")}
					title={t("jobs.actions.edit")}
					onClick={() => onEdit(job)}
				>
					<Pencil size={13} />
				</IconButton>
				<IconButton
					size="xs"
					aria-label={t("jobs.actions.delete")}
					title={t("jobs.actions.delete")}
					onClick={() => onDelete(job)}
					className="hover:text-[var(--inno-danger)]"
				>
					<Trash2 size={13} />
				</IconButton>
				<div className="ml-1 flex items-center">
					<Switch
						checked={job.enabled}
						aria-label={job.enabled ? t("jobs.actions.disable") : t("jobs.actions.enable")}
						onChange={(checked) => onToggle(job, checked)}
					/>
				</div>
			</div>
		</div>
	);
}
