import { BridgeChannel } from "../../channels/bridge/bridge-channel.js";
import {
	BRIDGE_TOKEN_HEADER,
	dispatchBridgeMessage,
	extractBridgeToken,
	verifyBridgeToken,
} from "../../channels/bridge/bridge-server.js";
import type { ChannelRegistry } from "../../channels/channel.js";
import { feishuRegistrationBegin, feishuRegistrationPoll } from "../../channels/feishu/feishu-registration.js";
import type { PersonalChannelDispatcher } from "../../channels/personal-dispatcher.js";
import type { ChannelName } from "../../channels/types.js";
import { WeChatChannel } from "../../channels/wechat/wechat-channel.js";
import type { InnoConfig } from "../../config.js";
import { logger } from "../../logger.js";
import type { ConfigStore } from "../config-store.js";
import { honoJson, parseHonoValidatedBody, requireAgent, type HttpApp, type HttpMiddleware } from "../hono-helpers.js";
import {
	BridgeMessageRequestSchema,
	ChannelDefaultTargetSchema,
	ChannelTestPushSchema,
} from "../route-schemas.js";

/**
 * Mutable server state the channels routes touch. Config mutations go through
 * the single serialized `configStore` owner; `wechatChannel` is reassigned at
 * runtime during QR login flows.
 */
export interface ChannelsRouteContext {
	channelRegistry: ChannelRegistry;
	dataDir: string;
	configPath: string;
	configStore: ConfigStore;
	getDispatcher: () => PersonalChannelDispatcher | null;
	getBridgeToken: () => string | undefined;
	reloadFeishuChannel: () => Promise<void>;
	getWechatChannel: () => WeChatChannel | null;
	setWechatChannel: (channel: WeChatChannel) => void;
}

