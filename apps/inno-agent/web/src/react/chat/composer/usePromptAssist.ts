import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MutableRefObject, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { optimizePrompt, predictNextInput } from "../../../api/prompt-assist.js";
import { TOKEN_RE } from "../smart-input/rules.js";

const PLACEHOLDER_PREFIX = "[[INNO_SLOT_";
const PLACEHOLDER_SUFFIX = "]]";

export interface ExtractedPlaceholders {
	text: string;
	placeholders: string[];
	tokenMap: Map<string, string>;
}

/**
 * Replace SmartInput PUA bubble tokens with opaque textual markers before
 * sending a draft to the optimizer, so bound files/skills/MCP chips survive
 * rewriting untouched.
 */
export function extractProtectedPlaceholders(raw: string): ExtractedPlaceholders {
	const tokenMap = new Map<string, string>();
	const placeholders: string[] = [];
	let index = 0;
	const text = raw.replace(TOKEN_RE, (match) => {
		const marker = `${PLACEHOLDER_PREFIX}${index}${PLACEHOLDER_SUFFIX}`;
		index += 1;
		tokenMap.set(marker, match);
		placeholders.push(marker);
		return marker;
	});
	return { text, placeholders, tokenMap };
}

/**
 * Restore opaque markers back to their exact original SmartInput PUA tokens.
 * Any marker accidentally omitted by the LLM is appended at the end so no
 * attachment or command bubble is ever silently lost.
 */
export function restoreProtectedPlaceholders(
	optimized: string,
	tokenMap: Map<string, string>,
): string {
	if (tokenMap.size === 0) return optimized;
	let restored = optimized;
	const missingTokens: string[] = [];
	for (const [marker, rawToken] of tokenMap.entries()) {
		if (restored.includes(marker)) {
			restored = restored.replaceAll(marker, rawToken);
		} else {
			missingTokens.push(rawToken);
		}
	}
	if (missingTokens.length > 0) {
		restored = `${restored.trimEnd()} ${missingTokens.join(" ")}`.trim();
	}
	return restored;
}

/**
 * Returns true when the raw draft contains real user text beyond SmartInput
 * bubble placeholders and whitespace.
 */
export function hasOptimizableText(raw: string): boolean {
	return raw.replace(TOKEN_RE, "").trim().length > 0;
}

interface UndoSnapshot {
	rawText: string;
	selectionStart: number;
	selectionEnd: number;
}

export interface UsePromptAssistOptions {
	inputRef: RefObject<HTMLTextAreaElement | null>;
	draftRef: MutableRefObject<string>;
	currentSessionId: string | null;
	isWelcome: boolean;
	chatIsSending: boolean;
	chatMessageCount: number;
	hasPendingQuestion: boolean;
	pasteBlocksCount: number;
	predictEnabled: boolean;
	optimizeEnabled: boolean;
	onApplyText: (nextText: string, selection?: { start: number; end: number }) => void;
	showToast: (message: string, error?: boolean) => void;
}

