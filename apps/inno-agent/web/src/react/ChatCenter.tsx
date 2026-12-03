import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	type ChangeEvent,
	type ClipboardEvent,
	type KeyboardEvent,
	type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { MessageCircleQuestion } from "lucide-react";
import type { InnoModelInfo, InnoThinkingLevel } from "../types/settings.js";
import { chatStore } from "../stores/chat-store.js";
import { sessionsStore } from "../stores/sessions-store.js";
import { btwStore } from "../stores/btw-store.js";
import { workspacesStore } from "../stores/workspaces-store.js";
import { workspaceStore } from "../stores/workspace-store.js";
import { settingsStore } from "../stores/settings-store.js";
import { appStore } from "../stores/app-store.js";
import { skillsStore } from "../stores/skills-store.js";
import { branchSessionBeforeMessage, type CreateSessionInput } from "../api/sessions.js";
import {
	getWorkspaceSwitchPreview,
	switchSessionWorkspace,
	type WorkspaceSwitchFileAction,
	type WorkspaceSwitchPreview,
	type WorkspaceSwitchResult,
} from "../api/workspaces.js";
import { arrayBufferToBase64 } from "../api/uploads.js";
import { uploadWorkspaceFileWithProgress } from "../api/workspace.js";
import type { AttachmentRef, ChatMessage } from "../types/chat.js";
import type { OfficeDeliverable } from "../utils/office-deliverables.js";
import { useStoreSnapshot } from "./hooks.js";
import { ChatComposer } from "./chat/ChatComposer.js";
import { ContextUsage } from "./chat/ContextUsage.js";
import { ChatConversation } from "./chat/ChatConversation.js";
import { BusyBlocker, QuestionHint, QueuePanel } from "./chat/ChatStatusBanners.js";
import { ChatUploadChips } from "./chat/ChatUploadChips.js";
import { HomeShortcuts } from "./home/HomeShortcuts.js";
import { WorkspaceConfigurationDialog } from "./home/WorkspaceConfigurationDialog.js";
import { homeShortcutsStore } from "../stores/home-shortcuts-store.js";
import type { WorkspaceMeta } from "../api/workspaces.js";
import { ChatWelcome } from "./chat/ChatWelcome.js";
import { SlashCommandPalette } from "./chat/SlashCommandPalette.js";
import { ComposerActionMenu } from "./chat/ComposerActionMenu.js";
import {
	buildContextMentionEntries,
	buildPlusMenuEntries,
	buildSkillMentionEntries,
	detectInlineTrigger,
	replaceTextRange,
	selectWorkspaceSessions,
	type ComposerActionEntry,
	type ComposerSkillItem,
	type InlineComposerTrigger,
} from "./chat/composer-action-menu-utils.js";
import {
	buildSlashPaletteEntries,
	slashQueryFromDraft,
	type SlashPaletteAction,
	type SlashPaletteEntry,
} from "./chat/slash-palette-utils.js";
import { getFriendlySkillDescription, getFriendlySkillName } from "../i18n/skill-descriptions.js";
import { fetchSlashCommands, type SlashCommandItem } from "../api/commands.js";
import { WorkspaceSwitchConfirm } from "./chat/WorkspaceSwitchConfirm.js";
import { WorkspaceSwitcher } from "./WorkspaceSwitcher.js";
import { promptConfirm, pushNotice, Tooltip } from "./ui/index.js";
import { BtwPanel } from "./BtwPanel.js";
import { PermissionModeControl } from "./chat/PermissionModeControl.js";
import {
	DISCLOSURE_TOP_GUTTER_PX,
	STICK_TO_BOTTOM_THRESHOLD_PX,
	clampPinToDisclosureAnchor,
	distanceFromScrollBottom,
	findConversationDisclosureAnchorTarget,
	resolveChatScrollUpdate,
	type ConversationSearchTarget,
} from "./chat/chat-scroll.js";
import type { WorkspaceChoice } from "./WorkspaceSwitcher.js";
import { DEFAULT_UPLOAD_MAX_BYTES, DEFAULT_UPLOAD_MAX_LABEL, getOversizedFiles } from "../utils/upload-limits.js";
import {
	flattenWorkspaceFiles,
	isLargeTextPaste,
	localPendingUpload,
	pendingUploadId,
	prepareInlineImage,
	resizeComposerTextarea,
	workspacePendingUpload,
	type PendingPasteBlock,
	type PendingUpload,
	type PreparedInlineImage,
} from "./chat/composer-utils.js";
import { kindFromName } from "./chat/smart-input/kinds.js";
import type { EngineAttachmentItem } from "./chat/smart-input/engine.js";
import type { KwRange } from "./chat/smart-input/rules.js";
import { useSmartInput } from "./chat/smart-input/useSmartInput.js";
import { SmartInputOverlay, type SmartPanelState } from "./chat/smart-input/SmartInputOverlay.js";
import { skillMessageFromContent } from "./chat/skill-message-collapse.js";
import { parseAgentCommandMessage } from "./chat/agent-command-message.js";

type WsMode = "temp" | "existing";

// Remember the user's last workspace choice for a new chat so the bottom
// "新建对话" button doesn't always reset to temp.
const LAST_WS_MODE_KEY = "inno.lastWorkspaceMode";
const LAST_WS_ID_KEY = "inno.lastWorkspaceId";

interface ChatCenterProps {
	onPreviewFile: (minimumWidth: number) => void | Promise<void>;
	searchTarget?: ConversationSearchTarget | null;
	onSearchTargetHandled?: (target: ConversationSearchTarget) => void;
	/** Electron chat title row is portaled into the app-level window chrome. */
	desktopHeaderHost?: HTMLDivElement | null;
	/** Terminal toggle placed beside the chat's "随便问问" control. */
	terminalControl?: ReactNode;
}

function readLastWsMode(): WsMode {
	if (typeof window === "undefined") return "temp";
	const value = window.localStorage.getItem(LAST_WS_MODE_KEY);
	return value === "existing" ? value : "temp";
}

function readLastWsId(): string {
	if (typeof window === "undefined") return "";
	return window.localStorage.getItem(LAST_WS_ID_KEY) ?? "";
}

function rememberWsChoice(mode: WsMode, existingId: string): void {
	if (typeof window === "undefined") return;
	window.localStorage.setItem(LAST_WS_MODE_KEY, mode === "existing" ? "existing" : "temp");
	if (mode === "existing" && existingId) window.localStorage.setItem(LAST_WS_ID_KEY, existingId);
}

const SMART_FILE_PREVIEW_WIDTH = 560;
const SMART_HOVER_OPEN_MS = 250;
function pendingUploadsFromRefs(refs: AttachmentRef[]): PendingUpload[] {
	const seen = new Set<string>();
	return refs.flatMap((file) => {
		if (!file.path || seen.has(file.path)) return [];
		seen.add(file.path);
		// Sent files already live in the session workspace, regardless of whether
		// they originally came from the workspace or a local upload.
		return [workspacePendingUpload(file.path)];
	});
}

