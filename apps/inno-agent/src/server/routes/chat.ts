import type { IncomingMessage as HttpReq, ServerResponse } from "node:http";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getAgentExecutor } from "../../agent/executor.js";
import { getTurnOrchestrator, TurnConflictError } from "../../agent/turn-orchestrator.js";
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
import { hasChatAttachments } from "../../shared/attachments.js";
import { buildInlineSkillsContextAsync, extractSkillInvocations } from "../../shared/inline-skills.js";
import { recordSessionTrace } from "../trace-store.js";
import {
	markWorkspaceTrackingIncomplete,
	recordWorkspaceAttachmentActivity,
	recordWorkspaceFileAccess,
} from "../workspace-activity-store.js";
import { HttpError, json, matchRoute, parseValidatedBody } from "../http-helpers.js";
import {
	ChatRequestSchema,
	ChatSteerRequestSchema,
	ChatStreamRequestSchema,
	PermissionResponseRequestSchema,
	QuestionResponseRequestSchema,
} from "../route-schemas.js";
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

function explicitSkillEvents(prompt: string, skills: TraceSkillInfo[]): Array<{ type: string; [key: string]: unknown }> {
	const trimmed = prompt.trim();
	const leadingMatch = trimmed.match(/^\/skill:([^\s]+)(?:\s+([\s\S]+))?$/);
	const invocations = extractSkillInvocations(trimmed);
	return invocations.map((invocation) => {
		const loaded = skills.find((skill) => skill.name === invocation.name);
		return {
			type: "skill_invoked",
			skillName: invocation.name,
			args: invocation.atStart ? (leadingMatch?.[2]?.trim() || undefined) : undefined,
			source: loaded?.source,
			path: loaded?.path,
			description: loaded?.description,
		};
	});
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
		const body = await parseValidatedBody(req, res, ChatRequestSchema);
		if (!body) return true;
		const prompt = body.prompt;
		if (!prompt) {
			json(res, 400, { error: "Missing prompt" });
			return true;
		}
		const rawImages = body.images ?? [];
		const images = rawImages
			.filter((img): img is { data: string; mimeType: string } =>
				Boolean(img && typeof (img as { data?: unknown }).data === "string" && typeof (img as { mimeType?: unknown }).mimeType === "string"))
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
		const effectiveAttachments = hasChatAttachments(attachments) ? attachments : null;
		const nonStreamSkills = extractSkillInvocations(prompt).length > 0
			? await loadedSkillsForTraceAsync(imageWorkspaceRoot)
			: [];
		const inlineSkillsContext = await buildInlineSkillsContextAsync(prompt, nonStreamSkills);
		const attachmentContext = [
			effectiveAttachments ? buildAttachmentContext(effectiveAttachments) : "",
			inlineSkillsContext,
		].filter(Boolean).join("\n\n");
		if (effectiveAttachments) {
			recordSessionAttachments(dataDir, imageSessionId, {
				promptContent: prompt,
				attachments: effectiveAttachments,
				timestamp: Date.now(),
				workspaceId: imageWorkspaceId,
			});
			recordWorkspaceAttachmentActivity(dataDir, {
				sessionId: imageSessionId,
				workspaceId: imageWorkspaceId,
				workspaceRoot: imageWorkspaceRoot,
				attachments: effectiveAttachments,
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
		const body = await parseValidatedBody(req, res, QuestionResponseRequestSchema);
		if (!body) return true;
		const sessionId = body.sessionId ?? "";
		const turnId = body.turnId ?? "";
		const questionId = body.questionId ?? "";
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
		const body = await parseValidatedBody(req, res, PermissionResponseRequestSchema);
		if (!body) return true;
		const sessionId = body.sessionId ?? "";
		const turnId = body.turnId ?? "";
		const requestId = body.requestId ?? "";
		const decision = body.decision;
		const reason = body.reason;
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
		const existing = streamRegistry.getByTurn(chatSteerMatch.turnId);
		if (!existing || existing.sessionId !== chatSteerMatch.sessionId) {
			json(res, 404, { error: "Chat turn not found" });
			return true;
		}
		if (existing.status !== "running") {
			json(res, 409, { error: "Chat turn is not actively running" });
			return true;
		}
		const body = await parseValidatedBody(req, res, ChatSteerRequestSchema);
		if (!body) return true;
		const prompt = (body.prompt ?? "").trim();
		const images = (body.images ?? []).filter((img): img is { data: string; mimeType: string } =>
			Boolean(img && typeof (img as { data?: unknown }).data === "string" && typeof (img as { mimeType?: unknown }).mimeType === "string"));
		const parsedSteerAttachments = parseChatAttachments(body.attachments);
		const steerWorkspaceId = existing.workspaceId ?? workspaceRegistry.getSessionWorkspaceId(chatSteerMatch.sessionId);
		const steerWorkspaceRoot = existing.workspaceRoot ?? workspaceRegistry.resolveWorkspaceDir(steerWorkspaceId) ?? paths.workspaceDir;
		const validatedSteerAttachments = parsedSteerAttachments
			? await validateChatAttachmentsAsync(parsedSteerAttachments, steerWorkspaceRoot)
			: null;
		const steerAttachments = hasChatAttachments(validatedSteerAttachments) ? validatedSteerAttachments : null;
		if (!prompt && images.length === 0 && !steerAttachments) {
			json(res, 400, { error: "Missing prompt, images, or attachments" });
			return true;
		}
		const effectivePrompt = prompt || (steerAttachments ? "请查看附带的文件或引用内容。" : "");
		const steerSkills = extractSkillInvocations(effectivePrompt).length > 0
			? await loadedSkillsForTraceAsync(steerWorkspaceRoot)
			: [];
		// PI SDK's session.steer() does not run leading slash-skill expansion, so
		// inject both leading and mid-sentence `/skill:<name>` instructions.
		const steerInlineSkillsContext = await buildInlineSkillsContextAsync(effectivePrompt, steerSkills, { includeLeading: true });
		const steerContext = [
			steerAttachments ? buildAttachmentContext(steerAttachments) : "",
			steerInlineSkillsContext,
		].filter(Boolean).join("\n\n");
		const imageArgs = images.length > 0
			? images.map((img) => ({ type: "image" as const, data: img.data, mimeType: img.mimeType }))
			: undefined;
		const steerResult = await getTurnOrchestrator().steerTurn(
			chatSteerMatch.sessionId,
			chatSteerMatch.turnId,
			effectivePrompt,
			imageArgs,
			steerAttachments || steerContext
				? {
					attachments: steerAttachments ?? undefined,
					attachmentContext: steerContext || undefined,
				}
				: undefined,
		);
		if (steerResult.kind === "not_found") {
			json(res, 404, { error: "Chat turn not found" });
			return true;
		}
		if (steerResult.kind === "not_running") {
			json(res, 409, { error: "Chat turn is not actively running" });
			return true;
		}
		if (steerResult.kind === "executor_rejected") {
			json(res, 409, { error: "Turn is no longer active in executor" });
			return true;
		}
		recordAgentCommandIfPresent(dataDir, chatSteerMatch.sessionId, effectivePrompt);
		if (steerAttachments) {
			recordSessionAttachments(dataDir, chatSteerMatch.sessionId, {
				promptContent: effectivePrompt,
				attachments: steerAttachments,
				timestamp: Date.now(),
				workspaceId: steerWorkspaceId,
			});
			recordWorkspaceAttachmentActivity(dataDir, {
				sessionId: chatSteerMatch.sessionId,
				workspaceId: steerWorkspaceId,
				workspaceRoot: steerWorkspaceRoot,
				attachments: steerAttachments,
			});
		}
		for (const skillEvent of explicitSkillEvents(effectivePrompt, steerSkills)) {
			streamRegistry.publishStreamEvent(existing, skillEvent);
		}
		json(res, 200, { ok: true, steered: true });
		return true;
	}

	const chatAbortMatch = matchRoute("POST", method, url, "/api/chat/:sessionId/:turnId/abort");
	if (chatAbortMatch) {
		const abortResult = await getTurnOrchestrator().abortTurn(chatAbortMatch.sessionId, chatAbortMatch.turnId);
		if (abortResult.kind === "not_found") {
			json(res, 404, { error: "Chat turn not found" });
			return true;
		}
		if (abortResult.kind === "already_terminal") {
			json(res, 200, { status: abortResult.state.status, cancelRequested: abortResult.state.cancelRequested });
			return true;
		}
		json(res, 202, { status: abortResult.state.status, cancelRequested: true });
		return true;
	}

	const chatStatusMatch = matchRoute("GET", method, url, "/api/chat/status/:sessionId");
	if (chatStatusMatch) {
		streamRegistry.cleanupExpiredTurns();
		const state = streamRegistry.getLatest(chatStatusMatch.sessionId);
		if (state) {
			json(res, 200, { found: true, stream: streamRegistry.toPublicSnapshot(state) });
			return true;
		}
		// Keep `found: false` so legacy clients do not attempt to reconnect to
		// `/api/chat/events/:id` for a dead pre-restart turn, while surfacing the
		// interrupted ledger record for recovery UI / diagnostics.
		const lastInterruptedTurn = streamRegistry.getLatestInterrupted(chatStatusMatch.sessionId);
		json(res, 200, lastInterruptedTurn
			? { found: false, lastInterruptedTurn }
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
		const body = await parseValidatedBody(req, res, ChatStreamRequestSchema);
		if (!body) return true;
		const prompt = body.prompt;
		const requestedSessionId = body.sessionId ?? "";
		const clientRequestId = body.clientRequestId ?? "";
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
		const rawImages = body.images ?? [];
		const images = rawImages
			.filter((img): img is { data: string; mimeType: string } =>
				Boolean(img && typeof (img as { data?: unknown }).data === "string" && typeof (img as { mimeType?: unknown }).mimeType === "string"))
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
		const validatedStreamAttachments = parsedStreamAttachments
			? await validateChatAttachmentsAsync(parsedStreamAttachments, streamWorkspaceRoot)
			: null;
		const streamAttachments = hasChatAttachments(validatedStreamAttachments) ? validatedStreamAttachments : null;
		const streamLoadedSkills = await loadedSkillsForTraceAsync(streamWorkspaceRoot);
		const streamInlineSkillsContext = await buildInlineSkillsContextAsync(prompt, streamLoadedSkills);
		const attachmentContext = [
			streamAttachments ? buildAttachmentContext(streamAttachments) : "",
			streamInlineSkillsContext,
		].filter(Boolean).join("\n\n");
		const baseline = await readSessionBaselineAsync({
			parseSessionFile,
			parseSessionSummaryAsync,
			sessionRevision,
			sessionRevisionAsync,
		}, targetSessionPath);
		const orchestrator = getTurnOrchestrator();
		let state: SessionStreamState;
		try {
			state = orchestrator.prepareTurn({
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
		} catch (err) {
			if (err instanceof TurnConflictError) {
				json(res, 409, { error: "Session already has an active chat turn" });
				return true;
			}
			throw err;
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
				orchestrator.abortPreparedTurn(state, message);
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
		orchestrator.announceQueued(
			state,
			isBlockedByOtherSession && blocker && !blocker.questionPending ? { blocking: blocker } : undefined,
		);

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
			workspaceChangeMonitor = null;
		};

		try {
			await orchestrator.executeTrackedTurn<{ summary: SessionSummary; messages: SessionMessageSummary[] } | null>(state, {
				source: "web",
				sessionPath: targetSessionPath,
				prompt,
				images: imageArgs,
				cwdOverride: streamWorkspaceRoot,
				imageFallbackPrompt,
				attachmentContext: attachmentContext || undefined,
				manualCompaction,
				interactiveUi: true,
				rethrowOnError: false,
				rescueInterruptedTurn: true,
				hooks: {
					onPiEvent: (event) => {
						if (event.type === "tool_execution_start") {
							workspaceChangeMonitor?.noteToolStart?.();
						} else if (event.type === "tool_execution_end") {
							workspaceChangeMonitor?.noteToolEnd(event.toolCallId, event.toolName);
						}
					},
					onBeforeRunning: async (runningState) => {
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
							runningState.baselineMessageCount = freshBaseline.messageCount;
							runningState.baselineSessionRevision = freshBaseline.revision;
						} catch (err) {
							logger.warn({ err, sessionId: runningState.sessionId, turnId: runningState.turnId }, "failed to refresh session baseline on turn start");
						}
					},
					onRunningStarted: async (runningState) => {
						const traceSkills = streamLoadedSkills.length > 0
							? streamLoadedSkills
							: await loadedSkillsForTraceAsync(streamWorkspaceRoot);
						streamRegistry.publishStreamEvent(runningState, {
							type: "skill_loaded",
							count: traceSkills.length,
							skills: traceSkills,
						});
						for (const skillEvent of explicitSkillEvents(prompt, traceSkills)) {
							streamRegistry.publishStreamEvent(runningState, skillEvent);
						}
						workspaceChangeMonitor = createWorkspaceChangeMonitor(streamWorkspaceRoot, (event) => {
							const changeEvent = event as { type?: string; changes?: Array<{ path?: unknown }> };
							if ((event as { truncated?: unknown }).truncated === true) {
								markWorkspaceTrackingIncomplete(dataDir, runningState.sessionId);
							}
							const paths = (changeEvent.changes ?? [])
								.map((change) => typeof change.path === "string" ? change.path : "")
								.filter(Boolean);
							if (paths.length > 0) {
								recordWorkspaceFileAccess(dataDir, {
									sessionId: runningState.sessionId,
									workspaceId: runningState.workspaceId,
									workspaceRoot: runningState.workspaceRoot,
									paths,
									access: "write",
								});
							}
							streamRegistry.publishStreamEvent(runningState, { ...event as { type: string }, workspaceId: runningState.workspaceId });
						});
					},
					confirmPersistence: async (finishingState, outcome) => {
						// Parse the session file once and reuse the parsed messages for both
						// persistence confirmation and trace sidecar attribution.
						const needsParseAfterTurn = !manualCompaction || outcome.type === "completed";
						const [parsedAfterTurn, revisionAfterTurn] = await Promise.all([
							needsParseAfterTurn ? resolveParsedSession(targetSessionPath) : Promise.resolve(null),
							resolveSessionRevision(targetSessionPath),
						]);
						const persistence = manualCompaction && outcome.type === "completed"
							? evaluateCompactionPersistence(parsedAfterTurn, revisionAfterTurn, finishingState, outcome.fullText)
							: manualCompaction
								? { persisted: false, finalSessionRevision: revisionAfterTurn }
								: evaluateTurnPersistence(parsedAfterTurn, revisionAfterTurn, finishingState, outcome);
						return { persistence, metadata: parsedAfterTurn };
					},
					onBeforeTerminalEvent: (finishingState) => {
						closeWorkspaceChangeMonitor();
						recordCurrentSessionChannel("web", finishingState.sessionId, { setOriginIfEmpty: true });
					},
					onAfterTerminalEvent: (finishingState, outcome, persistence, parsedAfterTurn) => {
						if (outcome.type === "completed" && persistence.persisted && !manualCompaction) {
							maybeAutoGenerateTopic(finishingState.sessionId);
						}
						// Record the trace after the terminal event is published so historical
						// messages can distinguish a normal completion from an abort or error.
						if (persistence.persisted && finishingState.history.length > 0) {
							try {
								const persistedMessages = parsedAfterTurn?.messages ?? [];
								const assistantIndex = manualCompaction
									? persistedMessages.length - 1
									: resolveTurnAssistantIndex(persistedMessages, finishingState.baselineMessageCount);
								const assistantMessage = persistedMessages[assistantIndex];
								const traceHistory = outcome.type === "completed"
									&& !finishingState.history.some((env) => env.event?.type === "done")
									? [
										...finishingState.history,
										{
											eventId: finishingState.lastEventId + 1,
											sessionId: finishingState.sessionId,
											turnId: finishingState.turnId,
											clientRequestId: finishingState.clientRequestId,
											traceId: finishingState.turnId,
											occurredAt: finishingState.finishedAt ?? new Date().toISOString(),
											event: { type: "done", fullText: outcome.fullText ?? "" },
										},
									]
									: finishingState.history;
								recordSessionTrace(dataDir, finishingState.sessionId, {
									assistantIndex,
									turnBaselineIndex: finishingState.baselineMessageCount,
									assistantMessageId: assistantMessage?.role === "assistant" ? assistantMessage.entryId : undefined,
									startedAt: finishingState.startedAt,
									finishedAt: finishingState.finishedAt ?? new Date().toISOString(),
									workspaceId: finishingState.workspaceId,
									events: traceHistory,
								});
							} catch (err) {
								// Trace is observability metadata. Never turn a successful PI
								// response into a failed chat turn because the sidecar is unwritable.
								logger.warn({ err, sessionId: finishingState.sessionId, turnId: finishingState.turnId }, "chat trace sidecar write failed");
							}
						}
					},
					onFinalizeFailureCleanup: () => {
						closeWorkspaceChangeMonitor();
					},
				},
			});
		} finally {
			clearInterval(heartbeatInterval);
			closeWorkspaceChangeMonitor();
			unsubscribeResponse();
		}
		finishResponse();
		return true;
	}

	return false;
}
