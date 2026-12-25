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
	for (const path of ["close-behavior", "markdown", "home-shortcuts", "recent-files", "sidebar-state", "max-concurrent-sessions"]) {
		expect((await requestJson(app, "PUT", "/api/settings/" + path, {})).status, path).toBe(400);
	}
	expect(configStore.get().ui?.skipUpdateCheck).toBe(true);
});