export function ChatCenter({ onPreviewFile, desktopHeaderHost, terminalControl, searchTarget, onSearchTargetHandled }: ChatCenterProps) {
	const { t, i18n } = useTranslation();
	const inputRef = useRef<HTMLTextAreaElement | null>(null);
	const attachTriggerRef = useRef<HTMLButtonElement | null>(null);
	const savedSelectionRef = useRef<{ start: number; end: number } | null>(null);
	const resizeFrameRef = useRef<number | null>(null);
	const draftRef = useRef("");
	const editTargetRef = useRef<{ sessionId: string; entryId: string } | null>(null);
	const [draftValue, setDraftValue] = useState(draftRef.current);
	const fileInputRef = useRef<HTMLInputElement | null>(null);
	const imageInputRef = useRef<HTMLInputElement | null>(null);
	const scrollRef = useRef<HTMLDivElement | null>(null);
	const shouldStickToBottomRef = useRef(true);
	const [showLatestButton, setShowLatestButton] = useState(false);
	const pasteBlockIdRef = useRef(0);
	const [uploads, setUploads] = useState<PendingUpload[]>([]);
	const [isUploading, setIsUploading] = useState(false);
	const isUploadingRef = useRef(false);
	isUploadingRef.current = isUploading;
	const [attachMenuOpen, setAttachMenuOpen] = useState(false);
	const [smartHasSlots, setSmartHasSlots] = useState(false);
	const [smartPanel, setSmartPanel] = useState<SmartPanelState | null>(null);
	const smartPanelRef = useRef<SmartPanelState | null>(null);
	const [smartPanelRefresh, setSmartPanelRefresh] = useState(0);
	const smartBoundFileCountRef = useRef(0);
	const smartHoverTimer = useRef<number | null>(null);
	const smartHoverCloseTimer = useRef<number | null>(null);
	const mirrorRef = useRef<HTMLDivElement | null>(null);
	const hitRef = useRef<HTMLDivElement | null>(null);
	const uploadsRef = useRef<PendingUpload[]>([]);
	uploadsRef.current = uploads;
	smartPanelRef.current = smartPanel;
	const [inlineImages, setInlineImages] = useState<PreparedInlineImage[]>([]);
	const [draftHasContent, setDraftHasContent] = useState(() => Boolean(draftRef.current.trim()));
	const [modelPickerOpen, setModelPickerOpen] = useState(false);
	const [pasteBlocks, setPasteBlocks] = useState<PendingPasteBlock[]>([]);

	// Slash-command palette (Codex-style): opens while the draft is a bare
	// "/query". App actions (new chat, model picker) run locally; Agent
	// commands come from GET /api/commands and become atomic bubbles when the
	// feature is enabled, while the backend still receives their slash form.
	const [slashCommands, setSlashCommands] = useState<SlashCommandItem[]>([]);
	const [slashActiveIndex, setSlashActiveIndex] = useState(0);
	const [slashDismissedFor, setSlashDismissedFor] = useState<string | null>(null);
	const [inlineTrigger, setInlineTrigger] = useState<InlineComposerTrigger | null>(null);
	const [inlineDismissedKey, setInlineDismissedKey] = useState<string | null>(null);
	const [actionMenuActiveIndex, setActionMenuActiveIndex] = useState(0);

	useEffect(() => {
		let cancelled = false;
		fetchSlashCommands()
			.then((items) => { if (!cancelled) setSlashCommands(items); })
			.catch(() => { /* palette simply stays limited to app actions */ });
		return () => { cancelled = true; };
	}, []);

	// New-chat workspace selection is draft state until the first message creates
	// a session. The active session path is bound in handleWorkspaceChange.
	const [wsMode, setWsMode] = useState<WsMode>(() => readLastWsMode());
	const [configurationWorkspace, setConfigurationWorkspace] = useState<WorkspaceMeta | "new" | null>(null);
	const [wsExistingId, setWsExistingId] = useState(() => readLastWsId());
	const [wsError, setWsError] = useState("");
	const [isSwitchingWorkspace, setIsSwitchingWorkspace] = useState(false);
	const [workspaceSwitchPreview, setWorkspaceSwitchPreview] = useState<WorkspaceSwitchPreview | null>(null);
	const [workspaceSwitchPhase, setWorkspaceSwitchPhase] = useState<"loading" | "executing" | null>(null);
	const [workspaceSwitchFileActions, setWorkspaceSwitchFileActions] = useState<Record<string, WorkspaceSwitchFileAction>>({});
	const [workspaceSwitchResult, setWorkspaceSwitchResult] = useState<WorkspaceSwitchResult | null>(null);
	const workspaceSwitchRequestRef = useRef(0);

	const modelState = useStoreSnapshot(settingsStore, () => {
		const settings = settingsStore.settings;
		const models = settings?.availableModels ?? settings?.configuredModels ?? [];
		const current = models.find((model) => model.provider === settings?.defaultProvider && model.id === settings?.defaultModel);
		return {
			models,
			defaultProvider: settings?.defaultProvider ?? "",
			defaultModel: settings?.defaultModel ?? "",
			currentModelSupportsNativeImages: current?.input.includes("image") ?? true,
			isSavingModel: settingsStore.isSavingModel,
			isSavingThinkingLevel: settingsStore.isSavingThinkingLevel,
			activeThinkingLevel: settings?.activeThinkingLevel,
		};
	});
	const modelOptions = useMemo(() => {
		const seen = new Set<string>();
		return modelState.models.filter((model) => {
			const key = `${model.provider}:${model.id}`;
			if (seen.has(key)) return false;
			seen.add(key);
			return true;
		});
	}, [modelState.models]);
	const currentModel = modelOptions.find((model) => model.provider === modelState.defaultProvider && model.id === modelState.defaultModel);

	const chat = useStoreSnapshot(chatStore, () => ({
		messages: chatStore.messages,
		isSending: chatStore.isSending,
		isLoadingHistory: chatStore.isLoadingHistory || chatStore.isRestoringQuestionTurn,
		isRestoringQuestionTurn: chatStore.isRestoringQuestionTurn,
		jobStreaming: chatStore.jobStreaming,
		jobStreamInCurrentSession: chatStore.jobStreamInCurrentSession,
		canReconnect: chatStore.canReconnect,
		lastUserPrompt: chatStore.lastUserPrompt,
		pendingQuestion: chatStore.isRestoringQuestionTurn ? null : chatStore.pendingQuestion,
		pendingPermission: chatStore.pendingPermission,
		queueBlocker: chatStore.queueBlocker,
		blockerResolved: chatStore.blockerResolved,
		chatQueue: chatStore.chatQueue,
	}));
	const sessions = useStoreSnapshot(sessionsStore, () => ({
		currentSessionId: sessionsStore.currentSessionId,
		openingSessionId: sessionsStore.openingSessionId,
		contextUsageRevision: sessionsStore.contextUsageRevision,
		preselectedWorkspaceId: sessionsStore.preselectedWorkspaceId,
		busyBlocker: sessionsStore.busyBlocker,
		isWelcome: sessionsStore.isWelcomeView,
		list: sessionsStore.sessions,
	}));
	const workspaces = useStoreSnapshot(workspacesStore, () => ({
		list: workspacesStore.workspaces,
		hasLoaded: workspacesStore.hasLoaded,
	}));
	const skillsState = useStoreSnapshot(skillsStore, () => ({
		skills: skillsStore.skills,
		displayCopies: skillsStore.displayCopies,
		hasLoaded: skillsStore.hasLoaded,
	}));
	// Active workspace for the current session — drives upload target + button
	// availability. Synced by sessionsStore on openSession/createSession, and
	// pre-seeded by the useEffect below when the welcome screen's "existing"
	// workspace picker selects one.
	const activeWorkspaceId = useStoreSnapshot(workspaceStore, () => workspaceStore.activeWorkspaceId);
	const workspaceTree = useStoreSnapshot(workspaceStore, () => workspaceStore.tree);
	const workspaceTreeLoading = useStoreSnapshot(workspaceStore, () => workspaceStore.isLoadingTree);
	const workspaceTreeError = useStoreSnapshot(workspaceStore, () => workspaceStore.error);
	const workspaceFiles = useMemo(() => workspaceTree ? flattenWorkspaceFiles(workspaceTree) : [], [workspaceTree]);
	const isWelcome = sessions.isWelcome;
	useEffect(() => {
		if (isWelcome) void chatStore.refreshQueue();
	}, [isWelcome]);
	useLayoutEffect(() => {
		if (!desktopHeaderHost) return;
		if (isWelcome) {
			delete desktopHeaderHost.dataset.activeConversation;
			return;
		}
		desktopHeaderHost.dataset.activeConversation = "true";
		return () => {
			delete desktopHeaderHost.dataset.activeConversation;
		};
	}, [desktopHeaderHost, isWelcome]);
	const hasConversationStatus = Boolean(chat.pendingQuestion || chat.pendingPermission || sessions.busyBlocker || chat.queueBlocker || chat.chatQueue.length > 1);
	const btwPanelOpen = useStoreSnapshot(btwStore, () => btwStore.isVisible);
	// Sidebar/workspace layout shifts (e.g. after desktop window expansion) move
	// the composer by translation without resizing it, so neither window resize
	// nor ResizeObserver fires. Track the layout values that shift the chat
	// column and use them to nudge the floating panel to re-anchor.
	const appLayout = useStoreSnapshot(appStore, () => ({
		sidebarCollapsed: appStore.sidebarCollapsed,
		workspaceMode: appStore.workspaceMode,
		workspaceWidth: appStore.workspaceWidth,
	}));
	useEffect(() => {
		setSmartPanelRefresh((value) => value + 1);
	}, [appLayout]);

	const selectableWorkspaces = useMemo(
		() => workspaces.list.filter((workspace) => !workspace.isTemp && !workspace.id.startsWith("channel-")),
		[workspaces.list],
	);

	const closeModelPicker = useCallback(() => setModelPickerOpen(false), []);
	const toggleModelPicker = useCallback(() => setModelPickerOpen((open) => !open), []);
	// The panel stays open after a pick so the thinking level can follow; an outside click closes it.
	const handleModelSelect = useCallback((model: InnoModelInfo) => {
		if (model.provider === modelState.defaultProvider && model.id === modelState.defaultModel) return;
		void settingsStore.switchModel(model.provider, model.id);
	}, [modelState.defaultModel, modelState.defaultProvider]);
	const handleThinkingLevelChange = useCallback((level: InnoThinkingLevel | null) => {
		if (modelState.defaultProvider && modelState.defaultModel) void settingsStore.setThinkingLevel(modelState.defaultProvider, modelState.defaultModel, level);
	}, [modelState.defaultModel, modelState.defaultProvider]);
	const openModelSettings = useCallback(() => {
		setModelPickerOpen(false);
		appStore.openSettings("models");
	}, []);

	const handleWorkspaceChange = useCallback(async (choice: WorkspaceChoice) => {
		setWsError("");
		if (isWelcome) {
			// A manual choice supersedes the sidebar selection, so the same
			// workspace can be selected from the sidebar again later.
			if (choice.kind !== "new") sessionsStore.setPreselectedWorkspace();
			if (choice.kind === "temp") {
				setWsMode("temp");
				setWsExistingId("");
				// The welcome-page choice is draft state, but the workspace panel
				// should still preview the same workspace before a session exists.
				// Without this, switching back to temp leaves the last session's
				// workspace visible in the file area.
				const tempWorkspace = workspaces.list.find((workspace) => workspace.isTemp);
				void workspaceStore.setActiveWorkspace(tempWorkspace?.id ?? null);
			} else if (choice.kind === "workspace") {
				setWsMode("existing");
				setWsExistingId(choice.workspaceId);
			} else {
				setConfigurationWorkspace("new");
			}
			return;
		}

		const sessionId = sessions.currentSessionId;
		if (!sessionId) return;
		if (choice.kind === "new") {
			setWsError(t("chat.workspaceSwitchExistingOnly"));
			return;
		}
		const targetWorkspaceId = choice.kind === "workspace"
			? choice.workspaceId
			: choice.kind === "temp"
				? workspaces.list.find((workspace) => workspace.isTemp)?.id
				: undefined;
		if (!targetWorkspaceId) {
			setWsError(t("chat.workspaceUnavailable"));
			return;
		}
		const currentWorkspaceId = activeWorkspaceId ?? workspaces.list.find((workspace) => workspace.isTemp)?.id ?? null;
		if (targetWorkspaceId === currentWorkspaceId) return;
		if (chat.isSending || chat.jobStreaming || isUploading || hasConversationStatus) {
			setWsError(t("chat.workspaceBusy"));
			return;
		}

		const requestId = ++workspaceSwitchRequestRef.current;
		setIsSwitchingWorkspace(true);
		setWorkspaceSwitchPhase("loading");
		setWorkspaceSwitchPreview(null);
		setWorkspaceSwitchResult(null);
		setWorkspaceSwitchFileActions({});
		try {
			const preview = await getWorkspaceSwitchPreview(sessionId, targetWorkspaceId);
			if (workspaceSwitchRequestRef.current !== requestId) return;
			setWorkspaceSwitchPreview(preview);
			setWorkspaceSwitchFileActions(Object.fromEntries(preview.files.filter((file) => file.selectable).map((file) => [file.path, "none" as const])));
		} catch (error) {
			if (workspaceSwitchRequestRef.current === requestId) setWsError(error instanceof Error ? error.message : t("chat.workspaceSwitchFailed"));
		} finally {
			if (workspaceSwitchRequestRef.current === requestId) {
				setWorkspaceSwitchPhase(null);
				setIsSwitchingWorkspace(false);
			}
		}
	}, [activeWorkspaceId, chat.isSending, chat.jobStreaming, hasConversationStatus, isUploading, isWelcome, sessions.currentSessionId, t, workspaces.list]);

	const closeWorkspaceSwitch = useCallback(() => {
		workspaceSwitchRequestRef.current += 1;
		setIsSwitchingWorkspace(false);
		setWorkspaceSwitchPreview(null);
		setWorkspaceSwitchPhase(null);
		setWorkspaceSwitchFileActions({});
		setWorkspaceSwitchResult(null);
		setWsError("");
	}, []);

	const setWorkspaceSwitchFileAction = useCallback((path: string, action: WorkspaceSwitchFileAction) => {
		setWorkspaceSwitchFileActions((current) => ({ ...current, [path]: action }));
	}, []);

	const handleWorkspaceSwitchConfirm = useCallback(async () => {
		const sessionId = sessions.currentSessionId;
		const preview = workspaceSwitchPreview;
		if (!sessionId || !preview || workspaceSwitchPhase === "executing") return;
		const requestId = ++workspaceSwitchRequestRef.current;
		setWorkspaceSwitchPhase("executing");
		setIsSwitchingWorkspace(true);
		setWsError("");
		try {
			const result = await switchSessionWorkspace(sessionId, {
				targetWorkspaceId: preview.targetWorkspace.id,
				fileActions: workspaceSwitchFileActions,
			});
			if (workspaceSwitchRequestRef.current !== requestId) return;
			setWorkspaceSwitchResult(result);
			if (result.switched) {
				await workspaceStore.setActiveWorkspace(result.targetWorkspace.id);
				await workspacesStore.load();
			}
		} catch (error) {
			if (workspaceSwitchRequestRef.current === requestId) setWsError(error instanceof Error ? error.message : t("chat.workspaceSwitchFailed"));
		} finally {
			if (workspaceSwitchRequestRef.current === requestId) {
				setWorkspaceSwitchPhase(null);
				setIsSwitchingWorkspace(false);
			}
		}
	}, [sessions.currentSessionId, t, workspaceSwitchFileActions, workspaceSwitchPhase, workspaceSwitchPreview]);

	// Import a workspace from a .zip archive: upload first, then route the
	// freshly created workspace through the normal selection flow (welcome
	// draft state or session binding).
	const handleWorkspaceImport = useCallback(async (file: File) => {
		setWsError("");
		if (!isWelcome && !sessions.currentSessionId) return;
		if (chat.isSending || isUploading) {
			setWsError(t("chat.workspaceBusy"));
			return;
		}
		setIsSwitchingWorkspace(true);
		try {
			const ws = await workspacesStore.importFromZip(file);
			await handleWorkspaceChange({ kind: "workspace", workspaceId: ws.id });
		} catch (error) {
			setWsError(error instanceof Error ? error.message : t("chat.workspaceSwitchFailed"));
		} finally {
			setIsSwitchingWorkspace(false);
		}
	}, [chat.isSending, handleWorkspaceChange, isUploading, isWelcome, sessions.currentSessionId, t]);

	const tempWorkspaceId = workspaces.list.find((workspace) => workspace.isTemp)?.id;
	const uploadWorkspaceId: string | undefined | null = isWelcome
		? (wsMode === "temp"
			? tempWorkspaceId
			: wsMode === "existing" && wsExistingId
				? wsExistingId
				: null)
		: activeWorkspaceId;

	const hasSendableContent = Boolean(
		draftHasContent
			|| pasteBlocks.some((block) => block.text.trim())
			|| uploads.some((upload) => upload.status !== "failed")
			|| inlineImages.length > 0
			|| smartHasSlots,
	);

	useEffect(() => {
		if (isWelcome && workspaces.list.length === 0) void workspacesStore.load();
	}, [isWelcome, workspaces.list.length]);

	useEffect(() => {
		if (wsMode === "existing" && wsExistingId && workspaces.list.length > 0) {
			if (!selectableWorkspaces.some((workspace) => workspace.id === wsExistingId)) {
				setWsMode("temp");
				setWsExistingId("");
			}
		}
	}, [wsMode, wsExistingId, workspaces.list.length, selectableWorkspaces]);

	useEffect(() => {
		if (sessions.preselectedWorkspaceId === undefined) return;
		setWsMode(sessions.preselectedWorkspaceId === null ? "temp" : "existing");
		setWsExistingId(sessions.preselectedWorkspaceId ?? "");
	}, [sessions.preselectedWorkspaceId]);

	useEffect(() => {
		if (isWelcome && wsMode === "existing" && wsExistingId) {
			void workspaceStore.setActiveWorkspace(wsExistingId);
		}
	}, [isWelcome, wsMode, wsExistingId]);

	const stickToBottomFrameRef = useRef<number | null>(null);
	const disclosureAnchorRef = useRef<{ element: Element; minTopOffset: number } | null>(null);
	const disclosureAnchorTimerRef = useRef<number | null>(null);
	const pendingQuestionIdRef = useRef<string | null>(null);
	pendingQuestionIdRef.current = chat.pendingQuestion?.questionId ?? null;
	const prevPendingQuestionIdRef = useRef<string | null>(null);
	const pendingQuestionAnchorRef = useRef<{ questionId: string; cardIndex: number; topOffset: number } | null>(null);

	const capturePendingQuestionAnchor = useCallback(() => {
		const questionId = pendingQuestionIdRef.current;
		const scroll = scrollRef.current;
		const content = scroll?.querySelector<HTMLElement>("[data-conversation-content]");
		if (!questionId || !scroll || !content) return;
		const pendingEl = Array.from(content.querySelectorAll<HTMLElement>("[data-pending-question]"))
			.find((node) => node.dataset.pendingQuestion === questionId);
		const pendingCard = pendingEl?.querySelector<HTMLElement>(".inno-question-card") ?? pendingEl;
		if (!pendingCard) return;
		const cards = Array.from(content.querySelectorAll<HTMLElement>(".inno-question-card"));
		const cardIndex = cards.indexOf(pendingCard);
		if (cardIndex < 0) return;
		pendingQuestionAnchorRef.current = {
			questionId,
			cardIndex,
			topOffset: pendingCard.getBoundingClientRect().top - scroll.getBoundingClientRect().top,
		};
	}, []);

	const clearDisclosureAnchor = useCallback(() => {
		disclosureAnchorRef.current = null;
		if (disclosureAnchorTimerRef.current !== null) {
			window.clearTimeout(disclosureAnchorTimerRef.current);
			disclosureAnchorTimerRef.current = null;
		}
	}, []);

	const pinBottomWithinDisclosureCeiling = useCallback((scroll: HTMLElement) => {
		if (distanceFromScrollBottom(scroll) > 1) {
			scroll.scrollTop = scroll.scrollHeight;
		}
		const anchor = disclosureAnchorRef.current;
		if (!anchor || !anchor.element.isConnected) return;
		const anchorTopOffset = anchor.element.getBoundingClientRect().top - scroll.getBoundingClientRect().top;
		const clamped = clampPinToDisclosureAnchor({
			scrollTop: scroll.scrollTop,
			anchorTopOffset,
			minAnchorTopOffset: anchor.minTopOffset,
		});
		if (!clamped.clamped) return;
		scroll.scrollTop = clamped.nextScrollTop;
		shouldStickToBottomRef.current = false;
		clearDisclosureAnchor();
		setShowLatestButton(distanceFromScrollBottom(scroll) >= STICK_TO_BOTTOM_THRESHOLD_PX);
	}, [clearDisclosureAnchor]);

	const stickToBottomNow = useCallback(() => {
		if (chatStore.isLoadingHistory || chatStore.isRestoringQuestionTurn || !shouldStickToBottomRef.current) return;
		const scroll = scrollRef.current;
		if (scroll) pinBottomWithinDisclosureCeiling(scroll);
	}, [pinBottomWithinDisclosureCeiling]);

	const syncBottomState = useCallback(() => {
		if (chat.isLoadingHistory) return;
		const scroll = scrollRef.current;
		if (!scroll) return;
		if (shouldStickToBottomRef.current) {
			pinBottomWithinDisclosureCeiling(scroll);
			return;
		}
		// When auto-stick was paused (e.g. expanding a disclosure ran out of upward
		// room), show the "back to latest" button only if content overflows below.
		setShowLatestButton(distanceFromScrollBottom(scroll) >= STICK_TO_BOTTOM_THRESHOLD_PX);
	}, [chat.isLoadingHistory, pinBottomWithinDisclosureCeiling]);

	// Coalesce ResizeObserver bottom-pinning to one rAF per frame so streaming
	// height growth never triggers synchronous layout thrashing inside the
	// observer callback.
	const scheduleStickToBottom = useCallback(() => {
		capturePendingQuestionAnchor();
		if (chat.isLoadingHistory) return;
		if (stickToBottomFrameRef.current !== null) return;
		if (typeof requestAnimationFrame !== "function") {
			syncBottomState();
			return;
		}
		stickToBottomFrameRef.current = requestAnimationFrame(() => {
			stickToBottomFrameRef.current = null;
			syncBottomState();
		});
	}, [chat.isLoadingHistory, syncBottomState]);

	useEffect(() => {
		const el = scrollRef.current;
		const content = el?.querySelector<HTMLElement>("[data-conversation-content]");
		if (!el || !content) return;
		const observer = new ResizeObserver(scheduleStickToBottom);
		observer.observe(content);
		return () => {
			observer.disconnect();
			if (stickToBottomFrameRef.current !== null) {
				cancelAnimationFrame(stickToBottomFrameRef.current);
				stickToBottomFrameRef.current = null;
			}
		};
	}, [scheduleStickToBottom, sessions.currentSessionId, isWelcome]);

	useLayoutEffect(() => {
		shouldStickToBottomRef.current = true;
		setShowLatestButton(false);
		clearDisclosureAnchor();
		editTargetRef.current = null;
		pendingQuestionAnchorRef.current = null;
		prevPendingQuestionIdRef.current = null;
	}, [sessions.currentSessionId, clearDisclosureAnchor]);

	// Only a real user gesture may release the bottom pin. A scroll event also
	// fires when streamed content grows by >96px between our pin and the event
	// dispatch (e.g. the streaming bubble swapping to the taller final render);
	// treating that as "user scrolled up" strands the view above the reply end.
	const lastUserScrollGestureRef = useRef(0);
	const scrollbarDragRef = useRef(false);
	useEffect(() => {
		const el = scrollRef.current;
		if (!el) return;
		const mark = () => {
			lastUserScrollGestureRef.current = performance.now();
			clearDisclosureAnchor();
		};
		const onPointerDown = (event: globalThis.PointerEvent) => {
			const rect = el.getBoundingClientRect();
			if (event.clientX >= rect.right - 24) {
				scrollbarDragRef.current = true;
				mark();
			}
		};
		const onPointerUp = () => {
			scrollbarDragRef.current = false;
		};
		const onKeyDown = (event: globalThis.KeyboardEvent) => {
			if (["PageUp", "Home", "ArrowUp", "PageDown", "End", "ArrowDown", " "].includes(event.key)) mark();
		};
		const onClickCapture = (event: MouseEvent) => {
			if (!shouldStickToBottomRef.current) return;
			const anchorEl = findConversationDisclosureAnchorTarget(event.target);
			if (!anchorEl) return;
			// Prefer borrowing space upward while keeping the clicked header inside
			// the viewport; if upward room runs out, pinBottomWithinDisclosureCeiling
			// locks the header at minTopOffset and spills the remainder downward.
			clearDisclosureAnchor();
			const currentTopOffset = anchorEl.getBoundingClientRect().top - el.getBoundingClientRect().top;
			disclosureAnchorRef.current = {
				element: anchorEl,
				minTopOffset: Math.min(currentTopOffset, DISCLOSURE_TOP_GUTTER_PX),
			};
			disclosureAnchorTimerRef.current = window.setTimeout(() => {
				disclosureAnchorRef.current = null;
				disclosureAnchorTimerRef.current = null;
			}, 400);
		};
		el.addEventListener("wheel", mark, { passive: true });
		el.addEventListener("touchstart", mark, { passive: true });
		el.addEventListener("touchmove", mark, { passive: true });
		el.addEventListener("pointerdown", onPointerDown);
		el.addEventListener("keydown", onKeyDown);
		el.addEventListener("click", onClickCapture, true);
		window.addEventListener("pointerup", onPointerUp);
		return () => {
			clearDisclosureAnchor();
			el.removeEventListener("wheel", mark);
			el.removeEventListener("touchstart", mark);
			el.removeEventListener("touchmove", mark);
			el.removeEventListener("pointerdown", onPointerDown);
			el.removeEventListener("keydown", onKeyDown);
			el.removeEventListener("click", onClickCapture, true);
			window.removeEventListener("pointerup", onPointerUp);
		};
	}, [sessions.currentSessionId, isWelcome, clearDisclosureAnchor]);

	const handleChatScroll = useCallback(() => {
		const el = scrollRef.current;
		if (!el) return;
		capturePendingQuestionAnchor();
		const distanceFromBottom = distanceFromScrollBottom(el);
		const gestureActive =
			scrollbarDragRef.current || performance.now() - lastUserScrollGestureRef.current < 1200;
		const next = resolveChatScrollUpdate({
			distanceFromBottom,
			shouldStickToBottom: shouldStickToBottomRef.current,
			gestureActive,
		});
		shouldStickToBottomRef.current = next.nextShouldStickToBottom;
		setShowLatestButton(next.showLatestButton);
		if (next.resnapToBottom && !chat.isLoadingHistory) {
			pinBottomWithinDisclosureCeiling(el);
		}
	}, [chat.isLoadingHistory, pinBottomWithinDisclosureCeiling]);
	const pauseAutoScroll = useCallback(() => {
		shouldStickToBottomRef.current = false;
		clearDisclosureAnchor();
		if (stickToBottomFrameRef.current !== null) {
			cancelAnimationFrame(stickToBottomFrameRef.current);
			stickToBottomFrameRef.current = null;
		}
		setShowLatestButton(true);
	}, [clearDisclosureAnchor]);
	const jumpToLatest = useCallback(() => {
		const el = scrollRef.current;
		if (!el) return;
		clearDisclosureAnchor();
		shouldStickToBottomRef.current = true;
		setShowLatestButton(false);
		el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
	}, [clearDisclosureAnchor]);

	const syncComposerClearance = useCallback((height: number) => {
		const scroll = scrollRef.current;
		if (!scroll) return;
		// Reserve the opaque input and banners so the last message stays above them.
		const overlayHeight = `${Math.ceil(height)}px`;
		if (scroll.style.getPropertyValue("--inno-conversation-composer-height") !== overlayHeight) {
			scroll.style.setProperty("--inno-conversation-composer-height", overlayHeight);
			stickToBottomNow();
		}
	}, [stickToBottomNow]);

	const resizeInput = useCallback(() => {
		const el = inputRef.current;
		if (!el) return;
		const previousHeight = el.style.height;
		const previousOverflowY = el.style.overflowY;
		resizeComposerTextarea(el);
		// Switching to a scrollable textarea changes its usable line width by the
		// native scrollbar gutter. Refresh the smart-input layers only when the
		// textarea height or overflow mode actually changed so ordinary single-line
		// typing does not force a layout pass on every keystroke.
		if (el.style.height !== previousHeight || el.style.overflowY !== previousOverflowY) {
			engineRef.current?.syncLayout();
		}
		if (typeof ResizeObserver === "undefined") {
			const content = el.closest<HTMLElement>(".inno-conversation-composer-content");
			if (content) syncComposerClearance(content.getBoundingClientRect().height);
		}
	}, [syncComposerClearance]);

	// Coalesce layout reads/writes while the user types or deletes rapidly.
	// The textarea value and caret stay native and immediate; only the visual
	// height adjustment waits until the next frame.
	const scheduleResizeInput = useCallback(() => {
		if (resizeFrameRef.current !== null) return;
		if (typeof requestAnimationFrame !== "function") {
			resizeInput();
			return;
		}
		resizeFrameRef.current = requestAnimationFrame(() => {
			resizeFrameRef.current = null;
			resizeInput();
		});
	}, [resizeInput]);

	useEffect(() => () => {
		if (resizeFrameRef.current === null) return;
		cancelAnimationFrame(resizeFrameRef.current);
		resizeFrameRef.current = null;
	}, []);

	useEffect(() => {
		const el = inputRef.current;
		if (!el || typeof ResizeObserver === "undefined") return;
		const composerContent = el.closest<HTMLElement>(".inno-conversation-composer-content");
		let width: number | undefined;
		const observer = new ResizeObserver((entries) => {
			for (const entry of entries) {
				if (entry.target === el) {
					// Vertical changes, such as banners opening during a switch,
					// do not affect wrapping. Avoid resetting the textarea then.
					const nextWidth = entry.borderBoxSize?.[0]?.inlineSize ?? entry.contentRect.width;
					if (nextWidth > 0 && nextWidth !== width) {
						width = nextWidth;
						// Coalesce into rAF so resizing the window never triggers a
						// forced synchronous reflow inside the ResizeObserver pass.
						scheduleResizeInput();
					}
				} else if (composerContent) {
					syncComposerClearance(entry.borderBoxSize?.[0]?.blockSize ?? composerContent.getBoundingClientRect().height);
				}
			}
		});
		observer.observe(el, { box: "border-box" });
		if (composerContent) observer.observe(composerContent, { box: "border-box" });
		return () => observer.disconnect();
	}, [isWelcome, scheduleResizeInput, syncComposerClearance]);

	useLayoutEffect(() => {
		resizeInput();
	}, [isWelcome, resizeInput]);

	// Measure the composer and any restored banner BEFORE the initial
	// stick-to-bottom scroll so `.chat-scroll` already has its final
	// padding-bottom on frame 1 and does not shift after first paint.
	useLayoutEffect(() => {
		const content = inputRef.current?.closest<HTMLElement>(".inno-conversation-composer-content");
		if (content) syncComposerClearance(content.getBoundingClientRect().height);
	}, [isWelcome, inlineImages, pasteBlocks, uploads, hasConversationStatus, syncComposerClearance]);

	useLayoutEffect(() => {
		if (chat.isLoadingHistory || !shouldStickToBottomRef.current) return;
		const el = scrollRef.current;
		if (el && distanceFromScrollBottom(el) > 1) el.scrollTop = el.scrollHeight;
	}, [chat.isLoadingHistory, chat.messages.length, sessions.currentSessionId]);

	// Submitting/dismissing a question card swaps QuestionDialog for a shorter
	// AnsweredQuestionCard and removes QuestionHint simultaneously. With
	// overflow-anchor: none on .chat-scroll, compensate scrollTop before paint
	// so the viewport neither loses bottom-pin nor jumps upward.
	useLayoutEffect(() => {
		const currentQuestionId = chat.pendingQuestion?.questionId ?? null;
		if (currentQuestionId) {
			capturePendingQuestionAnchor();
			prevPendingQuestionIdRef.current = currentQuestionId;
			return;
		}
		const anchor = pendingQuestionAnchorRef.current;
		const prevQuestionId = prevPendingQuestionIdRef.current;
		prevPendingQuestionIdRef.current = null;
		pendingQuestionAnchorRef.current = null;
		if (!anchor || prevQuestionId !== anchor.questionId) return;
		const el = scrollRef.current;
		if (!el || chat.isLoadingHistory) return;
		if (shouldStickToBottomRef.current) {
			// Clear recent input/scroll gesture marks so the layout shrink does not
			// trip handleChatScroll into releasing the bottom pin.
			lastUserScrollGestureRef.current = 0;
			el.scrollTop = el.scrollHeight;
			return;
		}
		const content = el.querySelector<HTMLElement>("[data-conversation-content]");
		const nextCard = content?.querySelectorAll<HTMLElement>(".inno-question-card")[anchor.cardIndex];
		if (!nextCard) return;
		const nextTopOffset = nextCard.getBoundingClientRect().top - el.getBoundingClientRect().top;
		const delta = nextTopOffset - anchor.topOffset;
		if (Math.abs(delta) > 0.5) {
			el.scrollTop = Math.max(0, el.scrollTop + delta);
		}
	}, [chat.pendingQuestion, chat.isLoadingHistory, chat.messages.length, capturePendingQuestionAnchor]);

	const isComposingRef = useRef(false);

	const syncSlashDraft = useCallback((next: string, caret?: number) => {
		// draftValue only drives the "/" slash-command palette. Skipping state
		// updates for ordinary prose keeps typing from re-rendering ChatCenter
		// and the conversation tree on every keystroke.
		const nextSlash = slashQueryFromDraft(next) !== null ? next : "";
		setDraftValue((prev) => (prev === nextSlash ? prev : nextSlash));
		const nextInline = nextSlash ? null : detectInlineTrigger(next, caret ?? next.length);
		setInlineTrigger((prev) => {
			if (prev === null && nextInline === null) return prev;
			if (
				prev && nextInline
				&& prev.trigger === nextInline.trigger
				&& prev.query === nextInline.query
				&& prev.start === nextInline.start
				&& prev.end === nextInline.end
			) {
				return prev;
			}
			return nextInline;
		});
		if (nextInline || nextSlash) {
			setAttachMenuOpen(false);
		}
	}, []);

	const handleInput = useCallback(() => {
		const el = inputRef.current;
		if (!el) return;
		draftRef.current = el.value;
		setDraftHasContent(el.value.trim().length > 0);
		// During IME composition (e.g. Chinese/Japanese pinyin), keep draft
		// updates local to the textarea and defer slash-palette parsing + height
		// resize until compositionend so long pinyin runs never trigger React
		// re-renders or drop composition in Safari.
		if (isComposingRef.current) return;
		syncSlashDraft(el.value, el.selectionStart ?? el.value.length);
		scheduleResizeInput();
	}, [scheduleResizeInput, syncSlashDraft]);

	const handleCompositionStart = useCallback(() => {
		isComposingRef.current = true;
	}, []);

	const handleCompositionEnd = useCallback(() => {
		isComposingRef.current = false;
		const el = inputRef.current;
		if (el) {
			draftRef.current = el.value;
			setDraftHasContent(el.value.trim().length > 0);
			syncSlashDraft(el.value, el.selectionStart ?? el.value.length);
		}
		scheduleResizeInput();
	}, [scheduleResizeInput, syncSlashDraft]);

	// ── Smart input engine (便捷输入) ─────────────────────────────────────
	const smartInputState = useStoreSnapshot(settingsStore, () => ({
		smartInput: settingsStore.settings?.smartInput,
	}));
	const smartSettings = smartInputState.smartInput;
	const smartInputEnabled = smartSettings?.enabled === true;

	const showSmartToast = useCallback((message: string, error?: boolean) => {
		pushNotice({
			id: `chat-toast:${error ? "error" : "info"}:${message}`,
			scope: "chat",
			tone: error ? "danger" : "neutral",
			title: message,
			duration: error ? 5000 : 2600,
		});
	}, []);
	const notifyUploadLimitExceeded = useCallback((count: number) => {
		showSmartToast(t("chat.uploadTooLarge", "有 {{count}} 个文件超过 {{limit}} 上限，未添加。", {
			count,
			limit: DEFAULT_UPLOAD_MAX_LABEL,
		}), true);
	}, [showSmartToast, t]);
	const filterUploadFiles = useCallback((files: File[]): File[] => {
		const oversized = getOversizedFiles(files);
		if (oversized.length > 0) notifyUploadLimitExceeded(oversized.length);
		return files.filter((file) => file.size <= DEFAULT_UPLOAD_MAX_BYTES);
	}, [notifyUploadLimitExceeded]);

	const takeAttachment = useCallback((path: string): EngineAttachmentItem | undefined => {
		const item = uploadsRef.current.find((entry) => entry.path === path || entry.fileName === path);
		if (!item) return undefined;
		setUploads((current) => current.filter((entry) => entry !== item));
		return { name: item.fileName, path: item.path, source: item.source, file: item.file };
	}, []);

	const returnAttachment = useCallback((item: EngineAttachmentItem) => {
		setUploads((current) => {
			if (current.some((entry) => entry.path === item.path && entry.source === item.source)) return current;
			return [...current, item.source === "workspace"
				? workspacePendingUpload(item.path)
				: { id: pendingUploadId(), fileName: item.name, path: item.path, source: "local", status: "ready", pct: 0, file: item.file }];
		});
	}, []);

	const handleSmartChange = useCallback(() => {
		const el = inputRef.current;
		if (!el) return;
		draftRef.current = el.value;
		setDraftHasContent(el.value.trim().length > 0);
		if (isComposingRef.current) return;
		syncSlashDraft(el.value);
		scheduleResizeInput();
	}, [scheduleResizeInput, syncSlashDraft]);

	const rectOfChip = (chip: HTMLElement): SmartPanelState["anchor"] => {
		const rect = chip.getBoundingClientRect();
		return { left: rect.left, bottom: rect.bottom };
	};

	const updateSmartPanel = useCallback((next: SmartPanelState | null) => {
		smartPanelRef.current = next;
		setSmartPanel(next);
	}, []);

	const openSmartPanel = useCallback((kind: SmartPanelState["kind"], slot: { id: number }, chip: HTMLElement) => {
		// A delayed chip click/hover callback must not replace an already-open
		// context menu. Menu actions switch panels through updateSmartPanel
		// explicitly, so this guard only blocks stale source-bubble callbacks.
		if (smartPanelRef.current?.kind === "menu" || document.querySelector(".inno-smart-menu")) return;
		// The workspace browser is not mounted on a cold welcome screen, so its
		// first tree request may not have started yet. Opening the fill menu is a
		// valid request for the same data; kick it off here instead of treating the
		// initial null tree as a real empty workspace.
		if (kind === "fill" && workspaceStore.tree === null && !workspaceStore.isLoadingTree) void workspaceStore.loadTree();
		updateSmartPanel({ kind, slotId: slot.id, anchor: rectOfChip(chip) });
	}, [updateSmartPanel]);

	const openSmartAgentPanel = useCallback((anchor: HTMLElement, target: Pick<SmartPanelState, "slotId" | "agentKeyword">) => {
		if (!smartInputEnabled || smartSettings?.allowAgentCommands !== true) return;
		if (smartPanelRef.current?.kind === "menu" || document.querySelector(".inno-smart-menu")) return;
		const rect = anchor.getBoundingClientRect();
		updateSmartPanel({
			kind: "agent",
			anchor: { left: rect.left, bottom: rect.bottom },
			...target,
		});
	}, [smartInputEnabled, smartSettings?.allowAgentCommands, updateSmartPanel]);

	const openSmartAgentPicker = useCallback((keyword: KwRange, anchor: HTMLElement) => {
		openSmartAgentPanel(anchor, { agentKeyword: keyword });
	}, [openSmartAgentPanel]);

	const openSmartAgentBubblePicker = useCallback((slot: { id: number; agentCommand?: string }, anchor: HTMLElement) => {
		if (!slot.agentCommand?.startsWith("skill:")) return;
		openSmartAgentPanel(anchor, { slotId: slot.id });
	}, [openSmartAgentPanel]);

	const openSkillPanel = useCallback((skillName: string) => {
		void skillsStore.selectSkill(skillName);
		// Skills graduated from a right-panel tab to a full workbench page.
		appStore.setPage("skills");
	}, []);

	const cancelSmartHoverTimers = useCallback(() => {
		if (smartHoverTimer.current !== null) {
			window.clearTimeout(smartHoverTimer.current);
			smartHoverTimer.current = null;
		}
		if (smartHoverCloseTimer.current !== null) {
			window.clearTimeout(smartHoverCloseTimer.current);
			smartHoverCloseTimer.current = null;
		}
	}, []);

	const handleChipHover = useCallback((slot: { id: number; files: unknown[] }, chip: HTMLElement, entering: boolean) => {
		cancelSmartHoverTimers();
		if (entering) {
			smartHoverTimer.current = window.setTimeout(() => {
				smartHoverTimer.current = null;
				// A context menu is an explicit interaction. It must win over a
				// hover callback that was already queued before the right-click.
				if (smartPanelRef.current?.kind === "menu" || document.querySelector(".inno-smart-menu")) return;
				// The engine rebuilds hit-layer chips on sync; the captured chip
				// element may be detached by now. Re-query the live chip so the
				// anchor rect is not (0, 0).
				const liveChip = document.querySelector<HTMLElement>(`.inno-smart-chip[data-slot-id="${slot.id}"]`) ?? chip;
				openSmartPanel("status", slot, liveChip);
			}, SMART_HOVER_OPEN_MS);
			return;
		}
		// Left the chip: if the status panel for this slot is open but the
		// pointer did not move onto it, close it shortly (panel parity).
		smartHoverCloseTimer.current = window.setTimeout(() => {
			smartHoverCloseTimer.current = null;
			const currentPanel = smartPanelRef.current;
			// Do not let a chip mouseleave timer dismiss a context menu. Checking
			// the menu state/DOM is more reliable than `:hover` while the portal is
			// being mounted or while the pointer is still over the source chip.
			if (currentPanel?.kind === "menu" || document.querySelector(".inno-smart-menu")) return;
			if (currentPanel?.slotId !== slot.id) return;
			const overPanel = document.querySelector(".inno-smart-panel:hover");
			const overChip = document.querySelector(".inno-smart-chip:hover");
			if (!overPanel && !overChip) updateSmartPanel(null);
		}, 260);
	}, [cancelSmartHoverTimers, openSmartPanel, updateSmartPanel]);

	const highlightWorkspace = useCallback((paths: string[] | null) => {
		window.dispatchEvent(new CustomEvent("inno-smart-highlight", { detail: paths }));
	}, []);
	const openSmartFilePreview = useCallback((path: string, workspaceId = workspaceStore.activeWorkspaceId) => {
		appStore.setRightPanelTab("preview");
		workspaceStore.clearStreamingPreview();
		void workspaceStore.selectFile(path, () => true, workspaceId);
		void onPreviewFile(SMART_FILE_PREVIEW_WIDTH);
	}, [onPreviewFile]);
	const openChatAttachmentPreview = useCallback((file: AttachmentRef) => {
		openSmartFilePreview(file.path);
	}, [openSmartFilePreview]);
	const openDocumentPreview = useCallback((file: OfficeDeliverable) => {
		openSmartFilePreview(file.path, file.workspaceId);
	}, [openSmartFilePreview]);

	const engineRef = useSmartInput({
		enabled: smartInputEnabled,
		remountKey: isWelcome ? "welcome" : "session",
		textareaRef: inputRef,
		mirrorRef,
		hitRef,
		getSettings: () => smartSettings,
		takeAttachment,
		returnAttachment,
		onChange: handleSmartChange,
		onSnapshot: (snapshot) => {
			setSmartHasSlots(snapshot.slotCount > 0);
			if (smartBoundFileCountRef.current !== snapshot.boundFileCount) {
				smartBoundFileCountRef.current = snapshot.boundFileCount;
				setSmartPanelRefresh((value) => value + 1);
			}
		},
		onOpenStatusPanel: (slot, chip) => openSmartPanel("status", slot, chip),
		onOpenFillMenu: (slot, chip) => openSmartPanel("fill", slot, chip),
		onOpenAgentPicker: openSmartAgentPicker,
		onAgentBubbleClick: openSmartAgentBubblePicker,
		onBubbleContextMenu: (event, slot, chip) => {
			// Right-clicking a filled bubble can race with the hover open/close
			// timers. A context menu is an explicit interaction and must not be
			// replaced by the hover status panel or dismissed by its timer.
			cancelSmartHoverTimers();
			const rect = chip.getBoundingClientRect();
			updateSmartPanel({ kind: "menu", slotId: slot.id, anchor: { left: rect.left, bottom: rect.bottom }, x: event.clientX, y: event.clientY });
		},
		onBubbleClose: (slot) => {
			cancelSmartHoverTimers();
			if (smartPanelRef.current?.slotId === slot.id) updateSmartPanel(null);
		},
		onChipHover: handleChipHover,
		onUploadLimitExceeded: notifyUploadLimitExceeded,
		onWorkspaceHighlight: highlightWorkspace,
	});

	// Rule toggles are persisted without remounting the composer. Refresh the
	// mirror immediately so a keyword already present in the draft reflects the
	// new rule state as soon as the save response arrives.
	useEffect(() => {
		engineRef.current?.syncNow();
	}, [smartSettings]);

	const buildSessionInput = useCallback((): CreateSessionInput | { __error: string } => {
		if (wsMode === "temp") return { newWorkspace: { isTemp: true } };
		if (!wsExistingId) return { __error: t("chat.errWsSelect") };
		return { workspaceId: wsExistingId };
	}, [wsMode, wsExistingId, t]);


	const handleSend = useCallback(() => {
		const engine = engineRef.current;
		const outgoing = engine ? engine.buildOutgoing() : null;
		// Smart input active → the visible text already has tokens restored to
		// their plain words; word indices were computed against exactly this text.
		const rawValue = outgoing ? outgoing.visibleText : inputRef.current?.value ?? draftRef.current;
		const input = [rawValue.trim(), ...pasteBlocks.map((block) => block.text.trim())].filter(Boolean).join("\n\n");
		if ((!input && uploads.length === 0 && inlineImages.length === 0) || chat.isSending || isUploading) return;
		clearDisclosureAnchor();
		shouldStickToBottomRef.current = true;
		setShowLatestButton(false);
		const pendingUploads = [...uploads];
		const pendingImages = [...inlineImages];

		const resetComposer = () => {
			draftRef.current = "";
			setDraftValue("");
			setDraftHasContent(false);
			if (inputRef.current) {
				inputRef.current.value = "";
				resizeInput();
			}
			setPasteBlocks([]);
		};

		void (async () => {
			setIsUploading(true);
			try {
				let targetSessionId = sessions.currentSessionId;
				if (isWelcome) {
					const wsInput = buildSessionInput();
					if ("__error" in wsInput) {
						setWsError(wsInput.__error);
						return;
					}
					setWsError("");
					rememberWsChoice(wsMode, wsExistingId);
					// Abort here if session creation failed or was superseded by
					// a concurrent navigation, so the user's draft is preserved.
					targetSessionId = await sessionsStore.createSessionWith(wsInput);
					if (!targetSessionId) return;
				}
				if (!targetSessionId) return;

				const targetWorkspaceId = workspaceStore.activeWorkspaceId ?? uploadWorkspaceId ?? undefined;
				const toUpload = pendingUploads.filter((item) => item.source === "local" && item.status !== "failed" && item.file);
				const enginePending = outgoing?.pendingFiles ?? [];
				if ((toUpload.length > 0 || enginePending.length > 0) && targetWorkspaceId === undefined) throw new Error(t("chat.uploadHint"));

				// Local files upload one-by-one only after send; failures stay in the
				// attachment row as retryable instead of blocking the message.
				// Workspace files are already on the server — no upload.
				const loose: AttachmentRef[] = [];
				const failedNames: string[] = [];
				for (const item of pendingUploads) {
					if (item.source === "workspace") {
						loose.push({ path: item.path, kind: kindFromName(item.path), source: "workspace" });
						continue;
					}
					if (!item.file || item.status === "failed") {
						if (item.status === "failed") failedNames.push(item.fileName);
						continue;
					}
					const key = item.path;
					const patch = (patchItem: Partial<PendingUpload>) => setUploads((current) =>
						current.map((entry) => entry.path === key && entry.source === "local" ? { ...entry, ...patchItem } : entry));
					patch({ status: "uploading", pct: 0 });
					try {
						const dataBase64 = arrayBufferToBase64(await item.file.arrayBuffer());
						const node = await uploadWorkspaceFileWithProgress(
							{ path: item.path, dataBase64 },
							targetWorkspaceId,
							(loaded, total) => patch({ pct: total > 0 ? Math.min(100, (loaded / total) * 100) : 0 }),
						);
						loose.push({ path: node.path, kind: kindFromName(node.path), source: "upload" });
						patch({ status: "ready", pct: 100, path: node.path });
					} catch {
						patch({ status: "failed", pct: 0 });
						failedNames.push(item.fileName);
					}
				}

				// Local files bound to keyword bubbles upload through the same
				// per-file pipeline; successes fold back into their bindings,
				// failures stay retryable and skip this message.
				// Creating a session on the welcome screen can remount the composer
				// (`welcome` → `session`), replacing the engine instance while
				// preserving its adopted slots. Always target the currently mounted
				// engine so upload progress and completion sync to the visible DOM.
				const uploadedForBindings: Array<{ word: string; wordIndex: number; uid: number; path: string }> = [];
				let engineSkipped = 0;
				const currentEngine = () => engineRef.current ?? engine;
				if (currentEngine() && outgoing) {
					for (const pending of outgoing.pendingFiles) {
						const uid = pending.file.uid;
						currentEngine()?.setUploadProgress(uid, 0);
						try {
							const dataBase64 = arrayBufferToBase64(await pending.file.file.arrayBuffer());
							const node = await uploadWorkspaceFileWithProgress(
								{ path: pending.file.path, dataBase64 },
								targetWorkspaceId,
								(loaded, total) => currentEngine()?.setUploadProgress(uid, total > 0 ? Math.min(100, (loaded / total) * 100) : 0),
							);
							currentEngine()?.completeUpload(uid, node.path);
							uploadedForBindings.push({ word: pending.word, wordIndex: pending.wordIndex, uid, path: node.path });
						} catch {
							currentEngine()?.failUpload(uid);
							engineSkipped++;
						}
					}
				}

				if (loose.length > 0 || pendingUploads.some((item) => item.source === "workspace") || uploadedForBindings.length > 0) {
					appStore.setRightPanelTab("preview");
					if (appStore.workspaceMode === "collapsed") appStore.setWorkspaceMode("quarter");
					if (workspaceStore.activeWorkspaceId !== targetWorkspaceId) await workspaceStore.setActiveWorkspace(targetWorkspaceId ?? null);
					else await workspaceStore.loadTree();
				}

				const imagesToSend = pendingImages.length > 0 ? pendingImages.map(({ data, mimeType }) => ({ data, mimeType })) : undefined;
				const activeEngine = currentEngine();
				const bindings = activeEngine && outgoing
					? activeEngine.finalizeBindings(outgoing.readyBindings, uploadedForBindings)
					: [];
				const attachments = bindings.length > 0 || loose.length > 0 ? { bindings, loose } : undefined;
				const hasAttachments = Boolean(
					attachments && (
						attachments.loose.length > 0
						|| attachments.bindings.some((binding) => binding.files.length > 0)
					),
				);
				const messageContent = input || (
					pendingImages.length > 0
						? t("chat.describeImage")
						: hasAttachments
							? t("chat.describeAttachment")
							: ""
				);

				const editTarget = editTargetRef.current;
				if (editTarget && editTarget.sessionId === targetSessionId) {
					if (!chatStore.messages.some((message) => message.entryId === editTarget.entryId && message.role === "user")) {
						throw new Error(t("chat.editTargetMissing"));
					}
					await branchSessionBeforeMessage(editTarget.sessionId, editTarget.entryId);
					if (!chatStore.branchBefore(editTarget.entryId)) throw new Error(t("chat.editTargetMissing"));
					editTargetRef.current = null;
				} else if (editTarget) {
					editTargetRef.current = null;
				}

				resetComposer();
				// Creating a session can remount the composer (welcome → chat), so
				// the engine captured before the async work may no longer own the
				// visible mirror. Clean up the currently mounted engine instead.
				engineRef.current?.postSendCleanup();
				setUploads((current) => current.filter((entry) => entry.status === "failed"));
				setInlineImages([]);
				setWsError("");
				// Include previously failed/in-flight bound files skipped by
				// `buildOutgoing` so they are never silently dropped without notice.
				const skippedTotal = failedNames.length + engineSkipped + (outgoing?.skippedCount ?? 0);
				if (skippedTotal > 0) {
					showSmartToast(t("chat.smartInput.uploadSkippedCount", "有 {{count}} 个文件未上传成功，未随消息发送，已回到附件栏可重试", { count: skippedTotal }), true);
				}
				sessionsStore.showPendingSession(targetSessionId, messageContent);
				void chatStore.send(messageContent, imagesToSend, targetSessionId, attachments);
			} catch (error) {
				setWsError(error instanceof Error ? error.message : t("chat.errCreateSession"));
			} finally {
				setIsUploading(false);
			}
		})();
	}, [
		buildSessionInput,
		chat.isSending,
		inlineImages,
		isUploading,
		isWelcome,
		pasteBlocks,
		resizeInput,
		sessions.currentSessionId,
		showSmartToast,
		t,
		uploadWorkspaceId,
		uploads,
		wsExistingId,
		wsMode,
	]);

	const setComposerText = useCallback((text: string) => {
		draftRef.current = text;
		setDraftValue(text);
		const el = inputRef.current;
		if (el) {
			el.value = text;
			el.focus({ preventScroll: true });
			// Programmatic value assignment fires no input event, and while smart
			// input is enabled the textarea's own text is transparent — without an
			// explicit sync the mirror stays stale and the draft renders invisible
			// until the next click/selection.
			engineRef.current?.syncNow();
			resizeInput();
		}
	}, [engineRef, resizeInput]);

	const handleEditMessage = useCallback((message: ChatMessage) => {
		if (chatStore.isSending || chatStore.pendingQuestion || isUploadingRef.current) return;
		const sessionId = sessions.currentSessionId;
		const entryId = message.entryId;
		if (!sessionId || !entryId) return;
		const content = message.content.trim();
		const attachments = message.attachments;
		const bindingFiles = attachments?.bindings.flatMap((binding) => binding.files) ?? [];
		const hasAttachments = bindingFiles.length > 0 || Boolean(attachments?.loose.length);
		if (!content && !hasAttachments) return;
		const collapsedSkill = skillMessageFromContent(content);
		const command = collapsedSkill
			? { command: `skill:${collapsedSkill.skillName}`, args: collapsedSkill.args }
			: parseAgentCommandMessage(content);
		const editableText = command ? (command.args ? ` ${command.args}` : "") : content;
		const currentDraft = inputRef.current?.value ?? draftRef.current;
		const applyEdit = () => {
			editTargetRef.current = { sessionId, entryId };
			setInlineImages([]);
			setPasteBlocks([]);

			if (command) {
				setComposerText(editableText);
				const engine = engineRef.current;
				const useAgentBubble = Boolean(engine && smartInputEnabled && smartSettings?.allowAgentCommands === true);
				if (!useAgentBubble || !engine || !engine.insertAgentCommandAsBubble(command.command, 0, 0)) {
					setComposerText(`/${command.command}${command.args ? ` ${command.args}` : ""}`);
				}
			} else {
				setComposerText(content);
				const engine = smartInputEnabled ? engineRef.current : null;
				const unplacedBindings = engine?.restoreBindings(attachments?.bindings ?? []) ?? bindingFiles;
				const looseFiles = engine ? [...(attachments?.loose ?? []), ...unplacedBindings] : [...bindingFiles, ...(attachments?.loose ?? [])];
				setUploads(pendingUploadsFromRefs(looseFiles));
			}

			if (command) {
				// Agent command bubbles cannot own files, so keep any unusual mixed
				// command/file message editable by returning every file to the loose row.
				setUploads(pendingUploadsFromRefs([...bindingFiles, ...(attachments?.loose ?? [])]));
			}
			showSmartToast(t("chat.editLoaded"));
		};
		if (currentDraft.trim() && currentDraft.trim() !== editableText.trim()) {
			void promptConfirm({ message: t("chat.replaceDraftConfirm") }).then((confirmed) => {
				if (confirmed) applyEdit();
			});
			return;
		}
		applyEdit();
	}, [sessions.currentSessionId, setComposerText, showSmartToast, smartInputEnabled, smartSettings?.allowAgentCommands, t]);

	const slashQuery = slashQueryFromDraft(draftValue);
	const slashPaletteOpen = slashQuery !== null && slashDismissedFor !== draftValue && !chat.isSending;

	const inlineTriggerKey = inlineTrigger ? `${inlineTrigger.trigger}:${inlineTrigger.start}:${inlineTrigger.query}` : null;
	const inlineMenuOpen = !slashPaletteOpen && inlineTrigger !== null && inlineDismissedKey !== inlineTriggerKey && !chat.isSending;
	const plusMenuOpen = attachMenuOpen && !slashPaletteOpen && !inlineMenuOpen && !chat.isSending;

	// Lazy-load skills catalog once the user opens `+` or `$` so the list has
	// real enabled skills and localized descriptions.
	useEffect(() => {
		if ((plusMenuOpen || (inlineMenuOpen && inlineTrigger?.trigger === "$")) && !skillsState.hasLoaded) {
			void skillsStore.load();
		}
	}, [plusMenuOpen, inlineMenuOpen, inlineTrigger?.trigger, skillsState.hasLoaded]);

	const enabledSkills = useMemo<ComposerSkillItem[]>(() => {
		const lang = i18n.language || "zh-CN";
		if (skillsState.skills.length > 0) {
			return skillsState.skills
				.filter((skill) => skill.enabled)
				.map((skill) => ({
					name: skill.name,
					displayName: getFriendlySkillName(skill.name, lang, skillsState.displayCopies[skill.name]),
					description: getFriendlySkillDescription(skill.name, lang, skillsState.displayCopies[skill.name]) || skill.description,
				}));
		}
		return slashCommands
			.filter((command) => command.source === "skill")
			.map((command) => {
				const slug = command.name.replace(/^skill:/, "");
				return {
					name: slug,
					displayName: getFriendlySkillName(slug, lang, skillsState.displayCopies[slug]),
					description: getFriendlySkillDescription(slug, lang, skillsState.displayCopies[slug]) || command.description || "",
				};
			});
	}, [i18n.language, skillsState.skills, skillsState.displayCopies, slashCommands]);

	const workspaceSessions = useMemo(() => selectWorkspaceSessions({
		sessions: sessions.list,
		workspaces: workspaces.list,
		activeWorkspaceId: activeWorkspaceId ?? null,
		currentSessionId: sessions.currentSessionId,
	}), [sessions.list, workspaces.list, activeWorkspaceId, sessions.currentSessionId]);

	const actionMenuMode = plusMenuOpen
		? "plus"
		: inlineMenuOpen && inlineTrigger
			? (inlineTrigger.trigger === "@" ? "context" : "skill")
			: null;

	const actionMenuEntries = useMemo<ComposerActionEntry[]>(() => {
		if (actionMenuMode === "plus") {
			return buildPlusMenuEntries({
				skills: enabledSkills,
				files: workspaceFiles,
				sessions: workspaceSessions,
			});
		}
		if (actionMenuMode === "context") {
			return buildContextMentionEntries({
				files: workspaceFiles,
				sessions: workspaceSessions,
				query: inlineTrigger?.query ?? "",
			});
		}
		if (actionMenuMode === "skill") {
			return buildSkillMentionEntries({
				skills: enabledSkills,
				query: inlineTrigger?.query ?? "",
			});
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
	}, [setComposerText]);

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
	}, []);

	const handleCloseActionMenu = useCallback(() => {
		if (plusMenuOpen) {
			setAttachMenuOpen(false);
		} else if (inlineMenuOpen && inlineTriggerKey) {
			setInlineDismissedKey(inlineTriggerKey);
		}
	}, [plusMenuOpen, inlineMenuOpen, inlineTriggerKey]);

	const pickWorkspaceFiles = useCallback((paths: string[]) => {
		const uniquePaths = [...new Set(paths.filter(Boolean))];
		if (uniquePaths.length === 0) return;
		setWsError("");
		setUploads((current) => {
			const existing = new Set(current.filter((item) => item.source === "workspace").map((item) => item.path));
			const additions = uniquePaths
				.filter((path) => !existing.has(path))
				.map((path) => workspacePendingUpload(path));
			return additions.length > 0 ? [...current, ...additions] : current;
		});
	}, []);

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
			if (fromInline) {
				applyRangeEdit(fromInline.start, fromInline.end, "");
			} else {
				inputRef.current?.focus({ preventScroll: true });
			}
			pickWorkspaceFiles([entry.file.path]);
			return;
		}

		const el = inputRef.current;
		const current = el?.value ?? draftRef.current;
		const fallbackRange = savedSelectionRef.current ?? { start: current.length, end: current.length };
		const range = fromInline ? { start: fromInline.start, end: fromInline.end } : fallbackRange;

		if (entry.kind === "skill") {
			const commandName = `skill:${entry.skill.name}`;
			if (smartInputEnabled && smartSettings?.allowAgentCommands === true) {
				if (engineRef.current?.insertAgentCommandAsBubble(commandName, range.start, range.end)) return;
			}
			applyRangeEdit(range.start, range.end, `/${commandName} `);
			return;
		}

		if (entry.kind === "session") {
			const refWord = t("chat.actionMenu.sessionReference", { name: entry.session.name });
			if (smartInputEnabled && engineRef.current?.insertSessionAsBubble(entry.session, refWord, range.start, range.end)) {
				return;
			}
			applyRangeEdit(range.start, range.end, `${refWord} `);
		}
	}, [applyRangeEdit, engineRef, inlineMenuOpen, inlineTrigger, pickWorkspaceFiles, smartInputEnabled, smartSettings?.allowAgentCommands, t]);

	const slashAppActions = useMemo(() => {
		const actions: Array<{ action: SlashPaletteAction; name: string; description: string }> = [];
		// On the welcome screen the composer is already a fresh session draft,
		// so "new chat" would be a no-op.
		if (!isWelcome) actions.push({ action: "new-chat", name: "new", description: t("chat.slashPalette.newChatDesc") });
		actions.push({ action: "model", name: "model", description: t("chat.slashPalette.modelDesc") });
		actions.push({ action: "profile", name: "profile", description: t("chat.slashPalette.profileDesc") });
		actions.push({ action: "jobs", name: "jobs", description: t("chat.slashPalette.jobsDesc") });
		actions.push({ action: "skills", name: "skills", description: t("chat.slashPalette.skillsDesc") });
		actions.push({ action: "settings", name: "settings", description: t("chat.slashPalette.settingsDesc") });
		return actions;
	}, [isWelcome, t]);

	const slashEntries = useMemo(() => {
		if (slashQuery === null) return [];
		// Bundled plugins' extension commands (rpiv-todo, pi-web-access, MCP
		// adapter) are TUI overlays gated on ctx.hasUI — they no-op server-side,
		// so only Inno's own webSafe commands are offered alongside skills and
		// prompt templates (both expand into a normal turn).
		const agentCommands = slashCommands.filter((command) => command.source !== "extension" || command.webSafe === true);
		return buildSlashPaletteEntries(slashAppActions, agentCommands, slashQuery);
	}, [slashAppActions, slashCommands, slashQuery]);

	// Restart keyboard navigation from the top whenever the query changes.
	useEffect(() => {
		setSlashActiveIndex(0);
	}, [slashQuery]);

	const handleSlashSelect = useCallback((entry: SlashPaletteEntry) => {
		if (entry.group === "app") {
			setComposerText("");
			switch (entry.action) {
				case "new-chat": {
					const workspaceId = workspaceStore.activeWorkspaceId;
					if (workspaceId) sessionsStore.beginNewSessionIn(workspaceId);
					else sessionsStore.beginNewSession();
					break;
				}
				case "model":
					setModelPickerOpen(true);
					break;
				// Feature panels became full pages in the new IA — navigate instead
				// of opening a right-panel tab.
				case "profile":
					appStore.setPage("learner");
					break;
				case "jobs":
					appStore.setPage("jobs");
					break;
				case "skills":
					appStore.setPage("skills");
					break;
				case "settings":
					appStore.openSettings();
					break;
			}
			return;
		}
		if (smartInputEnabled && smartSettings?.allowAgentCommands === true) {
			// The slash palette owns the command selection. Replace its bare
			// `/query` draft with an atomic Agent bubble and leave a normal space
			// after it for command arguments.
			if (engineRef.current?.insertAgentCommandAsBubble(entry.name)) return;
		}
		// Feature off (or an engine that is not mounted): preserve the existing
		// behavior and stage "/name " so the user can add arguments.
		setComposerText(`/${entry.name} `);
	}, [engineRef, setComposerText, smartInputEnabled, smartSettings?.allowAgentCommands]);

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
		if (event.key === "Enter" && !event.shiftKey) {
			event.preventDefault();
			handleSend();
		}
	}, [handleSend, slashPaletteOpen, slashEntries, slashActiveIndex, draftValue, handleSlashSelect, inlineMenuOpen, inlineTriggerKey, actionMenuEntries, actionMenuActiveIndex, handleActionMenuSelect]);

	const handleStop = useCallback(() => {
		if (chatStore.jobStreaming) {
			chatStore.cancelJobStream();
			return;
		}
		chatStore.cancel();
	}, []);
	const handleReconnect = useCallback(() => void chatStore.reconnect(), []);
	const handleRetry = useCallback(() => {
		clearDisclosureAnchor();
		shouldStickToBottomRef.current = true;
		setShowLatestButton(false);
		void chatStore.retry();
	}, [clearDisclosureAnchor]);

	const addImageFiles = useCallback((files: File[]) => {
		filterUploadFiles(files).forEach((file) => {
			void prepareInlineImage(file).then((prepared) => setInlineImages((prev) => [...prev, prepared]));
		});
	}, [filterUploadFiles]);

	const addLocalFiles = useCallback((files: File[]) => {
		const accepted = filterUploadFiles(files);
		if (accepted.length === 0) return;
		setWsError("");
		setUploads((current) => [...current, ...accepted.map(localPendingUpload)]);
	}, [filterUploadFiles]);

	const showPasteInTextField = useCallback((blockId: number) => {
		const el = inputRef.current;
		const block = pasteBlocks.find((item) => item.id === blockId);
		if (!block || !el) return;
		const start = Math.min(el.selectionStart, el.value.length);
		const end = Math.min(el.selectionEnd, el.value.length);
		el.focus({ preventScroll: true });
		el.setRangeText(block.text, start, end, "end");
		draftRef.current = el.value;
		syncSlashDraft(el.value);
		setDraftHasContent(el.value.trim().length > 0);
		setPasteBlocks((prev) => prev.filter((item) => item.id !== blockId));
		resizeInput();
		// setRangeText is a programmatic edit, so do not wait for the normal
		// typing debounce before refreshing the transparent smart-input mirror.
		engineRef.current?.syncNow();
		// setRangeText can update scrollTop without emitting a native scroll
		// event; keep the smart-input mirror aligned with the textarea viewport.
		el.dispatchEvent(new Event("scroll"));
	}, [pasteBlocks, resizeInput, syncSlashDraft]);

	const handlePaste = useCallback((event: ClipboardEvent<HTMLTextAreaElement>) => {
		// SmartInputEngine handles its private clipboard format before React's
		// delegated paste listener. Do not also create a plain-text paste block.
		if (event.defaultPrevented) return;
		// Files copied from Finder/the desktop arrive through the clipboard as
		// DataTransfer files. Treat them exactly like files dropped onto the
		// composer: stage them in the attachment row above the textarea instead
		// of letting smart input turn a copied path into an inline bubble.
		const clipboardFiles = Array.from(event.clipboardData.files ?? []);
		if (clipboardFiles.length === 0) {
			for (const item of Array.from(event.clipboardData.items)) {
				if (item.kind !== "file") continue;
				const file = item.getAsFile();
				if (file) clipboardFiles.push(file);
			}
		}
		if (clipboardFiles.length > 0) {
			event.preventDefault();
			addLocalFiles(clipboardFiles);
			return;
		}
		const imageItems = Array.from(event.clipboardData.items).filter((item) => item.type.startsWith("image/"));
		if (imageItems.length > 0) {
			event.preventDefault();
			const files = imageItems.map((item) => item.getAsFile()).filter((file): file is File => file !== null);
			addImageFiles(files);
			return;
		}
		const text = event.clipboardData.getData("text/plain");
		if (text && isLargeTextPaste(text)) {
			event.preventDefault();
			const id = pasteBlockIdRef.current++;
			setPasteBlocks((prev) => [...prev, { id, text }]);
		}
	}, [addImageFiles, addLocalFiles]);

	const handleImageFiles = useCallback((event: ChangeEvent<HTMLInputElement>) => {
		const files = Array.from(event.target.files ?? []).filter((file) => file.type.startsWith("image/"));
		if (files.length === 0) return;
		addImageFiles(files);
		event.target.value = "";
	}, [addImageFiles]);
	const removeInlineImage = useCallback((index: number) => {
		setInlineImages((prev) => prev.filter((_, currentIndex) => currentIndex !== index));
	}, []);

	const handleFiles = useCallback((event: ChangeEvent<HTMLInputElement>) => {
		const files = Array.from(event.target.files ?? []);
		if (files.length === 0) return;
		addLocalFiles(files);
		event.target.value = "";
	}, [addLocalFiles]);

	const retryUpload = useCallback((index: number) => {
		setUploads((current) => current.map((item, currentIndex) =>
			currentIndex === index && item.status === "failed" ? { ...item, status: "ready", pct: 0 } : item));
	}, []);

	const removeUpload = useCallback((index: number) => {
		setUploads((current) => current.filter((_, currentIndex) => currentIndex !== index));
	}, []);

	const renderComposer = (placeholder: string) => {
		// ChatUploadChips renders null on an empty list.
		const uploadChips = (
			<ChatUploadChips
				uploads={uploads}
				onRemove={removeUpload}
				onRetry={retryUpload}
				onInsertAsBubble={smartInputEnabled && smartSettings?.allowRightClick !== false
					? (path) => {
						const item = takeAttachment(path);
							if (item) engineRef.current?.insertAttachmentAsBubble(item);
						}
						: undefined}
				rules={smartSettings?.rules}
				workspaceId={activeWorkspaceId ?? uploadWorkspaceId ?? undefined}
				onOpenWorkspaceFile={openSmartFilePreview}
			/>
		);
		return (
			<ChatComposer
			inputRef={inputRef}
			fileInputRef={fileInputRef}
			imageInputRef={imageInputRef}
			placeholder={placeholder}
			defaultValue={draftRef.current}
			inlineImages={inlineImages}
			pasteBlocks={pasteBlocks}
			uploadChips={uploadChips}
				modelState={modelState}
				modelOptions={modelOptions}
				currentModel={currentModel}
				conversationMode={!isWelcome}
				contextUsageControl={!isWelcome && sessions.currentSessionId ? <ContextUsage
					key={`${sessions.currentSessionId}:${currentModel?.provider}:${currentModel?.id}`}
					sessionId={sessions.currentSessionId}
					modelKey={`${currentModel?.provider ?? ""}:${currentModel?.id ?? ""}`}
					activating={sessions.openingSessionId === sessions.currentSessionId}
					streaming={chat.isSending || chat.jobStreaming}
					revision={`${chat.messages.length}:${chat.isLoadingHistory}:${sessions.contextUsageRevision}`}
				/> : null}
				permissionControl={<PermissionModeControl variant={isWelcome ? "pill" : "inline"} />}
			workspaceControl={isWelcome ? workspaceContext : undefined}
			modelPickerOpen={modelPickerOpen}
			attachMenuOpen={attachMenuOpen}
			workspaceFiles={workspaceFiles}
			smartInputEnabled={smartInputEnabled}
			mirrorRef={mirrorRef}
			hitRef={hitRef}
			chatIsSending={chat.isSending}
			jobStreaming={chat.jobStreaming}
			canReconnect={chat.canReconnect}
			isUploading={isUploading}
			hasSendableContent={hasSendableContent}
			hasPendingQuestion={Boolean(chat.pendingQuestion)}
			onInput={handleInput}
			onCompositionStart={handleCompositionStart}
			onCompositionEnd={handleCompositionEnd}
			onKeyDown={handleKeyDown}
			onPaste={handlePaste}
			onFiles={handleFiles}
			onImageFiles={handleImageFiles}
			onRemoveInlineImage={removeInlineImage}
			onShowPasteInTextField={showPasteInTextField}
			onRemovePasteBlock={(blockId) => setPasteBlocks((prev) => prev.filter((block) => block.id !== blockId))}
			onToggleModelPicker={toggleModelPicker}
			onCloseModelPicker={closeModelPicker}
			onModelSelect={handleModelSelect}
			onThinkingLevelChange={handleThinkingLevelChange}
			onOpenModelSettings={openModelSettings}
			onToggleAttachMenu={handleToggleAttachMenu}
			onCloseAttachMenu={() => setAttachMenuOpen(false)}
			attachTriggerRef={attachTriggerRef}
			onPickWorkspaceFiles={pickWorkspaceFiles}
			onDropFiles={addLocalFiles}
			onSend={handleSend}
			onStop={handleStop}
			onReconnect={handleReconnect}
			slashPalette={slashPaletteOpen ? (
				<SlashCommandPalette
					entries={slashEntries}
					activeIndex={slashActiveIndex}
					query={slashQuery ?? ""}
					side={isWelcome ? "bottom" : "top"}
					onSelect={handleSlashSelect}
					onActiveChange={setSlashActiveIndex}
				/>
			) : undefined}
			actionMenu={actionMenuMode ? (
				<ComposerActionMenu
					mode={actionMenuMode}
					entries={actionMenuEntries}
					activeIndex={actionMenuActiveIndex}
					query={inlineTrigger?.query ?? ""}
					side={isWelcome ? "bottom" : "top"}
					triggerRef={attachTriggerRef}
					onSelect={handleActionMenuSelect}
					onActiveChange={setActionMenuActiveIndex}
					onClose={handleCloseActionMenu}
				/>
			) : undefined}
			/>
		);
	};

	const selectedWorkspaceId = isWelcome ? (wsMode === "existing" ? wsExistingId : null) : activeWorkspaceId;
	const selectedKind: "workspace" | "temp" | "new" = isWelcome ? (wsMode === "existing" ? "workspace" : wsMode) : "workspace";
	const workspaceContext = (
		<WorkspaceSwitcher
			workspaces={workspaces.list}
			selectedWorkspaceId={selectedWorkspaceId}
			selectedKind={selectedKind}
			onCreate={() => setConfigurationWorkspace("new")}
			onEdit={setConfigurationWorkspace}
			busy={isSwitchingWorkspace}
			disabled={isUploading || Boolean(chat.pendingQuestion) || Boolean(chat.pendingPermission)}
			onChange={handleWorkspaceChange}
			onImport={handleWorkspaceImport}
		/>
	);

	const questionHint = useMemo(
		() => chat.pendingQuestion ? <QuestionHint scrollRef={scrollRef} pendingQuestionId={chat.pendingQuestion.questionId} /> : null,
		[chat.pendingQuestion],
	);
	const busyBlocker = useMemo(
		() => sessions.busyBlocker ? <BusyBlocker busyBlocker={sessions.busyBlocker} /> : null,
		[sessions.busyBlocker],
	);
	const queuePanel = useMemo(() => (
		<QueuePanel
			isWelcome={isWelcome}
			queueBlocker={chat.queueBlocker}
			blockerResolved={chat.blockerResolved}
			chatQueue={chat.chatQueue}
			currentSessionId={sessions.currentSessionId}
			sessions={sessions.list}
		/>
	), [isWelcome, chat.queueBlocker, chat.blockerResolved, chat.chatQueue, sessions.currentSessionId, sessions.list]);

	// Conversation header (InnoSpark anatomy): session topic + workspace switcher +
	// right-panel toggle. The panel flip mirrors the workspace panel's own
	// open/close controls.
	const currentSessionMeta = sessions.list.find((session) => session.id === sessions.currentSessionId);
	const headerWorkspaceId = activeWorkspaceId ?? tempWorkspaceId ?? null;
	const headerWorkspace = workspaces.list.find((workspace) => workspace.id === headerWorkspaceId);
	const headerWorkspaceBusy = isSwitchingWorkspace || Boolean(workspaceSwitchPreview);
	const headerWorkspaceDisabled = chat.isSending || chat.jobStreaming || isUploading || Boolean(chat.pendingQuestion) || Boolean(chat.pendingPermission) || Boolean(sessions.busyBlocker);
	const headerWorkspaceKind = headerWorkspace?.isTemp ? "temp" : "workspace";
	const headerWorkspaceControl = useMemo(() => sessions.currentSessionId ? (
		<WorkspaceSwitcher
			workspaces={workspaces.list}
			selectedWorkspaceId={headerWorkspaceId}
			selectedKind={headerWorkspaceKind}
			busy={headerWorkspaceBusy}
			disabled={headerWorkspaceDisabled}
			conversationMode
			onChange={handleWorkspaceChange}
		/>
	) : null, [sessions.currentSessionId, workspaces.list, headerWorkspaceId, headerWorkspaceKind, headerWorkspaceBusy, headerWorkspaceDisabled, handleWorkspaceChange]);
	const workspaceSwitchModal = !isWelcome && (workspaceSwitchPhase === "loading" || workspaceSwitchPreview) ? (
		<WorkspaceSwitchConfirm
			preview={workspaceSwitchPreview}
			loading={workspaceSwitchPhase === "loading"}
			fileActions={workspaceSwitchFileActions}
			result={workspaceSwitchResult}
			executing={workspaceSwitchPhase === "executing"}
			error={wsError || undefined}
			onFileActionChange={setWorkspaceSwitchFileAction}
			onConfirm={() => void handleWorkspaceSwitchConfirm()}
			onCancel={closeWorkspaceSwitch}
		/>
	) : null;
	const btwControl = useMemo(() => !isWelcome && sessions.currentSessionId ? (
		<div className="flex items-center gap-2">
			<Tooltip label={t("btw.title")} side="bottom">
				<button
					type="button"
					data-inno-btw-trigger=""
					className={`inno-conversation-btw-control flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[var(--inno-text-subtle)] transition-colors hover:bg-[var(--inno-surface-muted)] hover:text-[var(--inno-text)] disabled:opacity-50 ${btwPanelOpen ? "bg-[var(--inno-accent-soft)] text-[var(--inno-accent)]" : ""}`}
					aria-label={t("btw.title")}
					aria-expanded={btwPanelOpen}
					onClick={() => {
						const sid = sessions.currentSessionId;
						if (!sid) return;
						if (appStore.workspaceMode === "collapsed") {
							void btwStore.openFloating(sid);
						} else {
							void btwStore.openInWorkspace(sid).then(() => {
								workspaceStore.setActiveSurface("btw");
							});
						}
					}}
				>
					<MessageCircleQuestion size={16} />
				</button>
			</Tooltip>
			{terminalControl}
		</div>
	) : undefined, [isWelcome, sessions.currentSessionId, btwPanelOpen, terminalControl, t]);
	const smartOverlayNode = smartInputEnabled ? (
		<SmartInputOverlay
			engine={engineRef.current}
			panel={smartPanel}
			onClose={() => updateSmartPanel(null)}
			onOpenPanel={updateSmartPanel}
			agentCommands={slashCommands}
			onSelectAgentCommand={(command) => {
				const current = smartPanelRef.current;
				if (current?.kind !== "agent") return;
				if (current.slotId !== undefined) {
					engineRef.current?.replaceAgentBubbleCommand(current.slotId, command);
					return;
				}
				if (current.agentKeyword) engineRef.current?.convertAgentKeywordToBubble(current.agentKeyword, command);
			}}
			onOpenSkillPanel={openSkillPanel}
			workspaceFiles={workspaceFiles}
			workspaceFilesLoading={workspaceTreeLoading || (workspaceTree === null && !workspaceTreeError)}
			attachments={uploads}
			takeAttachment={takeAttachment}
			onWorkspaceHighlight={highlightWorkspace}
			refreshKey={smartPanelRefresh}
			preferredSide={isWelcome ? "bottom" : "top"}
			onOpenFilePreview={openSmartFilePreview}
		/>
	) : null;

	const btwPanelNode = useMemo(() => <BtwPanel />, []);

	if (isWelcome) {
		return (
			<>
			{smartOverlayNode}
			<ChatWelcome
				topOverlay={queuePanel}
				questionHint={questionHint}
				busyBlocker={busyBlocker}
				composer={renderComposer(t("chat.welcomePlaceholder"))}
				wsError={wsError}
				shortcuts={<HomeShortcuts workspaces={workspaces.list} workspacesLoading={!workspaces.hasLoaded} selectedId={selectedWorkspaceId}
					disabled={isUploading || Boolean(chat.pendingQuestion) || Boolean(chat.pendingPermission)}
					onSelect={(workspaceId) => {
						void handleWorkspaceChange({ kind: "workspace", workspaceId });
						inputRef.current?.focus();
					}}
					onOpenSession={(sessionId) => {
						void sessionsStore.openSession(sessionId);
					}}
					onCreate={() => setConfigurationWorkspace("new")}
					onEdit={setConfigurationWorkspace} />}
			/>
			{configurationWorkspace ? <WorkspaceConfigurationDialog
				workspace={configurationWorkspace === "new" ? undefined : configurationWorkspace}
				workspaces={workspaces.list}
				onClose={() => setConfigurationWorkspace(null)}
				onSaved={(workspace, pin) => {
					if (pin) homeShortcutsStore.add(`workspace:${workspace.id}`);
					if (configurationWorkspace === "new") {
						void handleWorkspaceChange({ kind: "workspace", workspaceId: workspace.id });
						rememberWsChoice("existing", workspace.id);
					}
					setConfigurationWorkspace(null);
				}}
			/> : null}
			</>
		);
	}

	return (
		<>
		{smartOverlayNode}
		{workspaceSwitchModal}
		<ChatConversation
			chat={chat}
			sessionId={sessions.currentSessionId}
			searchTarget={searchTarget?.sessionId === sessions.currentSessionId ? searchTarget : null}
			onSearchTargetHandled={onSearchTargetHandled}
			queuePanel={queuePanel}
			// Job-run conversations carry the full job prompt as the user turn —
			// collapse it to its first line so it doesn't drown the conversation.
			collapseUserMessages={currentSessionMeta?.origin === "scheduler"}
			scrollRef={scrollRef}
			onScroll={handleChatScroll}
			onPauseAutoScroll={pauseAutoScroll}
			showLatestButton={showLatestButton}
			onJumpToLatest={jumpToLatest}
			questionHint={questionHint}
			busyBlocker={busyBlocker}
			composer={renderComposer(t("chat.composerPlaceholder"))}
			btwControl={btwControl}
			btwPanel={btwPanelNode}
			onOpenAttachment={openChatAttachmentPreview}
			onOpenDocument={openDocumentPreview}
			onOpenSkill={openSkillPanel}
			onEditMessage={handleEditMessage}
			canRetry={Boolean(chat.lastUserPrompt) && !chat.isSending && !chat.pendingQuestion && !chat.pendingPermission && !isUploading}
			onRetry={handleRetry}
			wsError={wsError}
			sessionTitle={currentSessionMeta?.name}
			sessionHasTopic={currentSessionMeta?.hasTopic === true}
			sessionOpening={sessions.openingSessionId === sessions.currentSessionId}
			workspaceControl={headerWorkspaceControl}
			desktopHeaderHost={desktopHeaderHost}
			workspaceCollapsed={appLayout.workspaceMode === "collapsed"}
			sidebarCollapsed={appLayout.sidebarCollapsed}
		/>
		</>
	);
}
