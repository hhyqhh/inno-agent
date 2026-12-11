import type { IncomingMessage as HttpReq, ServerResponse } from "node:http";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getAgentExecutor } from "../../agent/executor.js";
import {
	getCurrentSessionId,
	getLoadedSkills,
	runPromptSerialized,
	type PromptRunOutcome,
} from "../../agent/pi-runner.js";
import { loadSkillsFromDir } from "@earendil-works/pi-coding-agent";
import { expandInnoSlashCommand, isCompactNowCommand } from "../../agent/inno-extension.js";
import { questionBridge, type QuestionBridgeResult } from "../../agent/question-bridge.js";
import { permissionBridge, type PermissionDecision } from "../../agent/permission-bridge.js";
import {
	hasCompleteTurnAfterBaseline,
	resolveTurnAssistantIndex,
	streamRegistry,
	type SessionStreamState,
	type StreamPersistence,
} from "../../chat/stream-registry.js";
import { piEventToSseEvent } from "../../chat/pi-sse-mapper.js";
import { createWorkspaceChangeMonitor } from "../../chat/workspace-change-monitor.js";
import { logger } from "../../logger.js";
import type { RuntimePaths } from "../../runtime.js";
import { resolveContainedPathAsync } from "../../utils/path-safety.js";
import type { WorkspaceRegistry } from "../../workspace/workspace-registry.js";
import {
	buildAttachmentContext,
	parseChatAttachments,
	validateChatAttachmentsAsync,
} from "../attachments.js";
import type { CachedSessionSummary } from "../../shared/session-parser.js";
import { recordSessionAttachments } from "../attachments-store.js";
import { recordSessionAgentCommand } from "../../shared/agent-command-store.js";
import { recordSessionTrace } from "../trace-store.js";
import {
	markWorkspaceTrackingIncomplete,
	recordWorkspaceAttachmentActivity,
	recordWorkspaceFileAccess,
} from "../workspace-activity-store.js";
import { HttpError, json, matchRoute, readBody } from "../http-helpers.js";
import { withoutPendingSessionQuestion } from "../../shared/session-model.js";
import type {
	SessionChannel,
	SessionMessageSummary,
	CancelledSessionQuestion,
	SessionSummary,
	UpdateSessionQuestionMetadata,
} from "../../shared/session-model.js";

/**
 * Server-owned dependencies the chat routes touch: session-metadata helpers
 * and queue/persistence utilities shared with the channel wiring that stays
 * in server.ts. Injected so the route bodies stay verbatim.
 */
export interface ChatRouteContext {
	workspaceRegistry: WorkspaceRegistry;
	dataDir: string;
	paths: RuntimePaths;
	sessionFileFromId: (sessionDir: string, id: string) => string | null;
	releaseQueueFromQuestionBlockedTurn: (sessionId: string) => void;
	getQueueBlocker?: () => { sessionId: string; turnId: string; questionPending: boolean } | null;
	updateSessionQuestionMetadata: UpdateSessionQuestionMetadata;
	recordCurrentSessionChannel: (channel: SessionChannel, explicitSessionId?: string, options?: { setOriginIfEmpty?: boolean }) => void;
	maybeAutoGenerateTopic: (sessionId: string) => void;
	parseSessionFile: (filePath: string) => { summary: SessionSummary; messages: SessionMessageSummary[] } | null;
	parseSessionFileAsync?: (filePath: string) => Promise<{ summary: SessionSummary; messages: SessionMessageSummary[] } | null>;
	parseSessionSummaryAsync?: (filePath: string) => Promise<CachedSessionSummary | null>;
	sessionRevision: (filePath: string) => string;
	sessionRevisionAsync?: (filePath: string) => Promise<string>;
}

/**
 * Persist inline chat images (base64 data URLs from the web UI) to a
 * workspace-local `.chat-images/` directory so file-path-based tools
 * (`ocr_image`, `parse_document`) can read them. Returns workspace-relative
 * paths. When the chat model cannot natively recognize images, the agent is
 * steered (via the system prompt) to call `ocr_image` with these paths.
 */
async function fileExistsAsync(filePath: string): Promise<boolean> {
	try {
		await stat(filePath);
		return true;
	} catch {
		return false;
	}
}

async function persistInlineImagesAsync(images: Array<{ data: string; mimeType: string }>, workspaceRoot: string): Promise<string[]> {
	if (images.length === 0) return [];
	// `.chat-images` is agent-writable like the rest of the workspace — if it
	// (or an ancestor) is a symlink escaping the workspace, pasted images would
	// be written to a host directory. Fail closed and just skip persistence.
	const chatImagesDir = await resolveContainedPathAsync(workspaceRoot, ".chat-images");
	if (!chatImagesDir) {
		logger.warn({ workspaceRoot }, "skipping inline image persistence: .chat-images escapes the workspace");
		return [];
	}
	try {
		await mkdir(chatImagesDir, { recursive: true });
	} catch (err) {
		logger.warn({ err }, "failed to create .chat-images dir");
		return [];
	}
	const timestamp = Date.now();
	const paths: string[] = [];
	await Promise.all(images.map(async (img, idx) => {
		const ext = mimeTypeToExtension(img.mimeType);
		const filename = `${timestamp}-${idx}${ext}`;
		const filePath = join(chatImagesDir, filename);
		try {
			await writeFile(filePath, Buffer.from(img.data, "base64"));
			paths[idx] = `.chat-images/${filename}`;
		} catch (err) {
			logger.warn({ err, filename }, "failed to persist inline image");
		}
	}));
	return paths.filter((p): p is string => Boolean(p));
}

function mimeTypeToExtension(mimeType: string): string {
	switch (mimeType) {
		case "image/png": return ".png";
		case "image/jpeg": return ".jpg";
		case "image/gif": return ".gif";
		case "image/webp": return ".webp";
		case "image/tiff": return ".tiff";
		case "image/bmp": return ".bmp";
		default: return ".png";
	}
}

