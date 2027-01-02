import { useCallback, useEffect, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { WorkspaceMeta } from "../../../api/workspaces.js";
import { resolveSkillDisplayLabel } from "../../../i18n/skill-descriptions.js";
import { useChatStore } from "../../../stores/chat-store.js";
import { useSkillsStore } from "../../../stores/skills-store.js";
import {
	clearTransientComposerSkillLabel,
	getWorkspacePrivateSkillLabel,
	rememberComposerSkillLabel,
} from "../../../stores/workspace-store-helpers.js";
import { isSkillAvailableInWorkspace } from "../../../utils/workspace-skills.js";
import { pushNotice } from "../../ui/index.js";
import type { SmartInputEngine } from "../smart-input/engine.js";
import { TOKEN_RE, tokenRegexFor } from "../smart-input/rules.js";

const LEADING_RAW_SKILL_RE = /^\/skill:([^\s]+)\s*/;

/** Ignore invisible NBSP padding inside smart-input tokens so layout rebuilds don't look like user edits. */
function normalizeDraftForStarterCompare(value: string): string {
	return value.replace(TOKEN_RE, (_match, puaChar: string) => `{${puaChar}}`);
}

/**
 * Syncs external pending drafts, inserts `$skill` SmartInput bubbles + optional
 * starter prompts, and reconciles composer skills when switching workspaces.
 */
export function useSkillQuickPrompt({
	inputRef,
	engineRef,
	smartInputEnabled,
	allowAgentCommands,
	workspaceId,
	workspacesList,
	setComposerText,
	setDraftHasContent,
	onPickWorkspaceFiles,
}: {
	inputRef: RefObject<HTMLTextAreaElement | null>;
	engineRef: RefObject<SmartInputEngine | null>;
	smartInputEnabled: boolean;
	allowAgentCommands: boolean;
	/** Active target workspace id (`null` for temp workspace; `undefined` disables switch cleanup). */
	workspaceId?: string | null;
	workspacesList?: readonly WorkspaceMeta[];
	setComposerText: (value: string) => void;
	setDraftHasContent: (has: boolean) => void;
	onPickWorkspaceFiles?: (paths: string[]) => void;
}) {
	const { t, i18n } = useTranslation();
	const lastQuickStarterRef = useRef<{ value: string; slotId: number | null; skillName: string } | null>(null);
	const prevWorkspaceIdRef = useRef<string | null | undefined>(workspaceId);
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
		const replacedUnmodified = Boolean(
			lastQuickStarterRef.current
			&& normalizeDraftForStarterCompare(el.value) === lastQuickStarterRef.current.value,
		);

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
							lastQuickStarterRef.current = { value: normalizeDraftForStarterCompare(nextText), slotId: replaced.id, skillName };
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
				lastQuickStarterRef.current = { value: normalizeDraftForStarterCompare(nextText), slotId: slot.id, skillName };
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
		lastQuickStarterRef.current = { value: normalizeDraftForStarterCompare(nextText), slotId: null, skillName };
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

	// Reconcile composer skills when switching to a workspace that does not include them:
	// - Unmodified quick-skill starter draft -> clear both bubble and starter prompt cleanly.
	// - User-edited draft -> remove only unavailable skill bubbles/commands, keep user text, and notify.
	useEffect(() => {
		if (workspaceId === undefined) return;
		const prevWorkspaceId = prevWorkspaceIdRef.current;
		if (prevWorkspaceId === undefined) {
			prevWorkspaceIdRef.current = workspaceId;
			return;
		}
		if (prevWorkspaceId === workspaceId) return;

		const allWorkspaces = workspacesList ?? [];
		const targetWorkspace = workspaceId === null
			? null
			: allWorkspaces.find((ws) => ws.id === workspaceId);
		// Wait until target workspace metadata is loaded before evaluating visibility.
		if (workspaceId !== null && !targetWorkspace) return;
		prevWorkspaceIdRef.current = workspaceId;

		const el = inputRef.current;
		if (!el) return;

		const skillsStore = useSkillsStore.getState();
		const enabledGlobalSkillNames = skillsStore.hasLoaded
			? new Set(skillsStore.skills.filter((skill) => skill.enabled).map((skill) => skill.name))
			: null;
		const isAvailable = (skillName: string) => isSkillAvailableInWorkspace(skillName, {
			workspace: targetWorkspace,
			allWorkspaces,
			enabledGlobalSkillNames,
		});
		const labelFor = (skillName: string) => {
			const privateLabel = getWorkspacePrivateSkillLabel(prevWorkspaceId, skillName);
			return resolveSkillDisplayLabel(
				skillName,
				privateLabel,
				i18n?.language ?? "zh-CN",
				skillsStore.displayCopies[skillName],
			);
		};

		const engine = engineRef.current;
		const starter = lastQuickStarterRef.current;
		if (starter && normalizeDraftForStarterCompare(el.value) === starter.value && !isAvailable(starter.skillName)) {
			if (engine) {
				const staleSlots = engine.slots.filter((slot) => {
					if (starter.slotId !== null && slot.id === starter.slotId) return true;
					if (slot.bubbleType !== "agent" || !slot.agentCommand?.startsWith("skill:")) return false;
					return !isAvailable(slot.agentCommand.slice("skill:".length));
				});
				for (const slot of staleSlots) engine.removeSlot(slot);
			}
			clearTransientComposerSkillLabel(starter.skillName);
			el.value = "";
			setComposerText("");
			setDraftHasContent(false);
			lastQuickStarterRef.current = null;
			engine?.syncNow();
			return;
		}

		const removedSlugs: string[] = [];
		const removedLabels: string[] = [];
		let removedAtStart = false;

		if (engine) {
			const staleSlots = engine.slots.filter((slot) => {
				if (slot.bubbleType !== "agent" || !slot.agentCommand?.startsWith("skill:")) return false;
				return !isAvailable(slot.agentCommand.slice("skill:".length));
			});
			for (const slot of staleSlots) {
				const slug = slot.agentCommand!.slice("skill:".length);
				const match = tokenRegexFor(slot.id).exec(el.value);
				if (match?.index === 0) removedAtStart = true;
				removedSlugs.push(slug);
				removedLabels.push(labelFor(slug));
				engine.removeSlot(slot);
			}
		}

		const rawMatch = LEADING_RAW_SKILL_RE.exec(el.value);
		if (rawMatch && !isAvailable(rawMatch[1])) {
			const slug = rawMatch[1];
			removedAtStart = true;
			removedSlugs.push(slug);
			removedLabels.push(labelFor(slug));
			el.value = el.value.slice(rawMatch[0].length);
		}

		if (removedSlugs.length === 0) return;

		for (const slug of removedSlugs) clearTransientComposerSkillLabel(slug);
		let nextValue = el.value;
		// Strip one leftover separator space after removing a leading skill bubble.
		if (removedAtStart && nextValue.startsWith(" ")) {
			nextValue = nextValue.slice(1);
			el.value = nextValue;
		}
		setComposerText(nextValue);
		setDraftHasContent(Boolean(nextValue.trim()));
		lastQuickStarterRef.current = null;
		engine?.syncNow();

		const uniqueLabels = [...new Set(removedLabels)];
		const sep = (i18n?.language ?? "zh-CN").toLowerCase().startsWith("zh") ? "、" : ", ";
		pushNotice({
			id: "composer-unavailable-skills-removed",
			scope: "chat",
			tone: "neutral",
			title: uniqueLabels.length === 1
				? t("chat.unavailableSkillRemovedNotice", {
					name: uniqueLabels[0],
					defaultValue: `已移除当前工作区不可用的技能「${uniqueLabels[0]}」`,
				})
				: t("chat.unavailableSkillsRemovedNotice", {
					names: uniqueLabels.join(sep),
					defaultValue: `已移除当前工作区不可用的技能：${uniqueLabels.join(sep)}`,
				}),
			duration: 3600,
		});
	}, [engineRef, i18n?.language, inputRef, setComposerText, setDraftHasContent, t, workspaceId, workspacesList]);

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
