import type {
	GoalType,
	KnowledgeState,
	KnowledgeStateLabel,
	LearnerPreferences,
	LearnerProfile,
	LearningDirection,
	ReviewQueueAction,
} from "../../types/learner.js";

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
	concept_explained: { label: "概念讲解", tone: "accent" },
	exercise_attempt: { label: "练习尝试", tone: "warning" },
	learning_evidence: { label: "学习进展", tone: "success" },
	self_assessed: { label: "掌握度自评", tone: "accent" },
	feedback_received: { label: "学习反馈", tone: "neutral" },
	milestone_reached: { label: "阶段里程碑", tone: "success" },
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
	// Keep progress bars vivid and clean in both light and dark themes:
	// low mastery uses a crisp coral-amber blend instead of muddy dark brown.
	if (mastery >= 0.8) return "var(--inno-success)";
	if (mastery >= 0.5) return "var(--inno-accent)";
	return "color-mix(in srgb, var(--inno-danger) 58%, var(--inno-warning))";
}

const PREFERENCE_LABELS_ZH: Record<string, string> = {
	// explanation_style
	example_first: "例子优先",
	code_first: "代码优先",
	theory_first: "理论优先",
	visual: "图示优先",
	analogy_first: "类比优先",
	step_by_step: "循序渐进",
	concise: "精炼直给",
	first_principles: "第一性原理",
	conceptual_overview: "先看全局框架",
	data_case_driven: "数据案例驱动",
	hands_on_first: "动手实践优先",
	project_first: "项目驱动优先",
	// practice_style
	small_steps: "小步练习",
	bite_sized_units: "碎片化练习",
	immediate_feedback: "即时反馈",
	spaced_repetition: "间隔复习",
	project_based: "项目实战",
	hands_on: "动手实操",
	interactive_quiz: "互动测验",
	active_recall: "主动回忆",
	discovery_learning: "探索式学习",
	learn_by_building: "边做边学",
	moderate_sessions: "适中单次时长",
	// feedback_tone
	direct: "直接坦诚",
	encouraging: "鼓励引导",
	socratic: "苏格拉底式提问",
	gentle: "温和耐心",
	strict: "严格把关",
	analytical: "客观分析",
	// avoid
	dry_syntax_drills: "枯燥语法刷题",
	long_lectures: "冗长说教",
	jargon_overload: "术语堆砌",
	spoilers: "直接给答案",
	rote_memorization: "死记硬背",
	over_simplification: "过度简化",
	wall_of_text: "大段纯文字",
	deep_math_without_context: "脱离语境的深奥数学推导",
	abstract_theory_without_examples: "缺少例子的抽象理论",
	passive_reading: "纯被动阅读",
	too_much_theory: "过多理论堆砌",
	long_explanations: "过长解释",
	unexplained_jargon: "未解释的专业术语",
	repetitive_drills: "机械重复刷题",
	skipping_basics: "跳过基础步骤",
};

const PREFERENCE_LABELS_EN: Record<string, string> = {
	example_first: "Examples first",
	code_first: "Code first",
	theory_first: "Theory first",
	visual: "Visual diagrams",
	analogy_first: "Analogies first",
	step_by_step: "Step by step",
	concise: "Concise",
	first_principles: "First principles",
	conceptual_overview: "Big picture first",
	small_steps: "Small steps",
	bite_sized_units: "Bite-sized units",
	immediate_feedback: "Immediate feedback",
	spaced_repetition: "Spaced repetition",
	project_based: "Project-based",
	hands_on: "Hands-on",
	interactive_quiz: "Interactive quiz",
	active_recall: "Active recall",
	direct: "Direct",
	encouraging: "Encouraging",
	socratic: "Socratic questioning",
	gentle: "Gentle",
	strict: "Strict",
	analytical: "Analytical",
	dry_syntax_drills: "Dry syntax drills",
	long_lectures: "Long lectures",
	jargon_overload: "Jargon overload",
	spoilers: "Direct spoilers",
	rote_memorization: "Rote memorization",
	over_simplification: "Over-simplification",
	wall_of_text: "Walls of text",
	deep_math_without_context: "Deep math without context",
};

export const PREFERENCE_PRESETS: Record<
	"explanation_style" | "practice_style" | "feedback_tone" | "avoid",
	readonly string[]
> = {
	explanation_style: ["example_first", "code_first", "theory_first", "visual", "step_by_step", "concise"],
	practice_style: ["small_steps", "bite_sized_units", "immediate_feedback", "spaced_repetition", "project_based"],
	feedback_tone: ["direct", "encouraging", "socratic", "gentle"],
	avoid: ["dry_syntax_drills", "long_lectures", "jargon_overload", "rote_memorization", "spoilers"],
};

function humanizeSnakeToken(token: string): string {
	const upperTokens = new Set(["ai", "ml", "dl", "llm", "nlp", "cv", "sql", "css", "html", "api", "http", "ui", "ux", "ts", "js", "cpp", "cet4", "cet6", "ielts", "toefl"]);
	return token
		.split(/[_-]+/)
		.filter(Boolean)
		.map((part) => {
			const lower = part.toLowerCase();
			if (upperTokens.has(lower)) return lower.toUpperCase();
			return part.charAt(0).toUpperCase() + part.slice(1);
		})
		.join(" ");
}

