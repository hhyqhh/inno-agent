import { collectLearningEvidence, evidenceWeight } from "./evidence.js";
import { projectLearnerKnowledge } from "./state-engine.js";
import type {
	DerivedKnowledgeState,
	EvidenceEvaluator,
	EvidenceKind,
	EvidenceResult,
	LearnerProfile,
	LearnerReviewQueueItem,
	LearningEvent,
	ReviewQueueAction,
} from "./types.js";

export interface BuildReviewQueueOptions {
	asOf?: Date;
	limit?: number;
}

export interface ConceptEvidenceTimelineEntry {
	evidence_id: string;
	event_id: string;
	occurred_at: string;
	kind: EvidenceKind;
	result: EvidenceResult;
	score?: number;
	hint_level: 0 | 1 | 2 | 3;
	delay_seconds?: number;
	evaluator: EvidenceEvaluator;
	evaluator_confidence: number;
	weight: number;
	misconception_id?: string;
	legacy: boolean;
	metadata?: Record<string, unknown>;
}

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

function validTime(value?: string): number | undefined {
	if (!value) return undefined;
	const ms = Date.parse(value);
	return Number.isFinite(ms) ? ms : undefined;
}

function goalImportanceForConcept(profile: LearnerProfile, state: DerivedKnowledgeState): number {
	const conceptText = `${state.concept_id} ${state.concept_name} ${state.domain}`.toLowerCase();
	let best = 0.6;
	for (const goal of profile.goals) {
		if (goal.status !== "active") continue;
		const titleTokens = goal.title.toLowerCase().split(/[\s·,，/._-]+/).filter((token) => token.length >= 2);
		if (titleTokens.some((token) => conceptText.includes(token))) {
			best = Math.max(best, 0.7 + clamp(goal.priority, 0, 1) * 0.5);
		}
	}
	return best;
}

function formatDaysSince(timestamp: string | undefined, asOf: Date): string | undefined {
	const ts = validTime(timestamp);
	if (ts === undefined) return undefined;
	const days = Math.max(0, Math.round((asOf.getTime() - ts) / 86_400_000));
	return days === 0 ? "今天" : `${days} 天前`;
}

function classifyReviewItem(
	profile: LearnerProfile,
	state: DerivedKnowledgeState,
	legacyReviewDueAt: string | undefined,
	asOf: Date,
): LearnerReviewQueueItem | null {
	const asOfMs = asOf.getTime();
	const effectiveDueAt = state.next_review_at ?? legacyReviewDueAt;
	const dueMs = validTime(effectiveDueAt);
	const isDue = state.state_label === "review_due" || (dueMs !== undefined && dueMs <= asOfMs);

	// Stable concepts with comfortable retrievability stay out of the active queue.
	if (state.state_label === "stable" && !isDue) {
		return null;
	}

	const retrievability = state.retrievability;
	const importance = goalImportanceForConcept(profile, state);
	const uncertaintyBonus = 1 + 0.45 * clamp(1 - state.estimate_confidence, 0, 1);

	let action: ReviewQueueAction;
	let reason: string;
	let dueUrgency = 1;
	let misconceptionBonus = 1;

	if (state.state_label === "misconception") {
		action = "repair";
		misconceptionBonus = 1.8;
		dueUrgency = 1.4;
		const activeMisc = profile.misconceptions.find((m) =>
			state.active_misconception_ids.includes(m.misconception_id),
		);
		reason = activeMisc
			? `存在活跃误区「${activeMisc.description}」，需优先反例修复`
			: `存在 ${state.active_misconception_ids.length} 条未修复误区，需优先纠正`;
	} else if (isDue) {
		action = "retrieve";
		const overdueDays = dueMs !== undefined ? Math.max(0, (asOfMs - dueMs) / 86_400_000) : 0;
		dueUrgency = 1.35 + Math.min(0.65, overdueDays * 0.08);
		const recallPct = retrievability !== undefined ? Math.round(retrievability * 100) : undefined;
		const ago = formatDaysSince(state.last_successful_retrieval_at ?? state.last_evidence_at, asOf);
		reason = recallPct !== undefined
			? `预计当前可提取概率 ${recallPct}%${ago ? `（上次成功提取在${ago}）` : ""}，建议先做无提示唤醒`
			: "已到建议巩固时间，先做一次低成本主动提取";
	} else if (state.state_label === "unknown") {
		action = "diagnose";
		dueUrgency = 1.05;
		reason = "暂无结构化练习或提取证据，可用一道最小诊断题确认起点";
	} else if (state.state_label === "learning") {
		action = "teach";
		dueUrgency = state.lapse_count > 0 ? 1.35 : 1.1;
		reason = state.lapse_count > 0
			? `近期有 ${state.lapse_count} 次应用失误，需先补讲关键机制再练习`
			: "目前只有接触记录或初步练习，尚未形成独立提取证据";
	} else if (state.state_label === "fragile") {
		if (state.mastery >= 0.65 && state.successful_transfer_count === 0) {
			action = "transfer";
			dueUrgency = 1.05;
			reason = "同构题已能作对，建议安排一道轻微变式验证迁移能力";
		} else {
			action = "retrieve";
			dueUrgency = 1.15;
			reason = "已有近期成功提取，但稳定度仍偏低，需无提示再巩固";
		}
	} else {
		// Stable but reached scheduled check-in date.
		action = "transfer";
		dueUrgency = 0.85;
		reason = "基础较稳定且已到回访节点，可做一次远迁移检验";
	}

	const retrievabilityRisk = 1 - clamp(retrievability ?? state.mastery, 0, 0.92);
	const priorityScore = Number(
		(importance * dueUrgency * Math.max(0.18, retrievabilityRisk) * uncertaintyBonus * misconceptionBonus).toFixed(4),
	);

	return {
		concept_id: state.concept_id,
		concept_name: state.concept_name,
		domain: state.domain,
		state_label: state.state_label,
		action,
		reason,
		priority_score: priorityScore,
		mastery: state.mastery,
		retrievability,
		estimate_confidence: state.estimate_confidence,
		stability_days: state.stability_days,
		next_review_at: effectiveDueAt,
		active_misconception_ids: [...state.active_misconception_ids],
		diagnosis: state.diagnosis,
		next_actions: [...state.next_actions],
	};
}