export function registerChannelsRoutes(app: HttpApp, ctx: ChannelsRouteContext) {
	app.get("/api/channels", (c) => {
		return honoJson(c, 200, ctx.channelRegistry.all().map((channel) => {
			const isBridge = channel instanceof BridgeChannel;
			return {
				name: channel.name,
				mode: isBridge ? "bridge" : "native",
				enabled: true,
				hasDefaultTarget: Boolean(ctx.channelRegistry.getDefaultTarget(channel.name)),
			};
		}));
	});

	app.post("/api/channels/:name/default-target", async (c) => {
		const name = c.req.param("name");
		const body = await parseHonoValidatedBody(c, ChannelDefaultTargetSchema);
		const channel = ctx.channelRegistry.get(name);
		const chatId = typeof body.chatId === "string" ? body.chatId.trim() : "";
		if (!channel) {
			return honoJson(c, 404, { error: "Channel not found" });
		}
		if (!chatId) {
			return honoJson(c, 400, { error: "Missing chatId" });
		}
		ctx.channelRegistry.setDefaultTarget({
			channel: name as ChannelName,
			chatId,
		});
		return honoJson(c, 200, { channel: name, chatId });
	});

	app.post("/api/channels/:name/test", async (c) => {
		const name = c.req.param("name");
		const body = await parseHonoValidatedBody(c, ChannelTestPushSchema);
		const channel = ctx.channelRegistry.get(name);
		const target = ctx.channelRegistry.getDefaultTarget(name);
		const text = typeof body.text === "string" && body.text.trim()
			? body.text.trim()
			: "Inno Agent 飞书主动推送测试。";
		if (!channel) {
			return honoJson(c, 404, { error: "Channel not found" });
		}
		if (!target) {
			return honoJson(c, 400, { error: "No default target configured" });
		}
		await channel.push(target, text);
		return honoJson(c, 200, { channel: name, chatId: target.chatId, pushed: true });
	});

	// Bridge message endpoint: authenticate bridge credentials before `requireAgent`
	// so unconfigured or unauthorized bridge requests never wake the Agent runtime.
	// Dispatcher readiness is checked AFTER `requireAgent` wakes the runtime.
	const requireBridgeAuth: HttpMiddleware = async (c, next) => {
		const bridgeToken = ctx.getBridgeToken();
		if (!bridgeToken) {
			return honoJson(c, 404, { error: "Bridge not configured" });
		}
		const candidate = extractBridgeToken({
			bridgeTokenHeader: c.req.header(BRIDGE_TOKEN_HEADER),
			authorizationHeader: c.req.header("authorization"),
			allowBearerFallback: !c.get("apiTokenConfigured"),
		});
		if (!verifyBridgeToken(candidate, bridgeToken)) {
			return honoJson(c, 401, { ok: false, error: "Unauthorized" });
		}
		await next();
	};

	app.post("/api/bridge/messages", requireBridgeAuth, requireAgent, async (c) => {
		const dispatcher = ctx.getDispatcher();
		if (!dispatcher) {
			return honoJson(c, 404, { error: "Bridge not configured" });
		}
		const body = await parseHonoValidatedBody(c, BridgeMessageRequestSchema);
		const result = dispatchBridgeMessage(
			{ channelRegistry: ctx.channelRegistry, dispatcher },
			body,
		);
		return honoJson(c, result.status, result.body);
	});

	// Channel health endpoint
	app.get("/api/channels/:name/health", async (c) => {
		const name = c.req.param("name");
		const channel = ctx.channelRegistry.get(name);
		if (!channel) {
			return honoJson(c, 404, { error: "Channel not found" });
		}
		if (channel instanceof BridgeChannel) {
			const health = await channel.checkHealth();
			return honoJson(c, 200, health);
		} else {
			return honoJson(c, 200, { channel: channel.name, mode: "native", healthy: true, checkedAt: new Date().toISOString() });
		}
	});

	// Feishu QR device-flow registration
	app.post("/api/channels/feishu/qr-register", async (c) => {
		try {
			const result = await feishuRegistrationBegin();
			return honoJson(c, 200, {
				deviceCode: result.deviceCode,
				qrUrl: result.verificationUri,
				expiresIn: result.expiresIn,
				interval: result.interval,
			});
		} catch (err) {
			logger.error({ err }, "[feishu] QR registration begin failed");
			return honoJson(c, 502, { error: err instanceof Error ? err.message : "Failed to start Feishu registration" });
		}
	});

	app.get("/api/channels/feishu/qr-status", async (c) => {
		const deviceCode = c.req.query("deviceCode");
		if (!deviceCode) {
			return honoJson(c, 400, { error: "Missing deviceCode" });
		}
		try {
			const result = await feishuRegistrationPoll(deviceCode);
			if (result.status === "confirmed" && result.appId && result.appSecret) {
				// Save credentials via the single serialized config writer so
				// configHolder and concurrent edits stay in sync.
				const applyFeishu = (current: InnoConfig): InnoConfig => ({
					...current,
					feishu: { appId: result.appId!, appSecret: result.appSecret! },
					channels: {
						...current.channels,
						feishu: {
							enabled: true,
							personalOnly: true,
							allowedUserIds: result.openId ? [result.openId] : [],
						},
					},
				});
				await ctx.configStore.mutate(applyFeishu);
				await ctx.reloadFeishuChannel();
			}
			return honoJson(c, 200, { status: result.status });
		} catch (err) {
			logger.error({ err }, "[feishu] QR registration poll failed");
			return honoJson(c, 502, { error: err instanceof Error ? err.message : "Failed to poll Feishu registration" });
		}
	});

	// WeChat iLink QR login
	app.post("/api/channels/wechat/qr-login", async (c) => {
		// Lazily create the WeChat channel if not yet instantiated
		let wechatChannel = ctx.getWechatChannel();
		if (!wechatChannel) {
			wechatChannel = new WeChatChannel(ctx.dataDir, ctx.configStore.get().channels?.wechat);
			ctx.channelRegistry.register(wechatChannel);
			ctx.setWechatChannel(wechatChannel);
		}
		try {
			const qr = await wechatChannel.getClient().getQrCode();
			const raw = qr.qrcode_img_content ?? "";
			// Never log the live qr.qrcode auth token in plaintext.
			logger.info({ imgContentLength: raw.length, hasQrCode: Boolean(qr.qrcode) }, "[wechat] QR login code issued");
			let qrUrl = raw;
			if (qrUrl && !qrUrl.startsWith("data:") && !qrUrl.startsWith("http")) {
				qrUrl = `data:image/png;base64,${qrUrl}`;
			}
			return honoJson(c, 200, { qrId: qr.qrcode, qrUrl });
		} catch (err) {
			logger.error({ err }, "WeChat QR login failed");
			return honoJson(c, 500, { error: err instanceof Error ? err.message : "Failed to get QR code" });
		}
	});

	app.get("/api/channels/wechat/qr-status", async (c) => {
		const qrId = c.req.query("qrId");
		if (!qrId) {
			return honoJson(c, 400, { error: "Missing qrId" });
		}
		const wechatChannel = ctx.getWechatChannel();
		if (!wechatChannel) {
			return honoJson(c, 400, { error: "WeChat channel not initialized" });
		}
		try {
			const status = await wechatChannel.getClient().getQrCodeStatus(qrId);
			if (status.status === "confirmed" && status.bot_token) {
				await wechatChannel.getClient().confirmLoginAsync(status);
				// Start polling if not already running
				const dispatcher = ctx.getDispatcher();
				if (!wechatChannel.isConnected && dispatcher) {
					wechatChannel.onMessage((msg) => dispatcher.handle(wechatChannel, msg));
					wechatChannel.start();
				}
			}
			return honoJson(c, 200, { status: status.status, botId: status.ilink_bot_id });
		} catch (err) {
			logger.error({ err }, "WeChat QR status check failed");
			return honoJson(c, 500, { error: err instanceof Error ? err.message : "Failed to check QR status" });
		}
	});

	app.get("/api/channels/wechat/status", (c) => {
		const wechatChannel = ctx.getWechatChannel();
		if (!wechatChannel) {
			return honoJson(c, 200, { configured: false, connected: false });
		}
		return honoJson(c, 200, {
			configured: true,
			connected: wechatChannel.isConnected,
			botId: wechatChannel.botId || undefined,
			loggedIn: wechatChannel.getClient().isLoggedIn,
		});
	});

	// Channel runs log
	app.get("/api/channels/runs", (c) => {
		const dispatcher = ctx.getDispatcher();
		if (dispatcher) {
			return honoJson(c, 200, dispatcher.getRunLog().list());
		} else {
			return honoJson(c, 200, []);
		}
	});
}
