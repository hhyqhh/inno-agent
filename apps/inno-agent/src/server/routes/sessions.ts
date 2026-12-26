import type { IncomingMessage as HttpReq, ServerResponse } from "node:http";
import { readdir, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { buildContextUsage, unavailableContextUsage } from "../../agent/context-usage.js";
import { getAgentExecutor } from "../../agent/executor.js";
import {
	createEmptySessionFile,
	detachActiveSession,
	getActivePromptToken,
	getCurrentSessionId,
	getSession,
	SessionEditError,
	switchSessionFile,
} from "../../agent/pi-runner.js";
import { streamRegistry } from "../../chat/stream-registry.js";
import type { RemoteContentSource } from "../../content-source/index.js";
import { logger } from "../../logger.js";
import {
	PRESET_UNAVAILABLE_CODE,
	PresetUnavailableError,
	ensurePresetAvailable,
	instantiatePreset,
} from "../../presets/preset-store.js";
import type { RuntimePaths } from "../../runtime.js";
import type { SessionContextUsage } from "../../shared/context-usage.js";
import {
	buildPathRewrites,
	deriveCaseId,
	exportShowcaseCase,
	isValidShowcaseCaseId,
	readSessionCwd,
	upsertShowcaseIndex,
	type CaseSpec,
} from "../../showcase/case-exporter.js";
import { readJsonAsync, scheduleJsonUpdate } from "../../storage/file-store.js";
import { getOpenStateDb, getOrOpenStateDbSync, openStateDb } from "../../storage/state-db.js";
import {
	invalidateSessionSummaryCache,
	type CachedSessionSummary,
} from "../../shared/session-parser.js";
import { TEMP_WORKSPACE_ID, type WorkspaceRegistry } from "../../workspace/workspace-registry.js";
import {
	clearSessionAttachmentsAsync,
	mergeSessionAttachmentsAsync,
} from "../attachments-store.js";
import { clearSessionAgentCommands } from "../../shared/agent-command-store.js";
import { clearSessionTracesAsync, mergeSessionTracesAsync } from "../trace-store.js";
import { clearSessionBtwAsync } from "../btw-store.js";
import { contentDispositionAttachment } from "../../utils/file-helpers.js";
import { clearWorkspaceActivity } from "../workspace-activity-store.js";
import { HttpError, json, matchRoute, parseValidatedBody, readBody } from "../http-helpers.js";
import { BranchBeforeMessageSchema, UpdateSessionTopicSchema } from "../route-schemas.js";
import {
	mergeChannels,
	mergeCancelledSessionQuestions,
	TOPIC_UPGRADE_MESSAGE_THRESHOLD,
	withoutPendingSessionQuestion,
	type SessionChannel,
	type SessionChannelMetadata,
	type SessionMessageSummary,
	type SessionQuestionMetadata,
	type SessionSummary,
	type SessionTopicMetadata,
	type UpdateSessionQuestionMetadata,
} from "../../shared/session-model.js";

/**
 * Server-owned dependencies the sessions routes touch. Most of these are
 * session-metadata helpers that still live in server.ts because the chat
 * domain (not yet extracted) uses them too; they are injected rather than
 * imported so the route bodies stay verbatim.
 */
export interface SessionsRouteContext {
	workspaceRegistry: WorkspaceRegistry;
	dataDir: string;
	paths: RuntimePaths;
	getContentSource: () => RemoteContentSource;
	getCachedPresetAvailability?: (presetId: string) => boolean | null;
	parseSessionFile: (filePath: string) => { summary: SessionSummary; messages: SessionMessageSummary[] } | null;
	parseSessionFileAsync?: (filePath: string) => Promise<{ summary: SessionSummary; messages: SessionMessageSummary[] } | null>;
	parseSessionSummaryAsync?: (filePath: string) => Promise<CachedSessionSummary | null>;
	sessionRevision: (filePath: string) => string;
	sessionRevisionAsync?: (filePath: string) => Promise<string>;
	readSessionChannelMetadata: () => SessionChannelMetadata;
	readSessionChannelMetadataAsync?: () => Promise<SessionChannelMetadata>;
	sessionChannelMetadataPath: () => string;
	deleteSessionChannel?: (id: string) => void;
	readSessionTopicMetadata: () => SessionTopicMetadata;
	readSessionTopicMetadataAsync?: () => Promise<SessionTopicMetadata>;
	sessionTopicMetadataPath: () => string;
	writeSessionTopic: (id: string, topic: string, generated?: boolean, extra?: { upgraded?: boolean }) => void;
	deleteSessionTopic?: (id: string) => void;
	readSessionQuestionMetadata: () => Promise<SessionQuestionMetadata>;
	updateSessionQuestionMetadata: UpdateSessionQuestionMetadata;
	readSessionArchiveMetadataAsync?: () => Promise<Record<string, boolean>>;
	setSessionArchivedAsync?: (id: string, archived: boolean) => Promise<void>;
	deleteSessionArchiveAsync?: (id: string) => Promise<void>;
	deleteSessionOperations?: (id: string) => void;
	readSessionContextUsage?: (id: string, expectedModelKey?: string) => SessionContextUsage | null;
	deleteSessionContextUsage?: (id: string) => void;
	getCurrentModelKey?: () => string | undefined;
	recordCurrentSessionChannel: (channel: SessionChannel, explicitSessionId?: string, options?: { setOriginIfEmpty?: boolean }) => void;
	generateSessionTopic: (summary: SessionSummary, messages: SessionMessageSummary[]) => Promise<string>;
	sessionFileFromId: (sessionDir: string, id: string) => string | null;
	releaseQueueFromQuestionBlockedTurn: (sessionId: string) => void;
	runQueueOpWithTimeout: <T>(
		req: HttpReq,
		res: ServerResponse,
		op: (signal: AbortSignal) => Promise<T>,
		timeoutMs?: number,
	) => Promise<T | null>;
}

// ---------------------------------------------------------------------------
// Helpers moved verbatim from server.ts (P2 route split). The two that closed
// over server module state take it as an explicit first parameter instead.
// ---------------------------------------------------------------------------

function sessionArchiveMetadataPath(dataDir: string): string {
	return join(dataDir, "sessions", "archives.json");
}

async function readSessionArchiveMetadataFallbackAsync(dataDir: string): Promise<Record<string, boolean>> {
	const db = getOpenStateDb(dataDir) ?? getOrOpenStateDbSync(dataDir, { createIfMissing: false });
	if (db) return db.getAllSessionArchives();
	return readJsonAsync<Record<string, boolean>>(sessionArchiveMetadataPath(dataDir), {});
}

async function setSessionArchivedFallbackAsync(dataDir: string, id: string, archived: boolean): Promise<void> {
	const db = archived
		? (getOpenStateDb(dataDir) ?? await openStateDb(dataDir))
		: (getOpenStateDb(dataDir) ?? getOrOpenStateDbSync(dataDir, { createIfMissing: false }));
	if (db) {
		db.setSessionArchived(id, archived);
		return;
	}
	const path = sessionArchiveMetadataPath(dataDir);
	const current = await readJsonAsync<Record<string, boolean>>(path, {});
	if (!archived && !(id in current)) return;
	void scheduleJsonUpdate<Record<string, boolean>>(
		path,
		{},
		(disk) => {
			if (archived) return { ...disk, [id]: true };
			if (!(id in disk)) return disk;
			const next = { ...disk };
			delete next[id];
			return next;
		},
	);
}

async function fileExistsAsync(filePath: string): Promise<boolean> {
	try {
		await stat(filePath);
		return true;
	} catch {
		return false;
	}
}

async function mapWithLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
	const results = new Array<R>(items.length);
	let cursor = 0;
	const workerCount = Math.min(limit, items.length);
	await Promise.all(Array.from({ length: workerCount }, async () => {
		while (cursor < items.length) {
			const idx = cursor++;
			results[idx] = await fn(items[idx]!);
		}
	}));
	return results;
}

