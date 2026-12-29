import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Check, Copy, X } from "lucide-react";
import type { JobRunRecord } from "../../types/jobs.js";
import { Button, Dialog, IconButton } from "../ui/index.js";

interface JobRunDetailDialogProps {
	run: JobRunRecord | null;
	onClose: () => void;
}

function formatFullTime(iso?: string): string {
	if (!iso) return "-";
	try {
		return new Date(iso).toLocaleString("zh-CN", {
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
			hour12: false,
		});
	} catch {
		return iso;
	}
}

function formatDuration(ms?: number): string {
	if (ms == null) return "-";
	if (ms < 1000) return `${ms} ms`;
	return `${(ms / 1000).toFixed(1)} s`;
}

export function JobRunDetailDialog({ run, onClose }: JobRunDetailDialogProps) {
	const { t } = useTranslation();
	const [copied, setCopied] = useState(false);

	if (!run) return null;

	const statusLabel = run.status === "success"
		? t("jobs.runs.statusSuccess", "成功")
		: run.status === "error"
			? t("jobs.runs.statusError", "失败")
			: run.status === "running"
				? t("jobs.runs.statusRunning", "运行中")
				: t("jobs.runs.statusSkipped", "已跳过");
	const statusClass = run.status === "success"
		? "text-[var(--inno-success)]"
		: run.status === "error"
			? "text-[var(--inno-danger)]"
			: run.status === "running"
				? "text-[var(--inno-accent)]"
				: "text-[var(--inno-text-subtle)]";
	const dotClass = run.status === "success"
		? "bg-[var(--inno-success)]"
		: run.status === "error"
			? "bg-[var(--inno-danger)]"
			: run.status === "running"
				? "bg-[var(--inno-accent)]"
				: "bg-[var(--inno-text-subtle)]";
	const triggerLabel = run.trigger === "manual"
		? t("jobs.runs.triggerManual", "手动")
		: run.trigger === "api"
			? "API"
			: t("jobs.runs.triggerScheduled", "定时");
	const copyText = run.error || run.outputPreview || "";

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
				{/* Header */}
				<div className="flex items-center justify-between gap-3 px-6 pb-2 pt-5">
					<div className="flex min-w-0 items-center gap-2">
						<span className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`} />
						<h3 className="truncate text-base font-semibold tracking-tight text-[var(--inno-text)]">{run.jobName}</h3>
						<span className={`shrink-0 text-xs font-medium ${statusClass}`}>{statusLabel}</span>
					</div>
					<IconButton size="xs" shape="pill" aria-label={t("common.close", "关闭")} onClick={onClose}>
						<X size={15} />
					</IconButton>
				</div>

				{/* Body */}
				<div className="inno-stable-scroll flex-1 space-y-4 overflow-y-auto px-6 py-3">
					{/* 元信息网格 */}
					<div className="grid grid-cols-2 gap-x-4 gap-y-2.5 rounded-lg bg-[var(--inno-surface-muted)] px-3.5 py-3 text-xs sm:grid-cols-3">
						<div>
							<div className="text-[var(--inno-text-subtle)]">{t("jobs.runs.triggerLabel", "触发方式")}</div>
							<div className="mt-0.5 font-medium text-[var(--inno-text)]">{triggerLabel}</div>
						</div>
						<div>
							<div className="text-[var(--inno-text-subtle)]">{t("jobs.runs.durationLabel", "耗时")}</div>
							<div className="mt-0.5 font-medium tabular-nums text-[var(--inno-text)]">{formatDuration(run.durationMs)}</div>
						</div>
						<div>
							<div className="text-[var(--inno-text-subtle)]">{t("jobs.runs.channelLabel", "推送渠道")}</div>
							<div className="mt-0.5 font-medium text-[var(--inno-text)]">
								{run.pushedToChannel || (run.pushSkippedReason ? t("jobs.runs.pushSkipped", "未推送（{{reason}}）", { reason: run.pushSkippedReason }) : t("jobs.runs.inApp", "应用内"))}
							</div>
						</div>
						<div className="col-span-2 sm:col-span-2">
							<div className="text-[var(--inno-text-subtle)]">{t("jobs.runs.startedAtLabel", "开始时间")}</div>
							<div className="mt-0.5 font-mono tabular-nums text-[var(--inno-text)]">{formatFullTime(run.startedAt)}</div>
						</div>
						{run.finishedAt ? (
							<div>
								<div className="text-[var(--inno-text-subtle)]">{t("jobs.runs.finishedAtLabel", "结束时间")}</div>
								<div className="mt-0.5 font-mono tabular-nums text-[var(--inno-text)]">{formatFullTime(run.finishedAt)}</div>
							</div>
						) : null}
					</div>

					{/* 错误信息 */}
					{run.error ? (
						<div className="space-y-1.5">
							<div className="text-xs font-medium text-[var(--inno-danger)]">{t("jobs.runs.errorLabel", "错误信息")}</div>
							<pre className="whitespace-pre-wrap break-words rounded-lg border border-[var(--inno-danger)]/25 bg-[var(--inno-surface-muted)] p-3 font-mono text-xs leading-relaxed text-[var(--inno-danger)]">
								{run.error}
							</pre>
						</div>
					) : null}

					{/* 输出内容 */}
					{run.outputPreview ? (
						<div className="space-y-1.5">
							<div className="text-xs font-medium text-[var(--inno-text-muted)]">{t("jobs.runs.outputLabel", "执行输出")}</div>
							<div className="whitespace-pre-wrap break-words rounded-lg border border-[var(--inno-border)] bg-[var(--inno-surface)] p-3.5 text-sm leading-relaxed text-[var(--inno-text)]">
								{run.outputPreview}
							</div>
						</div>
					) : !run.error ? (
						<div className="py-4 text-center text-xs text-[var(--inno-text-subtle)]">{t("jobs.runs.noOutput", "暂无输出内容")}</div>
					) : null}
				</div>

				{/* Footer */}
				<div className="flex items-center justify-between gap-2 px-6 pb-5 pt-3">
					<span className="truncate font-mono text-xs text-[var(--inno-text-subtle)]">ID: {run.id}</span>
					<div className="flex shrink-0 items-center gap-2">
						{copyText ? (
							<Button variant="secondary" size="xs" shape="pill" onClick={() => void handleCopy()}>
								{copied ? <Check size={13} /> : <Copy size={13} />}
								<span>{copied ? t("common.copied", "已复制") : t("jobs.runs.copyOutput", "复制内容")}</span>
							</Button>
						) : null}
						<Button variant="primary" size="xs" shape="pill" onClick={onClose}>
							{t("common.close", "关闭")}
						</Button>
					</div>
				</div>
			</div>
		</Dialog>
	);
}
