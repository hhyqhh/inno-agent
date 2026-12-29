import type { TFunction } from "i18next";
import type { CheckInHistoryDay, CheckInStatus } from "../../../../src/shared/checkin-contract.js";
import type { JobRunRecord, ScheduledJob, TaskType } from "../../types/jobs.js";
import type { Frequency, ScheduleSpec } from "../../utils/schedule.js";

const base = import.meta.env?.BASE_URL || "/";
const prefix = base.endsWith("/") ? base : `${base}/`;
const JOB_ICON_DIR = `${prefix}job-icons`;

/** Distinct gradient SVG badge path per task type under `public/job-icons/`. */
export const JOB_TASK_TYPE_ICONS: Readonly<Record<TaskType, string>> = {
	daily_review: `${JOB_ICON_DIR}/daily_review.svg`,
	spaced_review: `${JOB_ICON_DIR}/spaced_review.svg`,
	weekly_summary: `${JOB_ICON_DIR}/weekly_summary.svg`,
	graphify_update: `${JOB_ICON_DIR}/graphify_update.svg`,
	learner_profile_reflection: `${JOB_ICON_DIR}/learner_profile_reflection.svg`,
	check_in_reminder: `${JOB_ICON_DIR}/check_in_reminder.svg`,
	push_reminder: `${JOB_ICON_DIR}/push_reminder.svg`,
	custom_prompt: `${JOB_ICON_DIR}/custom_prompt.svg`,
};

export const JOB_HERO_ART = `${JOB_ICON_DIR}/hero-calendar.svg`;

export const TASK_TYPE_IDS: readonly TaskType[] = [
	"daily_review",
	"weekly_summary",
	"graphify_update",
	"learner_profile_reflection",
	"spaced_review",
	"check_in_reminder",
	"push_reminder",
	"custom_prompt",
];

export interface JobQuickPreset {
	id: string;
	labelKey: string;
	labelFallback: string;
	nameKey: string;
	nameFallback: string;
	taskType: TaskType;
	frequency: Frequency;
	weekdays?: number[];
	hour: number;
	minute: number;
	promptKey: string;
	promptFallback: string;
}

export const QUICK_PRESETS: readonly JobQuickPreset[] = [
	{
		id: "daily_review",
		labelKey: "jobs.presets.dailyReview.label",
		labelFallback: "每日学习复习",
		nameKey: "jobs.presets.dailyReview.name",
		nameFallback: "每日学习复习",
		taskType: "daily_review",
		frequency: "daily",
		hour: 8,
		minute: 30,
		promptKey: "jobs.presets.dailyReview.prompt",
		promptFallback: "汇总昨日笔记中的核心概念，生成 5 道自测题。",
	},
	{
		id: "graphify_update",
		labelKey: "jobs.presets.graphifyUpdate.label",
		labelFallback: "知识图谱更新",
		nameKey: "jobs.presets.graphifyUpdate.name",
		nameFallback: "知识图谱增量更新",
		taskType: "graphify_update",
		frequency: "daily",
		hour: 21,
		minute: 0,
		promptKey: "jobs.presets.graphifyUpdate.prompt",
		promptFallback: "扫描今日新增文档与对话沉淀，增量更新知识图谱节点与关联。",
	},
	{
		id: "weekly_summary",
		labelKey: "jobs.presets.weeklySummary.label",
		labelFallback: "每周复盘周报",
		nameKey: "jobs.presets.weeklySummary.name",
		nameFallback: "每周学习复盘周报",
		taskType: "weekly_summary",
		frequency: "weekly",
		weekdays: [0],
		hour: 20,
		minute: 0,
		promptKey: "jobs.presets.weeklySummary.prompt",
		promptFallback: "总结本周学习进展、攻克难点与下周建议。",
	},
	{
		id: "check_in_reminder",
		labelKey: "jobs.presets.checkInReminder.label",
		labelFallback: "未打卡提醒",
		nameKey: "jobs.presets.checkInReminder.name",
		nameFallback: "晚间未打卡提醒",
		taskType: "check_in_reminder",
		frequency: "daily",
		hour: 21,
		minute: 30,
		promptKey: "jobs.presets.checkInReminder.prompt",
		promptFallback: "今日学习打卡尚未完成，记得抽空完成学习计划。",
	},
];

