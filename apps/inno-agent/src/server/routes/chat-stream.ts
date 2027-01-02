import { RESPONSE_ALREADY_SENT } from "@hono/node-server/utils/response";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { isCompactNowCommand } from "../../agent/inno-extension.js";
import { getTurnOrchestrator, TurnConflictError } from "../../agent/turn-orchestrator.js";
import {
	clearDisableGenerativeUi,
	markDisableGenerativeUi,
	streamRegistry,
	type SessionStreamState,
} from "../../chat/stream-registry.js";
import { logger } from "../../logger.js";
import { hasChatAttachments } from "../../shared/attachments.js";
import { buildInlineSkillsContextAsync } from "../../shared/inline-skills.js";
import { withoutPendingSessionQuestion } from "../../shared/session-model.js";
import {
	buildAttachmentContext,
	parseChatAttachments,
	validateChatAttachmentsAsync,
} from "../attachments.js";
import { recordSessionAttachmentsAsync } from "../attachments-store.js";
import {
	fileExistsAsync,
	loadedSkillsForTraceAsync,
	persistInlineImagesAsync,
	prependImagePathsHint,
	readSessionBaselineAsync,
	recordAgentCommandIfPresentAsync,
} from "../chat-helpers.js";
import { createChatTurnHooks, subscribeToTurn } from "../chat-turn-hooks.js";
import { HttpError } from "../http-helpers.js";
import { honoJson, type HttpApp, type HttpContext, parseHonoValidatedBody, requireAgent } from "../hono-helpers.js";
import { ChatStreamRequestSchema } from "../route-schemas.js";
import {
	recordWorkspaceAttachmentActivity,
	recordWorkspaceFileAccess,
} from "../workspace-activity-store.js";
import type { ChatRouteContext } from "./chat.js";

export function registerChatStreamRoutes(app: HttpApp, ctx: ChatRouteContext) {
	app.post("/api/chat/stream", requireAgent, (c) => startChatStream(c, ctx));
	app.get("/api/chat/events/:id", (c) => {
		const turnId = c.req.query("turnId");
		const after = Number.parseInt(c.req.query("after") ?? "0", 10);
		if (!turnId || !Number.isFinite(after) || after < 0) {
			return honoJson(c, 400, { error: "turnId and a non-negative after value are required" });
		}
		const state = streamRegistry.getByTurn(turnId);
		if (!state || state.sessionId !== c.req.param("id")) {
			return honoJson(c, 404, { error: "Chat turn not found" });
		}
		return subscribeToTurn(c, state, after).response;
	});
}

