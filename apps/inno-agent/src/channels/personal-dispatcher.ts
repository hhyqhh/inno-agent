import type { ChatChannel, ChannelStreamEvent } from "./channel.js";
import type { ChannelRegistry } from "./channel.js";
import { isStreamingChannel } from "./channel.js";
import type { IncomingMessage } from "./types.js";
import type { ImageContent } from "@earendil-works/pi-ai";
import { DedupeStore } from "./dedupe-store.js";
import { ChannelRunLog, generateRunId } from "./run-log.js";
import { existsSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { channelsLogger as logger, runWithLogContext } from "../logger.js";
import { telemetry } from "../telemetry/local-telemetry.js";
import { readJson, scheduleJsonUpdate } from "../storage/file-store.js";

const NEW_SESSION_COMMANDS = new Set(["/new", "新建对话", "新建会话"]);
const MAX_TEXT_LENGTH = 20_000;

/** Callback type for streaming prompt execution. */
export type StreamEventCallback = (event: ChannelStreamEvent) => void;

export interface PersonalChannelDispatcherOptions {
	channelRegistry: ChannelRegistry;
	/** Plain runPrompt (runs in the current global session). */
	runPrompt: (prompt: string, images?: ImageContent[]) => Promise<string>;
	/** Atomically switch to sessionPath and run prompt in one enqueue slot. */
	runPromptInSession: (sessionPath: string, prompt: string, images?: ImageContent[]) => Promise<string>;
	/** Streaming variant: runs prompt and forwards events via callback. */
	runPromptStreamingInSession?: (
		sessionPath: string,
		prompt: string,
		onEvent: StreamEventCallback,
		images?: ImageContent[],
	) => Promise<string>;
	createNewSession: () => Promise<string>;
	getCurrentSessionId: () => string;
	recordSessionChannel: (channel: string, explicitSessionId?: string) => void;
	/** Fire-and-forget: auto-generate a topic for a session if it lacks one. */
	maybeAutoGenerateTopic?: (sessionId: string) => void;
	/** Called after a new session is created for a channel chat. */
	onSessionCreated?: (sessionId: string, channel: string) => void;
	channelsDataDir: string;
	sessionDir: string;
}

/** Persisted mapping from channel chatId to sessionId (filename). */
type ChatSessionMap = Record<string, string>;

export class PersonalChannelDispatcher {
	private dedupeStore: DedupeStore;
	private runLog: ChannelRunLog;
	private opts: PersonalChannelDispatcherOptions;
	private chatSessionMap: ChatSessionMap;
	private chatSessionMapPath: string;
	/** Coalesce concurrent first-time session creations for the same chatKey. */
	private pendingSessionCreates = new Map<string, Promise<string>>();
	private cleanupTimer: ReturnType<typeof setInterval> | null = null;

	constructor(opts: PersonalChannelDispatcherOptions) {
		this.opts = opts;
		this.dedupeStore = new DedupeStore(`${opts.channelsDataDir}/dedupe.jsonl`);
		this.runLog = new ChannelRunLog(`${opts.channelsDataDir}/runs.jsonl`);
		this.chatSessionMapPath = join(opts.channelsDataDir, "chat-sessions.json");
		this.chatSessionMap = this.loadChatSessionMap();

		this.cleanupTimer = setInterval(() => this.dedupeStore.cleanup(), 60 * 60 * 1000);
		this.cleanupTimer.unref();
	}

	stop(): void {
		if (this.cleanupTimer) {
			clearInterval(this.cleanupTimer);
			this.cleanupTimer = null;
		}
	}

	async handle(channel: ChatChannel, msg: IncomingMessage): Promise<void> {
		return runWithLogContext({ channel: msg.channel }, async () => {
		if (this.dedupeStore.isDuplicate(msg.channel, msg.messageId)) {
			return;
		}
		// Mark synchronously in memory and persist asynchronously off the event loop.
		void this.dedupeStore.markAsync(msg.channel, msg.messageId).catch(() => {});

		if (!msg.text?.trim() && (!msg.attachments || msg.attachments.length === 0)) {
			return;
		}

		if (msg.chatId) {
			this.opts.channelRegistry.setDefaultTarget({ channel: msg.channel, chatId: msg.chatId });
		}

		const rawText = msg.text.trim();
		const chatKey = this.chatKey(msg);

		if (NEW_SESSION_COMMANDS.has(rawText)) {
			try {
				const newSessionId = await this.opts.createNewSession();
				this.opts.onSessionCreated?.(newSessionId, msg.channel);
				this.opts.recordSessionChannel(msg.channel, newSessionId);
				// Bind this chatId to the new session
				if (chatKey) {
					this.setChatSession(chatKey, newSessionId);
					logger.info({ chatKey, newSessionId }, "dispatcher bound chat to session");
				}
				await channel.reply(msg, `已新建会话：${newSessionId}\n后续消息将在新会话中继续。`);
			} catch (err) {
				logger.error({ err }, "dispatcher new session error");
				await this.safeReply(channel, msg, "新建会话失败，请稍后重试。");
			}
			return;
		}

		const images: ImageContent[] = [];
		if (msg.attachments) {
			for (const att of msg.attachments) {
				if (att.type === "image" && att.data) {
					images.push({
						type: "image",
						data: att.data,
						mimeType: att.mimeType ?? "image/png",
					});
				}
			}
		}

		let prompt = `[消息来源渠道: ${msg.channel}]\n${msg.text}`;
		if (prompt.length > MAX_TEXT_LENGTH) {
			prompt = prompt.slice(0, MAX_TEXT_LENGTH);
			await this.safeReply(channel, msg, "消息过长，已截断处理。");
		}

		if (msg.attachments) {
			for (const att of msg.attachments) {
				if (att.type === "file" && att.filePath) {
					prompt += `\n\n[附件已下载到: ${att.filePath}]`;
				}
			}
		}

		// Resolve target session for this chat (if any).
		let targetSessionPath = this.resolveSessionPath(chatKey);

		// If this chatKey has no session binding yet, create a dedicated session
		// so channel messages never piggy-back on the current web/global session.
		// Coalesce concurrent arrivals for the same chatKey so two simultaneous
		// messages do not create duplicate orphan sessions.
		if (!targetSessionPath && chatKey) {
			try {
				const newSessionId = await this.getOrCreateChatSession(chatKey, msg.channel);
				// Build path directly — don't use resolveSessionPath which checks
				// existsSync (PI SDK creates session files lazily).
				targetSessionPath = resolve(join(this.opts.sessionDir, newSessionId));
			} catch (err) {
				logger.error({ err }, "dispatcher failed to auto-create session");
				// Fall through to global session as last resort
			}
		}

		const runId = generateRunId();
		const startedAt = new Date();
		const boundSessionId = targetSessionPath ? basename(targetSessionPath) : undefined;

		return runWithLogContext({ runId, sessionId: boundSessionId }, () => telemetry.startSpan(
			{ name: "channel.turn", attributes: { channel: msg.channel, runId } },
			async () => {
		try {
			let output: string;

			// Use streaming path if channel supports it and streaming function is available
			if (
				isStreamingChannel(channel) &&
				this.opts.runPromptStreamingInSession &&
				targetSessionPath
			) {
				try {
					output = await this.handleStreaming(channel, msg, targetSessionPath, prompt, images);
				} catch (streamErr: any) {
					// If streaming card creation itself failed (e.g. bot lacks interactive card
					// permissions), fall back to non-streaming. We detect this by checking if
					// the error came from beginStreamingReply (before prompt execution started).
					if (streamErr?._streamingInitFailed) {
						logger.warn({ err: streamErr }, "[dispatcher] streaming card init failed, falling back to non-streaming");
						output = await this.opts.runPromptInSession(targetSessionPath, prompt, images.length > 0 ? images : undefined);
						await this.safeReply(channel, msg, output);
					} else {
						throw streamErr;
					}
				}
			} else {
				output = targetSessionPath
					? await this.opts.runPromptInSession(targetSessionPath, prompt, images.length > 0 ? images : undefined)
					: await this.opts.runPrompt(prompt, images.length > 0 ? images : undefined);
				await this.safeReply(channel, msg, output);
			}

			// Attribute the channel tag and topic generation to the session that
			// actually ran this turn — never read the mutable global active session,
			// which a concurrent Web switch/detach may have changed while awaiting.
			const sessionId = targetSessionPath
				? basename(targetSessionPath)
				: this.opts.getCurrentSessionId();
			this.opts.recordSessionChannel(msg.channel, sessionId);
			this.opts.maybeAutoGenerateTopic?.(sessionId);

			const finishedAt = new Date();
			await this.runLog.appendAsync({
				runId,
				channel: msg.channel,
				messageId: msg.messageId,
				status: "success",
				startedAt: startedAt.toISOString(),
				finishedAt: finishedAt.toISOString(),
				durationMs: finishedAt.getTime() - startedAt.getTime(),
			}).catch(() => {});
		} catch (err) {
			const finishedAt = new Date();
			await this.runLog.appendAsync({
				runId,
				channel: msg.channel,
				messageId: msg.messageId,
				status: "error",
				startedAt: startedAt.toISOString(),
				finishedAt: finishedAt.toISOString(),
				durationMs: finishedAt.getTime() - startedAt.getTime(),
				error: err instanceof Error ? err.message : String(err),
			}).catch(() => {});
			logger.error({ err }, "dispatcher agent error");
			await this.safeReply(channel, msg, "这次处理失败了，请稍后重试。");
		}
		}));
		});
	}

	getRunLog(): ChannelRunLog {
		return this.runLog;
	}

	/** Build a stable key for a channel + chatId combo. */
	private chatKey(msg: IncomingMessage): string | null {
		if (!msg.chatId) return null;
		return `${msg.channel}:${msg.chatId}`;
	}

	/**
	 * Resolve the session file path for the given chatKey.
	 * Returns null if no binding exists or the file is gone.
	 */
	private resolveSessionPath(chatKey: string | null): string | null {
		if (!chatKey) return null;
		const targetSessionId = this.chatSessionMap[chatKey];
		if (!targetSessionId) return null;
		const sessionPath = resolve(join(this.opts.sessionDir, targetSessionId));
		if (!existsSync(sessionPath)) {
			// Session was deleted — remove stale mapping
			this.deleteChatSession(chatKey);
			return null;
		}
		return sessionPath;
	}

	private getOrCreateChatSession(chatKey: string, channel: string): Promise<string> {
		const existing = this.pendingSessionCreates.get(chatKey);
		if (existing) return existing;
		const createPromise = (async () => {
			const newSessionId = await this.opts.createNewSession();
			this.opts.onSessionCreated?.(newSessionId, channel);
			this.setChatSession(chatKey, newSessionId);
			this.opts.recordSessionChannel(channel, newSessionId);
			logger.info({ chatKey, newSessionId }, "dispatcher auto-created session");
			return newSessionId;
		})().finally(() => {
			if (this.pendingSessionCreates.get(chatKey) === createPromise) {
				this.pendingSessionCreates.delete(chatKey);
			}
		});
		this.pendingSessionCreates.set(chatKey, createPromise);
		return createPromise;
	}

	private loadChatSessionMap(): ChatSessionMap {
		return readJson<ChatSessionMap>(this.chatSessionMapPath, {});
	}

	private setChatSession(chatKey: string, sessionId: string): void {
		this.chatSessionMap = { ...this.chatSessionMap, [chatKey]: sessionId };
		void scheduleJsonUpdate<ChatSessionMap>(
			this.chatSessionMapPath,
			{},
			(disk) => ({ ...disk, [chatKey]: sessionId }),
			(merged) => { this.chatSessionMap = merged; },
		);
	}

	private deleteChatSession(chatKey: string): void {
		if (!(chatKey in this.chatSessionMap)) return;
		const next = { ...this.chatSessionMap };
		delete next[chatKey];
		this.chatSessionMap = next;
		void scheduleJsonUpdate<ChatSessionMap>(
			this.chatSessionMapPath,
			{},
			(disk) => {
				if (!(chatKey in disk)) return disk;
				const updated = { ...disk };
				delete updated[chatKey];
				return updated;
			},
			(merged) => { this.chatSessionMap = merged; },
		);
	}

	private async safeReply(channel: ChatChannel, msg: IncomingMessage, text: string): Promise<void> {
		try {
			await channel.reply(msg, text);
		} catch {
			logger.error("dispatcher reply failed, retrying");
			try {
				await channel.reply(msg, text);
			} catch (retryErr) {
				logger.error({ err: retryErr }, "dispatcher reply retry also failed");
			}
		}
	}

	/**
	 * Handle a message using the streaming path: creates a streaming card,
	 * forwards events progressively, and finalizes on completion.
	 */
	private async handleStreaming(
		channel: ChatChannel & { beginStreamingReply: (msg: IncomingMessage) => Promise<import("./channel.js").StreamingReplyHandle> },
		msg: IncomingMessage,
		sessionPath: string,
		prompt: string,
		images: ImageContent[],
	): Promise<string> {
		let handle: import("./channel.js").StreamingReplyHandle;
		try {
			handle = await channel.beginStreamingReply(msg);
		} catch (err: any) {
			// Tag the error so the caller can detect streaming init failure vs prompt failure
			err._streamingInitFailed = true;
			throw err;
		}

		try {
			const output = await this.opts.runPromptStreamingInSession!(
				sessionPath,
				prompt,
				(event: ChannelStreamEvent) => {
					handle.onEvent(event);
				},
				images.length > 0 ? images : undefined,
			);
			await handle.finalize();
			return output;
		} catch (err) {
			handle.onEvent({
				type: "error",
				message: err instanceof Error ? err.message : String(err),
			});
			await handle.finalize();
			throw err;
		}
	}
}