export function formatPreferenceLabel(raw: string, language = "zh"): string {
	const key = raw.trim();
	if (!key) return raw;
	const isZh = language.toLowerCase().startsWith("zh");
	const dict = isZh ? PREFERENCE_LABELS_ZH : PREFERENCE_LABELS_EN;
	const mapped = dict[key.toLowerCase()];
	if (mapped) return mapped;
	if (/^[a-z0-9]+([_-][a-z0-9]+)+$/i.test(key)) {
		return humanizeSnakeToken(key);
	}
	return key;
}

const DOMAIN_SEGMENT_ZH: Record<string, string> = {
	programming: "编程",
	coding: "编程",
	python: "Python",
	javascript: "JavaScript",
	typescript: "TypeScript",
	rust: "Rust",
	go: "Go",
	java: "Java",
	cpp: "C++",
	basics: "基础",
	fundamentals: "基础",
	syntax: "语法",
	english: "英语",
	vocabulary: "词汇",
	grammar: "语法",
	reading: "阅读",
	writing: "写作",
	listening: "听力",
	speaking: "口语",
	math: "数学",
	mathematics: "数学",
	algebra: "代数",
	linear_algebra: "线性代数",
	calculus: "微积分",
	probability: "概率统计",
	statistics: "统计学",
	deep_learning: "深度学习",
	machine_learning: "机器学习",
	ai: "AI",
	llm: "大模型",
	algorithms: "算法",
	data_structures: "数据结构",
	system_design: "系统设计",
	database: "数据库",
	databases: "数据库",
	frontend: "前端",
	backend: "后端",
	network: "计算机网络",
	networking: "计算机网络",
	os: "操作系统",
	operating_system: "操作系统",
	general: "通用",
};

const DOMAIN_SEGMENT_EN: Record<string, string> = {
	programming: "Programming",
	python: "Python",
	javascript: "JavaScript",
	typescript: "TypeScript",
	basics: "Basics",
	fundamentals: "Fundamentals",
	english: "English",
	vocabulary: "Vocabulary",
	grammar: "Grammar",
	math: "Math",
	algebra: "Algebra",
	deep_learning: "Deep Learning",
	machine_learning: "Machine Learning",
	algorithms: "Algorithms",
	data_structures: "Data Structures",
	system_design: "System Design",
};

/**
 * Convert raw namespace/snake_case domain identifiers (e.g. `english.vocabulary`,
 * `programming.python`, `deep_learning`) into readable labels while keeping
 * custom natural-language domain names intact.
 */
