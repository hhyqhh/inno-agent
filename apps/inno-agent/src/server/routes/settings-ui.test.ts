import { expect, it, vi } from "vitest";
import type { InnoConfig } from "../../config.js";
import { createMemoryConfigStore } from "../config-store.js";
import { requestJson, routeTestApp } from "../http-test-helpers.js";
import { checkLatestVersion } from "../version-check.js";
import { registerSettingsUiRoutes } from "./settings-ui.js";

vi.mock("../version-check.js", () => ({ checkLatestVersion: vi.fn(async () => ({ skipped: true })) }));

it("routes version queries through the current preference and preserves unrelated settings", async () => {
	const configStore = createMemoryConfigStore({ providers: {} } as InnoConfig);
	const app = routeTestApp((router) => registerSettingsUiRoutes(router, { configStore, buildSafeSettings: async (config) => config }));
	const update = await requestJson(app, "PUT", "/api/settings/update-preferences", { skipUpdateCheck: true });
	expect(update.status).toBe(200);
	expect((await requestJson(app, "GET", "/api/version/check?source=desktop")).body).toEqual({ skipped: true });
	expect(checkLatestVersion).toHaveBeenCalledWith({ skipUpdateCheck: true });
	for (const path of ["close-behavior", "markdown", "home-shortcuts", "home-quick-skills", "recent-files", "sidebar-state", "max-concurrent-sessions"]) {
		expect((await requestJson(app, "PUT", "/api/settings/" + path, {})).status, path).toBe(400);
	}
	expect(configStore.get().ui?.skipUpdateCheck).toBe(true);
});

it("persists, clears, and resets per-workspace home quick skills via PUT /api/settings/home-quick-skills", async () => {
	const configStore = createMemoryConfigStore({ providers: {} } as InnoConfig);
	const app = routeTestApp((router) => registerSettingsUiRoutes(router, { configStore, buildSafeSettings: async (config) => config }));

	const invalidKey = await requestJson(app, "PUT", "/api/settings/home-quick-skills", { workspaceKey: "  ", skills: ["pptx"] });
	expect(invalidKey.status).toBe(400);
	const invalidSkills = await requestJson(app, "PUT", "/api/settings/home-quick-skills", { workspaceKey: "ws-1", skills: "pptx" });
	expect(invalidSkills.status).toBe(400);

	const saveRes = await requestJson(app, "PUT", "/api/settings/home-quick-skills", {
		workspaceKey: "ws-1",
		skills: ["pptx", "xlsx", "pptx", "docx", "pdf", "ignored-fifth"],
	});
	expect(saveRes.status).toBe(200);
	expect(configStore.get().ui?.homeQuickSkills).toEqual({
		"ws-1": ["pptx", "xlsx", "docx", "pdf"],
	});

	// Explicit empty list is preserved (user cleared all 4 home slots).
	const clearRes = await requestJson(app, "PUT", "/api/settings/home-quick-skills", {
		workspaceKey: "__temp__",
		skills: [],
	});
	expect(clearRes.status).toBe(200);
	expect(configStore.get().ui?.homeQuickSkills).toEqual({
		"ws-1": ["pptx", "xlsx", "docx", "pdf"],
		__temp__: [],
	});

	// Null resets a workspace back to auto recommendations; deleting the last key removes the map.
	await requestJson(app, "PUT", "/api/settings/home-quick-skills", { workspaceKey: "ws-1", skills: null });
	expect(configStore.get().ui?.homeQuickSkills).toEqual({ __temp__: [] });
	await requestJson(app, "PUT", "/api/settings/home-quick-skills", { workspaceKey: "__temp__", skills: null });
	expect(configStore.get().ui?.homeQuickSkills).toBeUndefined();
});
