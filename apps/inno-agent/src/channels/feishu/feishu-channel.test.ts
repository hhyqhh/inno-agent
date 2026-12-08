import { mkdtemp, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Domain } from "@larksuiteoapi/node-sdk";
import type { FeishuChannelConfig } from "../../config.js";
import { FeishuChannel } from "./feishu-channel.js";

const sdk = vi.hoisted(() => ({
	http: vi.fn(),
	websocket: vi.fn(),
	start: vi.fn(),
	dispatch: vi.fn(),
	send: vi.fn(async () => ({ code: 0 })),
	listChats: vi.fn(async () => ({ code: 0, data: { items: [] } })),
}));

vi.mock("@larksuiteoapi/node-sdk", async (original) => ({
	...await original<typeof import("@larksuiteoapi/node-sdk")>(),
	Client: class {
		im = { v1: { message: { create: sdk.send }, chat: { list: sdk.listChats } } };

		constructor(options: unknown) {
			sdk.http(options);
		}
	},
	WSClient: class {
		start = sdk.start;
		close = vi.fn();

		constructor(options: unknown) {
			sdk.websocket(options);
		}
	},
	EventDispatcher: class {
		register(handlers: unknown) {
			sdk.dispatch(handlers);
			return this;
		}
	},
}));

describe("Feishu and international Lark channel", () => {
	let dataDir: string;
	let channels: FeishuChannel[];
	let messageNumber: number;

	beforeEach(async () => {
		vi.clearAllMocks();
		dataDir = await mkdtemp(join(tmpdir(), "inno-feishu-test-"));
		channels = [];
		messageNumber = 0;
	});

	afterEach(async () => {
		for (const channel of channels) await channel.stop();
		if (channels.length) await rmdir(join(dataDir, "downloads"));
		await rmdir(dataDir);
	});

	function createChannel(config?: FeishuChannelConfig, appId = "synthetic-app") {
		const channel = new FeishuChannel({ appId, appSecret: "synthetic" }, dataDir, config);
		channels.push(channel);
		channel.start();
		return channel;
	}

	async function receive(chatId: string, senderId?: string, chatType = "p2p") {
		const registeredHandlers = sdk.dispatch.mock.lastCall?.[0];
		if (!registeredHandlers) throw new Error("Channel did not register its event handlers");
		await registeredHandlers["im.message.receive_v1"]({
			message: {
				message_id: String(++messageNumber),
				chat_id: chatId,
				chat_type: chatType,
				message_type: "text",
				content: JSON.stringify({ text: "synthetic message" }),
			},
			sender: { sender_type: "user", sender_id: { open_id: senderId } },
		});
	}

	it("uses Feishu by default and keeps existing unlisted chat behavior", async () => {
		const channel = createChannel();
		const onMessage = vi.fn();
		channel.onMessage(onMessage);

		await receive("chat-a", "synthetic-user");
		expect(onMessage).toHaveBeenCalledOnce();
		expect(sdk.http).toHaveBeenCalledWith(expect.objectContaining({ domain: Domain.Feishu }));
		expect(sdk.websocket).toHaveBeenCalledWith(expect.objectContaining({ domain: Domain.Feishu }));
		await channel.discoverDefaultTarget();
		expect(sdk.listChats).toHaveBeenCalledOnce();
	});

	it("uses the international SDK domain for both transports", async () => {
		const channel = createChannel({ enabled: true, domain: "lark" });

		expect(sdk.http).toHaveBeenCalledWith(expect.objectContaining({ domain: Domain.Lark }));
		expect(sdk.websocket).toHaveBeenCalledWith(expect.objectContaining({ domain: Domain.Lark }));
		expect(await channel.discoverDefaultTarget()).toBeNull();
		expect(sdk.listChats).not.toHaveBeenCalled();
	});

	it.each(["custom", null])("rejects the unsupported domain %s before initializing the SDK", (domain) => {
		expect(() => createChannel({ enabled: true, domain: domain as FeishuChannelConfig["domain"] }))
			.toThrow("Unsupported Feishu channel domain");
		expect(sdk.http).not.toHaveBeenCalled();
		expect(sdk.websocket).not.toHaveBeenCalled();
	});

	it("rejects every sender when the Lark allowlist is empty", async () => {
		const channel = createChannel({ enabled: true, domain: "lark" });
		const onMessage = vi.fn();
		channel.onMessage(onMessage);

		await receive("chat-a", "synthetic-user");
		await receive("chat-b");
		expect(onMessage).not.toHaveBeenCalled();
	});

	it("allows only specified direct-message senders in Lark", async () => {
		const channel = createChannel({
			enabled: true,
			domain: "lark",
			personalOnly: false,
			allowedUserIds: ["synthetic-user"],
		});
		const onMessage = vi.fn();
		channel.onMessage(onMessage);

		await receive("chat-a");
		await receive("chat-b", "synthetic-outsider");
		await receive("chat-c", "synthetic-user", "group");
		await receive("chat-d", "synthetic-user");
		expect(onMessage).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ chatId: "chat-d" }));
	});

	it("requires re-verification of existing proactive recipients after account changes", async () => {
		const config: FeishuChannelConfig = { enabled: true, domain: "lark", allowedUserIds: ["synthetic-user"] };
		const oldAccount = createChannel(config);
		const target = { channel: "feishu", chatId: "chat-a" } as const;

		await expect(oldAccount.push(target, "message")).rejects.toThrow("must message this bot");
		await expect(oldAccount.sendFile(target, "nonexistent")).rejects.toThrow("must message this bot");
		expect(sdk.send).not.toHaveBeenCalled();

		await receive(target.chatId, "synthetic-user");
		await oldAccount.push(target, "message");
		expect(sdk.send).toHaveBeenCalledOnce();

		const newAccount = createChannel(config, "different-synthetic-app");
		await expect(newAccount.push(target, "message")).rejects.toThrow("must message this bot");
		expect(sdk.send).toHaveBeenCalledOnce();
	});
});
