import { stat } from "node:fs/promises";
import { basename } from "node:path";
import { readTextAsync } from "../storage/file-store.js";
import { loadSessionAgentCommandsAsync, mergeSessionAgentCommands } from "./agent-command-store.js";
import { selectActiveSessionEntries, type ModelSwitchNotice, type SessionChannel, type SessionMessageSummary, type SessionSummary, type TurnModelConfig } from "./session-model.js";

export interface ParsedSession {
	summary: SessionSummary;
	messages: SessionMessageSummary[];
}

export interface CachedSessionSummary {
	revision: string;
	summary: SessionSummary;
	messageCount: number;
}

const SESSION_SUMMARY_CACHE_MAX = 2000;
const sessionSummaryCache = new Map<string, CachedSessionSummary>();

const PARSED_SESSION_CACHE_MAX = 8;
const PARSED_SESSION_CACHE_MAX_BYTES = 24 * 1024 * 1024;
const parsedSessionCache = new Map<string, { revision: string; bytes: number; parsed: ParsedSession }>();
let parsedSessionCacheBytes = 0;

function evictParsedSessionEntry(filePath: string): void {
	const existing = parsedSessionCache.get(filePath);
	if (!existing) return;
	parsedSessionCache.delete(filePath);
	parsedSessionCacheBytes = Math.max(0, parsedSessionCacheBytes - existing.bytes);
}

function cacheParsedSession(filePath: string, revision: string, bytes: number, parsed: ParsedSession): void {
	if (!filePath || revision === "missing" || bytes > PARSED_SESSION_CACHE_MAX_BYTES) return;
	evictParsedSessionEntry(filePath);
	while (
		parsedSessionCache.size >= PARSED_SESSION_CACHE_MAX
		|| (parsedSessionCache.size > 0 && parsedSessionCacheBytes + bytes > PARSED_SESSION_CACHE_MAX_BYTES)
	) {
		const oldestKey = parsedSessionCache.keys().next().value;
		if (oldestKey === undefined) break;
		evictParsedSessionEntry(oldestKey);
	}
	parsedSessionCache.set(filePath, { revision, bytes, parsed });
	parsedSessionCacheBytes += bytes;
}

export async function sessionRevisionAsync(filePath: string): Promise<string> {
	try {
		const info = await stat(filePath);
		return `${info.size}:${info.mtimeMs}`;
	} catch {
		return "missing";
	}
}

export function invalidateSessionSummaryCache(filePath?: string): void {
	if (filePath) {
		sessionSummaryCache.delete(filePath);
		evictParsedSessionEntry(filePath);
	} else {
		sessionSummaryCache.clear();
		parsedSessionCache.clear();
		parsedSessionCacheBytes = 0;
	}
}

function cacheSessionSummary(filePath: string, revision: string, parsed: ParsedSession): CachedSessionSummary {
	const entry: CachedSessionSummary = {
		revision,
		summary: parsed.summary,
		messageCount: parsed.messages.length,
	};
	if (!filePath || revision === "missing") return entry;
	if (sessionSummaryCache.size >= SESSION_SUMMARY_CACHE_MAX && !sessionSummaryCache.has(filePath)) {
		const oldestKey = sessionSummaryCache.keys().next().value;
		if (oldestKey !== undefined) sessionSummaryCache.delete(oldestKey);
	}
	sessionSummaryCache.set(filePath, entry);
	return entry;
}

/**
 * Lightweight mtime+size keyed summary cache for session listing and baseline
 * counts. Deliberately omits `messages` (which can hold base64 image data URLs)
 * so memory stays bounded.
 */
export async function parseSessionSummaryCachedAsync(
	dataDir: string,
	filePath: string,
): Promise<CachedSessionSummary | null> {
	let info: Awaited<ReturnType<typeof stat>>;
	try {
		info = await stat(filePath);
	} catch {
		sessionSummaryCache.delete(filePath);
		return null;
	}
	const revision = `${info.size}:${info.mtimeMs}`;
	const cached = sessionSummaryCache.get(filePath);
	if (cached && cached.revision === revision) {
		return cached;
	}
	try {
		const raw = await readTextAsync(filePath);
		await loadSessionAgentCommandsAsync(dataDir);
		const parsed = parseSessionContent(
			filePath,
			raw,
			info.mtime.toISOString(),
			(messages) => mergeSessionAgentCommands(dataDir, basename(filePath), messages),
		);
		if (!parsed) return null;
		return cacheSessionSummary(filePath, revision, parsed);
	} catch {
		return null;
	}
}

