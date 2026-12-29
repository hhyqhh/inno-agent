import { stopJobRun } from "../api/jobs.js";
import type { ChatMessage, ChatStreamEvent, ChatTraceStep, PendingPermission, PendingQuestion } from "../types/chat.js";
import type { JobRunStreamEvent } from "../types/jobs.js";
import { applyChatTraceEvent, finalizeTraceSteps } from "../utils/chat-trace.js";

export interface JobStreamAdapterHost {
	getCurrentSessionId: () => string | null;
	createClientRequestId: () => string;
	getPendingQuestion: () => PendingQuestion | null;
	setPendingQuestion: (question: PendingQuestion | null) => void;
	getPendingPermission: () => PendingPermission | null;
	setPendingPermission: (permission: PendingPermission | null) => void;
	hasAnsweredPermission: (requestId: string) => boolean;
	appendMessage: (message: ChatMessage) => void;
	removeTransientMessageByTurnId: (turnId: string) => void;
	emitChange: () => void;
	scheduleStreamChange: () => void;
	flushStreamChange: () => void;
}

/**
 * Adapter for manual "run now" job streams rendered inside a conversation.
 * Keeps job-stream state isolated from main chat SSE ownership while delegating
 * all canonical message mutations back through the single ChatStore host.
 */
export class ChatJobStreamAdapter {
	streaming = false;
	sessionId: string | null = null;
	trace: ChatTraceStep[] = [];
	text = "";
	startedAt: string | null = null;
	error = "";
	private userMessageId: string | null = null;
	private controller: AbortController | null = null;

	constructor(private readonly host: JobStreamAdapterHost) {}

	get signal(): AbortSignal | null {
		return this.controller?.signal ?? null;
	}

	get inCurrentSession(): boolean {
		return this.sessionId !== null && this.sessionId === this.host.getCurrentSessionId();
	}

	begin(sessionId: string): void {
		if (!sessionId || this.host.getCurrentSessionId() !== sessionId) return;
		this.controller?.abort();
		this.streaming = true;
		this.sessionId = sessionId;
		this.controller = new AbortController();
		this.trace = [];
		this.text = "";
		this.startedAt = new Date().toISOString();
		this.error = "";
		this.host.emitChange();
	}

	cancel(): void {
		const sessionId = this.sessionId;
		this.controller?.abort();
		if (sessionId) {
			void stopJobRun(sessionId).catch(() => {});
		}
	}

	applyEvent(event: JobRunStreamEvent): void {
		if (!this.streaming) return;
		if (event.type === "job_state" || event.type === "job_result") return;
		const chatEvent: ChatStreamEvent = event.type === "tool_end"
			? { type: "tool_end", toolCallId: event.toolCallId, toolName: event.toolName, result: event.result, isError: event.isError === true }
			: event.type === "error"
				? { type: "error", message: event.message, persisted: false }
				: event;
		this.trace = applyChatTraceEvent(this.trace, chatEvent, new Date().toISOString());
		if (event.type === "text_delta") {
			this.text += event.delta;
		} else if (event.type === "error") {
			this.error = this.error ? `${this.error}\n${event.message}` : event.message;
		} else if (event.type === "question") {
			this.host.setPendingQuestion({
				questionId: event.questionId,
				params: event.params,
				sessionId: this.sessionId ?? undefined,
				turnId: event.turnId,
			});
		} else if (event.type === "question_resolved") {
			if (this.host.getPendingQuestion()?.questionId === event.questionId) {
				this.host.setPendingQuestion(null);
			}
		} else if (event.type === "permission_request") {
			if (!this.host.hasAnsweredPermission(event.requestId)) {
				this.host.setPendingPermission({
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
					sessionId: this.sessionId ?? undefined,
					turnId: event.turnId,
				});
			}
		} else if (event.type === "permission_resolved") {
			if (this.host.getPendingPermission()?.requestId === event.requestId) {
				this.host.setPendingPermission(null);
			}
		}
		this.host.scheduleStreamChange();
	}

	appendUserMessage(sessionId: string, content: string): string | null {
		const trimmed = content.trim();
		if (!sessionId || !trimmed || this.host.getCurrentSessionId() !== sessionId) return null;
		const messageId = `job-user:${this.host.createClientRequestId()}`;
		this.host.appendMessage({
			role: "user",
			content,
			timestamp: Date.now(),
			channel: "scheduler",
			turnId: messageId,
			transient: true,
			complete: false,
		});
		this.userMessageId = messageId;
		this.host.emitChange();
		return messageId;
	}

	discard(): void {
		this.host.flushStreamChange();
		this.controller?.abort();
		this.controller = null;
		this.streaming = false;
		const messageId = this.userMessageId;
		const sessionId = this.sessionId;
		this.clearLiveNamespace(sessionId);
		this.userMessageId = null;
		if (!messageId) return;
		this.host.removeTransientMessageByTurnId(messageId);
		this.host.emitChange();
	}

	settleStopped(jobId: string, stoppedLabel: string): void {
		this.host.flushStreamChange();
		this.streaming = false;
		const text = this.text.trim();
		const trace = applyChatTraceEvent(
			this.trace,
			{ type: "aborted", message: stoppedLabel, persisted: false },
			new Date().toISOString(),
		);
		this.appendSettledMessage(jobId, text || stoppedLabel, trace, "aborted");
	}

	settle(jobId: string, content: string): void {
		this.host.flushStreamChange();
		this.streaming = false;
		const trace = finalizeTraceSteps(this.trace);
		this.appendSettledMessage(jobId, content, trace, "stop");
	}

	private clearLiveNamespace(sessionId: string | null): void {
		this.sessionId = null;
		this.controller = null;
		this.trace = [];
		this.text = "";
		this.error = "";
		if (this.host.getPendingQuestion()?.sessionId === sessionId) {
			this.host.setPendingQuestion(null);
		}
		if (this.host.getPendingPermission()?.sessionId === sessionId) {
			this.host.setPendingPermission(null);
		}
	}

	private appendSettledMessage(
		jobId: string,
		content: string,
		trace: ChatTraceStep[],
		piStopReason: "stop" | "aborted",
	): void {
		const sessionId = this.sessionId;
		const startedAt = this.startedAt;
		this.clearLiveNamespace(sessionId);
		if (!sessionId || sessionId !== this.host.getCurrentSessionId()) return;
		this.host.appendMessage({
			role: "assistant",
			content,
			timestamp: Date.now(),
			channel: "scheduler",
			turnId: `job:${jobId}:${this.host.createClientRequestId()}`,
			trace,
			traceStartedAt: startedAt ?? undefined,
			traceFinishedAt: new Date().toISOString(),
			stopReason: piStopReason,
			transient: false,
			complete: true,
		});
		this.host.emitChange();
	}
}