/** Format an ISO date string for display; returns "—" on invalid input. */
function safeFormatDate(iso: string): string {
	const t = Date.parse(iso);
	if (Number.isNaN(t)) return "—";
	return new Date(t).toISOString().replace("T", " ").replace(/\.\d+Z$/, "Z");
}

/** Pretty JSON.stringify with a fallback for non-serializable values. */
function safeStringify(value: unknown): string {
	try {
		return JSON.stringify(value, null, 2) ?? String(value);
	} catch {
		return String(value);
	}
}

/**
 * Serialize a parsed session (summary + merged messages) into a review-friendly
 * Markdown document. User turns become `## 🧑 用户`, assistant turns become
 * `## 🤖 助手`; thinking traces and tool calls are folded into `<details>` so
 * the linear reading flow stays clean while the full trace remains available.
 *
 * Images are inlined as data URLs so the exported file is self-contained.
 */
function sessionToMarkdown(
	summary: SessionSummary,
	messages: SessionMessageSummary[],
): string {
	const lines: string[] = [];
	const title = summary.name?.trim() || "未命名对话";
	lines.push(`# ${title}`, "");
	const createdAt = safeFormatDate(summary.createdAt);
	const updatedAt = safeFormatDate(summary.updatedAt);
	const channels = summary.channels.length > 0 ? summary.channels.join("、") : "—";
	lines.push(
		`> 共 ${messages.length} 条消息 · 渠道：${channels}`,
		`> 创建：${createdAt} · 更新：${updatedAt}`,
		`> 导出：${new Date().toISOString()}`,
		"",
		"---",
		"",
	);
	for (const msg of messages) {
		const time = safeFormatDate(new Date(msg.timestamp).toISOString());
		if (msg.role === "user") {
			lines.push(`## 🧑 用户`, "");
			lines.push(`*${time}*`, "");
		} else {
			lines.push(`## 🤖 助手`, "");
			lines.push(`*${time}*`, "");
		}
		if (msg.content.trim()) {
			lines.push(msg.content.trim(), "");
		}
		if (msg.images && msg.images.length > 0) {
			for (const img of msg.images) {
				if (img.previewUrl) {
					lines.push(`![image](${img.previewUrl})`, "");
				}
			}
		}
		if (msg.thinking && msg.thinking.trim()) {
			lines.push(
				"<details><summary>💭 思考过程</summary>",
				"",
				msg.thinking.trim(),
				"",
				"</details>",
				"",
			);
		}
		if (msg.tools && msg.tools.length > 0) {
			for (const tool of msg.tools) {
				const tag = tool.isError ? "❌" : "🔧";
				lines.push(
					`<details><summary>${tag} 工具调用：${tool.toolName}</summary>`,
					"",
					"**参数：**",
					"",
					"```json",
					safeStringify(tool.args),
					"```",
					"",
				);
				if (tool.result !== undefined) {
					lines.push("**结果：**", "", "```json", safeStringify(tool.result), "```", "");
				}
				lines.push("</details>", "");
			}
		}
	}
	return lines.join("\n");
}

