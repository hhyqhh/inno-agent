import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy, RotateCw, X } from "lucide-react";
import type { JobRunRecord, ScheduledJob } from "../../types/jobs.js";
import { Button, Dialog, IconButton } from "../ui/index.js";
import { formatDuration, formatFullDateTime, getJobStatusTone, JOB_TASK_TYPE_ICONS } from "./job-meta.js";

interface JobRunDetailDialogProps {
	run: JobRunRecord | null;
	job?: ScheduledJob;
	onRetry?: (job: ScheduledJob) => void;
	onClose: () => void;
}

export function JobRunDetailDialog({ run, job, onRetry, onClose }: JobRunDetailDialogProps) {
	const { t, i18n } = useTranslation();
	const isZh = i18n.language.toLowerCase().startsWith("zh");
	const [copied, setCopied] = useState(false);

	if (!run) return null;

	const statusLabel = run.status === "success"
		? t("jobs.runs.statusSuccess", "成功")
		: run.status === "error"
			? t("jobs.runs.statusError", "失败")
			: run.status === "running"
				? t("jobs.runs.statusRunning", "运行中")
				: t("jobs.runs.statusSkipped", "已跳过");
	const tone = getJobStatusTone(run.status === "skipped" ? "skipped" : run.status);
	const triggerLabel = run.trigger === "manual"
		? t("jobs.runs.triggerManual", "手动")
		: run.trigger === "api"
			? "API"
			: t("jobs.runs.triggerScheduled", "定时");
	const copyText = run.error || run.outputPreview || "";
	const taskIcon = JOB_TASK_TYPE_ICONS[job?.taskType ?? "custom_prompt"];

	async function handleCopy() {
		if (!copyText) return;
		try {
			await navigator.clipboard.writeText(copyText);
			setCopied(true);
			setTimeout(() => setCopied(false), 1800);
		} catch {
			// Ignore clipboard failures in restricted contexts.
		}
	}

	return (
		<Dialog
			label={run.jobName}
			onClose={onClose}
			className="m-auto flex max-h-[min(82vh,100%)] w-[min(580px,calc(100vw-32px))] flex-col overflow-hidden rounded-2xl border border-[var(--inno-border)] bg-[var(--inno-background)] p-0 text-[var(--inno-text)] shadow-[var(--inno-shadow-panel)]"
		>
			<div className="flex min-h-0 flex-1 flex-col">
				<div className="flex shrink-0 items-center justify-between gap-3 px-6 pb-2 pt-5">
					<h2 className="text-lg font-semibold text-[var(--inno-text)]">
						{t("jobs.runs.detailTitle", "执行详情")}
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

				<div className="inno-stable-scroll flex-1 space-y-4 overflow-y-auto px-6 py-3">
					<div className="flex items-center gap-3">
						<img
							src={taskIcon}
							alt=""
							width={36}
							height={36}
							aria-hidden="true"
							className="h-9 w-9 shrink-0 select-none object-contain"
						/>
						<span className="min-w-0 flex-1 text-base font-semibold text-[var(--inno-text)] [overflow-wrap:anywhere]">
							{run.jobName}
						</span>
						<span className={`inline-flex shrink-0 items-center gap-1.5 text-xs font-medium ${tone.textClass}`}>
							<span className={`h-1.5 w-1.5 rounded-full ${tone.dotClass}`} />
							<span>{statusLabel}</span>
						</span>
					</div>

					<dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 rounded-xl bg-[var(--inno-surface-muted)] px-4 py-3 text-xs sm:grid-cols-3">
						<div>
							<dt className="text-[var(--inno-text-subtle)]">{t("jobs.runs.triggerLabel", "触发方式")}</dt>
							<dd className="mt-0.5 font-medium text-[var(--inno-text)]">{triggerLabel}</dd>
						</div>
						<div>
							<dt className="text-[var(--inno-text-subtle)]">{t("jobs.runs.durationLabel", "耗时")}</dt>
							<dd className="mt-0.5 font-medium tabular-nums text-[var(--inno-text)]">{formatDuration(run.durationMs, isZh)}</dd>
						</div>
						<div>
							<dt className="text-[var(--inno-text-subtle)]">{t("jobs.runs.channelLabel", "推送渠道")}</dt>
							<dd className="mt-0.5 font-medium text-[var(--inno-text)]">
								{run.pushedToChannel || (run.pushSkippedReason ? t("jobs.runs.pushSkipped", "未推送（{{reason}}）", { reason: run.pushSkippedReason }) : t("jobs.runs.inApp", "应用内"))}
							</dd>
						</div>
						<div className="col-span-2">
							<dt className="text-[var(--inno-text-subtle)]">{t("jobs.runs.startedAtLabel", "开始时间")}</dt>
							<dd className="mt-0.5 font-mono tabular-nums text-[var(--inno-text)]">{formatFullDateTime(run.startedAt, i18n.language)}</dd>
						</div>
						{run.finishedAt ? (
							<div>
								<dt className="text-[var(--inno-text-subtle)]">{t("jobs.runs.finishedAtLabel", "结束时间")}</dt>
								<dd className="mt-0.5 font-mono tabular-nums text-[var(--inno-text)]">{formatFullDateTime(run.finishedAt, i18n.language)}</dd>
							</div>
						) : null}
					</dl>

					{run.error ? (
						<div className="space-y-1.5">
							<div className="text-xs font-medium text-[var(--inno-danger)]">{t("jobs.runs.errorLabel", "错误信息")}</div>
							<pre className="whitespace-pre-wrap break-words rounded-xl border border-[var(--inno-danger-border)] bg-[var(--inno-surface-muted)] p-3 font-mono text-xs leading-relaxed text-[var(--inno-danger)]">
								{run.error}
							</pre>
						</div>
					) : null}

					{run.outputPreview ? (
						<div className="space-y-1.5">
							<div className="text-xs font-medium text-[var(--inno-text-muted)]">{t("jobs.runs.outputLabel", "执行输出")}</div>
							<div className="whitespace-pre-wrap break-words rounded-xl border border-[var(--inno-border)] bg-[var(--inno-surface)] p-3.5 text-sm leading-relaxed text-[var(--inno-text)]">
								{run.outputPreview}
							</div>
						</div>
					) : !run.error ? (
						<div className="py-4 text-center text-xs text-[var(--inno-text-subtle)]">{t("jobs.runs.noOutput", "暂无输出内容")}</div>
					) : null}
				</div>

				<div className="flex items-center justify-between gap-2 border-t border-[var(--inno-border)] px-6 py-3.5">
					<span className="truncate font-mono text-xs text-[var(--inno-text-subtle)]">ID: {run.id}</span>
					<div className="flex shrink-0 items-center gap-2">
						{copyText ? (
							<Button variant="secondary" size="sm" shape="pill" onClick={() => void handleCopy()}>
								{copied ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
								<span>{copied ? t("common.copied", "已复制") : t("jobs.runs.copyOutput", "复制内容")}</span>
							</Button>
						) : null}
						{run.status === "error" && job && onRetry ? (
							<Button
								variant="primary"
								size="sm"
								shape="pill"
								onClick={() => {
									onClose();
									onRetry(job);
								}}
							>
								<RotateCw size={13} aria-hidden="true" />
								<span>{t("jobs.checkIn.retry", "重试")}</span>
							</Button>
						) : (
							<Button variant="primary" size="sm" shape="pill" onClick={onClose}>
								<span>{t("common.close", "关闭")}</span>
							</Button>
						)}
					</div>
				</div>
			</div>
		</Dialog>
	);
}
