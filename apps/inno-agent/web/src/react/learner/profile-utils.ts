import type { GoalType } from "../../types/learner.js";

export const GOAL_TYPES: GoalType[] = ["skill", "concept", "project", "exam", "habit"];

export type PriorityTier = "high" | "medium" | "low";
export const PRIORITY_VALUES: Record<PriorityTier, number> = {
	high: 0.9,
	medium: 0.6,
	low: 0.3,
};

export type MasteryTier = "beginner" | "familiar" | "proficient" | "mastered";
export const MASTERY_LEVELS: readonly { id: MasteryTier; value: number }[] = [
	{ id: "beginner", value: 0.25 },
	{ id: "familiar", value: 0.5 },
	{ id: "proficient", value: 0.75 },
	{ id: "mastered", value: 0.95 },
];

export type BadgeTone = "accent" | "success" | "warning" | "danger" | "neutral";

export interface ParsedRecord {
	raw: string;
	content: string;
	eventType?: string;
	date?: string;
}

export const EVENT_TYPE_LABELS: Record<string, { label: string; tone: BadgeTone }> = {
	goal_declared: { label: "设定目标", tone: "accent" },
	preference_stated: { label: "表达偏好", tone: "neutral" },
	exercise_attempt: { label: "练习尝试", tone: "warning" },
	learning_evidence: { label: "学习进展", tone: "success" },
	misconception_detected: { label: "发现易错点", tone: "danger" },
	misconception_repaired: { label: "纠正易错点", tone: "success" },
	review_completed: { label: "完成复习", tone: "success" },
};

export function splitProfileSummary(summary: string): {
	bio: string;
	records: ParsedRecord[];
	rawRecordLines: string[];
} {
	const lines = summary.split(/\r?\n/);
	const bioLines: string[] = [];
	const rawRecordLines: string[] = [];
	const records: ParsedRecord[] = [];

	for (const line of lines) {
		const trimmed = line.trim();
		if (/^最近记录[:：]/.test(trimmed)) {
			rawRecordLines.push(trimmed);
			const body = trimmed.replace(/^最近记录[:：]\s*/, "");
			// 匹配末尾括号中的 (event_type, YYYY-MM-DD) 或 （event_type，YYYY-MM-DD）
			const match = body.match(/^(.*?)[（(]\s*([a-zA-Z0-9_-]+)\s*[,，]\s*([0-9-]+)\s*[）)][。.]?$/);
			if (match) {
				records.push({
					raw: trimmed,
					content: match[1].trim(),
					eventType: match[2].trim(),
					date: match[3].trim(),
				});
			} else {
				records.push({ raw: trimmed, content: body.replace(/[。.]$/, "") });
			}
		} else if (trimmed.length > 0 || bioLines.length > 0) {
			bioLines.push(line);
		}
	}

	return {
		bio: bioLines.join("\n").trim(),
		records,
		rawRecordLines,
	};
}

export function formatDate(iso?: string): string {
	if (!iso) return "-";
	try {
		return new Date(iso).toLocaleString("zh-CN", {
			month: "short",
			day: "numeric",
			hour: "2-digit",
			minute: "2-digit",
		});
	} catch {
		return iso;
	}
}

export function isReviewDue(iso?: string): boolean {
	if (!iso) return false;
	const ts = new Date(iso).getTime();
	return !Number.isNaN(ts) && ts <= Date.now();
}

export function closestMasteryTier(mastery: number): MasteryTier {
	return MASTERY_LEVELS.reduce((best, cur) =>
		Math.abs(cur.value - mastery) < Math.abs(best.value - mastery) ? cur : best,
	).id;
}

export function masteryBarColor(mastery: number): string {
	if (mastery >= 0.8) return "color-mix(in srgb, var(--inno-success) 74%, var(--inno-text))";
	if (mastery >= 0.5) return "color-mix(in srgb, var(--inno-accent) 76%, var(--inno-text))";
	return "color-mix(in srgb, var(--inno-warning) 80%, var(--inno-text))";
}

export function toneBadgeClass(tone: BadgeTone): string {
	switch (tone) {
		case "accent":
			return "bg-[color-mix(in_srgb,var(--inno-accent)_10%,transparent)] text-[color-mix(in_srgb,var(--inno-accent)_88%,var(--inno-text))]";
		case "success":
			return "bg-[color-mix(in_srgb,var(--inno-success)_12%,transparent)] text-[color-mix(in_srgb,var(--inno-success)_82%,var(--inno-text))]";
		case "warning":
			return "bg-[color-mix(in_srgb,var(--inno-warning)_13%,transparent)] text-[color-mix(in_srgb,var(--inno-warning)_84%,var(--inno-text))]";
		case "danger":
			return "bg-[color-mix(in_srgb,var(--inno-danger)_11%,transparent)] text-[color-mix(in_srgb,var(--inno-danger)_84%,var(--inno-text))]";
		default:
			return "bg-[var(--inno-surface-muted)] text-[var(--inno-text-muted)]";
	}
}
