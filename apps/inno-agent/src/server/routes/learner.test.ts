import { routeTestApp, requestJson } from "../http-test-helpers.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { saveProfile } from "../../memory/learner/profile-store.js";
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
		const dir = mkdtempSync(join(tmpdir(), "inno-learner-route-"));
		tempDirs.push(dir);
		return { learnerDataDir: dir } as RuntimePaths;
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
	});
});
