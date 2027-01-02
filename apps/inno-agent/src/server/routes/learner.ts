import { randomUUID } from "node:crypto";
import { createFixedLearnerClock, parseAsOfTimestamp, systemLearnerClock } from "../../memory/learner/clock.js";
import { loadPrerequisiteEdgesAsync } from "../../memory/learner/prerequisite-store.js";
import {
	loadEventsAsync,
	loadProfileAsync,
	updateProfileLockedAsync,
} from "../../memory/learner/profile-store.js";
import {
	isProjectionStale,
	LEARNER_MODEL_VERSION,
	rebuildLearnerProfileFromEventsAsync,
	recordEvidenceAndProjectAsync,
	recordManualMasteryOverrideAsync,
} from "../../memory/learner/projection-store.js";
import { buildLearnerReviewQueue, summarizeConceptEvidence } from "../../memory/learner/review-policy.js";
import { projectLearnerKnowledge } from "../../memory/learner/state-engine.js";
import { evaluateTeachingEntry } from "../../memory/learner/teaching-entry-gate.js";
import type {
	EvidenceEvaluator,
	EvidenceKind,
	EvidenceResult,
	KnowledgeState,
	LearnerPreferences,
	LearnerProfile,
	LearningDirection,
	LearningGoal,
	Misconception,
} from "../../memory/learner/types.js";
import type { RuntimePaths } from "../../runtime.js";
import { honoJson, parseHonoJsonBody, parseHonoValidatedBody, requireAgent, type HttpApp } from "../hono-helpers.js";
import { JsonObjectSchema } from "../route-schemas.js";

export interface LearnerRouteContext {
	paths: RuntimePaths;
	completePromptOnce?: (
		prompt: string,
		maxTokens?: number,
		timeoutMs?: number,
		thinking?: "lowest",
	) => Promise<string>;
}

// ---------------------------------------------------------------------------
// Helpers moved verbatim from server.ts (P2 route split)
// ---------------------------------------------------------------------------

function clamp01(n: number): number {
	if (!Number.isFinite(n)) return 0;
	if (n < 0) return 0;
	if (n > 1) return 1;
	return n;
}

function clampGeneratedSummary(text: string, maxChars: number): string {
	const normalized = text.replace(/\s+/g, " ").trim();
	if (normalized.length <= maxChars) return normalized;
	const sliced = normalized.slice(0, maxChars);
	const boundary = Math.max(
		sliced.lastIndexOf("。"),
		sliced.lastIndexOf("！"),
		sliced.lastIndexOf("？"),
		sliced.lastIndexOf("；"),
		sliced.lastIndexOf("."),
		sliced.lastIndexOf("!"),
		sliced.lastIndexOf("?"),
	);
	if (boundary >= Math.floor(maxChars * 0.55)) {
		return sliced.slice(0, boundary + 1).trim();
	}
	return `${normalized.slice(0, maxChars - 1).trimEnd()}…`;
}

const VALID_EVIDENCE_KINDS = new Set<EvidenceKind>([
	"exposure",
	"recognition",
	"guided_recall",
	"free_recall",
	"application",
	"transfer",
	"self_report",
	"manual_override",
]);
const VALID_EVIDENCE_RESULTS = new Set<EvidenceResult>(["correct", "partial", "incorrect", "unknown"]);
const VALID_EVIDENCE_EVALUATORS = new Set<EvidenceEvaluator>([
	"deterministic",
	"rubric",
	"model",
	"teacher",
	"self",
]);
const VALID_TEACHING_MODES = new Set(["learning", "direct_task", "urgent"]);

function parsePositiveLimit(raw: string | undefined, defaultValue: number, max: number): number | null {
	if (raw === undefined || raw.trim() === "") return defaultValue;
	const num = Number(raw);
	if (!Number.isInteger(num) || num <= 0) return null;
	return Math.min(max, num);
}

function normalizePreferences(input: Partial<LearnerPreferences>): LearnerPreferences {
	function arr(value: unknown): string[] {
		if (!Array.isArray(value)) return [];
		return Array.from(
			new Set(
				value
					.filter((s): s is string => typeof s === "string")
					.map((s) => s.trim())
					.filter(Boolean),
			),
		);
	}
	return {
		explanation_style: arr(input.explanation_style),
		practice_style: arr(input.practice_style),
		feedback_tone: arr(input.feedback_tone),
		avoid: arr(input.avoid),
	};
}

