import { StringEnum } from "@earendil-works/pi-ai";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { arr, bool, int, map, num, opt, str, unknown } from "@earendil-works/pi-schema";
import { defineInnoTool, toolObj } from "../../shared/define-inno-tool.js";
import { loadEventsAsync, loadProfileAsync, recordEventAndUpdateProfileAsync } from "../../memory/learner/profile-store.js";
import { buildContextPack } from "../../memory/learner/context-pack.js";
import { patchProfileAsync, updateProfileAsync } from "../../memory/learner/profile-updater.js";
import { createLearningEvent } from "../../memory/learner/types.js";
import { recordEvidenceAndProjectAsync } from "../../memory/learner/projection-store.js";
import { projectLearnerKnowledge } from "../../memory/learner/state-engine.js";
import { loadPrerequisiteEdges } from "../../memory/learner/prerequisite-store.js";
import { evaluateTeachingEntry, formatTeachingEntryDecision } from "../../memory/learner/teaching-entry-gate.js";
import { logger } from "../../logger.js";

// ============================================================================
// Schemas for complex types
// ============================================================================

const LearningGoalSchema = toolObj({
	goal_id: str({ description: "Unique goal identifier" }),
	title: str({ description: "Goal title" }),
	type: StringEnum(["skill", "concept", "project", "exam", "habit"] as const),
	priority: num({ description: "Priority 0-1, higher is more important", minimum: 0, maximum: 1 }),
	status: StringEnum(["active", "paused", "completed", "archived"] as const),
	success_criteria: arr(str(), { description: "Measurable success criteria" }),
	source: StringEnum(["user_declared", "agent_inferred", "imported"] as const),
	updated_at: str({ description: "ISO 8601 timestamp" }),
});

const KnowledgeStateSchema = toolObj({
	concept_id: str({ description: "Unique concept identifier, e.g. python.list_comprehension" }),
	concept_name: str({ description: "Human-readable concept name" }),
	domain: str({ description: "Knowledge domain, e.g. programming.python" }),
	mastery: num({ description: "Mastery level 0-1", minimum: 0, maximum: 1 }),
	confidence: num({ description: "Confidence in mastery estimate 0-1", minimum: 0, maximum: 1 }),
	stability: num({ description: "Knowledge stability 0-1", minimum: 0, maximum: 1 }),
	estimate_confidence: opt(num({ minimum: 0, maximum: 1 })),
	stability_days: opt(num({ minimum: 0.25 })),
	retrievability: opt(num({ minimum: 0, maximum: 1 })),
	state_label: opt(StringEnum(["unknown", "learning", "fragile", "review_due", "stable", "misconception"] as const)),
	last_evidence_at: opt(str()),
	last_successful_retrieval_at: opt(str()),
	last_result: opt(StringEnum(["correct", "partial", "incorrect", "unknown"] as const)),
	exposure_count: opt(int({ minimum: 0 })),
	retrieval_count: opt(int({ minimum: 0 })),
	lapse_count: opt(int({ minimum: 0 })),
	successful_transfer_count: opt(int({ minimum: 0 })),
	last_practiced_at: opt(str({ description: "ISO 8601 timestamp" })),
	review_due_at: opt(str({ description: "ISO 8601 timestamp for next review" })),
	evidence_ids: arr(str(), { description: "IDs of supporting learning events" }),
	diagnosis: str({ description: "Current diagnosis of learner state on this concept" }),
	next_actions: arr(str(), { description: "Recommended next learning actions" }),
});

const MisconceptionSchema = toolObj({
	misconception_id: str({ description: "Unique misconception identifier" }),
	concept_id: str({ description: "Related concept ID" }),
	description: str({ description: "Description of the misconception" }),
	status: StringEnum(["active", "repairing", "resolved", "stale"] as const),
	severity: num({ description: "Severity 0-1", minimum: 0, maximum: 1 }),
	confidence: num({ description: "Confidence in this diagnosis 0-1", minimum: 0, maximum: 1 }),
	first_seen_at: str({ description: "ISO 8601 timestamp" }),
	last_seen_at: str({ description: "ISO 8601 timestamp" }),
	evidence_ids: arr(str(), { description: "IDs of supporting learning events" }),
	repair_strategy: str({ description: "Strategy to fix this misconception" }),
});

