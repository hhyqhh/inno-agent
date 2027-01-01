import { basename } from "node:path";
import type { TrackedTurnHooks } from "../agent/turn-orchestrator.js";
import {
	resolveTurnAssistantIndex,
	streamRegistry,
	type SessionStreamState,
} from "../chat/stream-registry.js";
import { createWorkspaceChangeMonitor } from "../chat/workspace-change-monitor.js";
import { logger } from "../logger.js";
import type { SessionMessageSummary, SessionSummary } from "../shared/session-model.js";
import type { CachedSessionSummary } from "../shared/session-parser.js";
import {
	evaluateCompactionPersistence,
	evaluateTurnPersistence,
	explicitSkillEvents,
	loadedSkillsForTraceAsync,
	matchSkillReadEvent,
	readSessionBaselineAsync,
	type TraceSkillInfo,
} from "./chat-helpers.js";
import type { HttpContext } from "./hono-helpers.js";
import { openSse, type SseStream } from "./sse.js";
import { recordSessionTraceAsync } from "./trace-store.js";
import {
	markWorkspaceTrackingIncomplete,
	recordWorkspaceFileAccess,
} from "./workspace-activity-store.js";

export interface TurnSessionHelpers {
	dataDir: string;
	maybeAutoGenerateTopic: (sessionId: string) => void;
	parseSessionFile: (filePath: string) => { summary: SessionSummary; messages: SessionMessageSummary[] } | null;
	parseSessionFileAsync?: (filePath: string) => Promise<{ summary: SessionSummary; messages: SessionMessageSummary[] } | null>;
	parseSessionSummaryAsync?: (filePath: string) => Promise<CachedSessionSummary | null>;
	sessionRevision: (filePath: string) => string;
	sessionRevisionAsync?: (filePath: string) => Promise<string>;
}

export interface CreateChatTurnHooksOptions extends TurnSessionHelpers {
	sessionPath: string;
	workspaceRoot: string;
	prompt: string;
	manualCompaction?: boolean;
	preloadedSkills?: TraceSkillInfo[];
	onFinally?: () => void;
}

/**
 * Subscribe an HTTP SSE response to buffered and live events for a tracked turn.
 * `autoFinishOnTerminal` defaults to true; routes that must await post-turn
 * sidecar settlement before sending `[DONE]` can pass `false` and call
 * `stream.finish()` explicitly after settlement.
 */
export function subscribeToTurn(
	c: HttpContext,
	state: SessionStreamState,
	after: number,
	opts?: { autoFinishOnTerminal?: boolean },
): SseStream {
	const autoFinish = opts?.autoFinishOnTerminal !== false;
	const stream = openSse(c);
	if (stream.closed) return stream;
	stream.onClose(streamRegistry.subscribe(state, after, (envelope) => {
		if (!stream.send(envelope)) return;
		if (autoFinish && ["done", "error", "aborted"].includes(envelope.event.type)) {
			stream.finish();
		}
	}));
	// A reconnect may already have consumed the terminal event.
	if (autoFinish && state.terminalEventPublished) stream.finish();
	return stream;
}

/**
 * Build the shared `TrackedTurnHooks` lifecycle shared by `/api/chat/stream`
 * and manual `/api/jobs/:id/run/stream` turns: baseline refresh, skill read
 * & invocation trace events, workspace change tracking, persistence
 * confirmation, topic generation, and trace sidecar persistence.
 */