/**
 * Build a deterministic, reason-annotated review queue from L1 derived state.
 */
export function buildLearnerReviewQueue(
	profile: LearnerProfile,
	events: LearningEvent[],
	options: BuildReviewQueueOptions = {},
): LearnerReviewQueueItem[] {
	const asOf = options.asOf ?? new Date();
	const limit = Math.max(1, Math.min(100, options.limit ?? 20));
	const projected = projectLearnerKnowledge(profile, events, asOf);
	const legacyDueByConcept = new Map(
		profile.knowledge_states.map((item) => [item.concept_id, item.review_due_at]),
	);

	const items: LearnerReviewQueueItem[] = [];
	for (const state of projected) {
		const classified = classifyReviewItem(profile, state, legacyDueByConcept.get(state.concept_id), asOf);
		if (classified) items.push(classified);
	}

	return items
		.sort((a, b) =>
			b.priority_score - a.priority_score
			|| a.mastery - b.mastery
			|| a.concept_id.localeCompare(b.concept_id),
		)
		.slice(0, limit);
}

/**
 * Return chronological (newest-first) evidence entries for one concept.
 */
export function summarizeConceptEvidence(
	events: LearningEvent[],
	conceptId: string,
	options: { limit?: number } = {},
): ConceptEvidenceTimelineEntry[] {
	const limit = Math.max(1, Math.min(200, options.limit ?? 50));
	return collectLearningEvidence(events)
		.filter((item) => item.concept_id === conceptId)
		.sort((a, b) => (validTime(b.occurred_at) ?? 0) - (validTime(a.occurred_at) ?? 0))
		.slice(0, limit)
		.map((item) => ({
			evidence_id: item.evidence_id,
			event_id: item.event_id,
			occurred_at: item.occurred_at,
			kind: item.kind,
			result: item.result,
			score: item.score,
			hint_level: item.hint_level,
			delay_seconds: item.delay_seconds,
			evaluator: item.evaluator,
			evaluator_confidence: item.evaluator_confidence,
			weight: Number(evidenceWeight(item).toFixed(4)),
			misconception_id: item.misconception_id,
			legacy: item.metadata?.legacy === true,
			metadata: item.metadata,
		}));
}