/** Use the same presentation parser for HTTP search, session endpoints, and skill traces. */
export async function parseSessionFileAsync(dataDir: string, filePath: string): Promise<ParsedSession | null> {
	try {
		const info = await stat(filePath);
		const revision = `${info.size}:${info.mtimeMs}`;
		const cached = parsedSessionCache.get(filePath);
		if (cached && cached.revision === revision) {
			parsedSessionCache.delete(filePath);
			parsedSessionCache.set(filePath, cached);
			await loadSessionAgentCommandsAsync(dataDir);
			return {
				summary: { ...cached.parsed.summary },
				messages: mergeSessionAgentCommands(dataDir, basename(filePath), cached.parsed.messages),
			};
		}
		const raw = await readTextAsync(filePath);
		await loadSessionAgentCommandsAsync(dataDir);
		const baseParsed = parseSessionContent(filePath, raw, info.mtime.toISOString(), (messages) => messages);
		if (!baseParsed) return null;
		cacheParsedSession(filePath, revision, info.size, baseParsed);
		const merged: ParsedSession = {
			summary: baseParsed.summary,
			messages: mergeSessionAgentCommands(dataDir, basename(filePath), baseParsed.messages),
		};
		cacheSessionSummary(filePath, revision, merged);
		return merged;
	} catch {
		evictParsedSessionEntry(filePath);
		return null;
	}
}

function textFromContent(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((part) => {
			if (!part || typeof part !== "object") return "";
			const record = part as Record<string, unknown>;
			return record.type === "text" && typeof record.text === "string" ? record.text : "";
		})
		.filter(Boolean)
		.join("\n")
		.trim();
}

function imagesFromContent(content: unknown): Array<{ previewUrl: string; mimeType: string }> {
	if (!Array.isArray(content)) return [];
	const result: Array<{ previewUrl: string; mimeType: string }> = [];
	for (const part of content) {
		if (!part || typeof part !== "object") continue;
		const record = part as Record<string, unknown>;
		if (
			record.type === "image" &&
			typeof record.data === "string" &&
			typeof record.mimeType === "string"
		) {
			result.push({
				previewUrl: `data:${record.mimeType};base64,${record.data}`,
				mimeType: record.mimeType,
			});
		}
	}
	return result;
}

function diffTurnModelSwitch(
	from: TurnModelConfig | null,
	to: TurnModelConfig | undefined,
): ModelSwitchNotice | undefined {
	if (!from || !to) return undefined;
	const modelChanged = Boolean(
		from.modelId
		&& to.modelId
		&& (from.provider !== to.provider || from.modelId !== to.modelId),
	);
	const thinkingChanged = Boolean(
		from.thinkingLevel
		&& to.thinkingLevel
		&& from.thinkingLevel !== to.thinkingLevel,
	);
	if (!modelChanged && !thinkingChanged) return undefined;
	return {
		...(from.provider ? { fromProvider: from.provider } : {}),
		...(from.modelId ? { fromModelId: from.modelId } : {}),
		...(from.thinkingLevel ? { fromThinkingLevel: from.thinkingLevel } : {}),
		...(to.provider ? { toProvider: to.provider } : {}),
		...(to.modelId ? { toModelId: to.modelId } : {}),
		...(to.thinkingLevel ? { toThinkingLevel: to.thinkingLevel } : {}),
	};
}

