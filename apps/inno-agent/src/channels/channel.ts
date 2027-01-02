import { dirname, join } from "node:path";
import type { ChannelName, IncomingMessage, PushTarget } from "./types.js";
import { readJson, scheduleJsonUpdate } from "../storage/file-store.js";

/** Authorization callback for explicit outbound `chatId` overrides outside the channel allowlist. */
export type OutboundTargetAuthorizer = (details: {
	toolName: "send_file_to_channel" | "create_scheduled_job";
	channel: ChannelName;
	chatId: string;
}) => Promise<{ allowed: boolean; reason?: string }>;

const MAX_AUTHORIZED_TARGETS_PER_CHANNEL = 256;

/** Thrown when a channel cannot send files (e.g. WeChat iLink). */
export class FileSendNotSupportedError extends Error {
	constructor(channelName: string) {
		super(`渠道「${channelName}」暂不支持发送文件。`);
		this.name = "FileSendNotSupportedError";
	}
}

type ChannelNotificationTone = "accent" | "success" | "warning" | "danger";

export interface ChannelNotificationCard {
	tone: ChannelNotificationTone;
	title: string;
	body: string;
	footerLeft?: string;
	footerRight?: string;
}

export interface ChatChannel {
	readonly name: string;
	verify(req: { headers: Record<string, string>; body: unknown }): Promise<boolean>;
	parse(body: unknown): Promise<IncomingMessage | null>;
	reply(message: IncomingMessage, text: string): Promise<void>;
	push(target: PushTarget, text: string): Promise<void>;
	/**
	 * Send a structured notification card when supported (e.g. Feishu interactive
	 * card), falling back to plain text on channels without rich card support.
	 */
	pushNotification?(target: PushTarget, card: ChannelNotificationCard, fallbackText: string): Promise<void>;
	/**
	 * Send a local file to a push target. Optional: channels that do not support
	 * file delivery throw {@link FileSendNotSupportedError}.
	 */
	sendFile?(target: PushTarget, filePath: string, fileName?: string): Promise<void>;
}

/**
 * A streaming event forwarded from the agent loop to the channel during streaming reply.
 */
export interface ChannelStreamEvent {
	type: "text_delta" | "thinking_delta" | "tool_start" | "tool_end" | "error" | "done";
	delta?: string;
	toolCallId?: string;
	toolName?: string;
	isError?: boolean;
	summary?: string;
	message?: string;
}

/**
 * Channels that support progressive/streaming card updates implement this interface.
 * The dispatcher uses it to send real-time updates instead of waiting for the full response.
 */
export interface StreamingReplyChannel extends ChatChannel {
	readonly supportsStreamingReply: boolean;
	/**
	 * Begin a streaming reply. Sends an initial placeholder card and returns
	 * a handle that accepts streaming events and a finalize method.
	 */
	beginStreamingReply(message: IncomingMessage): Promise<StreamingReplyHandle>;
}

export interface StreamingReplyHandle {
	/** Forward a streaming event to update the card. */
	onEvent(event: ChannelStreamEvent): void;
	/** Finalize the card after all events are done. Must be called. */
	finalize(): Promise<void>;
}

export function isStreamingChannel(ch: ChatChannel): ch is StreamingReplyChannel {
	return "supportsStreamingReply" in ch && (ch as StreamingReplyChannel).supportsStreamingReply;
}

export type MessageHandler = (msg: IncomingMessage) => Promise<void> | void;

export interface RealtimeChatChannel extends ChatChannel {
	onMessage(handler: MessageHandler): void;
	start(): Promise<void> | void;
	stop?(): Promise<void>;
}

export class ChannelRegistry {
	private _channels = new Map<string, ChatChannel>();
	private _defaultTargets = new Map<string, PushTarget>();
	private _authorizedTargets = new Map<string, Set<string>>();
	private authorizedTargetsPath?: string;

	constructor(private defaultTargetsPath?: string) {
		if (!defaultTargetsPath) return;
		this.authorizedTargetsPath = join(dirname(defaultTargetsPath), "authorized-targets.json");
		const targets = readJson<PushTarget[]>(defaultTargetsPath, []);
		for (const target of targets) {
			this._defaultTargets.set(target.channel, target);
			this.addAuthorizedInMemory(target);
		}
		const authorized = readJson<PushTarget[]>(this.authorizedTargetsPath, []);
		for (const target of authorized) {
			if (target?.channel && target?.chatId) this.addAuthorizedInMemory(target);
		}
	}

	private addAuthorizedInMemory(target: PushTarget): boolean {
		let bucket = this._authorizedTargets.get(target.channel);
		if (!bucket) {
			bucket = new Set<string>();
			this._authorizedTargets.set(target.channel, bucket);
		}
		if (bucket.has(target.chatId)) return false;
		if (bucket.size >= MAX_AUTHORIZED_TARGETS_PER_CHANNEL) {
			const oldest = bucket.values().next().value;
			if (oldest !== undefined) bucket.delete(oldest);
		}
		bucket.add(target.chatId);
		return true;
	}

	register(channel: ChatChannel): void {
		this._channels.set(channel.name, channel);
	}

	unregister(name: string): boolean {
		return this._channels.delete(name);
	}

	get(name: string): ChatChannel | undefined {
		return this._channels.get(name);
	}

	all(): ChatChannel[] {
		return [...this._channels.values()];
	}

	/** Persist a verified inbound chatId in the outbound target allowlist. */
	recordAuthorizedTarget(target: PushTarget): void {
		const added = this.addAuthorizedInMemory(target);
		if (added && this.authorizedTargetsPath) {
			void scheduleJsonUpdate<PushTarget[]>(this.authorizedTargetsPath, [], (disk) => {
				const list = Array.isArray(disk) ? disk.filter((entry) => !(entry.channel === target.channel && entry.chatId === target.chatId)) : [];
				list.push(target);
				// Bound per-channel persisted history to match in-memory cap.
				const sameChannel = list.filter((entry) => entry.channel === target.channel);
				if (sameChannel.length > MAX_AUTHORIZED_TARGETS_PER_CHANNEL) {
					const dropCount = sameChannel.length - MAX_AUTHORIZED_TARGETS_PER_CHANNEL;
					const dropSet = new Set(sameChannel.slice(0, dropCount).map((entry) => entry.chatId));
					return list.filter((entry) => entry.channel !== target.channel || !dropSet.has(entry.chatId));
				}
				return list;
			});
		}
	}

	isAuthorizedTarget(channelName: string, chatId: string): boolean {
		const trimmed = chatId.trim();
		if (!trimmed) return false;
		if (this._defaultTargets.get(channelName)?.chatId === trimmed) return true;
		return this._authorizedTargets.get(channelName)?.has(trimmed) === true;
	}

	setDefaultTarget(target: PushTarget): void {
		this._defaultTargets.set(target.channel, target);
		this.recordAuthorizedTarget(target);
		if (this.defaultTargetsPath) {
			void scheduleJsonUpdate<PushTarget[]>(this.defaultTargetsPath, [], (disk) => {
				const filtered = Array.isArray(disk) ? disk.filter((entry) => entry.channel !== target.channel) : [];
				filtered.push(target);
				return filtered;
			});
		}
	}

	getDefaultTarget(channelName: string): PushTarget | undefined {
		return this._defaultTargets.get(channelName);
	}
}
