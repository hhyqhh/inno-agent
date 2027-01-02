import { routeTestApp, requestJson } from "../http-test-helpers.js";
import { describe, expect, it, vi } from "vitest";
import { ChannelRegistry } from "../../channels/channel.js";
import type { PersonalChannelDispatcher } from "../../channels/personal-dispatcher.js";
import type { InnoConfig } from "../../config.js";
import type { RuntimePaths } from "../../runtime.js";
import { createMemoryConfigStore } from "../config-store.js";
import { registerChannelsRoutes } from "./channels.js";
import { registerSettingsRoutes } from "./settings.js";

vi.mock("../../agent/pi-runner.js", () => ({
	getSessionIfInitialized: () => null,
	getAvailableModels: () => [],
	refreshConfiguredProviders: vi.fn(),
	switchModel: vi.fn(),
	syncConfig: vi.fn(),
}));
vi.mock("../../config.js", async (original) => ({
	...await original<typeof import("../../config.js")>(),
	saveConfig: vi.fn((_path, config) => config),
}));

describe("channels live bridge token & settings hot-reload", () => {
	it("reads bridgeToken dynamically so rotated tokens take effect immediately", async () => {
		let currentToken: string | undefined = "token-v1";
		const registry = new ChannelRegistry();
		const dispatcher = { handle: vi.fn(async () => {}) } as unknown as PersonalChannelDispatcher;
		const configStore = createMemoryConfigStore({ providers: {}, bridge: currentToken ? { token: currentToken } : undefined } as InnoConfig);
		const ctx = {
			channelRegistry: registry,
			dataDir: "/tmp/inno-test-data",
			configPath: "/tmp/inno-test-config.json",
			configStore,
			getDispatcher: () => dispatcher,
			getBridgeToken: () => currentToken,
			reloadFeishuChannel: vi.fn(async () => {}),
			getWechatChannel: () => null,
			setWechatChannel: vi.fn(),
		};

		const ensureAgentReady = vi.fn(async () => {});
		const app = routeTestApp((router) => registerChannelsRoutes(router, ctx), { ensureAgentReady });
		const payload = { channel: "qq", messageId: "m1", chatId: "c1", text: "hi" };

		for (const name of ["wechat", "feishu"]) {
			const path = "/api/channels/" + name + "/qr-status";
			expect((await app.request(path)).status).toBe(400);
			expect((await app.request(path + "-extra")).status).toBe(404);
			expect((await app.request(path + "/other")).status).toBe(404);
		}

		// v1 accepted -> passes auth (400 because qq isn't registered yet)
		const r1 = await requestJson(app, "POST", "/api/bridge/messages", payload, { authorization: "Bearer token-v1" });
		expect(r1.status).toBe(400);
		expect(ensureAgentReady).toHaveBeenCalledTimes(1);

		// Rotate token to v2 -> old v1 is rejected with 401 before requireAgent runs.
		currentToken = "token-v2";
		const r2 = await requestJson(app, "POST", "/api/bridge/messages", payload, { authorization: "Bearer token-v1" });
		expect(r2.status).toBe(401);
		expect(ensureAgentReady).toHaveBeenCalledTimes(1);

		// Dedicated X-Inno-Bridge-Token also picks up the rotated token.
		const r3 = await requestJson(app, "POST", "/api/bridge/messages", payload, { "x-inno-bridge-token": "token-v2" });
		expect(r3.status).toBe(400);
		expect(ensureAgentReady).toHaveBeenCalledTimes(2);
	});

	it("authenticates POST /api/bridge/messages before lazy-boot dispatcher creation", async () => {
		const registry = new ChannelRegistry();
		let dispatcher: PersonalChannelDispatcher | null = null;
		const configStore = createMemoryConfigStore({ providers: {}, bridge: { token: "lazy-secret" } } as InnoConfig);
		const ctx = {
			channelRegistry: registry,
			dataDir: "/tmp/inno-test-data",
			configPath: "/tmp/inno-test-config.json",
			configStore,
			getDispatcher: () => dispatcher,
			getBridgeToken: () => "lazy-secret",
			reloadFeishuChannel: vi.fn(async () => {}),
			getWechatChannel: () => null,
			setWechatChannel: vi.fn(),
		};
		const ensureAgentReady = vi.fn(async () => {
			dispatcher = { handle: vi.fn(async () => {}) } as unknown as PersonalChannelDispatcher;
		});
		const app = routeTestApp((router) => registerChannelsRoutes(router, ctx), { ensureAgentReady });
		const payload = { channel: "qq", messageId: "m1", chatId: "c1", text: "hello" };

		// Invalid token is rejected with 401 without waking the agent.
		const badAuth = await requestJson(app, "POST", "/api/bridge/messages", payload, { "x-inno-bridge-token": "wrong" });
		expect(badAuth.status).toBe(401);
		expect(ensureAgentReady).not.toHaveBeenCalled();

		// Valid token wakes requireAgent (which initializes dispatcher) instead of failing with 404.
		const okAuth = await requestJson(app, "POST", "/api/bridge/messages", payload, { "x-inno-bridge-token": "lazy-secret" });
		expect(ensureAgentReady).toHaveBeenCalledOnce();
		// 400 (channel not registered) proves dispatcher was resolved instead of 404 "Bridge not configured".
		expect(okAuth.status).toBe(400);
	});

	it("invokes reloadChannels when provided on PUT /api/settings/channels", async () => {
		const configStore = createMemoryConfigStore({ providers: {} } as InnoConfig);
		const reloadFeishuChannel = vi.fn(async () => {});
		const reloadChannels = vi.fn(async () => {});
		const app = routeTestApp((router) => registerSettingsRoutes(router, {
			paths: { configPath: "/tmp/inno-config.json" } as RuntimePaths,
			configStore,
			reloadFeishuChannel,
			reloadChannels,
			scheduleSkillsReload: vi.fn(),
			invalidateContentSource: vi.fn(),
		}));
		const res = await requestJson(app, "PUT", "/api/settings/channels", {
			bridge: { token: "bridge-secret" },
			channels: { qq: { enabled: true, mode: "bridge", sidecarBaseUrl: "http://127.0.0.1:9999" } },
		});

		expect(res.status).toBe(200);
		expect(reloadChannels).toHaveBeenCalledOnce();
		expect(reloadFeishuChannel).not.toHaveBeenCalled();
	});

	it("preserves feishu.appSecret when PUT /api/settings/channels receives the **** mask", async () => {
		const configStore = createMemoryConfigStore({
			providers: {},
			feishu: { appId: "cli_123", appSecret: "real-feishu-secret" },
		} as InnoConfig);
		const ctx = {
			paths: { configPath: "/tmp/inno-config.json" } as RuntimePaths,
			configStore,
			reloadFeishuChannel: vi.fn(async () => {}),
			scheduleSkillsReload: vi.fn(),
			invalidateContentSource: vi.fn(),
		};

		const app = routeTestApp((router) => registerSettingsRoutes(router, ctx));
		const keepRes = await requestJson(app, "PUT", "/api/settings/channels", { feishu: { appId: "cli_123", appSecret: "****" } });
		expect(keepRes.status).toBe(200);
		expect(configStore.get().feishu?.appSecret).toBe("real-feishu-secret");

		const updateRes = await requestJson(app, "PUT", "/api/settings/channels", { feishu: { appId: "cli_123", appSecret: "new-feishu-secret" } });
		expect(updateRes.status).toBe(200);
		expect(configStore.get().feishu?.appSecret).toBe("new-feishu-secret");
	});
});