function normalizeDirectionPreferences(input: Partial<LearnerPreferences>): Partial<LearnerPreferences> | null {
	const full = normalizePreferences(input);
	const compact: Partial<LearnerPreferences> = {};
	let hasAny = false;
	for (const key of ["explanation_style", "practice_style", "feedback_tone", "avoid"] as const) {
		if (full[key].length > 0) {
			compact[key] = full[key];
			hasAny = true;
		}
	}
	return hasAny ? compact : null;
}

function normalizeDirections(input: unknown): LearningDirection[] {
	if (!Array.isArray(input)) return [];
	const seen = new Set<string>();
	const result: LearningDirection[] = [];
	const nowIso = new Date().toISOString();
	for (const raw of input) {
		if (!raw || typeof raw !== "object") continue;
		const item = raw as Partial<LearningDirection>;
		const name = typeof item.name === "string" ? item.name.trim() : "";
		if (!name) continue;
		const dedupeKey = name.toLowerCase();
		if (seen.has(dedupeKey)) continue;
		seen.add(dedupeKey);
		const themeId = typeof item.theme_id === "string" && item.theme_id.trim()
			? item.theme_id.trim()
			: "general";
		const directionId = typeof item.direction_id === "string" && item.direction_id.trim()
			? item.direction_id.trim()
			: `dir_${randomUUID().slice(0, 8)}`;
		const summary = typeof item.summary === "string" && item.summary.trim()
			? item.summary.trim()
			: undefined;
		const domainKeys = Array.isArray(item.domain_keys)
			? Array.from(new Set(item.domain_keys.filter((k): k is string => typeof k === "string" && k.trim().length > 0).map((k) => k.trim())))
			: undefined;
		const preferences = item.preferences && typeof item.preferences === "object"
			? normalizeDirectionPreferences(item.preferences)
			: item.preferences === null
				? null
				: undefined;
		result.push({
			direction_id: directionId,
			name,
			theme_id: themeId,
			active: item.active !== false,
			...(summary ? { summary } : {}),
			...(preferences !== undefined ? { preferences } : {}),
			...(domainKeys && domainKeys.length > 0 ? { domain_keys: domainKeys } : {}),
			updated_at: typeof item.updated_at === "string" && item.updated_at.trim() ? item.updated_at : nowIso,
		});
	}
	return result;
}

