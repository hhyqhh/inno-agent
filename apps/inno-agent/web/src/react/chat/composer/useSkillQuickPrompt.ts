import { useCallback, useEffect, useRef, type RefObject } from "react";
import { useChatStore } from "../../../stores/chat-store.js";
import { rememberComposerSkillLabel } from "../../../stores/workspace-store-helpers.js";
import type { SmartInputEngine } from "../smart-input/engine.js";
import { tokenRegexFor } from "../smart-input/rules.js";

const LEADING_RAW_SKILL_RE = /^\/skill:[^\s]+\s*/;

/**
 * Syncs external pending drafts and inserts `$skill` SmartInput bubbles + optional starter prompts.
 */
export function useSkillQuickPrompt({
	inputRef,
	engineRef,
	smartInputEnabled,
	allowAgentCommands,
	setComposerText,
	setDraftHasContent,
	onPickWorkspaceFiles,
}: {
	inputRef: RefObject<HTMLTextAreaElement | null>;
	engineRef: RefObject<SmartInputEngine | null>;
	smartInputEnabled: boolean;
	allowAgentCommands: boolean;
	setComposerText: (value: string) => void;
	setDraftHasContent: (has: boolean) => void;
	onPickWorkspaceFiles?: (paths: string[]) => void;
}) {
	const lastQuickStarterRef = useRef<{ value: string; slotId: number | null } | null>(null);
	const pendingComposerDraft = useChatStore((s) => s.pendingComposerDraft);
	const pendingComposerSkill = useChatStore((s) => s.pendingComposerSkill);
	const pendingComposerFiles = useChatStore((s) => s.pendingComposerFiles);

	useEffect(() => {
		if (!pendingComposerFiles || pendingComposerFiles.length === 0 || !onPickWorkspaceFiles) return;
		const paths = useChatStore.getState().consumePendingComposerFiles();
		if (paths?.length) onPickWorkspaceFiles(paths);
	}, [onPickWorkspaceFiles, pendingComposerFiles]);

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

	const insertSkillPrompt = useCallback((
		skillName: string,
		promptText: string,
		options?: { replaceLeadingSkill?: boolean },
	) => {
		const el = inputRef.current;
		if (!el) return;
		const commandName = `skill:${skillName}`;
		const trimmedPrompt = promptText.trim();
		const replaceLeadingSkill = options?.replaceLeadingSkill === true;
		const canUseBubble = smartInputEnabled && allowAgentCommands && Boolean(engineRef.current);
		const replacedUnmodified = Boolean(lastQuickStarterRef.current && el.value === lastQuickStarterRef.current.value);

		if (replacedUnmodified) {
			if (lastQuickStarterRef.current?.slotId !== null && lastQuickStarterRef.current && engineRef.current) {
				const existingSlot = engineRef.current.slots.find((slot) => slot.id === lastQuickStarterRef.current?.slotId);
				if (existingSlot) engineRef.current.removeSlot(existingSlot);
			}
			el.value = "";
			setComposerText("");
			setDraftHasContent(false);
		} else if (replaceLeadingSkill) {
			const engine = engineRef.current;
			if (canUseBubble && engine) {
				const leadingSlot = engine.slots.find((slot) => {
					if (slot.bubbleType !== "agent" || !slot.agentCommand?.startsWith("skill:")) return false;
					const match = tokenRegexFor(slot.id).exec(el.value);
					return match?.index === 0;
				});
				if (leadingSlot) {
					if (trimmedPrompt.length === 0 && typeof engine.replaceAgentBubbleCommand === "function") {
						const replaced = engine.replaceAgentBubbleCommand(leadingSlot, commandName);
						if (replaced) {
							const matchAfter = tokenRegexFor(replaced.id).exec(el.value);
							let nextText = el.value;
							let nextCaret = el.selectionStart ?? nextText.length;
							if (matchAfter) {
								const end = matchAfter.index + matchAfter[0].length;
								if (end === nextText.length || nextText[end] !== " ") {
									nextText = `${nextText.slice(0, end)} ${nextText.slice(end)}`;
									if (nextCaret >= end) nextCaret += 1;
								}
							}
							el.value = nextText;
							setComposerText(nextText);
							setDraftHasContent(Boolean(nextText.trim()));
							lastQuickStarterRef.current = { value: nextText, slotId: replaced.id };
							requestAnimationFrame(() => {
								const target = inputRef.current;
								if (!target) return;
								target.focus({ preventScroll: true });
								target.setSelectionRange(nextCaret, nextCaret);
								engineRef.current?.syncNow();
							});
							return;
						}
					} else {
						engine.removeSlot(leadingSlot);
						const stripped = el.value.replace(/^ /, "");
						if (stripped !== el.value) {
							el.value = stripped;
							setComposerText(stripped);
						}
						el.setSelectionRange(0, 0);
					}
				}
			}
			const rawMatch = LEADING_RAW_SKILL_RE.exec(el.value);
			if (rawMatch) {
				const stripped = el.value.slice(rawMatch[0].length);
				el.value = stripped;
				setComposerText(stripped);
				el.setSelectionRange(0, 0);
			}
		}

		const currentValue = inputRef.current?.value ?? "";
		if (canUseBubble && engineRef.current) {
			const start = replaceLeadingSkill && !replacedUnmodified ? 0 : (inputRef.current?.selectionStart ?? currentValue.length);
			const end = replaceLeadingSkill && !replacedUnmodified ? 0 : (inputRef.current?.selectionEnd ?? start);
			const slot = engineRef.current.insertAgentCommandAsBubble(commandName, start, end);
			if (slot) {
				const afterToken = inputRef.current?.value ?? "";
				const caret = inputRef.current?.selectionStart ?? afterToken.length;
				const needsPad = caret > 0
					&& afterToken[caret - 1] !== " "
					&& (trimmedPrompt.length > 0 || caret === afterToken.length || afterToken[caret] !== " ");
				const pad = needsPad ? " " : "";
				const nextText = trimmedPrompt
					? afterToken.slice(0, caret) + pad + trimmedPrompt + afterToken.slice(caret)
					: pad
						? afterToken.slice(0, caret) + pad + afterToken.slice(caret)
						: afterToken;
				const nextCaret = trimmedPrompt ? caret + pad.length + trimmedPrompt.length : caret + pad.length;
				setComposerText(nextText);
				setDraftHasContent(Boolean(nextText.trim()));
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
		const nextText = replaceLeadingSkill && !replacedUnmodified && currentValue.length > 0
			? `${insertion}${currentValue}`
			: currentValue + sep + insertion;
		setComposerText(nextText);
		setDraftHasContent(Boolean(nextText.trim()));
		lastQuickStarterRef.current = { value: nextText, slotId: null };
		requestAnimationFrame(() => {
			const target = inputRef.current;
			if (!target) return;
			target.focus({ preventScroll: true });
			target.setSelectionRange(nextText.length, nextText.length);
		});
	}, [allowAgentCommands, engineRef, inputRef, setComposerText, setDraftHasContent, smartInputEnabled]);

	useEffect(() => {
		if (pendingComposerSkill === null) return;
		let cancelled = false;
		let rafId: number | null = null;
		let attempts = 0;

		const applyPending = () => {
			if (cancelled) return;
			const el = inputRef.current;
			const needsEngine = smartInputEnabled && allowAgentCommands;
			// Wait briefly for the SmartInputEngine to attach after a page switch or welcome remount.
			if (!el || (needsEngine && !engineRef.current)) {
				if (attempts < 10) {
					attempts += 1;
					rafId = requestAnimationFrame(applyPending);
					return;
				}
				if (!el) return;
			}
			const pending = useChatStore.getState().consumePendingComposerSkill();
			if (!pending?.key) return;
			if (pending.displayName) rememberComposerSkillLabel(pending.key, pending.displayName);
			insertSkillPrompt(pending.key, pending.prompt ?? "", { replaceLeadingSkill: true });
		};

		applyPending();
		return () => {
			cancelled = true;
			if (rafId !== null) cancelAnimationFrame(rafId);
		};
	}, [allowAgentCommands, engineRef, inputRef, insertSkillPrompt, pendingComposerSkill, smartInputEnabled]);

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
