import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import type { RealtimeChatChannel, MessageHandler } from "../channel.js";
import { FileSendNotSupportedError } from "../channel.js";
import type { IncomingMessage, PushTarget } from "../types.js";
import type { PersonalChannelConfig } from "../../config.js";
import { ILinkClient, AuthExpiredError, type ILinkMessage } from "./ilink-client.js";
import { channelsLogger as logger } from "../../logger.js";

export class WeChatChannel implements RealtimeChatChannel {
	readonly name = "wechat";
	private client: ILinkClient;
	private messageHandler: MessageHandler | null = null;
	private running = false;
	private pollAbort: AbortController | null = null;
	private processedMessages = new Set<number>();
	private allowedUserIds: Set<string> | null;
	private contextTokens = new Map<string, string>();
	private cleanupTimer: ReturnType<typeof setInterval> | null = null;

	constructor(dataDir: string, channelConfig?: PersonalChannelConfig) {
		const tokenPath = join(dataDir, "channels", "wechat-token.json");
		this.client = new ILinkClient(tokenPath);
		this.allowedUserIds = channelConfig?.allowedUserIds?.length
			? new Set(channelConfig.allowedUserIds)
			: null;

	}

	private startCleanup(): void {
		if (this.cleanupTimer) return;
		this.cleanupTimer = setInterval(() => {
			if (this.processedMessages.size > 5000) {
				const arr = [...this.processedMessages];
				this.processedMessages = new Set(arr.slice(-2000));
			}
			if (this.contextTokens.size > 5000) {
				const entries = [...this.contextTokens.entries()].slice(-2000);
				this.contextTokens = new Map(entries);
			}
		}, 60_000);
		this.cleanupTimer.unref();
	}

	get isConnected(): boolean {
		return this.client.isLoggedIn && this.running;
	}

	get botId(): string {
		return this.client.botId;
	}

	getClient(): ILinkClient {
		return this.client;
	}

	onMessage(handler: MessageHandler): void {
		this.messageHandler = handler;
	}

	start(): void {
		if (!this.client.isLoggedIn) {
			logger.info("[wechat] not logged in, skipping start");
			return;
		}
		if (this.running) return;
		this.running = true;
		this.startCleanup();
		this.pollAbort = new AbortController();
		logger.info({ botId: this.client.botId }, "[wechat] starting message loop");
		void this.pollLoop(this.pollAbort.signal);
	}

	async stop(): Promise<void> {
		this.running = false;
		this.pollAbort?.abort();
		this.pollAbort = null;
		if (this.cleanupTimer) {
			clearInterval(this.cleanupTimer);
			this.cleanupTimer = null;
		}
	}

	private async pollLoop(signal: AbortSignal): Promise<void> {
		let failures = 0;
		while (!signal.aborted) {
			try {
				const { messages, cursor } = await this.client.getUpdates(30, signal);
				for (const msg of messages) {
					if (signal.aborted) return;
					if (!ILinkClient.isUserMessage(msg) || this.processedMessages.has(msg.message_id)) continue;
					const parsed = this.parseMessage(msg);
					if (parsed) {
						if (!this.messageHandler) throw new Error("WeChat dispatcher unavailable");
						await this.messageHandler(parsed);
					}
					this.processedMessages.add(msg.message_id);
				}
				// Advance only after the entire batch was accepted. A failed dispatch is retried.
				if (!signal.aborted && cursor) await this.client.acknowledgeUpdates(cursor);
				failures = 0;
			} catch (err) {
				if (signal.aborted) return;
				if (err instanceof AuthExpiredError) {
					logger.error({ err }, "WeChat auth expired, stopping poll loop");
					await this.stop();
					return;
				}
				logger.error({ err }, "WeChat poll error");
				const backoff = Math.min(60_000, 5_000 * 2 ** Math.min(failures++, 4));
				await delay(backoff, undefined, { signal }).catch(() => undefined);
			}
		}
	}

	private parseMessage(msg: ILinkMessage): IncomingMessage | null {
		const userId = msg.from_user_id;

		// Fail closed when an allowlist is configured: missing/empty userId
		// must never bypass allowedUserIds.
		if (this.allowedUserIds && (!userId || !this.allowedUserIds.has(userId))) {
			return null;
		}

		const text = ILinkClient.extractText(msg).trim();
		if (!text) return null;

		if (msg.context_token) {
			this.contextTokens.delete(userId);
			this.contextTokens.set(userId, msg.context_token);
			if (this.contextTokens.size > 5000) {
				const oldestKey = this.contextTokens.keys().next().value;
				if (oldestKey !== undefined) this.contextTokens.delete(oldestKey);
			}
		}

		return {
			channel: "wechat",
			messageId: String(msg.message_id),
			chatId: userId,
			userId,
			text,
			raw: msg,
		};
	}

	async verify(): Promise<boolean> {
		return true;
	}

	async parse(): Promise<IncomingMessage | null> {
		return null;
	}

	async reply(message: IncomingMessage, text: string): Promise<void> {
		const raw = message.raw as ILinkMessage | undefined;
		const contextToken = raw?.context_token ?? this.contextTokens.get(message.userId ?? "");
		await this.client.sendText(message.userId ?? message.chatId ?? "", text, contextToken);
	}

	async push(target: PushTarget, text: string): Promise<void> {
		const contextToken = this.contextTokens.get(target.chatId);
		await this.client.sendText(target.chatId, text, contextToken);
	}

	async sendFile(_target: PushTarget, _filePath: string, _fileName?: string): Promise<void> {
		// iLink only exposes a text send API; file delivery is not supported.
		throw new FileSendNotSupportedError(this.name);
	}
}
