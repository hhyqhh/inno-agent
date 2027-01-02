import { basename, join } from "node:path";
import type { PersistedQuestion } from "../agent/question-bridge.js";
import { logger } from "../logger.js";
import type { SessionContextUsage } from "../shared/context-usage.js";
import {
	mergeChannels,
	TOPIC_UPGRADE_MESSAGE_THRESHOLD,
	type SessionChannel,
	type SessionChannelMetadata,
	type SessionMessageSummary,
	type SessionQuestionMetadata,
	type SessionSummary,
	type SessionTopicMetadata,
} from "../shared/session-model.js";
import { parseSessionFileAsync } from "../shared/session-parser.js";
import {
	getFileRevision,
	getFileRevisionAsync,
	hasPendingJsonWrite,
	readJson,
	readJsonAsync,
	scheduleJsonUpdate,
	updateJsonLockedAsync,
} from "../storage/file-store.js";
import {
	getOpenStateDb,
	getOrOpenStateDbSync,
	openStateDb,
	type StateDb,
} from "../storage/state-db.js";
import { resolveContainedPathAsync } from "../utils/path-safety.js";
import { stripUploadedImagesPrefix } from "./upload-prefix.js";

export interface SessionMetadataStoreDeps {
	dataDir: string;
	getActiveSessionFile: () => string | null | undefined;
	resolveSessionFile: (sessionDir: string, id: string) => string | null;
	completePromptOnce: (prompt: string, maxTokens?: number, timeoutMs?: number, thinking?: "lowest" | "default") => Promise<string>;
}

