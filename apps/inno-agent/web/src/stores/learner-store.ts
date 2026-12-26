import { create } from "zustand";
import {
	getLearnerProfile,
	patchLearnerProfile,
	createGoal as apiCreateGoal,
	updateGoal as apiUpdateGoal,
	deleteGoal as apiDeleteGoal,
	updateKnowledge as apiUpdateKnowledge,
	updateMisconception as apiUpdateMisconception,
} from "../api/learner.js";
import type {
	LearnerProfile,
	LearningGoal,
	KnowledgeState,
	Misconception,
	LearnerPreferences,
} from "../types/learner.js";

export interface LearnerState {
	profile: LearnerProfile | null;
	isLoading: boolean;
	hasLoaded: boolean;
	isSaving: boolean;
	error: string | null;
	load: () => Promise<void>;
	patchSummary: (summary: string) => Promise<void>;
	patchPreferences: (prefs: LearnerPreferences) => Promise<void>;
	addGoal: (input: Partial<LearningGoal>) => Promise<LearningGoal>;
	patchGoal: (goalId: string, patch: Partial<LearningGoal>) => Promise<void>;
	deleteGoal: (goalId: string) => Promise<void>;
	patchKnowledge: (conceptId: string, patch: Partial<KnowledgeState>) => Promise<void>;
	patchMisconception: (miscId: string, patch: Partial<Misconception>) => Promise<void>;
}

let loadPromise: Promise<void> | null = null;

export const useLearnerStore = create<LearnerState>()((set, get) => ({
	profile: null,
	isLoading: false,
	hasLoaded: false,
	isSaving: false,
	error: null,

	async load(): Promise<void> {
		// Deduplicate concurrent loads (e.g. hover prefetch + page mount).
		if (loadPromise) return loadPromise;
		if (!get().hasLoaded) {
			set({ isLoading: true, error: null });
		}
		loadPromise = (async () => {
			try {
				const profile = await getLearnerProfile();
				set({ profile, error: null, hasLoaded: true });
			} catch (err) {
				if (!get().hasLoaded) {
					set({ error: err instanceof Error ? err.message : String(err) });
				}
			} finally {
				loadPromise = null;
				set({ isLoading: false });
			}
		})();
		return loadPromise;
	},

	async patchSummary(summary: string): Promise<void> {
		set({ isSaving: true });
		try {
			const profile = await patchLearnerProfile({ profile_summary: summary });
			set({ profile });
		} finally {
			set({ isSaving: false });
		}
	},

	async patchPreferences(prefs: LearnerPreferences): Promise<void> {
		set({ isSaving: true });
		try {
			const profile = await patchLearnerProfile({ preferences: prefs });
			set({ profile });
		} finally {
			set({ isSaving: false });
		}
	},

	async addGoal(input: Partial<LearningGoal>): Promise<LearningGoal> {
		const goal = await apiCreateGoal(input);
		set((state) => (state.profile ? { profile: { ...state.profile, goals: [goal, ...state.profile.goals] } } : state));
		return goal;
	},

	async patchGoal(goalId: string, patch: Partial<LearningGoal>): Promise<void> {
		const updated = await apiUpdateGoal(goalId, patch);
		set((state) => (state.profile
			? { profile: { ...state.profile, goals: state.profile.goals.map((g) => (g.goal_id === goalId ? updated : g)) } }
			: state));
	},

	async deleteGoal(goalId: string): Promise<void> {
		await apiDeleteGoal(goalId);
		set((state) => (state.profile
			? { profile: { ...state.profile, goals: state.profile.goals.filter((g) => g.goal_id !== goalId) } }
			: state));
	},

	async patchKnowledge(conceptId: string, patch: Partial<KnowledgeState>): Promise<void> {
		const updated = await apiUpdateKnowledge(conceptId, patch);
		set((state) => (state.profile
			? {
				profile: {
					...state.profile,
					knowledge_states: state.profile.knowledge_states.map((k) =>
						k.concept_id === conceptId ? updated : k,
					),
				},
			}
			: state));
	},

	async patchMisconception(miscId: string, patch: Partial<Misconception>): Promise<void> {
		const updated = await apiUpdateMisconception(miscId, patch);
		set((state) => (state.profile
			? {
				profile: {
					...state.profile,
					misconceptions: state.profile.misconceptions.map((m) =>
						m.misconception_id === miscId ? updated : m,
					),
				},
			}
			: state));
	},
}));