async function startChatStream(c: HttpContext, ctx: ChatRouteContext) {
	const {
		workspaceRegistry,
		dataDir,
		sessionFileFromId,
		updateSessionQuestionMetadata,
		recordCurrentSessionChannel,
		maybeAutoGenerateTopic,
		parseSessionFile,
		parseSessionFileAsync: parseSessionFileAsyncOverride,
		parseSessionSummaryAsync,
		sessionRevision,
		sessionRevisionAsync: sessionRevisionAsyncOverride,
	} = ctx;

	const body = await parseHonoValidatedBody(c, ChatStreamRequestSchema);
	if (c.req.raw.signal.aborted) return RESPONSE_ALREADY_SENT;
	const prompt = body.prompt;
	const requestedSessionId = body.sessionId ?? "";
	const clientRequestId = body.clientRequestId ?? "";
	const manualCompaction = isCompactNowCommand(prompt ?? "");
	if (!prompt || !requestedSessionId || !clientRequestId) {
		return honoJson(c, 400, { error: "Missing prompt, sessionId or clientRequestId" });
	}
	if (body.takeover !== true && streamRegistry.hasActiveSessionWork(requestedSessionId)) {
		return honoJson(c, 409, { error: "Session already has an active chat turn" });
	}
	const targetSessionPath = await sessionFileFromId(join(dataDir, "sessions"), requestedSessionId);
	if (!targetSessionPath || !(await fileExistsAsync(targetSessionPath))) {
		return honoJson(c, 404, { error: "Session not found" });
	}
	const streamWorkspaceId = await workspaceRegistry.getSessionWorkspaceIdAsync(requestedSessionId);
	const streamWorkspaceRoot = await workspaceRegistry.resolveWorkspaceDirByIdAsync(streamWorkspaceId);
	if (!streamWorkspaceRoot) {
		return honoJson(c, 404, { error: "Session workspace not found" });
	}
	const rawImages = body.images ?? [];
	const images = rawImages
		.filter((img): img is { data: string; mimeType: string } =>
			Boolean(img && typeof (img as { data?: unknown }).data === "string" && typeof (img as { mimeType?: unknown }).mimeType === "string"))
		.map((img) => ({ type: "image" as const, data: img.data, mimeType: img.mimeType }));
	// Persist inline images to the workspace so file-path tools (ocr_image,
	// parse_document) can read them when the chat model can't see images.
	// Clean them up if the request aborts or prepareTurn rejects with 409.
	const imagePaths = await persistInlineImagesAsync(images, streamWorkspaceRoot);
	const cleanupOrphanImages = async () => {
		if (imagePaths.length === 0) return;
		await Promise.all(imagePaths.map((rel) => rm(join(streamWorkspaceRoot, rel), { force: true }).catch(() => {})));
	};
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
		sessionRevisionAsync: sessionRevisionAsyncOverride,
	}, targetSessionPath);
	if (c.req.raw.signal.aborted) {
		await cleanupOrphanImages();
		return RESPONSE_ALREADY_SENT;
	}
	const orchestrator = getTurnOrchestrator();
	const prepare = () => orchestrator.prepareTurn({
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
	let state: SessionStreamState;
	try {
		state = prepare();
	} catch (err) {
		if (err instanceof TurnConflictError && body.takeover === true) {
			const active = streamRegistry.getActiveForSession(requestedSessionId);
			if (active) {
				await orchestrator.abortTurn(requestedSessionId, active.turnId).catch(() => undefined);
				for (let attempt = 0; attempt < 10; attempt++) {
					if (c.req.raw.signal.aborted) {
						await cleanupOrphanImages();
						return RESPONSE_ALREADY_SENT;
					}
					if (!streamRegistry.getActiveForSession(requestedSessionId)) break;
					await new Promise((resolve) => setTimeout(resolve, 100));
				}
			}
			try {
				state = prepare();
			} catch (retryErr) {
				await cleanupOrphanImages();
				if (retryErr instanceof TurnConflictError) {
					return honoJson(c, 409, { error: "Session already has an active chat turn" });
				}
				throw retryErr;
			}
		} else {
			await cleanupOrphanImages();
			if (err instanceof TurnConflictError) {
				return honoJson(c, 409, { error: "Session already has an active chat turn" });
			}
			throw err;
		}
	}
	if (imagePaths.length > 0) {
		recordWorkspaceFileAccess(dataDir, {
			sessionId: requestedSessionId,
			workspaceId: streamWorkspaceId,
			workspaceRoot: streamWorkspaceRoot,
			paths: imagePaths,
			access: "write",
		});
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
			return honoJson(c, error instanceof HttpError ? error.statusCode : 500, { error: message });
		}
	}
	// Accepted — record sidecar metadata for the session-detail merge. Even
	// if this turn later fails, an unmatched entry is inert.
	await recordAgentCommandIfPresentAsync(dataDir, requestedSessionId, prompt);
	if (streamAttachments) {
		await recordSessionAttachmentsAsync(dataDir, requestedSessionId, {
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
	orchestrator.announceQueued(state);

	// A queued turn belongs to the orchestrator. Detaching this view must not
	// stop persistence, workspace tracking or a later replay of its events.
	const stream = subscribeToTurn(c, state, 0);
	const { hooks, closeMonitor } = createChatTurnHooks({
		dataDir,
		sessionPath: targetSessionPath,
		workspaceRoot: streamWorkspaceRoot,
		prompt,
		manualCompaction,
		preloadedSkills: streamLoadedSkills,
		maybeAutoGenerateTopic,
		parseSessionFile,
		parseSessionFileAsync: parseSessionFileAsyncOverride,
		parseSessionSummaryAsync,
		sessionRevision,
		sessionRevisionAsync: sessionRevisionAsyncOverride,
	});

	if (body.disableGenerativeUi === true) {
		markDisableGenerativeUi(requestedSessionId);
	}
	// Record web origin before Turn 1 starts so resolveWorkspaceSnapshot()
	// immediately observes origin="web" (setOriginIfEmpty preserves non-web
	// origins such as feishu/scheduler when resuming those sessions).
	recordCurrentSessionChannel("web", requestedSessionId, { setOriginIfEmpty: true });
	void orchestrator.executeTrackedTurn(state, {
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
		hooks,
	}).catch((err) => {
		logger.error({ err, turnId: state.turnId }, "chat stream execution failed");
		orchestrator.abortPreparedTurn(state, "Chat turn failed");
	}).finally(() => {
		clearDisableGenerativeUi(requestedSessionId);
		closeMonitor();
		stream.finish();
	});
	return stream.response;
}