/** Derive a session's origin, with backfill for legacy sessions lacking one. */
function deriveOrigin(meta: { channels: SessionChannel[]; origin?: SessionChannel } | undefined): SessionChannel {
	if (meta?.origin) return meta.origin;
	// Legacy backfill: prefer the first non-web channel the session touched
	// (channel-native sessions), otherwise treat it as web.
	const nonWeb = (meta?.channels ?? []).find((c) => c !== "web");
	return nonWeb ?? "web";
}

function fallbackChannelFromWorkspace(boundWorkspaceId?: string): SessionChannel {
	if (!boundWorkspaceId || boundWorkspaceId === "channel-cli") return "cli";
	if (boundWorkspaceId === "channel-feishu") return "feishu";
	if (boundWorkspaceId === "channel-wechat") return "wechat";
	if (boundWorkspaceId === "channel-qq") return "qq";
	// Terminal CLI sessions never touch workspaceRegistry.bindSession(), so any
	// session explicitly bound to a non-CLI workspace (user/preset/tmp) did not
	// originate from CLI; fall back to "web" when channels.json lacks an entry.
	return "web";
}

function boundWorkspaceIdFor(workspaceRegistry: WorkspaceRegistry, sessionId: string): string | undefined {
	return workspaceRegistry.isSessionBound(sessionId)
		? workspaceRegistry.getSessionWorkspaceId(sessionId)
		: undefined;
}

/** Exported for tests — pure merge of a listing summary with recorded channel metadata. */
export function withRecordedChannels(
	summary: SessionSummary,
	metadata: SessionChannelMetadata,
	boundWorkspaceId?: string,
): SessionSummary {
	const meta = metadata[summary.id];
	const explicit = meta?.channels ?? [];
	if (explicit.length > 0) {
		// channels.json is the source of truth — merge with content-detected channels
		// but exclude the empty-array fallback from parseSessionFile.
		const contentChannels = summary.channels; // may be [] if nothing detected from JSONL
		return { ...summary, channels: mergeChannels(contentChannels, explicit), origin: deriveOrigin(meta) };
	}
	// No explicit metadata — use content-detected channels, or infer from explicit
	// workspace binding before falling back to "cli" for unbound legacy sessions.
	const channels = summary.channels.length > 0 ? summary.channels : [fallbackChannelFromWorkspace(boundWorkspaceId)];
	return {
		...summary,
		channels,
		origin: deriveOrigin({ channels }),
	};
}

/** Exported for tests — pure merge of a listing summary with recorded topic metadata. */
export function withRecordedTopic(summary: SessionSummary, metadata: SessionTopicMetadata): SessionSummary {
	const recorded = metadata[summary.id];
	const topic = recorded?.topic?.trim();
	if (!topic) return { ...summary, hasTopic: false, topicPendingUpgrade: false };
	// A generated preview is only provisional once the conversation has enough
	// messages for the richer upgrade pass. Legacy generated topics without the
	// upgraded marker remain final until a later turn reaches that threshold.
	const topicPendingUpgrade = recorded.generated === true
		&& recorded.upgraded !== true
		&& summary.messageCount >= TOPIC_UPGRADE_MESSAGE_THRESHOLD;
	return { ...summary, name: topic, hasTopic: true, topicPendingUpgrade };
}

/**
 * CLI-origin sessions are created by the terminal agent, which never touches
 * the workspace registry, so they stay unbound and fall back to tmp. Lazily
 * bind them to the dedicated CLI workspace so they group under "CLI 区".
 */
function bindCliSessionWorkspace(workspaceRegistry: WorkspaceRegistry, summary: SessionSummary): SessionSummary {
	if (summary.origin !== "cli") return summary;
	try {
		if (!workspaceRegistry.isSessionBound(summary.id)) {
			const ws = workspaceRegistry.ensureChannelWorkspace("cli");
			workspaceRegistry.bindSession(summary.id, ws.id);
		}
	} catch {
		// best-effort — never fail the listing on a binding hiccup
	}
	return summary;
}

/**
 * /api/sessions* route domain (list/detail/create/delete, export.md,
 * showcase-export, topic, activate, archive). Returns true when the request
 * was handled. Extracted verbatim from server.ts during the P2 route split —
 * behavior unchanged.
 */
