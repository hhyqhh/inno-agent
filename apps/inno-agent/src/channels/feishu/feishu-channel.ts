import * as Lark from "@larksuiteoapi/node-sdk";
import { basename, join } from "node:path";
import { createWriteStream, mkdirSync } from "node:fs";
import { readFile, stat, unlink } from "node:fs/promises";
import type { RealtimeChatChannel, MessageHandler, StreamingReplyChannel, StreamingReplyHandle, ChannelStreamEvent } from "../channel.js";
import type { IncomingMessage, PushTarget, MessageAttachment } from "../types.js";
import type { PersonalChannelConfig } from "../../config.js";
import { FeishuAPI, MAX_FEISHU_FILE_BYTES, type FeishuConfig } from "./feishu-api.js";
import { createStreamingCardSession } from "./streaming-card.js";
import { resolveContainedPathAsync } from "../../utils/path-safety.js";
import { channelsLogger as logger } from "../../logger.js";

const SUPPORTED_TYPES = new Set(["text", "image", "file", "post"]);
const MAX_FEISHU_IMAGE_BYTES = 20 * 1024 * 1024;

export class FeishuChannel implements RealtimeChatChannel, StreamingReplyChannel {
	readonly name = "feishu";
	readonly supportsStreamingReply = true;
	private api: FeishuAPI;
	private wsClient: Lark.WSClient;
	private messageHandler: MessageHandler | null = null;
	private processedMessages = new Set<string>();
	private downloadDir: string;
	private personalOnly: boolean;
	private allowedUserIds: Set<string> | null;
	private cleanupTimer: ReturnType<typeof setInterval> | null = null;

	constructor(
		feishuConfig: FeishuConfig,
		dataDir?: string,
		channelConfig?: PersonalChannelConfig,
	) {
		this.api = new FeishuAPI(feishuConfig);
		this.wsClient = new Lark.WSClient({
			appId: feishuConfig.appId,
			appSecret: feishuConfig.appSecret,
			loggerLevel: Lark.LoggerLevel.info,
		});
		this.downloadDir = join(dataDir ?? "data", "downloads");
		mkdirSync(this.downloadDir, { recursive: true });

		this.personalOnly = channelConfig?.personalOnly ?? true;
		this.allowedUserIds = channelConfig?.allowedUserIds?.length
			? new Set(channelConfig.allowedUserIds)
			: null;

		this.cleanupTimer = setInterval(() => {
			if (this.processedMessages.size > 1000) {
				this.processedMessages.clear();
			}
		}, 60_000);
		this.cleanupTimer.unref();
	}

	onMessage(handler: MessageHandler): void {
		this.messageHandler = handler;
	}

	start(): void {
		const eventDispatcher = new Lark.EventDispatcher({}).register({
			"im.message.receive_v1": async (data) => {
				const msg = await this.parseEvent(data);
				if (msg && this.messageHandler) {
					this.messageHandler(msg);
				}
			},
		});

		this.wsClient.start({ eventDispatcher });
		logger.info("[feishu] WebSocket client started");
	}

	async stop(): Promise<void> {
		try {
			this.wsClient.close();
		} catch (err) {
			logger.warn({ err }, "[feishu] error closing WebSocket client");
		}
		if (this.cleanupTimer) {
			clearInterval(this.cleanupTimer);
			this.cleanupTimer = null;
		}
		this.processedMessages.clear();
		logger.info("[feishu] channel stopped");
	}

	/**
	 * Auto-discover the bot's p2p chats and return the first one as a PushTarget.
	 * This eliminates the chicken-and-egg problem where the user must send a
	 * message FROM Feishu before the agent can send TO Feishu.
	 */
	async discoverDefaultTarget(): Promise<PushTarget | null> {
		try {
			const resp = await this.api.client.im.v1.chat.list({
				params: { page_size: 20 },
			});
			if (resp.code !== 0) {
				logger.warn({ code: resp.code, apiMsg: resp.msg }, "[feishu] chat.list failed");
				return null;
			}
			const items = resp.data?.items;
			if (!items || items.length === 0) return null;

			// Find a p2p chat (direct message with a user)
			const p2pChat = items.find((item: Record<string, unknown>) => item.chat_mode === "p2p");
			if (!p2pChat) return null;

			const chatId = (p2pChat as Record<string, unknown>).chat_id as string | undefined;
			if (!chatId) return null;

			logger.info({ chatId }, "[feishu] auto-discovered default p2p target");
			return { channel: "feishu", chatId };
		} catch (err) {
			logger.warn({ err }, "[feishu] discoverDefaultTarget failed");
			return null;
		}
	}

