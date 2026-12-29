import { basename } from "node:path";
import type { AgentSession, AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { ImageContent } from "@earendil-works/pi-ai";
import { logger, runWithLogContext } from "../logger.js";
import { telemetry } from "../telemetry/local-telemetry.js";
import { LLMReplyLoopGuard, llmReplyLoopMessage } from "./llm-reply-loop-guard.js";
import {
	eventErrorMessage,
	isNativeImagePayloadError,
	nativeImagesForSession,
	promptWithNativeImageFallback,
	type SteerTurnContextEntry,
	withAttachmentContext,
} from "./native-image-fallback.js";
import { createPromptObserver, obsLogger } from "./observability-extension.js";
import { StreamIdleWatchdog, streamIdleTimeoutMessage } from "./stream-idle-watchdog.js";

export interface PromptExecutionResult {
	output: string;
	streamError: string | undefined;
}

export interface ExecuteSessionPromptParams {
	session: AgentSession;
	prompt: string;
	images?: ImageContent[];
	imageFallbackPrompt?: string;
	attachmentContext?: string;
	onEvent?: (event: AgentSessionEvent) => void;
	logLabel: string;
	logMeta?: Record<string, unknown>;
	logAutoRetry?: boolean;
	turnId?: string;
	onPromptEvent: (event: AgentSessionEvent) => void;
	getSteerContexts: () => readonly SteerTurnContextEntry[];
	resetSteerContexts: () => void;
}

/**
 * Execute one prompt against an initialized `AgentSession` with stream-idle
 * watchdog, reply-loop detection, native-image fallback, and telemetry spans.
 */
export async function executeSessionPrompt(params: ExecuteSessionPromptParams): Promise<PromptExecutionResult> {
	const {
		session,
		prompt,
		images,
		imageFallbackPrompt,
		attachmentContext,
		onEvent,
		logLabel,
		logMeta,
		logAutoRetry = true,
		turnId,
		onPromptEvent,
		getSteerContexts,
		resetSteerContexts,
	} = params;
	const sessionId = session.sessionFile ? basename(session.sessionFile) : undefined;
	return runWithLogContext({ sessionId, turnId }, () => telemetry.startSpan(
		{
			name: "agent.turn",
			attributes: {
				...(sessionId ? { sessionId } : {}),
				...(turnId ? { turnId } : {}),
			},
		},
		async () => {
			let output = "";
			let streamError: string | undefined;
			const promptStartTime = Date.now();
			const nativeImages = nativeImagesForSession(session, images);
			let nativeAttemptRejected = false;
			let retryingWithoutNativeImages = false;
			let loopGuard = new LLMReplyLoopGuard();
			let loopTripped = false;
			let stallTripped = false;
			const isGuardTripped = () => loopTripped || stallTripped;
			const idleWatchdog = new StreamIdleWatchdog({
				onTimeout: (trip) => {
					if (isGuardTripped()) return;
					stallTripped = true;
					streamError = streamIdleTimeoutMessage(trip);
					logger.warn(
						{
							timeoutMs: trip.timeoutMs,
							receivedAnyDelta: trip.receivedAnyDelta,
							deltaCount: trip.deltaCount,
							lastEventType: trip.lastEventType,
							...logMeta,
							elapsedMs: Date.now() - promptStartTime,
						},
						`LLM response stream stalled in ${logLabel}; aborting generation`,
					);
					void session.abort().catch(() => {});
				},
			});

			const promptObserver = createPromptObserver({ promptStartTime, sessionId });
			const obsUnsub = session.subscribe(promptObserver);

			const unsubscribe = session.subscribe((event) => {
				idleWatchdog.observe(event);
				onPromptEvent(event);
				if (onEvent) {
					if (!retryingWithoutNativeImages && isNativeImagePayloadError(eventErrorMessage(event))) {
						nativeAttemptRejected = true;
					}
					if (!nativeAttemptRejected || retryingWithoutNativeImages) {
						onEvent(event);
					}
				}
				if (event.type === "message_start") {
					// Reset loop guard for each assistant message in multi-step tool turns.
					if (!isGuardTripped()) {
						loopGuard = new LLMReplyLoopGuard();
					}
				}
				if (event.type === "message_end") {
					const terminalError = eventErrorMessage(event);
					if (terminalError && !isGuardTripped()) streamError = terminalError;
				}
				if (event.type === "message_update") {
					const ev = event.assistantMessageEvent;
					if (ev.type === "text_delta") {
						output += ev.delta;
					} else if (ev.type === "error") {
						if (!isGuardTripped()) {
							streamError = ev.error.errorMessage || `LLM API error (stopReason: ${ev.error.stopReason})`;
						}
						logger.error(
							{ errorMessage: streamError, stopReason: ev.error.stopReason, ...logMeta, elapsedMs: Date.now() - promptStartTime },
							`LLM API stream error in ${logLabel}`,
						);
					}
					if (!isGuardTripped()) {
						const trip = loopGuard.feed(ev);
						if (trip) {
							loopTripped = true;
							idleWatchdog.dispose();
							streamError = llmReplyLoopMessage(trip);
							logger.warn(
								{
									reasoning: trip.reasoning,
									runOn: trip.runOn,
									window: trip.window,
									unitCount: trip.units.length,
									sampleUnits: trip.units.slice(0, 4),
									...logMeta,
									elapsedMs: Date.now() - promptStartTime,
								},
								`LLM reply loop detected in ${logLabel}; aborting generation`,
							);
							void session.abort().catch(() => {});
						}
					}
				} else if (logAutoRetry && event.type === "auto_retry_start") {
					obsLogger.warn({
						event: "auto_retry_start",
						attempt: event.attempt,
						maxAttempts: event.maxAttempts,
						delayMs: event.delayMs,
						errorMessage: event.errorMessage,
						elapsedMs: Date.now() - promptStartTime,
					}, "LLM API call failed, auto-retrying...");
				} else if (event.type === "auto_retry_end") {
					if (event.success) {
						// Clear transient streamError from the failed attempt that
						// triggered auto-retry so a recovered turn finishes as "done"
						// instead of failing with the stale pre-retry network error.
						if (!isGuardTripped()) streamError = undefined;
						if (logAutoRetry) {
							obsLogger.info({ event: "auto_retry_end", success: true, attempt: event.attempt }, "LLM API auto-retry succeeded");
						}
					} else {
						if (!isGuardTripped() && event.finalError) {
							streamError = event.finalError;
						}
						if (logAutoRetry) {
							obsLogger.error(
								{ event: "auto_retry_end", success: false, finalError: event.finalError, elapsedMs: Date.now() - promptStartTime },
								"LLM API auto-retry failed",
							);
						}
					}
				}
			});

			try {
				await withAttachmentContext(session, attachmentContext, () =>
					promptWithNativeImageFallback(session, prompt, nativeImages, {
						onRetry: () => {
							nativeAttemptRejected = false;
							output = "";
							streamError = undefined;
							loopGuard = new LLMReplyLoopGuard();
							loopTripped = false;
							stallTripped = false;
							idleWatchdog.reset();
						},
						onFallback: () => {
							retryingWithoutNativeImages = true;
							output = "";
							streamError = undefined;
							loopGuard = new LLMReplyLoopGuard();
							loopTripped = false;
							stallTripped = false;
							idleWatchdog.reset();
						},
					}, imageFallbackPrompt), getSteerContexts);
			} finally {
				idleWatchdog.dispose();
				resetSteerContexts();
				unsubscribe();
				obsUnsub();
			}

			return { output, streamError };
		},
	));
}
