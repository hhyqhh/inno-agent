import { useCallback, useEffect, useRef, type RefObject } from "react";
import { useChatStore } from "../../../stores/chat-store.js";
import type { SmartInputEngine } from "../smart-input/engine.js";

/**
 * Syncs external pending drafts and inserts `$skill` SmartInput bubbles + curated starter prompts.
 */
export function useSkillQuickPrompt({
	inputRef,
	engineRef,
	smartInputEnabled,
	allowAgentCommands,
	setComposerText,
	setDraftHasContent,
}: {
	inputRef: RefObject<HTMLTextAreaElement | null>;
	engineRef: RefObject<SmartInputEngine | null>;
	smartInputEnabled: boolean;
	allowAgentCommands: boolean;
	setComposerText: (value: string) => void;
	setDraftHasContent: (has: boolean) => void;
}) {
	const lastQuickStarterRef = useRef<{ value: string; slotId: number | null } | null>(null);
	const pendingComposerDraft = useChatStore((s) => s.pendingComposerDraft);

	useEffect(() => {
		if (pendingComposerDraft === null) return;
		const draft = useChatStore.getState().consumePendingComposerDraft();
		if (draft === null) return;
		setComposerText(draft);
		setDraftHasContent(Boolean(draft.trim()));
		requestAnimationFrame(() => {
			const el = inputRef.current;
			if (!el) return;
			el.focus({ preventScroll: true });
			el.setSelectionRange(draft.length, draft.length);
		});
	}, [inputRef, pendingComposerDraft, setComposerText, setDraftHasContent]);

	const insertSkillPrompt = useCallback((skillName: string, promptText: string) => {
		const el = inputRef.current;
		if (!el) return;
		const commandName = `skill:${skillName}`;
		const trimmedPrompt = promptText.trim();
		if (lastQuickStarterRef.current && el.value === lastQuickStarterRef.current.value) {
			if (lastQuickStarterRef.current.slotId !== null && engineRef.current) {
				const existingSlot = engineRef.current.slots.find((slot) => slot.id === lastQuickStarterRef.current?.slotId);
				if (existingSlot) engineRef.current.removeSlot(existingSlot);
			}
			setComposerText("");
		}
		const currentValue = inputRef.current?.value ?? "";
		const canUseBubble = smartInputEnabled && allowAgentCommands && Boolean(engineRef.current);
		if (canUseBubble && engineRef.current) {
			const start = inputRef.current?.selectionStart ?? currentValue.length;
			const end = inputRef.current?.selectionEnd ?? start;
			const slot = engineRef.current.insertAgentCommandAsBubble(commandName, start, end);
			if (slot) {
				const afterToken = inputRef.current?.value ?? "";
				const caret = inputRef.current?.selectionStart ?? afterToken.length;
				const pad = caret > 0 && afterToken[caret - 1] !== " " ? " " : "";
				const nextText = trimmedPrompt
					? afterToken.slice(0, caret) + pad + trimmedPrompt + afterToken.slice(caret)
					: afterToken;
				const nextCaret = trimmedPrompt ? caret + pad.length + trimmedPrompt.length : caret;
				setComposerText(nextText);
				lastQuickStarterRef.current = { value: nextText, slotId: slot.id };
				requestAnimationFrame(() => {
					const target = inputRef.current;
					if (!target) return;
					target.focus({ preventScroll: true });
					target.setSelectionRange(nextCaret, nextCaret);
					engineRef.current?.syncNow();
				});
				return;
			}
		}
		const sep = currentValue.length > 0 && !currentValue.endsWith(" ") && !currentValue.endsWith("\n") ? " " : "";
		const insertion = trimmedPrompt ? `/${commandName} ${trimmedPrompt}` : `/${commandName} `;
		const nextText = currentValue + sep + insertion;
		setComposerText(nextText);
		lastQuickStarterRef.current = { value: nextText, slotId: null };
		requestAnimationFrame(() => {
			const target = inputRef.current;
			if (!target) return;
			target.focus({ preventScroll: true });
			target.setSelectionRange(nextText.length, nextText.length);
		});
	}, [allowAgentCommands, engineRef, inputRef, setComposerText, smartInputEnabled]);

	const fillPrompt = useCallback((promptText: string) => {
		const el = inputRef.current;
		if (!el) return;
		const trimmed = promptText.trim();
		if (!trimmed) {
			el.focus({ preventScroll: true });
			return;
		}
		const current = el.value;
		const sep = current.length > 0 && !current.endsWith(" ") && !current.endsWith("\n") ? "\n" : "";
		const nextText = current + sep + trimmed;
		setComposerText(nextText);
		requestAnimationFrame(() => {
			const target = inputRef.current;
			if (!target) return;
			target.focus({ preventScroll: true });
			target.setSelectionRange(nextText.length, nextText.length);
		});
	}, [inputRef, setComposerText]);

	return { insertSkillPrompt, fillPrompt };
}
