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

export type GoalType = "skill" | "concept" | "project" | "exam" | "habit";
export type GoalStatus = "active" | "paused" | "completed" | "archived";

export interface LearningGoal {
	goal_id: string;
	title: string;
	type: GoalType;
	priority: number;
	status: GoalStatus;
	success_criteria: string[];
	source: "user_declared" | "agent_inferred" | "imported";
	updated_at: string;
}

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

export type KnowledgeStateLabel =
	| "unknown"
	| "learning"
	| "fragile"
	| "review_due"
	| "stable"
	| "misconception";

export type ReviewQueueAction = "diagnose" | "retrieve" | "repair" | "teach" | "transfer";

export interface KnowledgeState {
	concept_id: string;
	concept_name: string;
	domain: string;
	mastery: number;
	confidence: number;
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

export interface DerivedKnowledgeStateView {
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

export interface ConceptEvidenceResponse {
	concept_id: string;
	concept_name: string;
	state: DerivedKnowledgeStateView | null;
	items: ConceptEvidenceTimelineEntry[];
}

export interface PrerequisiteEdgeView {
	target_concept_id: string;
	prerequisite_concept_id: string;
	relation: "required" | "supporting";
	required_level: number;
	importance: number;
	source: "curated" | "teacher" | "imported" | "model_inferred";
	source_confidence: number;
	rationale: string;
	scope?: string;
}

export interface PrerequisiteAssessmentResponse {
	target_concept_id: string;
	scope: string | null;
	edges: PrerequisiteEdgeView[];
	decision: {
		action: string;
		reason: string;
	};
}

export interface LearnerStateResponse {
	learner_id: string;
	version: number;
	as_of: string;
	model_version: string;
	stale: boolean;
	projection: LearnerStateProjectionMeta | null;
	states: DerivedKnowledgeStateView[];
	review_due_count: number;
	active_misconceptions: Misconception[];
}

export interface LearnerReviewQueueResponse {
	as_of: string;
	model_version: string;
	total: number;
	items: LearnerReviewQueueItem[];
}

export interface RebuildProjectionResponse {
	profile: LearnerProfile;
	states: DerivedKnowledgeStateView[];
	rebuilt_concepts: number;
	event_count: number;
	projection: LearnerStateProjectionMeta;
}

export type MisconceptionStatus = "active" | "repairing" | "resolved" | "stale";

export interface Misconception {
	misconception_id: string;
	concept_id: string;
	description: string;
	status: MisconceptionStatus;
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
