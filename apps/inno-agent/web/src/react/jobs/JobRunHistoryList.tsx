import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { JobRunRecord, ScheduledJob } from "../../types/jobs.js";
import { Button, JobRunHistorySkeleton, Spinner } from "../ui/index.js";
import {
	formatDuration,
	formatRelativeDayLabel,
	formatShortTime,
	getJobStatusTone,
	JOB_TASK_TYPE_ICONS,
	localDateKey,
	localTodayKey,
} from "./job-meta.js";

interface JobRunHistoryListProps {
	runs: readonly JobRunRecord[];
	jobs: readonly ScheduledJob[];
	isLoading: boolean;
	pageSize?: number;
	onSelectRun: (run: JobRunRecord) => void;
	onClearFilters?: () => void;
}

export function JobRunHistoryList({
	runs,
	jobs,
	isLoading,
	pageSize = 30,
	onSelectRun,
	onClearFilters,
}: JobRunHistoryListProps) {
	const { t, i18n } = useTranslation();
	const isZh = i18n.language.toLowerCase().startsWith("zh");
	const [visibleCount, setVisibleCount] = useState(pageSize);

	if (isLoading && runs.length === 0) {
		return <JobRunHistorySkeleton />;
	}

	if (runs.length === 0) {
		return (
			<div className="flex flex-col items-center justify-center gap-2 py-16 text-center text-xs text-[var(--inno-text-subtle)]">
				<span>{t("jobs.runs.empty", "还没有执行记录")}</span>
				{onClearFilters ? (
					<Button variant="link" size="xs" onClick={onClearFilters}>
						{t("jobs.actions.clearFilters", "清空筛选")}
					</Button>
				) : null}
			</div>
		);
	}

	const jobById = new Map(jobs.map((job) => [job.id, job]));
	const todayKey = localTodayKey();
	const displayed = runs.slice(0, visibleCount);
	const hasMore = runs.length > visibleCount;

	return (
		<div>
			<div className="divide-y divide-[var(--inno-border)]">
				{displayed.map((run) => {
					const job = jobById.get(run.jobId);
					const tone = getJobStatusTone(run.status === "skipped" ? "skipped" : run.status);
					const statusLabel = run.status === "success"
						? t("jobs.runs.statusSuccess", "成功")
						: run.status === "error"
							? t("jobs.runs.statusError", "失败")
							: run.status === "running"
								? t("jobs.runs.statusRunning", "运行中")
								: t("jobs.runs.statusSkipped", "已跳过");
					const triggerLabel = run.trigger === "manual"
						? t("jobs.runs.triggerManual", "手动")
						: run.trigger === "api"
							? "API"
							: t("jobs.runs.triggerScheduled", "定时");
					const dayLabel = formatRelativeDayLabel(localDateKey(new Date(run.startedAt)), todayKey, t, isZh);
					const timeLabel = formatShortTime(run.startedAt);
					const detail = run.error || run.outputPreview;
					const iconSrc = JOB_TASK_TYPE_ICONS[job?.taskType ?? "custom_prompt"];

					return (
						<Button
							key={run.id}
							variant="ghost"
							size="sm"
							onClick={() => onSelectRun(run)}
							className="group flex h-auto min-h-[70px] w-full items-center justify-start gap-3 rounded-xl px-2 py-3 text-left whitespace-normal enabled:hover:bg-[var(--inno-surface-muted)]/60 @[620px]/jobs:gap-4 @[620px]/jobs:px-3"
						>
							<img
								src={iconSrc}
								alt=""
								width={34}
								height={34}
								aria-hidden="true"
								className="h-8 w-8 shrink-0 select-none object-contain @[620px]/jobs:h-9 @[620px]/jobs:w-9"
							/>

							<span className="min-w-0 flex-1">
								<span className="block truncate text-sm font-medium text-[var(--inno-text)]">{run.jobName}</span>
								<span className="mt-0.5 block truncate text-xs font-normal text-[var(--inno-text-subtle)]">
									{triggerLabel}
									{run.pushedToChannel ? ` · ${run.pushedToChannel}` : run.pushSkippedReason ? ` · ${t("jobs.runs.pushSkippedShort", "未推送")}` : ""}
									{detail ? ` · ${detail}` : ""}
								</span>
							</span>

							<span className="hidden w-24 shrink-0 text-right text-xs font-normal tabular-nums text-[var(--inno-text-subtle)] @[620px]/jobs:block">
								{dayLabel} {timeLabel}
							</span>

							<span className="hidden w-16 shrink-0 text-right text-xs font-normal tabular-nums text-[var(--inno-text-subtle)] @[760px]/jobs:block">
								{formatDuration(run.durationMs, isZh)}
							</span>

							<span className={`inline-flex shrink-0 items-center justify-end gap-1.5 whitespace-nowrap text-xs font-normal @[620px]/jobs:w-16 ${tone.textClass}`}>
								{run.status === "running" ? (
									<Spinner size={12} />
								) : (
									<span aria-hidden="true" className={`hidden h-1.5 w-1.5 rounded-full @[620px]/jobs:inline-block ${tone.dotClass}`} />
								)}
								<span>{statusLabel}</span>
							</span>

							<ChevronRight
								size={14}
								aria-hidden="true"
								className="shrink-0 text-[var(--inno-text-subtle)] opacity-60 transition-opacity group-hover:opacity-100"
							/>
						</Button>
					);
				})}
			</div>

			{hasMore ? (
				<div className="mt-4 flex justify-center">
					<Button
						variant="ghost"
						size="sm"
						shape="pill"
						onClick={() => setVisibleCount((prev) => prev + pageSize)}
					>
						<span>{t("jobs.runs.loadMore", "加载更多")}</span>
						<ChevronDown size={14} aria-hidden="true" />
					</Button>
				</div>
			) : null}
		</div>
	);
}
