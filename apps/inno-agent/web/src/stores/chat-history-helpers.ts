import type { ChatAttachments, ChatMessage, ChatTraceStep } from "../types/chat.js";
import { finalizeTraceSteps, traceStepsFromEvents, traceTerminalState } from "../utils/chat-trace.js";
import { skillMessageFromContent } from "../utils/skill-message-collapse.js";

function valuesStructurallyEqual(a: unknown, b: unknown): boolean {
	if (Object.is(a, b)) return true;
	if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
		for (let i = 0; i < a.length; i += 1) {
			if (!valuesStructurallyEqual(a[i], b[i])) return false;
		}
		return true;
	}
	const aRecord = a as Record<string, unknown>;
	const bRecord = b as Record<string, unknown>;
	const aKeys = Object.keys(aRecord);
	const bKeys = Object.keys(bRecord);
	if (aKeys.length !== bKeys.length) return false;
	for (const key of aKeys) {
		if (!Object.hasOwn(bRecord, key)) return false;
		if (!valuesStructurallyEqual(aRecord[key], bRecord[key])) return false;
	}
	return true;
}

/**
 * Reuse unchanged canonical message object references across end-of-turn
 * reloads so React.memo on settled history rows stays intact instead of
 * re-rendering the entire conversation after every reply.
 */
function isSettledCanonicalMessage(message: ChatMessage | undefined): message is ChatMessage {
	return Boolean(message) && !message!.transient && message!.complete !== false;
}

export function mergeCanonicalMessages(previous: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
	const byEntryId = new Map<string, ChatMessage>();
	for (const message of previous) {
		if (isSettledCanonicalMessage(message) && message.entryId) {
			byEntryId.set(message.entryId, message);
		}
	}
	return incoming.map((message, index) => {
		const prevAtIndex = previous[index];
		const candidate = message.entryId
			? byEntryId.get(message.entryId)
			: (isSettledCanonicalMessage(prevAtIndex) ? prevAtIndex : undefined);
		const inheritedRenderKey = candidate?.renderKey
			?? (prevAtIndex?.renderKey && prevAtIndex.transient && prevAtIndex.role === message.role
				? prevAtIndex.renderKey
				: undefined);
		const normalized: ChatMessage = {
			...message,
			...(inheritedRenderKey ? { renderKey: inheritedRenderKey } : {}),
			complete: true,
			transient: false,
		};
		if (candidate && valuesStructurallyEqual({ ...candidate, complete: true, transient: false }, normalized)) {
			return candidate;
		}
		return normalized;
	});
}

export function hasAttachmentFiles(attachments?: ChatAttachments): boolean {
	return Boolean(
		attachments && (
			attachments.bindings.some((binding) => binding.files.length > 0)
			|| attachments.loose.length > 0
			|| (attachments.sessionRefs?.length ?? 0) > 0
		),
	);
}

/**
 * The user message "regenerate" would re-send for a cold-loaded session.
 * Only the most recent user turn qualifies, and only when the history alone
 * can replay it: channel/scheduler turns, image uploads and file-attachment
 * turns all carry context that is lost on reload, so they stay non-retryable.
 */
export function lastRetryableUserMessage(messages: ChatMessage[]): ChatMessage | undefined {
	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];
		if (message?.role !== "user") continue;
		if (message.channel && message.channel !== "web") return undefined;
		if (message.images?.length) return undefined;
		if (hasAttachmentFiles(message.attachments)) return undefined;
		if (!message.content.trim()) return undefined;
		return message;
	}
	return undefined;
}

export function createClientRequestId(): string {
	try {
		if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
	} catch {
		// randomUUID is unavailable in some non-secure or embedded browser contexts.
	}

	const bytes = new Uint8Array(16);
	try {
		if (typeof globalThis.crypto?.getRandomValues === "function") globalThis.crypto.getRandomValues(bytes);
		else throw new Error("Web Crypto unavailable");
	} catch {
		for (let index = 0; index < bytes.length; index++) bytes[index] = Math.floor(Math.random() * 256);
	}
	bytes[6] = (bytes[6] & 0x0f) | 0x40;
	bytes[8] = (bytes[8] & 0x3f) | 0x80;
	const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function withTraceMessages(messages: ChatMessage[]): ChatMessage[] {
	const tracedMessages = messages.map((message) => {
		if (message.role !== "assistant" || message.trace || !message.traceEvents?.length) return message;
		const terminalState = traceTerminalState(message.traceEvents, message.stopReason, message.error);
		const traceSteps = traceStepsFromEvents(message.traceEvents);
		return {
			...message,
			trace: terminalState?.status === "unknown" ? traceSteps : finalizeTraceSteps(traceSteps),
		};
	});

	// Skill user messages are intentionally hidden in the conversation. If a
	// cold-start history predates trace sidecars (or the sidecar is missing),
	// keep the skill invocation visible in the assistant timeline instead of
	// losing both the skill row and the answer that follows it.
	return tracedMessages.map((message, index) => {
		if (message.role !== "assistant") return message;

		const skillMessage = skillMessageFromContent(tracedMessages[index - 1]?.content ?? "");
		if (!skillMessage) return message;

		const hasSkillStep = message.trace?.some(
			(step) => step.kind === "skill" && step.skillName === skillMessage.skillName,
		);
		if (hasSkillStep) return message;

		const skillStep: ChatTraceStep = {
			id: `skill:restored:${index}:${skillMessage.skillName}`,
			kind: "skill",
			status: "completed",
			title: `已展开技能 · ${skillMessage.skillName}`,
			titleKey: "chat.trace.steps.skillExpanded",
			titleParams: { skillName: skillMessage.skillName },
			skillName: skillMessage.skillName,
			...(skillMessage.args ? { skillArgs: skillMessage.args } : {}),
			skillState: "expanded",
		};

		return {
			...message,
			trace: [skillStep, ...(message.trace ?? [])],
		};
	});
}
