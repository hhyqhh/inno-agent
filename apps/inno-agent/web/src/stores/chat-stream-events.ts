import type { ChatStreamEvent, ChatToolRecord } from "../types/chat.js";
import { applyChatTraceEvent } from "../utils/chat-trace.js";
import { compactToolPayload, mutatesWiki } from "../utils/chat-tool-stream.js";
import { compactSubagentToolPayload, isSubagentToolName } from "../utils/subagent-projection.js";
import { setLruMap } from "../utils/bounded-cache.js";
import type { ChatFilePreviewCoordinator } from "./chat-file-preview-coordinator.js";
import {
	SEEN_COMPLETED_TURNS_STORAGE_KEY,
	SEEN_UNFINISHED_TURNS_STORAGE_KEY,
	writeSeenTurns,
} from "./chat-queue-slice.js";
import {
	CHAT_SEEN_COMPLETED_TURNS_LIMIT,
	CHAT_SEEN_UNFINISHED_TURNS_LIMIT,
	type ActiveStreamOwner,
	type ChatStoreRuntimeContext,
} from "./chat-store-types.js";

export interface ChatStreamEventsHost {
	runtime: ChatStoreRuntimeContext;
	filePreview: ChatFilePreviewCoordinator;
	isSuppressingEmits: () => boolean;
	emitStreamChange: () => void;
	flushStreamChange: () => void;
	scheduleStreamChange: () => void;
	setStreamingActivity: (label: string, detail?: string) => void;
	markWikiInvalidated: () => void;
}

/**
 * Reduces incoming SSE `ChatStreamEvent`s into staged store patches while
 * coalescing high-frequency text/thinking deltas before cloning `streamingTrace`.
 */
