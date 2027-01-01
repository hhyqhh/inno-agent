import type { ChatChannel, ChannelStreamEvent } from "./channel.js";
import type { ChannelRegistry } from "./channel.js";
import { isStreamingChannel } from "./channel.js";
import type { IncomingMessage } from "./types.js";
import type { ImageContent } from "@earendil-works/pi-ai";
import { DedupeStore } from "./dedupe-store.js";
import { ChannelRunLog, generateRunId } from "./run-log.js";
import { stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { channelsLogger as logger, runWithLogContext } from "../logger.js";
import { telemetry } from "../telemetry/local-telemetry.js";
import { getFileRevisionAsync, readJsonAsync, updateJsonLockedAsync } from "../storage/file-store.js";
import { getOpenStateDb, openStateDb, type StateDb } from "../storage/state-db.js";

const NEW_SESSION_COMMANDS = new Set(["/new", "新建对话", "新建会话"]);
const MAX_TEXT_LENGTH = 20_000;

/** Callback type for streaming prompt execution. */
type StreamEventCallback = (event: ChannelStreamEvent) => void;

export interface PersonalChannelDispatcherOptions {
	channelRegistry: ChannelRegistry;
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
	recordSessionChannel: (channel: string, explicitSessionId?: string) => void;
	/** Fire-and-forget: auto-generate a topic for a session if it lacks one. */
	maybeAutoGenerateTopic?: (sessionId: string) => void;
	/** Called after a new session is created for a channel chat. */
	onSessionCreated?: (sessionId: string, channel: string) => void | Promise<void>;
	/** Unified StateDb root `<dataDir>`; optional for isolated channel-dir unit tests. */
	dataDir?: string;
	channelsDataDir: string;
	sessionDir: string;
}

/** Persisted mapping from channel chatId to sessionId (filename). */
type ChatSessionMap = Record<string, string>;

async function sessionFileExistsAsync(filePath: string): Promise<boolean> {
	try {
		await stat(filePath);
		return true;
	} catch {
		return false;
	}
}

export class PersonalChannelDispatcher {
	private dedupeStore: DedupeStore;
	private runLog: ChannelRunLog;
	private opts: PersonalChannelDispatcherOptions;
	/** Lazy fallback map used only when `dataDir` / `node:sqlite` is unavailable. */
	private fallbackChatSessionMap: ChatSessionMap | null = null;
	private chatSessionMapPath: string;
	/** Coalesce concurrent first-time session creations for the same chatKey. */
	private pendingSessionCreates = new Map<string, Promise<string>>();
	private cleanupTimer: ReturnType<typeof setInterval> | null = null;

	constructor(opts: PersonalChannelDispatcherOptions) {
		this.opts = opts;
		this.dedupeStore = new DedupeStore(`${opts.channelsDataDir}/dedupe.jsonl`);
		this.runLog = new ChannelRunLog(`${opts.channelsDataDir}/runs.jsonl`);
		this.chatSessionMapPath = join(opts.channelsDataDir, "chat-sessions.json");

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
				await this.opts.onSessionCreated?.(newSessionId, msg.channel);
				this.opts.recordSessionChannel(msg.channel, newSessionId);
				// Bind this chatId to the new session
				if (chatKey) {
					await this.setChatSessionAsync(chatKey, newSessionId);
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

		const runId = generateRunId();
		const startedAt = new Date();
		const boundSessionId = await this.peekBoundSessionIdAsync(chatKey);

		return runWithLogContext({ runId, ...(boundSessionId ? { sessionId: boundSessionId } : {}) }, () => telemetry.startSpan(
			{ name: "channel.turn", attributes: { channel: msg.channel, runId } },
			async () => {
		try {
			// Resolve or allocate a dedicated session inside the error-logged turn
			// boundary so missing chatIds get an ephemeral session and session
			// creation failures fail cleanly instead of crashing on a removed global
			// single-instance runtime.
			const targetSessionPath = await this.ensureTargetSessionPath(chatKey, msg.channel);
			const sessionId = basename(targetSessionPath);
			let output: string;

			// Use streaming path if channel supports it and streaming function is available
			if (
				isStreamingChannel(channel) &&
				this.opts.runPromptStreamingInSession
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
				output = await this.opts.runPromptInSession(targetSessionPath, prompt, images.length > 0 ? images : undefined);
				await this.safeReply(channel, msg, output);
			}

			// Attribute the channel tag and topic generation to the session that
			// actually ran this turn.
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

	private async resolveDb(): Promise<StateDb | null> {
		if (!this.opts.dataDir) return null;
		return getOpenStateDb(this.opts.dataDir) ?? await openStateDb(this.opts.dataDir);
	}

	private async loadFallbackMapAsync(): Promise<ChatSessionMap> {
		if (this.fallbackChatSessionMap === null) {
			this.fallbackChatSessionMap = await readJsonAsync<ChatSessionMap>(this.chatSessionMapPath, {});
		}
		return this.fallbackChatSessionMap;
	}

	private async getBoundSessionIdAsync(chatKey: string | null): Promise<string | null> {
		if (!chatKey) return null;
		const db = await this.resolveDb();
		if (db) {
			return db.sessionExtras.getChatSession(chatKey);
		}
		const map = await this.loadFallbackMapAsync();
		return map[chatKey] ?? null;
	}

	/**
	 * Resolve the session file path for the given chatKey.
	 * Returns null if no binding exists or the file is gone.
	 */
	private async resolveSessionPathAsync(chatKey: string | null): Promise<string | null> {
		if (!chatKey) return null;
		const targetSessionId = await this.getBoundSessionIdAsync(chatKey);
		if (!targetSessionId) return null;
		const sessionPath = resolve(join(this.opts.sessionDir, targetSessionId));
		if (!(await sessionFileExistsAsync(sessionPath))) {
			// Session was deleted — remove stale mapping
			await this.deleteChatSessionAsync(chatKey);
			return null;
		}
		return sessionPath;
	}

	private async peekBoundSessionIdAsync(chatKey: string | null): Promise<string | undefined> {
		return (await this.getBoundSessionIdAsync(chatKey)) ?? undefined;
	}

	private async ensureTargetSessionPath(chatKey: string | null, channel: string): Promise<string> {
		const existingPath = await this.resolveSessionPathAsync(chatKey);
		if (existingPath) return existingPath;
		if (chatKey) {
			const newSessionId = await this.getOrCreateChatSession(chatKey, channel);
			// Build path directly — don't use resolveSessionPathAsync which checks
			// file existence (PI SDK creates session files lazily).
			return resolve(join(this.opts.sessionDir, newSessionId));
		}
		const tempSessionId = await this.opts.createNewSession();
		await this.opts.onSessionCreated?.(tempSessionId, channel);
		this.opts.recordSessionChannel(channel, tempSessionId);
		logger.info({ channel, tempSessionId }, "dispatcher created ephemeral session for message without chatId");
		return resolve(join(this.opts.sessionDir, tempSessionId));
	}

	private getOrCreateChatSession(chatKey: string, channel: string): Promise<string> {
		const existing = this.pendingSessionCreates.get(chatKey);
		if (existing) return existing;
		const createPromise = (async () => {
			const newSessionId = await this.opts.createNewSession();
			await this.opts.onSessionCreated?.(newSessionId, channel);
			await this.setChatSessionAsync(chatKey, newSessionId);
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

	private async setChatSessionAsync(chatKey: string, sessionId: string): Promise<void> {
		const db = await this.resolveDb();
		if (db) {
			db.sessionExtras.setChatSession(chatKey, sessionId);
			return;
		}
		const persisted = await updateJsonLockedAsync<ChatSessionMap>(
			this.chatSessionMapPath,
			{},
			(disk) => ({ ...disk, [chatKey]: sessionId }),
			{ compact: true },
		);
		this.fallbackChatSessionMap = persisted;
	}

	private async deleteChatSessionAsync(chatKey: string): Promise<void> {
		const db = await this.resolveDb();
		if (db) {
			db.sessionExtras.deleteChatSession(chatKey);
			return;
		}
		if ((await getFileRevisionAsync(this.chatSessionMapPath)) === "missing" && !(this.fallbackChatSessionMap && chatKey in this.fallbackChatSessionMap)) {
			return;
		}
		const persisted = await updateJsonLockedAsync<ChatSessionMap>(
			this.chatSessionMapPath,
			{},
			(disk) => {
				if (!(chatKey in disk)) return disk;
				const updated = { ...disk };
				delete updated[chatKey];
				return updated;
			},
			{ compact: true },
		);
		this.fallbackChatSessionMap = persisted;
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