export function getBrowserTimezone(): string {
	try {
		return Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai";
	} catch {
		return "Asia/Shanghai";
	}
}

function pad2(value: number): string {
	return String(value).padStart(2, "0");
}

export function localDateKey(date: Date, timeZone?: string): string {
	if (timeZone) {
		try {
			const parts = new Intl.DateTimeFormat("en-US", {
				timeZone,
				year: "numeric",
				month: "2-digit",
				day: "2-digit",
			}).formatToParts(date);
			const year = parts.find((p) => p.type === "year")?.value;
			const month = parts.find((p) => p.type === "month")?.value;
			const day = parts.find((p) => p.type === "day")?.value;
			if (year && month && day) return `${year}-${month}-${day}`;
		} catch {
			// Fall back to local runtime timezone below.
		}
	}
	return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function localTodayKey(timeZone?: string): string {
	return localDateKey(new Date(), timeZone);
}

export function parseDateKey(dateKey: string): Date {
	const [y, m, d] = dateKey.split("-").map(Number);
	return new Date(y, (m || 1) - 1, d || 1);
}

export function shiftDateKey(dateKey: string, deltaDays: number): string {
	const [y, m, d] = dateKey.split("-").map(Number);
	const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + deltaDays));
	return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

export function weekdayOfDateKey(dateKey: string): number {
	const [y, m, d] = dateKey.split("-").map(Number);
	return new Date(Date.UTC(y, (m || 1) - 1, d || 1)).getUTCDay();
}

export function formatMonthDay(dateKey: string, isZh: boolean): string {
	const [, m, d] = dateKey.split("-").map(Number);
	return isZh ? `${m}月${d}日` : `${m}/${d}`;
}

export function formatRelativeDayLabel(dateKey: string, todayKey: string, t: TFunction, isZh: boolean): string {
	if (dateKey === todayKey) return t("jobs.relativeDay.today", "今天");
	if (dateKey === shiftDateKey(todayKey, 1)) return t("jobs.relativeDay.tomorrow", "明天");
	if (dateKey === shiftDateKey(todayKey, -1)) return t("jobs.relativeDay.yesterday", "昨天");
	return formatMonthDay(dateKey, isZh);
}

export function formatShortTime(iso: string, timeZone?: string): string {
	try {
		return new Date(iso).toLocaleTimeString("zh-CN", {
			...(timeZone ? { timeZone } : {}),
			hour: "2-digit",
			minute: "2-digit",
			hour12: false,
		});
	} catch {
		return iso;
	}
}

