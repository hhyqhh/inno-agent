import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, expect, it, vi } from "vitest";
import { ChannelRegistry } from "../../channels/channel.js";
import type { PersonalChannelDispatcher } from "../../channels/personal-dispatcher.js";
import type { InnoConfig } from "../../config.js";
import type { RuntimePaths } from "../../runtime.js";
import { createMemoryConfigStore } from "../config-store.js";
import { handleChannelsRoutes } from "./channels.js";
import { handleSettingsRoutes } from "./settings.js";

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

function makeReq(body: unknown, headers: Record<string, string> = {}): IncomingMessage {
	const req = Readable.from([Buffer.from(JSON.stringify(body))]) as IncomingMessage;
	req.headers = headers;
	return req;
}

function makeRes() {
	let status = 0;
	let payload = "";
	const res = {
		writeHead: vi.fn((code: number) => { status = code; }),
		end: vi.fn((chunk?: string) => { payload = chunk ?? ""; }),
	} as unknown as ServerResponse;
	return { res, getStatus: () => status, getJson: () => (payload ? JSON.parse(payload) : null) };
}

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

		const payload = { channel: "qq", messageId: "m1", chatId: "c1", text: "hi" };

		// v1 accepted -> passes auth (400 because qq isn't registered yet)
		const r1 = makeRes();
		await handleChannelsRoutes(makeReq(payload, { authorization: "Bearer token-v1" }), r1.res, "POST", "/api/bridge/messages", ctx);
		expect(r1.getStatus()).toBe(400);

		// Rotate token to v2 -> old v1 is rejected with 401, new v2 passes auth (400 not registered)
		currentToken = "token-v2";
		const r2 = makeRes();
		await handleChannelsRoutes(makeReq(payload, { authorization: "Bearer token-v1" }), r2.res, "POST", "/api/bridge/messages", ctx);
		expect(r2.getStatus()).toBe(401);

		const r3 = makeRes();
		await handleChannelsRoutes(makeReq(payload, { authorization: "Bearer token-v2" }), r3.res, "POST", "/api/bridge/messages", ctx);
		expect(r3.getStatus()).toBe(400);
	});

	it("invokes reloadChannels when provided on PUT /api/settings/channels", async () => {
		const configStore = createMemoryConfigStore({ providers: {} } as InnoConfig);
		const reloadFeishuChannel = vi.fn(async () => {});
		const reloadChannels = vi.fn(async () => {});
		const res = makeRes();
		await handleSettingsRoutes(
			makeReq({
				bridge: { token: "bridge-secret" },
				channels: { qq: { enabled: true, mode: "bridge", sidecarBaseUrl: "http://127.0.0.1:9999" } },
			}),
			res.res,
			"PUT",
			"/api/settings/channels",
			{
				paths: { configPath: "/tmp/inno-config.json" } as RuntimePaths,
				configStore,
				reloadFeishuChannel,
				reloadChannels,
				scheduleSkillsReload: vi.fn(),
				invalidateContentSource: vi.fn(),
			},
		);

		expect(res.getStatus()).toBe(200);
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

		const keepRes = makeRes();
		await handleSettingsRoutes(
			makeReq({ feishu: { appId: "cli_123", appSecret: "****" } }),
			keepRes.res,
			"PUT",
			"/api/settings/channels",
			ctx,
		);
		expect(keepRes.getStatus()).toBe(200);
		expect(configStore.get().feishu?.appSecret).toBe("real-feishu-secret");

		const updateRes = makeRes();
		await handleSettingsRoutes(
			makeReq({ feishu: { appId: "cli_123", appSecret: "new-feishu-secret" } }),
			updateRes.res,
			"PUT",
			"/api/settings/channels",
			ctx,
		);
		expect(updateRes.getStatus()).toBe(200);
		expect(configStore.get().feishu?.appSecret).toBe("new-feishu-secret");
	});
});