export function parseSessionContent(filePath: string, raw: string, fallbackTime: string, restoreCommands: (messages: SessionMessageSummary[]) => SessionMessageSummary[]): ParsedSession | null {
	try {
		const lines = raw.split("\n").filter((line) => line.trim().length > 0);
		const entries = selectActiveSessionEntries(lines.map((line) => JSON.parse(line) as Record<string, unknown>));
		const messages: SessionMessageSummary[] = [];
		const channels = new Set<SessionChannel>();
		let createdAt = "";
		let lastMessageAt = "";
		let currentProvider: string | undefined;
		let currentModelId: string | undefined;
		let currentThinkingLevel: string | undefined;
		let prevUserModelConfig: TurnModelConfig | null = null;
		let lastUserModelConfig: TurnModelConfig | null = null;
		let lastUserMessage: SessionMessageSummary | null = null;

		let pendingAssistant: SessionMessageSummary | null = null;
		const finalizeAssistant = () => {
			if (pendingAssistant) {
				messages.push(pendingAssistant);
				pendingAssistant = null;
			}
		};
		const ensureAssistant = (timestamp: number, entryId?: string): SessionMessageSummary => {
			if (!pendingAssistant) {
				pendingAssistant = { role: "assistant", content: "", timestamp, entryId };
			} else if (entryId) {
				pendingAssistant.entryId = entryId;
			}
			return pendingAssistant;
		};

		for (const entry of entries) {
			const timestamp = typeof entry.timestamp === "string" ? entry.timestamp : "";
			if (!createdAt && timestamp) createdAt = timestamp;
			if (entry.type === "model_change") {
				if (typeof entry.provider === "string" && entry.provider) currentProvider = entry.provider;
				if (typeof entry.modelId === "string" && entry.modelId) currentModelId = entry.modelId;
				continue;
			}
			if (entry.type === "thinking_level_change") {
				if (typeof entry.thinkingLevel === "string" && entry.thinkingLevel) currentThinkingLevel = entry.thinkingLevel;
				continue;
			}
			let entryChannel: SessionChannel | undefined;
			const msgObj = entry.type === "message" && entry.message && typeof entry.message === "object"
				? entry.message as Record<string, unknown>
				: undefined;
			const channelField = typeof msgObj?.channel === "string" ? (msgObj.channel as string) : "";
			const sourceField = typeof msgObj?.source === "string" ? (msgObj.source as string) : "";
			const apiField = typeof msgObj?.api === "string" ? (msgObj.api as string) : "";
			const modelField = typeof msgObj?.model === "string" ? (msgObj.model as string) : "";
			if (channelField === "feishu") {
				channels.add("feishu");
				entryChannel = "feishu";
			}
			if (channelField === "wechat" || channelField === "wecom") {
				channels.add("wechat");
				entryChannel = entryChannel ?? "wechat";
			}
			if (channelField === "qq") {
				channels.add("qq");
				entryChannel = entryChannel ?? "qq";
			}
			if (sourceField === "web" || channelField === "web") {
				channels.add("web");
				entryChannel = entryChannel ?? "web";
			}
			const rawMsgText = msgObj ? textFromContent(msgObj.content) : "";
			const isBtwNotification = apiField === "inno-background" && (modelField === "btw" || rawMsgText.startsWith("📌 旁注问答"));
			if ((apiField === "inno-background" && modelField !== "compaction" && !isBtwNotification) || (modelField === "scheduler" && !isBtwNotification)) {
				channels.add("scheduler");
				entryChannel = entryChannel ?? "scheduler";
			}
			const notificationKind = isBtwNotification
				? "btw"
				: apiField === "inno-background"
					? (modelField === "compaction" ? "compaction" : modelField === "scheduler" ? "scheduler" : undefined)
					: undefined;

			if (!msgObj) continue;
			if (timestamp) lastMessageAt = timestamp;
			const message = msgObj;
			const role = message.role;
			const ts = timestamp ? Date.parse(timestamp) : Date.now();

			if (role === "user") {
				finalizeAssistant();
				const content = textFromContent(message.content);
				if (!content) continue;
				const images = imagesFromContent(message.content);
				const turnConfig: TurnModelConfig | undefined = (currentProvider || currentModelId || currentThinkingLevel)
					? {
						...(currentProvider ? { provider: currentProvider } : {}),
						...(currentModelId ? { modelId: currentModelId } : {}),
						...(currentThinkingLevel ? { thinkingLevel: currentThinkingLevel } : {}),
					}
					: undefined;
				prevUserModelConfig = lastUserModelConfig;
				const modelSwitch = diffTurnModelSwitch(prevUserModelConfig, turnConfig);
				const msg: SessionMessageSummary = {
					role: "user",
					content,
					timestamp: ts,
					channel: entryChannel,
					entryId: typeof entry.id === "string" ? entry.id : undefined,
					parentEntryId: typeof entry.parentId === "string" ? entry.parentId : null,
					...(turnConfig ? { modelConfig: turnConfig } : {}),
					...(modelSwitch ? { modelSwitch } : {}),
				};
				if (images.length > 0) msg.images = images;
				messages.push(msg);
				lastUserMessage = msg;
				if (turnConfig) lastUserModelConfig = { ...turnConfig };
				continue;
			}

			if (role === "assistant") {
				// Reconcile the active model against real assistant responses so a
				// stale/missing `model_change` entry never pins subsequent user turns
				// to an old model and triggers repeated switch dividers.
				if (apiField !== "inno-background") {
					const msgProvider = typeof msgObj.provider === "string" && msgObj.provider ? msgObj.provider : undefined;
					const msgModel = modelField || undefined;
					const msgThinkingLevel = typeof msgObj.thinkingLevel === "string" && msgObj.thinkingLevel ? msgObj.thinkingLevel : undefined;
					if (msgModel) {
						currentProvider = msgProvider ?? currentProvider;
						currentModelId = msgModel;
						if (msgThinkingLevel) currentThinkingLevel = msgThinkingLevel;
						const prevConfig = lastUserMessage?.modelConfig;
						const needsReconcile = lastUserMessage && (
							prevConfig?.modelId !== msgModel
							|| (msgProvider !== undefined && prevConfig?.provider !== msgProvider)
							|| (msgThinkingLevel !== undefined && prevConfig?.thinkingLevel !== msgThinkingLevel)
						);
						if (lastUserMessage && needsReconcile) {
							const reconciled: TurnModelConfig = {
								...(prevConfig ?? {}),
								...(msgProvider ? { provider: msgProvider } : {}),
								modelId: msgModel,
								...(msgThinkingLevel ? { thinkingLevel: msgThinkingLevel } : {}),
							};
							lastUserMessage.modelConfig = reconciled;
							lastUserModelConfig = { ...reconciled };
							const nextSwitch = diffTurnModelSwitch(prevUserModelConfig, reconciled);
							if (nextSwitch) lastUserMessage.modelSwitch = nextSwitch;
							else delete lastUserMessage.modelSwitch;
						}
					}
				}
				// Standalone background notifications (btw, compaction, scheduler) must
				// never merge into an unfinished preceding assistant message.
				if (notificationKind) finalizeAssistant();
				const pending = ensureAssistant(ts, typeof entry.id === "string" ? entry.id : undefined);
				if (entryChannel && !pending.channel) pending.channel = entryChannel;
				if (notificationKind && !pending.notificationKind) pending.notificationKind = notificationKind;
				const content = message.content;
				if (Array.isArray(content)) {
					for (const part of content) {
						if (!part || typeof part !== "object") continue;
						const block = part as Record<string, unknown>;
						if (block.type === "text" && typeof block.text === "string") {
							pending.content = pending.content
								? `${pending.content}\n${block.text}`
								: block.text;
						} else if (block.type === "thinking" && typeof block.thinking === "string") {
							pending.thinking = pending.thinking
								? `${pending.thinking}\n${block.thinking}`
								: block.thinking;
						} else if (block.type === "toolCall") {
							const toolCallId = typeof block.id === "string" ? block.id : "";
							const toolName = typeof block.name === "string" ? block.name : "tool";
							const args = block.arguments;
							pending.tools = pending.tools ?? [];
							pending.tools.push({
								toolCallId,
								toolName,
								args,
								contentOffset: pending.content.length,
							});
						}
					}
				} else if (typeof content === "string" && content) {
					pending.content = pending.content ? `${pending.content}\n${content}` : content;
				}
				pending.timestamp = ts;
				if (typeof message.stopReason === "string") pending.stopReason = message.stopReason;
				if (notificationKind || (typeof message.stopReason === "string" && message.stopReason !== "toolUse")) {
					finalizeAssistant();
				}
				continue;
			}

			if (role === "toolResult") {
				const pending = ensureAssistant(ts);
				const toolCallId = typeof message.toolCallId === "string" ? message.toolCallId : "";
				const toolName = typeof message.toolName === "string" ? message.toolName : "tool";
				const result = (toolName === "ask_user_question" || toolName === "todo" || toolName === "render_openui") && message.details !== undefined
					? message.details
					: textFromContent(message.content) || message.content;
				const isError = Boolean(message.isError);
				pending.tools = pending.tools ?? [];
				const existing = pending.tools.find((t) => t.toolCallId === toolCallId);
				if (existing) {
					existing.result = result;
					existing.isError = isError;
				} else {
					pending.tools.push({ toolCallId, toolName, args: undefined, result, isError });
				}
				continue;
			}
		}
		finalizeAssistant();

		// Keep empty assistant turns that ended with stopReason "aborted" or "error"
		// (e.g. user clicked Stop immediately before any thinking/text arrived) so
		// turn-persistence checks, trace sidecar recording, and session reloads
		// preserve the "用户主动暂停" indicator.
		const filtered = messages.filter((m) =>
			m.role === "user"
				? !!m.content
				: Boolean(m.content || m.thinking || (m.tools && m.tools.length > 0) || m.stopReason === "aborted" || m.stopReason === "error"),
		);

		const displayMessages = restoreCommands(filtered);
		const firstUser = displayMessages.find((message) => message.role === "user");
		const latestUser = displayMessages.slice().reverse().find((message) => message.role === "user");
		const firstPrompt = firstUser?.content.trim() ?? "";
		const preview = latestUser?.content.trim() ?? firstPrompt;
		const name = firstPrompt ? (firstPrompt.length > 48 ? `${firstPrompt.slice(0, 45)}...` : firstPrompt) : basename(filePath);
		return {
			summary: {
				id: basename(filePath),
				name,
				createdAt: createdAt || fallbackTime,
				updatedAt: lastMessageAt || createdAt || fallbackTime,
				messageCount: filtered.length,
				preview,
				channels: channels.size > 0 ? Array.from(channels) : [],
			},
			messages: displayMessages,
		};
	} catch {
		return null;
	}
}
