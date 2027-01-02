import { AsyncLocalStorage } from "node:async_hooks";
import type { AgentSession, AgentSessionEvent, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { ImageContent } from "@earendil-works/pi-ai";
import { logger } from "../logger.js";

/**
 * Native image compatibility helpers, AsyncLocalStorage-backed `pi.on("context")`
 * turn overlays, and tiered image-payload retry/fallback logic.
 */

interface TurnContextOverlay {
	attachmentContext?: string;
	getSteerContexts?: () => ReadonlyArray<SteerTurnContextEntry>;
	imageFilter?: "history" | "all";
}

const turnContextStorage = new AsyncLocalStorage<TurnContextOverlay>();

/**
 * Apply the currently active turn context overlays (ephemeral attachment/steer
 * context and tiered native-image stripping) to a model-bound message array.
 */
function applyTurnContextOverlay(
	messages: AgentMessages,
	overlay: TurnContextOverlay | undefined = turnContextStorage.getStore(),
): AgentMessages {
	if (!overlay) return messages;
	let next = messages;
	if (overlay.attachmentContext || overlay.getSteerContexts) {
		const steerContexts = overlay.getSteerContexts ? overlay.getSteerContexts() : [];
		next = applyTurnAndSteerContexts(next, overlay.attachmentContext, steerContexts);
	}
	if (overlay.imageFilter === "all") {
		next = withoutNativeImageBlocks(next);
	} else if (overlay.imageFilter === "history") {
		next = withoutHistoryImageBlocks(next);
	}
	return next;
}

/**
 * Register the official PI `context` extension hook so turn-scoped attachment
 * contexts and native-image fallback transforms run cleanly through PI's
 * documented extension pipeline instead of monkey-patching `agent.transformContext`.
 */
export function registerTurnContextHook(pi: ExtensionAPI): void {
	pi.on("context", (event) => {
		const overlay = turnContextStorage.getStore();
		if (!overlay) return undefined;
		const next = applyTurnContextOverlay(event.messages as AgentMessages, overlay);
		return next === event.messages ? undefined : { messages: next };
	});
}

const rejectedNativeImageModels = new WeakMap<AgentSession, Set<string>>();

export function nativeImageModelKey(session: AgentSession): string {
	return JSON.stringify([
		session.model?.provider ?? "unknown",
		session.model?.baseUrl ?? "unknown",
		session.model?.id ?? "unknown",
	]);
}

function hasRejectedNativeImages(session: AgentSession): boolean {
	return rejectedNativeImageModels.get(session)?.has(nativeImageModelKey(session)) ?? false;
}

function rememberNativeImageRejection(session: AgentSession): void {
	const rejected = rejectedNativeImageModels.get(session) ?? new Set<string>();
	rejected.add(nativeImageModelKey(session));
	rejectedNativeImageModels.set(session, rejected);
}

function modelAllowsNativeImages(session: AgentSession): boolean {
	return Boolean(
		session.model?.input.includes("image") &&
		!hasRejectedNativeImages(session),
	);
}

export function nativeImagesForSession(
	session: AgentSession,
	images?: ImageContent[],
): ImageContent[] | undefined {
	if (!images?.length) return undefined;
	if (modelAllowsNativeImages(session)) return images;
	logger.info(
		{
			provider: session.model?.provider,
			model: session.model?.id,
			imageCount: images.length,
		},
		"native image payload omitted for text-only model; workspace OCR fallback remains available",
	);
	return undefined;
}

type AgentMessages = AgentSession["agent"]["state"]["messages"];

function isImageBlock(item: unknown): boolean {
	return Boolean(
		item && typeof item === "object" &&
		["image", "image_url"].includes(String((item as { type?: unknown }).type)),
	);
}

function messageHasImageBlock(message: unknown): boolean {
	const content = (message as { content?: unknown }).content;
	return Array.isArray(content) && content.some(isImageBlock);
}

/** Index of the last user message (the current turn), or -1. */
function lastUserMessageIndex(messages: AgentMessages): number {
	for (let index = messages.length - 1; index >= 0; index--) {
		if (messages[index].role === "user") return index;
	}
	return -1;
}

/**
 * Image blocks anywhere in the context except the current turn's user message.
 */
function hasHistoryImageBlocks(messages: AgentMessages): boolean {
	const currentTurn = lastUserMessageIndex(messages);
	return messages.some((message, index) => index !== currentTurn && messageHasImageBlock(message));
}

const NATIVE_IMAGE_OMITTED_NOTICE = [
	"[当前 Provider 无法接收图片内容，因此这张图片没有发送给模型。",
	"你并没有看到图片；不要猜测或声称已经看到。",
	"如需识别，请使用对话中提供的工作区图片路径调用 ocr_image。",
	"read 工具返回“Read image file”也不代表你看到了图片。",
	"如果 OCR 无法提供足够信息，请明确说明限制。]",
].join("");

const HISTORY_IMAGE_OMITTED_NOTICE = [
	"[较早轮次的图片已从本次请求的上下文中移除（请求体过大）。",
	"你当前只能看到本轮新发送的图片；不要声称看到了被移除的历史图片。]",
].join("");

function withoutNativeImageBlocks(messages: AgentMessages): AgentMessages {
	return messages.map((message) => {
		const content = (message as { content?: unknown }).content;
		if (!Array.isArray(content)) return message;
		const filtered = content.filter((item) => !isImageBlock(item));
		if (filtered.length === content.length) return message;
		return {
			...message,
			content: filtered.length > 0
				? [...filtered, { type: "text", text: NATIVE_IMAGE_OMITTED_NOTICE }]
				: [{ type: "text", text: NATIVE_IMAGE_OMITTED_NOTICE }],
		};
	}) as AgentMessages;
}

function withoutHistoryImageBlocks(messages: AgentMessages): AgentMessages {
	const currentTurn = lastUserMessageIndex(messages);
	return messages.map((message, index) => {
		if (index === currentTurn) return message;
		const content = (message as { content?: unknown }).content;
		if (!Array.isArray(content)) return message;
		const filtered = content.filter((item) => !isImageBlock(item));
		if (filtered.length === content.length) return message;
		return {
			...message,
			content: filtered.length > 0
				? [...filtered, { type: "text", text: HISTORY_IMAGE_OMITTED_NOTICE }]
				: [{ type: "text", text: HISTORY_IMAGE_OMITTED_NOTICE }],
		};
	}) as AgentMessages;
}

async function promptWithoutNativeImages(
	session: AgentSession,
	prompt: string,
): Promise<void> {
	const parent = turnContextStorage.getStore();
	await turnContextStorage.run({ ...parent, imageFilter: "all" }, () => session.prompt(prompt));
}

export interface SteerTurnContextEntry {
	prompt: string;
	context: string;
}

function appendExtraToMessage(message: AgentMessages[number], extra: string): AgentMessages[number] | null {
	const record = message as { role?: string; content?: unknown };
	if (typeof record.content === "string") {
		return { ...message, content: `${record.content}\n\n${extra}` } as AgentMessages[number];
	}
	if (Array.isArray(record.content)) {
		return {
			...message,
			content: [...record.content, { type: "text" as const, text: extra }],
		} as AgentMessages[number];
	}
	return null;
}

function userMessagePlainText(message: AgentMessages[number]): string {
	const record = message as { content?: unknown };
	if (typeof record.content === "string") return record.content;
	if (Array.isArray(record.content)) {
		return record.content
			.filter((part): part is { type: "text"; text: string } =>
				Boolean(part && typeof part === "object" && (part as { type?: unknown }).type === "text" && typeof (part as { text?: unknown }).text === "string"))
			.map((part) => part.text)
			.join("\n");
	}
	return "";
}

function appendToLastUserMessage(messages: AgentMessages, extra: string): AgentMessages {
	for (let i = messages.length - 1; i >= 0; i--) {
		const message = messages[i] as { role?: string; content?: unknown };
		if (message.role !== "user") continue;
		const updated = appendExtraToMessage(messages[i]!, extra);
		if (!updated) continue;
		const copy = [...messages];
		copy[i] = updated;
		return copy;
	}
	return messages;
}

function applyTurnAndSteerContexts(
	messages: AgentMessages,
	attachmentContext: string | undefined,
	steerContexts: ReadonlyArray<SteerTurnContextEntry>,
): AgentMessages {
	if (!attachmentContext && steerContexts.length === 0) return messages;
	if (steerContexts.length === 0) {
		return attachmentContext ? appendToLastUserMessage(messages, attachmentContext) : messages;
	}
	const copy = [...messages];
	const claimedIndexes = new Set<number>();
	// Match steer contexts from newest to oldest against the user messages added
	// during this turn so each steer carries its own attachment/skill context
	// without leaking into the persisted session JSONL.
	for (let s = steerContexts.length - 1; s >= 0; s--) {
		const entry = steerContexts[s]!;
		if (!entry.context) continue;
		const needle = entry.prompt.trim();
		for (let i = copy.length - 1; i >= 0; i--) {
			if (claimedIndexes.has(i)) continue;
			const msg = copy[i] as { role?: string };
			if (msg.role !== "user") continue;
			const text = userMessagePlainText(copy[i]!).trim();
			if (needle && text !== needle) continue;
			const updated = appendExtraToMessage(copy[i]!, entry.context);
			if (updated) {
				copy[i] = updated;
				claimedIndexes.add(i);
			}
			break;
		}
	}
	if (attachmentContext) {
		for (let i = copy.length - 1; i >= 0; i--) {
			if (claimedIndexes.has(i)) continue;
			const msg = copy[i] as { role?: string };
			if (msg.role !== "user") continue;
			const updated = appendExtraToMessage(copy[i]!, attachmentContext);
			if (updated) {
				copy[i] = updated;
				break;
			}
		}
	}
	return copy;
}

/**
 * Run `run` with a temporary transformContext that appends the attachment
 * context block (and any mid-turn steer attachment/skill contexts) to the
 * corresponding user messages just before they reach the model.
 */
export async function withAttachmentContext(
	_session: AgentSession,
	attachmentContext: string | undefined,
	run: () => Promise<void>,
	getSteerContexts?: () => ReadonlyArray<SteerTurnContextEntry>,
): Promise<void> {
	if (!attachmentContext && !getSteerContexts) {
		await run();
		return;
	}
	const parent = turnContextStorage.getStore();
	await turnContextStorage.run(
		{ ...parent, attachmentContext, getSteerContexts },
		run,
	);
}

async function promptWithTrimmedHistoryImages(
	session: AgentSession,
	prompt: string,
	nativeImages: ImageContent[] | undefined,
): Promise<void> {
	const parent = turnContextStorage.getStore();
	await turnContextStorage.run(
		{ ...parent, imageFilter: "history" },
		() => session.prompt(prompt, nativeImages?.length ? { images: nativeImages } : undefined),
	);
}

export function isNativeImagePayloadError(message: string | undefined): boolean {
	if (!message) return false;
	const normalized = message.toLowerCase();
	if (/only supports? text( |-)?input/.test(normalized)) return true;
	const mentionsImagePayload = /image_url|image message|image input|image content|vision/.test(normalized);
	const rejectsPayload = /unknown variant|expected [`'"]?text|unsupported|not support|does not support|invalid|malformed|decode failed|too large/.test(normalized);
	return mentionsImagePayload && rejectsPayload;
}

export function isNativeImageCapabilityError(message: string | undefined): boolean {
	if (!message) return false;
	const normalized = message.toLowerCase();
	if (/only supports? text( |-)?input/.test(normalized)) return true;
	if (/unknown variant.{0,80}image_url|image_url.{0,80}unknown variant/.test(normalized)) return true;
	if (/expected [`'"]?text.{0,80}(?:image|vision)|(?:image|vision).{0,80}expected [`'"]?text/.test(normalized)) {
		return true;
	}
	return /(?:image|vision).{0,80}(?:unsupported|not support|does not support)|(?:unsupported|not support|does not support).{0,80}(?:image|vision)/.test(normalized) &&
		!/format|mime|base64|decode|dimension|resolution|too large|file size/.test(normalized);
}

export function isOversizedPayloadError(message: string | undefined): boolean {
	if (!message) return false;
	return /^\s*413\b|\brequest entity too large\b|\bpayload too large\b|\bcontent too large\b/i.test(message);
}

export function eventErrorMessage(event: AgentSessionEvent): string | undefined {
	if (event.type === "message_update" && event.assistantMessageEvent.type === "error") {
		return event.assistantMessageEvent.error.errorMessage;
	}
	if (
		event.type === "message_end" &&
		event.message.role === "assistant" &&
		event.message.stopReason === "error"
	) {
		return event.message.errorMessage;
	}
	return undefined;
}

function lastAssistantError(session: AgentSession): string | undefined {
	for (let index = session.messages.length - 1; index >= 0; index--) {
		const message = session.messages[index];
		if (message.role !== "assistant") continue;
		return message.stopReason === "error" ? message.errorMessage : undefined;
	}
	return undefined;
}

function restoreSessionBeforeFailedPrompt(session: AgentSession, previousLeafId: string | null): void {
	if (previousLeafId) {
		session.sessionManager.branch(previousLeafId);
	} else {
		session.sessionManager.resetLeaf();
	}
	session.refreshContext();
}

export interface NativeImageRetryCallbacks {
	onRetry?: () => void;
	onFallback: (errorMessage: string) => void;
}

/**
 * Run a prompt with native images, degrading gracefully across 3 tiers:
 * native attempt -> strip history images on 413 -> strip all images and fall back to OCR.
 */
export async function promptWithNativeImageFallback(
	session: AgentSession,
	prompt: string,
	nativeImages: ImageContent[] | undefined,
	callbacks: NativeImageRetryCallbacks,
	fallbackPrompt?: string,
): Promise<void> {
	const allowsNativeImages = modelAllowsNativeImages(session);
	if (!allowsNativeImages) {
		await promptWithoutNativeImages(session, fallbackPrompt ?? prompt);
		return;
	}

	const previousLeafId = session.sessionManager.getLeafId();
	let thrownError: unknown;
	try {
		await session.prompt(prompt, nativeImages ? { images: nativeImages } : undefined);
	} catch (error) {
		thrownError = error;
	}
	let errorMessage = thrownError !== undefined
		? (thrownError instanceof Error ? thrownError.message : String(thrownError))
		: lastAssistantError(session);

	if (
		errorMessage &&
		isOversizedPayloadError(errorMessage) &&
		hasHistoryImageBlocks(session.messages)
	) {
		logger.warn(
			{
				provider: session.model?.provider,
				model: session.model?.id,
				errorMessage,
			},
			"request body too large; retrying the turn with history images stripped from context",
		);
		restoreSessionBeforeFailedPrompt(session, previousLeafId);
		callbacks.onRetry?.();
		thrownError = undefined;
		try {
			await promptWithTrimmedHistoryImages(session, prompt, nativeImages);
		} catch (error) {
			thrownError = error;
		}
		errorMessage = thrownError !== undefined
			? (thrownError instanceof Error ? thrownError.message : String(thrownError))
			: lastAssistantError(session);
		if (!errorMessage) return;
	}

	const contextHasImages = Boolean(nativeImages?.length) || hasHistoryImageBlocks(session.messages);
	const payloadRejected = isNativeImagePayloadError(errorMessage) ||
		(contextHasImages && isOversizedPayloadError(errorMessage));
	if (!payloadRejected) {
		if (thrownError) throw thrownError;
		return;
	}

	if (isNativeImageCapabilityError(errorMessage)) {
		rememberNativeImageRejection(session);
	}
	logger.warn(
		{
			provider: session.model?.provider,
			model: session.model?.id,
			errorMessage,
		},
		"provider rejected native image payload; retrying the turn with workspace OCR fallback",
	);
	restoreSessionBeforeFailedPrompt(session, previousLeafId);
	callbacks.onFallback(errorMessage ?? "Provider rejected the native image payload.");
	await promptWithoutNativeImages(session, fallbackPrompt ?? prompt);
}
