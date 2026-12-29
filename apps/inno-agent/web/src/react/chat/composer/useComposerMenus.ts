import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type KeyboardEvent, type MutableRefObject, type RefObject, type SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import type { SlashCommandItem } from "../../../api/commands.js";
import type { SessionMeta } from "../../../api/sessions.js";
import type { WorkspaceMeta } from "../../../api/workspaces.js";
import { getFriendlySkillDescription, getFriendlySkillName } from "../../../i18n/skill-descriptions.js";
import { getWorkspaceVisibleSkillNames } from "../../../utils/workspace-skills.js";
import { useShallow } from "zustand/react/shallow";
import { useAppStore } from "../../../stores/app-store.js";
import { useSessionsStore } from "../../../stores/sessions-store.js";
import { useSkillsStore } from "../../../stores/skills-store.js";
import { useWorkspaceStore } from "../../../stores/workspace-store.js";
import type { InteractionBehavior, SendKeyBehavior } from "../../../types/settings.js";
import {
	buildContextMentionEntries,
	buildPlusMenuEntries,
	buildSkillMentionEntries,
	replaceTextRange,
	selectWorkspaceSessions,
	type ComposerActionEntry,
	type ComposerSkillItem,
	type InlineComposerTrigger,
} from "../composer-action-menu-utils.js";
import type { flattenWorkspaceFiles } from "../composer-utils.js";
import {
	buildSlashPaletteEntries,
	slashQueryFromDraft,
	type SlashPaletteAction,
	type SlashPaletteEntry,
} from "../slash-palette-utils.js";
import type { SmartInputEngine } from "../smart-input/engine.js";

export interface UseComposerMenusOptions {
	inputRef: RefObject<HTMLTextAreaElement | null>;
	fileInputRef: RefObject<HTMLInputElement | null>;
	engineRef: MutableRefObject<SmartInputEngine | null>;
	draftRef: MutableRefObject<string>;
	draftValue: string;
	isUploading: boolean;
	chatIsSending: boolean;
	isWelcome: boolean;
	currentSessionId: string | null;
	activeWorkspaceId: string | null;
	sessionsList: SessionMeta[];
	workspacesList: WorkspaceMeta[];
	workspaceFiles: ReturnType<typeof flattenWorkspaceFiles>;
	slashCommands: SlashCommandItem[];
	attachMenuOpen: boolean;
	setAttachMenuOpen: Dispatch<SetStateAction<boolean>>;
	inlineTrigger: InlineComposerTrigger | null;
	setInlineTrigger: Dispatch<SetStateAction<InlineComposerTrigger | null>>;
	setModelPickerOpen: Dispatch<SetStateAction<boolean>>;
	smartInputEnabled: boolean;
	allowAgentCommands: boolean;
	interactionBehavior?: InteractionBehavior;
	sendKeyBehavior?: SendKeyBehavior;
	setComposerText: (text: string) => void;
	pickWorkspaceFiles: (paths: string[]) => void;
	handleSend: () => void;
	handleSteerFromComposer: () => void;
}

