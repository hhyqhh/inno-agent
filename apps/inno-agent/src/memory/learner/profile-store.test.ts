import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLearningEvidenceEvent } from "./evidence.js";
import {
	loadEvents,
	loadEventsAsync,
	loadProfileAsync,
	loadRecentEvents,
	recordEvent,
	recordEventAndUpdateProfile,
	recordEventAndUpdateProfileAsync,
	recordEventAsync,
	updateProfileLockedAsync,
} from "./profile-store.js";
import { createLearningEvent, type LearningEvent } from "./types.js";

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "inno-profile-store-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

function recordEvents(count: number, payloadSize = 0): LearningEvent[] {
	const events: LearningEvent[] = [];
	for (let i = 0; i < count; i++) {
		const event = createLearningEvent("learner", "concept_explained", {}, { n: i, pad: "x".repeat(payloadSize) });
		recordEvent(dir, event);
		events.push(event);
	}
	return events;
}

describe("loadRecentEvents", () => {
	it("returns the last N events in order", () => {
		const events = recordEvents(5);
		const recent = loadRecentEvents(dir, 3);
		expect(recent.map((e) => e.event_id)).toEqual(events.slice(-3).map((e) => e.event_id));
	});

	it("returns everything when fewer than N events exist", () => {
		const events = recordEvents(2);
		expect(loadRecentEvents(dir, 8).map((e) => e.event_id)).toEqual(events.map((e) => e.event_id));
	});

	it("returns [] when no events have been recorded", () => {
		expect(loadRecentEvents(dir, 8)).toEqual([]);
	});

	it("reads only the tail window and tolerates a partial first line", () => {
		// Events padded so the file far exceeds the tail window: the window
		// starts mid-record, and that partial record must be dropped rather
		// than crash or corrupt the parse.
		const events = recordEvents(10, 200);
		const singleLineSize = JSON.stringify(events[0]).length + 1;
		const recent = loadRecentEvents(dir, 10, singleLineSize * 3);
		expect(recent.length).toBeGreaterThanOrEqual(2);
		expect(recent.length).toBeLessThan(10);
		expect(recent.map((e) => e.event_id)).toEqual(events.slice(-recent.length).map((e) => e.event_id));
	});

	it("loadEvents still replays the full log for rebuilds", () => {
		const events = recordEvents(10, 200);
		expect(loadEvents(dir).map((e) => e.event_id)).toEqual(events.map((e) => e.event_id));
	});
});

describe("learning evidence ledger", () => {
	it("deduplicates retry-safe evidence writes", () => {
		const event = createLearningEvidenceEvent("student", {
			concept_id: "physics.force_decomposition",
			kind: "application",
			result: "correct",
			evaluator: "teacher",
			evaluator_confidence: 1,
			dedupe_key: "session-1:question-1:answer-1",
		});

		recordEventAndUpdateProfile(dir, event);
		recordEventAndUpdateProfile(dir, event);
		expect(loadEvents(dir)).toHaveLength(1);
	});

	it("does not increase mastery merely because the assistant explained a concept", () => {
		const event = createLearningEvent(
			"student",
			"concept_explained",
			{ concept_ids: ["physics.force_decomposition"] },
			{ topic: "力的分解" },
		);
		const profile = recordEventAndUpdateProfile(dir, event);
		expect(profile.knowledge_states[0].mastery).toBe(0.05);
		expect(profile.knowledge_states[0].stability).toBe(0.1);
	});

	it("serializes concurrent recordEventAsync dedupe and updateProfileLockedAsync mutations", async () => {
		const dupA = createLearningEvent("student", "exercise_attempt", {}, { attempt: 1 }, undefined);
		const dupB = { ...dupA, event_id: "evt_dup_b", dedupe_key: "same-key" };
		const dupAWithKey = { ...dupA, dedupe_key: "same-key" };

		const results = await Promise.all([
			recordEventAsync(dir, dupAWithKey),
			recordEventAsync(dir, dupB),
		]);
		expect(results.filter(Boolean)).toHaveLength(1);
		expect(await loadEventsAsync(dir)).toHaveLength(1);

		await Promise.all([
			updateProfileLockedAsync(dir, (p) => {
				p.goals.push({
					goal_id: "g1",
					title: "G1",
					type: "skill",
					priority: 0.5,
					status: "active",
					success_criteria: [],
					source: "user_declared",
					updated_at: "2026-01-01T00:00:00Z",
				});
				return p;
			}),
			updateProfileLockedAsync(dir, (p) => {
				p.goals.push({
					goal_id: "g2",
					title: "G2",
					type: "skill",
					priority: 0.5,
					status: "active",
					success_criteria: [],
					source: "user_declared",
					updated_at: "2026-01-01T00:00:00Z",
				});
				return p;
			}),
		]);
		const profile = await loadProfileAsync(dir);
		expect(profile.goals.map((g) => g.goal_id).sort()).toEqual(["g1", "g2"]);
	});

	it("recovers missing profile projection when retrying a dedupe_key event after a crash", async () => {
		const event = createLearningEvent("student", "exercise_attempt", { concept_ids: ["calculus"] }, {
			topic: "Calculus",
			summary: "committed before crash",
		});
		event.dedupe_key = "dk-crash-recovery";

		// Simulate step 1 succeeding and crashing before profile projection.
		await recordEventAsync(dir, event);
		expect((await loadProfileAsync(dir)).knowledge_states).toHaveLength(0);

		const retried = await recordEventAndUpdateProfileAsync(dir, event);
		expect(await loadEventsAsync(dir)).toHaveLength(1);
		expect(retried.knowledge_states.find((k) => k.concept_id === "calculus")).toBeDefined();
	});
});
