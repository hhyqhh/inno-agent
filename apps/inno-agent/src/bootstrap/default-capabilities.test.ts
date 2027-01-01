import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InnoConfig } from "../config.js";
import { resolveRuntimePaths } from "../runtime.js";
import { ONBOARDING_GUIDE } from "../agent/system-prompt.js";
import { recordEvent, saveProfile } from "../memory/learner/profile-store.js";
import { createDefaultProfile, type LearningEvent, type LearningGoal } from "../memory/learner/types.js";
import { createDefaultCapabilities } from "./default-capabilities.js";

function makeGoal(id: string, title: string, updatedAt = "2026-12-29T09:00:00.000Z"): LearningGoal {
	return {
		goal_id: id,
		title,
		type: "concept",
		priority: 1,
		status: "active",
		success_criteria: [],
		source: "user_declared",
		updated_at: updatedAt,
	};
}

function makeGoalEvent(id: string, goal: string): LearningEvent {
	return {
		event_id: id,
		learner_id: "default",
		timestamp: "2026-12-29T10:00:00.000Z",
		event_type: "goal_declared",
		payload: { goal },
		context: { session_id: "sess-1" },
	};
}

describe("createDefaultCapabilities session-scoped L1 prompt snapshot", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "inno-cap-snap-"));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("keeps Worker recall and skill trace queries off local SQLite handles", async () => {
		const paths = resolveRuntimePaths({ home: dir, dataDir: join(dir, "data"), workspaceDir: join(dir, "workspace") });
		mkdirSync(paths.sessionDir, { recursive: true });
		writeFileSync(join(paths.sessionDir, "demo.jsonl"), "{}\n");
		const workerHost = {
			l2: {
				search: vi.fn().mockResolvedValue([]),
				reconcile: vi.fn(),
				indexPageByPath: vi.fn(),
			},
			l3: {
				recall: vi.fn().mockResolvedValue([]),
				searchLexical: vi.fn().mockResolvedValue([{ sessionId: "demo.jsonl" }]),
			},
			extractSessionTrace: vi.fn().mockResolvedValue(null),
		};
		const capabilities = createDefaultCapabilities({
			configHolder: { current: { providers: {} } as InnoConfig },
			paths,
			workerHost,
			getActiveWorkspaceDir: () => paths.workspaceDir,
		});
		const trace = capabilities.tools.find((tool) => tool.name === "skill_trace_extract")!;
		const query = capabilities.tools.find((tool) => tool.name === "l2_query")!;
		await query.execute("l2", { query: "term" }, undefined, undefined, {} as never);
		await trace.execute("t", { query: "term" }, undefined, undefined, { sessionManager: {} } as never);
		await trace.execute("t", { sessionId: "demo.jsonl" }, undefined, undefined, { sessionManager: {} } as never);
		await capabilities.getTurnRecallSections!({ prompt: "term", sessionId: "active.jsonl" });
		expect(workerHost.l2.search).toHaveBeenCalledWith("term", 5);
		expect(existsSync(paths.l2DataDir)).toBe(false);
		expect(workerHost.l3.searchLexical).toHaveBeenCalledWith("term", 8);
		expect(workerHost.l3.recall).toHaveBeenCalledWith("term", "active.jsonl", undefined);
		expect(workerHost.extractSessionTrace).toHaveBeenCalledTimes(2);
		expect(existsSync(paths.l3DataDir)).toBe(false);
		expect(existsSync(join(paths.dataDir, "state.db"))).toBe(false);
		expect(capabilities.onBoot).toBeUndefined();
		expect(capabilities.onAgentEnd).toBeUndefined();
	});

	it("pins L1 context pack across turns in a session and refreshes after invalidateSessionSnapshot", async () => {
		const paths = resolveRuntimePaths({
			home: dir,
			dataDir: join(dir, "data"),
			workspaceDir: join(dir, "workspace"),
		});
		mkdirSync(paths.learnerDataDir, { recursive: true });
		mkdirSync(paths.workspaceDir, { recursive: true });

		const profile = createDefaultProfile();
		profile.goals.push(makeGoal("g1", "Master Linear Algebra"));
		saveProfile(paths.learnerDataDir, profile);
		recordEvent(paths.learnerDataDir, makeGoalEvent("evt-1", "Master Linear Algebra"));

		const capabilities = createDefaultCapabilities({
			configHolder: { current: { providers: {} } as InnoConfig },
			paths,
			getActiveWorkspaceDir: () => paths.workspaceDir,
		});

		const turn1 = await capabilities.getSystemContextSections!({ sessionId: "sess-1" });
		expect(turn1.join("\n")).toContain("Master Linear Algebra");
		expect(turn1.join("\n")).toContain("evt-1");
		expect(turn1.join("\n")).not.toContain(ONBOARDING_GUIDE);

		// Mutate profile & append a new event mid-session (simulates record_learning_event).
		profile.goals[0].title = "Master Probability Theory";
		saveProfile(paths.learnerDataDir, profile);
		recordEvent(paths.learnerDataDir, makeGoalEvent("evt-2", "Master Probability Theory"));

		// Same session keeps the byte-identical snapshot to preserve upstream KV prefix cache.
		const turn2 = await capabilities.getSystemContextSections!({ sessionId: "sess-1" });
		expect(turn2).toEqual(turn1);

		// A fresh session sees the latest L1 state immediately.
		const otherSession = await capabilities.getSystemContextSections!({ sessionId: "sess-2" });
		expect(otherSession.join("\n")).toContain("Master Probability Theory");
		expect(otherSession.join("\n")).toContain("evt-2");

		// After compaction invalidates sess-1, the next turn picks up the latest L1 state.
		capabilities.invalidateSessionSnapshot!("sess-1");
		const postCompact = await capabilities.getSystemContextSections!({ sessionId: "sess-1" });
		expect(postCompact.join("\n")).toContain("Master Probability Theory");
		expect(postCompact.join("\n")).toContain("evt-2");
	});

	it("drops ONBOARDING_GUIDE as soon as an empty profile becomes populated, then pins the refreshed snapshot", async () => {
		const paths = resolveRuntimePaths({
			home: dir,
			dataDir: join(dir, "data"),
			workspaceDir: join(dir, "workspace"),
		});
		mkdirSync(paths.learnerDataDir, { recursive: true });
		mkdirSync(paths.workspaceDir, { recursive: true });

		const capabilities = createDefaultCapabilities({
			configHolder: { current: { providers: {} } as InnoConfig },
			paths,
			getActiveWorkspaceDir: () => paths.workspaceDir,
		});

		const turn1 = await capabilities.getSystemContextSections!({ sessionId: "sess-onboard" });
		expect(turn1).toContain(ONBOARDING_GUIDE);

		const turn2 = await capabilities.getSystemContextSections!({ sessionId: "sess-onboard" });
		expect(turn2).toEqual(turn1);

		// Complete onboarding by saving a populated goal.
		const profile = createDefaultProfile();
		profile.goals.push(makeGoal("g-onboard", "Learn Rust", "2026-12-29T10:05:00.000Z"));
		saveProfile(paths.learnerDataDir, profile);

		const turn3 = await capabilities.getSystemContextSections!({ sessionId: "sess-onboard" });
		expect(turn3).not.toContain(ONBOARDING_GUIDE);
		expect(turn3.join("\n")).toContain("Learn Rust");

		// Once non-onboarding, subsequent event writes remain pinned in the same session.
		recordEvent(paths.learnerDataDir, makeGoalEvent("evt-post-onboard", "Rust ownership"));
		const turn4 = await capabilities.getSystemContextSections!({ sessionId: "sess-onboard" });
		expect(turn4).toEqual(turn3);
	});

	it("returns empty sections and clears cached snapshot when memory.l1Enabled is disabled", async () => {
		const paths = resolveRuntimePaths({
			home: dir,
			dataDir: join(dir, "data"),
			workspaceDir: join(dir, "workspace"),
		});
		mkdirSync(paths.learnerDataDir, { recursive: true });
		mkdirSync(paths.workspaceDir, { recursive: true });

		const profile = createDefaultProfile();
		profile.goals.push(makeGoal("g1", "Initial Goal"));
		saveProfile(paths.learnerDataDir, profile);

		const configHolder = { current: { providers: {}, memory: { l1Enabled: true } } as InnoConfig };
		const capabilities = createDefaultCapabilities({
			configHolder,
			paths,
			getActiveWorkspaceDir: () => paths.workspaceDir,
		});

		const warm = await capabilities.getSystemContextSections!({ sessionId: "sess-toggle" });
		expect(warm.join("\n")).toContain("Initial Goal");

		configHolder.current = { providers: {}, memory: { l1Enabled: false } } as InnoConfig;
		expect(await capabilities.getSystemContextSections!({ sessionId: "sess-toggle" })).toEqual([]);

		// Mutate profile while disabled, then re-enable: must load fresh state, not pre-disable cache.
		profile.goals[0].title = "Updated Goal";
		saveProfile(paths.learnerDataDir, profile);
		configHolder.current = { providers: {}, memory: { l1Enabled: true } } as InnoConfig;
		const reloaded = await capabilities.getSystemContextSections!({ sessionId: "sess-toggle" });
		expect(reloaded.join("\n")).toContain("Updated Goal");
	});
});
