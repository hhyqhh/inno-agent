import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createFixedLearnerClock } from "./clock.js";
import { loadEventsAsync, loadProfileAsync, recordEventAsync, saveProfile } from "./profile-store.js";
import { patchProfileAsync } from "./profile-updater.js";
import {
	isProjectionStale,
	LEARNER_MODEL_VERSION,
	rebuildLearnerProfileFromEventsAsync,
	recordEvidenceAndProjectAsync,
	recordManualMasteryOverrideAsync,
} from "./projection-store.js";
import { createDefaultProfile, createLearningEvent } from "./types.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "inno-learner-proj-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		rmSync(tempDirs.pop()!, { recursive: true, force: true });
	}
});

describe("learner projection store", () => {
	it("records structured evidence with dedupe_key idempotency and stamps projection metadata", async () => {
		const dir = makeTempDir();
		const t1 = createFixedLearnerClock("2026-09-01T10:00:00.000Z");

		const first = await recordEvidenceAndProjectAsync(
			dir,
			"student",
			{
				concept_id: "physics.momentum",
				kind: "application",
				result: "correct",
				hint_level: 0,
				evaluator: "deterministic",
				evaluator_confidence: 1,
				dedupe_key: "evd-once",
			},
			{ clock: t1, conceptName: "动量守恒", domain: "physics" },
		);

		expect(first.recorded).toBe(true);
		expect(first.duplicate).toBe(false);
		expect(first.state?.mastery).toBeGreaterThan(0.05);
		expect(first.profile.projection).toMatchObject({
			schema_version: 2,
			model_version: LEARNER_MODEL_VERSION,
			projected_at: "2026-09-01T10:00:00.000Z",
			last_event_id: first.event.event_id,
			last_event_count: 1,
		});

		const dup = await recordEvidenceAndProjectAsync(
			dir,
			"student",
			{
				concept_id: "physics.momentum",
				kind: "application",
				result: "correct",
				hint_level: 0,
				evaluator: "deterministic",
				evaluator_confidence: 1,
				dedupe_key: "evd-once",
			},
			{ clock: t1 },
		);

		expect(dup.recorded).toBe(false);
		expect(dup.duplicate).toBe(true);
		expect(dup.event.event_id).toBe(first.event.event_id);
		expect(await loadEventsAsync(dir)).toHaveLength(1);
	});

	it("preserves manual_override edits across full projection rebuilds", async () => {
		const dir = makeTempDir();
		await recordEvidenceAndProjectAsync(
			dir,
			"student",
			{
				concept_id: "rust.ownership",
				kind: "exposure",
				result: "unknown",
				evaluator: "teacher",
				evaluator_confidence: 1,
			},
			{ clock: createFixedLearnerClock("2026-09-01T08:00:00.000Z"), conceptName: "Rust 所有权", domain: "programming.rust" },
		);

		await recordManualMasteryOverrideAsync(
			dir,
			{
				conceptId: "rust.ownership",
				mastery: 0.75,
				diagnosis: "能手写所有权转移样例",
				source: "ui",
			},
			{ clock: createFixedLearnerClock("2026-09-02T08:00:00.000Z") },
		);

		const rebuild1 = await rebuildLearnerProfileFromEventsAsync(dir, {
			clock: createFixedLearnerClock("2026-09-03T08:00:00.000Z"),
		});
		const state1 = rebuild1.profile.knowledge_states.find((s) => s.concept_id === "rust.ownership");
		expect(state1?.mastery).toBeCloseTo(0.75, 6);
		expect(state1?.diagnosis).toBe("能手写所有权转移样例");

		// Calling rebuild twice must remain deterministic and never double-apply evidence.
		const rebuild2 = await rebuildLearnerProfileFromEventsAsync(dir, {
			clock: createFixedLearnerClock("2026-09-03T08:00:00.000Z"),
		});
		const state2 = rebuild2.profile.knowledge_states.find((s) => s.concept_id === "rust.ownership");
		expect(state2).toEqual(state1);
	});

	it("strips legacy explanation mastery inflation on rebuild while keeping declared goals and recovering missing profile", async () => {
		const dir = makeTempDir();
		const profile = createDefaultProfile("student");
		profile.goals.push({
			goal_id: "goal_1",
			title: "掌握微积分求导",
			type: "concept",
			priority: 0.9,
			status: "active",
			success_criteria: ["独立计算复合函数导数"],
			source: "user_declared",
			updated_at: "2026-09-01T00:00:00.000Z",
		});
		saveProfile(dir, profile);

		const explained = createLearningEvent(
			"student",
			"concept_explained",
			{ concept_ids: ["math.derivative"] },
			{ topic: "导数定义" },
			{ mastery_delta: 0.7 },
		);
		explained.timestamp = "2026-09-01T09:00:00.000Z";
		await recordEventAsync(dir, explained);

		await recordEvidenceAndProjectAsync(
			dir,
			"student",
			{
				concept_id: "math.derivative",
				kind: "free_recall",
				result: "correct",
				hint_level: 0,
				evaluator: "teacher",
				evaluator_confidence: 1,
			},
			{ clock: createFixedLearnerClock("2026-09-02T09:00:00.000Z") },
		);

		expect(isProjectionStale(profile, await loadEventsAsync(dir))).toBe(true);

		const rebuilt = await rebuildLearnerProfileFromEventsAsync(dir, {
			clock: createFixedLearnerClock("2026-09-03T09:00:00.000Z"),
		});
		const concept = rebuilt.profile.knowledge_states.find((s) => s.concept_id === "math.derivative");
		expect(concept).toBeDefined();
		// Concept started from clean 0.05 base without the 0.7 smuggled delta before free_recall.
		expect(concept!.mastery).toBeLessThan(0.5);
		expect(rebuilt.profile.goals).toHaveLength(1);
		expect(rebuilt.profile.goals[0].title).toBe("掌握微积分求导");
		expect(isProjectionStale(rebuilt.profile, await loadEventsAsync(dir))).toBe(false);
	});

	it("converts deprecated mastery_delta in patchProfileAsync into an audited manual_override event", async () => {
		const dir = makeTempDir();
		await patchProfileAsync(dir, {
			concept_id: "algorithms.binary_search",
			concept_name: "二分查找",
			mastery_delta: 0.4,
		});

		const profile = await loadProfileAsync(dir);
		const events = await loadEventsAsync(dir);
		expect(events.some((e) => e.evidence?.kind === "manual_override")).toBe(true);
		expect(profile.knowledge_states[0].mastery).toBeCloseTo(0.45, 6);
	});
});
