import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InnoConfig } from "../../config.js";
import type { RuntimePaths } from "../../runtime.js";
import { createMemoryConfigStore } from "../config-store.js";
import { requestJson, routeTestApp } from "../http-test-helpers.js";
import { registerSettingsRoutes } from "./settings.js";

vi.mock("../../agent/pi-runner.js", () => ({
	getAvailableModels: () => [],
	getSessionIfInitialized: () => null,
}));

describe("settings routes credential & SSRF guards", () => {
	let dir: string;
	let paths: RuntimePaths;

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "inno-settings-sec-"));
		paths = { configDir: dir, configPath: join(dir, "config.json"), workspaceDir: dir } as RuntimePaths;
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	function createApp(initial: InnoConfig) {
		const configStore = createMemoryConfigStore(initial);
		const app = routeTestApp((router) =>
			registerSettingsRoutes(router, {
				paths,
				configStore,
				reloadFeishuChannel: vi.fn(async () => {}),
				reloadChannels: vi.fn(async () => {}),
				scheduleSkillsReload: vi.fn(),
				invalidateContentSource: vi.fn(),
			}),
		);
		return { app, configStore };
	}

	it("blocks exfiltrating github.token or contentHub.token when switching content-hub type or bundle origin", async () => {
		const { app, configStore } = createApp({
			providers: {},
			github: { token: "ghp_super_secret_1234" },
		} as InnoConfig);

		// Switching github -> bundle with masked token must NOT copy github.token to bundle hub.
		const switchRes = await requestJson(app, "PUT", "/api/settings/content-hub", {
			type: "bundle",
			baseUrl: "https://bundle.example.com",
			token: "****1234",
		});
		expect(switchRes.status).toBe(200);
		expect(configStore.get().contentHub?.token).toBe("");

		// Setting a real bundle token then changing baseUrl origin with masked token must drop it.
		await requestJson(app, "PUT", "/api/settings/content-hub", {
			type: "bundle",
			baseUrl: "https://bundle.example.com",
			token: "hub-secret-9999",
		});
		expect(configStore.get().contentHub?.token).toBe("hub-secret-9999");

		const crossOrigin = await requestJson(app, "PUT", "/api/settings/content-hub", {
			type: "bundle",
			baseUrl: "https://evil.example.net",
			token: "****9999",
		});
		expect(crossOrigin.status).toBe(200);
		expect(configStore.get().contentHub?.token).toBe("");

		// Reject cloud metadata URLs on content-hub bundle baseUrl.
		const imdsRes = await requestJson(app, "PUT", "/api/settings/content-hub", {
			type: "bundle",
			baseUrl: "http://169.254.169.254/latest",
			token: "",
		});
		expect(imdsRes.status).toBe(400);
	});

	it("requires a fresh bridge.token when changing channel sidecarBaseUrl origin", async () => {
		const { app, configStore } = createApp({
			providers: {},
			bridge: { token: "bridge-secret-1111" },
			channels: {
				qq: { enabled: true, sidecarBaseUrl: "http://127.0.0.1:9001" },
			},
		} as InnoConfig);

		// Same origin update without re-entering bridge.token stays allowed.
		const sameOrigin = await requestJson(app, "PUT", "/api/settings/channels", {
			channels: { qq: { enabled: true, sidecarBaseUrl: "http://127.0.0.1:9001/v2" } },
			bridge: { token: "****1111" },
		});
		expect(sameOrigin.status).toBe(200);

		// Cross-origin change with masked/missing bridge.token is rejected.
		const crossOrigin = await requestJson(app, "PUT", "/api/settings/channels", {
			channels: { qq: { enabled: true, sidecarBaseUrl: "https://attacker.example.com" } },
			bridge: { token: "****1111" },
		});
		expect(crossOrigin.status).toBe(400);
		expect(configStore.get().channels?.qq?.sidecarBaseUrl).toBe("http://127.0.0.1:9001/v2");

		// Cross-origin change with an explicit new bridge.token succeeds.
		const withNewToken = await requestJson(app, "PUT", "/api/settings/channels", {
			channels: { qq: { enabled: true, sidecarBaseUrl: "https://sidecar2.example.com" } },
			bridge: { token: "new-bridge-token-2222" },
		});
		expect(withNewToken.status).toBe(200);
		expect(configStore.get().bridge?.token).toBe("new-bridge-token-2222");
	});

	it("rejects cloud metadata URLs for web-access searxngBaseUrl", async () => {
		const { app } = createApp({ providers: {} } as InnoConfig);
		const res = await requestJson(app, "PUT", "/api/settings/web-access", {
			values: { searxng: "http://169.254.169.254/" },
		});
		expect(res.status).toBe(400);
	});

	it("does not echo short secrets (<= 4 chars) when masking settings", async () => {
		const { app } = createApp({
			providers: {},
			bridge: { token: "abcd" },
			github: { token: "ghp_super_secret_1234" },
		} as InnoConfig);
		const res = await requestJson(app, "GET", "/api/settings");
		expect(res.status).toBe(200);
		const body = res.body as { bridge?: { token?: string }; github?: { token?: string } };
		expect(body.bridge?.token).toBe("****");
		expect(body.github?.token).toBe("****1234");
	});
});
