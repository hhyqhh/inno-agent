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

	it("persists rememberWindowBounds false, resets true back to default, and rejects non-booleans", async () => {
		const configStore = createMemoryConfigStore({ providers: {}, ui: { theme: "light", closeBehavior: "ask", mathSingleDollar: false } } as InnoConfig);
		const app = routeTestApp((router) => registerSettingsUiRoutes(router, { configStore, buildSafeSettings }));
		const send = (payload: unknown) => requestJson<SafeSettings>(app, "PUT", "/api/settings/window-bounds-preference", payload);

		const disabled = await send({ rememberWindowBounds: false });
		expect(disabled.status).toBe(200);
		expect(configStore.get().ui?.rememberWindowBounds).toBe(false);
		expect(disabled.body.ui?.rememberWindowBounds).toBe(false);

		const enabled = await send({ rememberWindowBounds: true });
		expect(enabled.status).toBe(200);
		expect(configStore.get().ui?.rememberWindowBounds).toBeUndefined();

		expect((await send({ rememberWindowBounds: "yes" })).status).toBe(400);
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

		const collapsed = await send("/api/settings/task-process-display", { taskProcessDisplay: "collapsed" });
		expect(collapsed.status).toBe(200);
		expect(configStore.get().ui?.taskProcessDisplay).toBe("collapsed");
		expect(collapsed.body.ui?.taskProcessDisplay).toBe("collapsed");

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

	it("persists sendKeyBehavior mod-enter, resets enter back to default, and rejects invalid values", async () => {
		const configStore = createMemoryConfigStore({ providers: {}, ui: { theme: "light", closeBehavior: "ask", mathSingleDollar: false } } as InnoConfig);
		const app = routeTestApp((router) => registerSettingsUiRoutes(router, { configStore, buildSafeSettings }));
		const send = (payload: unknown) => requestJson<SafeSettings>(app, "PUT", "/api/settings/send-key-behavior", payload);

		const modEnter = await send({ sendKeyBehavior: "mod-enter" });
		expect(modEnter.status).toBe(200);
		expect(configStore.get().ui?.sendKeyBehavior).toBe("mod-enter");
		expect(modEnter.body.ui?.sendKeyBehavior).toBe("mod-enter");

		const enter = await send({ sendKeyBehavior: "enter" });
		expect(enter.status).toBe(200);
		expect(configStore.get().ui?.sendKeyBehavior).toBeUndefined();

		expect((await send({ sendKeyBehavior: "shift-enter" })).status).toBe(400);
	});

	it("persists reduceMotion on/off, resets system back to default, and rejects invalid values", async () => {
		const configStore = createMemoryConfigStore({ providers: {}, ui: { theme: "light", closeBehavior: "ask", mathSingleDollar: false } } as InnoConfig);
		const app = routeTestApp((router) => registerSettingsUiRoutes(router, { configStore, buildSafeSettings }));
		const send = (payload: unknown) => requestJson<SafeSettings>(app, "PUT", "/api/settings/reduce-motion", payload);

		const on = await send({ reduceMotion: "on" });
		expect(on.status).toBe(200);
		expect(configStore.get().ui?.reduceMotion).toBe("on");
		expect(on.body.ui?.reduceMotion).toBe("on");

		const off = await send({ reduceMotion: "off" });
		expect(off.status).toBe(200);
		expect(configStore.get().ui?.reduceMotion).toBe("off");
		expect(off.body.ui?.reduceMotion).toBe("off");

		const system = await send({ reduceMotion: "system" });
		expect(system.status).toBe(200);
		expect(configStore.get().ui?.reduceMotion).toBeUndefined();

		expect((await send({ reduceMotion: "always" })).status).toBe(400);
	});
});
