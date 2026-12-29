import { apiFetch } from "./client.js";
import type {
	ConceptEvidenceResponse,
	EvidenceEvaluator,
	EvidenceKind,
	EvidenceResult,
	KnowledgeState,
	LearnerPreferences,
	LearnerProfile,
	LearnerReviewQueueResponse,
	LearnerStateResponse,
	LearningDirection,
	LearningGoal,
	Misconception,
	PrerequisiteAssessmentResponse,
	RebuildProjectionResponse,
} from "../types/learner.js";

export async function getLearnerProfile(): Promise<LearnerProfile> {
	return apiFetch<LearnerProfile>("/api/learner/profile");
}

export async function patchLearnerProfile(patch: {
	profile_summary?: string;
	preferences?: LearnerPreferences;
	directions?: LearningDirection[];
	hero_theme_id?: string;
}): Promise<LearnerProfile> {
	return apiFetch<LearnerProfile>("/api/learner/profile", {
		method: "PATCH",
		body: JSON.stringify(patch),
	});
}

export async function generateLearnerSummary(directionName?: string): Promise<string> {
	const res = await apiFetch<{ summary: string }>("/api/learner/profile/summary/generate", {
		method: "POST",
		...(directionName?.trim()
			? { body: JSON.stringify({ direction_name: directionName.trim() }) }
			: {}),
	});
	return typeof res.summary === "string" ? res.summary.trim() : "";
}

export async function suggestGoalCriteria(title: string, type: LearningGoal["type"]): Promise<string[]> {
	const res = await apiFetch<{ criteria: string[] }>("/api/learner/profile/goals/suggest-criteria", {
		method: "POST",
		body: JSON.stringify({ title, type }),
	});
	return Array.isArray(res.criteria) ? res.criteria : [];
}

export async function createGoal(input: Partial<LearningGoal>): Promise<LearningGoal> {
	return apiFetch<LearningGoal>("/api/learner/profile/goals", {
		method: "POST",
		body: JSON.stringify(input),
	});
}

export async function updateGoal(goalId: string, patch: Partial<LearningGoal>): Promise<LearningGoal> {
	return apiFetch<LearningGoal>(`/api/learner/profile/goals/${encodeURIComponent(goalId)}`, {
		method: "PATCH",
		body: JSON.stringify(patch),
	});
}

export async function deleteGoal(goalId: string): Promise<void> {
	await apiFetch(`/api/learner/profile/goals/${encodeURIComponent(goalId)}`, { method: "DELETE" });
}

export async function updateKnowledge(conceptId: string, patch: Partial<KnowledgeState>): Promise<KnowledgeState> {
	return apiFetch<KnowledgeState>(`/api/learner/profile/knowledge/${encodeURIComponent(conceptId)}`, {
		method: "PATCH",
		body: JSON.stringify(patch),
	});
}

export async function updateMisconception(miscId: string, patch: Partial<Misconception>): Promise<Misconception> {
	return apiFetch<Misconception>(`/api/learner/profile/misconceptions/${encodeURIComponent(miscId)}`, {
		method: "PATCH",
		body: JSON.stringify(patch),
	});
}

export async function getLearnerState(asOf?: string): Promise<LearnerStateResponse> {
	const query = asOf ? `?asOf=${encodeURIComponent(asOf)}` : "";
	return apiFetch<LearnerStateResponse>(`/api/learner/state${query}`);
}

export async function getLearnerReviewQueue(options?: {
	asOf?: string;
	limit?: number;
}): Promise<LearnerReviewQueueResponse> {
	const params = new URLSearchParams();
	if (options?.asOf) params.set("asOf", options.asOf);
	if (typeof options?.limit === "number") params.set("limit", String(options.limit));
	const suffix = params.toString() ? `?${params.toString()}` : "";
	return apiFetch<LearnerReviewQueueResponse>(`/api/learner/review-queue${suffix}`);
}

export async function getConceptEvidence(
	conceptId: string,
	limit = 30,
): Promise<ConceptEvidenceResponse> {
	return apiFetch<ConceptEvidenceResponse>(
		`/api/learner/concepts/${encodeURIComponent(conceptId)}/evidence?limit=${limit}`,
	);
}

export async function recordLearnerEvidence(input: {
	concept_id: string;
	concept_name?: string;
	domain?: string;
	kind: EvidenceKind;
	result: EvidenceResult;
	score?: number;
	hint_level?: 0 | 1 | 2 | 3;
	delay_seconds?: number;
	evaluator: EvidenceEvaluator;
	evaluator_confidence: number;
	misconception_id?: string;
	dedupe_key?: string;
}): Promise<{ recorded: boolean; duplicate: boolean }> {
	return apiFetch(`/api/learner/evidence`, {
		method: "POST",
		body: JSON.stringify(input),
	});
}

export async function getConceptPrerequisites(
	conceptId: string,
	scope?: string,
): Promise<PrerequisiteAssessmentResponse> {
	const query = scope ? `?scope=${encodeURIComponent(scope)}` : "";
	return apiFetch<PrerequisiteAssessmentResponse>(
		`/api/learner/prerequisites/${encodeURIComponent(conceptId)}${query}`,
	);
}

export async function rebuildLearnerState(): Promise<RebuildProjectionResponse> {
	return apiFetch<RebuildProjectionResponse>("/api/learner/rebuild", {
		method: "POST",
	});
}
