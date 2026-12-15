import type { IncomingMessage as HttpReq, ServerResponse } from "node:http";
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
import { recordSessionAttachments } from "../attachments-store.js";
import { hasChatAttachments } from "../../shared/attachments.js";
import { buildInlineSkillsContextAsync, extractSkillInvocations } from "../../shared/inline-skills.js";
import {
	recordWorkspaceAttachmentActivity,
	recordWorkspaceFileAccess,
} from "../workspace-activity-store.js";
import { json, matchRoute, parseValidatedBody } from "../http-helpers.js";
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
import { handleChatStreamRoute } from "./chat-stream.js";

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
 * /api/chat* route domain: non-streaming chat, question-response, abort,
 * status, SSE event replay, and delegation to the SSE streaming turn.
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
		getQueueBlocker,
		updateSessionQuestionMetadata,
		recordCurrentSessionChannel,
		maybeAutoGenerateTopic,
	} = ctx;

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
		const executor = getAgentExecutor();
		const maxWorkers = executor.mode === "worker-pool"
			? (executor.getStats?.().maxWorkers ?? 3)
			: 1;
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
				questionPending: blocker?.turnId === state.turnId
					? blocker.questionPending
					: Boolean(state.pendingQuestion),
				promptPreview: state.inputSnapshot.prompt.trim().slice(0, 80),
				createdAt: state.createdAt,
			};
		});
		const maxConcurrentSessions = maxWorkers === Number.POSITIVE_INFINITY ? "unlimited" : maxWorkers;
		json(res, 200, { active, completed: streamRegistry.listCompleted(), maxConcurrentSessions });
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
	if (await handleChatStreamRoute(req, res, method, url, ctx)) {
		return true;
	}

	return false;
}