export async function handleSessionsRoutes(
	req: HttpReq,
	res: ServerResponse,
	method: string,
	url: string,
	ctx: SessionsRouteContext,
): Promise<boolean> {
	const {
		workspaceRegistry,
		dataDir,
		paths,
		getContentSource,
		getCachedPresetAvailability,
		parseSessionFile,
		parseSessionFileAsync: parseSessionFileAsyncOverride,
		parseSessionSummaryAsync,
		sessionRevision,
		sessionRevisionAsync: sessionRevisionAsyncOverride,
		readSessionChannelMetadata,
		readSessionChannelMetadataAsync,
		sessionChannelMetadataPath,
		deleteSessionChannel,
		readSessionTopicMetadata,
		readSessionTopicMetadataAsync,
		sessionTopicMetadataPath,
		writeSessionTopic,
		deleteSessionTopic,
		readSessionQuestionMetadata,
		updateSessionQuestionMetadata,
		readSessionArchiveMetadataAsync: readSessionArchiveMetadataOverride,
		setSessionArchivedAsync: setSessionArchivedOverride,
		deleteSessionArchiveAsync: deleteSessionArchiveOverride,
		deleteSessionOperations,
		readSessionContextUsage,
		deleteSessionContextUsage,
		getCurrentModelKey,
		recordCurrentSessionChannel,
		generateSessionTopic,
		sessionFileFromId,
		releaseQueueFromQuestionBlockedTurn,
		runQueueOpWithTimeout,
	} = ctx;

	const resolveParsedSession = (filePath: string) =>
		parseSessionFileAsyncOverride ? parseSessionFileAsyncOverride(filePath) : Promise.resolve(parseSessionFile(filePath));
	const resolveSessionRevision = (filePath: string) =>
		sessionRevisionAsyncOverride ? sessionRevisionAsyncOverride(filePath) : Promise.resolve(sessionRevision(filePath));
	const resolveChannelMetadata = () =>
		readSessionChannelMetadataAsync ? readSessionChannelMetadataAsync() : Promise.resolve(readSessionChannelMetadata());
	const resolveTopicMetadata = () =>
		readSessionTopicMetadataAsync ? readSessionTopicMetadataAsync() : Promise.resolve(readSessionTopicMetadata());
	const resolveArchiveMetadata = () =>
		readSessionArchiveMetadataOverride ? readSessionArchiveMetadataOverride() : readSessionArchiveMetadataFallbackAsync(dataDir);
	const setArchived = (id: string, archived: boolean) =>
		setSessionArchivedOverride ? setSessionArchivedOverride(id, archived) : setSessionArchivedFallbackAsync(dataDir, id, archived);
	const deleteArchived = (id: string) =>
		deleteSessionArchiveOverride ? deleteSessionArchiveOverride(id) : setSessionArchivedFallbackAsync(dataDir, id, false);

	// Read-only: never switch the singleton runtime to inspect a different session.
	const contextMatch = matchRoute("GET", method, url, "/api/sessions/:id/context-usage");
	if (contextMatch) {
		const id = contextMatch.id;
		res.setHeader("Cache-Control", "no-store");
		const sessionPath = sessionFileFromId(join(dataDir, "sessions"), id);
		if (!sessionPath || !(await fileExistsAsync(sessionPath))) {
			json(res, 404, { error: "Session not found" });
			return true;
		}
		const executor = getAgentExecutor();
		if (executor.mode === "worker-pool") {
			// 1. Hot path: in-memory worker-pool cache (already model-key checked).
			const cached = executor.getSessionContextUsage?.(id);
			if (cached) {
				json(res, 200, cached);
				return true;
			}
			// 2. Durable snapshot in state.db: survives restarts without waking a worker.
			const currentModelKey = getCurrentModelKey?.();
			const persisted = readSessionContextUsage?.(id, currentModelKey);
			if (persisted) {
				executor.seedSessionContextUsage?.(id, persisted, currentModelKey);
				json(res, 200, persisted);
				return true;
			}
			// 3. On-demand fallback for legacy sessions, post-model-switch, or post-branch:
			//    uses only an immediately available worker and persists the computed snapshot.
			if (executor.inspectSessionContextUsage) {
				const controller = new AbortController();
				const onResClose = () => {
					if (!res.writableEnded) controller.abort();
				};
				if (typeof res.once === "function") res.once("close", onResClose);
				try {
					const inspected = await executor.inspectSessionContextUsage(id, sessionPath, {
						signal: controller.signal,
					});
					if (res.writableEnded || controller.signal.aborted) return true;
					if (inspected) {
						json(res, 200, inspected);
						return true;
					}
				} finally {
					if (typeof res.off === "function") res.off("close", onResClose);
				}
			}
			json(res, 200, unavailableContextUsage(id, "inactive"));
			return true;
		}
		if (getCurrentSessionId() !== id) {
			json(res, 200, unavailableContextUsage(id, "inactive"));
			return true;
		}
		json(res, 200, buildContextUsage(id, getSession()));
		return true;
	}

	// --- Sessions API ---
	if (method === "GET" && url === "/api/sessions") {
		const sessionDir = join(dataDir, "sessions");
		const [channelMetadata, topicMetadata, questionMetadata, archiveMetadata, sessionWorkspaceMap] = await Promise.all([
			resolveChannelMetadata(),
			resolveTopicMetadata(),
			readSessionQuestionMetadata(),
			resolveArchiveMetadata(),
			typeof workspaceRegistry.getSessionMapSnapshotAsync === "function"
				? workspaceRegistry.getSessionMapSnapshotAsync()
				: Promise.resolve(null),
		]);
		const currentSessionId = getCurrentSessionId();
		const now = Date.now();
		const RECENT_EMPTY_WEB_SESSION_MS = 30 * 60_000;
		let sessionFiles: string[] = [];
		try {
			sessionFiles = (await readdir(sessionDir)).filter((file) => file.endsWith(".jsonl"));
		} catch {
			sessionFiles = [];
		}
		const rawSummaries = await mapWithLimit(sessionFiles, 8, async (file) => {
			const filePath = join(sessionDir, file);
			if (parseSessionSummaryAsync) {
				return (await parseSessionSummaryAsync(filePath))?.summary;
			}
			return (await resolveParsedSession(filePath))?.summary;
		});
		const sessions = rawSummaries
			.filter((summary): summary is SessionSummary => Boolean(summary))
			.map((summary) => withRecordedChannels(
				summary,
				channelMetadata,
				sessionWorkspaceMap ? sessionWorkspaceMap[summary.id] : boundWorkspaceIdFor(workspaceRegistry, summary.id),
			))
			.map((summary) => bindCliSessionWorkspace(workspaceRegistry, summary))
			.map((summary) => withRecordedTopic(summary, topicMetadata))
			.map((summary) => {
				// A queued first message hasn't reached the session file yet.
				// Use its own stream snapshot to keep its sidebar title on refresh.
				if (summary.messageCount > 0) return summary;
				const input = streamRegistry.getActiveForSession(summary.id)?.inputSnapshot;
				const preview = input?.prompt.trim();
				if (!input || !preview) return summary;
				const title = preview.length > 48 ? `${preview.slice(0, 45)}...` : preview;
				return {
					...summary,
					name: summary.hasTopic ? summary.name : title,
					preview,
					updatedAt: input.submittedAt,
				};
			})
			.map((summary) => ({
				...summary,
				archived: archiveMetadata[summary.id] === true,
				...(questionMetadata[summary.id]?.pending ? { hasPendingQuestion: true } : {}),
			}))
			.filter((summary) => {
				if (summary.messageCount > 0) return true;
				if (summary.origin !== "web") return false;
				if (summary.id === currentSessionId || Boolean(streamRegistry.getActiveForSession(summary.id))) return true;
				const createdMs = Date.parse(summary.createdAt);
				return Number.isFinite(createdMs) && (now - createdMs) < RECENT_EMPTY_WEB_SESSION_MS;
			})
			.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
		json(res, 200, sessions);
		return true;
	}

	const exportSessionMatch = matchRoute("GET", method, url, "/api/sessions/:id/export.md");
	if (exportSessionMatch) {
		const sessionPath = sessionFileFromId(join(dataDir, "sessions"), decodeURIComponent(exportSessionMatch.id));
		if (!sessionPath || !(await fileExistsAsync(sessionPath))) {
			json(res, 404, { error: "Session not found" });
			return true;
		}
		const parsed = await resolveParsedSession(sessionPath);
		if (!parsed) {
			json(res, 422, { error: "Unable to parse session" });
			return true;
		}
		const [channelMetadata, topicMetadata] = await Promise.all([
			resolveChannelMetadata(),
			resolveTopicMetadata(),
		]);
		const summary = withRecordedTopic(
			withRecordedChannels(parsed.summary, channelMetadata, boundWorkspaceIdFor(workspaceRegistry, parsed.summary.id)),
			topicMetadata,
		);
		const md = sessionToMarkdown(summary, parsed.messages);
		const baseName = (summary.name?.trim() || summary.id.replace(/\.jsonl$/, "")).replace(/[\\/:*?"<>|]/g, "_").slice(0, 80);
		res.writeHead(200, {
			"Content-Type": "text/markdown; charset=utf-8",
			"Content-Disposition": contentDispositionAttachment(`${baseName}.md`),
			"Cache-Control": "no-store",
		});
		res.end(md);
		return true;
	}

	// One-click showcase export: bundle the session (messages + workspace
	// files + wiki/profile keyframes) as a replayable case under
	// <dataDir>/showcase-exports/cases. View it with `npm run showcase:view`.
	const showcaseExportMatch = matchRoute("POST", method, url, "/api/sessions/:id/showcase-export");
	if (showcaseExportMatch) {
		const sessionsDir = join(dataDir, "sessions");
		const sessionPath = sessionFileFromId(sessionsDir, decodeURIComponent(showcaseExportMatch.id));
		if (!sessionPath || !(await fileExistsAsync(sessionPath))) {
			json(res, 404, { error: "Session not found" });
			return true;
		}
		const body = await readBody(req).catch((err: unknown) => {
			// An oversized body must still surface as 413 — only a missing or
			// malformed payload is treated as {}.
			if (err instanceof HttpError && err.statusCode === 413) throw err;
			return {};
		}) as Record<string, unknown>;
		const sessionFile = basename(sessionPath);
		const sessionInfo = readSessionCwd(sessionPath);
		const parsed = await resolveParsedSession(sessionPath);
		const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
		const requestedId = str(body.id) || deriveCaseId(sessionFile);
		if (!isValidShowcaseCaseId(requestedId)) {
			json(res, 400, { error: "Invalid showcase case id: use only letters, digits, '.', '_', or '-'" });
			return true;
		}
		const spec: CaseSpec = {
			id: requestedId,
			sessionFile,
			// Falls back to the session's custom/generated name, then to the
			// first user message (inside exportShowcaseCase).
			title: str(body.title) || parsed?.summary.name?.trim() || "",
			titleEn: str(body.titleEn),
			description: str(body.description),
			tags: Array.isArray(body.tags) ? body.tags.filter((t): t is string => typeof t === "string") : [],
			maxUserTurns: typeof body.maxUserTurns === "number" && body.maxUserTurns > 0 ? body.maxUserTurns : undefined,
			workspaceName: str(body.workspaceName) || undefined,
			excludePaths: Array.isArray(body.excludePaths)
				? body.excludePaths.filter((p): p is string => typeof p === "string")
				: undefined,
		};
		const rewrites = buildPathRewrites({
			workspaceContainers: sessionInfo ? [dirname(sessionInfo.cwd)] : [],
		});
		const outDir = join(dataDir, "showcase-exports", "cases");
		try {
			const entry = exportShowcaseCase(spec, { sessionsDir, dataDir, outDir }, rewrites);
			if (!entry) {
				json(res, 422, { error: "Unable to export session" });
				return true;
			}
			upsertShowcaseIndex(outDir, [entry]);
			json(res, 200, { ok: true, caseId: entry.id, title: entry.title, casesDir: outDir });
		} catch (err) {
			json(res, 500, { error: err instanceof Error ? err.message : String(err) });
		}
		return true;
	}

	const sessionMatch = matchRoute("GET", method, url, "/api/sessions/:id");
	if (sessionMatch) {
		const sessionPath = sessionFileFromId(join(dataDir, "sessions"), decodeURIComponent(sessionMatch.id));
		if (!sessionPath || !(await fileExistsAsync(sessionPath))) {
			json(res, 404, { error: "Session not found" });
			return true;
		}
		const [parsed, revision] = await Promise.all([
			resolveParsedSession(sessionPath),
			resolveSessionRevision(sessionPath),
		]);
		if (!parsed) {
			json(res, 422, { error: "Unable to parse session" });
			return true;
		}
		const [channelMetadata, topicMetadata] = await Promise.all([
			resolveChannelMetadata(),
			resolveTopicMetadata(),
		]);
		const sessionId = basename(sessionPath);
		const questions = (await readSessionQuestionMetadata())[sessionId];
		const withAttachments = await mergeSessionAttachmentsAsync(dataDir, sessionId, parsed.messages);
		const withTraces = await mergeSessionTracesAsync(dataDir, sessionId, withAttachments);
		const summary = withRecordedTopic(
			withRecordedChannels(parsed.summary, channelMetadata, boundWorkspaceIdFor(workspaceRegistry, sessionId)),
			topicMetadata,
		);
		json(res, 200, {
			...summary,
			messages: mergeCancelledSessionQuestions(withTraces, questions?.cancelled),
			messageCount: parsed.messages.length,
			sessionRevision: revision,
			// Attach any persisted pending question so the frontend can restore
			// the card after a full process restart (the in-memory turn and its
			// event replay are gone by then).
			pendingQuestion: questions?.pending,
		});
		return true;
	}

	const updateSessionMatch = matchRoute("PATCH", method, url, "/api/sessions/:id");
	if (updateSessionMatch) {
		const id = decodeURIComponent(updateSessionMatch.id);
		const sessionPath = sessionFileFromId(join(dataDir, "sessions"), id);
		if (!sessionPath || !(await fileExistsAsync(sessionPath))) {
			json(res, 404, { error: "Session not found" });
			return true;
		}
		const body = await parseValidatedBody(req, res, UpdateSessionTopicSchema);
		if (!body) return true;
		const topic = (body.name ?? "").trim();
		if (!topic) {
			json(res, 400, { error: "Missing session topic" });
			return true;
		}
		writeSessionTopic(basename(sessionPath), topic.slice(0, 120), Boolean(body.generated));
		const parsed = await resolveParsedSession(sessionPath);
		if (!parsed) {
			json(res, 422, { error: "Unable to parse session" });
			return true;
		}
		const [channelMetadata, topicMetadata] = await Promise.all([
			resolveChannelMetadata(),
			resolveTopicMetadata(),
		]);
		const summary = withRecordedTopic(
			withRecordedChannels(parsed.summary, channelMetadata, boundWorkspaceIdFor(workspaceRegistry, parsed.summary.id)),
			topicMetadata,
		);
		json(res, 200, summary);
		return true;
	}

	const branchBeforeMessageMatch = matchRoute("POST", method, url, "/api/sessions/:id/branch-before-message");
	if (branchBeforeMessageMatch) {
		const sessionPath = sessionFileFromId(join(dataDir, "sessions"), decodeURIComponent(branchBeforeMessageMatch.id));
		if (!sessionPath || !(await fileExistsAsync(sessionPath))) {
			json(res, 404, { error: "Session not found" });
			return true;
		}
		const sessionId = basename(sessionPath);
		if (streamRegistry.getActiveForSession(sessionId)) {
			json(res, 409, { error: "Cannot edit a message while the session is generating" });
			return true;
		}
		const body = await parseValidatedBody(req, res, BranchBeforeMessageSchema);
		if (!body) return true;
		const entryId = (body.entryId ?? "").trim();
		if (!entryId) {
			json(res, 400, { error: "Missing message entryId" });
			return true;
		}
		const parsed = await resolveParsedSession(sessionPath);
		if (!parsed?.messages.some((message) => message.role === "user" && message.entryId === entryId)) {
			json(res, 404, { error: "Message entry not found", code: "entry_not_found" });
			return true;
		}

		// An abandoned branch may own a restored question card. Release it before
		// queueing the branch operation. Its persisted UI metadata is removed only
		// after the session branch succeeds.
		releaseQueueFromQuestionBlockedTurn(sessionId);

		try {
			const branched = await runQueueOpWithTimeout(
				req,
				res,
				(signal) => getAgentExecutor().branchSessionBeforeUserMessage(sessionPath, entryId, { signal }),
			);
			if (branched === null) return true;
			await updateSessionQuestionMetadata((questions) => questions[sessionId]?.pending
				? withoutPendingSessionQuestion(questions, sessionId)
				: questions);
			json(res, 200, { sessionId, ...branched, sessionRevision: await resolveSessionRevision(sessionPath) });
		} catch (err) {
			if (err instanceof SessionEditError) {
				const status = err.code === "entry_not_found" ? 404 : 409;
				json(res, status, { error: err.message, code: err.code });
				return true;
			}
			throw err;
		}
		return true;
	}

	const generateSessionTopicMatch = matchRoute("POST", method, url, "/api/sessions/:id/generate-topic");
	if (generateSessionTopicMatch) {
		const id = decodeURIComponent(generateSessionTopicMatch.id);
		const sessionPath = sessionFileFromId(join(dataDir, "sessions"), id);
		if (!sessionPath || !(await fileExistsAsync(sessionPath))) {
			json(res, 404, { error: "Session not found" });
			return true;
		}
		const parsed = await resolveParsedSession(sessionPath);
		if (!parsed) {
			json(res, 422, { error: "Unable to parse session" });
			return true;
		}
		const topic = await generateSessionTopic(parsed.summary, parsed.messages);
		writeSessionTopic(basename(sessionPath), topic, true, { upgraded: true });
		const [channelMetadata, topicMetadata] = await Promise.all([
			resolveChannelMetadata(),
			resolveTopicMetadata(),
		]);
		const summary = withRecordedTopic(
			withRecordedChannels(parsed.summary, channelMetadata, boundWorkspaceIdFor(workspaceRegistry, parsed.summary.id)),
			topicMetadata,
		);
		json(res, 200, summary);
		return true;
	}

	const activateSessionMatch = matchRoute("POST", method, url, "/api/sessions/:id/activate");
	if (activateSessionMatch) {
		const sessionPath = sessionFileFromId(join(dataDir, "sessions"), decodeURIComponent(activateSessionMatch.id));
		if (!sessionPath || !(await fileExistsAsync(sessionPath))) {
			json(res, 404, { error: "Session not found" });
			return true;
		}
		// Viewing a historical session must never abort another session's parked
		// question card or wait in the shared prompt queue when another turn is
		// active. Only switch the singleton runtime eagerly if the queue is idle.
		if (getActivePromptToken()) {
			json(res, 200, { id: basename(sessionPath), active: getCurrentSessionId() === basename(sessionPath), busy: true });
			return true;
		}
		const switched = await runQueueOpWithTimeout(req, res, (signal) => switchSessionFile(sessionPath, { signal }));
		if (switched === null) return true; // 409 session_busy already sent (or client gone)
		json(res, 200, { id: basename(sessionPath), active: getCurrentSessionId() === basename(sessionPath) });
		return true;
	}

	if (method === "POST" && url === "/api/sessions") {
		const body = await readBody(req).catch((err: unknown) => {
			// An oversized body must still surface as 413 — only a missing or
			// malformed payload is treated as {}.
			if (err instanceof HttpError && err.statusCode === 413) throw err;
			return {};
		}) as Record<string, unknown>;
		const explicitWorkspaceId = typeof body.workspaceId === "string" ? body.workspaceId.trim() : "";
		const presetId = typeof body.presetId === "string" ? body.presetId.trim() : "";
		const newWorkspaceSpec = body.newWorkspace && typeof body.newWorkspace === "object"
			? body.newWorkspace as { name?: unknown; isTemp?: unknown }
			: null;
		const existingPresetWorkspace = presetId
			? workspaceRegistry.getWorkspace(`preset-${presetId}`)
			: null;

		// Validate stale preset cards before creating a session. A preset that has
		// already been loaded keeps working through its stable workspace even if
		// the remote catalog later removes it. New cards still require a current
		// catalog entry; if the hub is temporarily unreachable,
		// ensurePresetAvailable can still use an existing cache.
		if (presetId && !existingPresetWorkspace) {
			try {
				await ensurePresetAvailable(
					paths,
					getContentSource(),
					presetId,
					getCachedPresetAvailability?.(presetId) ?? null,
				);
			} catch (err) {
				if (err instanceof PresetUnavailableError) {
					json(res, 404, {
						code: PRESET_UNAVAILABLE_CODE,
						presetId,
					});
				} else if (err instanceof Error && err.message.startsWith("Invalid preset id:")) {
					json(res, 400, { error: err.message, code: "INVALID_PRESET_ID", presetId });
				} else {
					logger.warn({ err, presetId }, "failed to prepare preset for session");
					json(res, 503, {
						error: "预设暂时不可用，请稍后重试",
						code: "PRESET_TEMPORARILY_UNAVAILABLE",
						presetId,
					});
				}
				return true;
			}
		}

		// Create the empty session file directly without entering the shared
		// prompt queue or aborting any other session's active/question turn.
		// The runtime will switch to this session and apply its bound workspace
		// cwd atomically when the user sends the first prompt.
		const id = await createEmptySessionFile({ sessionDir: join(dataDir, "sessions") });
		// This endpoint is exclusively the Web UI's session-creation path.
		// Record the origin immediately so Simple Mode includes the new empty
		// session before the first assistant response has finished streaming.
		recordCurrentSessionChannel("web", id, { setOriginIfEmpty: true });

		// Determine target workspace. The UI chooser always sends an explicit
		// choice (new/existing); temp is only a safety fallback. A presetId
		// takes precedence: it instantiates a bundled preset into a fresh
		// workspace (copying its agent.md + .skills) and binds the session to it.
		let workspaceId: string = TEMP_WORKSPACE_ID;
		try {
			if (presetId) {
				if (existingPresetWorkspace) {
					workspaceId = existingPresetWorkspace.id;
				} else {
					const created = instantiatePreset(paths, workspaceRegistry, presetId);
					workspaceId = created.id;
				}
			} else if (newWorkspaceSpec) {
				const created = workspaceRegistry.createWorkspace({
					name: typeof newWorkspaceSpec.name === "string" ? newWorkspaceSpec.name : undefined,
					isTemp: Boolean(newWorkspaceSpec.isTemp),
				});
				workspaceId = created.id;
			} else if (explicitWorkspaceId && workspaceRegistry.getWorkspace(explicitWorkspaceId)) {
				workspaceId = explicitWorkspaceId;
			}
			workspaceRegistry.bindSession(id, workspaceId);
		} catch (err) {
			logger.warn({ err }, `failed to bind workspace for session ${id}`);
		}

		json(res, 201, { id, active: getCurrentSessionId() === id, workspaceId });
		return true;
	}

	const deleteSessionMatch = matchRoute("DELETE", method, url, "/api/sessions/:id");
	if (deleteSessionMatch) {
		const id = decodeURIComponent(deleteSessionMatch.id);
		if (streamRegistry.hasActiveSessionWork(id)) {
			json(res, 409, { error: "Cannot delete a session with an active chat turn" });
			return true;
		}
		const sessionPath = sessionFileFromId(join(dataDir, "sessions"), id);
		if (!sessionPath || !(await fileExistsAsync(sessionPath))) {
			json(res, 404, { error: "Session not found" });
			return true;
		}
		const sessionId = basename(sessionPath);
		const executor = getAgentExecutor();
		await executor.quiesceSession(sessionId);
		// If deleting the currently active session, detach the runtime to a lazy
		// unmaterialized session first so the agent doesn't keep referencing the
		// deleted file, without creating an empty .jsonl on disk.
		if (executor.mode === "in-process" && getCurrentSessionId() === sessionId) {
			releaseQueueFromQuestionBlockedTurn("");
			const detached = await runQueueOpWithTimeout(req, res, (signal) => detachActiveSession({ signal }));
			if (detached === null) {
				executor.resumeSession(sessionId);
				return true; // 409 session_busy already sent (or client gone)
			}
		}

		// If this session is the sole owner of a temp workspace, remove the
		// workspace folder + registry entry as well.
		const boundWorkspaceId = workspaceRegistry.getSessionWorkspaceId(sessionId);
		const shouldDropTempWorkspace = workspaceRegistry.isOnlyTempSessionOwner(sessionId, boundWorkspaceId);

		try {
			await rm(sessionPath, { force: true });
		} catch (err) {
			executor.resumeSession(sessionId);
			throw err;
		}
		executor.resumeSession(sessionId);
		invalidateSessionSummaryCache(sessionPath);
		// Clean sidecar metadata via serialized async updaters (no sync writeJson fallback).
		try {
			if (deleteSessionTopic) {
				deleteSessionTopic(sessionId);
			} else {
				void scheduleJsonUpdate<SessionTopicMetadata>(sessionTopicMetadataPath(), {}, (disk) => {
					if (!(sessionId in disk)) return disk;
					const next = { ...disk };
					delete next[sessionId];
					return next;
				});
			}
			if (deleteSessionChannel) {
				deleteSessionChannel(sessionId);
			} else {
				void scheduleJsonUpdate<SessionChannelMetadata>(sessionChannelMetadataPath(), {}, (disk) => {
					if (!(sessionId in disk)) return disk;
					const next = { ...disk };
					delete next[sessionId];
					return next;
				});
			}
			await deleteArchived(sessionId);
			await updateSessionQuestionMetadata((questionMeta) => {
				if (!questionMeta[sessionId]) return questionMeta;
				const next = { ...questionMeta };
				delete next[sessionId];
				return next;
			});
			await Promise.all([
				clearSessionAttachmentsAsync(dataDir, sessionId),
				clearSessionTracesAsync(dataDir, sessionId),
				clearSessionBtwAsync(dataDir, sessionId),
			]);
			clearSessionAgentCommands(dataDir, sessionId);
			clearWorkspaceActivity(dataDir, sessionId);
			deleteSessionOperations?.(sessionId);
			executor.clearSessionContextUsage?.(sessionId);
			deleteSessionContextUsage?.(sessionId);
			workspaceRegistry.unbindSession(sessionId);
			if (shouldDropTempWorkspace) {
				workspaceRegistry.deleteWorkspace(boundWorkspaceId, { removeFiles: true });
			}
		} catch (err) {
			logger.warn({ err }, "session delete cleanup failed");
		}
		json(res, 200, { id: sessionId, deleted: true, newActiveId: null });
		return true;
	}

	// --- Session Archive ---
	const archiveMatch = matchRoute("POST", method, url, "/api/sessions/:id/archive");
	if (archiveMatch) {
		const id = decodeURIComponent(archiveMatch.id);
		await setArchived(id, true);
		json(res, 200, { id, archived: true });
		return true;
	}

	const unarchiveMatch = matchRoute("POST", method, url, "/api/sessions/:id/unarchive");
	if (unarchiveMatch) {
		const id = decodeURIComponent(unarchiveMatch.id);
		await setArchived(id, false);
		json(res, 200, { id, archived: false });
		return true;
	}

	return false;
}
