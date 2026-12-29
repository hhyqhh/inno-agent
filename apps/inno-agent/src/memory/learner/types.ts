import { randomUUID } from "node:crypto";

// ============================================================================
// Learner Profile Types
// ============================================================================

export interface LearnerStateProjectionMeta {
	schema_version: 2;
	model_version: string;
	projected_at: string;
	last_event_id?: string;
	last_event_count?: number;
}

export interface LearningDirection {
	direction_id: string;
	name: string;
	theme_id: string;
	active: boolean;
	summary?: string;
	/** Per-dimension preference overrides; omitted or empty dimensions inherit global `profile.preferences`. `null` inherits all. */
	preferences?: Partial<LearnerPreferences> | null;
	/** Optional domain keys linked to this learning direction. */
	domain_keys?: string[];
	updated_at: string;
}

export interface LearnerProfile {
	learner_id: string;
	version: number;
	updated_at: string;
	projection?: LearnerStateProjectionMeta;
	hero_theme_id?: string;
	directions?: LearningDirection[];
	goals: LearningGoal[];
	knowledge_states: KnowledgeState[];
	misconceptions: Misconception[];
	preferences: LearnerPreferences;
	profile_summary: string;
}

export interface LearningGoal {
	goal_id: string;
	title: string;
	type: "skill" | "concept" | "project" | "exam" | "habit";
	priority: number;
	status: "active" | "paused" | "completed" | "archived";
	success_criteria: string[];
	source: "user_declared" | "agent_inferred" | "imported";
	updated_at: string;
}

export interface KnowledgeState {
	concept_id: string;
	concept_name: string;
	domain: string;
	/**
	 * Evidence-projected mastery score in [0,1] computed by state-engine.ts.
	 */
	mastery: number;
	/** Heuristic: how much evidence backs the mastery score. Not statistical confidence. */
	confidence: number;
	/** Heuristic: resistance to decay. Grows with positive deltas; no real forgetting model. */
	stability: number;
	estimate_confidence?: number;
	stability_days?: number;
	retrievability?: number;
	state_label?: KnowledgeStateLabel;
	last_evidence_at?: string;
	last_successful_retrieval_at?: string;
	last_result?: EvidenceResult;
	exposure_count?: number;
	retrieval_count?: number;
	lapse_count?: number;
	successful_transfer_count?: number;
	last_practiced_at?: string;
	review_due_at?: string;
	evidence_ids: string[];
	diagnosis: string;
	next_actions: string[];
}

export interface Misconception {
	misconception_id: string;
	concept_id: string;
	description: string;
	status: "active" | "repairing" | "resolved" | "stale";
	severity: number;
	confidence: number;
	first_seen_at: string;
	last_seen_at: string;
	evidence_ids: string[];
	repair_strategy: string;
}

export interface LearnerPreferences {
	explanation_style: string[];
	practice_style: string[];
	feedback_tone: string[];
	avoid: string[];
}

// ============================================================================
// Learning Event Types
// ============================================================================

export type LearningEventType =
	| "goal_declared"
	| "exercise_attempt"
	| "concept_explained"
	| "learning_evidence"
	| "self_assessed"
	| "preference_stated"
	| "feedback_received"
	| "milestone_reached";

export type EvidenceKind =
	| "exposure"
	| "recognition"
	| "guided_recall"
	| "free_recall"
	| "application"
	| "transfer"
	| "self_report"
	| "manual_override";

export type EvidenceResult = "correct" | "partial" | "incorrect" | "unknown";

export type EvidenceEvaluator = "deterministic" | "rubric" | "model" | "teacher" | "self";

