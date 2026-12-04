import { randomUUID } from "node:crypto";
import type { IncomingMessage as HttpReq, ServerResponse } from "node:http";
import { loadProfileAsync, updateProfileLockedAsync } from "../../memory/learner/profile-store.js";
import type {
	KnowledgeState,
	LearnerPreferences,
	LearnerProfile,
	LearningGoal,
	Misconception,
} from "../../memory/learner/types.js";
import type { RuntimePaths } from "../../runtime.js";
import { json, matchRoute, readBody } from "../http-helpers.js";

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

function normalizePreferences(input: Partial<LearnerPreferences>): LearnerPreferences {
	function arr(value: unknown): string[] {
		if (!Array.isArray(value)) return [];
		return value.filter((s): s is string => typeof s === "string" && s.trim().length > 0);
	}
	return {
		explanation_style: arr(input.explanation_style),
		practice_style: arr(input.practice_style),
		feedback_tone: arr(input.feedback_tone),
		avoid: arr(input.avoid),
	};
}

/**
 * /api/learner/* route domain (L1 profile inspect/edit). Returns true when
 * the request was handled. Extracted verbatim from server.ts during the P2
 * route split — behavior unchanged.
 */
export async function handleLearnerRoutes(
	req: HttpReq,
	res: ServerResponse,
	method: string,
	url: string,
	ctx: LearnerRouteContext,
): Promise<boolean> {
	const { paths } = ctx;

	// --- Learner profile API (L1) ---
	if (method === "GET" && url === "/api/learner/profile") {
		const profile = await loadProfileAsync(paths.learnerDataDir);
		json(res, 200, profile);
		return true;
	}

	if (method === "PATCH" && url === "/api/learner/profile") {
		const body = await readBody(req) as Partial<LearnerProfile>;
		const profile = await updateProfileLockedAsync(paths.learnerDataDir, (current) => {
			if (typeof body.profile_summary === "string") {
				current.profile_summary = body.profile_summary;
			}
			if (body.preferences && typeof body.preferences === "object") {
				current.preferences = normalizePreferences(body.preferences as Partial<LearnerPreferences>);
			}
			return current;
		});
		json(res, 200, profile);
		return true;
	}

	if (method === "POST" && url === "/api/learner/profile/summary/generate") {
		if (!ctx.completePromptOnce) {
			json(res, 503, { error: "AI 辅助生成暂不可用" });
			return true;
		}
		const profile = await loadProfileAsync(paths.learnerDataDir);
		const activeGoals = profile.goals
			.filter((g) => g.status === "active")
			.slice(0, 5)
			.map((g) => g.title);
		const sortedKnowledge = [...profile.knowledge_states].sort((a, b) => b.mastery - a.mastery);
		const strongConcepts = sortedKnowledge
			.filter((k) => k.mastery >= 0.6)
			.slice(0, 4)
			.map((k) => `${k.concept_name}(${Math.round(k.mastery * 100)}%)`);
		const weakConcepts = sortedKnowledge
			.filter((k) => k.mastery < 0.5)
			.slice(0, 4)
			.map((k) => `${k.concept_name}(${Math.round(k.mastery * 100)}%)`);
		const openMisconceptions = profile.misconceptions
			.filter((m) => m.status === "active" || m.status === "repairing")
			.slice(0, 3)
			.map((m) => m.description);
		const prefParts = [
			...profile.preferences.explanation_style,
			...profile.preferences.practice_style,
			...profile.preferences.feedback_tone,
		];
		const hasSignal =
			activeGoals.length > 0 ||
			profile.knowledge_states.length > 0 ||
			openMisconceptions.length > 0 ||
			prefParts.length > 0;
		if (!hasSignal) {
			json(res, 400, { error: "画像数据还较少，请先设定学习目标或在对话中积累一些学习记录" });
			return true;
		}
		const prompt = `请根据以下学习者画像数据，用自然流畅的中文写一段 2~3 句、总长 70~140 字的“关于我的学习”个人学习简介（第一人称“我”或客观简洁风格均可，不要使用列表、标题或 Markdown 符号）。

活跃目标：${activeGoals.length > 0 ? activeGoals.join("、") : "暂无"}
较熟练的概念：${strongConcepts.length > 0 ? strongConcepts.join("、") : "暂无"}
待加强的概念：${weakConcepts.length > 0 ? weakConcepts.join("、") : "暂无"}
近期易错点：${openMisconceptions.length > 0 ? openMisconceptions.join("；") : "暂无"}
学习偏好：${prefParts.length > 0 ? prefParts.join("、") : "暂无"}

要求：
- 只输出简介正文，不要加引号、前缀或解释
- 准确反映当前学习重点、强弱项与偏好的学习方式，不要编造未提供的信息`;
		try {
			const raw = await ctx.completePromptOnce(prompt, 512, 20_000, "lowest");
			const summary = raw.trim().replace(/^["“]|["”]$/g, "").trim();
			json(res, 200, { summary });
		} catch (err) {
			json(res, 500, { error: err instanceof Error ? err.message : String(err) });
		}
		return true;
	}

	if (method === "POST" && url === "/api/learner/profile/goals/suggest-criteria") {
		const body = await readBody(req) as { title?: unknown; type?: unknown };
		const title = typeof body.title === "string" ? body.title.trim() : "";
		if (!title) {
			json(res, 400, { error: "请先填写学习目标名称" });
			return true;
		}
		if (!ctx.completePromptOnce) {
			json(res, 503, { error: "AI 辅助生成暂不可用" });
			return true;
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
			json(res, 200, { criteria });
		} catch (err) {
			json(res, 500, { error: err instanceof Error ? err.message : String(err) });
		}
		return true;
	}

	if (method === "POST" && url === "/api/learner/profile/goals") {
		const body = await readBody(req) as Partial<LearningGoal>;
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
		json(res, 201, goal);
		return true;
	}

	const goalPatchMatch = matchRoute("PATCH", method, url, "/api/learner/profile/goals/:goalId");
	if (goalPatchMatch) {
		const body = await readBody(req) as Partial<LearningGoal>;
		let updatedGoal: LearningGoal | undefined;
		await updateProfileLockedAsync(paths.learnerDataDir, (profile) => {
			const index = profile.goals.findIndex((g) => g.goal_id === goalPatchMatch.goalId);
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
			json(res, 404, { error: "Goal not found" });
			return true;
		}
		json(res, 200, updatedGoal);
		return true;
	}

	const goalDeleteMatch = matchRoute("DELETE", method, url, "/api/learner/profile/goals/:goalId");
	if (goalDeleteMatch) {
		let deleted = false;
		await updateProfileLockedAsync(paths.learnerDataDir, (profile) => {
			const before = profile.goals.length;
			profile.goals = profile.goals.filter((g) => g.goal_id !== goalDeleteMatch.goalId);
			if (profile.goals.length === before) return null;
			deleted = true;
			return profile;
		});
		if (!deleted) {
			json(res, 404, { error: "Goal not found" });
			return true;
		}
		json(res, 200, { deleted: true });
		return true;
	}

	const knowledgePatchMatch = matchRoute("PATCH", method, url, "/api/learner/profile/knowledge/:conceptId");
	if (knowledgePatchMatch) {
		const body = await readBody(req) as Partial<KnowledgeState>;
		let updatedKnowledge: KnowledgeState | undefined;
		await updateProfileLockedAsync(paths.learnerDataDir, (profile) => {
			const index = profile.knowledge_states.findIndex((k) => k.concept_id === knowledgePatchMatch.conceptId);
			if (index < 0) return null;
			const current = profile.knowledge_states[index];
			updatedKnowledge = {
				...current,
				mastery: typeof body.mastery === "number" ? clamp01(body.mastery) : current.mastery,
				confidence: typeof body.confidence === "number" ? clamp01(body.confidence) : current.confidence,
				stability: typeof body.stability === "number" ? clamp01(body.stability) : current.stability,
				diagnosis: typeof body.diagnosis === "string" ? body.diagnosis : current.diagnosis,
				next_actions: Array.isArray(body.next_actions)
					? body.next_actions.filter((s) => typeof s === "string")
					: current.next_actions,
			};
			profile.knowledge_states[index] = updatedKnowledge;
			return profile;
		});
		if (!updatedKnowledge) {
			json(res, 404, { error: "Concept not found" });
			return true;
		}
		json(res, 200, updatedKnowledge);
		return true;
	}

	const misconceptionPatchMatch = matchRoute("PATCH", method, url, "/api/learner/profile/misconceptions/:miscId");
	if (misconceptionPatchMatch) {
		const body = await readBody(req) as Partial<Misconception>;
		let updatedMisconception: Misconception | undefined;
		await updateProfileLockedAsync(paths.learnerDataDir, (profile) => {
			const index = profile.misconceptions.findIndex((m) => m.misconception_id === misconceptionPatchMatch.miscId);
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
			json(res, 404, { error: "Misconception not found" });
			return true;
		}
		json(res, 200, updatedMisconception);
		return true;
	}

	return false;
}
