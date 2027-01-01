import { RESPONSE_ALREADY_SENT } from "@hono/node-server/utils/response";
import { readdir, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { honoJson, type HttpApp, parseHonoJsonBody, parseHonoValidatedBody, requireAgent } from "../hono-helpers.js";
import { HttpError } from "../http-helpers.js";
import { unavailableContextUsage } from "../../agent/context-usage.js";
import { getAgentExecutor } from "../../agent/executor.js";
import { permissionBridge } from "../../agent/permission-bridge.js";
import { createEmptySessionFile, getCurrentSessionId, SessionEditError } from "../../agent/pi-runner.js";
import { streamRegistry } from "../../chat/stream-registry.js";
import type { RemoteContentSource } from "../../content-source/index.js";
import { logger } from "../../logger.js";
import {
	PRESET_UNAVAILABLE_CODE,
	PresetUnavailableError,
	ensurePresetAvailable,
	instantiatePresetAsync,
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
import {
	invalidateSessionSummaryCache,
	type CachedSessionSummary,
} from "../../shared/session-parser.js";
import { getFileRevisionAsync, updateJsonLockedAsync } from "../../storage/file-store.js";
import { TEMP_WORKSPACE_ID, type WorkspaceRegistry } from "../../workspace/workspace-registry.js";
import {
	clearSessionAttachmentsAsync,
	mergeSessionAttachmentsAsync,
} from "../attachments-store.js";
import { clearSessionAgentCommandsAsync } from "../../shared/agent-command-store.js";
import { clearSessionTracesAsync, mergeSessionTracesAsync } from "../trace-store.js";
import { clearSessionBtwAsync } from "../btw-store.js";
import { contentDispositionAttachment } from "../../utils/file-helpers.js";
import { clearWorkspaceActivityAsync } from "../workspace-activity-store.js";
import { BranchBeforeMessageSchema, UpdateSessionTopicSchema } from "../route-schemas.js";
import { readUnfinishedTurnsBySession, withSessionListFlags } from "../session-list-flags.js";
import {
	mergeCancelledSessionQuestions,
	withoutPendingSessionQuestion,
	type SessionChannel,
	type SessionChannelMetadata,
	type SessionMessageSummary,
	type SessionQuestionMetadata,
	type SessionSummary,
	type SessionTopicMetadata,
	type UpdateSessionQuestionMetadata,
} from "../../shared/session-model.js";
import {
	bindCliSessionWorkspaceAsync,
	boundWorkspaceIdForAsync,
	fileExistsAsync,
	mapWithLimit,
	readSessionArchiveMetadataFallbackAsync,
	sessionToMarkdown,
	setSessionArchivedFallbackAsync,
	withRecordedChannels,
	withRecordedTopic,
} from "../sessions-helpers.js";

export { withRecordedChannels, withRecordedTopic };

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
	deleteSessionOperations?: (id: string) => void; deleteSessionL3Index?: (id: string) => Promise<void> | void;
	deleteSessionStateAtomic?: (id: string) => boolean | Promise<boolean>;
	readSessionContextUsage?: (id: string, expectedModelKey?: string) => SessionContextUsage | null;
	deleteSessionContextUsage?: (id: string) => void;
	getCurrentModelKey?: () => string | undefined;
	recordCurrentSessionChannel: (channel: SessionChannel, explicitSessionId?: string, options?: { setOriginIfEmpty?: boolean }) => void;
	generateSessionTopic: (summary: SessionSummary, messages: SessionMessageSummary[]) => Promise<string>;
	sessionFileFromId: (sessionDir: string, id: string) => string | null | Promise<string | null>;
}

export function registerSessionsRoutes(app: HttpApp, ctx: SessionsRouteContext) {
	const {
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
		deleteSessionOperations, deleteSessionL3Index,
		deleteSessionStateAtomic,
		readSessionContextUsage,
		deleteSessionContextUsage,
		getCurrentModelKey,
		recordCurrentSessionChannel,
		generateSessionTopic,
		sessionFileFromId,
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
	app.get("/api/sessions/:id/context-usage", async (c) => {
		const id = c.req.param("id");
		const sessionPath = await sessionFileFromId(join(dataDir, "sessions"), id);
		if (!sessionPath || !(await fileExistsAsync(sessionPath))) {
			return honoJson(c, 404, { error: "Session not found" });
		}
		const executor = getAgentExecutor();
		// 1. Hot path: in-memory worker-pool cache (already model-key checked).
		const cached = executor.getSessionContextUsage?.(id);
		if (cached && cached.status === "ready") {
			return honoJson(c, 200, cached);
		}
		// 2. Durable snapshot in state.db: survives restarts without waking a worker.
		//    Skip legacy "pending" post-compaction snapshots so they recompute into
		//    an immediate local estimate on demand.
		const currentModelKey = getCurrentModelKey?.();
		const persisted = readSessionContextUsage?.(id, currentModelKey);
		if (persisted && persisted.status === "ready") {
			executor.seedSessionContextUsage?.(id, persisted, currentModelKey);
			return honoJson(c, 200, persisted);
		}
		// 3. On-demand fallback for legacy sessions, post-model-switch, or post-branch:
		//    uses only an immediately available worker and persists the computed snapshot.
		if (executor.inspectSessionContextUsage) {
			const controller = new AbortController();
			const outgoing = c.env?.outgoing;
			const onAbort = () => {
				if (!outgoing?.writableEnded) controller.abort();
			};
			if (c.req.raw.signal.aborted || outgoing?.destroyed) {
				return RESPONSE_ALREADY_SENT;
			}
			c.req.raw.signal.addEventListener("abort", onAbort, { once: true });
			outgoing?.once("close", onAbort);
			try {
				const inspected = await executor.inspectSessionContextUsage(id, sessionPath, { signal: controller.signal, allowSpawn: false });
				if (outgoing?.writableEnded || outgoing?.destroyed || controller.signal.aborted) {
					return RESPONSE_ALREADY_SENT;
				}
				if (inspected) {
					return honoJson(c, 200, inspected);
				}
			} finally {
				c.req.raw.signal.removeEventListener("abort", onAbort);
				outgoing?.off("close", onAbort);
			}
		}
		return honoJson(c, 200, unavailableContextUsage(id, "inactive"));
	});

	// --- Sessions API ---
	app.get("/api/sessions", async (c) => {
		const sessionDir = join(dataDir, "sessions");
		const [channelMetadata, topicMetadata, questionMetadata, archiveMetadata, sessionWorkspaceMap] = await Promise.all([
			resolveChannelMetadata(),
			resolveTopicMetadata(),
			readSessionQuestionMetadata(),
			resolveArchiveMetadata(),
			typeof ctx.workspaceRegistry.getSessionMapSnapshotAsync === "function"
				? ctx.workspaceRegistry.getSessionMapSnapshotAsync()
				: Promise.resolve(null),
		]);
		const currentSessionId = getCurrentSessionId();
		const unfinishedBySession = readUnfinishedTurnsBySession(dataDir);
		const now = Date.now();
		const RECENT_EMPTY_WEB_SESSION_MS = 30 * 60_000;
		let sessionFiles: string[] = [];
		try {
			sessionFiles = (await readdir(sessionDir)).filter((file) => file.endsWith(".jsonl"));
		} catch {
			sessionFiles = [];
		}
		const rawSummaries = await mapWithLimit(sessionFiles, 8, async (file) => {
			const filePath = await sessionFileFromId(sessionDir, file);
			if (!filePath) return undefined;
			if (parseSessionSummaryAsync) {
				return (await parseSessionSummaryAsync(filePath))?.summary;
			}
			return (await resolveParsedSession(filePath))?.summary;
		});
		const withChannels = await Promise.all(
			rawSummaries
				.filter((summary): summary is SessionSummary => Boolean(summary))
				.map(async (summary) => withRecordedChannels(
					summary,
					channelMetadata,
					await boundWorkspaceIdForAsync(ctx.workspaceRegistry, summary.id, sessionWorkspaceMap),
				)),
		);
		const cliBound = await Promise.all(
			withChannels.map((summary) => bindCliSessionWorkspaceAsync(ctx.workspaceRegistry, summary, sessionWorkspaceMap)),
		);
		const sessions = cliBound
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
			.map((summary) => withSessionListFlags(summary, archiveMetadata, questionMetadata, unfinishedBySession))
			.filter((summary) => {
				if (summary.messageCount > 0) return true;
				if (summary.origin !== "web") return false;
				if (summary.id === currentSessionId || Boolean(streamRegistry.getActiveForSession(summary.id))) return true;
				const createdMs = Date.parse(summary.createdAt);
				return Number.isFinite(createdMs) && (now - createdMs) < RECENT_EMPTY_WEB_SESSION_MS;
			})
			.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
		return honoJson(c, 200, sessions);
	});

	app.get("/api/sessions/:id/export.md", async (c) => {
		const sessionPath = await sessionFileFromId(join(dataDir, "sessions"), c.req.param("id"));
		if (!sessionPath || !(await fileExistsAsync(sessionPath))) {
			return honoJson(c, 404, { error: "Session not found" });
		}
		const parsed = await resolveParsedSession(sessionPath);
		if (!parsed) {
			return honoJson(c, 422, { error: "Unable to parse session" });
		}
		const [channelMetadata, topicMetadata] = await Promise.all([
			resolveChannelMetadata(),
			resolveTopicMetadata(),
		]);
		const summary = withRecordedTopic(
			withRecordedChannels(parsed.summary, channelMetadata, await boundWorkspaceIdForAsync(ctx.workspaceRegistry, parsed.summary.id)),
			topicMetadata,
		);
		const md = sessionToMarkdown(summary, parsed.messages);
		const baseName = (summary.name?.trim() || summary.id.replace(/\.jsonl$/, "")).replace(/[\\/:*?"<>|]/g, "_").slice(0, 80);
		return c.body(md, 200, {
			"Content-Type": "text/markdown; charset=utf-8",
			"Content-Disposition": contentDispositionAttachment(`${baseName}.md`),
			"Cache-Control": "no-store",
		});
	});

	// One-click showcase export: bundle the session (messages + workspace
	// files + wiki/profile keyframes) as a replayable case under
	// <dataDir>/showcase-exports/cases. View it with `npm run showcase:view`.
	app.post("/api/sessions/:id/showcase-export", async (c) => {
		const sessionsDir = join(dataDir, "sessions");
		const sessionPath = await sessionFileFromId(sessionsDir, c.req.param("id"));
		if (!sessionPath || !(await fileExistsAsync(sessionPath))) {
			return honoJson(c, 404, { error: "Session not found" });
		}
		const body = await parseHonoJsonBody(c).catch((err: unknown) => {
			// Only missing/malformed JSON is treated as {}; preserve 413 and unexpected errors.
			if (err instanceof HttpError && err.statusCode === 400) return {};
			throw err;
		}) as Record<string, unknown>;
		const sessionFile = basename(sessionPath);
		const sessionInfo = readSessionCwd(sessionPath);
		const parsed = await resolveParsedSession(sessionPath);
		const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
		const requestedId = str(body.id) || deriveCaseId(sessionFile);
		if (!isValidShowcaseCaseId(requestedId)) {
			return honoJson(c, 400, { error: "Invalid showcase case id: use only letters, digits, '.', '_', or '-'" });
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
				return honoJson(c, 422, { error: "Unable to export session" });
			}
			upsertShowcaseIndex(outDir, [entry]);
			return honoJson(c, 200, { ok: true, caseId: entry.id, title: entry.title, casesDir: outDir });
		} catch (err) {
			return honoJson(c, 500, { error: err instanceof Error ? err.message : String(err) });
		}
	});

	app.get("/api/sessions/:id", async (c) => {
		const sessionPath = await sessionFileFromId(join(dataDir, "sessions"), c.req.param("id"));
		if (!sessionPath || !(await fileExistsAsync(sessionPath))) {
			return honoJson(c, 404, { error: "Session not found" });
		}
		const [parsed, revision] = await Promise.all([
			resolveParsedSession(sessionPath),
			resolveSessionRevision(sessionPath),
		]);
		if (!parsed) {
			return honoJson(c, 422, { error: "Unable to parse session" });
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
			withRecordedChannels(parsed.summary, channelMetadata, await boundWorkspaceIdForAsync(ctx.workspaceRegistry, sessionId)),
			topicMetadata,
		);
		return honoJson(c, 200, {
			...summary,
			messages: mergeCancelledSessionQuestions(withTraces, questions?.cancelled),
			messageCount: parsed.messages.length,
			sessionRevision: revision,
			// Attach any persisted pending question so the frontend can restore
			// the card after a full process restart (the in-memory turn and its
			// event replay are gone by then).
			pendingQuestion: questions?.pending,
		});
	});

	app.patch("/api/sessions/:id", async (c) => {
		const id = c.req.param("id");
		const sessionPath = await sessionFileFromId(join(dataDir, "sessions"), id);
		if (!sessionPath || !(await fileExistsAsync(sessionPath))) {
			return honoJson(c, 404, { error: "Session not found" });
		}
		const body = await parseHonoValidatedBody(c, UpdateSessionTopicSchema);
		const topic = (body.name ?? "").trim();
		if (!topic) {
			return honoJson(c, 400, { error: "Missing session topic" });
		}
		writeSessionTopic(basename(sessionPath), topic.slice(0, 120), Boolean(body.generated));
		const parsed = await resolveParsedSession(sessionPath);
		if (!parsed) {
			return honoJson(c, 422, { error: "Unable to parse session" });
		}
		const [channelMetadata, topicMetadata] = await Promise.all([
			resolveChannelMetadata(),
			resolveTopicMetadata(),
		]);
		const summary = withRecordedTopic(
			withRecordedChannels(parsed.summary, channelMetadata, await boundWorkspaceIdForAsync(ctx.workspaceRegistry, parsed.summary.id)),
			topicMetadata,
		);
		return honoJson(c, 200, summary);
	});

	app.post("/api/sessions/:id/branch-before-message", requireAgent, async (c) => {
		const sessionPath = await sessionFileFromId(join(dataDir, "sessions"), c.req.param("id"));
		if (!sessionPath || !(await fileExistsAsync(sessionPath))) {
			return honoJson(c, 404, { error: "Session not found" });
		}
		const sessionId = basename(sessionPath);
		if (streamRegistry.getActiveForSession(sessionId)) {
			return honoJson(c, 409, { error: "Cannot edit a message while the session is generating" });
		}
		const body = await parseHonoValidatedBody(c, BranchBeforeMessageSchema);
		const entryId = (body.entryId ?? "").trim();
		if (!entryId) {
			return honoJson(c, 400, { error: "Missing message entryId" });
		}
		const parsed = await resolveParsedSession(sessionPath);
		if (!parsed?.messages.some((message) => message.role === "user" && message.entryId === entryId)) {
			return honoJson(c, 404, { error: "Message entry not found", code: "entry_not_found" });
		}

		try {
			const branched = await getAgentExecutor().branchSessionBeforeUserMessage(
				sessionPath,
				entryId,
				{ signal: AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(8_000)]) },
			);
			await updateSessionQuestionMetadata((questions) => questions[sessionId]?.pending
				? withoutPendingSessionQuestion(questions, sessionId)
				: questions);
			return honoJson(c, 200, { sessionId, ...branched, sessionRevision: await resolveSessionRevision(sessionPath) });
		} catch (err) {
			if (c.req.raw.signal.aborted) return RESPONSE_ALREADY_SENT;
			if (err instanceof SessionEditError) {
				const status = err.code === "entry_not_found" ? 404 : 409;
				return honoJson(c, status, { error: err.message, code: err.code });
			}
			throw err;
		}
	});

	app.post("/api/sessions/:id/generate-topic", requireAgent, async (c) => {
		const id = c.req.param("id");
		const sessionPath = await sessionFileFromId(join(dataDir, "sessions"), id);
		if (!sessionPath || !(await fileExistsAsync(sessionPath))) {
			return honoJson(c, 404, { error: "Session not found" });
		}
		const parsed = await resolveParsedSession(sessionPath);
		if (!parsed) {
			return honoJson(c, 422, { error: "Unable to parse session" });
		}
		const topic = await generateSessionTopic(parsed.summary, parsed.messages);
		writeSessionTopic(basename(sessionPath), topic, true, { upgraded: true });
		const [channelMetadata, topicMetadata] = await Promise.all([
			resolveChannelMetadata(),
			resolveTopicMetadata(),
		]);
		const summary = withRecordedTopic(
			withRecordedChannels(parsed.summary, channelMetadata, await boundWorkspaceIdForAsync(ctx.workspaceRegistry, parsed.summary.id)),
			topicMetadata,
		);
		return honoJson(c, 200, summary);
	});

	app.post("/api/sessions/:id/activate", requireAgent, async (c) => {
		const sessionPath = await sessionFileFromId(join(dataDir, "sessions"), c.req.param("id"));
		if (!sessionPath || !(await fileExistsAsync(sessionPath))) {
			return honoJson(c, 404, { error: "Session not found" });
		}
		return honoJson(c, 200, { id: basename(sessionPath), active: false });
	});

	app.post("/api/sessions", requireAgent, async (c) => {
		const body = await parseHonoJsonBody(c).catch((err: unknown) => {
			// Only missing/malformed JSON is treated as {}; preserve 413 and unexpected errors.
			if (err instanceof HttpError && err.statusCode === 400) return {};
			throw err;
		}) as Record<string, unknown>;
		const explicitWorkspaceId = typeof body.workspaceId === "string" ? body.workspaceId.trim() : "";
		const presetId = typeof body.presetId === "string" ? body.presetId.trim() : "";
		const newWorkspaceSpec = body.newWorkspace && typeof body.newWorkspace === "object"
			? body.newWorkspace as { name?: unknown; isTemp?: unknown }
			: null;
		const existingPresetWorkspace = presetId
			? await ctx.workspaceRegistry.getWorkspaceAsync(`preset-${presetId}`)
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
					return honoJson(c, 404, {
						code: PRESET_UNAVAILABLE_CODE,
						presetId,
					});
				} else if (err instanceof Error && err.message.startsWith("Invalid preset id:")) {
					return honoJson(c, 400, { error: err.message, code: "INVALID_PRESET_ID", presetId });
				} else {
					logger.warn({ err, presetId }, "failed to prepare preset for session");
					return honoJson(c, 503, {
						error: "预设暂时不可用，请稍后重试",
						code: "PRESET_TEMPORARILY_UNAVAILABLE",
						presetId,
					});
				}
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
					const created = await instantiatePresetAsync(paths, ctx.workspaceRegistry, presetId);
					workspaceId = created.id;
				}
			} else if (newWorkspaceSpec) {
				const created = await ctx.workspaceRegistry.createWorkspaceAsync({
					name: typeof newWorkspaceSpec.name === "string" ? newWorkspaceSpec.name : undefined,
					isTemp: Boolean(newWorkspaceSpec.isTemp),
				});
				workspaceId = created.id;
			} else if (explicitWorkspaceId && await ctx.workspaceRegistry.getWorkspaceAsync(explicitWorkspaceId)) {
				workspaceId = explicitWorkspaceId;
			}
			await ctx.workspaceRegistry.bindSessionAsync(id, workspaceId);
		} catch (err) {
			logger.warn({ err }, `failed to bind workspace for session ${id}`);
		}

		return honoJson(c, 201, { id, active: getCurrentSessionId() === id, workspaceId });
	});

	app.delete("/api/sessions/:id", async (c) => {
		const id = c.req.param("id");
		if (streamRegistry.hasActiveSessionWork(id)) {
			return honoJson(c, 409, { error: "Cannot delete a session with an active chat turn" });
		}
		const sessionPath = await sessionFileFromId(join(dataDir, "sessions"), id);
		if (!sessionPath) {
			return honoJson(c, 404, { error: "Session not found" });
		}
		const sessionId = basename(sessionPath);
		if (streamRegistry.hasActiveSessionWork(sessionId)) {
			return honoJson(c, 409, { error: "Cannot delete a session with an active chat turn" });
		}
		if (!(await fileExistsAsync(sessionPath))) {
			return honoJson(c, 404, { error: "Session not found" });
		}
		const executor = getAgentExecutor();
		await executor.quiesceSession(sessionId);

		// Keep the session quiesced across file deletion, DB cleanup, external
		// shards/L3, and optional temp workspace removal so concurrent turns
		// or background indexers cannot recreate state mid-delete.
		try {
			const boundWorkspaceId = await ctx.workspaceRegistry.getSessionWorkspaceIdAsync(sessionId);
			const shouldDropTempWorkspace = ctx.workspaceRegistry.isOnlyTempSessionOwner(sessionId, boundWorkspaceId);

			await rm(sessionPath, { force: true });
			permissionBridge.clearSessionApprovals(sessionId);
			invalidateSessionSummaryCache(sessionPath);
			executor.clearSessionContextUsage?.(sessionId);

			const runCleanupStep = async (step: string, fn: () => unknown) => {
				try {
					await fn();
				} catch (err) {
					logger.warn({ err, sessionId, step }, "session delete cleanup step failed");
				}
			};

			let dbStateDeleted = false;
			if (deleteSessionStateAtomic) {
				await runCleanupStep("state_db_atomic", async () => {
					dbStateDeleted = (await deleteSessionStateAtomic(sessionId)) === true;
				});
			}

			if (!dbStateDeleted) {
				await runCleanupStep("topic", async () => {
					if (deleteSessionTopic) {
						deleteSessionTopic(sessionId);
					} else {
						const topicPath = sessionTopicMetadataPath();
						if ((await getFileRevisionAsync(topicPath)) !== "missing") {
							await updateJsonLockedAsync<SessionTopicMetadata>(
								topicPath,
								{},
								(disk) => {
									if (!(sessionId in disk)) return disk;
									const next = { ...disk };
									delete next[sessionId];
									return next;
								},
								{ compact: true },
							);
						}
					}
				});
				await runCleanupStep("channel", async () => {
					if (deleteSessionChannel) {
						deleteSessionChannel(sessionId);
					} else {
						const chPath = sessionChannelMetadataPath();
						if ((await getFileRevisionAsync(chPath)) !== "missing") {
							await updateJsonLockedAsync<SessionChannelMetadata>(
								chPath,
								{},
								(disk) => {
									if (!(sessionId in disk)) return disk;
									const next = { ...disk };
									delete next[sessionId];
									return next;
								},
								{ compact: true },
							);
						}
					}
				});
				await runCleanupStep("archive", () => deleteArchived(sessionId));
				await runCleanupStep("questions", () =>
					updateSessionQuestionMetadata((questionMeta) => {
						if (!questionMeta[sessionId]) return questionMeta;
						const next = { ...questionMeta };
						delete next[sessionId];
						return next;
					}),
				);
				await runCleanupStep("attachments", () => clearSessionAttachmentsAsync(dataDir, sessionId));
				await runCleanupStep("agent_commands", () => clearSessionAgentCommandsAsync(dataDir, sessionId));
				await runCleanupStep("workspace_activity", () => clearWorkspaceActivityAsync(dataDir, sessionId));
				await runCleanupStep("operations", () => deleteSessionOperations?.(sessionId));
				await runCleanupStep("context_usage", () => deleteSessionContextUsage?.(sessionId));
				await runCleanupStep("workspace_unbind", () => ctx.workspaceRegistry.unbindSessionAsync(sessionId));
			}

			await Promise.all([
				runCleanupStep("traces", () => clearSessionTracesAsync(dataDir, sessionId)),
				runCleanupStep("btw", () => clearSessionBtwAsync(dataDir, sessionId)),
				deleteSessionL3Index ? runCleanupStep("l3_index", () => deleteSessionL3Index(sessionId)) : Promise.resolve(),
			]);

			if (shouldDropTempWorkspace) {
				await runCleanupStep("temp_workspace", () =>
					ctx.workspaceRegistry.deleteWorkspaceAsync(boundWorkspaceId, { removeFiles: true }),
				);
			}
		} finally {
			executor.resumeSession(sessionId);
		}
		return honoJson(c, 200, { id: sessionId, deleted: true, newActiveId: null });
	});

	// --- Session Archive ---
	app.post("/api/sessions/:id/archive", async (c) => {
		const id = c.req.param("id");
		await setArchived(id, true);
		return honoJson(c, 200, { id, archived: true });
	});

	app.post("/api/sessions/:id/unarchive", async (c) => {
		const id = c.req.param("id");
		await setArchived(id, false);
		return honoJson(c, 200, { id, archived: false });
	});
}
