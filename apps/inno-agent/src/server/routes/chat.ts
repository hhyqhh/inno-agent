import { join } from "node:path";
import { getAgentExecutor } from "../../agent/executor.js";
import { getCurrentSessionId, runPromptSerialized } from "../../agent/pi-runner.js";
import { questionBridge, type QuestionBridgeResult } from "../../agent/question-bridge.js";
import { permissionBridge, type PermissionDecision } from "../../agent/permission-bridge.js";
import { getTurnOrchestrator } from "../../agent/turn-orchestrator.js";
import { streamRegistry } from "../../chat/stream-registry.js";
import { logger } from "../../logger.js";
import type { RuntimePaths } from "../../runtime.js";
import type { WorkspaceRegistry } from "../../workspace/workspace-registry.js";
import {
	buildAttachmentContext,
	parseChatAttachments,
	validateChatAttachmentsAsync,
} from "../attachments.js";
import type { CachedSessionSummary } from "../../shared/session-parser.js";
import { recordSessionAttachmentsAsync } from "../attachments-store.js";
import { hasChatAttachments } from "../../shared/attachments.js";
import { buildInlineSkillsContextAsync, extractSkillInvocations } from "../../shared/inline-skills.js";
import {
	recordWorkspaceAttachmentActivity,
	recordWorkspaceFileAccess,
} from "../workspace-activity-store.js";
import { honoJson, parseHonoValidatedBody, requireAgent, type HttpApp } from "../hono-helpers.js";
import {
	ChatRequestSchema,
	ChatSteerRequestSchema,
	PermissionResponseRequestSchema,
	QuestionResponseRequestSchema,
} from "../route-schemas.js";
import type {
	SessionChannel,
	SessionMessageSummary,
	CancelledSessionQuestion,
	SessionSummary,
	UpdateSessionQuestionMetadata,
} from "../../shared/session-model.js";
import {
	confirmCompactionPersistence,
	explicitSkillEvents,
	fileExistsAsync,
	loadedSkillsForTraceAsync,
	persistInlineImagesAsync,
	prependImagePathsHint,
	recordAgentCommandIfPresent,
} from "../chat-helpers.js";

export { confirmCompactionPersistence };

/**
 * Server-owned dependencies the chat routes touch: session-metadata helpers
 * and queue/persistence utilities shared with the channel wiring that stays
 * in server.ts. Injected so the route bodies stay verbatim.
 */