export function registerLearnerRoutes(app: HttpApp, ctx: LearnerRouteContext) {
	const { paths } = ctx;

	// --- Learner profile API (L1) ---
	app.get("/api/learner/profile", async (c) => {
		const profile = await loadProfileAsync(paths.learnerDataDir);
		return honoJson(c, 200, profile);
	});

	app.patch("/api/learner/profile", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema) as Partial<LearnerProfile>;
		const profile = await updateProfileLockedAsync(paths.learnerDataDir, (current) => {
			if (typeof body.profile_summary === "string") {
				current.profile_summary = body.profile_summary;
			}
			if (body.hero_theme_id === null || body.hero_theme_id === "" || body.hero_theme_id === "auto") {
				delete current.hero_theme_id;
			} else if (typeof body.hero_theme_id === "string" && body.hero_theme_id.trim()) {
				current.hero_theme_id = body.hero_theme_id.trim();
			}
			if (Array.isArray(body.directions)) {
				current.directions = normalizeDirections(body.directions);
			}
			if (body.preferences && typeof body.preferences === "object") {
				current.preferences = normalizePreferences(body.preferences as Partial<LearnerPreferences>);
			}
			return current;
		});
		return honoJson(c, 200, profile);
	});

	app.post("/api/learner/profile/summary/generate", requireAgent, async (c) => {
		if (!ctx.completePromptOnce) {
			return honoJson(c, 503, { error: "AI 辅助生成暂不可用" });
		}
		const rawBody = await parseHonoJsonBody(c);
		const body = rawBody && typeof rawBody === "object" && !Array.isArray(rawBody)
			? (rawBody as Record<string, unknown>)
			: {};
		const directionName = typeof body?.direction_name === "string" ? body.direction_name.trim() : "";
		const profile = await loadProfileAsync(paths.learnerDataDir);
		const matchedDirection = directionName
			? (profile.directions ?? []).find((d) => d.name.trim().toLowerCase() === directionName.toLowerCase())
			: undefined;
		const directionDomainKeys = new Set((matchedDirection?.domain_keys ?? []).map((k) => k.toLowerCase()));
		const matchesDirection = (concept: KnowledgeState): boolean => {
			if (!directionName) return true;
			const lowerDir = directionName.toLowerCase();
			const domain = (concept.domain ?? "").toLowerCase();
			const name = (concept.concept_name ?? "").toLowerCase();
			if (directionDomainKeys.has(domain)) return true;
			return domain.includes(lowerDir) || lowerDir.includes(domain) || name.includes(lowerDir);
		};
		const scopedKnowledge = directionName
			? profile.knowledge_states.filter(matchesDirection)
			: profile.knowledge_states;
		const activeDirections = (profile.directions ?? []).filter((d) => d.active).map((d) => d.name);
		const activeGoals = profile.goals
			.filter((g) => g.status === "active")
			.slice(0, 5)
			.map((g) => g.title);
		const sortedKnowledge = [...scopedKnowledge].sort((a, b) => b.mastery - a.mastery);
		const strongConcepts = sortedKnowledge
			.filter((k) => k.mastery >= 0.6)
			.slice(0, 4)
			.map((k) => `${k.concept_name}(${Math.round(k.mastery * 100)}%)`);
		const weakConcepts = sortedKnowledge
			.filter((k) => k.mastery < 0.5)
			.slice(0, 4)
			.map((k) => `${k.concept_name}(${Math.round(k.mastery * 100)}%)`);
		const scopedConceptIds = new Set(scopedKnowledge.map((k) => k.concept_id));
		const openMisconceptions = profile.misconceptions
			.filter((m) => (m.status === "active" || m.status === "repairing") && (!directionName || scopedConceptIds.has(m.concept_id)))
			.slice(0, 3)
			.map((m) => m.description);
		const dirPrefs = matchedDirection?.preferences;
		const effectivePrefs: LearnerPreferences = {
			explanation_style: dirPrefs?.explanation_style?.length
				? dirPrefs.explanation_style
				: profile.preferences.explanation_style,
			practice_style: dirPrefs?.practice_style?.length
				? dirPrefs.practice_style
				: profile.preferences.practice_style,
			feedback_tone: dirPrefs?.feedback_tone?.length
				? dirPrefs.feedback_tone
				: profile.preferences.feedback_tone,
			avoid: dirPrefs?.avoid?.length
				? dirPrefs.avoid
				: profile.preferences.avoid,
		};
		const prefParts = [
			...effectivePrefs.explanation_style,
			...effectivePrefs.practice_style,
			...effectivePrefs.feedback_tone,
		];
		const hasSignal = directionName
			? scopedKnowledge.length > 0 || openMisconceptions.length > 0 || Boolean(matchedDirection?.summary)
			: activeGoals.length > 0
				|| activeDirections.length > 0
				|| profile.knowledge_states.length > 0
				|| openMisconceptions.length > 0
				|| prefParts.length > 0;
		if (!hasSignal) {
			return honoJson(c, 400, { error: "画像数据还较少，请先设定学习目标或在对话中积累一些学习记录" });
		}
		const prompt = directionName
			? `请根据以下关于「${directionName}」方向的学习数据，用自然流畅的中文写一段 1~2 句、总长 40~90 字的方向近期进展摘要（不要使用列表、标题或 Markdown 符号）。

方向名称：${directionName}
较熟练的概念：${strongConcepts.length > 0 ? strongConcepts.join("、") : "暂无"}
待加强的概念：${weakConcepts.length > 0 ? weakConcepts.join("、") : "暂无"}
近期易错点：${openMisconceptions.length > 0 ? openMisconceptions.join("；") : "暂无"}

要求：
- 只输出进展正文，不要加引号、前缀或解释
- 准确反映该方向的当前强弱项与下一步重点，不要编造未提供的信息`
			: `请根据以下学习者画像数据，用自然流畅的中文写一段 2~3 句、总长 60~120 字（不超过 150 字）的个人学习简介（第一人称“我”或客观简洁风格均可，不要使用列表、标题或 Markdown 符号）。

在学方向：${activeDirections.length > 0 ? activeDirections.join("、") : "暂无"}
活跃目标：${activeGoals.length > 0 ? activeGoals.join("、") : "暂无"}
较熟练的概念：${strongConcepts.length > 0 ? strongConcepts.join("、") : "暂无"}
待加强的概念：${weakConcepts.length > 0 ? weakConcepts.join("、") : "暂无"}
近期易错点：${openMisconceptions.length > 0 ? openMisconceptions.join("；") : "暂无"}
学习偏好：${prefParts.length > 0 ? prefParts.join("、") : "暂无"}

要求：
- 只输出简介正文，不要加引号、前缀或解释
- 严格控制在 150 字以内，准确反映当前学习重点、强弱项与偏好的学习方式，不要编造未提供的信息`;
		try {
			const raw = await ctx.completePromptOnce(prompt, 512, 20_000, "lowest");
			const cleaned = raw.trim().replace(/^["“]|["”]$/g, "").trim();
			const summary = clampGeneratedSummary(cleaned, directionName ? 120 : 160);
			return honoJson(c, 200, { summary });
		} catch (err) {
			return honoJson(c, 500, { error: err instanceof Error ? err.message : String(err) });
		}
	});

	app.post("/api/learner/profile/goals/suggest-criteria", requireAgent, async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		const title = typeof body.title === "string" ? body.title.trim() : "";
		if (!title) {
			return honoJson(c, 400, { error: "请先填写学习目标名称" });
		}
		if (!ctx.completePromptOnce) {
			return honoJson(c, 503, { error: "AI 辅助生成暂不可用" });
		}
		const type = typeof body.type === "string" ? body.type : "skill";
		const prompt = `请为以下学习目标拟定 3 条具体、可自检的“达成标准”（即学到什么程度算真正学会了）。
学习目标：${title}
目标类型：${type}

要求：
- 只输出 3 行中文短句，每行一条，不要序号、不要项目符号、不要解释
- 每条具体可验证（例如能独立完成某个小练习、能讲清某个核心机制等）
- 每条控制在 15~32 字以内`;
		try {
			const raw = await ctx.completePromptOnce(prompt, 512, 20_000, "lowest");
			const criteria = raw
				.split(/\r?\n/)
				.map((line) => line.trim().replace(/^[-*•·\d.、)\s]+/, "").trim())
				.filter((line) => line.length > 0)
				.slice(0, 4);
			return honoJson(c, 200, { criteria });
		} catch (err) {
			return honoJson(c, 500, { error: err instanceof Error ? err.message : String(err) });
		}
	});

	app.post("/api/learner/profile/goals", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema) as Partial<LearningGoal>;
		const goal: LearningGoal = {
			goal_id: `goal_${randomUUID().slice(0, 8)}`,
			title: typeof body.title === "string" ? body.title : "新目标",
			type: (body.type as LearningGoal["type"]) || "skill",
			priority: typeof body.priority === "number" ? body.priority : 0.5,
			status: (body.status as LearningGoal["status"]) || "active",
			success_criteria: Array.isArray(body.success_criteria) ? body.success_criteria.filter((s) => typeof s === "string") : [],
			source: "user_declared",
			updated_at: new Date().toISOString(),
		};
		await updateProfileLockedAsync(paths.learnerDataDir, (profile) => {
			profile.goals = [goal, ...profile.goals];
			return profile;
		});
		return honoJson(c, 201, goal);
	});

	app.patch("/api/learner/profile/goals/:goalId", async (c) => {
		const goalId = c.req.param("goalId");
		const body = await parseHonoValidatedBody(c, JsonObjectSchema) as Partial<LearningGoal>;
		let updatedGoal: LearningGoal | undefined;
		await updateProfileLockedAsync(paths.learnerDataDir, (profile) => {
			const index = profile.goals.findIndex((g) => g.goal_id === goalId);
			if (index < 0) return null;
			const current = profile.goals[index];
			updatedGoal = {
				...current,
				title: typeof body.title === "string" ? body.title : current.title,
				type: (body.type as LearningGoal["type"]) ?? current.type,
				priority: typeof body.priority === "number" ? body.priority : current.priority,
				status: (body.status as LearningGoal["status"]) ?? current.status,
				success_criteria: Array.isArray(body.success_criteria)
					? body.success_criteria.filter((s) => typeof s === "string")
					: current.success_criteria,
				updated_at: new Date().toISOString(),
			};
			profile.goals[index] = updatedGoal;
			return profile;
		});
		if (!updatedGoal) {
			return honoJson(c, 404, { error: "Goal not found" });
		}
		return honoJson(c, 200, updatedGoal);
	});

	app.delete("/api/learner/profile/goals/:goalId", async (c) => {
		const goalId = c.req.param("goalId");
		let deleted = false;
		await updateProfileLockedAsync(paths.learnerDataDir, (profile) => {
			const before = profile.goals.length;
			profile.goals = profile.goals.filter((g) => g.goal_id !== goalId);
			if (profile.goals.length === before) return null;
			deleted = true;
			return profile;
		});
		if (!deleted) {
			return honoJson(c, 404, { error: "Goal not found" });
		}
		return honoJson(c, 200, { deleted: true });
	});

	app.patch("/api/learner/profile/knowledge/:conceptId", async (c) => {
		const conceptId = c.req.param("conceptId");
		const body = await parseHonoValidatedBody(c, JsonObjectSchema) as Partial<KnowledgeState>;
		const existingProfile = await loadProfileAsync(paths.learnerDataDir);
		const existingKnowledge = existingProfile.knowledge_states.find((k) => k.concept_id === conceptId);
		if (!existingKnowledge) {
			return honoJson(c, 404, { error: "Concept not found" });
		}

		const nextDiagnosis = typeof body.diagnosis === "string" ? body.diagnosis : undefined;
		const nextActions = Array.isArray(body.next_actions)
			? body.next_actions.filter((s): s is string => typeof s === "string")
			: undefined;

		if (typeof body.mastery === "number" && Number.isFinite(body.mastery)) {
			await recordManualMasteryOverrideAsync(paths.learnerDataDir, {
				learnerId: existingProfile.learner_id || "default",
				conceptId,
				conceptName: typeof body.concept_name === "string" ? body.concept_name : existingKnowledge.concept_name,
				domain: typeof body.domain === "string" ? body.domain : existingKnowledge.domain,
				mastery: clamp01(body.mastery),
				diagnosis: nextDiagnosis,
				nextActions,
				reason: "manual_profile_edit",
				source: "ui",
			});
		}

		let updatedKnowledge: KnowledgeState | undefined;
		const needsDirectFieldUpdate =
			typeof body.mastery !== "number"
			|| typeof body.confidence === "number"
			|| typeof body.stability === "number";

		if (needsDirectFieldUpdate) {
			await updateProfileLockedAsync(paths.learnerDataDir, (profile) => {
				const index = profile.knowledge_states.findIndex((k) => k.concept_id === conceptId);
				if (index < 0) return null;
				const current = profile.knowledge_states[index];
				updatedKnowledge = {
					...current,
					concept_name: typeof body.concept_name === "string" && body.concept_name.trim()
						? body.concept_name.trim()
						: current.concept_name,
					domain: typeof body.domain === "string" && body.domain.trim()
						? body.domain.trim()
						: current.domain,
					confidence: typeof body.confidence === "number" ? clamp01(body.confidence) : current.confidence,
					stability: typeof body.stability === "number" ? clamp01(body.stability) : current.stability,
					diagnosis: nextDiagnosis ?? current.diagnosis,
					next_actions: nextActions ?? current.next_actions,
				};
				profile.knowledge_states[index] = updatedKnowledge;
				return profile;
			});
		} else {
			const refreshed = await loadProfileAsync(paths.learnerDataDir);
			updatedKnowledge = refreshed.knowledge_states.find((k) => k.concept_id === conceptId);
		}

		if (!updatedKnowledge) {
			return honoJson(c, 404, { error: "Concept not found" });
		}
		return honoJson(c, 200, updatedKnowledge);
	});

	app.get("/api/learner/state", async (c) => {
		const parsedAsOf = parseAsOfTimestamp(c.req.query("asOf"));
		if (parsedAsOf === null) {
			return honoJson(c, 400, { error: "Invalid asOf timestamp" });
		}
		const asOf = parsedAsOf ?? systemLearnerClock.now();
		const [profile, events] = await Promise.all([
			loadProfileAsync(paths.learnerDataDir),
			loadEventsAsync(paths.learnerDataDir),
		]);
		const states = projectLearnerKnowledge(profile, events, asOf);
		const reviewQueue = buildLearnerReviewQueue(profile, events, { asOf, limit: 100 });
		return honoJson(c, 200, {
			learner_id: profile.learner_id,
			version: profile.version,
			as_of: asOf.toISOString(),
			model_version: LEARNER_MODEL_VERSION,
			stale: isProjectionStale(profile, events),
			projection: profile.projection ?? null,
			states,
			review_due_count: reviewQueue.length,
			active_misconceptions: profile.misconceptions.filter(
				(m) => m.status === "active" || m.status === "repairing",
			),
		});
	});

	app.get("/api/learner/review-queue", async (c) => {
		const parsedAsOf = parseAsOfTimestamp(c.req.query("asOf"));
		if (parsedAsOf === null) {
			return honoJson(c, 400, { error: "Invalid asOf timestamp" });
		}
		const limit = parsePositiveLimit(c.req.query("limit"), 20, 100);
		if (limit === null) {
			return honoJson(c, 400, { error: "limit must be a positive integer" });
		}
		const asOf = parsedAsOf ?? systemLearnerClock.now();
		const [profile, events] = await Promise.all([
			loadProfileAsync(paths.learnerDataDir),
			loadEventsAsync(paths.learnerDataDir),
		]);
		const items = buildLearnerReviewQueue(profile, events, { asOf, limit });
		return honoJson(c, 200, {
			as_of: asOf.toISOString(),
			model_version: LEARNER_MODEL_VERSION,
			total: items.length,
			items,
		});
	});

	app.get("/api/learner/concepts/:id/evidence", async (c) => {
		const conceptId = c.req.param("id");
		const limit = parsePositiveLimit(c.req.query("limit"), 50, 200);
		if (limit === null) {
			return honoJson(c, 400, { error: "limit must be a positive integer" });
		}
		const [profile, events] = await Promise.all([
			loadProfileAsync(paths.learnerDataDir),
			loadEventsAsync(paths.learnerDataDir),
		]);
		const items = summarizeConceptEvidence(events, conceptId, { limit });
		const knowledge = profile.knowledge_states.find((k) => k.concept_id === conceptId);
		const hasMisc = profile.misconceptions.some((m) => m.concept_id === conceptId);
		if (!knowledge && items.length === 0 && !hasMisc) {
			return honoJson(c, 404, { error: "Concept not found" });
		}
		const state = projectLearnerKnowledge(profile, events, systemLearnerClock.now()).find(
			(s) => s.concept_id === conceptId,
		);
		return honoJson(c, 200, {
			concept_id: conceptId,
			concept_name: knowledge?.concept_name ?? state?.concept_name ?? conceptId,
			state: state ?? null,
			items,
		});
	});

	app.post("/api/learner/evidence", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		const conceptId = typeof body.concept_id === "string" ? body.concept_id.trim() : "";
		if (!conceptId) {
			return honoJson(c, 400, { error: "concept_id is required" });
		}
		const kind = body.kind as EvidenceKind;
		if (!VALID_EVIDENCE_KINDS.has(kind)) {
			return honoJson(c, 400, { error: "Invalid evidence kind" });
		}
		const result = body.result as EvidenceResult;
		if (!VALID_EVIDENCE_RESULTS.has(result)) {
			return honoJson(c, 400, { error: "Invalid evidence result" });
		}
		const evaluator = body.evaluator as EvidenceEvaluator;
		if (!VALID_EVIDENCE_EVALUATORS.has(evaluator)) {
			return honoJson(c, 400, { error: "Invalid evaluator" });
		}
		if (
			typeof body.evaluator_confidence !== "number"
			|| !Number.isFinite(body.evaluator_confidence)
			|| body.evaluator_confidence < 0
			|| body.evaluator_confidence > 1
		) {
			return honoJson(c, 400, { error: "evaluator_confidence must be between 0 and 1" });
		}
		const parsedAsOf = parseAsOfTimestamp(typeof body.asOf === "string" ? body.asOf : undefined);
		if (parsedAsOf === null) {
			return honoJson(c, 400, { error: "Invalid asOf timestamp" });
		}
		let hintLevel: 0 | 1 | 2 | 3 = 0;
		if (body.hint_level !== undefined) {
			if (
				typeof body.hint_level !== "number"
				|| !Number.isInteger(body.hint_level)
				|| body.hint_level < 0
				|| body.hint_level > 3
			) {
				return honoJson(c, 400, { error: "hint_level must be an integer between 0 and 3" });
			}
			hintLevel = body.hint_level as 0 | 1 | 2 | 3;
		}
		if (body.score !== undefined && (typeof body.score !== "number" || !Number.isFinite(body.score) || body.score < 0 || body.score > 1)) {
			return honoJson(c, 400, { error: "score must be between 0 and 1" });
		}
		if (body.delay_seconds !== undefined && (typeof body.delay_seconds !== "number" || !Number.isFinite(body.delay_seconds) || body.delay_seconds < 0)) {
			return honoJson(c, 400, { error: "delay_seconds must be a non-negative number" });
		}

		const profile = await loadProfileAsync(paths.learnerDataDir);
		const recordResult = await recordEvidenceAndProjectAsync(
			paths.learnerDataDir,
			profile.learner_id || "default",
			{
				concept_id: conceptId,
				kind,
				result,
				score: typeof body.score === "number" ? body.score : undefined,
				hint_level: hintLevel,
				delay_seconds: typeof body.delay_seconds === "number" ? body.delay_seconds : undefined,
				transfer_distance: typeof body.transfer_distance === "number" ? clamp01(body.transfer_distance) : undefined,
				learner_confidence: typeof body.learner_confidence === "number" ? clamp01(body.learner_confidence) : undefined,
				evaluator,
				evaluator_confidence: body.evaluator_confidence,
				session_id: typeof body.session_id === "string" ? body.session_id : undefined,
				misconception_id: typeof body.misconception_id === "string" ? body.misconception_id : undefined,
				dedupe_key: typeof body.dedupe_key === "string" && body.dedupe_key.trim() ? body.dedupe_key.trim() : undefined,
				metadata: body.metadata && typeof body.metadata === "object" && !Array.isArray(body.metadata)
					? body.metadata as Record<string, unknown>
					: undefined,
			},
			{
				clock: parsedAsOf ? createFixedLearnerClock(parsedAsOf) : undefined,
				conceptName: typeof body.concept_name === "string" ? body.concept_name : undefined,
				domain: typeof body.domain === "string" ? body.domain : undefined,
			},
		);

		return honoJson(c, recordResult.duplicate ? 200 : 201, {
			recorded: recordResult.recorded,
			duplicate: recordResult.duplicate,
			event_id: recordResult.event.event_id,
			evidence: recordResult.evidence ?? null,
			state: recordResult.state ?? null,
			projection: recordResult.profile.projection ?? null,
		});
	});

	app.get("/api/learner/prerequisites/:id", async (c) => {
		const targetConceptId = c.req.param("id");
		const scope = c.req.query("scope")?.trim() || undefined;
		const [edges, profile, events] = await Promise.all([
			loadPrerequisiteEdgesAsync(paths.l2DataDir, targetConceptId, { scope }),
			loadProfileAsync(paths.learnerDataDir),
			loadEventsAsync(paths.learnerDataDir),
		]);
		const states = projectLearnerKnowledge(profile, events, systemLearnerClock.now());
		const decision = evaluateTeachingEntry(
			{
				target_concept_id: targetConceptId,
				task_scope: scope,
				mode: "learning",
				is_atomic: edges.length === 0,
				prerequisites: edges,
			},
			states,
		);
		return honoJson(c, 200, {
			target_concept_id: targetConceptId,
			scope: scope ?? null,
			edges,
			decision,
		});
	});

	app.post("/api/learner/prerequisite-assessment", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		const targetConceptId = typeof body.target_concept_id === "string" ? body.target_concept_id.trim() : "";
		if (!targetConceptId) {
			return honoJson(c, 400, { error: "target_concept_id is required" });
		}
		const mode = typeof body.mode === "string" ? body.mode : "learning";
		if (!VALID_TEACHING_MODES.has(mode)) {
			return honoJson(c, 400, { error: "Invalid teaching mode" });
		}
		const parsedAsOf = parseAsOfTimestamp(typeof body.asOf === "string" ? body.asOf : undefined);
		if (parsedAsOf === null) {
			return honoJson(c, 400, { error: "Invalid asOf timestamp" });
		}
		const asOf = parsedAsOf ?? systemLearnerClock.now();
		const taskScope = typeof body.task_scope === "string" ? body.task_scope.trim() || undefined : undefined;
		const stored = await loadPrerequisiteEdgesAsync(paths.l2DataDir, targetConceptId, { scope: taskScope });
		const inferredRaw = Array.isArray(body.prerequisites) ? body.prerequisites : [];
		const inferred = inferredRaw
			.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && typeof (item as { concept_id?: unknown }).concept_id === "string")
			.map((item) => ({
				target_concept_id: targetConceptId,
				prerequisite_concept_id: String(item.concept_id),
				relation: item.relation === "supporting" ? ("supporting" as const) : ("required" as const),
				required_level: typeof item.required_level === "number" ? clamp01(item.required_level) : 0.65,
				importance: typeof item.importance === "number" ? clamp01(item.importance) : 0.8,
				source: (
					item.source === "curated" || item.source === "teacher" || item.source === "imported" || item.source === "model_inferred"
						? item.source
						: "model_inferred"
				) as "curated" | "teacher" | "imported" | "model_inferred",
				source_confidence: typeof item.source_confidence === "number" ? clamp01(item.source_confidence) : 0.45,
				rationale: typeof item.rationale === "string" && item.rationale.trim()
					? item.rationale
					: "请求中附带的候选前置知识。",
				scope: typeof item.scope === "string" ? item.scope : taskScope,
			}));

		const [profile, events] = await Promise.all([
			loadProfileAsync(paths.learnerDataDir),
			loadEventsAsync(paths.learnerDataDir),
		]);
		const states = projectLearnerKnowledge(profile, events, asOf);
		const decision = evaluateTeachingEntry(
			{
				target_concept_id: targetConceptId,
				task_scope: taskScope,
				mode: mode as "learning" | "direct_task" | "urgent",
				is_atomic: body.is_atomic === true,
				skip_diagnosis: body.skip_diagnosis === true,
				prerequisites: [...stored, ...inferred],
			},
			states,
		);
		return honoJson(c, 200, {
			as_of: asOf.toISOString(),
			decision,
		});
	});

	app.post("/api/learner/rebuild", async (c) => {
		const body = await parseHonoValidatedBody(c, JsonObjectSchema);
		const parsedAsOf = parseAsOfTimestamp(typeof body.asOf === "string" ? body.asOf : undefined);
		if (parsedAsOf === null) {
			return honoJson(c, 400, { error: "Invalid asOf timestamp" });
		}
		const result = await rebuildLearnerProfileFromEventsAsync(paths.learnerDataDir, {
			clock: parsedAsOf ? createFixedLearnerClock(parsedAsOf) : undefined,
			resetNonDerivedFromEvents: body.resetNonDerivedFromEvents === true,
		});
		return honoJson(c, 200, result);
	});

	app.patch("/api/learner/profile/misconceptions/:miscId", async (c) => {
		const miscId = c.req.param("miscId");
		const body = await parseHonoValidatedBody(c, JsonObjectSchema) as Partial<Misconception>;
		let updatedMisconception: Misconception | undefined;
		await updateProfileLockedAsync(paths.learnerDataDir, (profile) => {
			const index = profile.misconceptions.findIndex((m) => m.misconception_id === miscId);
			if (index < 0) return null;
			const current = profile.misconceptions[index];
			updatedMisconception = {
				...current,
				status: (body.status as Misconception["status"]) ?? current.status,
				severity: typeof body.severity === "number" ? clamp01(body.severity) : current.severity,
				repair_strategy: typeof body.repair_strategy === "string" ? body.repair_strategy : current.repair_strategy,
				last_seen_at: new Date().toISOString(),
			};
			profile.misconceptions[index] = updatedMisconception;
			return profile;
		});
		if (!updatedMisconception) {
			return honoJson(c, 404, { error: "Misconception not found" });
		}
		return honoJson(c, 200, updatedMisconception);
	});
}