export function formatShortDate(iso?: string, locale = "zh-CN", timeZone?: string): string {
	if (!iso) return "";
	try {
		return new Date(iso).toLocaleString(locale, {
			...(timeZone ? { timeZone } : {}),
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

export function formatFullDateTime(iso?: string, locale = "zh-CN"): string {
	if (!iso) return "-";
	try {
		return new Date(iso).toLocaleString(locale, {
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

export function formatDuration(ms?: number, isZh = true): string {
	if (ms == null) return "-";
	if (ms < 1000) return `${ms} ms`;
	const sec = (ms / 1000).toFixed(1);
	return isZh ? `${sec} 秒` : `${sec}s`;
}

export function isScheduledJobOneShot(job: Pick<ScheduledJob, "cron" | "runAt">): boolean {
	if (job.runAt) return true;
	const fields = (job.cron ?? "").trim().split(/\s+/);
	if (fields.length !== 5) return false;
	const literal = /^\d+$/;
	return literal.test(fields[0]) && literal.test(fields[1]) && literal.test(fields[2]) && literal.test(fields[3]);
}

/** Build a merged `dateKey -> CheckInHistoryDay` map combining live today status and historical days. */
export function buildCheckInHistoryMap(
	history: readonly CheckInHistoryDay[],
	status: CheckInStatus | null,
): Map<string, CheckInHistoryDay> {
	const map = new Map<string, CheckInHistoryDay>();
	for (const day of history) {
		map.set(day.date, day);
	}
	if (status) {
		const occurrences = status.jobs.flatMap((job) => job.occurrences);
		map.set(status.today, {
			date: status.today,
			checkedIn: status.todayCheckedIn,
			checkedInAt: status.checkedInAt,
			completedCount: status.completedCount,
			totalCount: status.requiredCount,
			items: occurrences.map((occ) => ({
				occurrenceId: occ.occurrenceId,
				jobId: occ.jobId,
				jobName: occ.jobName,
				scheduledAt: occ.scheduledAt,
				status: occ.status,
				error: occ.error,
			})),
		});
	}
	return map;
}

/**
 * Pure local next-run preview for structured schedule specs.
 * Returns `null` for `custom` cron expressions so the UI never guesses wrong
 * without a browser-side cron parser.
 */
export function computeLocalNextRunPreview(spec: ScheduleSpec, now: Date = new Date()): Date | null {
	const hour = Math.min(23, Math.max(0, Math.trunc(spec.hour)));
	const minute = Math.min(59, Math.max(0, Math.trunc(spec.minute)));
	if (spec.frequency === "custom") return null;
	if (spec.frequency === "once") {
		if (!/^\d{4}-\d{2}-\d{2}$/.test(spec.date)) return null;
		const [y, m, d] = spec.date.split("-").map(Number);
		const candidate = new Date(y, m - 1, d, hour, minute, 0, 0);
		if (candidate.getFullYear() !== y || candidate.getMonth() !== m - 1 || candidate.getDate() !== d) {
			return null;
		}
		return candidate;
	}
	const base = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute, 0, 0);
	const startOffset = base.getTime() > now.getTime() ? 0 : 1;

	if (spec.frequency === "daily") {
		const d = new Date(base);
		d.setDate(d.getDate() + startOffset);
		return d;
	}
	if (spec.frequency === "weekday") {
		for (let i = startOffset; i < startOffset + 14; i++) {
			const d = new Date(base);
			d.setDate(d.getDate() + i);
			const dow = d.getDay();
			if (dow >= 1 && dow <= 5) return d;
		}
		return null;
	}
	if (spec.frequency === "weekly") {
		const targetDays = new Set(spec.weekdays);
		if (targetDays.size === 0) return null;
		for (let i = startOffset; i < startOffset + 14; i++) {
			const d = new Date(base);
			d.setDate(d.getDate() + i);
			if (targetDays.has(d.getDay())) return d;
		}
		return null;
	}
	if (spec.frequency === "monthly") {
		for (let offsetMonth = 0; offsetMonth <= 12; offsetMonth++) {
			const year = now.getFullYear();
			const month = now.getMonth() + offsetMonth;
			const lastDay = new Date(year, month + 1, 0).getDate();
			const day = spec.day === -1 ? lastDay : spec.day;
			if (day < 1 || day > lastDay) continue;
			const d = new Date(year, month, day, hour, minute, 0, 0);
			if (d.getTime() > now.getTime()) return d;
		}
		return null;
	}
	return null;
}

export function findRunForOccurrence(
	runs: readonly JobRunRecord[],
	occurrenceId: string,
	jobId: string,
): JobRunRecord | undefined {
	return runs.find((run) => run.occurrenceId === occurrenceId)
		?? runs.find((run) => run.jobId === jobId && run.status !== "running");
}

export function getJobStatusTone(status: "success" | "error" | "running" | "next" | "pending" | "paused" | "skipped"): {
	dotClass: string;
	textClass: string;
} {
	switch (status) {
		case "success":
			return { dotClass: "bg-[var(--inno-success)]", textClass: "text-[var(--inno-success)]" };
		case "error":
			return { dotClass: "bg-[var(--inno-danger)]", textClass: "text-[var(--inno-danger)]" };
		case "running":
		case "next":
			return { dotClass: "bg-[var(--inno-accent)]", textClass: "text-[var(--inno-accent)]" };
		default:
			return { dotClass: "bg-[var(--inno-border-strong)]", textClass: "text-[var(--inno-text-subtle)]" };
	}
}
