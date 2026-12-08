import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, expect, it, vi } from "vitest";
import { ChannelRegistry } from "../../channels/channel.js";
import { feishuRegistrationBegin, feishuRegistrationPoll } from "../../channels/feishu/feishu-registration.js";
import type { InnoConfig } from "../../config.js";
import { handleChannelsRoutes, type ChannelsRouteContext } from "./channels.js";

vi.mock("../../channels/feishu/feishu-registration.js", () => ({
	feishuRegistrationBegin: vi.fn(),
	feishuRegistrationPoll: vi.fn(),
}));

describe("Lark does not run the Feishu QR device flow", () => {
	it.each([
		["POST", "/api/channels/feishu/qr-register"],
		["GET", "/api/channels/feishu/qr-status?deviceCode=synthetic"],
	])("rejects %s %s", async (method, path) => {
		const config: InnoConfig = {
			defaultProvider: "synthetic-provider",
			defaultModel: "synthetic-model",
			providers: {},
			channels: { feishu: { enabled: true, domain: "lark" } },
		};
		const context: ChannelsRouteContext = {
			channelRegistry: new ChannelRegistry(),
			dataDir: ".",
			configPath: "unused-test-config",
			getConfig: () => config,
			setConfig: vi.fn(),
			getDispatcher: () => null,
			getBridgeToken: () => undefined,
			reloadFeishuChannel: vi.fn(),
			getWechatChannel: () => null,
			setWechatChannel: vi.fn(),
		};
		const writeHead = vi.fn();
		const response = { writeHead, end: vi.fn() } as unknown as ServerResponse;
		expect(await handleChannelsRoutes({} as IncomingMessage, response, method, path, context)).toBe(true);
		expect(writeHead).toHaveBeenCalledWith(400, expect.anything());
		expect(feishuRegistrationBegin).not.toHaveBeenCalled();
		expect(feishuRegistrationPoll).not.toHaveBeenCalled();
		expect(context.setConfig).not.toHaveBeenCalled();
	});
});
