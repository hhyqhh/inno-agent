import { describe, expect, it } from "vitest";
import { createLearningEvidenceEvent } from "./evidence.js";
import { buildLearnerReviewQueue, summarizeConceptEvidence } from "./review-policy.js";
import { createDefaultProfile } from "./types.js";

describe("learner review policy", () => {
	it("prioritizes active misconceptions before due reviews and unknown concepts", () => {
		const profile = createDefaultProfile("student");
		profile.misconceptions.push({
			misconception_id: "misc_force",
			concept_id: "physics.force",
			description: "把惯性当成力",
			status: "active",
			severity: 0.9,
			confidence: 0.9,
			first_seen_at: "2026-08-01T00:00:00.000Z",
			last_seen_at: "2026-08-01T00:00:00.000Z",
			evidence_ids: [],
			repair_strategy: "对比受力图",
		});

		const oldRetrieval = createLearningEvidenceEvent(
			"student",
			{
				concept_id: "math.calculus",
				kind: "free_recall",
				result: "correct",
				hint_level: 0,
				evaluator: "teacher",
				evaluator_confidence: 1,
			},
			new Date("2026-08-01T00:00:00.000Z"),
		);

		const exposureOnly = createLearningEvidenceEvent(
			"student",
			{
				concept_id: "rust.lifetimes",
				kind: "exposure",
				result: "unknown",
				evaluator: "teacher",
				evaluator_confidence: 1,
			},
			new Date("2026-08-10T00:00:00.000Z"),
		);

		profile.knowledge_states.push({
			concept_id: "chem.bonding",
			concept_name: "化学键",
			domain: "chemistry",
			mastery: 0.05,
			confidence: 0.1,
			stability: 0.1,
			evidence_ids: [],
			diagnosis: "",
			next_actions: [],
		});

		const queue = buildLearnerReviewQueue(
			profile,
			[oldRetrieval, exposureOnly],
			{ asOf: new Date("2026-08-15T00:00:00.000Z"), limit: 10 },
		);

		expect(queue.map((item) => [item.concept_id, item.action])).toEqual([
			["physics.force", "repair"],
			["math.calculus", "retrieve"],
			["rust.lifetimes", "teach"],
			["chem.bonding", "diagnose"],
		]);
		expect(queue[0].reason).toContain("活跃误区");
		expect(queue[1].reason).toContain("可提取概率");
	});

	it("returns concept evidence timeline sorted newest-first with weights", () => {
		const e1 = createLearningEvidenceEvent(
			"student",
			{
				concept_id: "rust.ownership",
				kind: "exposure",
				result: "unknown",
				evaluator: "teacher",
				evaluator_confidence: 1,
			},
			new Date("2026-08-01T00:00:00.000Z"),
		);
		const e2 = createLearningEvidenceEvent(
			"student",
			{
				concept_id: "rust.ownership",
				kind: "application",
				result: "correct",
				hint_level: 0,
				evaluator: "deterministic",
				evaluator_confidence: 1,
			},
			new Date("2026-08-05T00:00:00.000Z"),
		);

		const timeline = summarizeConceptEvidence([e1, e2], "rust.ownership");
		expect(timeline).toHaveLength(2);
		expect(timeline[0].kind).toBe("application");
		expect(timeline[0].weight).toBeGreaterThan(timeline[1].weight);
		expect(timeline[1].kind).toBe("exposure");
		expect(timeline[1].weight).toBe(0);
	});
});
