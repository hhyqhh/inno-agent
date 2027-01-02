import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InnoConfig } from "../../config.js";
import type { RuntimePaths } from "../../runtime.js";
import { inspectOfficeEngine, setConfiguredLibreOfficePath } from "../../office/engine-locator.js";
import * as installer from "../../office/libreoffice-installer.js";
import { createMemoryConfigStore } from "../config-store.js";
import { requestJson, routeTestApp } from "../http-test-helpers.js";
import { capturePluginRuntimeBaseline, registerPluginsRoutes, resetPluginRuntimeBaselineForTest } from "./plugins.js";

vi.mock("../../office/engine-locator.js", () => ({
	inspectOfficeEngine: vi.fn(),
	setConfiguredLibreOfficePath: vi.fn(),
}));

describe("plugins routes", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		resetPluginRuntimeBaselineForTest();
		vi.mocked(inspectOfficeEngine).mockResolvedValue({
			status: "missing",
			source: null,
			path: null,
			configuredPath: null,
			version: null,
			pythonAvailable: false,
			platform: "darwin",
			reason: "not_found",
		});
	});

	it("rejects null without inspecting the engine and accepts an omitted body", async () => {
		const app = routeTestApp((router) => registerPluginsRoutes(router, {
			paths: { configDir: "/test" } as RuntimePaths,
			configStore: createMemoryConfigStore({ providers: {} } as InnoConfig),
			scheduleSkillsReload: vi.fn(),
		}));
		const path = "/api/plugins/office-engine/check";
		expect(await requestJson(app, "POST", path, null)).toMatchObject({
			status: 400, body: { error: expect.stringContaining("Invalid request body") },
		});
		expect(inspectOfficeEngine).not.toHaveBeenCalled();
		expect((await app.request(path, { method: "POST" })).status).toBe(200);
		expect(inspectOfficeEngine).toHaveBeenCalledOnce();
	});

	it("returns all 6 real plugins with office engine inspection", async () => {
		const configStore = createMemoryConfigStore({ providers: {} } as InnoConfig);
		const app = routeTestApp((router) => registerPluginsRoutes(router, {
			paths: { configPath: "/test/config.json", configDir: "/test" } as RuntimePaths,
			configStore,
			scheduleSkillsReload: vi.fn(),
		}));
		const res = await app.request("/api/plugins");
		expect(res.status).toBe(200);
		const body = await res.json() as { plugins: Array<{ id: string; config: { officeEngine: { status: string } } }> };
		expect(body.plugins).toHaveLength(7);
		expect(body.plugins.map((p) => p.id)).toEqual([
			"office-engine",
			"word-editor",
			"xlsx-editor",
			"pptx-editor",
			"computer-use",
			"codemode",
			"generative-ui",
		]);
		expect(body.plugins[0].config.officeEngine.status).toBe("missing");
	});

	it("toggles built-in office editor plugin and persists to config.plugins", async () => {
		const onSync = vi.fn();
		const configStore = createMemoryConfigStore({ providers: {} } as InnoConfig, { onSync });
		const app = routeTestApp((router) => registerPluginsRoutes(router, {
			paths: { configPath: "/test/config.json", configDir: "/test" } as RuntimePaths,
			configStore,
			scheduleSkillsReload: vi.fn(),
		}));
		const res = await requestJson<{ plugin: { enabled: boolean } }>(app, "PUT", "/api/plugins/word-editor", { enabled: false });
		expect(res.status).toBe(200);
		expect(configStore.get().plugins?.wordEditor?.enabled).toBe(false);
		expect(onSync).toHaveBeenCalledOnce();
		expect(res.body.plugin.enabled).toBe(false);
	});

	it("rejects invalid custom LibreOffice path and persists valid path", async () => {
		const onSync = vi.fn();
		const configStore = createMemoryConfigStore({ providers: {} } as InnoConfig, { onSync });
		const app = routeTestApp((router) => registerPluginsRoutes(router, {
			paths: { configPath: "/test/config.json", configDir: "/test" } as RuntimePaths,
			configStore,
			scheduleSkillsReload: vi.fn(),
		}));

		const bad = await requestJson(app, "PUT", "/api/plugins/office-engine", { path: "/bad/soffice" });
		expect(bad.status).toBe(400);
		expect(onSync).not.toHaveBeenCalled();

		vi.mocked(inspectOfficeEngine).mockResolvedValue({
			status: "available",
			source: "configured",
			path: "/opt/lo/soffice",
			configuredPath: "/opt/lo/soffice",
			version: "LibreOffice 26.8.3",
			pythonAvailable: true,
			platform: "darwin",
		});
		const good = await requestJson(app, "PUT", "/api/plugins/office-engine", { path: "/opt/lo/soffice" });
		expect(good.status).toBe(200);
		expect(setConfiguredLibreOfficePath).toHaveBeenCalledWith("/opt/lo/soffice");
		expect(configStore.get().plugins?.officeEngine?.path).toBe("/opt/lo/soffice");
	});

	it("returns 404 for unknown plugin id", async () => {
		const configStore = createMemoryConfigStore({ providers: {} } as InnoConfig);
		const app = routeTestApp((router) => registerPluginsRoutes(router, {
			paths: { configPath: "/test/config.json", configDir: "/test" } as RuntimePaths,
			configStore,
			scheduleSkillsReload: vi.fn(),
		}));
		const res = await requestJson(app, "PUT", "/api/plugins/non-existent", { enabled: true });
		expect(res.status).toBe(404);
	});

	it("keeps restartRequired false when toggling worker-reloaded plugins", async () => {
		const initial = { providers: {}, plugins: { officeEngine: { enabled: true } } } as InnoConfig;
		capturePluginRuntimeBaseline(initial);
		const configStore = createMemoryConfigStore(initial);
		const app = routeTestApp((router) => registerPluginsRoutes(router, {
			paths: { configPath: "/test/config.json", configDir: "/test" } as RuntimePaths,
			configStore,
			scheduleSkillsReload: vi.fn(),
		}));

		const offRes = await requestJson<{ plugin: { enabled: boolean; activation: string; restartRequired: boolean } }>(app, "PUT", "/api/plugins/office-engine", { enabled: false });
		expect(offRes.body.plugin).toMatchObject({ enabled: false, activation: "session-reload", restartRequired: false });

		const onRes = await requestJson<{ plugin: { enabled: boolean; activation: string; restartRequired: boolean } }>(app, "PUT", "/api/plugins/office-engine", { enabled: true });
		expect(onRes.body.plugin).toMatchObject({ enabled: true, activation: "session-reload", restartRequired: false });
	});

	it("reports session-reload activation and never sets restartRequired in worker-pool mode", async () => {
		const initial = { providers: {}, plugins: { officeEngine: { enabled: true }, codemode: { enabled: false } } } as InnoConfig;
		capturePluginRuntimeBaseline(initial);
		const configStore = createMemoryConfigStore(initial);
		const app = routeTestApp((router) => registerPluginsRoutes(router, {
			paths: { configPath: "/test/config.json", configDir: "/test" } as RuntimePaths,
			configStore,
			scheduleSkillsReload: vi.fn(),
			getExecutionMode: () => "worker-pool",
		}));

		const listRes = await app.request("/api/plugins");
		expect(listRes.status).toBe(200);
		const listed = (await listRes.json()) as { plugins: Array<{ id: string; activation: string; restartRequired: boolean }> };
		expect(listed.plugins.find((p) => p.id === "codemode")).toMatchObject({
			activation: "session-reload",
			restartRequired: false,
		});
		expect(listed.plugins.find((p) => p.id === "word-editor")).toMatchObject({
			activation: "immediate",
			restartRequired: false,
		});

		const toggled = await requestJson<{ plugin: { activation: string; restartRequired: boolean; enabled: boolean } }>(
			app,
			"PUT",
			"/api/plugins/codemode",
			{ enabled: true },
		);
		expect(toggled.status).toBe(200);
		expect(toggled.body.plugin).toMatchObject({
			enabled: true,
			activation: "session-reload",
			restartRequired: false,
		});
	});

	it("keeps generative UI and its optional capabilities off by default and applies updates without reload", async () => {
		const configStore = createMemoryConfigStore({ providers: {} } as InnoConfig);
		const app = routeTestApp((router) => registerPluginsRoutes(router, {
			paths: { configPath: "/test/config.json", configDir: "/test" } as RuntimePaths,
			configStore,
			scheduleSkillsReload: vi.fn(),
		}));

		const before = (await (await app.request("/api/plugins")).json()) as {
			plugins: Array<{ id: string; enabled: boolean; tools: string[]; config?: { generativeUiCapabilities?: Record<string, boolean> } }>;
		};
		expect(before.plugins.find((p) => p.id === "generative-ui")?.enabled).toBe(false);
		expect(before.plugins.find((p) => p.id === "generative-ui")?.tools).toEqual(["openui_guide", "render_openui"]);
		expect(before.plugins.find((p) => p.id === "generative-ui")?.config?.generativeUiCapabilities).toEqual({
			htmlView: false,
			externalMedia: false,
			forms: false,
		});

		const on = await requestJson<{
			plugin: { enabled: boolean; activation: string; restartRequired: boolean; config?: { generativeUiCapabilities?: Record<string, boolean> } };
		}>(
			app,
			"PUT",
			"/api/plugins/generative-ui",
			{ enabled: true, capabilities: { htmlView: true } },
		);
		expect(on.status).toBe(200);
		expect(on.body.plugin).toMatchObject({ enabled: true, activation: "immediate", restartRequired: false });
		expect(on.body.plugin.config?.generativeUiCapabilities).toEqual({
			htmlView: true,
			externalMedia: false,
			forms: false,
		});
		expect(configStore.get().plugins?.generativeUi).toEqual({
			enabled: true,
			capabilities: { htmlView: true },
		});

		const badKey = await requestJson(app, "PUT", "/api/plugins/generative-ui", { capabilities: { bogus: true } });
		expect(badKey.status).toBe(400);
		const badType = await requestJson(app, "PUT", "/api/plugins/generative-ui", { capabilities: { forms: "yes" } });
		expect(badType.status).toBe(400);

		const off = await requestJson<{ plugin: { enabled: boolean } }>(app, "PUT", "/api/plugins/generative-ui", { enabled: false });
		expect(off.body.plugin.enabled).toBe(false);
	});

	it("preserves concurrent config mutations while office-engine inspection is in flight", async () => {
		const configStore = createMemoryConfigStore({
			providers: {},
			ui: { theme: "light", closeBehavior: "ask", mathSingleDollar: false },
		} as InnoConfig);
		let resolveInspect!: () => void;
		const inspectGate = new Promise<void>((resolve) => { resolveInspect = resolve; });
		vi.mocked(inspectOfficeEngine).mockImplementation(async () => {
			await inspectGate;
			return {
				status: "available",
				source: "configured",
				path: "/opt/lo/soffice",
				configuredPath: "/opt/lo/soffice",
				version: "LibreOffice 26.8.3",
				pythonAvailable: true,
				platform: "darwin",
			};
		});

		const app = routeTestApp((router) => registerPluginsRoutes(router, {
			paths: { configPath: "/test/config.json", configDir: "/test" } as RuntimePaths,
			configStore,
			scheduleSkillsReload: vi.fn(),
		}));

		const pending = requestJson(app, "PUT", "/api/plugins/office-engine", { path: "/opt/lo/soffice" });

		await vi.waitFor(() => expect(inspectOfficeEngine).toHaveBeenCalledOnce());
		await configStore.mutate((current) => ({ ...current, ui: { ...current.ui!, theme: "dark" } }));

		resolveInspect();
		expect((await pending).status).toBe(200);
		expect(configStore.get().plugins?.officeEngine?.path).toBe("/opt/lo/soffice");
		expect(configStore.get().ui?.theme).toBe("dark");
	});

	it("streams named install progress and complete events without [DONE] and unsubscribes on cancel", async () => {
		const configStore = createMemoryConfigStore({ providers: {} } as InnoConfig);
		const app = routeTestApp((router) => registerPluginsRoutes(router, {
			paths: { workspaceDir: "" } as RuntimePaths,
			configStore,
			scheduleSkillsReload: vi.fn(),
		}));
		let emit!: (progress: installer.LibreOfficeInstallProgress) => void;
		const unsubscribe = vi.fn();
		const subSpy = vi.spyOn(installer, "subscribeLibreOfficeInstall").mockImplementation((listener) => {
			emit = listener;
			return unsubscribe;
		});
		const progressSpy = vi.spyOn(installer, "getLibreOfficeInstallProgress").mockReturnValue({
			stage: "downloading",
			percent: 25,
			receivedBytes: 25,
			totalBytes: 100,
			version: installer.LIBREOFFICE_INSTALL_VERSION,
		});
		try {
			const res = await app.request("/api/plugins/office-engine/install/stream");
			expect(res.status).toBe(200);
			expect(res.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
			expect(res.headers.get("cache-control")).toBe("no-cache, no-transform");
			expect(res.headers.get("x-accel-buffering")).toBeNull();
			const reader = res.body!.getReader();
			const decoder = new TextDecoder();
			const first = decoder.decode((await reader.read()).value);
			expect(first).toContain("event: progress\ndata: ");
			expect(first).toContain('"percent":25');
			await reader.cancel();
			expect(unsubscribe).toHaveBeenCalledOnce();

			const doneRes = await app.request("/api/plugins/office-engine/install/stream");
			const doneBodyPromise = doneRes.text();
			emit({
				stage: "done",
				percent: 100,
				receivedBytes: 100,
				totalBytes: 100,
				version: installer.LIBREOFFICE_INSTALL_VERSION,
			});
			const doneBody = await doneBodyPromise;
			expect(doneBody).toContain("event: progress\ndata: ");
			expect(doneBody).toContain("event: complete\ndata: ");
			expect(doneBody).toContain('"overview"');
			expect(doneBody).not.toContain("data: [DONE]");
			expect(unsubscribe).toHaveBeenCalledTimes(2);
		} finally {
			subSpy.mockRestore();
			progressSpy.mockRestore();
		}
	});

	it("rejects custom LibreOffice paths inside dataDir or registered workspaces", async () => {
		const configStore = createMemoryConfigStore({ providers: {} } as InnoConfig);
		const app = routeTestApp((router) => registerPluginsRoutes(router, {
			paths: {
				configPath: "/test/config.json",
				configDir: "/test",
				dataDir: "/test/data",
				workspaceDir: "/test/default-ws",
			} as RuntimePaths,
			configStore,
			scheduleSkillsReload: vi.fn(),
			workspaceRegistry: {
				listWorkspacesAsync: async () => [{ id: "ws-1" }],
				resolveWorkspaceDirAsync: async (ws: { id: string }) => (ws.id === "ws-1" ? "/test/workspaces/ws-1" : null),
			} as unknown as import("../../workspace/workspace-registry.js").WorkspaceRegistry,
		}));

		const checkData = await requestJson(app, "POST", "/api/plugins/office-engine/check", { path: "/test/data/evil-soffice" });
		expect(checkData.status).toBe(400);

		const putWorkspace = await requestJson(app, "PUT", "/api/plugins/office-engine", { path: "/test/workspaces/ws-1/bin/soffice" });
		expect(putWorkspace.status).toBe(400);
		expect(inspectOfficeEngine).not.toHaveBeenCalled();
	});
});