export function createChatStreamEventHandler(host: ChatStreamEventsHost) {
	const { runtime, filePreview } = host;

	let pendingTraceDelta:
		| {
			type: "text_delta" | "thinking_delta";
			delta: string;
			contentIndex?: number;
			occurredAt?: string;
		}
		| {
			type: "tool_call_delta";
			toolCallId: string;
			toolName: string;
			args?: unknown;
			argsDelta: string;
			occurredAt?: string;
		}
		| null = null;

	const hasPendingTraceDelta = (): boolean => pendingTraceDelta !== null;

	const resetPendingTraceDelta = (): void => {
		pendingTraceDelta = null;
	};

	const flushPendingTraceDelta = (): void => {
		const pending = pendingTraceDelta;
		if (!pending) return;
		pendingTraceDelta = null;
		if (pending.type === "tool_call_delta") {
			runtime.stage({
				streamingTrace: applyChatTraceEvent(
					runtime.read("streamingTrace"),
					{
						type: "tool_call_delta",
						toolCallId: pending.toolCallId,
						toolName: pending.toolName,
						...(pending.args !== undefined ? { args: pending.args } : {}),
						...(pending.argsDelta ? { argsDelta: pending.argsDelta } : {}),
					},
					pending.occurredAt,
				),
			});
			filePreview.maybePrepare(
				pending.toolCallId,
				pending.toolName,
				pending.args,
				pending.argsDelta || undefined,
			);
			return;
		}
		runtime.stage({
			streamingTrace: applyChatTraceEvent(
				runtime.read("streamingTrace"),
				pending.type === "text_delta"
					? { type: "text_delta", delta: pending.delta, ...(pending.contentIndex !== undefined ? { contentIndex: pending.contentIndex } : {}) }
					: { type: "thinking_delta", delta: pending.delta, ...(pending.contentIndex !== undefined ? { contentIndex: pending.contentIndex } : {}) },
				pending.occurredAt,
			),
		});
	};

	const handleStreamEvent = (event: ChatStreamEvent, owner: ActiveStreamOwner, occurredAt?: string): void => {
		// Coalesce high-frequency text/thinking/tool_call deltas before cloning
		// streamingTrace or parsing partial tool args; non-delta events and 40ms
		// flushes drain the buffer first.
		if (event.type === "text_delta" || event.type === "thinking_delta") {
			const contentIndex = "contentIndex" in event ? event.contentIndex : undefined;
			if (
				pendingTraceDelta
				&& pendingTraceDelta.type === event.type
				&& pendingTraceDelta.contentIndex === contentIndex
			) {
				pendingTraceDelta.delta += event.delta;
				if (occurredAt) pendingTraceDelta.occurredAt = occurredAt;
			} else {
				flushPendingTraceDelta();
				pendingTraceDelta = { type: event.type, delta: event.delta, contentIndex, occurredAt };
			}
		} else if (event.type === "tool_call_delta") {
			const argsDelta = event.argsDelta ?? "";
			if (
				pendingTraceDelta
				&& pendingTraceDelta.type === "tool_call_delta"
				&& pendingTraceDelta.toolCallId === event.toolCallId
				&& pendingTraceDelta.toolName === event.toolName
				&& event.args === undefined
			) {
				pendingTraceDelta.argsDelta += argsDelta;
				if (occurredAt) pendingTraceDelta.occurredAt = occurredAt;
			} else {
				flushPendingTraceDelta();
				pendingTraceDelta = {
					type: "tool_call_delta",
					toolCallId: event.toolCallId,
					toolName: event.toolName,
					args: event.args,
					argsDelta,
					occurredAt,
				};
			}
		} else {
			flushPendingTraceDelta();
			runtime.stage({ streamingTrace: applyChatTraceEvent(runtime.read("streamingTrace"), event, occurredAt) });
		}
		if (event.type === "stream_state" && event.status === "running") {
			// The queue wait is outside the turn's elapsed processing time.
			runtime.stage({ streamingStartedAt: occurredAt ?? runtime.read("streamingStartedAt") ?? new Date().toISOString() });
		}
		if (["done", "error", "aborted"].includes(event.type)) {
			if (event.type === "done" && owner.turnId) {
				setLruMap(runtime.seenCompletedTurns, owner.sessionId, owner.turnId, CHAT_SEEN_COMPLETED_TURNS_LIMIT);
				writeSeenTurns(SEEN_COMPLETED_TURNS_STORAGE_KEY, runtime.seenCompletedTurns);
			} else if ((event.type === "error" || event.type === "aborted") && owner.turnId) {
				// Mark unfinished turns seen immediately only when the user is viewing that session.
				const viewingSessionId = runtime.getSessionsBridge()?.currentSessionId ?? runtime.getCurrentSessionContext();
				if (viewingSessionId === owner.sessionId) {
					setLruMap(runtime.seenUnfinishedTurns, owner.sessionId, owner.turnId, CHAT_SEEN_UNFINISHED_TURNS_LIMIT);
					writeSeenTurns(SEEN_UNFINISHED_TURNS_STORAGE_KEY, runtime.seenUnfinishedTurns);
					runtime.stage({ seenUnfinishedTurns: new Map(runtime.seenUnfinishedTurns) });
				}
			}
			runtime.stage({
				streamingFinishedAt: occurredAt ?? new Date().toISOString(),
				chatQueue: runtime.read("chatQueue").filter((item) =>
					item.turnId !== owner.turnId && item.sessionId !== owner.sessionId,
				),
			});
			void runtime.get().refreshQueue();
		}
		switch (event.type) {
			case "stream_state":
				if (event.status === "queued" && event.blocking) {
					runtime.stage({ queueBlocker: event.blocking, blockerResolved: false });
				} else if (event.status === "running") {
					runtime.stage({ queueBlocker: null, blockerResolved: false });
				}
				host.setStreamingActivity(event.status === "queued" ? "等待执行" : "正在分析请求");
				if (!host.isSuppressingEmits()) {
					host.emitStreamChange();
					void runtime.get().refreshQueue();
				}
				break;
			case "text_delta":
				runtime.stage({ streamingText: runtime.read("streamingText") + event.delta });
				if (!filePreview.activePreviewId) host.setStreamingActivity("正在组织回复");
				host.scheduleStreamChange();
				break;
			case "thinking_delta":
				runtime.stage({ streamingThinking: runtime.read("streamingThinking") + event.delta });
				host.scheduleStreamChange();
				break;
			case "tool_call_delta":
				// Buffered in pendingTraceDelta and fed to filePreview.maybePrepare once
				// per 40ms flush (or before any non-delta event) to avoid O(L^2) parsing.
				host.scheduleStreamChange();
				break;
			case "tool_call_start":
			case "tool_call_end":
				filePreview.maybePrepare(
					event.toolCallId,
					event.toolName,
					event.args,
				);
				host.flushStreamChange();
				break;
			case "tool_start":
				host.flushStreamChange();
				filePreview.maybeStart(event.toolCallId, event.toolName, event.args);
				runtime.stage({
					activeTools: [...runtime.read("activeTools").filter((tool) => tool.toolCallId !== event.toolCallId), {
						toolCallId: event.toolCallId,
						toolName: event.toolName,
						// Questionnaire options sit one level deeper than the generic tool
						// payload compactor keeps. Preserve this small, bounded payload so
						// the completed card can render every option immediately.
						args: event.toolName === "ask_user_question"
							? event.args
							: isSubagentToolName(event.toolName)
								? compactSubagentToolPayload(event.args)
								: compactToolPayload(event.args),
						contentOffset: runtime.read("streamingText").length,
					}],
				});
				host.emitStreamChange();
				break;
			case "tool_update": {
				if (event.args !== undefined) {
					filePreview.maybePrepare(event.toolCallId, event.toolName, event.args);
				}
				const currentActiveTools = runtime.read("activeTools");
				const existingTool = currentActiveTools.find((tool) => tool.toolCallId === event.toolCallId);
				const updatedTool: ChatToolRecord = {
					...(existingTool ?? {
						toolCallId: event.toolCallId,
						toolName: event.toolName,
						args: undefined,
						contentOffset: runtime.read("streamingText").length,
					}),
					toolName: event.toolName || existingTool?.toolName || "tool",
					...(event.args !== undefined
						? {
							args: event.toolName === "ask_user_question"
								? event.args
								: isSubagentToolName(event.toolName)
									? compactSubagentToolPayload(event.args)
									: compactToolPayload(event.args),
						}
						: {}),
					...(event.partialResult !== undefined
						? {
							partialResult: isSubagentToolName(event.toolName)
								? compactSubagentToolPayload(event.partialResult)
								: compactToolPayload(event.partialResult),
						}
						: {}),
				};
				runtime.stage({
					activeTools: [
						...currentActiveTools.filter((tool) => tool.toolCallId !== event.toolCallId),
						updatedTool,
					],
				});
				host.scheduleStreamChange();
				break;
			}
			case "tool_end": {
				host.flushStreamChange();
				filePreview.maybeFinish(event.toolCallId, event.toolName, event.result, event.isError, () => runtime.owns(owner));
				runtime.optimisticQuestionToolIds.delete(event.toolCallId);
				const currentCompletedTools = runtime.read("completedTools");
				const currentActiveTools = runtime.read("activeTools");
				const existingTool = currentCompletedTools.find((tool) => tool.toolCallId === event.toolCallId)
					?? currentActiveTools.find((tool) => tool.toolCallId === event.toolCallId);
				runtime.stage({
					completedTools: [
						...currentCompletedTools.filter((tool) => tool.toolCallId !== event.toolCallId),
						{
							...(existingTool ?? {
								toolCallId: event.toolCallId,
								toolName: event.toolName,
								args: undefined,
							}),
							// Preserve full result for ask_user_question (nested options) and todo
							// (full task-list snapshots). Generic compactToolPayload truncates arrays
							// beyond 24 items by appending a string marker and folds depth>=4 fields
							// like blockedBy, which causes TodoWidget's parseTasks to reject the
							// entire snapshot and stall live progress updates.
							// OpenUI replay also needs the complete approved program.
							result: event.toolName === "ask_user_question" || event.toolName === "todo" || event.toolName === "render_openui"
								? event.result
								: isSubagentToolName(event.toolName)
									? compactSubagentToolPayload(event.result)
									: compactToolPayload(event.result),
							isError: event.isError,
						},
					],
					activeTools: currentActiveTools.filter(
						(t) => t.toolCallId !== event.toolCallId,
					),
				});
				if (mutatesWiki(event.toolName)) {
					host.markWikiInvalidated();
				}
				host.emitStreamChange();
				break;
			}
			case "workspace_change":
				filePreview.handleWorkspaceChange(event, () => runtime.owns(owner));
				break;
			case "error": {
				host.flushStreamChange();
				filePreview.markActivePreviewError();
				// Keep the error separate from the reply text so the UI can render
				// it as a distinct, collapsible block rather than inline markdown.
				const existingError = runtime.read("streamingError");
				runtime.stage({
					streamingError: existingError ? `${existingError}\n${event.message}` : event.message,
				});
				host.emitStreamChange();
				break;
			}
			case "question":
				// Skip replays of questions the user already answered (the backend
				// may still hold the pending question briefly after the answer POST).
				if (runtime.answeredQuestionIds.has(event.questionId)) break;
				host.flushStreamChange();
				runtime.stage({
					pendingQuestion: {
						questionId: event.questionId,
						params: event.params,
						sessionId: owner.sessionId,
						turnId: owner.turnId ?? undefined,
					},
				});
				host.emitStreamChange();
				break;
			case "question_resolved":
				if (runtime.read("pendingQuestion")?.questionId === event.questionId) {
					runtime.stage({ pendingQuestion: null });
				}
				host.emitStreamChange();
				break;
			case "permission_request":
				// Skip replays of asks the user already decided (the backend may
				// re-push the event briefly after the decision POST lands).
				if (runtime.answeredPermissionIds.has(event.requestId)) break;
				host.flushStreamChange();
				runtime.stage({
					pendingPermission: {
						requestId: event.requestId,
						source: event.source ?? "tool_call",
						surface: event.surface ?? null,
						value: event.value ?? null,
						toolName: event.toolName ?? null,
						command: event.command ?? null,
						path: event.path ?? null,
						agentName: event.agentName ?? null,
						forwardedFrom: event.forwardedFrom ?? null,
						preview: event.preview ?? null,
						sessionId: owner.sessionId,
						turnId: owner.turnId ?? undefined,
					},
				});
				host.emitStreamChange();
				break;
			case "permission_resolved":
				if (runtime.read("pendingPermission")?.requestId === event.requestId) {
					runtime.stage({ pendingPermission: null });
				}
				host.emitStreamChange();
				break;
			case "turn_steered":
				host.setStreamingActivity("已注入转向指令", event.prompt.slice(0, 60));
				break;
			case "turn_steer_cancelled":
				host.emitStreamChange();
				break;
			case "done":
				host.flushStreamChange();
				// Final message set with full content
				if (event.fullText) {
					runtime.stage({ streamingText: event.fullText });
				}
				host.emitStreamChange();
				break;
			case "aborted":
				runtime.stage({ streamingError: event.message ?? "Stopped by user" });
				host.emitStreamChange();
				break;
			default:
				// Trace-only events (system_event, skill_loaded, skill_invoked,
				// text/thinking boundaries) still mutate streamingTrace via
				// applyChatTraceEvent above — publish so the UI renders them even
				// when no other event follows (e.g. auto_retry_start during a
				// long provider stall).
				host.scheduleStreamChange();
				break;
		}
	};

	return {
		hasPendingTraceDelta,
		flushPendingTraceDelta,
		resetPendingTraceDelta,
		handleStreamEvent,
	};
}
