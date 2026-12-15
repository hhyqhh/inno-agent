import type { IncomingMessage as HttpReq, ServerResponse } from "node:http";
import { join } from "node:path";
import { isCompactNowCommand } from "../../agent/inno-extension.js";
import { getTurnOrchestrator, TurnConflictError } from "../../agent/turn-orchestrator.js";
import {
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
import { recordSessionAttachments } from "../attachments-store.js";
import {
	evaluateCompactionPersistence,
	evaluateTurnPersistence,
	explicitSkillEvents,
	fileExistsAsync,
	loadedSkillsForTraceAsync,
	persistInlineImagesAsync,
	prependImagePathsHint,
	readSessionBaselineAsync,
	recordAgentCommandIfPresent,
} from "../chat-helpers.js";
import { HttpError, json, parseValidatedBody } from "../http-helpers.js";
import { ChatStreamRequestSchema } from "../route-schemas.js";
import { recordSessionTrace } from "../trace-store.js";
import {
	markWorkspaceTrackingIncomplete,
	recordWorkspaceAttachmentActivity,
	recordWorkspaceFileAccess,
} from "../workspace-activity-store.js";
import type { ChatRouteContext } from "./chat.js";

/**
 * `POST /api/chat/stream` SSE streaming turn endpoint, extracted from
 * `server/routes/chat.ts`.
 */
export async function handleChatStreamRoute(
	req: HttpReq,
	res: ServerResponse,
	method: string,
	url: string,
	ctx: ChatRouteContext,
): Promise<boolean> {
	if (method !== "POST" || url !== "/api/chat/stream") return false;

	const {
		workspaceRegistry,
		dataDir,
		sessionFileFromId,
		releaseQueueFromQuestionBlockedTurn,
		getQueueBlocker,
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
		sessionRevisionAsync: sessionRevisionAsyncOverride,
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
							sessionRevisionAsync: sessionRevisionAsyncOverride,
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
