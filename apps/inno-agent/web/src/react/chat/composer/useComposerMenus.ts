import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type KeyboardEvent, type MutableRefObject, type RefObject, type SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import type { SlashCommandItem } from "../../../api/commands.js";
import type { SessionMeta } from "../../../api/sessions.js";
import type { WorkspaceMeta } from "../../../api/workspaces.js";
import { getFriendlySkillDescription, resolveSkillDisplayLabel } from "../../../i18n/skill-descriptions.js";
import { getWorkspacePrivateSkillLabel } from "../../../stores/workspace-store-helpers.js";
import { getWorkspaceVisibleSkillNames } from "../../../utils/workspace-skills.js";
import { useShallow } from "zustand/react/shallow";
import { useAppStore } from "../../../stores/app-store.js";
import { useMcpStore } from "../../../stores/mcp-store.js";
import { useSessionsStore } from "../../../stores/sessions-store.js";
import { useSkillsStore } from "../../../stores/skills-store.js";
import { useWorkspaceStore } from "../../../stores/workspace-store.js";
import type { InteractionBehavior, SendKeyBehavior } from "../../../types/settings.js";
import {
	buildContextMentionEntries,
	buildMcpMentionEntries,
	buildPlusMenuEntries,
	buildSkillMentionEntries,
	GROUP_COLLAPSED_LIMITS,
	replaceTextRange,
	selectWorkspaceSessions,
	type ComposerActionEntry,
	type ComposerActionGroup,
	type ComposerMcpItem,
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
	attachmentCount?: number;
	openAttachmentDialog?: (kind: "paste" | "manage-attachments") => void;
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
	allowMcpKeywords?: boolean;
	interactionBehavior?: InteractionBehavior;
	sendKeyBehavior?: SendKeyBehavior;
	setComposerText: (text: string) => void;
	pickWorkspaceFiles: (paths: string[]) => void;
	handleSend: () => void;
	handleSteerFromComposer: () => void;
	mcpPickerOpen?: boolean;
}