	private async parseEvent(data: Record<string, unknown>): Promise<IncomingMessage | null> {
		try {
			const message = data.message as Record<string, unknown> | undefined;
			const sender = data.sender as Record<string, unknown> | undefined;
			if (!message) return null;

			const messageId = message.message_id as string;
			const chatId = message.chat_id as string;
			const chatType = message.chat_type as string | undefined;
			const messageType = message.message_type as string;

			if (this.processedMessages.has(messageId)) return null;
			this.processedMessages.add(messageId);

			if (this.personalOnly && chatType !== "p2p") {
				return null;
			}

			if (!SUPPORTED_TYPES.has(messageType)) return null;

			const senderType = (sender as Record<string, unknown>)?.sender_type as string | undefined;
			if (senderType !== "user") return null;

			const senderId = ((sender as Record<string, unknown>)?.sender_id as Record<string, unknown>)
				?.open_id as string | undefined;

			// Fail closed when an allowlist is configured: missing/empty senderId
			// must never bypass allowedUserIds.
			if (this.allowedUserIds && (!senderId || !this.allowedUserIds.has(senderId))) {
				logger.debug({ senderId: senderId ?? null }, "[feishu] ignoring message from non-allowed user");
				return null;
			}

			const contentStr = message.content as string;
			let text = "";
			const attachments: MessageAttachment[] = [];

			if (messageType === "text") {
				const content = JSON.parse(contentStr) as { text: string };
				text = content.text?.trim() ?? "";
			} else if (messageType === "post") {
				const content = JSON.parse(contentStr) as {
					title?: string;
					content?: Array<Array<{ tag: string; text?: string }>>;
					zh_cn?: { title?: string; content?: Array<Array<{ tag: string; text?: string }>> };
				};
				const localized = content.zh_cn ?? content;
				const parts: string[] = [];
				if (localized.title) parts.push(localized.title);
				for (const paragraph of localized.content ?? []) {
					for (const element of paragraph) {
						if ((element.tag === "text" || element.tag === "md") && element.text) {
							parts.push(element.text);
						}
					}
				}
				text = parts.join("\n").trim();
			} else if (messageType === "image") {
				const content = JSON.parse(contentStr) as { image_key: string };
				const attachment = await this.downloadResource(messageId, content.image_key, "image");
				if (attachment) attachments.push(attachment);
				text = "[用户发送了一张图片]";
			} else if (messageType === "file") {
				const content = JSON.parse(contentStr) as { file_key: string; file_name: string };
				const attachment = await this.downloadResource(
					messageId, content.file_key, "file", content.file_name,
				);
				if (attachment) {
					attachments.push(attachment);
					text = `[用户发送了文件: ${content.file_name}]`;
				}
			}

			if (!text && attachments.length === 0) return null;

			return {
				channel: "feishu",
				messageId,
				chatId,
				userId: senderId,
				text,
				attachments: attachments.length > 0 ? attachments : undefined,
				raw: data,
			};
		} catch (err) {
			logger.error({ err }, "Feishu message parse error");
			return null;
		}
	}

