import type { useTranslation } from "react-i18next";
import type { ChatMessage, ChatTraceStep } from "../../types/chat.js";
import { finalizeTraceSteps, traceStepsFromEvents, traceStepsFromLegacy } from "../../utils/chat-trace.js";
import { formatInterruptTime } from "./trace-format.js";

/** `content-visibility: auto` implies paint containment (`overflow: clip`),
 *  which clips user action bars, hover-lifted steer bubbles (`-translate-y-[6px]`
 *  at `collapsed-top`), steer FLIP glides, and negative-margin btw notices. */
export function canUseHistoryContentVisibility(
	message: ChatMessage,
	liveBodies: boolean,
	hasPendingQuestion: boolean,
	renderSettledSteers: boolean,
): boolean {
	if (liveBodies || hasPendingQuestion || message.role === "user" || renderSettledSteers) return false;
	return message.notificationKind !== "btw" && !message.content.startsWith("📌 旁注问答");
}

export function traceContainsAssistantText(message: ChatMessage): boolean {
	if (message.trace?.some((step) => (step.kind === "progress" || step.kind === "answer") && Boolean(step.text?.trim()))) return true;
	return Boolean(message.traceEvents?.some((record) => (
		record.event.type === "text_delta" && Boolean(record.event.delta.trim())
	)));
}

export function resolveTurnInterruptTime(messages: ChatMessage[], fallbackCreatedAt?: string): string | number | undefined {
	for (let i = messages.length - 1; i >= 0; i -= 1) {
		const message = messages[i]!;
		if (message.traceFinishedAt) return message.traceFinishedAt;
		const lastEvent = message.traceEvents?.at(-1);
		if (lastEvent?.occurredAt) return lastEvent.occurredAt;
		if (Number.isFinite(message.timestamp)) return message.timestamp;
	}
	return fallbackCreatedAt;
}

export function extractMergedPrefixSteps(
	messages: ChatMessage[],
	restoredQuestionId: string,
	turnIndex: number,
	interruptedAt: string | number | undefined,
	resumedAt: string | number | undefined,
	t: ReturnType<typeof useTranslation>["t"],
): { steps: ChatTraceStep[]; questionToolCallId: string } {
	const rawSteps: ChatTraceStep[] = [];
	for (const message of messages) {
		const steps = message.trace?.length
			? message.trace
			: message.traceEvents?.length
				? finalizeTraceSteps(traceStepsFromEvents(message.traceEvents))
				: traceStepsFromLegacy(message.content, message.thinking, message.tools);
		for (const step of steps) {
			if (step.kind === "error") continue;
			rawSteps.push({
				...step,
				id: `merged:${turnIndex}:${step.id}`,
				kind: step.kind === "answer" ? "progress" : step.kind,
				status: step.isError ? "error" : "completed",
			});
		}
	}
	let matchedToolCallId: string | undefined;
	for (let i = rawSteps.length - 1; i >= 0; i -= 1) {
		const step = rawSteps[i]!;
		if (step.kind === "tool" && (step.questionId === restoredQuestionId || step.toolName === "ask_user_question")) {
			const toolCallId = step.toolCallId || `restored:${restoredQuestionId}`;
			rawSteps[i] = { ...step, status: "completed", toolCallId };
			matchedToolCallId = toolCallId;
			break;
		}
	}
	if (!matchedToolCallId) {
		matchedToolCallId = `restored:${restoredQuestionId}`;
		rawSteps.push({
			id: `merged:${turnIndex}:tool:ask_user_question:${restoredQuestionId}`,
			kind: "tool",
			status: "completed",
			title: "ask_user_question",
			toolName: "ask_user_question",
			toolCallId: matchedToolCallId,
			questionId: restoredQuestionId,
		});
	}
	const interruptedLabel = formatInterruptTime(interruptedAt);
	if (interruptedLabel) {
		const resumedLabel = formatInterruptTime(resumedAt);
		rawSteps.push({
			id: `merged:${turnIndex}:interrupt:${restoredQuestionId}`,
			kind: "system",
			status: "completed",
			title: resumedLabel
				? t("chat.trace.steps.interruptedAndResumed", "{{interruptedAt}} 会话中断 · {{resumedAt}} 恢复续接", {
					interruptedAt: interruptedLabel,
					resumedAt: resumedLabel,
				})
				: t("chat.trace.workStatus.interruptedAt", "{{time}} 曾中断", { time: interruptedLabel }),
			eventType: "session_interrupted_resumed",
		});
	}
	return { steps: rawSteps, questionToolCallId: matchedToolCallId };
}
