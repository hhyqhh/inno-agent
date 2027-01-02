import type { InlineImage } from "../api/chat.js";
import type { ChatAttachments, ChatMessage, ChatToolRecord, ChatTraceStep, StreamSnapshot } from "../types/chat.js";
import type { InnoSettings } from "../types/settings.js";
import { finalizeTraceSteps, traceStepsFromEvents, traceTerminalState } from "../utils/chat-trace.js";
import { diffModelConfigs, resolveEffectiveModelConfig } from "../utils/model-switch.js";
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

/** Build the optimistic transient user bubble appended when a web turn starts. */
export function buildOptimisticUserMessage(params: {
	prevMessages: ChatMessage[];
	prompt: string;
	clientRequestId: string;
	images?: InlineImage[];
	attachments?: ChatAttachments;
	channel?: string;
	settings: InnoSettings | null | undefined;
}): ChatMessage {
	const { prevMessages, prompt, clientRequestId, images, attachments, channel, settings } = params;
	const isManualCompactionPrompt = prompt.trim() === "/compact-now";
	let previousModelConfig: ChatMessage["modelConfig"];
	if (!isManualCompactionPrompt) {
		for (let idx = prevMessages.length - 1; idx >= 0; idx -= 1) {
			const candidate = prevMessages[idx];
			if (candidate?.role === "user" && candidate.modelConfig) {
				previousModelConfig = candidate.modelConfig;
				break;
			}
		}
	}
	const currentModelConfig = isManualCompactionPrompt
		? undefined
		: resolveEffectiveModelConfig(settings);
	const modelSwitch = isManualCompactionPrompt
		? undefined
		: diffModelConfigs(previousModelConfig, currentModelConfig);
	return {
		role: "user",
		content: prompt,
		timestamp: Date.now(),
		renderKey: `client:${clientRequestId}`,
		images: images?.map(({ data, mimeType }) => ({
			previewUrl: `data:${mimeType};base64,${data}`,
			mimeType,
		})),
		attachments,
		...(channel ? { channel } : {}),
		...(currentModelConfig ? { modelConfig: currentModelConfig } : {}),
		...(modelSwitch ? { modelSwitch } : {}),
		transient: true,
		complete: false,
	};
}

/** Build the baseline history + resumed transient user bubble for `resumeStream`. */
export function buildResumedMessages(history: ChatMessage[], stream: StreamSnapshot): ChatMessage[] {
	return [
		...history.slice(0, stream.baselineMessageCount),
		{
			role: "user",
			content: stream.inputSnapshot.prompt,
			timestamp: Date.parse(stream.inputSnapshot.submittedAt) || Date.now(),
			images: stream.inputSnapshot.images
				.filter((image) => image.previewUrl)
				.map((image) => ({ previewUrl: image.previewUrl!, mimeType: image.mimeType })),
			attachments: stream.inputSnapshot.attachments,
			turnId: stream.turnId,
			// Preserve a stable renderKey across the resumed-transient -> canonical
			// history handoff so React keeps the existing user bubble mounted instead
			// of remounting and replaying its entry animation on `done`.
			renderKey: stream.clientRequestId ? `client:${stream.clientRequestId}` : `turn:${stream.turnId}`,
			transient: true,
			complete: false,
		},
	];
}

/**
 * Showcase replay and older servers do not return trace sidecar fields.
 * Attach the just-rendered live trace onto the newest canonical assistant
 * message so the timeline does not vanish at the done -> history swap boundary.
 */
export function attachLiveTraceToCanonicalHistory(
	history: ChatMessage[],
	liveTrace: { steps: ChatTraceStep[]; startedAt: string | null; finishedAt: string | null },
): ChatMessage[] {
	if (!liveTrace.steps.length) return history;
	let assistantIndex = -1;
	for (let index = history.length - 1; index >= 0; index -= 1) {
		if (history[index]?.role === "assistant") {
			assistantIndex = index;
			break;
		}
	}
	if (assistantIndex < 0) return history;
	const canonicalTrace = history[assistantIndex];
	const hasCanonicalTrace = Boolean(
		canonicalTrace?.traceEvents?.length
		|| canonicalTrace?.trace?.some((step) => step.kind !== "skill"),
	);
	if (hasCanonicalTrace || canonicalTrace?.notificationKind === "compaction") return history;
	const next = history.slice();
	next[assistantIndex] = {
		...canonicalTrace!,
		trace: finalizeTraceSteps(liveTrace.steps),
		traceStartedAt: liveTrace.startedAt ?? undefined,
		traceFinishedAt: liveTrace.finishedAt ?? new Date().toISOString(),
	};
	return next;
}

/** Build the fallback transient assistant message when a turn ends without persistence. */
export function buildTransientAssistantMessage(params: {
	content: string;
	thinking: string;
	completedTools: ChatToolRecord[];
	streamingTrace: ChatTraceStep[];
	startedAt: string | null;
	finishedAt: string | null;
	error: string;
	turnId: string | null;
}): ChatMessage {
	const { content, thinking, completedTools, streamingTrace, startedAt, finishedAt, error, turnId } = params;
	return {
		role: "assistant",
		content,
		timestamp: Date.now(),
		thinking: thinking || undefined,
		tools: completedTools.length ? completedTools : undefined,
		trace: streamingTrace.length ? finalizeTraceSteps(streamingTrace) : undefined,
		traceStartedAt: startedAt ?? undefined,
		traceFinishedAt: finishedAt ?? new Date().toISOString(),
		error,
		turnId: turnId ?? undefined,
		transient: true,
		complete: false,
	};
}