export function formatDomainLabel(raw?: string, language = "zh"): string {
	const value = (raw ?? "").trim();
	if (!value) return "";
	// Already contains CJK characters — return as-is.
	if (/[\u4e00-\u9fff]/.test(value)) return value;
	const isZh = language.toLowerCase().startsWith("zh");
	const dict = isZh ? DOMAIN_SEGMENT_ZH : DOMAIN_SEGMENT_EN;
	const segments = value.split(/[./]+/).filter(Boolean);
	if (segments.length === 0) return value;
	const mapped = segments.map((seg) => {
		const lower = seg.toLowerCase();
		if (dict[lower]) return dict[lower];
		return humanizeSnakeToken(seg);
	});
	return mapped.join(" · ");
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

export function stateLabelTone(label?: KnowledgeStateLabel): BadgeTone {
	switch (label) {
		case "misconception":
			return "danger";
		case "review_due":
			return "warning";
		case "fragile":
			return "accent";
		case "stable":
			return "success";
		default:
			return "neutral";
	}
}

export function reviewActionTone(action: ReviewQueueAction): BadgeTone {
	switch (action) {
		case "repair":
			return "danger";
		case "retrieve":
			return "warning";
		case "transfer":
			return "success";
		case "diagnose":
			return "accent";
		default:
			return "neutral";
	}
}

export const BIO_MAX_LENGTH = 160;

export function joinProfileSummary(bio: string, rawRecordLines: string[] = []): string {
	return [bio.trim(), ...rawRecordLines].filter(Boolean).join("\n");
}

export const PREFERENCE_KEYS: readonly (keyof LearnerPreferences)[] = [
	"explanation_style",
	"practice_style",
	"feedback_tone",
	"avoid",
];

export function arePreferencesEqual(a: LearnerPreferences, b: LearnerPreferences): boolean {
	return PREFERENCE_KEYS.every((key) => {
		const left = a[key];
		const right = b[key];
		return left.length === right.length && left.every((val, idx) => val === right[idx]);
	});
}

export function compactDirectionPreferences(
	dirPrefs?: Partial<LearnerPreferences> | null,
	globalPrefs?: LearnerPreferences,
): Partial<LearnerPreferences> | null {
	if (!dirPrefs) return null;
	const out: Partial<LearnerPreferences> = {};
	let hasAny = false;
	for (const key of PREFERENCE_KEYS) {
		const raw = dirPrefs[key];
		if (!raw || raw.length === 0) continue;
		const cleaned = Array.from(new Set(raw.map((v) => v.trim()).filter(Boolean)));
		if (cleaned.length === 0) continue;
		if (globalPrefs) {
			const g = globalPrefs[key];
			if (cleaned.length === g.length && cleaned.every((v, idx) => v === g[idx])) {
				continue;
			}
		}
		out[key] = cleaned;
		hasAny = true;
	}
	return hasAny ? out : null;
}

export function getDirectionOverrideKeys(
	dirPrefs?: Partial<LearnerPreferences> | null,
	globalPrefs?: LearnerPreferences,
): Array<keyof LearnerPreferences> {
	const compacted = compactDirectionPreferences(dirPrefs, globalPrefs);
	if (!compacted) return [];
	return PREFERENCE_KEYS.filter((key) => (compacted[key]?.length ?? 0) > 0);
}

export function hasDirectionPreferenceOverrides(
	dirPrefs?: Partial<LearnerPreferences> | null,
	globalPrefs?: LearnerPreferences,
): boolean {
	return getDirectionOverrideKeys(dirPrefs, globalPrefs).length > 0;
}

export function resolveEffectivePreferences(
	globalPrefs: LearnerPreferences,
	dirPrefs?: Partial<LearnerPreferences> | null,
): LearnerPreferences {
	return {
		explanation_style:
			dirPrefs?.explanation_style && dirPrefs.explanation_style.length > 0
				? dirPrefs.explanation_style
				: globalPrefs.explanation_style,
		practice_style:
			dirPrefs?.practice_style && dirPrefs.practice_style.length > 0
				? dirPrefs.practice_style
				: globalPrefs.practice_style,
		feedback_tone:
			dirPrefs?.feedback_tone && dirPrefs.feedback_tone.length > 0
				? dirPrefs.feedback_tone
				: globalPrefs.feedback_tone,
		avoid:
			dirPrefs?.avoid && dirPrefs.avoid.length > 0
				? dirPrefs.avoid
				: globalPrefs.avoid,
	};
}

export function arePartialPreferencesEqual(
	a?: Partial<LearnerPreferences> | null,
	b?: Partial<LearnerPreferences> | null,
): boolean {
	const ca = compactDirectionPreferences(a);
	const cb = compactDirectionPreferences(b);
	if (ca === null && cb === null) return true;
	if (ca === null || cb === null) return false;
	return PREFERENCE_KEYS.every((key) => {
		const left = ca[key] ?? [];
		const right = cb[key] ?? [];
		return left.length === right.length && left.every((val, idx) => val === right[idx]);
	});
}

export function matchesDirection(
	concept: Pick<KnowledgeState, "concept_name" | "domain">,
	direction: Pick<LearningDirection, "name" | "domain_keys">,
	language = "zh",
): boolean {
	const domain = (concept.domain ?? "").trim();
	const lowerDomain = domain.toLowerCase();
	if (direction.domain_keys?.some((key) => key.trim().toLowerCase() === lowerDomain)) {
		return true;
	}
	const dirName = direction.name.trim().toLowerCase();
	if (!dirName) return false;
	const domainLabel = formatDomainLabel(domain, language).toLowerCase();
	if (domainLabel === dirName || lowerDomain === dirName) return true;
	if (domainLabel && (domainLabel.includes(dirName) || dirName.includes(domainLabel))) return true;
	return concept.concept_name.toLowerCase().includes(dirName);
}

export function deriveEffectiveDirections(
	profile: LearnerProfile,
	resolveThemeId: (name: string) => string,
	language = "zh",
): LearningDirection[] {
	if (profile.directions && profile.directions.length > 0) {
		return profile.directions;
	}
	const entries: Array<{ name: string; domainKeys: string[]; leaf: string }> = [];
	for (const concept of profile.knowledge_states) {
		const rawDomain = concept.domain?.trim();
		if (!rawDomain) continue;
		const label = formatDomainLabel(rawDomain, language) || rawDomain;
		const lowerLabel = label.toLowerCase();
		const leaf = label.split("·").at(-1)?.trim().toLowerCase() || lowerLabel;

		// Merge overlapping derived domains such as "Python" and "编程 · Python"
		// so learners don't have to guess which duplicate direction holds preferences.
		const existing = entries.find(
			(item) =>
				item.name.toLowerCase() === lowerLabel
				|| item.leaf === leaf,
		);
		if (existing) {
			if (!existing.domainKeys.includes(rawDomain)) existing.domainKeys.push(rawDomain);
			// Prefer the more concise standalone leaf name (e.g. "Python" over "编程 · Python")
			if (label.length < existing.name.length) {
				existing.name = label;
			}
		} else {
			entries.push({ name: label, domainKeys: [rawDomain], leaf });
		}
	}
	const nowIso = profile.updated_at || new Date().toISOString();
	return entries.map((item, idx) => ({
		direction_id: `derived_${idx}_${item.domainKeys[0] ?? "general"}`,
		name: item.name,
		theme_id: resolveThemeId(`${item.name} ${item.domainKeys.join(" ")}`),
		active: true,
		domain_keys: item.domainKeys,
		updated_at: nowIso,
	}));
}