export function usePromptAssist({
	inputRef,
	draftRef,
	currentSessionId,
	isWelcome,
	chatIsSending,
	chatMessageCount,
	hasPendingQuestion,
	pasteBlocksCount,
	predictEnabled,
	optimizeEnabled,
	onApplyText,
	showToast,
}: UsePromptAssistOptions) {
	const { t } = useTranslation();
	const [ghostSuggestion, setGhostSuggestion] = useState("");
	const [isOptimizing, setIsOptimizing] = useState(false);
	const [canUndoOptimize, setCanUndoOptimize] = useState(false);

	const predictAbortRef = useRef<AbortController | null>(null);
	const optimizeAbortRef = useRef<AbortController | null>(null);
	const undoSnapshotRef = useRef<UndoSnapshot | null>(null);
	const prevSendingRef = useRef(chatIsSending);
	const prevSessionIdRef = useRef(currentSessionId);
	const currentSessionIdRef = useRef(currentSessionId);
	const chatIsSendingRef = useRef(chatIsSending);
	currentSessionIdRef.current = currentSessionId;
	chatIsSendingRef.current = chatIsSending;

	const abortPredict = useCallback(() => {
		predictAbortRef.current?.abort();
		predictAbortRef.current = null;
	}, []);

	const abortOptimize = useCallback(() => {
		optimizeAbortRef.current?.abort();
		optimizeAbortRef.current = null;
		setIsOptimizing(false);
	}, []);

	const clearGhostSuggestion = useCallback(() => {
		abortPredict();
		setGhostSuggestion("");
	}, [abortPredict]);

	const clearUndoSnapshot = useCallback(() => {
		undoSnapshotRef.current = null;
		setCanUndoOptimize(false);
	}, []);

	const notifyUserDraftMutation = useCallback(() => {
		clearGhostSuggestion();
		if (optimizeAbortRef.current) {
			abortOptimize();
		}
		clearUndoSnapshot();
	}, [abortOptimize, clearGhostSuggestion, clearUndoSnapshot]);

	// Abort any in-flight requests and reset ephemeral state when switching sessions or view mode.
	useEffect(() => {
		if (prevSessionIdRef.current !== currentSessionId) {
			prevSessionIdRef.current = currentSessionId;
			prevSendingRef.current = chatIsSending;
			clearGhostSuggestion();
			abortOptimize();
			clearUndoSnapshot();
		}
	}, [abortOptimize, chatIsSending, clearGhostSuggestion, clearUndoSnapshot, currentSessionId]);

	// Clear ghost suggestion whenever prediction becomes ineligible.
	useEffect(() => {
		if (!predictEnabled || isWelcome || hasPendingQuestion || pasteBlocksCount > 0 || chatIsSending) {
			clearGhostSuggestion();
		}
	}, [chatIsSending, clearGhostSuggestion, hasPendingQuestion, isWelcome, pasteBlocksCount, predictEnabled]);

	// Clear undo/in-flight optimize if the optimizer button is disabled in settings.
	useEffect(() => {
		if (!optimizeEnabled) {
			abortOptimize();
			clearUndoSnapshot();
		}
	}, [abortOptimize, clearUndoSnapshot, optimizeEnabled]);

	// Cleanup controllers on unmount.
	useEffect(() => () => {
		predictAbortRef.current?.abort();
		optimizeAbortRef.current?.abort();
	}, []);

	// Claude Code style trigger: fire prediction once when a conversation turn settles
	// (`chatIsSending` flips true -> false) and the composer input is empty.
	useEffect(() => {
		const wasSending = prevSendingRef.current;
		prevSendingRef.current = chatIsSending;

		if (!wasSending || chatIsSending) return;
		if (!predictEnabled || isWelcome || !currentSessionId || chatMessageCount <= 0 || hasPendingQuestion || pasteBlocksCount > 0) {
			return;
		}
		const liveValue = inputRef.current?.value ?? draftRef.current;
		if (liveValue.length > 0) return;

		abortPredict();
		const controller = new AbortController();
		predictAbortRef.current = controller;
		const targetSessionId = currentSessionId;

		void predictNextInput(targetSessionId, controller.signal)
			.then((res) => {
				if (controller.signal.aborted) return;
				if (currentSessionIdRef.current !== targetSessionId || chatIsSendingRef.current) return;
				const currentVal = inputRef.current?.value ?? draftRef.current;
				if (currentVal.length > 0) return;
				const suggestion = res.suggestion?.trim() ?? "";
				if (suggestion) setGhostSuggestion(suggestion);
			})
			.catch(() => {
				// Prediction is best-effort and silent on network/abort errors.
			})
			.finally(() => {
				if (predictAbortRef.current === controller) {
					predictAbortRef.current = null;
				}
			});
	}, [
		abortPredict,
		chatIsSending,
		chatMessageCount,
		currentSessionId,
		draftRef,
		hasPendingQuestion,
		inputRef,
		isWelcome,
		pasteBlocksCount,
		predictEnabled,
	]);

	const acceptGhostSuggestion = useCallback((): boolean => {
		if (!ghostSuggestion) return false;
		const liveValue = inputRef.current?.value ?? draftRef.current;
		if (liveValue.length > 0) return false;
		const accepted = ghostSuggestion;
		clearGhostSuggestion();
		clearUndoSnapshot();
		onApplyText(accepted, { start: accepted.length, end: accepted.length });
		return true;
	}, [clearGhostSuggestion, clearUndoSnapshot, draftRef, ghostSuggestion, inputRef, onApplyText]);

	const handleOptimizePrompt = useCallback(() => {
		if (!optimizeEnabled) return;
		if (optimizeAbortRef.current) {
			abortOptimize();
			return;
		}
		const el = inputRef.current;
		const raw = el?.value ?? draftRef.current;
		if (!hasOptimizableText(raw)) return;

		const selectionStart = el?.selectionStart ?? raw.length;
		const selectionEnd = el?.selectionEnd ?? raw.length;
		const { text, placeholders, tokenMap } = extractProtectedPlaceholders(raw);

		clearGhostSuggestion();
		clearUndoSnapshot();

		const controller = new AbortController();
		optimizeAbortRef.current = controller;
		setIsOptimizing(true);

		const targetSessionId = isWelcome ? null : currentSessionId;
		void optimizePrompt({
			draft: text,
			sessionId: targetSessionId,
			...(placeholders.length > 0 ? { placeholders } : {}),
		}, controller.signal)
			.then((res) => {
				if (controller.signal.aborted) return;
				const latestRaw = inputRef.current?.value ?? draftRef.current;
				// Never overwrite edits the user typed while the optimizer was running.
				if (latestRaw !== raw) return;
				const optimized = restoreProtectedPlaceholders(res.optimized, tokenMap);
				if (!optimized || optimized === raw) return;
				undoSnapshotRef.current = { rawText: raw, selectionStart, selectionEnd };
				setCanUndoOptimize(true);
				onApplyText(optimized, { start: optimized.length, end: optimized.length });
			})
			.catch((err) => {
				if (controller.signal.aborted) return;
				const message = err instanceof Error && err.message
					? err.message
					: t("chat.promptAssist.optimizeFailed", "提示词优化失败，请稍后重试");
				showToast(message, true);
			})
			.finally(() => {
				if (optimizeAbortRef.current === controller) {
					optimizeAbortRef.current = null;
				}
				setIsOptimizing(false);
			});
	}, [
		abortOptimize,
		clearGhostSuggestion,
		clearUndoSnapshot,
		currentSessionId,
		draftRef,
		inputRef,
		isWelcome,
		onApplyText,
		optimizeEnabled,
		showToast,
		t,
	]);

	const handleUndoOptimize = useCallback(() => {
		const snapshot = undoSnapshotRef.current;
		if (!snapshot) return;
		clearUndoSnapshot();
		onApplyText(snapshot.rawText, {
			start: snapshot.selectionStart,
			end: snapshot.selectionEnd,
		});
	}, [clearUndoSnapshot, onApplyText]);

	const handleGhostKeyDown = useCallback((event: ReactKeyboardEvent<HTMLTextAreaElement>, menuOpen: boolean): boolean => {
		if (event.nativeEvent.isComposing || event.keyCode === 229 || menuOpen || !ghostSuggestion) return false;
		const currentVal = inputRef.current?.value ?? draftRef.current;
		if (currentVal.length > 0) return false;
		if (event.key === "Tab" || event.key === "ArrowRight") {
			event.preventDefault();
			acceptGhostSuggestion();
			return true;
		}
		if (event.key === "Escape") {
			event.preventDefault();
			clearGhostSuggestion();
			return true;
		}
		return false;
	}, [acceptGhostSuggestion, clearGhostSuggestion, draftRef, ghostSuggestion, inputRef]);

	return {
		ghostSuggestion,
		isOptimizing,
		canUndoOptimize,
		clearGhostSuggestion,
		acceptGhostSuggestion,
		handleGhostKeyDown,
		handleOptimizePrompt,
		handleUndoOptimize,
		notifyUserDraftMutation,
	};
}
