import { describe, expect, it, vi } from "vitest";
import type { InnoConfig } from "../../config.js";
import { routeTestApp, requestJson } from "../http-test-helpers.js";
import { createMemoryConfigStore } from "../config-store.js";
import { registerSettingsUiRoutes } from "./settings-ui.js";
import { buildSafeSettings } from "./settings.js";

type SafeSettings = Awaited<ReturnType<typeof buildSafeSettings>>;

vi.mock("../../agent/pi-runner.js", () => ({ getSessionIfInitialized: () => null }));

describe("theme settings", () => {
	it("persists and returns the system preference without replacing other UI settings", async () => {
		const onSync = vi.fn();
		const configStore = createMemoryConfigStore({ providers: {}, ui: { theme: "light", closeBehavior: "hide", mathSingleDollar: true } } as InnoConfig, { onSync });
		const app = routeTestApp((router) => registerSettingsUiRoutes(router, { configStore, buildSafeSettings }));
		const res = await requestJson<SafeSettings>(app, "PUT", "/api/settings/theme", { theme: "system" });
		expect(res.status).toBe(200);
		expect(configStore.get().ui).toEqual({ theme: "system", closeBehavior: "hide", mathSingleDollar: true });
		expect(onSync).toHaveBeenCalledOnce();
		expect(res.body.ui?.theme).toBe("system");
	});

	it("persists narrowWindowPanelMode direct and resets expand back to default", async () => {
		const configStore = createMemoryConfigStore({ providers: {}, ui: { theme: "light", closeBehavior: "ask", mathSingleDollar: false } } as InnoConfig);
		const app = routeTestApp((router) => registerSettingsUiRoutes(router, { configStore, buildSafeSettings }));
		const send = (payload: unknown) => requestJson<SafeSettings>(app, "PUT", "/api/settings/narrow-window-panel-mode", payload);

		const direct = await send({ narrowWindowPanelMode: "direct" });
		expect(direct.status).toBe(200);
		expect(configStore.get().ui?.narrowWindowPanelMode).toBe("direct");
		expect(direct.body.ui?.narrowWindowPanelMode).toBe("direct");

		const expand = await send({ narrowWindowPanelMode: "expand" });
		expect(expand.status).toBe(200);
		expect(configStore.get().ui?.narrowWindowPanelMode).toBeUndefined();

		const invalid = await send({ narrowWindowPanelMode: "invalid" });
		expect(invalid.status).toBe(400);
	});

	it("persists uiScale and taskProcessDisplay preferences and rejects invalid values", async () => {
		const configStore = createMemoryConfigStore({ providers: {}, ui: { theme: "light", closeBehavior: "ask", mathSingleDollar: false } } as InnoConfig);
		const app = routeTestApp((router) => registerSettingsUiRoutes(router, { configStore, buildSafeSettings }));
		const send = (url: string, payload: unknown) => requestJson<SafeSettings>(app, "PUT", url, payload);

		const compact = await send("/api/settings/ui-scale", { uiScale: "compact" });
		expect(compact.status).toBe(200);
		expect(configStore.get().ui?.uiScale).toBe("compact");
		expect(compact.body.ui?.uiScale).toBe("compact");

		const comfortable = await send("/api/settings/ui-scale", { uiScale: "comfortable" });
		expect(comfortable.status).toBe(200);
		expect(configStore.get().ui?.uiScale).toBeUndefined();

		expect((await send("/api/settings/ui-scale", { uiScale: "huge" })).status).toBe(400);

		const expanded = await send("/api/settings/task-process-display", { taskProcessDisplay: "expanded" });
		expect(expanded.status).toBe(200);
		expect(configStore.get().ui?.taskProcessDisplay).toBe("expanded");
		expect(expanded.body.ui?.taskProcessDisplay).toBe("expanded");

		const summary = await send("/api/settings/task-process-display", { taskProcessDisplay: "summary" });
		expect(summary.status).toBe(200);
		expect(configStore.get().ui?.taskProcessDisplay).toBeUndefined();

		expect((await send("/api/settings/task-process-display", { taskProcessDisplay: "invalid" })).status).toBe(400);
	});

	it("persists interactionBehavior steer, resets queue back to default, and rejects invalid values", async () => {
		const configStore = createMemoryConfigStore({ providers: {}, ui: { theme: "light", closeBehavior: "ask", mathSingleDollar: false } } as InnoConfig);
		const app = routeTestApp((router) => registerSettingsUiRoutes(router, { configStore, buildSafeSettings }));
		const send = (payload: unknown) => requestJson<SafeSettings>(app, "PUT", "/api/settings/interaction-behavior", payload);

		const steer = await send({ interactionBehavior: "steer" });
		expect(steer.status).toBe(200);
		expect(configStore.get().ui?.interactionBehavior).toBe("steer");
		expect(steer.body.ui?.interactionBehavior).toBe("steer");

		const queue = await send({ interactionBehavior: "queue" });
		expect(queue.status).toBe(200);
		expect(configStore.get().ui?.interactionBehavior).toBeUndefined();

		expect((await send({ interactionBehavior: "invalid" })).status).toBe(400);
	});
});
