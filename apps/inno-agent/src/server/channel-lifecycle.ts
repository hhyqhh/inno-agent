import { BridgeChannel } from "../channels/bridge/bridge-channel.js";
import type { ChannelRegistry } from "../channels/channel.js";
import { FeishuChannel } from "../channels/feishu/feishu-channel.js";
import type { PersonalChannelDispatcher } from "../channels/personal-dispatcher.js";
import { WeChatChannel } from "../channels/wechat/wechat-channel.js";
import type { PersonalBridgeChannelConfig } from "../config.js";
import { logger } from "../logger.js";
import type { ConfigStore } from "./config-store.js";

export interface ChannelLifecycleDeps {
	dataDir: string;
	configStore: ConfigStore;
	getChannelRegistry: () => ChannelRegistry;
}

/**
 * Owns runtime channel instances (Feishu, QQ bridge, WeChat iLink/bridge),
 * dispatcher wiring, hot-reload reconciliation after settings edits, and
 * clean shutdown. Lives in `server/` to respect the one-way dependency rule
 * forbidding `channels/` from importing `server/`.
 */
export function createChannelLifecycle(deps: ChannelLifecycleDeps) {
	const { dataDir, configStore, getChannelRegistry } = deps;
	let feishuChannel: FeishuChannel | null = null;
	let wechatChannel: WeChatChannel | null = null;
	let dispatcher: PersonalChannelDispatcher | null = null;

	/** Register configured channels during initial bootstrap (before dispatcher exists). */
	function initializeFromConfig(): void {
		const channelRegistry = getChannelRegistry();
		const config = configStore.get();

		if (config.feishu?.appId && config.channels?.feishu?.enabled) {
			feishuChannel = new FeishuChannel(config.feishu, dataDir, config.channels.feishu);
			channelRegistry.register(feishuChannel);
		}

		const initialBridgeToken = config.bridge?.token;
		if (initialBridgeToken) {
			const qqConfig = config.channels?.qq as PersonalBridgeChannelConfig | undefined;
			if (qqConfig?.enabled && qqConfig.sidecarBaseUrl) {
				channelRegistry.register(new BridgeChannel("qq", qqConfig.sidecarBaseUrl, initialBridgeToken));
			}
			const wechatConfigBridge = config.channels?.wechat;
			if (wechatConfigBridge?.enabled && "sidecarBaseUrl" in wechatConfigBridge && (wechatConfigBridge as PersonalBridgeChannelConfig).mode === "bridge") {
				channelRegistry.register(new BridgeChannel("wechat", (wechatConfigBridge as PersonalBridgeChannelConfig).sidecarBaseUrl, initialBridgeToken));
			}
		}

		const wechatCfg = config.channels?.wechat;
		if (wechatCfg?.enabled && (!("mode" in wechatCfg) || (wechatCfg as { mode?: string }).mode !== "bridge")) {
			wechatChannel = new WeChatChannel(dataDir, wechatCfg);
			channelRegistry.register(wechatChannel);
		}
	}

	/** Bind the personal message dispatcher once the agent runtime is ready and start live channels. */
	function attachDispatcher(nextDispatcher: PersonalChannelDispatcher): void {
		dispatcher = nextDispatcher;
		const channelRegistry = getChannelRegistry();

		if (feishuChannel) {
			const ch = feishuChannel;
			ch.onMessage((msg) => nextDispatcher.handle(ch, msg));
			ch.start();

			if (!channelRegistry.getDefaultTarget("feishu")) {
				ch.discoverDefaultTarget().then((target) => {
					if (target) {
						channelRegistry.setDefaultTarget(target);
						logger.info({ chatId: target.chatId }, "[feishu] auto-set default target from chat list");
					}
				}).catch((err) => {
					logger.warn({ err }, "[feishu] initial target discovery failed");
				});
			}
		}

		if (wechatChannel) {
			const ch = wechatChannel;
			ch.onMessage((msg) => nextDispatcher.handle(ch, msg));
			ch.start();
		}
	}

	/**
	 * Stop the current Feishu channel (if any) and reinitialize it from the
	 * current config so credential or toggle changes apply without a restart.
	 */
	async function reloadFeishuChannel(): Promise<void> {
		const channelRegistry = getChannelRegistry();
		if (feishuChannel) {
			try { await feishuChannel.stop(); } catch { /* best effort */ }
			feishuChannel = null;
		}
		channelRegistry.unregister("feishu");

		const currentConfig = configStore.get();
		if (!currentConfig.feishu?.appId || !currentConfig.channels?.feishu?.enabled) {
			logger.info("[feishu] channel disabled or not configured, skipping reload");
			return;
		}

		feishuChannel = new FeishuChannel(currentConfig.feishu, dataDir, currentConfig.channels.feishu);
		channelRegistry.register(feishuChannel);

		if (dispatcher) {
			const ch = feishuChannel;
			const activeDispatcher = dispatcher;
			ch.onMessage((msg) => activeDispatcher.handle(ch, msg));
			ch.start();
		}
		logger.info("[feishu] channel hot-reloaded with new credentials");

		if (!channelRegistry.getDefaultTarget("feishu")) {
			const target = await feishuChannel.discoverDefaultTarget();
			if (target) {
				channelRegistry.setDefaultTarget(target);
				logger.info({ chatId: target.chatId }, "[feishu] auto-set default target from chat list");
			}
		}
	}

	/**
	 * Reconcile all channels (Feishu, QQ bridge, WeChat iLink/bridge) against
	 * the latest config after `PUT /api/settings/channels`.
	 */
	async function reloadChannels(): Promise<void> {
		await reloadFeishuChannel();

		const channelRegistry = getChannelRegistry();
		const currentConfig = configStore.get();
		const currentBridgeToken = currentConfig.bridge?.token;

		channelRegistry.unregister("qq");
		const qqConfig = currentConfig.channels?.qq as PersonalBridgeChannelConfig | undefined;
		if (currentBridgeToken && qqConfig?.enabled && qqConfig.sidecarBaseUrl) {
			channelRegistry.register(new BridgeChannel("qq", qqConfig.sidecarBaseUrl, currentBridgeToken));
		}

		if (wechatChannel) {
			try { await wechatChannel.stop(); } catch { /* best effort */ }
			wechatChannel = null;
		}
		channelRegistry.unregister("wechat");

		const wechatCfg = currentConfig.channels?.wechat;
		if (wechatCfg?.enabled) {
			const isBridge = "sidecarBaseUrl" in wechatCfg && (wechatCfg as PersonalBridgeChannelConfig).mode === "bridge";
			if (isBridge) {
				const sidecarBaseUrl = (wechatCfg as PersonalBridgeChannelConfig).sidecarBaseUrl;
				if (currentBridgeToken && sidecarBaseUrl) {
					channelRegistry.register(new BridgeChannel("wechat", sidecarBaseUrl, currentBridgeToken));
				}
			} else {
				wechatChannel = new WeChatChannel(dataDir, wechatCfg);
				channelRegistry.register(wechatChannel);
				if (dispatcher) {
					const ch = wechatChannel;
					const activeDispatcher = dispatcher;
					ch.onMessage((msg) => activeDispatcher.handle(ch, msg));
					ch.start();
				}
			}
		}
	}

	function stopDispatcher(): void {
		try { dispatcher?.stop(); } catch { /* best effort */ }
	}

	function stopRealtimeChannels(): Promise<unknown>[] {
		const tasks: Promise<unknown>[] = [];
		if (feishuChannel) tasks.push(feishuChannel.stop());
		if (wechatChannel) tasks.push(wechatChannel.stop());
		return tasks;
	}

	return {
		initializeFromConfig,
		attachDispatcher,
		reloadFeishuChannel,
		reloadChannels,
		getDispatcher: () => dispatcher,
		getWechatChannel: () => wechatChannel,
		setWechatChannel: (channel: WeChatChannel) => { wechatChannel = channel; },
		stopDispatcher,
		stopRealtimeChannels,
	};
}

export type ChannelLifecycle = ReturnType<typeof createChannelLifecycle>;