export interface LearningEvidence {
	evidence_id: string;
	event_id: string;
	learner_id: string;
	concept_id: string;
	occurred_at: string;
	kind: EvidenceKind;
	result: EvidenceResult;
	score?: number;
	hint_level: 0 | 1 | 2 | 3;
	delay_seconds?: number;
	transfer_distance?: number;
	learner_confidence?: number;
	evaluator: EvidenceEvaluator;
	evaluator_confidence: number;
	session_id?: string;
	/** Explicitly links a repair check to one known misconception. */
	misconception_id?: string;
	metadata?: Record<string, unknown>;
}

export type KnowledgeStateLabel =
	| "unknown"
	| "learning"
	| "fragile"
	| "review_due"
	| "stable"
	| "misconception";

export interface DerivedKnowledgeState {
	concept_id: string;
	concept_name: string;
	domain: string;
	mastery: number;
	estimate_confidence: number;
	stability_days: number;
	retrievability?: number;
	last_evidence_at?: string;
	last_successful_retrieval_at?: string;
	last_result?: EvidenceResult;
	next_review_at?: string;
	exposure_count: number;
	retrieval_count: number;
	lapse_count: number;
	successful_transfer_count: number;
	active_misconception_ids: string[];
	evidence_ids: string[];
	state_label: KnowledgeStateLabel;
	diagnosis: string;
	next_actions: string[];
}

export type ReviewQueueAction = "diagnose" | "retrieve" | "repair" | "teach" | "transfer";

export interface LearnerReviewQueueItem {
	concept_id: string;
	concept_name: string;
	domain: string;
	state_label: KnowledgeStateLabel;
	action: ReviewQueueAction;
	reason: string;
	priority_score: number;
	mastery: number;
	retrievability?: number;
	estimate_confidence: number;
	stability_days: number;
	next_review_at?: string;
	active_misconception_ids: string[];
	diagnosis: string;
	next_actions: string[];
}

export interface LearningEvent {
	schema_version?: 1 | 2;
	event_id: string;
	learner_id: string;
	timestamp: string;
	event_type: LearningEventType;
	context: {
		goal_id?: string;
		concept_ids?: string[];
		session_id?: string;
	};
	payload: Record<string, unknown>;
	dedupe_key?: string;
	evidence?: LearningEvidence;
	derived_signals?: {
		misconception_candidates?: string[];
		affect?: string;
		preference_candidates?: string[];
	};
}

// ============================================================================
// Context Pack (injected into system prompt)
// ============================================================================

export interface LearnerContextPack {
	active_goal?: string;
	active_directions?: {
		name: string;
		summary?: string;
		preferences_override?: string[];
	}[];
	relevant_concepts: {
		concept_id: string;
		mastery: number;
		diagnosis: string;
		estimate_confidence?: number;
		retrievability?: number;
		state_label?: KnowledgeStateLabel;
		recommended_action?: string;
	}[];
	active_misconceptions: string[];
	teaching_hints: string[];
	recent_events?: {
		event_id: string;
		event_type: LearningEventType;
		timestamp: string;
		summary: string;
	}[];
	review_due_concepts?: {
		concept_id: string;
		review_due_at: string;
		mastery: number;
	}[];
}

// ============================================================================
// Factory Functions
// ============================================================================

export function createDefaultProfile(learnerId?: string): LearnerProfile {
	return {
		learner_id: learnerId ?? "default",
		version: 0,
		updated_at: new Date().toISOString(),
		goals: [],
		knowledge_states: [],
		misconceptions: [],
		preferences: {
			explanation_style: [],
			practice_style: [],
			feedback_tone: [],
			avoid: [],
		},
		profile_summary: "",
	};
}

export function createLearningEvent(
	learnerId: string,
	eventType: LearningEventType,
	context: LearningEvent["context"],
	payload: Record<string, unknown>,
	derivedSignals?: LearningEvent["derived_signals"],
): LearningEvent {
	return {
		event_id: `evt_${randomUUID().slice(0, 8)}`,
		learner_id: learnerId,
		timestamp: new Date().toISOString(),
		event_type: eventType,
		context,
		payload,
		derived_signals: derivedSignals,
	};
}