/**
 * Build the fallback prompt variant carrying the saved-image path hint, so
 * the agent knows which files to pass to `ocr_image` / `parse_document`.
 * Only sent when the model can't natively see images (text-only model or a
 * rejected native payload) — vision-capable turns receive the raw prompt so
 * they aren't steered toward `ocr_image`.
 *
 * The prefix format is owned by `server/upload-prefix.ts`
 * (UPLOADED_IMAGES_PREFIX_PATTERN), which strips it back out when deriving
 * session titles — keep the two in sync when changing the format.
 */
function prependImagePathsHint(prompt: string, imagePaths: string[]): string {
	if (imagePaths.length === 0) return prompt;
	const list = imagePaths.map((p) => `- ${p}`).join("\n");
	return (
		`[用户本轮上传了 ${imagePaths.length} 张图片，已保存到工作区：\n${list}\n` +
		`如果需要识别图片中的文字（当前模型可能不支持图片识别），请调用 ocr_image 工具并传入上述路径。]\n\n${prompt}`
	);
}

function recordAgentCommandIfPresent(dataDir: string, sessionId: string, prompt: string): void {
	const expandedContent = expandInnoSlashCommand(prompt);
	if (!expandedContent) return;
	recordSessionAgentCommand(dataDir, sessionId, {
		commandContent: prompt,
		expandedContent,
	});
}

interface TraceSkillInfo {
	name: string;
	description?: string;
	path?: string;
	source?: string;
}

function traceSkillInfo(value: unknown, sourceFallback?: string): TraceSkillInfo | null {
	if (!value || typeof value !== "object") return null;
	const skill = value as Record<string, unknown>;
	const sourceInfo = skill.sourceInfo && typeof skill.sourceInfo === "object"
		? skill.sourceInfo as Record<string, unknown>
		: undefined;
	if (typeof skill.name !== "string" || !skill.name) return null;
	return {
		name: skill.name,
		description: typeof skill.description === "string" ? skill.description : undefined,
		path: typeof skill.filePath === "string"
			? skill.filePath
			: typeof skill.path === "string"
				? skill.path
				: typeof skill.location === "string" ? skill.location : undefined,
		source: typeof skill.source === "string"
			? skill.source
			: typeof sourceInfo?.source === "string" ? sourceInfo.source : sourceFallback,
	};
}

async function loadedSkillsForTraceAsync(workspaceRoot: string): Promise<TraceSkillInfo[]> {
	const skills: TraceSkillInfo[] = [];
	try {
		const loaded = getLoadedSkills().skills;
		if (Array.isArray(loaded)) {
			for (const skill of loaded) {
				const info = traceSkillInfo(skill, "global");
				if (info) skills.push(info);
			}
		}
	} catch {
		// Skill diagnostics are optional UI metadata and must not block a turn.
	}
	try {
		const privateSkillsDir = join(workspaceRoot, ".skills");
		const dirStat = await stat(privateSkillsDir).catch(() => null);
		if (dirStat?.isDirectory()) {
			const privateSkills = loadSkillsFromDir({ dir: privateSkillsDir, source: "workspace" }).skills;
			for (const skill of privateSkills) {
				const info = traceSkillInfo(skill, "workspace");
				if (info) skills.push(info);
			}
		}
	} catch {
		// Private skill discovery is best-effort, matching prompt construction.
	}
	const byName = new Map<string, TraceSkillInfo>();
	for (const skill of skills) byName.set(skill.name, skill);
	return Array.from(byName.values());
}

function explicitSkillEvent(prompt: string, skills: TraceSkillInfo[]): unknown | null {
	const match = prompt.trim().match(/^\/skill:([^\s]+)(?:\s+([\s\S]+))?$/);
	if (!match) return null;
	const skillName = match[1]!;
	const loaded = skills.find((skill) => skill.name === skillName);
	return {
		type: "skill_invoked",
		skillName,
		args: match[2]?.trim() || undefined,
		source: loaded?.source,
		path: loaded?.path,
		description: loaded?.description,
	};
}

async function readSessionBaselineAsync(
	ctx: Pick<ChatRouteContext, "parseSessionFile" | "parseSessionSummaryAsync" | "sessionRevision" | "sessionRevisionAsync">,
	filePath: string,
): Promise<{ messageCount: number; revision: string }> {
	if (ctx.parseSessionSummaryAsync) {
		const cached = await ctx.parseSessionSummaryAsync(filePath);
		if (cached) {
			return { messageCount: cached.messageCount, revision: cached.revision };
		}
		const revision = ctx.sessionRevisionAsync
			? await ctx.sessionRevisionAsync(filePath)
			: ctx.sessionRevision(filePath);
		return { messageCount: 0, revision };
	}
	return {
		messageCount: ctx.parseSessionFile(filePath)?.messages.length ?? 0,
		revision: ctx.sessionRevision(filePath),
	};
}

function evaluateTurnPersistence(
	parsed: { messages: SessionMessageSummary[] } | null,
	revision: string,
	state: SessionStreamState,
	outcome: PromptRunOutcome,
): StreamPersistence {
	if (!parsed) return { persisted: false, finalSessionRevision: revision };
	const structurallyComplete = hasCompleteTurnAfterBaseline(
		parsed.messages,
		state.baselineMessageCount,
	);
	const revisionChanged = revision !== state.baselineSessionRevision;
	const persisted = structurallyComplete && revisionChanged && parsed.messages.length > state.baselineMessageCount;
	if (!persisted) {
		logger.error({
			sessionId: state.sessionId,
			turnId: state.turnId,
			outcome: outcome.type,
			baselineMessageCount: state.baselineMessageCount,
			finalMessageCount: parsed.messages.length,
			baselineSessionRevision: state.baselineSessionRevision,
			finalSessionRevision: revision,
		}, "chat turn persistence confirmation failed");
	}
	return {
		persisted,
		finalMessageCount: parsed.messages.length,
		finalSessionRevision: revision,
	};
}