function cleanGeneratedTopic(raw: string): string {
	return raw
		.replace(/^["'`“”‘’]+|["'`“”‘’]+$/g, "")
		.replace(/^标题[:：]\s*/i, "")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 32);
}

/** Strip machine-injected prefixes (e.g. the image-upload hint prepended to
 *  user prompts) so titles reflect the user's actual words. */
function stripInjectedPrefix(content: string): string {
	return stripUploadedImagesPrefix(content);
}

function fallbackTopicFromMessages(messages: SessionMessageSummary[], summary: SessionSummary): string {
	const source = stripInjectedPrefix(messages.find((message) => message.role === "user")?.content || "") || summary.preview || summary.name;
	const cleaned = source.replace(/\s+/g, " ").trim();
	return cleaned ? (cleaned.length > 28 ? `${cleaned.slice(0, 28)}...` : cleaned) : "New conversation";
}

/** Build the dialogue excerpt for topic generation: first 2 + last 4 usable
 *  messages, consecutive duplicates dropped, machine prefixes stripped, ~2400 chars. */
function buildTopicExcerpt(messages: SessionMessageSummary[]): string {
	const usable = messages
		.map((message) => ({
			role: message.role,
			content: stripInjectedPrefix(message.content).replace(/\s+/g, " ").trim(),
		}))
		.filter((message) => message.content)
		.filter((message, index, all) => index === 0 || message.content !== all[index - 1].content);
	const picked = usable.length <= 6 ? usable : [...usable.slice(0, 2), ...usable.slice(-4)];
	return picked
		.map((message) => `${message.role === "user" ? "用户" : "助手"}: ${message.content}`)
		.join("\n")
		.slice(0, 2400);
}

function normalizeQuestionMetadata(
	stored: Record<string, SessionQuestionMetadata[string] | PersistedQuestion>,
): SessionQuestionMetadata {
	return Object.fromEntries(Object.entries(stored).map(([id, question]) => [
		id, "questionId" in question ? { pending: question } : question,
	]));
}

const VALID_CONTEXT_BREAKDOWN_IDS = new Set(["system", "tools", "messages", "mcp", "skills"]);

function parseOptionalNonNegNumber(value: unknown): number | null {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function parseOptionalNullableNonNeg(value: unknown): number | null | undefined {
	if (value === null) return null;
	const parsed = parseOptionalNonNegNumber(value);
	return parsed === null ? undefined : parsed;
}

function parsePersistedCacheMetrics(value: unknown): SessionContextUsage["cache"] | undefined {
	if (!value || typeof value !== "object") return undefined;
	const raw = value as Record<string, unknown>;
	const hitPercent = parseOptionalNullableNonNeg(raw.hitPercent);
	const latestHitPercent = parseOptionalNullableNonNeg(raw.latestHitPercent);
	const readTokens = parseOptionalNonNegNumber(raw.readTokens);
	const writeTokens = parseOptionalNonNegNumber(raw.writeTokens);
	const inputTokens = parseOptionalNonNegNumber(raw.inputTokens);
	const outputTokens = parseOptionalNonNegNumber(raw.outputTokens);
	const turns = parseOptionalNonNegNumber(raw.turns);
	if (
		hitPercent === undefined || latestHitPercent === undefined
		|| readTokens === null || writeTokens === null
		|| inputTokens === null || outputTokens === null
		|| turns === null
	) {
		return undefined;
	}
	return { hitPercent, latestHitPercent, readTokens, writeTokens, inputTokens, outputTokens, turns };
}

function parsePersistedSpeedMetrics(value: unknown): SessionContextUsage["speed"] | undefined {
	if (!value || typeof value !== "object") return undefined;
	const raw = value as Record<string, unknown>;
	const latestTokensPerSec = parseOptionalNullableNonNeg(raw.latestTokensPerSec);
	const avgTokensPerSec = parseOptionalNullableNonNeg(raw.avgTokensPerSec);
	const latestTtftMs = parseOptionalNullableNonNeg(raw.latestTtftMs);
	const avgTtftMs = parseOptionalNullableNonNeg(raw.avgTtftMs);
	const samples = parseOptionalNonNegNumber(raw.samples);
	if (
		latestTokensPerSec === undefined || avgTokensPerSec === undefined
		|| latestTtftMs === undefined || avgTtftMs === undefined
		|| samples === null
	) {
		return undefined;
	}
	return { latestTokensPerSec, avgTokensPerSec, latestTtftMs, avgTtftMs, samples };
}

function parsePersistedContextUsage(raw: string, expectedSessionId: string): SessionContextUsage | null {
	try {
		const parsed = JSON.parse(raw) as Partial<SessionContextUsage> | null;
		if (!parsed || typeof parsed !== "object") return null;
		if (parsed.sessionId !== expectedSessionId) return null;
		if (parsed.status !== "ready" && parsed.status !== "pending") return null;
		if (parsed.source !== "sdk" && parsed.source !== "estimated") return null;
		if (!Array.isArray(parsed.breakdown)) return null;
		const contextWindow = parsed.contextWindow;
		if (typeof contextWindow !== "number" || !Number.isFinite(contextWindow) || contextWindow <= 0) return null;
		if (parsed.status === "ready") {
			if (
				typeof parsed.tokens !== "number" || !Number.isFinite(parsed.tokens) || parsed.tokens < 0
				|| typeof parsed.percent !== "number" || !Number.isFinite(parsed.percent)
			) {
				return null;
			}
		} else if (parsed.tokens !== null || parsed.percent !== null) {
			return null;
		}
		const breakdown: SessionContextUsage["breakdown"] = [];
		for (const part of parsed.breakdown) {
			if (
				!part || typeof part !== "object"
				|| !VALID_CONTEXT_BREAKDOWN_IDS.has(part.id)
				|| typeof part.tokens !== "number" || !Number.isFinite(part.tokens) || part.tokens < 0
				|| typeof part.percent !== "number" || !Number.isFinite(part.percent)
			) {
				return null;
			}
			breakdown.push({ id: part.id, tokens: part.tokens, percent: part.percent });
		}
		const cache = parsePersistedCacheMetrics(parsed.cache);
		const speed = parsePersistedSpeedMetrics(parsed.speed);
		return {
			sessionId: expectedSessionId,
			status: parsed.status,
			source: parsed.source,
			...(parsed.postCompaction === true ? { postCompaction: true } : {}),
			tokens: parsed.status === "ready" ? parsed.tokens! : null,
			contextWindow,
			percent: parsed.status === "ready" ? parsed.percent! : null,
			breakdown,
			...(cache ? { cache } : {}),
			...(speed ? { speed } : {}),
		};
	} catch {
		return null;
	}
}

/**
 * Single owner for all session sidecar metadata under `<dataDir>/state.db`
 * (with transparent fallback to legacy `<dataDir>/sessions/*.json` when
 * `node:sqlite` is unavailable):
 * - topics (`session_topics` / legacy `meta.json`)
 * - channels (`session_channels` / legacy `channels.json`)
 * - questions (`session_questions` / legacy `questions.json`)
 * - archives (`session_archives` / legacy `archives.json`)
 */
export function createSessionMetadataStore(deps: SessionMetadataStoreDeps) {
	const { dataDir, getActiveSessionFile, resolveSessionFile, completePromptOnce } = deps;
	const warnStateDb = (message: string, err?: unknown) => logger.warn({ err }, message);

	function resolveDbForReadSync(): StateDb | null {
		return getOpenStateDb(dataDir) ?? getOrOpenStateDbSync(dataDir, { createIfMissing: false, onWarn: warnStateDb });
	}

	function resolveDbForWriteSync(): StateDb | null {
		return getOpenStateDb(dataDir) ?? getOrOpenStateDbSync(dataDir, { createIfMissing: true, onWarn: warnStateDb });
	}

	async function resolveDbForWriteAsync(): Promise<StateDb | null> {
		return getOpenStateDb(dataDir) ?? await openStateDb(dataDir, { onWarn: warnStateDb });
	}

	// --- Topic metadata (session_topics / legacy meta.json) ---
	let topicMetadataCache: SessionTopicMetadata | null = null;
	let topicMetadataRevision = "";

	function sessionTopicMetadataPath(): string {
		return join(dataDir, "sessions", "meta.json");
	}

	function readSessionTopicMetadata(): SessionTopicMetadata {
		const db = resolveDbForReadSync();
		if (db) return db.getAllSessionTopics();
		const path = sessionTopicMetadataPath();
		const diskRev = getFileRevision(path);
		if (topicMetadataCache === null || (!hasPendingJsonWrite(path) && diskRev !== topicMetadataRevision)) {
			topicMetadataCache = readJson<SessionTopicMetadata>(path, {});
			topicMetadataRevision = diskRev;
		}
		return topicMetadataCache;
	}

	async function readSessionTopicMetadataAsync(): Promise<SessionTopicMetadata> {
		const db = resolveDbForReadSync();
		if (db) return db.getAllSessionTopics();
		const path = sessionTopicMetadataPath();
		const diskRev = await getFileRevisionAsync(path);
		if (topicMetadataCache !== null && (hasPendingJsonWrite(path) || diskRev === topicMetadataRevision)) {
			return topicMetadataCache;
		}
		const loaded = await readJsonAsync<SessionTopicMetadata>(path, {});
		if (!hasPendingJsonWrite(path)) {
			topicMetadataCache = loaded;
			topicMetadataRevision = diskRev;
		}
		return topicMetadataCache ?? loaded;
	}

	function writeSessionTopic(id: string, topic: string, generated = false, extra?: { upgraded?: boolean }): void {
		const entry = { topic, generated, updatedAt: new Date().toISOString(), ...(extra?.upgraded ? { upgraded: true } : {}) };
		const db = resolveDbForWriteSync();
		if (db) {
			db.upsertSessionTopic(id, entry);
			return;
		}
		const path = sessionTopicMetadataPath();
		const metadata = { ...readSessionTopicMetadata(), [id]: entry };
		topicMetadataCache = metadata;
		// Merge onto latest on-disk meta.json before persisting so concurrent
		// server instances cannot overwrite each other's session topics.
		void scheduleJsonUpdate<SessionTopicMetadata>(
			path,
			{},
			(disk) => ({ ...disk, [id]: entry }),
			(merged) => {
				topicMetadataCache = merged;
				topicMetadataRevision = getFileRevision(path);
			},
		);
	}

	function deleteSessionTopic(id: string): void {
		const db = resolveDbForReadSync();
		if (db) {
			db.deleteSessionTopic(id);
			return;
		}
		const path = sessionTopicMetadataPath();
		const metadata = readSessionTopicMetadata();
		if (id in metadata) {
			const next = { ...metadata };
			delete next[id];
			topicMetadataCache = next;
		}
		void scheduleJsonUpdate<SessionTopicMetadata>(
			path,
			{},
			(disk) => {
				if (!(id in disk)) return disk;
				const next = { ...disk };
				delete next[id];
				return next;
			},
			(merged) => {
				topicMetadataCache = merged;
				topicMetadataRevision = getFileRevision(path);
			},
		);
	}

	// --- Pending question persistence (session_questions / legacy questions.json) ---
	let questionMetadataCache: SessionQuestionMetadata | null = null;
	let questionMetadataRevision = "";
	let questionMetadataWrites: Promise<void> = Promise.resolve();

	async function sessionQuestionMetadataPath(): Promise<string> {
		const path = await resolveContainedPathAsync(dataDir, "sessions/questions.json");
		if (!path) throw new Error("Invalid session questionnaire metadata path");
		return path;
	}

	async function loadSessionQuestionMetadata(): Promise<SessionQuestionMetadata> {
		const db = resolveDbForReadSync();
		if (db) {
			return normalizeQuestionMetadata(
				db.getAllSessionQuestions() as Record<string, SessionQuestionMetadata[string] | PersistedQuestion>,
			);
		}
		const path = await sessionQuestionMetadataPath();
		const diskRev = await getFileRevisionAsync(path);
		if (questionMetadataCache !== null && diskRev === questionMetadataRevision) {
			return questionMetadataCache;
		}
		const stored = await readJsonAsync<Record<string, SessionQuestionMetadata[string] | PersistedQuestion>>(path, {});
		const normalized = normalizeQuestionMetadata(stored);
		questionMetadataCache = normalized;
		questionMetadataRevision = diskRev;
		return normalized;
	}

	function readSessionQuestionMetadata(): Promise<SessionQuestionMetadata> {
		return questionMetadataWrites.then(loadSessionQuestionMetadata);
	}

	/** HTTP handlers and the live bridge share this serialized writer so a
	 *  cancellation cannot overwrite a concurrently parked question. */
	function updateSessionQuestionMetadata(
		update: (metadata: SessionQuestionMetadata) => SessionQuestionMetadata,
	): Promise<void> {
		const write = questionMetadataWrites.then(async () => {
			const db = await resolveDbForWriteAsync();
			if (db) {
				db.updateSessionQuestionsInTransaction<SessionQuestionMetadata>((current) =>
					update(normalizeQuestionMetadata(current)),
				);
				return;
			}
			const path = await sessionQuestionMetadataPath();
			const saved = await updateJsonLockedAsync<Record<string, SessionQuestionMetadata[string] | PersistedQuestion>>(
				path,
				{},
				(disk) => {
					const current = normalizeQuestionMetadata(disk);
					return update(current);
				},
			);
			questionMetadataCache = normalizeQuestionMetadata(saved);
			questionMetadataRevision = await getFileRevisionAsync(path);
		});
		questionMetadataWrites = write.catch(() => {});
		return write;
	}

	// --- Channel metadata (session_channels / legacy channels.json) ---
	let channelMetadataCache: SessionChannelMetadata | null = null;
	let channelMetadataRevision = "";

	function sessionChannelMetadataPath(): string {
		return join(dataDir, "sessions", "channels.json");
	}

	function readSessionChannelMetadata(): SessionChannelMetadata {
		const db = resolveDbForReadSync();
		if (db) return db.getAllSessionChannels() as SessionChannelMetadata;
		const path = sessionChannelMetadataPath();
		const diskRev = getFileRevision(path);
		if (channelMetadataCache === null || (!hasPendingJsonWrite(path) && diskRev !== channelMetadataRevision)) {
			channelMetadataCache = readJson<SessionChannelMetadata>(path, {});
			channelMetadataRevision = diskRev;
		}
		return channelMetadataCache;
	}

	function readSessionChannel(id: string): SessionChannelMetadata[string] | undefined {
		if (!id) return undefined;
		const db = resolveDbForReadSync();
		if (db) return (db.getSessionChannel(id) as SessionChannelMetadata[string] | null) ?? undefined;
		return readSessionChannelMetadata()[id];
	}

	async function readSessionChannelMetadataAsync(): Promise<SessionChannelMetadata> {
		const db = resolveDbForReadSync();
		if (db) return db.getAllSessionChannels() as SessionChannelMetadata;
		const path = sessionChannelMetadataPath();
		const diskRev = await getFileRevisionAsync(path);
		if (channelMetadataCache !== null && (hasPendingJsonWrite(path) || diskRev === channelMetadataRevision)) {
			return channelMetadataCache;
		}
		const loaded = await readJsonAsync<SessionChannelMetadata>(path, {});
		if (!hasPendingJsonWrite(path)) {
			channelMetadataCache = loaded;
			channelMetadataRevision = diskRev;
		}
		return channelMetadataCache ?? loaded;
	}

	function deleteSessionChannel(id: string): void {
		const db = resolveDbForReadSync();
		if (db) {
			db.deleteSessionChannel(id);
			return;
		}
		const path = sessionChannelMetadataPath();
		const metadata = readSessionChannelMetadata();
		if (id in metadata) {
			const next = { ...metadata };
			delete next[id];
			channelMetadataCache = next;
		}
		void scheduleJsonUpdate<SessionChannelMetadata>(
			path,
			{},
			(disk) => {
				if (!(id in disk)) return disk;
				const next = { ...disk };
				delete next[id];
				return next;
			},
			(merged) => {
				channelMetadataCache = merged;
				channelMetadataRevision = getFileRevision(path);
			},
		);
	}

	function recordCurrentSessionChannel(
		channel: SessionChannel,
		explicitSessionId?: string,
		options?: { setOriginIfEmpty?: boolean },
	): void {
		const id = explicitSessionId || (() => {
			const sessionFile = getActiveSessionFile();
			return sessionFile ? basename(sessionFile) : "";
		})();
		if (!id) return;
		const updatedAt = new Date().toISOString();
		const mergeEntry = (prev: SessionChannelMetadata[string] | undefined) => ({
			channels: mergeChannels(prev?.channels ?? [], [channel]),
			// origin is the immutable birthplace of the session: set once and never
			// overwritten. Interaction tagging omits setOriginIfEmpty.
			origin: prev?.origin ?? (options?.setOriginIfEmpty ? channel : undefined),
			updatedAt,
		});
		const db = resolveDbForWriteSync();
		if (db) {
			db.runInWriteTransaction(() => {
				const prev = db.getSessionChannel(id) as SessionChannelMetadata[string] | null;
				db.upsertSessionChannel(id, mergeEntry(prev ?? undefined));
			});
			return;
		}
		const path = sessionChannelMetadataPath();
		const metadata = { ...readSessionChannelMetadata() };
		metadata[id] = mergeEntry(metadata[id]);
		channelMetadataCache = metadata;
		void scheduleJsonUpdate<SessionChannelMetadata>(
			path,
			{},
			(disk) => ({ ...disk, [id]: mergeEntry(disk[id]) }),
			(merged) => {
				channelMetadataCache = merged;
				channelMetadataRevision = getFileRevision(path);
			},
		);
	}

	/**
	 * A manual "run now" job always happens in a conversation created for it, so
	 * the session's birthplace IS the scheduler. Override the "web" origin that
	 * POST /api/sessions stamped at creation time so the sidebar can badge it.
	 */
	function recordJobRunSession(sessionId: string): void {
		if (!sessionId) return;
		const updatedAt = new Date().toISOString();
		const mergeEntry = (prev: SessionChannelMetadata[string] | undefined) => ({
			channels: mergeChannels(prev?.channels ?? [], ["scheduler"]),
			origin: "scheduler" as SessionChannel,
			updatedAt,
		});
		const db = resolveDbForWriteSync();
		if (db) {
			db.runInWriteTransaction(() => {
				const prev = db.getSessionChannel(sessionId) as SessionChannelMetadata[string] | null;
				db.upsertSessionChannel(sessionId, mergeEntry(prev ?? undefined));
			});
			return;
		}
		const path = sessionChannelMetadataPath();
		const metadata = { ...readSessionChannelMetadata() };
		metadata[sessionId] = mergeEntry(metadata[sessionId]);
		channelMetadataCache = metadata;
		void scheduleJsonUpdate<SessionChannelMetadata>(
			path,
			{},
			(disk) => ({ ...disk, [sessionId]: mergeEntry(disk[sessionId]) }),
			(merged) => {
				channelMetadataCache = merged;
				channelMetadataRevision = getFileRevision(path);
			},
		);
	}

	// --- Archive metadata (session_archives / legacy archives.json) ---
	let archiveMetadataCache: Record<string, boolean> | null = null;
	let archiveMetadataRevision = "";

	function sessionArchiveMetadataPath(): string {
		return join(dataDir, "sessions", "archives.json");
	}

	async function readSessionArchiveMetadataAsync(): Promise<Record<string, boolean>> {
		const db = resolveDbForReadSync();
		if (db) return db.getAllSessionArchives();
		const path = sessionArchiveMetadataPath();
		const diskRev = await getFileRevisionAsync(path);
		if (archiveMetadataCache !== null && (hasPendingJsonWrite(path) || diskRev === archiveMetadataRevision)) {
			return archiveMetadataCache;
		}
		const loaded = await readJsonAsync<Record<string, boolean>>(path, {});
		if (!hasPendingJsonWrite(path)) {
			archiveMetadataCache = loaded;
			archiveMetadataRevision = diskRev;
		}
		return archiveMetadataCache ?? loaded;
	}

	async function setSessionArchivedAsync(id: string, archived: boolean): Promise<void> {
		if (!id) return;
		const db = archived ? await resolveDbForWriteAsync() : resolveDbForReadSync();
		if (db) {
			db.setSessionArchived(id, archived);
			return;
		}
		const path = sessionArchiveMetadataPath();
		const current = await readSessionArchiveMetadataAsync();
		if (!archived && !(id in current)) return;
		const next = { ...current };
		if (archived) {
			next[id] = true;
		} else {
			delete next[id];
		}
		archiveMetadataCache = next;
		void scheduleJsonUpdate<Record<string, boolean>>(
			path,
			{},
			(disk) => {
				if (archived) return { ...disk, [id]: true };
				if (!(id in disk)) return disk;
				const updated = { ...disk };
				delete updated[id];
				return updated;
			},
			(merged) => {
				archiveMetadataCache = merged;
				void getFileRevisionAsync(path).then((rev) => {
					archiveMetadataRevision = rev;
				});
			},
		);
	}

	async function deleteSessionArchiveAsync(id: string): Promise<void> {
		await setSessionArchivedAsync(id, false);
	}

	// --- Context usage snapshot persistence (session_context_usage in state.db) ---
	function readSessionContextUsage(id: string, expectedModelKey?: string): SessionContextUsage | null {
		if (!id) return null;
		const db = resolveDbForReadSync();
		if (!db) return null;
		const row = db.getSessionContextUsage(id);
		if (!row) return null;
		// When the active model changed after the snapshot was taken, force a live
		// recomputation so percentages use the new model's context window.
		if (expectedModelKey && row.modelKey && row.modelKey !== expectedModelKey) return null;
		return parsePersistedContextUsage(row.payloadJson, id);
	}

	function writeSessionContextUsage(usage: SessionContextUsage, modelKey?: string): void {
		if (!usage.sessionId || (usage.status !== "ready" && usage.status !== "pending")) return;
		const db = resolveDbForWriteSync();
		if (!db) return;
		try {
			db.upsertSessionContextUsage(usage.sessionId, JSON.stringify(usage), modelKey ?? null);
		} catch (err) {
			logger.warn({ err, sessionId: usage.sessionId }, "failed to persist session context usage");
		}
	}

	function deleteSessionContextUsage(id: string): void {
		if (!id) return;
		const db = resolveDbForReadSync();
		if (!db) return;
		try {
			db.deleteSessionContextUsage(id);
		} catch (err) {
			logger.warn({ err, sessionId: id }, "failed to delete session context usage");
		}
	}

	// --- Topic generation ---
	async function generateSessionTopic(summary: SessionSummary, messages: SessionMessageSummary[]): Promise<string> {
		const excerpt = buildTopicExcerpt(messages);
		if (!excerpt) return fallbackTopicFromMessages(messages, summary);

		const prompt = `请用一句简短的中文短语概括下面学习对话中用户的学习目标或任务。
要求：
- 只输出标题本身，不要解释
- 8 到 16 个中文字符
- 聚焦用户想学的内容或要做的任务，忽略寒暄、客套话和系统提示
- 不要使用引号、句号或冒号

示例一：
对话：
用户: 你好
助手: 你好！今天想学点什么？
用户: 我一直搞不清贝叶斯定理，能举个生活中的例子讲讲吗
标题：贝叶斯定理入门

示例二：
对话：
用户: 帮我把这份教案改成 45 分钟公开课的版本
助手: 好的，我先看看教案的结构……
标题：教案改编公开课版

对话：
${excerpt}
标题：`;

		try {
			// A title is throwaway metadata: run at lowest thinking level so a
			// reasoning model cannot spend the budget on a thinking block.
			const generated = cleanGeneratedTopic(await completePromptOnce(prompt, 1024, 20_000, "lowest"));
			return generated || fallbackTopicFromMessages(messages, summary);
		} catch {
			return fallbackTopicFromMessages(messages, summary);
		}
	}

	const pendingAutoTopics = new Set<string>();

	function maybeAutoGenerateTopic(sessionId: string): void {
		if (!sessionId || pendingAutoTopics.has(sessionId)) return;
		const existing = readSessionTopicMetadata()[sessionId];
		if (existing && (!existing.generated || existing.upgraded)) return;

		const sessionPath = resolveSessionFile(join(dataDir, "sessions"), sessionId);
		if (!sessionPath) return;

		pendingAutoTopics.add(sessionId);
		void (async () => {
			try {
				const parsed = await parseSessionFileAsync(dataDir, sessionPath);
				if (!parsed || parsed.messages.length < 2) return;
				if (existing && parsed.messages.length < TOPIC_UPGRADE_MESSAGE_THRESHOLD) return;
				const topic = await generateSessionTopic(parsed.summary, parsed.messages);
				writeSessionTopic(sessionId, topic, true, existing ? { upgraded: true } : undefined);
				logger.info(`[auto-topic] ${sessionId} → ${topic}${existing ? " (upgraded)" : ""}`);
			} catch (err) {
				logger.warn({ err }, `auto-topic generation failed for ${sessionId}`);
			} finally {
				pendingAutoTopics.delete(sessionId);
			}
		})();
	}

	return {
		sessionTopicMetadataPath,
		readSessionTopicMetadata,
		readSessionTopicMetadataAsync,
		writeSessionTopic,
		deleteSessionTopic,
		readSessionQuestionMetadata,
		updateSessionQuestionMetadata,
		sessionChannelMetadataPath,
		readSessionChannel,
		readSessionChannelMetadata,
		readSessionChannelMetadataAsync,
		deleteSessionChannel,
		recordCurrentSessionChannel,
		recordJobRunSession,
		readSessionArchiveMetadataAsync,
		setSessionArchivedAsync,
		deleteSessionArchiveAsync,
		readSessionContextUsage,
		writeSessionContextUsage,
		deleteSessionContextUsage,
		generateSessionTopic,
		maybeAutoGenerateTopic,
	};
}
