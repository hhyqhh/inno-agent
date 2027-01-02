import { describe, expect, it } from "vitest";
import { applyLearningEventToProfile } from "./auto-profile.js";
import { createDefaultProfile, createLearningEvent, type LearningGoal } from "./types.js";

function makeGoal(title: string, overrides: Partial<LearningGoal> = {}): LearningGoal {
	return {
		goal_id: `goal_${title}`,
		title,
		type: "skill",
		priority: 0.8,
		status: "active",
		success_criteria: [],
		source: "user_declared",
		updated_at: "2026-08-01T00:00:00.000Z",
		...overrides,
	};
}

function archiveEvent(goalDescription: string) {
	return createLearningEvent("default", "goal_declared", {}, {
		goal_description: goalDescription,
		action: "archived",
	});
}

describe("goal archiving: generic topic matching", () => {
	it("archives a non-programming goal (the hardcoded-regex blind spot)", () => {
		const profile = createDefaultProfile();
		profile.goals.push(makeGoal("吉他入门"));

		const changed = applyLearningEventToProfile(profile, archiveEvent("不再学习吉他"), { updateSummary: false });

		expect(changed).toBe(true);
		expect(profile.goals[0].status).toBe("archived");
		expect(profile.goals[0].priority).toBe(0);
	});

	it("still archives programming-language goals after the regex removal", () => {
		const profile = createDefaultProfile();
		profile.goals.push(makeGoal("Rust 所有权进阶"));

		applyLearningEventToProfile(profile, archiveEvent("stop learning rust"), { updateSummary: false });

		expect(profile.goals[0].status).toBe("archived");
	});

	it("matches a partial topic mention against a longer goal title", () => {
		const profile = createDefaultProfile();
		profile.goals.push(makeGoal("高等数学·微积分专项"));

		applyLearningEventToProfile(profile, archiveEvent("我不想学数学了"), { updateSummary: false });

		expect(profile.goals[0].status).toBe("archived");
	});

	it("does not archive goals on unrelated text", () => {
		const profile = createDefaultProfile();
		profile.goals.push(makeGoal("吉他入门"));

		applyLearningEventToProfile(profile, archiveEvent("我不想学做饭了"), { updateSummary: false });

		expect(profile.goals[0].status).toBe("active");
	});

	it("matches 2-char language tokens only on word boundaries", () => {
		const profile = createDefaultProfile();
		profile.goals.push(makeGoal("Build good habits"));

		// "go" must not substring-match "good".
		applyLearningEventToProfile(profile, archiveEvent("stop learning go"), { updateSummary: false });

		expect(profile.goals[0].status).toBe("active");
	});

	it("archives knowledge states tied to the archived topic", () => {
		const profile = createDefaultProfile();
		profile.goals.push(makeGoal("吉他入门"));
		applyLearningEventToProfile(
			profile,
			createLearningEvent("default", "concept_explained", { concept_ids: ["music.吉他基础和弦"] }, { topic: "吉他和弦" }),
			{ updateSummary: false },
		);
		expect(profile.knowledge_states[0].next_actions.length).toBeGreaterThan(0);

		applyLearningEventToProfile(profile, archiveEvent("不再学习吉他"), { updateSummary: false });

		expect(profile.knowledge_states[0].next_actions).toEqual([]);
		expect(profile.knowledge_states[0].diagnosis).toContain("归档");
	});

	it("matches a single-char CJK topic against a longer goal title", () => {
		const profile = createDefaultProfile();
		profile.goals.push(makeGoal("钢琴入门"));

		// "琴" is a lone CJK char after intent stripping — no bigram exists,
		// so only the unigram fallback can match it.
		applyLearningEventToProfile(profile, archiveEvent("不学琴"), { updateSummary: false });

		expect(profile.goals[0].status).toBe("archived");
	});

	it("never matches a goal with an empty title (includes(\"\") is always true)", () => {
		const profile = createDefaultProfile();
		profile.goals.push(makeGoal("", { goal_id: "goal_empty" }));

		applyLearningEventToProfile(profile, archiveEvent("不再学习吉他"), { updateSummary: false });

		expect(profile.goals[0].status).toBe("active");
	});

	it("never matches a knowledge state with an empty concept_id", () => {
		const profile = createDefaultProfile();
		applyLearningEventToProfile(
			profile,
			createLearningEvent("default", "concept_explained", { concept_ids: [""] }, { topic: "x" }),
			{ updateSummary: false },
		);
		const state = profile.knowledge_states.find((s) => s.concept_id === "");
		expect(state).toBeDefined();
		const actionsBefore = state!.next_actions.length;

		applyLearningEventToProfile(profile, archiveEvent("不再学习吉他"), { updateSummary: false });

		// A match would have cleared next_actions; they must be untouched.
		expect(state!.next_actions).toHaveLength(actionsBefore);
	});
});

describe("knowledge state projection boundary", () => {
	it("creates concept shells on non-evidence events without mutating mastery heuristics", () => {
		const profile = createDefaultProfile();
		const ctx = { concept_ids: ["programming.python.decorators"] };

		applyLearningEventToProfile(profile, createLearningEvent("default", "exercise_attempt", ctx, {}), { updateSummary: false });
		expect(profile.knowledge_states[0].concept_id).toBe("programming.python.decorators");
		expect(profile.knowledge_states[0].mastery).toBe(0.05);
	});

	it("never counts the same event twice (evidence idempotency)", () => {
		const profile = createDefaultProfile();
		const event = createLearningEvent("default", "concept_explained", { concept_ids: ["a.b"] }, {});
		applyLearningEventToProfile(profile, event, { updateSummary: false });
		const once = profile.knowledge_states[0].evidence_ids.length;
		applyLearningEventToProfile(profile, event, { updateSummary: false });
		expect(profile.knowledge_states[0].evidence_ids.length).toBe(once);
		expect(profile.knowledge_states[0].mastery).toBe(0.05);
	});

	it("does not let heuristic v1 events overwrite state-engine v2 projections", () => {
		const profile = createDefaultProfile();
		profile.knowledge_states.push({
			concept_id: "bayes",
			concept_name: "Bayes Theorem",
			domain: "math",
			mastery: 0.62,
			confidence: 0.8,
			stability: 0.7,
			estimate_confidence: 0.75,
			state_label: "learning",
			last_evidence_at: "2027-01-01T10:00:00.000Z",
			review_due_at: "2027-01-08T10:00:00.000Z",
			evidence_ids: ["ev-1"],
			diagnosis: "v2 diagnosis",
			next_actions: ["v2 action"],
		});
		const v1 = createLearningEvent("default", "exercise_attempt", { concept_ids: ["bayes"] }, { topic: "Bayes" });
		applyLearningEventToProfile(profile, v1, { updateSummary: false });
		expect(profile.knowledge_states[0].review_due_at).toBe("2027-01-08T10:00:00.000Z");
		expect(profile.knowledge_states[0].diagnosis).toBe("v2 diagnosis");
		expect(profile.knowledge_states[0].next_actions).toEqual(["v2 action"]);
		expect(profile.knowledge_states[0].evidence_ids).toContain(v1.event_id);
	});
});
