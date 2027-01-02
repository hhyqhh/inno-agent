import { create } from "zustand";
import {
	getLearnerProfile,
	getLearnerReviewQueue,
	getLearnerState,
	patchLearnerProfile,
	rebuildLearnerState as apiRebuildLearnerState,
	createGoal as apiCreateGoal,
	updateGoal as apiUpdateGoal,
	deleteGoal as apiDeleteGoal,
	updateKnowledge as apiUpdateKnowledge,
	updateMisconception as apiUpdateMisconception,
} from "../api/learner.js";
import type {
	DerivedKnowledgeStateView,
	LearnerProfile,
	LearningDirection,
	LearningGoal,
	KnowledgeState,
	Misconception,
	LearnerPreferences,
	LearnerReviewQueueItem,
} from "../types/learner.js";

export interface LearnerProfilePatchInput {
	profile_summary?: string;
	preferences?: LearnerPreferences;
	directions?: LearningDirection[];
	hero_theme_id?: string;
}

export interface LearnerState {
	profile: LearnerProfile | null;
	reviewQueue: LearnerReviewQueueItem[] | null;
	dynamicStates: Record<string, DerivedKnowledgeStateView>;
	projectionStale: boolean;
	isLoading: boolean;
	hasLoaded: boolean;
	isSaving: boolean;
	isRebuilding: boolean;
	error: string | null;
	load: () => Promise<void>;
	rebuild: () => Promise<void>;
	patchProfile: (patch: LearnerProfilePatchInput) => Promise<void>;
	patchHeroTheme: (themeId: string) => Promise<void>;
	patchSummary: (summary: string) => Promise<void>;
	patchPreferences: (prefs: LearnerPreferences) => Promise<void>;
	addGoal: (input: Partial<LearningGoal>) => Promise<LearningGoal>;
	patchGoal: (goalId: string, patch: Partial<LearningGoal>) => Promise<void>;
	deleteGoal: (goalId: string) => Promise<void>;
	patchKnowledge: (conceptId: string, patch: Partial<KnowledgeState>) => Promise<void>;
	patchMisconception: (miscId: string, patch: Partial<Misconception>) => Promise<void>;
}

let loadPromise: Promise<void> | null = null;

function indexDerivedStates(states: DerivedKnowledgeStateView[]): Record<string, DerivedKnowledgeStateView> {
	const map: Record<string, DerivedKnowledgeStateView> = {};
	for (const item of states) {
		map[item.concept_id] = item;
	}
	return map;
}

async function fetchV2Overlay() {
	const [stateRes, queueRes] = await Promise.allSettled([
		getLearnerState(),
		getLearnerReviewQueue({ limit: 25 }),
	]);
	return {
		dynamicStates:
			stateRes.status === "fulfilled" && Array.isArray(stateRes.value?.states)
				? indexDerivedStates(stateRes.value.states)
				: null,
		projectionStale: stateRes.status === "fulfilled" ? Boolean(stateRes.value?.stale) : false,
		reviewQueue:
			queueRes.status === "fulfilled" && Array.isArray(queueRes.value?.items)
				? queueRes.value.items
				: null,
	};
}

export const useLearnerStore = create<LearnerState>()((set, get) => ({
	profile: null,
	reviewQueue: null,
	dynamicStates: {},
	projectionStale: false,
	isLoading: false,
	hasLoaded: false,
	isSaving: false,
	isRebuilding: false,
	error: null,

	async load(): Promise<void> {
		// Deduplicate concurrent loads (e.g. hover prefetch + page mount).
		if (loadPromise) return loadPromise;
		if (!get().hasLoaded) {
			set({ isLoading: true, error: null });
		}
		loadPromise = (async () => {
			try {
				const [profile, overlay] = await Promise.all([getLearnerProfile(), fetchV2Overlay()]);
				set({
					profile,
					...(overlay.dynamicStates ? { dynamicStates: overlay.dynamicStates } : {}),
					...(overlay.reviewQueue ? { reviewQueue: overlay.reviewQueue } : {}),
					projectionStale: overlay.projectionStale,
					error: null,
					hasLoaded: true,
				});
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

	async rebuild(): Promise<void> {
		set({ isRebuilding: true, error: null });
		try {
			const res = await apiRebuildLearnerState();
			const queueRes = await getLearnerReviewQueue({ limit: 25 }).catch(() => null);
			set({
				profile: res.profile,
				dynamicStates: indexDerivedStates(res.states),
				...(queueRes ? { reviewQueue: queueRes.items } : {}),
				projectionStale: false,
			});
		} finally {
			set({ isRebuilding: false });
		}
	},

	async patchProfile(patch: LearnerProfilePatchInput): Promise<void> {
		set({ isSaving: true });
		try {
			const profile = await patchLearnerProfile(patch);
			set({ profile });
		} finally {
			set({ isSaving: false });
		}
	},

	async patchHeroTheme(themeId: string): Promise<void> {
		await get().patchProfile({ hero_theme_id: themeId });
	},

	async patchSummary(summary: string): Promise<void> {
		await get().patchProfile({ profile_summary: summary });
	},

	async patchPreferences(prefs: LearnerPreferences): Promise<void> {
		await get().patchProfile({ preferences: prefs });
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
		const overlay = await fetchV2Overlay();
		set((state) => (state.profile
			? {
				profile: {
					...state.profile,
					knowledge_states: state.profile.knowledge_states.map((k) =>
						k.concept_id === conceptId ? updated : k,
					),
				},
				...(overlay.dynamicStates ? { dynamicStates: overlay.dynamicStates } : {}),
				...(overlay.reviewQueue ? { reviewQueue: overlay.reviewQueue } : {}),
				projectionStale: overlay.projectionStale,
			}
			: state));
	},

	async patchMisconception(miscId: string, patch: Partial<Misconception>): Promise<void> {
		const updated = await apiUpdateMisconception(miscId, patch);
		const overlay = await fetchV2Overlay();
		set((state) => (state.profile
			? {
				profile: {
					...state.profile,
					misconceptions: state.profile.misconceptions.map((m) =>
						m.misconception_id === miscId ? updated : m,
					),
				},
				...(overlay.dynamicStates ? { dynamicStates: overlay.dynamicStates } : {}),
				...(overlay.reviewQueue ? { reviewQueue: overlay.reviewQueue } : {}),
				projectionStale: overlay.projectionStale,
			}
			: state));
	},
}));