export function useComposerMenus({
	inputRef,
	fileInputRef,
	attachmentCount,
	openAttachmentDialog,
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
	allowMcpKeywords = true,
	interactionBehavior = "queue",
	sendKeyBehavior = "enter",
	setComposerText,
	pickWorkspaceFiles,
	handleSend,
	handleSteerFromComposer,
	mcpPickerOpen = false,
}: UseComposerMenusOptions) {
	const { t, i18n } = useTranslation();
	const savedSelectionRef = useRef<{ start: number; end: number } | null>(null);
	const [slashActiveIndex, setSlashActiveIndex] = useState(0);
	const [slashDismissedFor, setSlashDismissedFor] = useState<string | null>(null);
	const [inlineDismissedKey, setInlineDismissedKey] = useState<string | null>(null);
	const [actionMenuActiveIndex, setActionMenuActiveIndex] = useState(0);
	const [expandedActionGroups, setExpandedActionGroups] = useState<ReadonlySet<ComposerActionGroup>>(() => new Set());

	const skillsState = useSkillsStore(
		useShallow((s) => ({
			skills: s.skills,
			displayCopies: s.displayCopies,
			hasLoaded: s.hasLoaded,
		})),
	);
	const mcpState = useMcpStore(
		useShallow((s) => ({
			overview: s.overview,
			isLoading: s.isLoading,
		})),
	);

	const slashQuery = slashQueryFromDraft(draftValue);
	const inlineTriggerKey = inlineTrigger ? `${inlineTrigger.trigger}:${inlineTrigger.start}:${inlineTrigger.query}` : null;
	// Explicit `+` menu click takes precedence over active `/`, `@`, `$`, and `#` triggers.
	const plusMenuOpen = attachMenuOpen && !isUploading;
	const slashPaletteOpen = !plusMenuOpen && slashQuery !== null && slashDismissedFor !== draftValue && !isUploading;
	const inlineMenuOpen = !plusMenuOpen && !slashPaletteOpen && inlineTrigger !== null && inlineDismissedKey !== inlineTriggerKey && !isUploading;

	useEffect(() => {
		if ((plusMenuOpen || (inlineMenuOpen && inlineTrigger?.trigger === "$")) && !skillsState.hasLoaded) {
			void useSkillsStore.getState().load();
		}
	}, [plusMenuOpen, inlineMenuOpen, inlineTrigger?.trigger, skillsState.hasLoaded]);

	const mcpLoadTrigger = plusMenuOpen || (inlineMenuOpen && inlineTrigger?.trigger === "#") || mcpPickerOpen;
	const prevMcpLoadTriggerRef = useRef(false);
	useEffect(() => {
		if (mcpLoadTrigger && !prevMcpLoadTriggerRef.current) {
			void useMcpStore.getState().load();
		}
		prevMcpLoadTriggerRef.current = mcpLoadTrigger;
	}, [mcpLoadTrigger]);

	const mcpEnabled = mcpState.overview?.enabled === true;
	const mcpLoading = mcpState.isLoading;
	const availableMcpServers = useMemo<ComposerMcpItem[]>(() => {
		if (!mcpEnabled || !mcpState.overview) return [];
		return mcpState.overview.servers
			.filter((server) => server.definition.disabled !== true && server.status?.disabled !== true)
			.map((server) => ({
				name: server.name,
				transport: server.transport,
				status: server.status?.status,
				toolCount: server.status?.toolCount,
			}));
	}, [mcpEnabled, mcpState.overview]);

	const openMcpSettings = useCallback(() => {
		setAttachMenuOpen(false);
		setInlineTrigger(null);
		useAppStore.getState().openSettings("mcp");
	}, [setAttachMenuOpen, setInlineTrigger]);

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
					displayName: resolveSkillDisplayLabel(skill.name, getWorkspacePrivateSkillLabel(activeWorkspaceId, skill.name), lang, skillsState.displayCopies[skill.name]),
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
					displayName: resolveSkillDisplayLabel(slug, getWorkspacePrivateSkillLabel(activeWorkspaceId, slug), lang, skillsState.displayCopies[slug]),
					description: getFriendlySkillDescription(slug, lang, skillsState.displayCopies[slug]) || command.description || "",
				};
			});
	}, [activeWorkspaceId, i18n.language, skillsState.skills, skillsState.displayCopies, slashCommands, visibleSkillNames]);

	const workspaceSessions = useMemo(() => selectWorkspaceSessions({
		sessions: sessionsList,
		workspaces: workspacesList,
		activeWorkspaceId: activeWorkspaceId ?? null,
		currentSessionId,
	}), [sessionsList, workspacesList, activeWorkspaceId, currentSessionId]);

	const actionMenuMode: "plus" | "context" | "skill" | "mcp" | null = plusMenuOpen
		? "plus"
		: inlineMenuOpen && inlineTrigger
			? (inlineTrigger.trigger === "@" ? "context" : inlineTrigger.trigger === "#" ? "mcp" : "skill")
			: null;

	const actionMenuEntries = useMemo<ComposerActionEntry[]>(() => {
		if (actionMenuMode === "plus") {
			return buildPlusMenuEntries({
				attachmentCount,
				skills: enabledSkills,
				mcpServers: availableMcpServers,
				files: workspaceFiles,
				sessions: workspaceSessions,
				expandedGroups: expandedActionGroups,
			});
		}
		if (actionMenuMode === "context") {
			return buildContextMentionEntries({
				files: workspaceFiles,
				sessions: workspaceSessions,
				query: inlineTrigger?.query ?? "",
				expandedGroups: expandedActionGroups,
			});
		}
		if (actionMenuMode === "mcp") {
			return buildMcpMentionEntries({
				servers: availableMcpServers,
				query: inlineTrigger?.query ?? "",
				expandedGroups: expandedActionGroups,
			});
		}
		if (actionMenuMode === "skill") {
			return buildSkillMentionEntries({
				skills: enabledSkills,
				query: inlineTrigger?.query ?? "",
				expandedGroups: expandedActionGroups,
			});
		}
		return [];
	}, [actionMenuMode, attachmentCount, enabledSkills, availableMcpServers, workspaceFiles, workspaceSessions, inlineTrigger?.query, expandedActionGroups]);

	useEffect(() => {
		setActionMenuActiveIndex(0);
		setExpandedActionGroups((prev) => (prev.size === 0 ? prev : new Set()));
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
		if (!attachMenuOpen) {
			const el = inputRef.current;
			savedSelectionRef.current = el
				? { start: el.selectionStart ?? el.value.length, end: el.selectionEnd ?? el.value.length }
				: null;
			if (slashQuery !== null) setSlashDismissedFor(draftValue);
			setInlineTrigger(null);
			setAttachMenuOpen(true);
			return;
		}
		setAttachMenuOpen(false);
	}, [attachMenuOpen, draftValue, inputRef, setAttachMenuOpen, setInlineTrigger, slashQuery]);

	const handleCloseActionMenu = useCallback(() => {
		if (plusMenuOpen) setAttachMenuOpen(false);
		else if (inlineMenuOpen && inlineTriggerKey) setInlineDismissedKey(inlineTriggerKey);
	}, [plusMenuOpen, inlineMenuOpen, inlineTriggerKey, setAttachMenuOpen]);

	const handleActionMenuSelect = useCallback((entry: ComposerActionEntry) => {
		if (entry.kind === "group-toggle") {
			// Keep the menu open and place keyboard focus on the first revealed row when expanding,
			// or back on this group's "Show more" row when collapsing.
			if (!entry.expanded) {
				const toggleIndex = actionMenuEntries.findIndex((item) => item.key === entry.key);
				if (toggleIndex >= 0) setActionMenuActiveIndex(toggleIndex);
			} else if (actionMenuMode) {
				const groupStart = actionMenuEntries.findIndex((item) => item.group === entry.group);
				if (groupStart >= 0) setActionMenuActiveIndex(groupStart + GROUP_COLLAPSED_LIMITS[actionMenuMode]);
			}
			setExpandedActionGroups((prev) => {
				const next = new Set(prev);
				if (entry.expanded) next.delete(entry.group);
				else next.add(entry.group);
				return next;
			});
			return;
		}
		const fromInline = inlineMenuOpen && inlineTrigger ? inlineTrigger : null;
		setAttachMenuOpen(false);
		setInlineTrigger(null);
		setInlineDismissedKey(null);

		if (entry.kind === "paste" || entry.kind === "manage-attachments") {
			openAttachmentDialog?.(entry.kind);
			return;
		}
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
		if (entry.kind === "mcp-settings") {
			openMcpSettings();
			return;
		}
		if (entry.kind === "mcp") {
			const refWord = t("chat.actionMenu.mcpReference", { name: entry.server.name });
			if (smartInputEnabled && allowMcpKeywords && engineRef.current?.insertMcpAsBubble(entry.server.name, refWord, range.start, range.end)) return;
			applyRangeEdit(range.start, range.end, `${refWord} `);
			return;
		}
		if (entry.kind === "session") {
			const refWord = t("chat.actionMenu.sessionReference", { name: entry.session.name });
			if (smartInputEnabled && engineRef.current?.insertSessionAsBubble(entry.session, refWord, range.start, range.end)) return;
			applyRangeEdit(range.start, range.end, `${refWord} `);
		}
	}, [actionMenuEntries, actionMenuMode, allowAgentCommands, allowMcpKeywords, applyRangeEdit, draftRef, engineRef, fileInputRef, inlineMenuOpen, inlineTrigger, inputRef, openAttachmentDialog, openMcpSettings, pickWorkspaceFiles, setAttachMenuOpen, setInlineTrigger, smartInputEnabled, t]);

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
		mcpServers: availableMcpServers,
		mcpEnabled,
		mcpLoading,
		openMcpSettings,
	};
}
