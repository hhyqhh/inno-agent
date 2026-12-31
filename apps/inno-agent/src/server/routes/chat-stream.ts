import { RESPONSE_ALREADY_SENT } from "@hono/node-server/utils/response";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { isCompactNowCommand } from "../../agent/inno-extension.js";
import { getTurnOrchestrator, TurnConflictError } from "../../agent/turn-orchestrator.js";
import {
	clearDisableGenerativeUi,
	markDisableGenerativeUi,
	resolveTurnAssistantIndex,
	streamRegistry,
	type SessionStreamState,
} from "../../chat/stream-registry.js";
import { createWorkspaceChangeMonitor } from "../../chat/workspace-change-monitor.js";
import { logger } from "../../logger.js";
import { hasChatAttachments } from "../../shared/attachments.js";
import { buildInlineSkillsContextAsync } from "../../shared/inline-skills.js";
import {
	withoutPendingSessionQuestion,
	type SessionMessageSummary,
	type SessionSummary,
} from "../../shared/session-model.js";
import {
	buildAttachmentContext,
	parseChatAttachments,
	validateChatAttachmentsAsync,
} from "../attachments.js";
import { recordSessionAttachmentsAsync } from "../attachments-store.js";
import {
	evaluateCompactionPersistence,
	evaluateTurnPersistence,
	explicitSkillEvents,
	fileExistsAsync,
	loadedSkillsForTraceAsync,
	matchSkillReadEvent,
	persistInlineImagesAsync,
	prependImagePathsHint,
	readSessionBaselineAsync,
	recordAgentCommandIfPresent,
} from "../chat-helpers.js";
import { HttpError } from "../http-helpers.js";
import { honoJson, type HttpApp, type HttpContext, parseHonoValidatedBody, requireAgent } from "../hono-helpers.js";
import { openSse, type SseStream } from "../sse.js";
import { ChatStreamRequestSchema } from "../route-schemas.js";
import { recordSessionTraceAsync } from "../trace-store.js";
import {
	markWorkspaceTrackingIncomplete,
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

function subscribeToTurn(c: HttpContext, state: SessionStreamState, after: number): SseStream {
	const stream = openSse(c);
	if (stream.closed) return stream;
	stream.onClose(streamRegistry.subscribe(state, after, (envelope) => {
		if (!stream.send(envelope)) return;
		if (["done", "error", "aborted"].includes(envelope.event.type)) stream.finish();
	}));
	// A reconnect may already have consumed the terminal event.
	if (state.terminalEventPublished) stream.finish();
	return stream;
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

	const resolveParsedSession = (filePath: string) =>
		parseSessionFileAsyncOverride ? parseSessionFileAsyncOverride(filePath) : Promise.resolve(parseSessionFile(filePath));
	const resolveSessionRevision = (filePath: string) =>
		sessionRevisionAsyncOverride ? sessionRevisionAsyncOverride(filePath) : Promise.resolve(sessionRevision(filePath));

	const body = await parseHonoValidatedBody(c, ChatStreamRequestSchema);
	if (c.req.raw.signal.aborted) return RESPONSE_ALREADY_SENT;
	const prompt = body.prompt;
	const requestedSessionId = body.sessionId ?? "";
	const clientRequestId = body.clientRequestId ?? "";
	const manualCompaction = isCompactNowCommand(prompt ?? "");
	if (!prompt || !requestedSessionId || !clientRequestId) {
		return honoJson(c, 400, { error: "Missing prompt, sessionId or clientRequestId" });
	}
	if (streamRegistry.hasActiveSessionWork(requestedSessionId)) {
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
		await cleanupOrphanImages();
		if (err instanceof TurnConflictError) {
			return honoJson(c, 409, { error: "Session already has an active chat turn" });
		}
		throw err;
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
	recordAgentCommandIfPresent(dataDir, requestedSessionId, prompt);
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
	let workspaceChangeMonitor: ReturnType<typeof createWorkspaceChangeMonitor> = null;
	let activeTraceSkills = streamLoadedSkills;
	const detectedSkillToolCalls = new Set<string>();
	const closeWorkspaceChangeMonitor = () => {
		try {
			workspaceChangeMonitor?.close();
		} catch (err) {
			logger.warn({ err }, "failed to close workspace change monitor");
		}
		workspaceChangeMonitor = null;
	};

	if (body.disableGenerativeUi === true) {
		markDisableGenerativeUi(requestedSessionId);
	}
	// Record web origin before Turn 1 starts so resolveWorkspaceSnapshot()
	// immediately observes origin="web" (setOriginIfEmpty preserves non-web
	// origins such as feishu/scheduler when resuming those sessions).
	recordCurrentSessionChannel("web", requestedSessionId, { setOriginIfEmpty: true });
	void orchestrator.executeTrackedTurn<{ summary: SessionSummary; messages: SessionMessageSummary[] } | null>(state, {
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
					if (!manualCompaction && !state.terminalEventPublished && state.status === "running" && !detectedSkillToolCalls.has(event.toolCallId)) {
						const skillEvent = matchSkillReadEvent(event.toolName, event.args, activeTraceSkills, streamWorkspaceRoot, event.toolCallId);
						if (skillEvent) {
							detectedSkillToolCalls.add(event.toolCallId);
							streamRegistry.publishStreamEvent(state, skillEvent);
						}
					}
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
						sessionRevisionAsync: sessionRevisionAsyncOverride,
					}, targetSessionPath);
					runningState.baselineMessageCount = freshBaseline.messageCount;
					runningState.baselineSessionRevision = freshBaseline.revision;
				} catch (err) {
					logger.warn({ err, sessionId: runningState.sessionId, turnId: runningState.turnId }, "failed to refresh session baseline on turn start");
				}
			},
			onRunningStarted: async (runningState) => {
				// Manual compaction is not a model turn; skip preloaded/invoked skill
				// events entirely. For normal turns, only surface "已预载 N 个技能" on
				// a new conversation's first turn (baselineMessageCount === 0).
				if (!manualCompaction) {
					const traceSkills = streamLoadedSkills.length > 0
						? streamLoadedSkills
						: await loadedSkillsForTraceAsync(streamWorkspaceRoot);
					activeTraceSkills = traceSkills;
					if (runningState.baselineMessageCount === 0) {
						streamRegistry.publishStreamEvent(runningState, {
							type: "skill_loaded",
							count: traceSkills.length,
							skills: traceSkills,
						});
					}
					for (const skillEvent of explicitSkillEvents(prompt, traceSkills)) {
						streamRegistry.publishStreamEvent(runningState, skillEvent);
					}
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
			onBeforeTerminalEvent: () => {
				closeWorkspaceChangeMonitor();
			},
			onAfterTerminalEvent: (finishingState, outcome, persistence, parsedAfterTurn) => {
				if (outcome.type === "completed" && persistence.persisted && !manualCompaction) {
					maybeAutoGenerateTopic(finishingState.sessionId);
				}
				// Record the trace after the terminal event is published so historical
				// messages can distinguish a normal completion from an abort or error.
				// Completed manual compaction already embeds its duration in the
				// centered divider pill and does not need a trace sidecar attached.
				if (persistence.persisted && finishingState.history.length > 0 && !(manualCompaction && outcome.type === "completed")) {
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
						void recordSessionTraceAsync(dataDir, finishingState.sessionId, {
							assistantIndex,
							turnBaselineIndex: finishingState.baselineMessageCount,
							assistantMessageId: assistantMessage?.role === "assistant" ? assistantMessage.entryId : undefined,
							startedAt: finishingState.startedAt,
							finishedAt: finishingState.finishedAt ?? new Date().toISOString(),
							workspaceId: finishingState.workspaceId,
							events: traceHistory,
						}).catch((err) => {
							logger.warn({ err, sessionId: finishingState.sessionId, turnId: finishingState.turnId }, "chat trace sidecar write failed");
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
	}).catch((err) => {
		logger.error({ err, turnId: state.turnId }, "chat stream execution failed");
		orchestrator.abortPreparedTurn(state, "Chat turn failed");
	}).finally(() => {
		clearDisableGenerativeUi(requestedSessionId);
		closeWorkspaceChangeMonitor();
		stream.finish();
	});
	return stream.response;
}