function evaluateCompactionPersistence(
	parsed: { messages: SessionMessageSummary[] } | null,
	revision: string,
	state: SessionStreamState,
	notification: string,
): StreamPersistence {
	const latest = parsed?.messages.at(-1);
	const persisted = Boolean(
		parsed && revision !== state.baselineSessionRevision &&
		latest?.role === "assistant" && latest.content === notification,
	);
	if (!persisted) {
		logger.error({ sessionId: state.sessionId, turnId: state.turnId }, "compaction persistence confirmation failed");
	}
	return {
		persisted,
		finalMessageCount: parsed?.messages.length,
		finalSessionRevision: revision,
	};
}

/** Compaction replaces history, so normal user/assistant turn-count checks do not apply. */
export function confirmCompactionPersistence(
	parseSessionFile: ChatRouteContext["parseSessionFile"],
	sessionRevision: ChatRouteContext["sessionRevision"],
	state: SessionStreamState,
	sessionPath: string,
	notification: string,
): StreamPersistence {
	return evaluateCompactionPersistence(
		parseSessionFile(sessionPath),
		sessionRevision(sessionPath),
		state,
		notification,
	);
}

/**
 * /api/chat* route domain: non-streaming chat, question-response, abort,
 * status, SSE event replay, and the SSE streaming turn. Returns true when
 * the request was handled. Extracted verbatim from server.ts during the P2
 * route split — behavior unchanged.
 */