export function createChatTurnHooks(options: CreateChatTurnHooksOptions): {
	hooks: TrackedTurnHooks;
	closeMonitor: () => void;
} {
	const {
		dataDir,
		sessionPath,
		workspaceRoot,
		prompt,
		manualCompaction = false,
		preloadedSkills,
		maybeAutoGenerateTopic,
		parseSessionFile,
		parseSessionFileAsync: parseSessionFileAsyncOverride,
		parseSessionSummaryAsync,
		sessionRevision,
		sessionRevisionAsync: sessionRevisionAsyncOverride,
		onFinally,
	} = options;

	const resolveParsedSession = (filePath: string) =>
		parseSessionFileAsyncOverride ? parseSessionFileAsyncOverride(filePath) : Promise.resolve(parseSessionFile(filePath));
	const resolveSessionRevision = (filePath: string) =>
		sessionRevisionAsyncOverride ? sessionRevisionAsyncOverride(filePath) : Promise.resolve(sessionRevision(filePath));

	let workspaceChangeMonitor: ReturnType<typeof createWorkspaceChangeMonitor> = null;
	let activeTraceSkills: TraceSkillInfo[] = preloadedSkills ?? [];
	const detectedSkillToolCalls = new Set<string>();
	let lastParsedAfterTurn: { summary: SessionSummary; messages: SessionMessageSummary[] } | null = null;

	const closeMonitor = () => {
		try {
			workspaceChangeMonitor?.close();
		} catch (err) {
			logger.warn({ err }, "failed to close workspace change monitor");
		}
		workspaceChangeMonitor = null;
	};

	const hooks: TrackedTurnHooks = {
		onPiEvent: (event) => {
			if (event.type === "tool_execution_start") {
				workspaceChangeMonitor?.noteToolStart?.();
				if (!manualCompaction && workspaceRoot && !detectedSkillToolCalls.has(event.toolCallId)) {
					const skillEvent = matchSkillReadEvent(event.toolName, event.args, activeTraceSkills, workspaceRoot, event.toolCallId);
					if (skillEvent) {
						detectedSkillToolCalls.add(event.toolCallId);
						const active = streamRegistry.getActiveForSession(basename(sessionPath));
						if (active && !active.terminalEventPublished && active.status === "running") {
							streamRegistry.publishStreamEvent(active, skillEvent);
						}
					}
				}
			} else if (event.type === "tool_execution_end") {
				workspaceChangeMonitor?.noteToolEnd(event.toolCallId, event.toolName);
			}
		},
		onBeforeRunning: async (runningState) => {
			// Refresh baseline once this turn acquires the session slot so queued writes
			// (e.g. channel/scheduler/non-streaming) do not skew persistence or traces.
			try {
				const freshBaseline = await readSessionBaselineAsync({
					parseSessionFile,
					parseSessionSummaryAsync,
					sessionRevision,
					sessionRevisionAsync: sessionRevisionAsyncOverride,
				}, sessionPath);
				runningState.baselineMessageCount = freshBaseline.messageCount;
				runningState.baselineSessionRevision = freshBaseline.revision;
			} catch (err) {
				logger.warn({ err, sessionId: runningState.sessionId, turnId: runningState.turnId }, "failed to refresh session baseline on turn start");
			}
		},
		onRunningStarted: async (runningState) => {
			if (!manualCompaction) {
				const traceSkills = activeTraceSkills.length > 0
					? activeTraceSkills
					: (workspaceRoot ? await loadedSkillsForTraceAsync(workspaceRoot) : []);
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
			if (workspaceRoot) {
				workspaceChangeMonitor = createWorkspaceChangeMonitor(workspaceRoot, (event) => {
					const changeEvent = event as { type?: string; changes?: Array<{ path?: unknown }> };
					if ((event as { truncated?: unknown }).truncated === true) {
						markWorkspaceTrackingIncomplete(dataDir, runningState.sessionId);
					}
					const paths = (changeEvent.changes ?? [])
						.map((change) => (typeof change.path === "string" ? change.path : ""))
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
			}
		},
		confirmPersistence: async (finishingState, outcome) => {
			lastParsedAfterTurn = null;
			const needsParseAfterTurn = !manualCompaction || outcome.type === "completed";
			const [parsedAfterTurn, revisionAfterTurn] = await Promise.all([
				needsParseAfterTurn ? resolveParsedSession(sessionPath) : Promise.resolve(null),
				resolveSessionRevision(sessionPath),
			]);
			lastParsedAfterTurn = parsedAfterTurn;
			const persistence = manualCompaction && outcome.type === "completed"
				? evaluateCompactionPersistence(parsedAfterTurn, revisionAfterTurn, finishingState, outcome.fullText)
				: manualCompaction
					? { persisted: false, finalSessionRevision: revisionAfterTurn }
					: evaluateTurnPersistence(parsedAfterTurn, revisionAfterTurn, finishingState, outcome);
			return { persistence };
		},
		onBeforeTerminalEvent: () => {
			closeMonitor();
		},
		onAfterTerminalEvent: (finishingState, outcome, persistence) => {
			if (outcome.type === "completed" && persistence.persisted && !manualCompaction) {
				maybeAutoGenerateTopic(finishingState.sessionId);
			}
			if (persistence.persisted && finishingState.history.length > 0 && !(manualCompaction && outcome.type === "completed")) {
				try {
					const persistedMessages = lastParsedAfterTurn?.messages ?? [];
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
					logger.warn({ err, sessionId: finishingState.sessionId, turnId: finishingState.turnId }, "chat trace sidecar write failed");
				}
			}
			lastParsedAfterTurn = null;
		},
		onFinalizeFailureCleanup: () => {
			closeMonitor();
		},
		onCleanup: () => {
			closeMonitor();
			onFinally?.();
		},
	};

	return { hooks, closeMonitor };
}
