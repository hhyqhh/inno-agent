import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InnoConfig } from "../../config.js";
import type { RuntimePaths } from "../../runtime.js";
import { createMemoryConfigStore, type ConfigStore } from "../config-store.js";
import { requestJson, routeTestApp } from "../http-test-helpers.js";
import { registerSettingsRoutes } from "./settings.js";

const writePermissionPolicyConfigAsync = vi.fn(async () => undefined);

vi.mock("../../agent/permission-system-config.js", async (original) => ({
	...(await original<typeof import("../../agent/permission-system-config.js")>()),
	writePermissionPolicyConfigAsync: (...args: unknown[]) => writePermissionPolicyConfigAsync(...(args as [])),
}));

vi.mock("../../agent/pi-runner.js", () => ({
	getSessionIfInitialized: () => null,
	getAvailableModels: vi.fn(() => []),
	refreshConfiguredProviders: vi.fn(),
	switchModel: vi.fn(),
	syncConfig: vi.fn(),
}));

describe("settings capability routes (subagents, codemode, permissions)", () => {
	let dir: string;
	let configStore: ConfigStore;
	let scheduleSkillsReload: ReturnType<typeof vi.fn<() => void>>;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "inno-settings-cap-"));
		writePermissionPolicyConfigAsync.mockClear();
		scheduleSkillsReload = vi.fn<() => void>();
		configStore = createMemoryConfigStore({
			defaultProvider: "",
			defaultModel: "",
			providers: {},
			plugins: {
				codemode: { enabled: true, readOnly: false },
				permissionSystem: { enabled: true, mode: "auto" },
			},
		} as InnoConfig);
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	function createApp() {
		return routeTestApp((router) =>
			registerSettingsRoutes(router, {
				paths: { configDir: dir, configPath: join(dir, "config.json") } as RuntimePaths,
				configStore,
				reloadFeishuChannel: vi.fn(async () => undefined),
				scheduleSkillsReload,
				invalidateContentSource: vi.fn(),
			}),
		);
	}

	it("toggles subagents and rejects non-boolean payloads", async () => {
		const app = createApp();
		expect((await requestJson(app, "PUT", "/api/settings/subagents", { enabled: "yes" })).status).toBe(400);
		const res = await requestJson<any>(app, "PUT", "/api/settings/subagents", { enabled: true });
		expect(res.status).toBe(200);
		expect(configStore.get().subagents).toEqual({ enabled: true });
		expect(res.body.subagents).toEqual({ enabled: true });
	});

	it("preserves codemode.readOnly when toggling enabled and vice versa", async () => {
		const app = createApp();
		expect((await requestJson(app, "PUT", "/api/settings/codemode", {})).status).toBe(400);
		expect((await requestJson(app, "PUT", "/api/settings/codemode", { readOnly: "no" })).status).toBe(400);

		const toggleEnabled = await requestJson<any>(app, "PUT", "/api/settings/codemode", { enabled: false });
		expect(toggleEnabled.status).toBe(200);
		expect(configStore.get().plugins?.codemode).toEqual({ enabled: false, readOnly: false });
		expect(toggleEnabled.body.codemode).toEqual({ enabled: false, readOnly: false });

		const toggleReadOnly = await requestJson<any>(app, "PUT", "/api/settings/codemode", { readOnly: true });
		expect(toggleReadOnly.status).toBe(200);
		expect(configStore.get().plugins?.codemode).toEqual({ enabled: false, readOnly: true });
		expect(toggleReadOnly.body.codemode).toEqual({ enabled: false, readOnly: true });
	});

	it("keeps the previous mode and does not publish a reload on a failed policy write", async () => {
		writePermissionPolicyConfigAsync.mockRejectedValueOnce(new Error("disk full"));
		const response = await requestJson(createApp(), "PUT", "/api/settings/permissions", { mode: "default" });
		expect(response.status).toBe(500);
		expect(configStore.get().plugins?.permissionSystem?.mode).toBe("auto");
		expect(scheduleSkillsReload).not.toHaveBeenCalled();
	});

	it("updates permissionSystem.enabled without rewriting policy and preserves enabled when changing mode", async () => {
		const app = createApp();
		expect((await requestJson(app, "PUT", "/api/settings/permissions", {})).status).toBe(400);
		expect((await requestJson(app, "PUT", "/api/settings/permissions", { enabled: "false" })).status).toBe(400);
		expect((await requestJson(app, "PUT", "/api/settings/permissions", { mode: "unsafe" })).status).toBe(400);

		const disable = await requestJson<any>(app, "PUT", "/api/settings/permissions", { enabled: false });
		expect(disable.status).toBe(200);
		expect(configStore.get().plugins?.permissionSystem).toEqual({ enabled: false, mode: "auto" });
		expect(writePermissionPolicyConfigAsync).not.toHaveBeenCalled();
		expect(scheduleSkillsReload).not.toHaveBeenCalled();

		const changeMode = await requestJson<any>(app, "PUT", "/api/settings/permissions", { mode: "default" });
		expect(changeMode.status).toBe(200);
		expect(configStore.get().plugins?.permissionSystem).toEqual({ enabled: false, mode: "default" });
		expect(writePermissionPolicyConfigAsync).toHaveBeenCalledWith(dir, "default");
		expect(scheduleSkillsReload).toHaveBeenCalledOnce();
	});
});