export function useComposerMenus({
	inputRef,
	fileInputRef,
	engineRef,
	draftRef,
	draftValue,
	isUploading,
	chatIsSending,
	isWelcome,
	currentSessionId,
	activeWorkspaceId,
	sessionsList,
	workspacesList,
	workspaceFiles,
	slashCommands,
	attachMenuOpen,
	setAttachMenuOpen,
	inlineTrigger,
	setInlineTrigger,
	setModelPickerOpen,
	smartInputEnabled,
	allowAgentCommands,
	interactionBehavior = "queue",
	sendKeyBehavior = "enter",
	setComposerText,
	pickWorkspaceFiles,
	handleSend,
	handleSteerFromComposer,
}: UseComposerMenusOptions) {
	const { t, i18n } = useTranslation();
	const savedSelectionRef = useRef<{ start: number; end: number } | null>(null);
	const [slashActiveIndex, setSlashActiveIndex] = useState(0);
	const [slashDismissedFor, setSlashDismissedFor] = useState<string | null>(null);
	const [inlineDismissedKey, setInlineDismissedKey] = useState<string | null>(null);
	const [actionMenuActiveIndex, setActionMenuActiveIndex] = useState(0);

	const skillsState = useSkillsStore(
		useShallow((s) => ({
			skills: s.skills,
			displayCopies: s.displayCopies,
			hasLoaded: s.hasLoaded,
		})),
	);

	const slashQuery = slashQueryFromDraft(draftValue);
	const slashPaletteOpen = slashQuery !== null && slashDismissedFor !== draftValue && !isUploading;
	const inlineTriggerKey = inlineTrigger ? `${inlineTrigger.trigger}:${inlineTrigger.start}:${inlineTrigger.query}` : null;
	const inlineMenuOpen = !slashPaletteOpen && inlineTrigger !== null && inlineDismissedKey !== inlineTriggerKey && !isUploading;
	const plusMenuOpen = attachMenuOpen && !slashPaletteOpen && !inlineMenuOpen && !isUploading;

	useEffect(() => {
		if ((plusMenuOpen || (inlineMenuOpen && inlineTrigger?.trigger === "$")) && !skillsState.hasLoaded) {
			void useSkillsStore.getState().load();
		}
	}, [plusMenuOpen, inlineMenuOpen, inlineTrigger?.trigger, skillsState.hasLoaded]);

	const activeWorkspace = useMemo(
		() => (activeWorkspaceId ? workspacesList.find((ws) => ws.id === activeWorkspaceId) ?? null : null),
		[activeWorkspaceId, workspacesList],
	);

	const visibleSkillNames = useMemo(
		() => getWorkspaceVisibleSkillNames(activeWorkspace, workspacesList),
		[activeWorkspace, workspacesList],
	);

	const enabledSkills = useMemo<ComposerSkillItem[]>(() => {
		const lang = i18n.language || "zh-CN";
		if (skillsState.skills.length > 0) {
			return skillsState.skills
				.filter((skill) => skill.enabled && (!visibleSkillNames || visibleSkillNames.has(skill.name)))
				.map((skill) => ({
					name: skill.name,
					displayName: getFriendlySkillName(skill.name, lang, skillsState.displayCopies[skill.name]),
					description: getFriendlySkillDescription(skill.name, lang, skillsState.displayCopies[skill.name]) || skill.description,
				}));
		}
		return slashCommands
			.filter((command) => {
				if (command.source !== "skill") return false;
				if (!visibleSkillNames) return true;
				return visibleSkillNames.has(command.name.replace(/^skill:/, ""));
			})
			.map((command) => {
				const slug = command.name.replace(/^skill:/, "");
				return {
					name: slug,
					displayName: getFriendlySkillName(slug, lang, skillsState.displayCopies[slug]),
					description: getFriendlySkillDescription(slug, lang, skillsState.displayCopies[slug]) || command.description || "",
				};
			});
	}, [i18n.language, skillsState.skills, skillsState.displayCopies, slashCommands, visibleSkillNames]);

	const workspaceSessions = useMemo(() => selectWorkspaceSessions({
		sessions: sessionsList,
		workspaces: workspacesList,
		activeWorkspaceId: activeWorkspaceId ?? null,
		currentSessionId,
	}), [sessionsList, workspacesList, activeWorkspaceId, currentSessionId]);

	const actionMenuMode: "plus" | "context" | "skill" | null = plusMenuOpen
		? "plus"
		: inlineMenuOpen && inlineTrigger
			? (inlineTrigger.trigger === "@" ? "context" : "skill")
			: null;

	const actionMenuEntries = useMemo<ComposerActionEntry[]>(() => {
		if (actionMenuMode === "plus") {
			return buildPlusMenuEntries({ skills: enabledSkills, files: workspaceFiles, sessions: workspaceSessions });
		}
		if (actionMenuMode === "context") {
			return buildContextMentionEntries({ files: workspaceFiles, sessions: workspaceSessions, query: inlineTrigger?.query ?? "" });
		}
		if (actionMenuMode === "skill") {
			return buildSkillMentionEntries({ skills: enabledSkills, query: inlineTrigger?.query ?? "" });
		}
		return [];
	}, [actionMenuMode, enabledSkills, workspaceFiles, workspaceSessions, inlineTrigger?.query]);

	useEffect(() => {
		setActionMenuActiveIndex(0);
	}, [actionMenuMode, inlineTriggerKey]);

	const applyRangeEdit = useCallback((start: number, end: number, replacement: string) => {
		const el = inputRef.current;
		const current = el?.value ?? draftRef.current;
		const { nextValue, nextCaret } = replaceTextRange(current, start, end, replacement);
		setComposerText(nextValue);
		requestAnimationFrame(() => {
			const target = inputRef.current;
			if (!target) return;
			target.focus({ preventScroll: true });
			target.setSelectionRange(nextCaret, nextCaret);
		});
	}, [draftRef, inputRef, setComposerText]);

	const handleToggleAttachMenu = useCallback(() => {
		setAttachMenuOpen((prev) => {
			if (!prev) {
				const el = inputRef.current;
				savedSelectionRef.current = el
					? { start: el.selectionStart ?? el.value.length, end: el.selectionEnd ?? el.value.length }
					: null;
				setInlineTrigger(null);
			}
			return !prev;
		});
	}, [inputRef, setAttachMenuOpen, setInlineTrigger]);

	const handleCloseActionMenu = useCallback(() => {
		if (plusMenuOpen) setAttachMenuOpen(false);
		else if (inlineMenuOpen && inlineTriggerKey) setInlineDismissedKey(inlineTriggerKey);
	}, [plusMenuOpen, inlineMenuOpen, inlineTriggerKey, setAttachMenuOpen]);

	const handleActionMenuSelect = useCallback((entry: ComposerActionEntry) => {
		const fromInline = inlineMenuOpen && inlineTrigger ? inlineTrigger : null;
		setAttachMenuOpen(false);
		setInlineTrigger(null);
		setInlineDismissedKey(null);

		if (entry.kind === "attachment") {
			fileInputRef.current?.click();
			return;
		}
		if (entry.kind === "file") {
			if (fromInline) applyRangeEdit(fromInline.start, fromInline.end, "");
			else inputRef.current?.focus({ preventScroll: true });
			pickWorkspaceFiles([entry.file.path]);
			return;
		}

		const el = inputRef.current;
		const current = el?.value ?? draftRef.current;
		const fallbackRange = savedSelectionRef.current ?? { start: current.length, end: current.length };
		const range = fromInline ? { start: fromInline.start, end: fromInline.end } : fallbackRange;

		if (entry.kind === "skill") {
			const commandName = `skill:${entry.skill.name}`;
			if (smartInputEnabled && allowAgentCommands) {
				if (engineRef.current?.insertAgentCommandAsBubble(commandName, range.start, range.end)) return;
			}
			applyRangeEdit(range.start, range.end, `/${commandName} `);
			return;
		}
		if (entry.kind === "session") {
			const refWord = t("chat.actionMenu.sessionReference", { name: entry.session.name });
			if (smartInputEnabled && engineRef.current?.insertSessionAsBubble(entry.session, refWord, range.start, range.end)) return;
			applyRangeEdit(range.start, range.end, `${refWord} `);
		}
	}, [allowAgentCommands, applyRangeEdit, draftRef, engineRef, fileInputRef, inlineMenuOpen, inlineTrigger, inputRef, pickWorkspaceFiles, setAttachMenuOpen, setInlineTrigger, smartInputEnabled, t]);

	const slashAppActions = useMemo(() => {
		if (chatIsSending) return [];
		const actions: Array<{ action: SlashPaletteAction; name: string; description: string }> = [];
		if (!isWelcome) actions.push({ action: "new-chat", name: "new", description: t("chat.slashPalette.newChatDesc") });
		actions.push({ action: "model", name: "model", description: t("chat.slashPalette.modelDesc") });
		actions.push({ action: "profile", name: "profile", description: t("chat.slashPalette.profileDesc") });
		actions.push({ action: "jobs", name: "jobs", description: t("chat.slashPalette.jobsDesc") });
		actions.push({ action: "skills", name: "skills", description: t("chat.slashPalette.skillsDesc") });
		actions.push({ action: "settings", name: "settings", description: t("chat.slashPalette.settingsDesc") });
		return actions;
	}, [chatIsSending, isWelcome, t]);

	const slashEntries = useMemo(() => {
		if (slashQuery === null) return [];
		const agentCommands = slashCommands.filter((command) => {
			if (command.source === "extension" && command.webSafe !== true) return false;
			if (command.source === "skill" && visibleSkillNames) {
				return visibleSkillNames.has(command.name.replace(/^skill:/, ""));
			}
			return true;
		});
		return buildSlashPaletteEntries(slashAppActions, agentCommands, slashQuery);
	}, [slashAppActions, slashCommands, slashQuery, visibleSkillNames]);

	useEffect(() => {
		setSlashActiveIndex(0);
	}, [slashQuery]);

	const handleSlashSelect = useCallback((entry: SlashPaletteEntry) => {
		if (entry.group === "app") {
			setComposerText("");
			switch (entry.action) {
				case "new-chat": {
					const workspaceId = useWorkspaceStore.getState().activeWorkspaceId;
					if (workspaceId) useSessionsStore.getState().beginNewSessionIn(workspaceId);
					else useSessionsStore.getState().beginNewSession();
					break;
				}
				case "model":
					setModelPickerOpen(true);
					break;
				case "profile":
					useAppStore.getState().setPage("learner");
					break;
				case "jobs":
					useAppStore.getState().setPage("jobs");
					break;
				case "skills":
					useAppStore.getState().setPage("skills");
					break;
				case "settings":
					useAppStore.getState().openSettings();
					break;
			}
			return;
		}
		if (smartInputEnabled && allowAgentCommands) {
			if (engineRef.current?.insertAgentCommandAsBubble(entry.name)) return;
		}
		setComposerText(`/${entry.name} `);
	}, [allowAgentCommands, engineRef, setComposerText, setModelPickerOpen, smartInputEnabled]);

	const handleKeyDown = useCallback((event: KeyboardEvent<HTMLTextAreaElement>) => {
		if (event.nativeEvent.isComposing || event.keyCode === 229) return;
		if (slashPaletteOpen) {
			if (event.key === "Escape") {
				event.preventDefault();
				setSlashDismissedFor(draftValue);
				return;
			}
			if (slashEntries.length > 0) {
				if (event.key === "ArrowDown") {
					event.preventDefault();
					setSlashActiveIndex((index) => (index + 1) % slashEntries.length);
					return;
				}
				if (event.key === "ArrowUp") {
					event.preventDefault();
					setSlashActiveIndex((index) => (index - 1 + slashEntries.length) % slashEntries.length);
					return;
				}
				if (event.key === "Enter" || event.key === "Tab") {
					event.preventDefault();
					handleSlashSelect(slashEntries[Math.min(slashActiveIndex, slashEntries.length - 1)]);
					return;
				}
			}
		}
		if (inlineMenuOpen) {
			if (event.key === "Escape") {
				event.preventDefault();
				if (inlineTriggerKey) setInlineDismissedKey(inlineTriggerKey);
				return;
			}
			if (actionMenuEntries.length > 0) {
				if (event.key === "ArrowDown") {
					event.preventDefault();
					setActionMenuActiveIndex((index) => (index + 1) % actionMenuEntries.length);
					return;
				}
				if (event.key === "ArrowUp") {
					event.preventDefault();
					setActionMenuActiveIndex((index) => (index - 1 + actionMenuEntries.length) % actionMenuEntries.length);
					return;
				}
				if (event.key === "Enter" || event.key === "Tab") {
					event.preventDefault();
					handleActionMenuSelect(actionMenuEntries[Math.min(actionMenuActiveIndex, actionMenuEntries.length - 1)]);
					return;
				}
			}
		}
		if (event.key === "Enter") {
			const hasMod = event.metaKey || event.ctrlKey;
			if (sendKeyBehavior === "mod-enter") {
				if (!hasMod || event.shiftKey) return;
				event.preventDefault();
				if (chatIsSending && !isWelcome) {
					if (interactionBehavior === "steer") handleSteerFromComposer();
					else handleSend();
				} else {
					handleSend();
				}
				return;
			}
			if (!event.shiftKey) {
				event.preventDefault();
				if (chatIsSending && !isWelcome) {
					// Default "queue" mode queues on Enter and steers on Cmd/Ctrl+Enter;
					// "steer" mode flips the shortcut so users can still queue ad-hoc.
					const shouldSteer = interactionBehavior === "steer" ? !hasMod : hasMod;
					if (shouldSteer) {
						handleSteerFromComposer();
					} else {
						handleSend();
					}
				} else {
					handleSend();
				}
			}
		}
	}, [handleSend, handleSteerFromComposer, chatIsSending, isWelcome, interactionBehavior, sendKeyBehavior, slashPaletteOpen, slashEntries, slashActiveIndex, draftValue, handleSlashSelect, inlineMenuOpen, inlineTriggerKey, actionMenuEntries, actionMenuActiveIndex, handleActionMenuSelect]);

	return {
		slashQuery,
		slashPaletteOpen,
		slashEntries,
		slashActiveIndex,
		setSlashActiveIndex,
		handleSlashSelect,
		actionMenuMode,
		actionMenuEntries,
		actionMenuActiveIndex,
		setActionMenuActiveIndex,
		handleToggleAttachMenu,
		handleCloseActionMenu,
		handleActionMenuSelect,
		handleKeyDown,
	};
}
