import { apiFetch } from "./client.js";
import type { LearnerProfile, LearningGoal, KnowledgeState, Misconception, LearnerPreferences } from "../types/learner.js";

export async function getLearnerProfile(): Promise<LearnerProfile> {
	return apiFetch<LearnerProfile>("/api/learner/profile");
}

export async function patchLearnerProfile(patch: { profile_summary?: string; preferences?: LearnerPreferences }): Promise<LearnerProfile> {
	return apiFetch<LearnerProfile>("/api/learner/profile", {
		method: "PATCH",
		body: JSON.stringify(patch),
	});
}

export async function generateLearnerSummary(): Promise<string> {
	const res = await apiFetch<{ summary: string }>("/api/learner/profile/summary/generate", {
		method: "POST",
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
