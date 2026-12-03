import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, expect, it, vi } from "vitest";
import type { InnoConfig } from "../../config.js";
import type { RuntimePaths } from "../../runtime.js";
import { saveConfig } from "../../config.js";
import { handleSettingsRoutes } from "./settings.js";

vi.mock("../../agent/pi-runner.js", () => ({ getSessionIfInitialized: () => null }));
vi.mock("../../config.js", async (original) => ({
	...await original<typeof import("../../config.js")>(),
	saveConfig: vi.fn((_path, config) => config),
}));

describe("theme settings", () => {
	it("persists and returns the system preference without replacing other UI settings", async () => {
		let config = { providers: {}, ui: { theme: "light", closeBehavior: "hide", mathSingleDollar: true } } as InnoConfig;
		const ctx = { paths: { configPath: "/test/config.json" } as RuntimePaths, getConfig: () => config, setConfig: (next: InnoConfig) => { config = next; }, reloadFeishuChannel: vi.fn(), scheduleSkillsReload: vi.fn(), invalidateContentSource: vi.fn() };
		const end = vi.fn(), writeHead = vi.fn();
		const res = { end, writeHead } as unknown as ServerResponse;
		const req = Readable.from([Buffer.from(JSON.stringify({ theme: "system" }))]) as IncomingMessage;
		req.headers = {};
		expect(await handleSettingsRoutes(req, res, "PUT", "/api/settings/theme", ctx)).toBe(true);
		expect(writeHead).toHaveBeenCalledWith(200, expect.anything());
		expect(config.ui).toEqual({ theme: "system", closeBehavior: "hide", mathSingleDollar: true });
		expect(saveConfig).toHaveBeenCalledOnce();
		expect(JSON.parse(end.mock.calls[0][0]).ui.theme).toBe("system");
	});

	it("persists narrowWindowPanelMode direct and resets expand back to default", async () => {
		let config = { providers: {}, ui: { theme: "light", closeBehavior: "ask", mathSingleDollar: false } } as InnoConfig;
		const ctx = { paths: { configPath: "/test/config.json" } as RuntimePaths, getConfig: () => config, setConfig: (next: InnoConfig) => { config = next; }, reloadFeishuChannel: vi.fn(), scheduleSkillsReload: vi.fn(), invalidateContentSource: vi.fn() };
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
		expect(config.ui?.narrowWindowPanelMode).toBe("direct");
		expect(direct.body.ui.narrowWindowPanelMode).toBe("direct");

		const expand = await send({ narrowWindowPanelMode: "expand" });
		expect(expand.status).toBe(200);
		expect(config.ui?.narrowWindowPanelMode).toBeUndefined();

		const invalid = await send({ narrowWindowPanelMode: "invalid" });
		expect(invalid.status).toBe(400);
	});

	it("persists uiScale and taskProcessDisplay preferences and rejects invalid values", async () => {
		let config = { providers: {}, ui: { theme: "light", closeBehavior: "ask", mathSingleDollar: false } } as InnoConfig;
		const ctx = { paths: { configPath: "/test/config.json" } as RuntimePaths, getConfig: () => config, setConfig: (next: InnoConfig) => { config = next; }, reloadFeishuChannel: vi.fn(), scheduleSkillsReload: vi.fn(), invalidateContentSource: vi.fn() };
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
		expect(config.ui?.uiScale).toBe("compact");
		expect(compact.body.ui.uiScale).toBe("compact");

		const comfortable = await send("/api/settings/ui-scale", { uiScale: "comfortable" });
		expect(comfortable.status).toBe(200);
		expect(config.ui?.uiScale).toBeUndefined();

		expect((await send("/api/settings/ui-scale", { uiScale: "huge" })).status).toBe(400);

		const expanded = await send("/api/settings/task-process-display", { taskProcessDisplay: "expanded" });
		expect(expanded.handled).toBe(true);
		expect(expanded.status).toBe(200);
		expect(config.ui?.taskProcessDisplay).toBe("expanded");
		expect(expanded.body.ui.taskProcessDisplay).toBe("expanded");

		const summary = await send("/api/settings/task-process-display", { taskProcessDisplay: "summary" });
		expect(summary.status).toBe(200);
		expect(config.ui?.taskProcessDisplay).toBeUndefined();

		expect((await send("/api/settings/task-process-display", { taskProcessDisplay: "invalid" })).status).toBe(400);
	});
});
