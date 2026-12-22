import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, expect, it, vi } from "vitest";
import type { InnoConfig } from "../../config.js";
import type { RuntimePaths } from "../../runtime.js";
import { createMemoryConfigStore } from "../config-store.js";
import { handleSettingsRoutes } from "./settings.js";

vi.mock("../../agent/pi-runner.js", () => ({ getSessionIfInitialized: () => null }));

describe("theme settings", () => {
	it("persists and returns the system preference without replacing other UI settings", async () => {
		const onSync = vi.fn();
		const configStore = createMemoryConfigStore({ providers: {}, ui: { theme: "light", closeBehavior: "hide", mathSingleDollar: true } } as InnoConfig, { onSync });
		const ctx = { paths: { configPath: "/test/config.json" } as RuntimePaths, configStore, reloadFeishuChannel: vi.fn(), scheduleSkillsReload: vi.fn(), invalidateContentSource: vi.fn() };
		const end = vi.fn(), writeHead = vi.fn();
		const res = { end, writeHead } as unknown as ServerResponse;
		const req = Readable.from([Buffer.from(JSON.stringify({ theme: "system" }))]) as IncomingMessage;
		req.headers = {};
		expect(await handleSettingsRoutes(req, res, "PUT", "/api/settings/theme", ctx)).toBe(true);
		expect(writeHead).toHaveBeenCalledWith(200, expect.anything());
		expect(configStore.get().ui).toEqual({ theme: "system", closeBehavior: "hide", mathSingleDollar: true });
		expect(onSync).toHaveBeenCalledOnce();
		expect(JSON.parse(end.mock.calls[0][0]).ui.theme).toBe("system");
	});

	it("persists narrowWindowPanelMode direct and resets expand back to default", async () => {
		const configStore = createMemoryConfigStore({ providers: {}, ui: { theme: "light", closeBehavior: "ask", mathSingleDollar: false } } as InnoConfig);
		const ctx = { paths: { configPath: "/test/config.json" } as RuntimePaths, configStore, reloadFeishuChannel: vi.fn(), scheduleSkillsReload: vi.fn(), invalidateContentSource: vi.fn() };
		const send = async (payload: unknown) => {
			const end = vi.fn(), writeHead = vi.fn();
			const res = { end, writeHead } as unknown as ServerResponse;
			const req = Readable.from([Buffer.from(JSON.stringify(payload))]) as IncomingMessage;
			req.headers = {};
			const handled = await handleSettingsRoutes(req, res, "PUT", "/api/settings/narrow-window-panel-mode", ctx);
			return { handled, status: writeHead.mock.calls[0]?.[0], body: JSON.parse(end.mock.calls[0][0]) };
		};

		const direct = await send({ narrowWindowPanelMode: "direct" });
		expect(direct.handled).toBe(true);
		expect(direct.status).toBe(200);
		expect(configStore.get().ui?.narrowWindowPanelMode).toBe("direct");
		expect(direct.body.ui.narrowWindowPanelMode).toBe("direct");

		const expand = await send({ narrowWindowPanelMode: "expand" });
		expect(expand.status).toBe(200);
		expect(configStore.get().ui?.narrowWindowPanelMode).toBeUndefined();

		const invalid = await send({ narrowWindowPanelMode: "invalid" });
		expect(invalid.status).toBe(400);
	});

	it("persists uiScale and taskProcessDisplay preferences and rejects invalid values", async () => {
		const configStore = createMemoryConfigStore({ providers: {}, ui: { theme: "light", closeBehavior: "ask", mathSingleDollar: false } } as InnoConfig);
		const ctx = { paths: { configPath: "/test/config.json" } as RuntimePaths, configStore, reloadFeishuChannel: vi.fn(), scheduleSkillsReload: vi.fn(), invalidateContentSource: vi.fn() };
		const send = async (url: string, payload: unknown) => {
			const end = vi.fn(), writeHead = vi.fn();
			const res = { end, writeHead } as unknown as ServerResponse;
			const req = Readable.from([Buffer.from(JSON.stringify(payload))]) as IncomingMessage;
			req.headers = {};
			const handled = await handleSettingsRoutes(req, res, "PUT", url, ctx);
			return { handled, status: writeHead.mock.calls[0]?.[0], body: JSON.parse(end.mock.calls[0][0]) };
		};

		const compact = await send("/api/settings/ui-scale", { uiScale: "compact" });
		expect(compact.handled).toBe(true);
		expect(compact.status).toBe(200);
		expect(configStore.get().ui?.uiScale).toBe("compact");
		expect(compact.body.ui.uiScale).toBe("compact");

		const comfortable = await send("/api/settings/ui-scale", { uiScale: "comfortable" });
		expect(comfortable.status).toBe(200);
		expect(configStore.get().ui?.uiScale).toBeUndefined();

		expect((await send("/api/settings/ui-scale", { uiScale: "huge" })).status).toBe(400);

		const expanded = await send("/api/settings/task-process-display", { taskProcessDisplay: "expanded" });
		expect(expanded.handled).toBe(true);
		expect(expanded.status).toBe(200);
		expect(configStore.get().ui?.taskProcessDisplay).toBe("expanded");
		expect(expanded.body.ui.taskProcessDisplay).toBe("expanded");

		const summary = await send("/api/settings/task-process-display", { taskProcessDisplay: "summary" });
		expect(summary.status).toBe(200);
		expect(configStore.get().ui?.taskProcessDisplay).toBeUndefined();

		expect((await send("/api/settings/task-process-display", { taskProcessDisplay: "invalid" })).status).toBe(400);
	});

	it("persists interactionBehavior steer, resets queue back to default, and rejects invalid values", async () => {
		const configStore = createMemoryConfigStore({ providers: {}, ui: { theme: "light", closeBehavior: "ask", mathSingleDollar: false } } as InnoConfig);
		const ctx = { paths: { configPath: "/test/config.json" } as RuntimePaths, configStore, reloadFeishuChannel: vi.fn(), scheduleSkillsReload: vi.fn(), invalidateContentSource: vi.fn() };
		const send = async (payload: unknown) => {
			const end = vi.fn(), writeHead = vi.fn();
			const res = { end, writeHead } as unknown as ServerResponse;
			const req = Readable.from([Buffer.from(JSON.stringify(payload))]) as IncomingMessage;
			req.headers = {};
			const handled = await handleSettingsRoutes(req, res, "PUT", "/api/settings/interaction-behavior", ctx);
			return { handled, status: writeHead.mock.calls[0]?.[0], body: JSON.parse(end.mock.calls[0][0]) };
		};

		const steer = await send({ interactionBehavior: "steer" });
		expect(steer.handled).toBe(true);
		expect(steer.status).toBe(200);
		expect(configStore.get().ui?.interactionBehavior).toBe("steer");
		expect(steer.body.ui.interactionBehavior).toBe("steer");

		const queue = await send({ interactionBehavior: "queue" });
		expect(queue.status).toBe(200);
		expect(configStore.get().ui?.interactionBehavior).toBeUndefined();

		expect((await send({ interactionBehavior: "invalid" })).status).toBe(400);
	});
});