const PreferencesSchema = toolObj({
	explanation_style: opt(arr(str(), { description: "Standard keys (example_first, code_first, theory_first, visual, step_by_step, concise) or concise user-language phrases" })),
	practice_style: opt(arr(str(), { description: "Standard keys (small_steps, bite_sized_units, immediate_feedback, spaced_repetition, project_based) or concise user-language phrases" })),
	feedback_tone: opt(arr(str(), { description: "Standard keys (direct, encouraging, socratic, gentle) or concise user-language phrases" })),
	avoid: opt(arr(str(), { description: "Things to avoid in teaching; prefer concise user-language phrases (e.g. 中文短语) instead of ad-hoc snake_case" })),
});

const LearningDirectionSchema = toolObj({
	direction_id: str({ description: "Unique learning direction ID" }),
	name: str({ description: "Human-readable direction name, e.g. Python 基础" }),
	theme_id: str({ description: "Visual subject theme ID, e.g. code, math, language, general" }),
	active: bool({ description: "Whether the learner is actively studying this direction" }),
	summary: opt(str({ description: "Optional direction-specific progress summary" })),
	preferences: opt(PreferencesSchema),
	domain_keys: opt(arr(str(), { description: "Optional concept domain keys mapped to this direction" })),
	updated_at: str({ description: "ISO 8601 timestamp" }),
});

// ============================================================================
// Tool Factory
// ============================================================================

/**
 * Create the L1 learner tools.
 * The dataDir and learnerId are captured in closure. When `isEnabled` is
 * provided and returns false, every tool short-circuits to a disabled notice
 * so the profile is neither read nor mutated.
 */
