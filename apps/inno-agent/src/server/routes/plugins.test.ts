import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InnoConfig } from "../../config.js";
import type { RuntimePaths } from "../../runtime.js";
import { inspectOfficeEngine, setConfiguredLibreOfficePath } from "../../office/engine-locator.js";
import { createMemoryConfigStore } from "../config-store.js";
import { capturePluginRuntimeBaseline, handlePluginsRoutes, resetPluginRuntimeBaselineForTest } from "./plugins.js";

vi.mock("../../office/engine-locator.js", () => ({
	inspectOfficeEngine: vi.fn(),
	setConfiguredLibreOfficePath: vi.fn(),
}));

function makeReq(body?: unknown): IncomingMessage {
	const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))];
	const req = Readable.from(chunks) as IncomingMessage;
	req.headers = {};
	return req;
}

function makeRes() {
	const end = vi.fn();
	const writeHead = vi.fn();
	return { res: { end, writeHead } as unknown as ServerResponse, end, writeHead };
}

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

	it("returns all 6 real plugins with office engine inspection", async () => {
		const configStore = createMemoryConfigStore({ providers: {} } as InnoConfig);
		const ctx = {
			paths: { configPath: "/test/config.json", configDir: "/test" } as RuntimePaths,
			configStore,
			scheduleSkillsReload: vi.fn(),
		};
		const { res, end, writeHead } = makeRes();

		expect(await handlePluginsRoutes(makeReq(), res, "GET", "/api/plugins", ctx)).toBe(true);
		expect(writeHead).toHaveBeenCalledWith(200, expect.anything());
		const body = JSON.parse(end.mock.calls[0][0]);
		expect(body.plugins).toHaveLength(6);
		expect(body.plugins.map((p: { id: string }) => p.id)).toEqual([
			"office-engine",
			"word-editor",
			"xlsx-editor",
			"pptx-editor",
			"computer-use",
			"codemode",
		]);
		expect(body.plugins[0].config.officeEngine.status).toBe("missing");
	});

	it("toggles built-in office editor plugin and persists to config.plugins", async () => {
		const onSync = vi.fn();
		const configStore = createMemoryConfigStore({ providers: {} } as InnoConfig, { onSync });
		const ctx = {
			paths: { configPath: "/test/config.json", configDir: "/test" } as RuntimePaths,
			configStore,
			scheduleSkillsReload: vi.fn(),
		};
		const { res, end, writeHead } = makeRes();

		expect(await handlePluginsRoutes(makeReq({ enabled: false }), res, "PUT", "/api/plugins/word-editor", ctx)).toBe(true);
		expect(writeHead).toHaveBeenCalledWith(200, expect.anything());
		expect(configStore.get().plugins?.wordEditor?.enabled).toBe(false);
		expect(onSync).toHaveBeenCalledOnce();
		const body = JSON.parse(end.mock.calls[0][0]);
		expect(body.plugin.enabled).toBe(false);
	});

	it("rejects invalid custom LibreOffice path and persists valid path", async () => {
		const onSync = vi.fn();
		const configStore = createMemoryConfigStore({ providers: {} } as InnoConfig, { onSync });
		const ctx = {
			paths: { configPath: "/test/config.json", configDir: "/test" } as RuntimePaths,
			configStore,
			scheduleSkillsReload: vi.fn(),
		};

		// Invalid path -> 400
		const bad = makeRes();
		expect(await handlePluginsRoutes(makeReq({ path: "/bad/soffice" }), bad.res, "PUT", "/api/plugins/office-engine", ctx)).toBe(true);
		expect(bad.writeHead).toHaveBeenCalledWith(400, expect.anything());
		expect(onSync).not.toHaveBeenCalled();

		// Valid path -> 200 and persisted
		vi.mocked(inspectOfficeEngine).mockResolvedValue({
			status: "available",
			source: "configured",
			path: "/opt/lo/soffice",
			configuredPath: "/opt/lo/soffice",
			version: "LibreOffice 26.8.3",
			pythonAvailable: true,
			platform: "darwin",
		});
		const good = makeRes();
		expect(await handlePluginsRoutes(makeReq({ path: "/opt/lo/soffice" }), good.res, "PUT", "/api/plugins/office-engine", ctx)).toBe(true);
		expect(good.writeHead).toHaveBeenCalledWith(200, expect.anything());
		expect(setConfiguredLibreOfficePath).toHaveBeenCalledWith("/opt/lo/soffice");
		expect(configStore.get().plugins?.officeEngine?.path).toBe("/opt/lo/soffice");
	});

	it("returns 404 for unknown plugin id", async () => {
		const configStore = createMemoryConfigStore({ providers: {} } as InnoConfig);
		const ctx = {
			paths: { configPath: "/test/config.json", configDir: "/test" } as RuntimePaths,
			configStore,
			scheduleSkillsReload: vi.fn(),
		};
		const { res, writeHead } = makeRes();

		expect(await handlePluginsRoutes(makeReq({ enabled: true }), res, "PUT", "/api/plugins/non-existent", ctx)).toBe(true);
		expect(writeHead).toHaveBeenCalledWith(404, expect.anything());
	});

	it("clears restartRequired when a restart-scoped plugin is toggled back to its boot state", async () => {
		const initial = { providers: {}, plugins: { officeEngine: { enabled: true } } } as InnoConfig;
		capturePluginRuntimeBaseline(initial);
		const configStore = createMemoryConfigStore(initial);
		const ctx = {
			paths: { configPath: "/test/config.json", configDir: "/test" } as RuntimePaths,
			configStore,
			scheduleSkillsReload: vi.fn(),
		};

		const offRes = makeRes();
		expect(await handlePluginsRoutes(makeReq({ enabled: false }), offRes.res, "PUT", "/api/plugins/office-engine", ctx)).toBe(true);
		expect(JSON.parse(offRes.end.mock.calls[0][0]).plugin.restartRequired).toBe(true);

		const onRes = makeRes();
		expect(await handlePluginsRoutes(makeReq({ enabled: true }), onRes.res, "PUT", "/api/plugins/office-engine", ctx)).toBe(true);
		expect(JSON.parse(onRes.end.mock.calls[0][0]).plugin.restartRequired).toBe(false);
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

		const ctx = {
			paths: { configPath: "/test/config.json", configDir: "/test" } as RuntimePaths,
			configStore,
			scheduleSkillsReload: vi.fn(),
		};

		const { res, writeHead } = makeRes();
		const pending = handlePluginsRoutes(makeReq({ path: "/opt/lo/soffice" }), res, "PUT", "/api/plugins/office-engine", ctx);

		// Yield so the route enters inspectOfficeEngine(), then simulate a concurrent settings update.
		await Promise.resolve();
		await Promise.resolve();
		await configStore.mutate((current) => ({ ...current, ui: { ...current.ui!, theme: "dark" } }));

		resolveInspect();
		expect(await pending).toBe(true);
		expect(writeHead).toHaveBeenCalledWith(200, expect.anything());
		expect(configStore.get().plugins?.officeEngine?.path).toBe("/opt/lo/soffice");
		expect(configStore.get().ui?.theme).toBe("dark");
	});

	it("cleans up the install progress SSE stream safely if res.write throws", async () => {
		const { EventEmitter } = await import("node:events");
		const configStore = createMemoryConfigStore({ providers: {} } as InnoConfig);
		const ctx = {
			paths: { configPath: "/test/config.json", configDir: "/test", dataDir: "/test/data" } as RuntimePaths,
			configStore,
			scheduleSkillsReload: vi.fn(),
		};
		const streamRes = Object.assign(new EventEmitter(), {
			writableEnded: false,
			destroyed: false,
			writeHead: vi.fn(),
			write: vi.fn(() => { throw new Error("EPIPE"); }),
			end: vi.fn(),
		}) as unknown as ServerResponse;

		expect(await handlePluginsRoutes(
			makeReq(),
			streamRes,
			"GET",
			"/api/plugins/office-engine/install/stream",
			ctx,
		)).toBe(true);
	});
});