export async function handleChatRoutes(
	req: HttpReq,
	res: ServerResponse,
	method: string,
	url: string,
	ctx: ChatRouteContext,
): Promise<boolean> {
	const {
		workspaceRegistry,
		dataDir,
		paths,
		sessionFileFromId,
		releaseQueueFromQuestionBlockedTurn,
		getQueueBlocker,
		updateSessionQuestionMetadata,
		recordCurrentSessionChannel,
		maybeAutoGenerateTopic,
		parseSessionFile,
		parseSessionFileAsync,
		parseSessionSummaryAsync,
		sessionRevision,
		sessionRevisionAsync,
	} = ctx;

	const resolveParsedSession = (filePath: string) =>
		parseSessionFileAsync ? parseSessionFileAsync(filePath) : Promise.resolve(parseSessionFile(filePath));
	const resolveSessionRevision = (filePath: string) =>
		sessionRevisionAsync ? sessionRevisionAsync(filePath) : Promise.resolve(sessionRevision(filePath));

	// --- Chat API ---
	if (method === "POST" && url === "/api/chat") {
		const body = (await readBody(req)) as Record<string, unknown>;
		const prompt = body.prompt as string | undefined;
		if (!prompt) {
			json(res, 400, { error: "Missing prompt" });
			return true;
		}
		const rawImages = Array.isArray(body.images) ? body.images : [];
		const images = rawImages
			.filter((img): img is { data: string; mimeType: string } =>
				img && typeof img.data === "string" && typeof img.mimeType === "string")
			.map((img) => ({ type: "image" as const, data: img.data, mimeType: img.mimeType }));
		const requestedSessionId = typeof body.sessionId === "string" ? body.sessionId : null;
		const imageSessionId = requestedSessionId || getCurrentSessionId();
		const imageWorkspaceId = workspaceRegistry.getSessionWorkspaceId(imageSessionId);
		const imageWorkspaceRoot = workspaceRegistry.resolveWorkspaceDir(imageWorkspaceId) ?? paths.workspaceDir;
		const imagePaths = await persistInlineImagesAsync(images, imageWorkspaceRoot);
		recordWorkspaceFileAccess(dataDir, {
			sessionId: imageSessionId,
			workspaceId: imageWorkspaceId,
			workspaceRoot: imageWorkspaceRoot,
			paths: imagePaths,
			access: "write",
		});
		// Sent only when the images can't reach the model natively (text-only
		// model or provider rejection); vision turns get the raw prompt so
		// they aren't steered toward ocr_image.
		const imageFallbackPrompt = prependImagePathsHint(prompt, imagePaths);
		recordAgentCommandIfPresent(dataDir, imageSessionId, prompt);
		// Structured attachments: validate every referenced path against the
		// target workspace and prepare the model-visible context block. The
		// persisted prompt text stays untouched (pi-runner appends the block
		// via transformContext only).
		const parsedAttachments = parseChatAttachments(body.attachments);
		const attachments = parsedAttachments ? await validateChatAttachmentsAsync(parsedAttachments, imageWorkspaceRoot) : null;
		const attachmentContext = attachments ? buildAttachmentContext(attachments) : "";
		if (attachments) {
			recordSessionAttachments(dataDir, imageSessionId, {
				promptContent: prompt,
				attachments,
				timestamp: Date.now(),
				workspaceId: imageWorkspaceId,
			});
			recordWorkspaceAttachmentActivity(dataDir, {
				sessionId: imageSessionId,
				workspaceId: imageWorkspaceId,
				workspaceRoot: imageWorkspaceRoot,
				attachments,
			});
		}
		// Use atomic switch+prompt when a specific session is requested.
		let output: string;
		try {
			if (requestedSessionId) {
				const sessionPath = sessionFileFromId(join(dataDir, "sessions"), requestedSessionId);
				if (sessionPath && (await fileExistsAsync(sessionPath))) {
					output = await getAgentExecutor().runPromptInSession(sessionPath, prompt, images.length ? images : undefined, imageFallbackPrompt, attachmentContext || undefined);
				} else {
					output = await runPromptSerialized(prompt, images.length ? images : undefined, imageFallbackPrompt, attachmentContext || undefined);
				}
			} else {
				output = await runPromptSerialized(prompt, images.length ? images : undefined, imageFallbackPrompt, attachmentContext || undefined);
			}
		} catch (err) {
			logger.error({ err, sessionId: requestedSessionId }, "Non-streaming chat LLM call failed");
			json(res, 500, { error: err instanceof Error ? err.message : "LLM API call failed" });
			return true;
		}
		recordCurrentSessionChannel("web", requestedSessionId || undefined, { setOriginIfEmpty: true });
		maybeAutoGenerateTopic(requestedSessionId || getCurrentSessionId());
		json(res, 200, { response: output });
		return true;
	}

	// --- Question response (from web UI) ---
	if (method === "POST" && url === "/api/chat/question-response") {
		const body = (await readBody(req)) as Record<string, unknown>;
		const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
		const turnId = typeof body.turnId === "string" ? body.turnId : "";
		const questionId = typeof body.questionId === "string" ? body.questionId : "";
		const result = body.result as QuestionBridgeResult | undefined;
		if (!sessionId || !turnId || !questionId || !result) {
			json(res, 400, { error: "Missing sessionId, turnId, questionId or result" });
			return true;
		}
		const status = questionBridge.respond({ sessionId, turnId, questionId, result });
		if (status === "not_found") {
			const anchorEntryId = typeof body.anchorEntryId === "string" && body.anchorEntryId.length <= 128
				? body.anchorEntryId || undefined
				: undefined;
			let expired = false;
			let cancelledQuestion: CancelledSessionQuestion | undefined;
			await updateSessionQuestionMetadata((questionMeta) => {
				const questions = questionMeta[sessionId];
				const persisted = questions?.pending;
				const matches = (question: { questionId: string; turnId: string }) =>
					question.questionId === questionId && question.turnId === turnId;
				if (result.cancelled) cancelledQuestion = questions?.cancelled?.find(matches);
				if (cancelledQuestion || !persisted || !matches(persisted)) return questionMeta;
				expired = true;
				// Keep an answered question recoverable until its continuation is
				// accepted. Cancellation instead archives it in the same write.
				if (!result.cancelled) return questionMeta;
				cancelledQuestion = { ...persisted, anchorEntryId };
				return { ...questionMeta, [sessionId]: { cancelled: [...(questions?.cancelled ?? []), cancelledQuestion] } };
			});
			if (expired || cancelledQuestion) {
				json(res, 200, { accepted: true, expired: true, sessionId, cancelledQuestion });
				return true;
			}
		}
		json(res, status === "accepted" ? 200 : status === "scope_mismatch" || status === "already_resolved" ? 409 : 404, { accepted: status === "accepted" });
		return true;
	}

	// --- Permission response (from web UI) ---
	// Answers a parked pi-permission-system `ask` (see permission-bridge.ts).
	// Unlike question-response there is no resubmit-as-turn fallback: a denied
	// ask simply returns a teaching reason to the agent.
	if (method === "POST" && url === "/api/chat/permission-response") {
		const body = (await readBody(req)) as Record<string, unknown>;
		const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
		const turnId = typeof body.turnId === "string" ? body.turnId : "";
		const requestId = typeof body.requestId === "string" ? body.requestId : "";
		const decision = body.decision;
		const reason = typeof body.reason === "string" ? body.reason : undefined;
		const validDecision: PermissionDecision | null =
			decision === "allow_once" || decision === "allow_session" || decision === "deny" ? decision : null;
		if (!sessionId || !turnId || !requestId || !validDecision) {
			json(res, 400, { error: "Missing sessionId, turnId, requestId or a valid decision (allow_once|allow_session|deny)" });
			return true;
		}
		const status = permissionBridge.respond({ sessionId, turnId, requestId, decision: validDecision, reason });
		json(res, status === "accepted" ? 200 : status === "scope_mismatch" || status === "already_resolved" ? 409 : 404, { accepted: status === "accepted" });
		return true;
	}

	if (method === "POST" && url === "/api/chat/abort") {
		json(res, 400, { error: "Scoped abort requires sessionId and turnId" });
		return true;
	}

	const chatSteerMatch = matchRoute("POST", method, url, "/api/chat/:sessionId/:turnId/steer");
	if (chatSteerMatch) {
		const state = streamRegistry.getByTurn(chatSteerMatch.turnId);
		if (!state || state.sessionId !== chatSteerMatch.sessionId) {
			json(res, 404, { error: "Chat turn not found" });
			return true;
		}
		if (state.status !== "running") {
			json(res, 409, { error: "Chat turn is not actively running" });
			return true;
		}
		const body = (await readBody(req)) as {
			prompt?: string;
			images?: Array<{ data: string; mimeType: string }>;
		};
		const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
		const images = Array.isArray(body.images)
			? body.images.filter((img): img is { data: string; mimeType: string } =>
				Boolean(img && typeof img.data === "string" && typeof img.mimeType === "string"))
			: [];
		if (!prompt && images.length === 0) {
			json(res, 400, { error: "Missing prompt or images" });
			return true;
		}
		const imageArgs = images.length > 0
			? images.map((img) => ({ type: "image" as const, data: img.data, mimeType: img.mimeType }))
			: undefined;
		const steered = await getAgentExecutor().steerPromptForTurnToken(state.turnId, prompt, imageArgs);
		if (!steered) {
			json(res, 409, { error: "Turn is no longer active in executor" });
			return true;
		}
		streamRegistry.publishStreamEvent(state, {
			type: "turn_steered",
			prompt,
			imageCount: images.length,
		});
		json(res, 200, { ok: true, steered: true });
		return true;
	}

	const chatAbortMatch = matchRoute("POST", method, url, "/api/chat/:sessionId/:turnId/abort");
	if (chatAbortMatch) {
		const state = streamRegistry.getByTurn(chatAbortMatch.turnId);
		if (!state || state.sessionId !== chatAbortMatch.sessionId) {
			json(res, 404, { error: "Chat turn not found" });
			return true;
		}
		if (state.status !== "queued" && state.status !== "running") {
			json(res, 200, { status: state.status, cancelRequested: state.cancelRequested });
			return true;
		}
		streamRegistry.requestCancel(state);
		// Resolve a parked ask_user_question before aborting: session.abort()
		// alone cannot wake the agent loop while it awaits the question
		// promise, so the turn (and its queue slot) would stay stuck until
		// the 30-minute question timeout. unbindTurn is idempotent — the
		// onFinish unbind becomes a no-op once the binding is cleared here.
		questionBridge.unbindTurn({ sessionId: state.sessionId, turnId: state.turnId, reason: "cancelled" });
		// Same for a parked permission ask — it blocks the agent loop identically.
		permissionBridge.unbindTurn({ sessionId: state.sessionId, turnId: state.turnId, reason: "cancelled" });
		if (state.status === "running") await getAgentExecutor().abortPromptForTurnToken(state.turnId);
		json(res, 202, { status: state.status, cancelRequested: true });
		return true;
	}

	const chatStatusMatch = matchRoute("GET", method, url, "/api/chat/status/:sessionId");
	if (chatStatusMatch) {
		streamRegistry.cleanupExpiredTurns();
		const state = streamRegistry.getLatest(chatStatusMatch.sessionId);
		json(res, 200, state
			? { found: true, stream: streamRegistry.toPublicSnapshot(state) }
			: { found: false });
		return true;
	}

	if (method === "GET" && url === "/api/chat/queue") {
		streamRegistry.cleanupExpiredTurns();
		const blocker = getQueueBlocker?.() ?? null;
		const active = streamRegistry.listActive().map((state) => ({
			sessionId: state.sessionId,
			turnId: state.turnId,
			status: state.status as "queued" | "running",
			questionPending: blocker?.turnId === state.turnId
				? blocker.questionPending
				: Boolean(state.pendingQuestion),
			promptPreview: state.inputSnapshot.prompt.trim().slice(0, 80),
			createdAt: state.createdAt,
		}));
		json(res, 200, { active, completed: streamRegistry.listCompleted() });
		return true;
	}

	const chatEventsMatch = matchRoute("GET", method, url, "/api/chat/events/:id");
	if (chatEventsMatch) {
		const sessionId = chatEventsMatch.id;
		const params = new URL(url, "http://localhost").searchParams;
		const turnId = params.get("turnId") ?? "";
		const after = Number.parseInt(params.get("after") ?? "0", 10);
		if (!turnId || !Number.isFinite(after) || after < 0) {
			json(res, 400, { error: "turnId and a non-negative after value are required" });
			return true;
		}
		const state = streamRegistry.getByTurn(turnId);
		if (!state || state.sessionId !== sessionId) {
			json(res, 404, { error: "Chat turn not found" });
			return true;
		}
		res.writeHead(200, {
			"Content-Type": "text/event-stream",
			"Cache-Control": "no-cache",
			"Connection": "keep-alive",
			"X-Accel-Buffering": "no",
		});
		let ended = false;
		let unsub: () => void = () => {};
		const cleanupEvents = () => {
			ended = true;
			clearInterval(eventsHeartbeat);
			unsub();
		};
		const eventsHeartbeat = setInterval(() => {
			if (!ended) {
				try {
					res.write(": heartbeat\n\n");
					logger.debug({ sessionId }, "SSE event replay heartbeat sent");
				} catch (err) {
					logger.warn({ sessionId, err }, "SSE event replay heartbeat write failed");
					cleanupEvents();
				}
			}
		}, 15_000);
		const finishResponse = () => {
			if (ended) return;
			ended = true;
			clearInterval(eventsHeartbeat);
			res.write("data: [DONE]\n\n");
			res.end();
		};
		unsub = streamRegistry.subscribe(state, after, (envelope) => {
			if (ended) return;
			res.write(`data: ${JSON.stringify(envelope)}\n\n`);
			if (["done", "error", "aborted"].includes(envelope.event.type)) finishResponse();
		});
		if (state.terminalEventPublished && !ended) finishResponse();
		res.on("close", cleanupEvents);
		res.on("error", cleanupEvents);
		return true;
	}

	// --- Chat Streaming (SSE) ---
	if (method === "POST" && url === "/api/chat/stream") {
		const body = (await readBody(req)) as Record<string, unknown>;
		const prompt = body.prompt as string | undefined;
		const requestedSessionId = typeof body.sessionId === "string" ? body.sessionId : "";
		const clientRequestId = typeof body.clientRequestId === "string" ? body.clientRequestId : "";
		const manualCompaction = isCompactNowCommand(prompt ?? "");
		if (!prompt || !requestedSessionId || !clientRequestId) {
			json(res, 400, { error: "Missing prompt, sessionId or clientRequestId" });
			return true;
		}
		if (streamRegistry.hasActiveSessionWork(requestedSessionId)) {
			json(res, 409, { error: "Session already has an active chat turn" });
			return true;
		}
		const blocker = getQueueBlocker?.() ?? null;
		const isBlockedByOtherSession = Boolean(blocker && blocker.sessionId !== requestedSessionId);
		// An unanswered question keeps its slot. Accept normal submissions into
		// the same queue so they survive navigation and run in submission order.
		if (isBlockedByOtherSession && blocker?.questionPending && body.takeover === true) {
			releaseQueueFromQuestionBlockedTurn(requestedSessionId);
		}
		const targetSessionPath = sessionFileFromId(join(dataDir, "sessions"), requestedSessionId);
		if (!targetSessionPath || !(await fileExistsAsync(targetSessionPath))) {
			json(res, 404, { error: "Session not found" });
			return true;
		}
		const streamWorkspaceId = workspaceRegistry.getSessionWorkspaceId(requestedSessionId);
		const streamWorkspaceRoot = workspaceRegistry.resolveWorkspaceDir(streamWorkspaceId);
		if (!streamWorkspaceRoot) {
			json(res, 404, { error: "Session workspace not found" });
			return true;
		}
		const rawImages = Array.isArray(body.images) ? body.images : [];
		const images = rawImages
			.filter((img): img is { data: string; mimeType: string } =>
				img && typeof img.data === "string" && typeof img.mimeType === "string")
			.map((img) => ({ type: "image" as const, data: img.data, mimeType: img.mimeType }));
		// Persist inline images to the workspace so file-path tools (ocr_image,
		// parse_document) can read them when the chat model can't see images.
		const imagePaths = await persistInlineImagesAsync(images, streamWorkspaceRoot);
		recordWorkspaceFileAccess(dataDir, {
			sessionId: requestedSessionId,
			workspaceId: streamWorkspaceId,
			workspaceRoot: streamWorkspaceRoot,
			paths: imagePaths,
			access: "write",
		});
		// Sent only when the images can't reach the model natively (text-only
		// model or provider rejection); vision turns get the raw prompt so
		// they aren't steered toward ocr_image.
		const imageFallbackPrompt = prependImagePathsHint(prompt, imagePaths);
		const imageArgs = images.length ? images : undefined;
		// Structured attachments (bubble bindings + loose files): validated
		// against the session workspace; the model sees them as a context block
		// appended via transformContext while the persisted prompt stays raw.
		const parsedStreamAttachments = parseChatAttachments(body.attachments);
		const streamAttachments = parsedStreamAttachments
			? await validateChatAttachmentsAsync(parsedStreamAttachments, streamWorkspaceRoot)
			: null;
		const attachmentContext = streamAttachments ? buildAttachmentContext(streamAttachments) : "";
		const baseline = await readSessionBaselineAsync({
			parseSessionFile,
			parseSessionSummaryAsync,
			sessionRevision,
			sessionRevisionAsync,
		}, targetSessionPath);
		let state: SessionStreamState;
		try {
			state = streamRegistry.createTurn({
				sessionId: requestedSessionId,
				clientRequestId,
				workspaceId: streamWorkspaceId,
				workspaceRoot: streamWorkspaceRoot,
				inputSnapshot: {
					prompt,
					submittedAt: new Date().toISOString(),
					images: imagePaths.map((workspacePath, index) => ({ mimeType: images[index]?.mimeType ?? "image/png", workspacePath })),
					attachments: streamAttachments ?? undefined,
				},
				baselineMessageCount: baseline.messageCount,
				baselineSessionRevision: baseline.revision,
			});
		} catch {
			json(res, 409, { error: "Session already has an active chat turn" });
			return true;
		}
		if (typeof body.restoredQuestionId === "string") {
			try {
				await updateSessionQuestionMetadata((questionMeta) => {
					const questions = questionMeta[requestedSessionId];
					if (questions?.cancelled?.some((question) => question.questionId === body.restoredQuestionId)) {
						throw new HttpError(409, "This questionnaire was already cancelled");
					}
					return questions?.pending?.questionId === body.restoredQuestionId
						? withoutPendingSessionQuestion(questionMeta, requestedSessionId)
						: questionMeta;
				});
			} catch (error) {
				// Release the reserved stream slot if the cancellation wins the
				// metadata transaction or the pending record cannot be cleared.
				const message = error instanceof HttpError ? error.message : "Could not update the restored questionnaire";
				streamRegistry.finishTurn(state, "aborted", { type: "aborted", message }, { persisted: false });
				if (!(error instanceof HttpError)) logger.warn("Failed to accept restored questionnaire");
				json(res, error instanceof HttpError ? error.statusCode : 500, { error: message });
				return true;
			}
		}
		// Accepted — record sidecar metadata for the session-detail merge. Even
		// if this turn later fails, an unmatched entry is inert.
		recordAgentCommandIfPresent(dataDir, requestedSessionId, prompt);
		if (streamAttachments) {
			recordSessionAttachments(dataDir, requestedSessionId, {
				promptContent: prompt,
				attachments: streamAttachments,
				timestamp: Date.now(),
				workspaceId: streamWorkspaceId,
			});
			recordWorkspaceAttachmentActivity(dataDir, {
				sessionId: requestedSessionId,
				workspaceId: streamWorkspaceId,
				workspaceRoot: streamWorkspaceRoot,
				attachments: streamAttachments,
			});
		}
		streamRegistry.publishStreamEvent(state, {
			type: "stream_state",
			status: "queued",
			...(isBlockedByOtherSession && blocker && !blocker.questionPending ? { blocking: blocker } : {}),
		});

		res.writeHead(200, {
			"Content-Type": "text/event-stream",
			"Cache-Control": "no-cache",
			"Connection": "keep-alive",
			"X-Accel-Buffering": "no",
		});

		let disconnected = false;
		let responseEnded = false;
		let unsubscribeResponse: () => void = () => {};
		const cleanupStreamResponse = () => {
			disconnected = true;
			clearInterval(heartbeatInterval);
			unsubscribeResponse();
		};

		const heartbeatInterval = setInterval(() => {
			if (!disconnected && !responseEnded) {
				try {
					res.write(": heartbeat\n\n");
					logger.debug({ sessionId: requestedSessionId, turnId: state.turnId }, "SSE heartbeat sent");
				} catch (err) {
					logger.warn({ sessionId: requestedSessionId, turnId: state.turnId, err }, "SSE heartbeat write failed");
					cleanupStreamResponse();
				}
			}
		}, 15_000);
		const finishResponse = () => {
			if (responseEnded || disconnected) return;
			responseEnded = true;
			clearInterval(heartbeatInterval);
			res.write("data: [DONE]\n\n");
			res.end();
		};
		unsubscribeResponse = streamRegistry.subscribe(state, 0, (envelope) => {
			if (disconnected || responseEnded) return;
			res.write(`data: ${JSON.stringify(envelope)}\n\n`);
			if (["done", "error", "aborted"].includes(envelope.event.type)) finishResponse();
		});
		res.on("close", cleanupStreamResponse);
		res.on("error", cleanupStreamResponse);

		let workspaceChangeMonitor: ReturnType<typeof createWorkspaceChangeMonitor> = null;
		const closeWorkspaceChangeMonitor = () => {
			try {
				workspaceChangeMonitor?.close();
			} catch (err) {
				logger.warn({ err }, "failed to close workspace change monitor");
			}
		};

		// Track whether the model API surfaced an error this turn. The PI SDK
		// does NOT throw on model API errors (e.g. HTTP 413 from an over-long
		// context) — it converts them into a terminal assistant message with
		// stopReason "error" + errorMessage, delivered via message_end. If we
		// don't forward that, runPromptStreaming resolves with empty text and
		// the UI shows nothing. So we detect it here and emit an error event.
		let promptStartTime = 0;
		const onEvent = (event: import("@earendil-works/pi-coding-agent").AgentSessionEvent) => {
			// Logging regardless of aborted state
			switch (event.type) {
				case "message_update": {
					const ev = event.assistantMessageEvent;
					if (ev.type === "error") {
						const errorMsg = ev.error.errorMessage || `LLM API error (stopReason: ${ev.error.stopReason})`;
						logger.error({ errorMessage: errorMsg, stopReason: ev.error.stopReason, elapsedMs: Date.now() - promptStartTime }, "LLM API stream error event");
					}
					break;
				}
				case "message_end": {
					const msg = event.message;
					if (
						msg && typeof msg === "object" && "stopReason" in msg &&
						(msg as { stopReason?: string }).stopReason === "error"
					) {
						const detail = (msg as { errorMessage?: string }).errorMessage;
						const errorMsg = detail || "The model request failed.";
						logger.error({ stopReason: "error", errorMessage: errorMsg, message: msg, elapsedMs: Date.now() - promptStartTime }, "Model request failed (message_end stopReason=error)");
					}
					break;
				}
				case "tool_execution_start":
					workspaceChangeMonitor?.noteToolStart?.();
					logger.info(
						{ toolName: event.toolName, toolCallId: event.toolCallId },
						"tool call started: %s", event.toolName,
					);
					break;
				case "tool_execution_update":
					// Partial tool output is forwarded to the stream registry below.
					// Do not report these normal progress events as unhandled.
					break;
				case "tool_execution_end":
					workspaceChangeMonitor?.noteToolEnd(event.toolCallId, event.toolName);
					if (event.isError) {
						const errText = Array.isArray(event.result?.content)
							? event.result.content.map((c: { text?: string }) => c.text ?? "").join(" ").slice(0, 500)
							: String(event.result?.content ?? "").slice(0, 500);
						logger.warn(
							{ toolName: event.toolName, toolCallId: event.toolCallId, result: event.result },
							"tool call failed: %s — %s",
							event.toolName,
							errText || "(no error text)",
						);
					} else {
						logger.info(
							{ toolName: event.toolName, toolCallId: event.toolCallId },
							"tool call completed: %s", event.toolName,
						);
					}
					break;
				case "auto_retry_start":
					logger.warn({ attempt: event.attempt, maxAttempts: event.maxAttempts, delayMs: event.delayMs, errorMessage: event.errorMessage, elapsedMs: Date.now() - promptStartTime }, "LLM API call failed, auto-retrying...");
					break;
				case "auto_retry_end":
					if (!event.success) {
						logger.error({ finalError: event.finalError, elapsedMs: Date.now() - promptStartTime }, "LLM API auto-retry failed");
					}
					break;
				default:
					logger.info({ eventType: (event as { type?: string }).type }, "unhandled SSE event type: %s", (event as { type?: string }).type);
					break;
			}

			// Convert to an SSE event and publish to broadcaster + live client.
			const sseEvent = piEventToSseEvent(event);
			if (sseEvent) {
				const piEventType = event.type === "message_update" && event.assistantMessageEvent?.type
					? event.assistantMessageEvent.type
					: event.type;
				const normalizedEvent = sseEvent as { type: string; [key: string]: unknown };
				streamRegistry.publishStreamEvent(state, { ...normalizedEvent, piEventType });
			}
		};

		promptStartTime = Date.now();
		try {
			const executor = getAgentExecutor();
			const concurrentTurn = executor.mode === "worker-pool";
			const runTurnFn = manualCompaction
				? executor.runManualCompactionInSession.bind(executor)
				: executor.runPromptStreamingInSession.bind(executor);
			await runTurnFn(targetSessionPath, prompt, onEvent, imageArgs, {
				token: state.turnId,
				shouldStart: () => !state.cancelRequested,
				isCancellationRequested: () => state.cancelRequested,
				onStart: async () => {
					// Refresh the baseline once this turn actually acquires the session slot,
					// so messages written while queued (e.g. channel/scheduler/non-streaming)
					// do not skew persistence checks or trace attribution.
					try {
						const freshBaseline = await readSessionBaselineAsync({
							parseSessionFile,
							parseSessionSummaryAsync,
							sessionRevision,
							sessionRevisionAsync,
						}, targetSessionPath);
						state.baselineMessageCount = freshBaseline.messageCount;
						state.baselineSessionRevision = freshBaseline.revision;
					} catch (err) {
						logger.warn({ err, sessionId: state.sessionId, turnId: state.turnId }, "failed to refresh session baseline on turn start");
					}
					streamRegistry.publishStreamEvent(state, { type: "stream_state", status: "running" });
					const traceSkills = await loadedSkillsForTraceAsync(streamWorkspaceRoot);
					streamRegistry.publishStreamEvent(state, {
						type: "skill_loaded",
						count: traceSkills.length,
						skills: traceSkills,
					});
					const skillEvent = explicitSkillEvent(prompt, traceSkills);
					if (skillEvent) streamRegistry.publishStreamEvent(state, skillEvent as { type: string });
					questionBridge.bindTurn({
						sessionId: state.sessionId,
						turnId: state.turnId,
						emit: (event) => streamRegistry.publishStreamEvent(state, event),
						timeoutMs: 30 * 60_000,
					}, { concurrent: concurrentTurn });
					permissionBridge.bindTurn({
						sessionId: state.sessionId,
						turnId: state.turnId,
						emit: (event) => streamRegistry.publishStreamEvent(state, event),
						timeoutMs: 30 * 60_000,
					}, { concurrent: concurrentTurn });
					workspaceChangeMonitor = createWorkspaceChangeMonitor(streamWorkspaceRoot, (event) => {
						const changeEvent = event as { type?: string; changes?: Array<{ path?: unknown }> };
						if ((event as { truncated?: unknown }).truncated === true) {
							markWorkspaceTrackingIncomplete(dataDir, state.sessionId);
						}
						const paths = (changeEvent.changes ?? [])
							.map((change) => typeof change.path === "string" ? change.path : "")
							.filter(Boolean);
						if (paths.length > 0) {
							recordWorkspaceFileAccess(dataDir, {
								sessionId: state.sessionId,
								workspaceId: state.workspaceId,
								workspaceRoot: state.workspaceRoot,
								paths,
								access: "write",
							});
						}
						streamRegistry.publishStreamEvent(state, { ...event as { type: string }, workspaceId: state.workspaceId });
					});
				},
				onFinish: async (outcome) => {
					if (!manualCompaction && outcome.type === "aborted" && outcome.reason === "cancelled_before_start") {
						executor.persistCancelledQueuedTurn(prompt, state.sessionId, imageArgs);
					} else if (!manualCompaction && outcome.type !== "completed") {
						executor.persistPendingUserTurn(state.sessionId);
					}
					// Parse the session file once and reuse the parsed messages for both
					// persistence confirmation and trace sidecar attribution.
					const needsParseAfterTurn = !manualCompaction || outcome.type === "completed";
					const [parsedAfterTurn, revisionAfterTurn] = await Promise.all([
						needsParseAfterTurn ? resolveParsedSession(targetSessionPath) : Promise.resolve(null),
						resolveSessionRevision(targetSessionPath),
					]);
					const persistence = manualCompaction && outcome.type === "completed"
						? evaluateCompactionPersistence(parsedAfterTurn, revisionAfterTurn, state, outcome.fullText)
						: manualCompaction
							? { persisted: false, finalSessionRevision: revisionAfterTurn }
							: evaluateTurnPersistence(parsedAfterTurn, revisionAfterTurn, state, outcome);
					questionBridge.unbindTurn({ sessionId: state.sessionId, turnId: state.turnId, reason: outcome.type });
					permissionBridge.unbindTurn({ sessionId: state.sessionId, turnId: state.turnId, reason: outcome.type });
					closeWorkspaceChangeMonitor();
					workspaceChangeMonitor = null;
					recordCurrentSessionChannel("web", state.sessionId, { setOriginIfEmpty: true });
					if (outcome.type === "completed" && persistence.persisted) {
						streamRegistry.finishTurn(state, "completed", { type: "done", fullText: outcome.fullText }, persistence);
						if (!manualCompaction) maybeAutoGenerateTopic(state.sessionId);
					} else if (outcome.type === "completed") {
						streamRegistry.finishTurn(state, "error", { type: "error", message: "Final chat history could not be confirmed.", code: "persistence_confirmation_failed" }, persistence);
					} else if (outcome.type === "aborted") {
						const message = outcome.reason === "cancelled"
							? "Stopped by user"
							: `Prompt aborted: ${outcome.reason}`;
						streamRegistry.finishTurn(state, "aborted", { type: "aborted", message }, persistence);
					} else {
						const message = outcome.error instanceof Error ? outcome.error.message : "Unknown error";
						if (state.status === "queued") {
							streamRegistry.finishTurn(state, "aborted", { type: "aborted", message: `Prompt failed before start: ${message}` }, persistence);
						} else {
							streamRegistry.finishTurn(state, "error", { type: "error", message }, persistence);
						}
					}
					// Record the trace after the terminal event is published so historical
					// messages can distinguish a normal completion from an abort or error.
					if (persistence.persisted && state.history.length > 0) {
						try {
							const persistedMessages = parsedAfterTurn?.messages ?? [];
							const assistantIndex = manualCompaction
								? persistedMessages.length - 1
								: resolveTurnAssistantIndex(persistedMessages, state.baselineMessageCount);
							const assistantMessage = persistedMessages[assistantIndex];
							const traceHistory = outcome.type === "completed"
								&& !state.history.some((env) => env.event?.type === "done")
								? [
									...state.history,
									{
										eventId: state.lastEventId + 1,
										sessionId: state.sessionId,
										turnId: state.turnId,
										clientRequestId: state.clientRequestId,
										traceId: state.turnId,
										occurredAt: state.finishedAt ?? new Date().toISOString(),
										event: { type: "done", fullText: outcome.fullText ?? "" },
									},
								]
								: state.history;
							recordSessionTrace(dataDir, state.sessionId, {
								assistantIndex,
								turnBaselineIndex: state.baselineMessageCount,
								assistantMessageId: assistantMessage?.role === "assistant" ? assistantMessage.entryId : undefined,
								startedAt: state.startedAt,
								finishedAt: state.finishedAt ?? new Date().toISOString(),
								workspaceId: state.workspaceId,
								events: traceHistory,
							});
						} catch (err) {
							// Trace is observability metadata. Never turn a successful PI
							// response into a failed chat turn because the sidecar is unwritable.
							logger.warn({ err, sessionId: state.sessionId, turnId: state.turnId }, "chat trace sidecar write failed");
						}
					}
				},
				onFinalizeFailure: async (outcome, error) => {
					try {
						logger.error({ error, outcome: outcome.type, sessionId: state.sessionId, turnId: state.turnId }, "chat turn finalization failed");
					} catch {
						// Observability must not block the forced terminal path.
					}
					try {
						questionBridge.unbindTurn({ sessionId: state.sessionId, turnId: state.turnId, reason: "finalization_failed" });
					} catch {
						// Continue to the unique terminal event even if question cleanup fails.
					}
					try {
						permissionBridge.unbindTurn({ sessionId: state.sessionId, turnId: state.turnId, reason: "finalization_failed" });
					} catch {
						// Continue to the unique terminal event even if permission cleanup fails.
					}
					try {
						closeWorkspaceChangeMonitor();
					} catch {
						// Continue to the unique terminal event even if monitor cleanup fails.
					}
					workspaceChangeMonitor = null;
					if (!state.terminalEventPublished) {
						const message = error instanceof Error ? error.message : "Finalization failed";
						if (state.status === "queued") {
							streamRegistry.finishTurn(state, "aborted", { type: "aborted", message: `Prompt failed before start: ${message}` }, { persisted: false });
						} else {
							streamRegistry.finishTurn(state, "error", { type: "error", message, code: "finalization_failed" }, { persisted: false });
						}
					}
				},
			}, streamWorkspaceRoot, imageFallbackPrompt, attachmentContext || undefined);
		} catch (err) {
			logger.error({ err, sessionId: state.sessionId, turnId: state.turnId }, "SSE chat turn failed");
		} finally {
			clearInterval(heartbeatInterval);
			closeWorkspaceChangeMonitor();
			unsubscribeResponse();
			streamRegistry.cleanupExpiredTurns();
		}
		finishResponse();
		return true;
	}

	return false;
}
