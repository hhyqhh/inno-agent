/**
 * Hook & UI notification context isolation.
 *
 * Keeps non-conversational UI banners / hook `systemMessage`s visible in the
 * session ledger and Web timeline while excluding them from the LLM prompt on
 * subsequent turns (prevents model hallucination of system receipts and
 * protects KV prefix cache stability).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export const HOOK_SYSTEM_MESSAGE_PREFIX = "inno:hook:";
export const UI_NOTICE_CUSTOM_TYPE = "ui-notice";

const ISOLATED_CUSTOM_TYPES = new Set([
	"inno:system-message",
	"hook-system-message",
	"systemMessage",
	"system_notice",
	UI_NOTICE_CUSTOM_TYPE,
]);

const ISOLATED_BACKGROUND_MODELS = new Set([
	"compaction",
	"scheduler",
	"interrupted",
]);

function asRecord(value: unknown): Record<string, unknown> | null {
	return value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
}

/**
 * Determine whether a message in session history is a UI/hook notification
 * that must not be sent into the model's conversation context.
 */
export function isIsolatedHookSystemMessage(msg: unknown): boolean {
	const record = asRecord(msg);
	if (!record) return false;

	if (record.role === "custom") {
		const details = asRecord(record.details);
		if (
			details?.isolateFromModelContext === true
			|| details?.excludeFromModelContext === true
			|| details?.hookSystemMessage === true
		) {
			return true;
		}
		if (typeof record.customType === "string") {
			if (
				record.customType.startsWith(HOOK_SYSTEM_MESSAGE_PREFIX)
				|| ISOLATED_CUSTOM_TYPES.has(record.customType)
			) {
				return true;
			}
		}
		return false;
	}

	// Background UI notification receipts persisted on the branch for Web/TUI
	// visibility (manual compaction notices, scheduled notices, aborted turn markers)
	// should not be re-fed to the LLM as model-authored turns. Note: `"btw"`
	// bring-back notes stay included because users explicitly choose to merge them.
	if (record.role === "assistant" && record.api === "inno-background") {
		return typeof record.model === "string" && ISOLATED_BACKGROUND_MODELS.has(record.model);
	}

	return false;
}

/**
 * Return a filtered message array with all isolated hook/UI messages removed.
 * Returns the original array reference when nothing needed removal.
 */
export function filterModelContextMessages<T>(messages: readonly T[]): T[] {
	let hasIsolated = false;
	for (const msg of messages) {
		if (isIsolatedHookSystemMessage(msg)) {
			hasIsolated = true;
			break;
		}
	}
	if (!hasIsolated) return messages as T[];
	return messages.filter((msg) => !isIsolatedHookSystemMessage(msg));
}

/**
 * Emit a UI-visible hook message onto the session stream while flagging it so
 * `registerHookContextIsolation` excludes it from model context.
 */
export function sendIsolatedHookSystemMessage(
	pi: Pick<ExtensionAPI, "sendMessage">,
	customType: string,
	content: string,
	details?: Record<string, unknown>,
): void {
	const normalizedType = customType.startsWith(HOOK_SYSTEM_MESSAGE_PREFIX) || ISOLATED_CUSTOM_TYPES.has(customType)
		? customType
		: `${HOOK_SYSTEM_MESSAGE_PREFIX}${customType}`;
	pi.sendMessage(
		{
			customType: normalizedType,
			content,
			display: true,
			details: {
				...(details ?? {}),
				isolateFromModelContext: true,
				hookSystemMessage: true,
			},
		},
		{ triggerTurn: false },
	);
}

/**
 * Register the `context` filter hook that guarantees isolated hook/UI
 * system messages never reach the model context.
 */
export function registerHookContextIsolation(pi: ExtensionAPI): void {
	pi.on("context", (event) => {
		const filtered = filterModelContextMessages(event.messages);
		if (filtered === event.messages) return undefined;
		return { messages: filtered };
	});
}