export interface ChatRouteContext {
	workspaceRegistry: WorkspaceRegistry;
	dataDir: string;
	paths: RuntimePaths;
	sessionFileFromId: (sessionDir: string, id: string) => string | null | Promise<string | null>;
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
 * /api/chat* route domain: non-streaming chat, question-response, abort,
 * status and queue inspection.
 */
export function registerChatRoutes(app: HttpApp, ctx: ChatRouteContext) {
	const {
		dataDir,
		paths,
		sessionFileFromId,
		updateSessionQuestionMetadata,
		recordCurrentSessionChannel,
		maybeAutoGenerateTopic,
	} = ctx;

	app.post("/api/chat", requireAgent, async (c) => {
		const body = await parseHonoValidatedBody(c, ChatRequestSchema);
		const prompt = body.prompt;
		if (!prompt) return honoJson(c, 400, { error: "Missing prompt" });
		const rawImages = body.images ?? [];
		const images = rawImages
			.filter((img): img is { data: string; mimeType: string } =>
				Boolean(img && typeof (img as { data?: unknown }).data === "string" && typeof (img as { mimeType?: unknown }).mimeType === "string"))
			.map((img) => ({ type: "image" as const, data: img.data, mimeType: img.mimeType }));
		const requestedSessionId = typeof body.sessionId === "string" ? body.sessionId : null;
		const imageSessionId = requestedSessionId || getCurrentSessionId();
		const imageWorkspaceId = await ctx.workspaceRegistry.getSessionWorkspaceIdAsync(imageSessionId);
		const imageWorkspaceRoot = (await ctx.workspaceRegistry.resolveWorkspaceDirByIdAsync(imageWorkspaceId)) ?? paths.workspaceDir;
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
			await recordSessionAttachmentsAsync(dataDir, imageSessionId, {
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
		// Record web origin before Turn 1 runs so worker snapshots see it
		// immediately while preserving any existing non-web origin.
		if (requestedSessionId) {
			recordCurrentSessionChannel("web", requestedSessionId, { setOriginIfEmpty: true });
		}
		// Use atomic switch+prompt when a specific session is requested.
		let output: string;
		try {
			if (requestedSessionId) {
				const sessionPath = await sessionFileFromId(join(dataDir, "sessions"), requestedSessionId);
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
			return honoJson(c, 500, { error: err instanceof Error ? err.message : "LLM API call failed" });
		}
		if (!requestedSessionId) {
			recordCurrentSessionChannel("web", undefined, { setOriginIfEmpty: true });
		}
		maybeAutoGenerateTopic(requestedSessionId || getCurrentSessionId());
		return honoJson(c, 200, { response: output });
	});

	app.post("/api/chat/question-response", async (c) => {
		const body = await parseHonoValidatedBody(c, QuestionResponseRequestSchema);
		const sessionId = body.sessionId ?? "";
		const turnId = body.turnId ?? "";
		const questionId = body.questionId ?? "";
		const result = body.result as QuestionBridgeResult | undefined;
		if (!sessionId || !turnId || !questionId || !result) {
			return honoJson(c, 400, { error: "Missing sessionId, turnId, questionId or result" });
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
				return honoJson(c, 200, { accepted: true, expired: true, sessionId, cancelledQuestion });
			}
		}
		return honoJson(c, status === "accepted" ? 200 : status === "scope_mismatch" || status === "already_resolved" ? 409 : 404, { accepted: status === "accepted" });
	});

	app.post("/api/chat/permission-response", async (c) => {
		const body = await parseHonoValidatedBody(c, PermissionResponseRequestSchema);
		const sessionId = body.sessionId ?? "";
		const turnId = body.turnId ?? "";
		const requestId = body.requestId ?? "";
		const decision = body.decision;
		const reason = body.reason;
		const validDecision: PermissionDecision | null =
			decision === "allow_once" || decision === "allow_session" || decision === "deny" ? decision : null;
		if (!sessionId || !turnId || !requestId || !validDecision) {
			return honoJson(c, 400, { error: "Missing sessionId, turnId, requestId or a valid decision (allow_once|allow_session|deny)" });
		}
		const status = permissionBridge.respond({ sessionId, turnId, requestId, decision: validDecision, reason });
		return honoJson(c, status === "accepted" ? 200 : status === "scope_mismatch" || status === "already_resolved" ? 409 : 404, { accepted: status === "accepted" });
	});

	app.post("/api/chat/abort", (c) => {
		return honoJson(c, 400, { error: "Scoped abort requires sessionId and turnId" });
	});

	app.get("/api/chat/queue", (c) => {
		streamRegistry.cleanupExpiredTurns();
		const executor = getAgentExecutor();
		const maxWorkers = executor.getStats?.().maxWorkers ?? 3;
		const activeStates = streamRegistry.listActive();
		const active = activeStates.map((state, index) => {
			// Turns start in streamRegistry with status="queued" while a worker
			// subprocess boots (`readyPromise`). Only expose "queued" when the turn
			// is genuinely waiting behind saturated concurrency slots, preventing
			// the queue UI from flashing on sessions 1..maxWorkers.
			const isActuallyQueued = state.status === "queued" && (
				executor.isTurnQueued?.(state.turnId) === true
				|| index >= maxWorkers
			);
			return {
				sessionId: state.sessionId,
				turnId: state.turnId,
				status: (isActuallyQueued ? "queued" : "running") as "queued" | "running",
				questionPending: Boolean(state.pendingQuestion),
				promptPreview: state.inputSnapshot.prompt.trim().slice(0, 80),
				createdAt: state.createdAt,
			};
		});
		const maxConcurrentSessions = maxWorkers === Number.POSITIVE_INFINITY ? "unlimited" : maxWorkers;
		return honoJson(c, 200, {
			active,
			completed: streamRegistry.listCompleted(),
			unfinished: streamRegistry.listUnfinished(),
			maxConcurrentSessions,
		});
	});

	app.get("/api/chat/status/:sessionId", (c) => {
		const sessionId = c.req.param("sessionId");
		streamRegistry.cleanupExpiredTurns();
		const state = streamRegistry.getLatest(sessionId);
		if (state) return honoJson(c, 200, { found: true, stream: streamRegistry.toPublicSnapshot(state) });
		// Keep `found: false` so legacy clients do not attempt to reconnect to
		// `/api/chat/events/:id` for a dead pre-restart turn, while surfacing the
		// interrupted ledger record for recovery UI / diagnostics.
		const lastInterruptedTurn = streamRegistry.getLatestInterrupted(sessionId);
		return honoJson(c, 200, lastInterruptedTurn
			? { found: false, lastInterruptedTurn }
			: { found: false });
	});

	app.post("/api/chat/:sessionId/:turnId/steer", async (c) => {
		const sessionId = c.req.param("sessionId");
		const turnId = c.req.param("turnId");
		const existing = streamRegistry.getByTurn(turnId);
		if (!existing || existing.sessionId !== sessionId) {
			return honoJson(c, 404, { error: "Chat turn not found" });
		}
		if (existing.status !== "running") {
			return honoJson(c, 409, { error: "Chat turn is not actively running" });
		}
		const body = await parseHonoValidatedBody(c, ChatSteerRequestSchema);
		const prompt = (body.prompt ?? "").trim();
		const images = (body.images ?? []).filter((img): img is { data: string; mimeType: string } =>
			Boolean(img && typeof (img as { data?: unknown }).data === "string" && typeof (img as { mimeType?: unknown }).mimeType === "string"));
		const parsedSteerAttachments = parseChatAttachments(body.attachments);
		const steerWorkspaceId = existing.workspaceId ?? await ctx.workspaceRegistry.getSessionWorkspaceIdAsync(sessionId);
		const steerWorkspaceRoot = existing.workspaceRoot ?? (await ctx.workspaceRegistry.resolveWorkspaceDirByIdAsync(steerWorkspaceId)) ?? paths.workspaceDir;
		const validatedSteerAttachments = parsedSteerAttachments
			? await validateChatAttachmentsAsync(parsedSteerAttachments, steerWorkspaceRoot)
			: null;
		const steerAttachments = hasChatAttachments(validatedSteerAttachments) ? validatedSteerAttachments : null;
		if (!prompt && images.length === 0 && !steerAttachments) {
			return honoJson(c, 400, { error: "Missing prompt, images, or attachments" });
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
			sessionId,
			turnId,
			effectivePrompt,
			imageArgs,
			steerAttachments || steerContext
				? {
					attachments: steerAttachments ?? undefined,
					attachmentContext: steerContext || undefined,
				}
				: undefined,
		);
		if (steerResult.kind === "not_found") return honoJson(c, 404, { error: "Chat turn not found" });
		if (steerResult.kind === "not_running") return honoJson(c, 409, { error: "Chat turn is not actively running" });
		if (steerResult.kind === "executor_rejected") return honoJson(c, 409, { error: "Turn is no longer active in executor" });
		recordAgentCommandIfPresent(dataDir, sessionId, effectivePrompt);
		if (steerAttachments) {
			await recordSessionAttachmentsAsync(dataDir, sessionId, {
				promptContent: effectivePrompt,
				attachments: steerAttachments,
				timestamp: Date.now(),
				workspaceId: steerWorkspaceId,
			});
			recordWorkspaceAttachmentActivity(dataDir, {
				sessionId,
				workspaceId: steerWorkspaceId,
				workspaceRoot: steerWorkspaceRoot,
				attachments: steerAttachments,
			});
		}
		for (const skillEvent of explicitSkillEvents(effectivePrompt, steerSkills)) {
			streamRegistry.publishStreamEvent(existing, skillEvent);
		}
		return honoJson(c, 200, { ok: true, steered: true, steerId: steerResult.steerId });
	});

	app.delete("/api/chat/:sessionId/:turnId/steer/:steerId", async (c) => {
		const sessionId = c.req.param("sessionId");
		const turnId = c.req.param("turnId");
		const steerId = c.req.param("steerId");
		if (!steerId) {
			return honoJson(c, 400, { error: "Missing steerId" });
		}
		const result = await getTurnOrchestrator().cancelSteerTurn(sessionId, turnId, steerId);
		if (result.kind === "not_found") return honoJson(c, 404, { error: "Chat turn not found" });
		if (result.kind === "not_running") return honoJson(c, 409, { error: "Chat turn is not actively running", cancelled: false });
		if (result.kind === "already_applied") return honoJson(c, 409, { error: "Steer instruction has already been applied", cancelled: false });
		return honoJson(c, 200, { ok: true, cancelled: true });
	});

	app.post("/api/chat/:sessionId/:turnId/abort", async (c) => {
		const abortResult = await getTurnOrchestrator().abortTurn(c.req.param("sessionId"), c.req.param("turnId"));
		if (abortResult.kind === "not_found") return honoJson(c, 404, { error: "Chat turn not found" });
		if (abortResult.kind === "already_terminal") {
			return honoJson(c, 200, { status: abortResult.state.status, cancelRequested: abortResult.state.cancelRequested });
		}
		return honoJson(c, 202, { status: abortResult.state.status, cancelRequested: true });
	});
}