export function createLearnerTools(
	dataDir: string,
	learnerId: string,
	isEnabled?: () => boolean,
	l2DataDir?: string,
	isL2Enabled?: () => boolean,
): ToolDefinition[] {
	const L1_DISABLED_TEXT = "L1 学习者画像已在设置中关闭，当前不读取也不更新学习者画像。";
	const disabledResult = () => ({
		content: [{ type: "text" as const, text: L1_DISABLED_TEXT }],
		details: { disabled: true } as Record<string, unknown>,
	});

	const getLearnerContextTool = defineInnoTool({
		name: "get_learner_context",
		label: "Get Learner Context",
		annotations: { readOnly: true, idempotent: true },
		description:
			"读取当前学习者上下文包，包含活跃目标、相关概念掌握度、活跃误区和教学提示。在开始新对话或需要了解学习者状态时调用。",
		parameters: toolObj({}),
		async execute() {
			if (isEnabled && !isEnabled()) return disabledResult();
			const [profile, events] = await Promise.all([loadProfileAsync(dataDir), loadEventsAsync(dataDir)]);
			const pack = buildContextPack(profile, events);
			return {
				content: [{ type: "text" as const, text: JSON.stringify(pack, null, 2) }],
				details: {},
			};
		},
	});

	const recordLearningEventTool = defineInnoTool({
		name: "record_learning_event",
		label: "Record Learning Event",
		annotations: { readOnly: false, idempotent: false },
		description:
			"记录一个结构化的学习事件，并自动把确定性信号合入 L1 学习者画像。当观察到学习者声明/停止/切换目标、完成练习、接受讲解、自我评估、表达偏好、接收反馈或达到里程碑时调用。",
		parameters: toolObj({
			event_type: StringEnum([
				"goal_declared",
				"exercise_attempt",
				"concept_explained",
				"self_assessed",
				"preference_stated",
				"feedback_received",
				"milestone_reached",
			] as const, { description: "Type of learning event" }),
			context: toolObj({
				goal_id: opt(str({ description: "Related goal ID" })),
				concept_ids: opt(arr(str(), { description: "Related concept IDs" })),
				session_id: opt(str({ description: "Current session ID" })),
			}),
			payload: map(unknown(), {
				description:
					"Event-specific data. For stopping a goal, include goal_description/action/reason such as { goal_description: '不再学习 Rust', action: 'archived' }. For switching goals, include previous_goal and goal.",
			}),
			derived_signals: opt(
				toolObj({
					misconception_candidates: opt(arr(str(), { description: "Observed learner misconceptions or error patterns, e.g. ['thinks Rust ownership means the variable is destroyed after borrow']" })),
					affect: opt(str({ description: "Detected affect, e.g. frustrated, confident" })),
					preference_candidates: opt(arr(str(), { description: "Observed learner preferences, e.g. ['prefers code-first explanations', '避免长篇理论']" })),
				}),
			),
		}),
		async execute(_toolCallId, params) {
			try {
				if (isEnabled && !isEnabled()) return disabledResult();
				const event = createLearningEvent(
					learnerId,
					params.event_type,
					params.context,
					params.payload,
					params.derived_signals,
				);
				const profile = await recordEventAndUpdateProfileAsync(dataDir, event);
				return {
					content: [
						{
							type: "text" as const,
							text: `学习事件已记录并同步画像: ${event.event_id} (${event.event_type})，当前画像版本 ${profile.version}`,
						},
					],
					details: { event_id: event.event_id, profile_version: profile.version },
				};
			} catch (err) {
				logger.warn({ err, params }, "record_learning_event tool failed");
				throw err;
			}
		},
	});

	const recordLearningEvidenceTool = defineInnoTool({
		name: "record_learning_evidence",
		label: "Record Learning Evidence",
		annotations: { readOnly: false, idempotent: false },
		description:
			"记录学生实际表现形成的结构化证据。用于诊断题、独立回忆、应用或迁移后的结果；讲解完成本身只能记录 exposure，不能当作掌握。不要用它猜测学生会不会。",
		parameters: toolObj({
			concept_id: str({ description: "Stable concept ID, e.g. physics.force_decomposition" }),
			kind: StringEnum([
				"exposure",
				"recognition",
				"guided_recall",
				"free_recall",
				"application",
				"transfer",
				"self_report",
				"manual_override",
			] as const),
			result: StringEnum(["correct", "partial", "incorrect", "unknown"] as const),
			score: opt(num({ minimum: 0, maximum: 1 })),
			hint_level: opt(int({ minimum: 0, maximum: 3, description: "0 无提示；3 表示答案已揭示" })),
			delay_seconds: opt(num({ minimum: 0 })),
			transfer_distance: opt(num({ minimum: 0, maximum: 1 })),
			learner_confidence: opt(num({ minimum: 0, maximum: 1 })),
			evaluator: StringEnum(["deterministic", "rubric", "model", "teacher", "self"] as const),
			evaluator_confidence: num({ minimum: 0, maximum: 1 }),
			session_id: opt(str()),
			misconception_id: opt(str({
				description: "修复检查所针对的已知误区 ID；仅在 assess_learning_prerequisites 返回该 ID 时填写。",
			})),
			dedupe_key: opt(str({ description: "Stable key for retry-safe writes" })),
			metadata: opt(map(unknown())),
		}),
		async execute(_toolCallId, params) {
			try {
				if (isEnabled && !isEnabled()) return disabledResult();
				const result = await recordEvidenceAndProjectAsync(dataDir, learnerId, {
					...params,
					hint_level: (params.hint_level ?? 0) as 0 | 1 | 2 | 3,
				});
				if (result.duplicate) {
					return {
						content: [{ type: "text" as const, text: `学习证据已存在，跳过重复写入: ${result.event.event_id}` }],
						details: { event_id: result.event.event_id, duplicate: true },
					};
				}
				return {
					content: [{
						type: "text" as const,
						text: `学习证据已记录: ${result.evidence?.evidence_id}；当前状态 ${result.state?.state_label ?? "unknown"}。`,
					}],
					details: {
						event_id: result.event.event_id,
						evidence_id: result.evidence?.evidence_id,
						state: result.state,
					},
				};
			} catch (err) {
				logger.warn({ err, params }, "record_learning_evidence tool failed");
				throw err;
			}
		},
	});

	const assessLearningPrerequisitesTool = defineInnoTool({
		name: "assess_learning_prerequisites",
		label: "Assess Learning Prerequisites",
		annotations: { readOnly: true, idempotent: true },
		description:
			"在正式讲解学习问题前评估必要前置知识。先识别当前任务所需的最小前置集合；L2 显式关系会自动读取，缺失时可提交少量低置信模型推断。若目标已是基础原子概念，设置 is_atomic=true 并直接教学。",
		parameters: toolObj({
			target_concept_id: str(),
			task_scope: opt(str({ description: "当前题型、难度和讲解目标" })),
			mode: StringEnum(["learning", "direct_task", "urgent"] as const),
			is_atomic: bool({ description: "目标是否已达到本次教学无需继续追溯的原子概念边界" }),
			skip_diagnosis: opt(bool()),
			prerequisites: opt(arr(toolObj({
				concept_id: str(),
				relation: opt(StringEnum(["required", "supporting"] as const)),
				required_level: opt(num({ minimum: 0, maximum: 1 })),
				importance: opt(num({ minimum: 0, maximum: 1 })),
				source: opt(StringEnum(["curated", "teacher", "imported", "model_inferred"] as const)),
				source_confidence: opt(num({ minimum: 0, maximum: 1 })),
				rationale: opt(str()),
				scope: opt(str()),
			}))),
		}),
		async execute(_toolCallId, params) {
			try {
				if (isEnabled && !isEnabled()) return disabledResult();
				const stored = !isL2Enabled || isL2Enabled()
					? loadPrerequisiteEdges(l2DataDir, params.target_concept_id, { scope: params.task_scope })
					: [];
				const inferred = (params.prerequisites ?? []).map((item) => ({
					target_concept_id: params.target_concept_id,
					prerequisite_concept_id: item.concept_id,
					relation: item.relation ?? "required" as const,
					required_level: item.required_level ?? 0.65,
					importance: item.importance ?? 0.8,
					source: item.source ?? "model_inferred" as const,
					source_confidence: item.source_confidence ?? 0.45,
					rationale: item.rationale ?? "模型根据当前题目推断的候选前置知识。",
					scope: item.scope ?? params.task_scope,
				}));
				const [profile, events] = await Promise.all([loadProfileAsync(dataDir), loadEventsAsync(dataDir)]);
				const states = projectLearnerKnowledge(profile, events);
				const decision = evaluateTeachingEntry({
					target_concept_id: params.target_concept_id,
					task_scope: params.task_scope,
					mode: params.mode,
					is_atomic: params.is_atomic,
					skip_diagnosis: params.skip_diagnosis,
					prerequisites: [...stored, ...inferred],
				}, states);
				return {
					content: [{ type: "text" as const, text: formatTeachingEntryDecision(decision) }],
					details: { decision },
				};
			} catch (err) {
				logger.warn({ err, params }, "assess_learning_prerequisites tool failed");
				throw err;
			}
		},
	});

	const patchLearnerProfileTool = defineInnoTool({
		name: "patch_learner_profile",
		label: "Patch Learner Profile",
		annotations: { readOnly: false, idempotent: false },
		description:
			"局部更新 L1 学习者画像的非派生字段、偏好、摘要，或执行用户明确要求的手动掌握度修正（会记录为 manual_override 审计事件）。禁止用此工具推测每次互动后的掌握度变化。",
		parameters: toolObj({
			concept_id: opt(str({ description: "Concept ID to create or patch, e.g. rust.ownership" })),
			concept_name: opt(str({ description: "Human-readable concept name" })),
			domain: opt(str({ description: "Knowledge domain, e.g. programming.rust" })),
			mastery: opt(num({ description: "Explicit user-requested mastery override 0-1 (creates manual_override audit event)", minimum: 0, maximum: 1 })),
			confidence: opt(num({ description: "Confidence 0-1", minimum: 0, maximum: 1 })),
			stability_delta: opt(num({ description: "Knowledge stability adjustment" })),
			diagnosis: opt(str({ description: "Updated diagnosis for this concept" })),
			next_actions_append: opt(arr(str(), { description: "Next actions to append" })),
			evidence_ids_append: opt(arr(str(), { description: "Supporting event IDs to append" })),
			last_practiced_at: opt(str({ description: "ISO 8601 timestamp" })),
			review_due_at: opt(str({ description: "ISO 8601 timestamp" })),
			preferences_append: opt(PreferencesSchema),
			profile_summary_append: opt(str({ description: "One concise sentence to append to profile summary" })),
		}),
		async execute(_toolCallId, params) {
			try {
				if (isEnabled && !isEnabled()) return disabledResult();
				const updated = await patchProfileAsync(dataDir, params);
				return {
					content: [
						{
							type: "text" as const,
							text: `学习者画像已局部更新至版本 ${updated.version}`,
						},
					],
					details: { version: updated.version },
				};
			} catch (err) {
				logger.warn({ err, params }, "patch_learner_profile tool failed");
				throw err;
			}
		},
	});

const LEARNER_PROFILE_ADMIN_NAMESPACE = {
	name: "learner_profile",
	description: "Full update and full review of the L1 learner profile",
} as const;

	const updateLearnerProfileTool = defineInnoTool({
		name: "update_learner_profile",
		label: "Update Learner Profile",
		exposure: "deferred",
		namespace: LEARNER_PROFILE_ADMIN_NAMESPACE,
		annotations: { readOnly: false, idempotent: true },
		description:
			"更新学习者画像的特定字段。可以更新目标、知识状态、误区、偏好和画像摘要。数组字段按 ID 合并（已存在则替换，不存在则新增）。",
		parameters: toolObj({
			hero_theme_id: opt(str({ description: "Preferred subject illustration theme ID for profile header" })),
			directions: opt(arr(LearningDirectionSchema)),
			goals: opt(arr(LearningGoalSchema)),
			knowledge_states: opt(arr(KnowledgeStateSchema)),
			misconceptions: opt(arr(MisconceptionSchema)),
			preferences: opt(PreferencesSchema),
			profile_summary: opt(str({ description: "Updated profile summary text" })),
		}),
		async execute(_toolCallId, params) {
			try {
				if (isEnabled && !isEnabled()) return disabledResult();
				const updated = await updateProfileAsync(dataDir, params);
				return {
					content: [
						{
							type: "text" as const,
							text: `学习者画像已更新至版本 ${updated.version}`,
						},
					],
					details: { version: updated.version },
				};
			} catch (err) {
				logger.warn({ err, params }, "update_learner_profile tool failed");
				throw err;
			}
		},
	});

	const reviewLearnerProfileTool = defineInnoTool({
		name: "review_learner_profile",
		label: "Review Learner Profile",
		exposure: "deferred",
		namespace: LEARNER_PROFILE_ADMIN_NAMESPACE,
		annotations: { readOnly: true, idempotent: true },
		description:
			"展示完整的学习者画像，供用户查看、修正或删除。当用户请求查看自己的学习状态时调用。",
		parameters: toolObj({}),
		async execute() {
			if (isEnabled && !isEnabled()) return disabledResult();
			const profile = await loadProfileAsync(dataDir);
			const summary = [
				`学习者 ID: ${profile.learner_id}`,
				`版本: ${profile.version}`,
				`更新时间: ${profile.updated_at}`,
				``,
				...(profile.directions && profile.directions.length > 0
					? [
						`## 在学方向 (${profile.directions.filter((d) => d.active).length})`,
						...profile.directions.map(
							(d) => `- [${d.active ? "active" : "inactive"}] ${d.name}${d.summary ? `：${d.summary}` : ""}`,
						),
						``,
					]
					: []),
				`## 学习目标 (${profile.goals.length})`,
				...profile.goals.map(
					(g) => `- [${g.status}] ${g.title} (优先级: ${g.priority}, 类型: ${g.type})`,
				),
				``,
				`## 知识状态 (${profile.knowledge_states.length})`,
				...profile.knowledge_states.map(
					(ks) =>
						`- ${ks.concept_name} (${ks.concept_id}): 掌握度 ${ks.mastery.toFixed(2)}, 置信度 ${ks.confidence.toFixed(2)}\n  诊断: ${ks.diagnosis}`,
				),
				``,
				`## 误区 (${profile.misconceptions.length})`,
				...profile.misconceptions.map(
					(m) => `- [${m.status}] ${m.description} (严重度: ${m.severity.toFixed(2)})`,
				),
				``,
				`## 偏好`,
				`- 讲解风格: ${profile.preferences.explanation_style.join(", ") || "未设定"}`,
				`- 练习风格: ${profile.preferences.practice_style.join(", ") || "未设定"}`,
				`- 反馈语气: ${profile.preferences.feedback_tone.join(", ") || "未设定"}`,
				`- 避免: ${profile.preferences.avoid.join(", ") || "未设定"}`,
				``,
				`## 画像摘要`,
				profile.profile_summary || "暂无摘要",
			];

			return {
				content: [{ type: "text" as const, text: summary.join("\n") }],
				details: {},
			};
		},
	});

	return [
		getLearnerContextTool,
		recordLearningEventTool,
		recordLearningEvidenceTool,
		assessLearningPrerequisitesTool,
		patchLearnerProfileTool,
		updateLearnerProfileTool,
		reviewLearnerProfileTool,
	];
}
