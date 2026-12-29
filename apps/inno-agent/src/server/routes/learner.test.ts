import { routeTestApp, requestJson } from "../http-test-helpers.js";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadEventsAsync, saveProfile } from "../../memory/learner/profile-store.js";
import { createDefaultProfile } from "../../memory/learner/types.js";
import type { RuntimePaths } from "../../runtime.js";
import { registerLearnerRoutes } from "./learner.js";

describe("registerLearnerRoutes summary generation", () => {
	const tempDirs: string[] = [];

	afterEach(() => {
		for (const dir of tempDirs.splice(0)) {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	function createPaths(): RuntimePaths {
		const root = mkdtempSync(join(tmpdir(), "inno-learner-route-"));
		tempDirs.push(root);
		const learnerDataDir = join(root, "learner");
		const l2DataDir = join(root, "l2");
		mkdirSync(learnerDataDir, { recursive: true });
		mkdirSync(join(l2DataDir, "wiki", "concepts"), { recursive: true });
		return { learnerDataDir, l2DataDir } as RuntimePaths;
	}

	it("keeps percent-encoded goal ids distinct on PATCH and DELETE", async () => {
		const paths = createPaths();
		const profile = createDefaultProfile("u1");
		for (const goal_id of ["a%2Fb", "a/b"]) {
			profile.goals.push({
				goal_id, title: "initial", type: "skill", priority: 0.5, status: "active",
				success_criteria: [], source: "user_declared", updated_at: new Date().toISOString(),
			});
		}
		saveProfile(paths.learnerDataDir, profile);
		const app = routeTestApp((router) => registerLearnerRoutes(router, { paths }));
		const base = "/api/learner/profile/goals/";
		const changed = await requestJson(app, "PATCH", base + "a%252Fb", { title: "changed" });
		expect(changed.body).toMatchObject({ goal_id: "a%2Fb", title: "changed" });
		expect((await requestJson(app, "DELETE", base + "%GG")).status).toBe(400);
		expect((await requestJson(app, "DELETE", base + "a%252Fb")).status).toBe(200);
		expect((await requestJson(app, "GET", "/api/learner/profile")).body).toMatchObject({
			goals: [{ goal_id: "a/b", title: "initial" }],
		});
	});

	it("returns 400 when profile has no learning signals yet", async () => {
		const paths = createPaths();
		saveProfile(paths.learnerDataDir, createDefaultProfile("u1"));
		const app = routeTestApp((router) => registerLearnerRoutes(router, { paths, completePromptOnce: vi.fn() }));
		const res = await requestJson(app, "POST", "/api/learner/profile/summary/generate");
		expect(res.status).toBe(400);
	});

	it("generates a clean learner summary from profile signals", async () => {
		const paths = createPaths();
		const profile = createDefaultProfile("u1");
		profile.goals.push({
			goal_id: "g1",
			title: "掌握 Python 数据分析",
			type: "skill",
			priority: 0.9,
			status: "active",
			success_criteria: [],
			source: "user_declared",
			updated_at: "2026-12-01T00:00:00.000Z",
		});
		saveProfile(paths.learnerDataDir, profile);

		const completePromptOnce = vi.fn().mockResolvedValue("“我目前正在系统学习 Python 数据分析。”");
		const app = routeTestApp((router) => registerLearnerRoutes(router, { paths, completePromptOnce }));
		const res = await requestJson(app, "POST", "/api/learner/profile/summary/generate");
		expect(res.status).toBe(200);
		expect(res.body).toEqual({ summary: "我目前正在系统学习 Python 数据分析。" });
		expect(completePromptOnce).toHaveBeenCalledTimes(1);

		// Over-long model output is clamped cleanly at sentence boundary within 160 chars
		const longSentence1 = "我正在系统推进 Python 基础语法、深度学习数学直觉与英语四级高频词积累，重点解决类型混淆与基本输出误区，并把零散练习整理成可复用的笔记与小工具。";
		const longSentence2 = "我偏好先看原理再结合小步实践和即时反馈，通过持续复盘错题稳步巩固核心概念。";
		const longSentence3 = "接下来还会把这套节奏扩展到前端工程实践、组件架构设计与日常项目演练中，形成长期稳定且可持续复用的个人学习闭环。";
		completePromptOnce.mockResolvedValueOnce(`${longSentence1}${longSentence2}${longSentence3}`);
		const clampedRes = await requestJson(app, "POST", "/api/learner/profile/summary/generate");
		expect(clampedRes.status).toBe(200);
		const clampedSummary = (clampedRes.body as { summary: string }).summary;
		expect(clampedSummary.length).toBeLessThanOrEqual(160);
		expect(clampedSummary).toBe(`${longSentence1}${longSentence2}`);

		// Unpunctuated over-long output falls back to 159 chars + ellipsis
		completePromptOnce.mockResolvedValueOnce("学".repeat(200));
		const ellipsisRes = await requestJson(app, "POST", "/api/learner/profile/summary/generate");
		expect(ellipsisRes.status).toBe(200);
		const ellipsisSummary = (ellipsisRes.body as { summary: string }).summary;
		expect(ellipsisSummary.length).toBe(160);
		expect(ellipsisSummary.endsWith("…")).toBe(true);
	});

	it("waits for requireAgent before generating summaries or goal criteria", async () => {
		const paths = createPaths();
		const profile = createDefaultProfile("u1");
		profile.goals.push({
			goal_id: "g1",
			title: "掌握 TypeScript",
			type: "skill",
			priority: 0.9,
			status: "active",
			success_criteria: [],
			source: "user_declared",
			updated_at: "2026-12-01T00:00:00.000Z",
		});
		saveProfile(paths.learnerDataDir, profile);

		const completePromptOnce = vi.fn().mockResolvedValue("ok");
		const ensureAgentReady = vi.fn().mockRejectedValue(new Error("agent init failed"));
		const app = routeTestApp(
			(router) => registerLearnerRoutes(router, { paths, completePromptOnce }),
			{ ensureAgentReady },
		);

		expect((await requestJson(app, "POST", "/api/learner/profile/summary/generate")).status).toBe(500);
		expect((await requestJson(app, "POST", "/api/learner/profile/goals/suggest-criteria", { title: "掌握 TypeScript" })).status).toBe(500);
		expect(ensureAgentReady).toHaveBeenCalledTimes(2);
		expect(completePromptOnce).not.toHaveBeenCalled();
	});

	it("records structured evidence, serves dynamic state / review queue / evidence timeline, and enforces 400/404 validation", async () => {
		const paths = createPaths();
		saveProfile(paths.learnerDataDir, createDefaultProfile("u1"));
		const app = routeTestApp((router) => registerLearnerRoutes(router, { paths }));

		const badEvidence = await requestJson(app, "POST", "/api/learner/evidence", {
			concept_id: "physics.force",
			kind: "free_recall",
			result: "correct",
			evaluator: "teacher",
			evaluator_confidence: 1.5,
		});
		expect(badEvidence.status).toBe(400);

		const created = await requestJson(app, "POST", "/api/learner/evidence", {
			concept_id: "physics.force",
			concept_name: "受力分析",
			domain: "physics",
			kind: "free_recall",
			result: "correct",
			hint_level: 0,
			evaluator: "teacher",
			evaluator_confidence: 1,
			dedupe_key: "route-evd-1",
			asOf: "2026-08-01T00:00:00.000Z",
		});
		expect(created.status).toBe(201);
		expect(created.body).toMatchObject({
			recorded: true,
			duplicate: false,
			state: { concept_id: "physics.force", state_label: "fragile" },
			projection: { schema_version: 2 },
		});

		const duplicate = await requestJson(app, "POST", "/api/learner/evidence", {
			concept_id: "physics.force",
			kind: "free_recall",
			result: "correct",
			evaluator: "teacher",
			evaluator_confidence: 1,
			dedupe_key: "route-evd-1",
			asOf: "2026-08-01T00:00:00.000Z",
		});
		expect(duplicate.status).toBe(200);
		expect(duplicate.body).toMatchObject({ recorded: false, duplicate: true });

		expect((await requestJson(app, "GET", "/api/learner/state?asOf=not-a-date")).status).toBe(400);
		const futureState = await requestJson(app, "GET", "/api/learner/state?asOf=2026-08-12T00:00:00.000Z");
		expect(futureState.status).toBe(200);
		expect(futureState.body).toMatchObject({
			stale: false,
			review_due_count: 1,
			states: [{ concept_id: "physics.force", state_label: "review_due" }],
		});

		expect((await requestJson(app, "GET", "/api/learner/review-queue?limit=0")).status).toBe(400);
		const queue = await requestJson(app, "GET", "/api/learner/review-queue?asOf=2026-08-12T00:00:00.000Z&limit=5");
		expect(queue.status).toBe(200);
		expect(queue.body).toMatchObject({
			total: 1,
			items: [{ concept_id: "physics.force", action: "retrieve" }],
		});

		expect((await requestJson(app, "GET", "/api/learner/concepts/missing.concept/evidence")).status).toBe(404);
		const timeline = await requestJson(app, "GET", "/api/learner/concepts/physics.force/evidence");
		expect(timeline.status).toBe(200);
		expect(timeline.body).toMatchObject({
			concept_id: "physics.force",
			concept_name: "受力分析",
			items: [{ kind: "free_recall", result: "correct" }],
		});
	});

	it("records manual mastery overrides as events and preserves them on rebuild", async () => {
		const paths = createPaths();
		const profile = createDefaultProfile("u1");
		profile.knowledge_states.push({
			concept_id: "rust.borrow_checker",
			concept_name: "借用检查",
			domain: "programming.rust",
			mastery: 0.25,
			confidence: 0.35,
			stability: 0.1,
			evidence_ids: [],
			diagnosis: "初步了解",
			next_actions: ["练一题"],
		});
		saveProfile(paths.learnerDataDir, profile);
		const app = routeTestApp((router) => registerLearnerRoutes(router, { paths }));

		const patched = await requestJson(app, "PATCH", "/api/learner/profile/knowledge/rust.borrow_checker", {
			mastery: 0.75,
			diagnosis: "已理解可变借用互斥规则",
		});
		expect(patched.status).toBe(200);
		expect(patched.body).toMatchObject({
			concept_id: "rust.borrow_checker",
			mastery: 0.75,
			diagnosis: "已理解可变借用互斥规则",
		});

		const events = await loadEventsAsync(paths.learnerDataDir);
		expect(events.some((e) => e.evidence?.kind === "manual_override")).toBe(true);

		const rebuilt = await requestJson(app, "POST", "/api/learner/rebuild");
		expect(rebuilt.status).toBe(200);
		expect(rebuilt.body).toMatchObject({
			rebuilt_concepts: 1,
			projection: { schema_version: 2 },
			profile: {
				knowledge_states: [{
					concept_id: "rust.borrow_checker",
					mastery: 0.75,
					diagnosis: "已理解可变借用互斥规则",
				}],
			},
		});
	});

	it("evaluates L2 prerequisites against live L1 state", async () => {
		const paths = createPaths();
		saveProfile(paths.learnerDataDir, createDefaultProfile("u1"));
		writeFileSync(
			join(paths.l2DataDir, "wiki", "concepts", "inclined-plane.md"),
			[
				"---",
				"concept_id: physics.inclined_plane",
				"title: 斜面运动",
				"confidence: high",
				"prerequisites:",
				"  - concept_id: physics.force_decomposition",
				"    relation: required",
				"    required_level: 0.7",
				"    importance: 0.9",
				"---",
				"",
				"# 斜面运动",
			].join("\n"),
		);
		const app = routeTestApp((router) => registerLearnerRoutes(router, { paths }));

		const prereqs = await requestJson(app, "GET", "/api/learner/prerequisites/physics.inclined_plane");
		expect(prereqs.status).toBe(200);
		expect(prereqs.body).toMatchObject({
			target_concept_id: "physics.inclined_plane",
			edges: [{ prerequisite_concept_id: "physics.force_decomposition" }],
			decision: { action: "diagnose" },
		});

		const assessed = await requestJson(app, "POST", "/api/learner/prerequisite-assessment", {
			target_concept_id: "physics.inclined_plane",
			mode: "invalid-mode",
		});
		expect(assessed.status).toBe(400);

		const assessedValid = await requestJson(app, "POST", "/api/learner/prerequisite-assessment", {
			target_concept_id: "physics.inclined_plane",
			mode: "learning",
			is_atomic: false,
		});
		expect(assessedValid.status).toBe(200);
		expect(assessedValid.body).toMatchObject({
			decision: { action: "diagnose" },
		});
	});

	it("persists directions and hero_theme_id, scopes AI summary by direction, and preserves them on rebuild", async () => {
		const paths = createPaths();
		const profile = createDefaultProfile("u1");
		profile.knowledge_states.push({
			concept_id: "python.slicing",
			concept_name: "列表切片",
			domain: "programming.python",
			mastery: 0.45,
			confidence: 0.6,
			stability: 0.5,
			evidence_ids: [],
			diagnosis: "负步长边界易错",
			next_actions: ["练倒序切片"],
		});
		saveProfile(paths.learnerDataDir, profile);

		const completePromptOnce = vi.fn().mockResolvedValue("正在重点巩固 Python 列表切片。");
		const app = routeTestApp((router) => registerLearnerRoutes(router, { paths, completePromptOnce }));

		const patched = await requestJson(app, "PATCH", "/api/learner/profile", {
			hero_theme_id: "code",
			directions: [
				{
					direction_id: "dir_py",
					name: "Python 基础",
					theme_id: "code",
					active: true,
					summary: "推进核心容器操作",
					domain_keys: ["programming.python"],
					preferences: {
						explanation_style: ["code_first"],
						practice_style: ["project_based"],
						feedback_tone: ["direct"],
						avoid: [],
					},
					updated_at: "2026-12-01T00:00:00.000Z",
				},
			],
		});
		expect(patched.status).toBe(200);
		expect(patched.body).toMatchObject({
			hero_theme_id: "code",
			directions: [{ name: "Python 基础", theme_id: "code", active: true }],
		});

		const dirSummary = await requestJson(app, "POST", "/api/learner/profile/summary/generate", {
			direction_name: "Python 基础",
		});
		expect(dirSummary.status).toBe(200);
		expect(dirSummary.body).toEqual({ summary: "正在重点巩固 Python 列表切片。" });
		expect(completePromptOnce.mock.calls[0]?.[0]).toContain("Python 基础");
		expect(completePromptOnce.mock.calls[0]?.[0]).toContain("列表切片");

		const rebuilt = await requestJson(app, "POST", "/api/learner/rebuild", {});
		expect(rebuilt.status).toBe(200);
		expect(rebuilt.body).toMatchObject({
			profile: {
				hero_theme_id: "code",
				directions: [{ direction_id: "dir_py", name: "Python 基础", active: true }],
			},
		});

		// Empty string / "auto" clears pinned hero_theme_id back to auto-rotate mode
		const resetTheme = await requestJson(app, "PATCH", "/api/learner/profile", {
			hero_theme_id: "",
		});
		expect(resetTheme.status).toBe(200);
		expect((resetTheme.body as { hero_theme_id?: string }).hero_theme_id).toBeUndefined();
	});

	it("enforces request body size limit and JSON validation on summary/generate (B10)", async () => {
		const paths = createPaths();
		saveProfile(paths.learnerDataDir, createDefaultProfile("u1"));
		const completePromptOnce = vi.fn().mockResolvedValue("ok");
		const app = routeTestApp((router) => registerLearnerRoutes(router, { paths, completePromptOnce }));

		const oversized = await app.request("http://localhost/api/learner/profile/summary/generate", {
			method: "POST",
			headers: {
				"content-type": "application/json",
				"content-length": String(40 * 1024 * 1024),
			},
			body: "{}",
		});
		expect(oversized.status).toBe(413);
		expect(completePromptOnce).not.toHaveBeenCalled();

		const malformed = await app.request("http://localhost/api/learner/profile/summary/generate", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: "{not-json",
		});
		expect(malformed.status).toBe(400);
		expect(completePromptOnce).not.toHaveBeenCalled();
	});
});
