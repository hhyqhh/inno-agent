import { mkdtempSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { saveProfile } from "../../memory/learner/profile-store.js";
import { createDefaultProfile } from "../../memory/learner/types.js";
import type { RuntimePaths } from "../../runtime.js";
import { handleLearnerRoutes } from "./learner.js";

function createMockRes() {
	let status = 0;
	let body = "";
	const res = {
		writeHead(code: number) {
			status = code;
			return res;
		},
		end(chunk?: string) {
			if (chunk) body += chunk;
			return res;
		},
	} as unknown as ServerResponse;
	return {
		res,
		getStatus: () => status,
		getJson: () => JSON.parse(body) as Record<string, unknown>,
	};
}

describe("handleLearnerRoutes summary generation", () => {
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

	it("returns 400 when profile has no learning signals yet", async () => {
		const paths = createPaths();
		saveProfile(paths.learnerDataDir, createDefaultProfile("u1"));
		const mock = createMockRes();
		const handled = await handleLearnerRoutes(
			{} as IncomingMessage,
			mock.res,
			"POST",
			"/api/learner/profile/summary/generate",
			{ paths, completePromptOnce: vi.fn() },
		);
		expect(handled).toBe(true);
		expect(mock.getStatus()).toBe(400);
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
		const mock = createMockRes();
		const handled = await handleLearnerRoutes(
			{} as IncomingMessage,
			mock.res,
			"POST",
			"/api/learner/profile/summary/generate",
			{ paths, completePromptOnce },
		);
		expect(handled).toBe(true);
		expect(mock.getStatus()).toBe(200);
		expect(mock.getJson()).toEqual({ summary: "我目前正在系统学习 Python 数据分析。" });
		expect(completePromptOnce).toHaveBeenCalledTimes(1);
	});
});