	private async downloadResource(
		messageId: string,
		fileKey: string,
		type: "image" | "file",
		fileName?: string,
	): Promise<MessageAttachment | null> {
		try {
			const resp = await this.api.client.im.v1.messageResource.get({
				params: { type },
				path: { message_id: messageId, file_key: fileKey },
			});

			if (!resp) return null;

			if (type === "image") {
				const stream = resp.getReadableStream();
				const chunks: Buffer[] = [];
				let totalBytes = 0;
				for await (const chunk of stream) {
					const buf = Buffer.from(chunk as Uint8Array);
					totalBytes += buf.byteLength;
					if (totalBytes > MAX_FEISHU_IMAGE_BYTES) {
						(stream as { destroy?: () => void }).destroy?.();
						logger.warn({ channel: "feishu", fileKey, totalBytes }, "Feishu image exceeds size cap; skipping");
						return null;
					}
					chunks.push(buf);
				}
				const buffer = Buffer.concat(chunks, totalBytes);
				const data = buffer.toString("base64");

				return {
					type: "image",
					fileName: fileName ?? `${fileKey}.png`,
					mimeType: "image/png",
					data,
				};
			}

			const rawName = (fileName ?? fileKey).replaceAll("\\", "/");
			const safeMsgId = (basename(messageId).replace(/[^A-Za-z0-9._-]/g, "_") || "msg").slice(0, 64);
			const baseName = basename(rawName).replace(/[\\/:*?"<>|\0]/g, "_");
			const safeName = baseName && baseName !== "." && baseName !== ".." ? baseName : fileKey;
			const filePath = await resolveContainedPathAsync(this.downloadDir, `${safeMsgId}_${safeName}`);
			if (!filePath) {
				logger.warn({ channel: "feishu" }, "rejected unsafe downloaded filename");
				return null;
			}
			if (typeof resp.getReadableStream === "function") {
				const stream = resp.getReadableStream();
				const writer = createWriteStream(filePath);
				let totalBytes = 0;
				try {
					for await (const chunk of stream) {
						const buf = Buffer.from(chunk as Uint8Array);
						totalBytes += buf.byteLength;
						if (totalBytes > MAX_FEISHU_FILE_BYTES) {
							(stream as { destroy?: () => void }).destroy?.();
							writer.destroy();
							await unlink(filePath).catch(() => undefined);
							logger.warn({ channel: "feishu", fileKey, totalBytes }, "Feishu file exceeds size cap; skipping");
							return null;
						}
						if (!writer.write(buf)) {
							await new Promise<void>((resolve, reject) => {
								writer.once("drain", resolve);
								writer.once("error", reject);
							});
						}
					}
					await new Promise<void>((resolve, reject) => {
						writer.end(() => resolve());
						writer.once("error", reject);
					});
				} catch (streamErr) {
					writer.destroy();
					await unlink(filePath).catch(() => undefined);
					throw streamErr;
				}
			} else {
				await resp.writeFile(filePath);
				const writtenInfo = await stat(filePath).catch(() => null);
				if (writtenInfo && writtenInfo.size > MAX_FEISHU_FILE_BYTES) {
					await unlink(filePath).catch(() => undefined);
					logger.warn({ channel: "feishu", fileKey, totalBytes: writtenInfo.size }, "Feishu file exceeds size cap; skipping");
					return null;
				}
			}

			const ext = safeName.toLowerCase().split(".").pop() ?? "";
			const imageExts = new Set(["png", "jpg", "jpeg", "gif", "webp", "bmp"]);

			if (imageExts.has(ext)) {
				const fileInfo = await stat(filePath).catch(() => null);
				if (fileInfo && fileInfo.size <= MAX_FEISHU_IMAGE_BYTES) {
					const buffer = await readFile(filePath);
					const mimeMap: Record<string, string> = {
						png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
						gif: "image/gif", webp: "image/webp", bmp: "image/bmp",
					};
					return {
						type: "image",
						fileName: safeName,
						mimeType: mimeMap[ext] ?? "image/png",
						data: buffer.toString("base64"),
						filePath,
					};
				}
			}

			return {
				type: "file",
				fileName: safeName,
				filePath,
			};
		} catch (err) {
			logger.error({ err, fileKey }, "Feishu download resource error");
			return null;
		}
	}

	async verify(): Promise<boolean> {
		return true;
	}

	async parse(): Promise<IncomingMessage | null> {
		return null;
	}

	async reply(message: IncomingMessage, text: string): Promise<void> {
		await this.api.replyMessage(message.messageId, text);
	}

	async push(target: PushTarget, text: string): Promise<void> {
		await this.api.sendMessage(target.chatId, text);
	}

	async pushNotification(
		target: PushTarget,
		card: import("../channel.js").ChannelNotificationCard,
		fallbackText: string,
	): Promise<void> {
		const templateByTone: Record<typeof card.tone, string> = {
			accent: "blue",
			success: "green",
			warning: "orange",
			danger: "red",
		};
		const elements: Array<Record<string, unknown>> = [
			{ tag: "markdown", content: card.body },
		];
		const footerParts = [card.footerLeft, card.footerRight].filter(Boolean);
		if (footerParts.length > 0) {
			elements.push({ tag: "hr" });
			elements.push({
				tag: "markdown",
				content: `<font color="grey">${footerParts.join(" · ")}</font>`,
			});
		}
		const interactiveCard = {
			schema: "2.0",
			config: { wide_screen_mode: true },
			header: {
				template: templateByTone[card.tone] ?? "blue",
				title: { tag: "plain_text", content: card.title },
			},
			body: { elements },
		};
		try {
			await this.api.sendCard(target.chatId, interactiveCard);
		} catch (err) {
			logger.warn({ err, chatId: target.chatId }, "Feishu notification card failed, falling back to text");
			await this.api.sendMessage(target.chatId, fallbackText);
		}
	}

	async sendFile(target: PushTarget, filePath: string, fileName?: string): Promise<void> {
		await this.api.sendFile(target.chatId, filePath, fileName);
	}

	/**
	 * Begin a streaming reply: sends an initial "thinking..." card and returns
	 * a handle for progressive updates.
	 */
	async beginStreamingReply(message: IncomingMessage): Promise<StreamingReplyHandle> {
		// Send initial placeholder card
		const initialState = {
			answerText: "",
			thinkingText: "",
			toolCalls: [],
			isComplete: false,
		};
		const initialCard = this.api.buildStreamingCard(initialState);
		const cardMessageId = await this.api.replyCard(message.messageId, initialCard);

		const session = createStreamingCardSession(this.api, cardMessageId);

		return {
			onEvent(event: ChannelStreamEvent): void {
				switch (event.type) {
					case "text_delta":
						if (event.delta) session.appendAnswer(event.delta);
						break;
					case "thinking_delta":
						if (event.delta) session.appendThinking(event.delta);
						break;
					case "tool_start":
						session.toolStart(event.toolName ?? "unknown", event.toolCallId);
						break;
					case "tool_end":
						if (event.toolCallId) {
							session.toolEnd(event.toolCallId, event.isError, event.summary);
						}
						break;
					case "error":
						session.setError(event.message ?? "Unknown error");
						break;
				}
			},
			async finalize(): Promise<void> {
				await session.finalize();
			},
		};
	}
}
