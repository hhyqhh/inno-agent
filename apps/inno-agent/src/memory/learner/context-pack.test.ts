import { describe, expect, it } from "vitest";
import { buildContextPack, formatContextPackForPrompt } from "./context-pack.js";
import { createLearningEvidenceEvent } from "./evidence.js";
import { createDefaultProfile } from "./types.js";

describe("learner context pack v2", () => {
	it("injects evidence-derived state and current retrievability", () => {
		const event = createLearningEvidenceEvent("student", {
			concept_id: "physics.force_decomposition",
			kind: "application",
			result: "correct",
			hint_level: 0,
			evaluator: "teacher",
			evaluator_confidence: 1,
		}, new Date("2026-08-01T00:00:00.000Z"));
		const pack = buildContextPack(
			createDefaultProfile("student"),
			[event],
			{ asOf: new Date("2026-08-02T00:00:00.000Z") },
		);

		expect(pack.relevant_concepts[0]).toMatchObject({
			concept_id: "physics.force_decomposition",
			state_label: "fragile",
		});
		expect(pack.relevant_concepts[0].retrievability).toBeTypeOf("number");
		const prompt = formatContextPackForPrompt(pack);
		expect(prompt).toContain("当前可提取概率");
		expect(prompt).toContain("建议：");
	});

	it("keeps legacy fixed review dates during migration", () => {
		const profile = createDefaultProfile("student");
		profile.knowledge_states.push({
			concept_id: "math.fractions",
			concept_name: "分数",
			domain: "math",
			mastery: 0.5,
			confidence: 0.5,
			stability: 0.3,
			review_due_at: "2026-08-01T00:00:00.000Z",
			evidence_ids: [],
			diagnosis: "旧画像",
			next_actions: [],
		});
		const pack = buildContextPack(profile, [], { asOf: new Date("2026-08-02T00:00:00.000Z") });
		expect(pack.review_due_concepts?.[0].concept_id).toBe("math.fractions");
	});

	it("injects active learning directions, per-direction preference overrides, and custom phrases", () => {
		const profile = createDefaultProfile("student");
		profile.preferences = {
			explanation_style: ["example_first", "先画结构图"],
			practice_style: ["small_steps"],
			feedback_tone: ["socratic"],
			avoid: ["spoilers"],
		};
		profile.directions = [
			{
				direction_id: "dir_py",
				name: "Python 基础",
				theme_id: "code",
				active: true,
				summary: "正在攻克列表切片与字典解包",
				preferences: {
					explanation_style: ["code_first"],
					practice_style: ["project_based"],
					feedback_tone: ["direct"],
					avoid: ["long_lectures"],
				},
				updated_at: "2026-12-01T00:00:00.000Z",
			},
			{
				direction_id: "dir_math",
				name: "线性代数",
				theme_id: "math",
				active: true,
				// Dimension-level partial override: only explanation_style overrides global
				preferences: {
					explanation_style: ["visual"],
				},
				updated_at: "2026-12-01T00:00:00.000Z",
			},
			{
				direction_id: "dir_en",
				name: "英语听说",
				theme_id: "language",
				active: true,
				preferences: null,
				updated_at: "2026-12-01T00:00:00.000Z",
			},
			{
				direction_id: "dir_archived",
				name: "已暂停方向",
				theme_id: "general",
				active: false,
				updated_at: "2026-12-01T00:00:00.000Z",
			},
		];

		const pack = buildContextPack(profile, []);
		expect(pack.teaching_hints).toContain("例子优先");
		expect(pack.teaching_hints).toContain("先画结构图");
		expect(pack.teaching_hints).toContain("避免：直接给答案");
		expect(pack.active_directions).toHaveLength(3);
		expect(pack.active_directions?.[0]).toMatchObject({
			name: "Python 基础",
			summary: "正在攻克列表切片与字典解包",
			preferences_override: [
				"讲解方式：代码优先",
				"练习方式：项目实战",
				"反馈方式：直接",
				"避免：冗长说教",
			],
		});
		expect(pack.active_directions?.[1]).toEqual({
			name: "线性代数",
			preferences_override: ["讲解方式：图示优先"],
		});
		expect(pack.active_directions?.[2]).toEqual({ name: "英语听说" });

		const prompt = formatContextPackForPrompt(pack);
		expect(prompt).toContain("在学方向");
		expect(prompt).toContain("Python 基础｜进展：正在攻克列表切片与字典解包｜专属偏好：讲解方式：代码优先、练习方式：项目实战、反馈方式：直接、避免：冗长说教");
		expect(prompt).toContain("线性代数｜专属偏好：讲解方式：图示优先");
		expect(prompt).toContain("- 英语听说");
		expect(prompt).not.toContain("已暂停方向");
	});
});
