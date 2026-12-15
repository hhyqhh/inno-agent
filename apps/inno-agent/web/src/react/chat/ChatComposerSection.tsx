import {
	forwardRef,
	useCallback,
	useEffect,
	useImperativeHandle,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	type ChangeEvent,
	type ClipboardEvent,
	type KeyboardEvent,
	type MutableRefObject,
	type ReactNode,
	type SetStateAction,
} from "react";
import { useTranslation } from "react-i18next";
import { fetchSlashCommands, type SlashCommandItem } from "../../api/commands.js";
import { branchSessionBeforeMessage, type CreateSessionInput, type SessionMeta } from "../../api/sessions.js";
import { uploadWorkspaceFileWithProgress } from "../../api/workspace.js";
import type { WorkspaceMeta } from "../../api/workspaces.js";
import { getFriendlySkillDescription, getFriendlySkillName } from "../../i18n/skill-descriptions.js";
import { appStore } from "../../stores/app-store.js";
import { chatStore } from "../../stores/chat-store.js";
import { sessionsStore } from "../../stores/sessions-store.js";
import { settingsStore } from "../../stores/settings-store.js";
import { skillsStore } from "../../stores/skills-store.js";
import { workspaceStore } from "../../stores/workspace-store.js";
import type { AttachmentRef, ChatAttachments, ChatMessage } from "../../types/chat.js";
import type { InnoModelInfo, InnoThinkingLevel } from "../../types/settings.js";
import { DEFAULT_UPLOAD_MAX_BYTES, DEFAULT_UPLOAD_MAX_LABEL, getOversizedFiles } from "../../utils/upload-limits.js";
import { hasAnyAttachments, normalizeUserMessageContent } from "../../utils/user-message-segments.js";
import { isLiveLayoutResizing, useStoreSnapshot } from "../hooks.js";
import { promptConfirm, pushNotice } from "../ui/index.js";
import { ChatComposer } from "./ChatComposer.js";
import { FollowUpQueueBar } from "./FollowUpQueueBar.js";
import { ChatUploadChips } from "./ChatUploadChips.js";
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
} from "./composer-action-menu-utils.js";
import { ComposerActionMenu } from "./ComposerActionMenu.js";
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
} from "./composer-utils.js";
import { ContextUsage } from "./ContextUsage.js";
import { PermissionModeControl } from "./PermissionModeControl.js";
import {
	buildSlashPaletteEntries,
	slashQueryFromDraft,
	type SlashPaletteAction,
	type SlashPaletteEntry,
} from "./slash-palette-utils.js";
import { SlashCommandPalette } from "./SlashCommandPalette.js";
import type { EngineAttachmentItem, SmartInputEngine } from "./smart-input/engine.js";
import { kindFromName } from "./smart-input/kinds.js";
import type { KwRange } from "./smart-input/rules.js";
import { SmartInputOverlay, type SmartPanelState } from "./smart-input/SmartInputOverlay.js";
import { useSmartInput } from "./smart-input/useSmartInput.js";
import { rememberWsChoice, type WsMode } from "./useChatWorkspace.js";

const SMART_HOVER_OPEN_MS = 250;

function pendingUploadsFromRefs(refs: AttachmentRef[]): PendingUpload[] {
	const seen = new Set<string>();
	return refs.flatMap((file) => {
		if (!file.path || seen.has(file.path)) return [];
		seen.add(file.path);
		return [workspacePendingUpload(file.path)];
	});
}

export interface ComposerRuntime {
	draftRef: MutableRefObject<string>;
	editTargetRef: MutableRefObject<{ sessionId: string; entryId: string } | null>;
	pasteBlockIdRef: MutableRefObject<number>;
	stashedSlotsRef: MutableRefObject<SmartInputEngine["slots"]>;
	uploads: PendingUpload[];
	inlineImages: PreparedInlineImage[];
	pasteBlocks: PendingPasteBlock[];
	isUploading: boolean;
	slashCommands: SlashCommandItem[] | null;
	draftResetEpoch: number;
	engine: SmartInputEngine | null;
	listeners: Set<() => void>;
}

/**
 * Creates a ref-backed composer state bag owned by ChatCenter so drafts,
 * staged uploads, SmartInput slots, and in-flight welcome→session sends survive
 * the welcome/conversation layout swap without lifting high-frequency state
 * into ChatCenter.
 */
export function createComposerRuntime(): ComposerRuntime {
	return {
		draftRef: { current: "" },
		editTargetRef: { current: null },
		pasteBlockIdRef: { current: 0 },
		stashedSlotsRef: { current: [] },
		uploads: [],
		inlineImages: [],
		pasteBlocks: [],
		isUploading: false,
		slashCommands: null,
		draftResetEpoch: 0,
		engine: null,
		listeners: new Set(),
	};
}

function notifyRuntime(runtime: ComposerRuntime): void {
	for (const listener of runtime.listeners) listener();
}

export interface ChatComposerSectionHandle {
	focusInput: () => void;
	loadMessageForEdit: (message: ChatMessage) => void;
	clearEditTarget: () => void;
}

export interface ChatComposerSectionProps {
	runtime: ComposerRuntime;
	placeholder: string;
	isWelcome: boolean;
	currentSessionId: string | null;
	openingSessionId: string | null;
	contextUsageRevision: number;
	sessionsList: SessionMeta[];
	workspacesList: WorkspaceMeta[];
	wsMode: WsMode;
	wsExistingId: string;
	uploadWorkspaceId: string | undefined | null;
	activeWorkspaceId: string | null;
	hasConversationStatus: boolean;
	chatIsSending: boolean;
	chatIsLoadingHistory: boolean;
	chatMessageCount: number;
	jobStreaming: boolean;
	canReconnect: boolean;
	hasPendingQuestion: boolean;
	workspaceControl?: ReactNode;
	layoutShiftKey: number;
	buildSessionInput: () => CreateSessionInput | { __error: string };
	onWsError: (error: string) => void;
	onUploadingChange: (uploading: boolean) => void;
	onPinBottomForSend: () => void;
	onSyncComposerClearance: (height: number) => void;
	onOpenFilePreview: (path: string, workspaceId?: string | null) => void;
	onOpenSkillPanel: (skillName: string) => void;
}

/**
 * Stateful composer container that owns draft text, file/image staging,
 * paste blocks, slash palette, inline `@`/`$` triggers, SmartInput engine,
 * model picker, and message submission so typing and menu interactions stay
 * isolated from ChatCenter and ChatConversation re-renders.
 */
export const ChatComposerSection = forwardRef<ChatComposerSectionHandle, ChatComposerSectionProps>(
	function ChatComposerSection(props, ref) {
		const {
			runtime,
			placeholder,
			isWelcome,
			currentSessionId,
			openingSessionId,
			contextUsageRevision,
			sessionsList,
			workspacesList,
			wsMode,
			wsExistingId,
			uploadWorkspaceId,
			activeWorkspaceId,
			hasConversationStatus,
			chatIsSending,
			chatIsLoadingHistory,
			chatMessageCount,
			jobStreaming,
			canReconnect,
			hasPendingQuestion,
			workspaceControl,
			layoutShiftKey,
			buildSessionInput,
			onWsError,
			onUploadingChange,
			onPinBottomForSend,
			onSyncComposerClearance,
			onOpenFilePreview,
			onOpenSkillPanel,
		} = props;

		const { t, i18n } = useTranslation();
		const inputRef = useRef<HTMLTextAreaElement | null>(null);
		const attachTriggerRef = useRef<HTMLButtonElement | null>(null);
		const savedSelectionRef = useRef<{ start: number; end: number } | null>(null);
		const resizeFrameRef = useRef<number | null>(null);
		const resizeDeferTimerRef = useRef<number | null>(null);
		const draftRef = runtime.draftRef;
		const editTargetRef = runtime.editTargetRef;
		const [draftValue, setDraftValue] = useState(draftRef.current);
		const fileInputRef = useRef<HTMLInputElement | null>(null);
		const imageInputRef = useRef<HTMLInputElement | null>(null);
		const pasteBlockIdRef = runtime.pasteBlockIdRef;
		const [uploads, setUploadsState] = useState<PendingUpload[]>(() => runtime.uploads);
		const [isUploading, setIsUploadingState] = useState<boolean>(() => runtime.isUploading);
		const isUploadingRef = useRef(runtime.isUploading);
		isUploadingRef.current = isUploading;
		const [attachMenuOpen, setAttachMenuOpen] = useState(false);
		const [smartHasSlots, setSmartHasSlots] = useState(() => runtime.stashedSlotsRef.current.length > 0);
		const [smartPanel, setSmartPanel] = useState<SmartPanelState | null>(null);
		const smartPanelRef = useRef<SmartPanelState | null>(null);
		const [smartPanelRefresh, setSmartPanelRefresh] = useState(0);
		const smartBoundFileCountRef = useRef(0);
		const smartHoverTimer = useRef<number | null>(null);
		const smartHoverCloseTimer = useRef<number | null>(null);
		const mirrorRef = useRef<HTMLDivElement | null>(null);
		const hitRef = useRef<HTMLDivElement | null>(null);
		const uploadsRef = useRef<PendingUpload[]>(runtime.uploads);
		uploadsRef.current = uploads;
		smartPanelRef.current = smartPanel;
		const [inlineImages, setInlineImagesState] = useState<PreparedInlineImage[]>(() => runtime.inlineImages);
		const [draftHasContent, setDraftHasContent] = useState(() => Boolean(draftRef.current.trim()));
		const [modelPickerOpen, setModelPickerOpen] = useState(false);
		const [pasteBlocks, setPasteBlocksState] = useState<PendingPasteBlock[]>(() => runtime.pasteBlocks);
		const [slashCommands, setSlashCommands] = useState<SlashCommandItem[]>(() => runtime.slashCommands ?? []);
		const [slashActiveIndex, setSlashActiveIndex] = useState(0);
		const [slashDismissedFor, setSlashDismissedFor] = useState<string | null>(null);
		const [inlineTrigger, setInlineTrigger] = useState<InlineComposerTrigger | null>(null);
		const [inlineDismissedKey, setInlineDismissedKey] = useState<string | null>(null);
		const [actionMenuActiveIndex, setActionMenuActiveIndex] = useState(0);
		const isComposingRef = useRef(false);
		const seenDraftResetEpochRef = useRef(runtime.draftResetEpoch);

		const setUploads = useCallback((action: SetStateAction<PendingUpload[]>) => {
			runtime.uploads = typeof action === "function" ? action(runtime.uploads) : action;
			notifyRuntime(runtime);
		}, [runtime]);
		const setInlineImages = useCallback((action: SetStateAction<PreparedInlineImage[]>) => {
			runtime.inlineImages = typeof action === "function" ? action(runtime.inlineImages) : action;
			notifyRuntime(runtime);
		}, [runtime]);
		const setPasteBlocks = useCallback((action: SetStateAction<PendingPasteBlock[]>) => {
			runtime.pasteBlocks = typeof action === "function" ? action(runtime.pasteBlocks) : action;
			notifyRuntime(runtime);
		}, [runtime]);
		const setIsUploading = useCallback((action: SetStateAction<boolean>) => {
			runtime.isUploading = typeof action === "function" ? action(runtime.isUploading) : action;
			notifyRuntime(runtime);
		}, [runtime]);

		useEffect(() => {
			onUploadingChange(isUploading);
		}, [isUploading, onUploadingChange]);

		useEffect(() => {
			setSmartPanelRefresh((value) => value + 1);
		}, [layoutShiftKey]);

		useEffect(() => {
			if (runtime.slashCommands) return;
			let cancelled = false;
			fetchSlashCommands()
				.then((items) => {
					runtime.slashCommands = items;
					if (!cancelled) setSlashCommands(items);
				})
				.catch(() => { /* palette stays limited to app actions */ });
			return () => { cancelled = true; };
		}, [runtime]);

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

		const smartInputState = useStoreSnapshot(settingsStore, () => ({
			smartInput: settingsStore.settings?.smartInput,
		}));
		const smartSettings = smartInputState.smartInput;
		const smartInputEnabled = smartSettings?.enabled === true;

		const skillsState = useStoreSnapshot(skillsStore, () => ({
			skills: skillsStore.skills,
			displayCopies: skillsStore.displayCopies,
			hasLoaded: skillsStore.hasLoaded,
		}));
		const workspaceTree = useStoreSnapshot(workspaceStore, () => workspaceStore.tree);
		const workspaceTreeLoading = useStoreSnapshot(workspaceStore, () => workspaceStore.isLoadingTree);
		const workspaceTreeError = useStoreSnapshot(workspaceStore, () => workspaceStore.error);
		const workspaceFiles = useMemo(() => workspaceTree ? flattenWorkspaceFiles(workspaceTree) : [], [workspaceTree]);

		const closeModelPicker = useCallback(() => setModelPickerOpen(false), []);
		const toggleModelPicker = useCallback(() => setModelPickerOpen((open) => !open), []);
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

		const hasSendableContent = Boolean(
			draftHasContent
				|| pasteBlocks.some((block) => block.text.trim())
				|| uploads.some((upload) => upload.status !== "failed")
				|| inlineImages.length > 0
				|| smartHasSlots,
		);

		const resizeInput = useCallback(() => {
			const el = inputRef.current;
			if (!el) return;
			const previousHeight = el.style.height;
			const previousOverflowY = el.style.overflowY;
			resizeComposerTextarea(el);
			if (el.style.height !== previousHeight || el.style.overflowY !== previousOverflowY) {
				engineRef.current?.syncLayout();
			}
			if (typeof ResizeObserver === "undefined") {
				const content = el.closest<HTMLElement>(".inno-conversation-composer-content");
				if (content) onSyncComposerClearance(content.getBoundingClientRect().height);
			}
		}, [onSyncComposerClearance]);

		const scheduleResizeInput = useCallback(() => {
			const el = inputRef.current;
			if (!el) return;
			// Defer non-empty draft re-measurements while a window or splitter drag
			// is active so auto-sizing does not thrash layout on every drag frame.
			if (el.value !== "" && isLiveLayoutResizing()) {
				if (resizeFrameRef.current !== null) {
					cancelAnimationFrame(resizeFrameRef.current);
					resizeFrameRef.current = null;
				}
				if (resizeDeferTimerRef.current !== null) clearTimeout(resizeDeferTimerRef.current);
				resizeDeferTimerRef.current = window.setTimeout(() => {
					resizeDeferTimerRef.current = null;
					resizeInput();
				}, 120);
				return;
			}
			if (resizeDeferTimerRef.current !== null) {
				clearTimeout(resizeDeferTimerRef.current);
				resizeDeferTimerRef.current = null;
			}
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
			if (resizeFrameRef.current !== null) {
				cancelAnimationFrame(resizeFrameRef.current);
				resizeFrameRef.current = null;
			}
			if (resizeDeferTimerRef.current !== null) {
				clearTimeout(resizeDeferTimerRef.current);
				resizeDeferTimerRef.current = null;
			}
		}, []);

		useEffect(() => {
			const el = inputRef.current;
			if (!el || typeof ResizeObserver === "undefined") return;
			const composerContent = el.closest<HTMLElement>(".inno-conversation-composer-content");
			let width: number | undefined;
			const observer = new ResizeObserver((entries) => {
				for (const entry of entries) {
					if (entry.target === el) {
						const nextWidth = entry.borderBoxSize?.[0]?.inlineSize ?? entry.contentRect.width;
						if (nextWidth > 0 && nextWidth !== width) {
							width = nextWidth;
							scheduleResizeInput();
						}
					} else if (composerContent) {
						onSyncComposerClearance(entry.borderBoxSize?.[0]?.blockSize ?? composerContent.getBoundingClientRect().height);
					}
				}
			});
			observer.observe(el, { box: "border-box" });
			if (composerContent) observer.observe(composerContent, { box: "border-box" });
			return () => observer.disconnect();
		}, [isWelcome, scheduleResizeInput, onSyncComposerClearance]);

		useLayoutEffect(() => {
			resizeInput();
		}, [isWelcome, resizeInput]);

		useLayoutEffect(() => {
			const content = inputRef.current?.closest<HTMLElement>(".inno-conversation-composer-content");
			if (content) onSyncComposerClearance(content.getBoundingClientRect().height);
		}, [isWelcome, inlineImages, pasteBlocks, uploads, hasConversationStatus, onSyncComposerClearance]);

		const syncSlashDraft = useCallback((next: string, caret?: number) => {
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
			if (nextInline || nextSlash) setAttachMenuOpen(false);
		}, []);

		const handleInput = useCallback(() => {
			const el = inputRef.current;
			if (!el) return;
			draftRef.current = el.value;
			setDraftHasContent(el.value.trim().length > 0);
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
			if (smartPanelRef.current?.kind === "menu" || document.querySelector(".inno-smart-menu")) return;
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
					if (smartPanelRef.current?.kind === "menu" || document.querySelector(".inno-smart-menu")) return;
					const liveChip = document.querySelector<HTMLElement>(`.inno-smart-chip[data-slot-id="${slot.id}"]`) ?? chip;
					openSmartPanel("status", slot, liveChip);
				}, SMART_HOVER_OPEN_MS);
				return;
			}
			smartHoverCloseTimer.current = window.setTimeout(() => {
				smartHoverCloseTimer.current = null;
				const currentPanel = smartPanelRef.current;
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

		const engineRef = useSmartInput({
			enabled: smartInputEnabled,
			remountKey: isWelcome ? "welcome" : "session",
			stashedSlotsRef: runtime.stashedSlotsRef,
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

		useEffect(() => {
			const syncFromRuntime = () => {
				setUploadsState(runtime.uploads);
				setInlineImagesState(runtime.inlineImages);
				setPasteBlocksState(runtime.pasteBlocks);
				setIsUploadingState(runtime.isUploading);
				if (seenDraftResetEpochRef.current !== runtime.draftResetEpoch) {
					seenDraftResetEpochRef.current = runtime.draftResetEpoch;
					setDraftValue(runtime.draftRef.current);
					setDraftHasContent(Boolean(runtime.draftRef.current.trim()));
					if (inputRef.current) {
						inputRef.current.value = runtime.draftRef.current;
						resizeInput();
					}
				}
			};
			runtime.listeners.add(syncFromRuntime);
			syncFromRuntime();
			return () => {
				runtime.listeners.delete(syncFromRuntime);
			};
		}, [runtime, resizeInput]);

		useEffect(() => {
			const current = engineRef.current;
			runtime.engine = current;
			return () => {
				if (runtime.engine === current) runtime.engine = null;
			};
		}, [runtime, engineRef, smartInputEnabled, isWelcome]);

		useEffect(() => {
			engineRef.current?.syncNow();
		}, [smartSettings]);

		const followUpItems = useStoreSnapshot(chatStore, () => chatStore.getFollowUps(currentSessionId));
		const followUpPaused = useStoreSnapshot(chatStore, () => chatStore.isFollowUpPaused(currentSessionId));

		const clearComposerInput = useCallback(() => {
			runtime.draftRef.current = "";
			runtime.pasteBlocks = [];
			runtime.draftResetEpoch += 1;
			notifyRuntime(runtime);
			if (inputRef.current) inputRef.current.value = "";
			// Sync and clear SmartInput mirror/slots so residual mirror text never
			// overlaps the empty textarea placeholder.
			engineRef.current?.postSendCleanup();
			engineRef.current?.syncNow();
			setInlineImages([]);
			resizeInput();
		}, [engineRef, resizeInput, runtime]);

		const handleEditFollowUp = useCallback((id: string) => {
			if (!currentSessionId) return;
			const item = chatStore.popFollowUpForEdit(currentSessionId, id);
			if (!item) return;
			const normalizedPrompt = normalizeUserMessageContent(item.prompt);
			runtime.draftRef.current = normalizedPrompt;
			runtime.draftResetEpoch += 1;
			if (inputRef.current) {
				inputRef.current.value = normalizedPrompt;
				inputRef.current.focus({ preventScroll: true });
			}
			notifyRuntime(runtime);
			setInlineImages(
				(item.images ?? []).map((img, idx) => ({
					name: `image-${idx + 1}`,
					data: img.data,
					mimeType: img.mimeType,
					previewUrl: `data:${img.mimeType};base64,${img.data}`,
				})),
			);
			const engine = smartInputEnabled ? engineRef.current : null;
			const bindings = item.attachments?.bindings ?? [];
			const sessionRefs = item.attachments?.sessionRefs ?? [];
			const bindingFiles = bindings.flatMap((binding) => binding.files);
			const unplacedBindings = engine
				? engine.restoreBindings(bindings, {
					sessionRefs,
					restoreAgentCommands: smartSettings?.allowAgentCommands === true,
				})
				: bindingFiles;
			const looseFiles = engine
				? [...(item.attachments?.loose ?? []), ...unplacedBindings]
				: [...bindingFiles, ...(item.attachments?.loose ?? [])];
			setUploads(pendingUploadsFromRefs(looseFiles));
			engineRef.current?.syncNow();
			resizeInput();
		}, [currentSessionId, engineRef, resizeInput, runtime, setInlineImages, setUploads, smartInputEnabled, smartSettings?.allowAgentCommands]);

		const handleRemoveFollowUp = useCallback((id: string) => {
			if (!currentSessionId) return;
			chatStore.removeFollowUp(currentSessionId, id);
		}, [currentSessionId]);

		const handleResumeFollowUps = useCallback(() => {
			if (!currentSessionId) return;
			chatStore.resumeFollowUps(currentSessionId);
		}, [currentSessionId]);

		const handleClearFollowUps = useCallback(() => {
			if (!currentSessionId) return;
			chatStore.clearFollowUps(currentSessionId);
		}, [currentSessionId]);

		const handleSteerFollowUp = useCallback((id: string) => {
			if (!currentSessionId) return;
			void chatStore.steerFollowUp(currentSessionId, id).then((ok) => {
				if (ok) showSmartToast(t("chat.followUp.steeredToast", "已注入当前回复，Agent 将在下一步调整方向"));
				else showSmartToast(t("chat.followUp.steerFailed", "当前回复已结束或暂不可插话，已保留在队列中"), true);
			});
		}, [currentSessionId, showSmartToast, t]);

		/**
		 * Shared attachment & smart-bubble upload pipeline used by normal sends,
		 * queued follow-ups, and live mid-turn steers so attachments/bindings/session
		 * references are never dropped while a turn is streaming.
		 */
		const prepareOutgoingAttachments = useCallback(async (params: {
			targetWorkspaceId: string | undefined;
			pendingUploads: PendingUpload[];
			outgoing: ReturnType<SmartInputEngine["buildOutgoing"]> | null;
			fallbackEngine: SmartInputEngine | null;
		}): Promise<{
			attachments: ChatAttachments | undefined;
			hasFileAttachments: boolean;
			skippedTotal: number;
		}> => {
			const { targetWorkspaceId, pendingUploads, outgoing, fallbackEngine } = params;
			const toUpload = pendingUploads.filter((item) => item.source === "local" && item.status !== "failed" && item.file);
			const enginePending = outgoing?.pendingFiles ?? [];
			if ((toUpload.length > 0 || enginePending.length > 0) && targetWorkspaceId === undefined) {
				throw new Error(t("chat.uploadHint"));
			}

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
					const node = await uploadWorkspaceFileWithProgress(
						{ path: item.path, file: item.file },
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

			const uploadedForBindings: Array<{ word: string; wordIndex: number; uid: number; path: string }> = [];
			let engineSkipped = 0;
			const currentEngine = () => runtime.engine ?? engineRef.current ?? fallbackEngine;
			if (currentEngine() && outgoing) {
				for (const pending of outgoing.pendingFiles) {
					const uid = pending.file.uid;
					currentEngine()?.setUploadProgress(uid, 0);
					try {
						const node = await uploadWorkspaceFileWithProgress(
							{ path: pending.file.path, file: pending.file.file },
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

			const activeEngine = currentEngine();
			const bindings = activeEngine && outgoing
				? activeEngine.finalizeBindings(outgoing.readyBindings, uploadedForBindings)
				: [];
			const sessionRefs = outgoing?.sessionRefs ?? [];
			const attachments: ChatAttachments | undefined = (bindings.length > 0 || loose.length > 0 || sessionRefs.length > 0)
				? { bindings, loose, ...(sessionRefs.length > 0 ? { sessionRefs } : {}) }
				: undefined;
			const hasFileAttachments = Boolean(
				attachments && (
					attachments.loose.length > 0
					|| attachments.bindings.some((binding) => binding.files.length > 0)
				),
			);
			const skippedTotal = failedNames.length + engineSkipped + (outgoing?.skippedCount ?? 0);
			return { attachments, hasFileAttachments, skippedTotal };
		}, [engineRef, runtime, setUploads, t]);

		const handleSteerFromComposer = useCallback(() => {
			if (!chatIsSending || isWelcome || !currentSessionId || isUploading) return;
			const engine = engineRef.current;
			const outgoing = engine ? engine.buildOutgoing() : null;
			const rawValue = outgoing ? outgoing.visibleText : inputRef.current?.value ?? draftRef.current;
			const input = [rawValue.trim(), ...pasteBlocks.map((block) => block.text.trim())].filter(Boolean).join("\n\n");
			if (!input && uploads.length === 0 && inlineImages.length === 0) return;

			const pendingUploads = [...uploads];
			const pendingImages = [...inlineImages];
			const targetWorkspaceId = workspaceStore.activeWorkspaceId ?? uploadWorkspaceId ?? undefined;

			void (async () => {
				setIsUploading(true);
				try {
					const { attachments, hasFileAttachments, skippedTotal } = await prepareOutgoingAttachments({
						targetWorkspaceId,
						pendingUploads,
						outgoing,
						fallbackEngine: engine,
					});
					const imagesForSteer = pendingImages.length > 0
						? pendingImages.map((img) => ({ data: img.data, mimeType: img.mimeType, previewUrl: img.previewUrl }))
						: undefined;
					const messageContent = input || (
						pendingImages.length > 0
							? t("chat.describeImage")
							: hasFileAttachments
								? t("chat.describeAttachment")
								: ""
					);
					if (!messageContent && !imagesForSteer?.length && !hasAnyAttachments(attachments)) return;
					const ok = await chatStore.steerCurrentTurn(messageContent, imagesForSteer, attachments);
					if (ok) {
						clearComposerInput();
						setUploads((current) => current.filter((entry) => entry.status === "failed"));
						if (skippedTotal > 0) {
							showSmartToast(t("chat.smartInput.uploadSkippedCount", "有 {{count}} 个文件未上传成功，未随消息发送，已回到附件栏可重试", { count: skippedTotal }), true);
						} else {
							showSmartToast(t("chat.followUp.steeredToast", "已注入当前回复，Agent 将在下一步调整方向"));
						}
					} else {
						// Fall back to queueing so user input and prepared attachments are never dropped.
						const queued = chatStore.enqueueFollowUp(currentSessionId, {
							prompt: messageContent,
							images: imagesForSteer,
							attachments,
						});
						if (queued) {
							clearComposerInput();
							setUploads((current) => current.filter((entry) => entry.status === "failed"));
							showSmartToast(t("chat.followUp.steerFallbackQueued", "当前暂不可直接插话，已自动加入追问队列"));
						}
					}
				} catch (error) {
					onWsError(error instanceof Error ? error.message : t("chat.errCreateSession"));
				} finally {
					setIsUploading(false);
				}
			})();
		}, [chatIsSending, isWelcome, currentSessionId, isUploading, pasteBlocks, uploads, inlineImages, uploadWorkspaceId, prepareOutgoingAttachments, clearComposerInput, setUploads, setIsUploading, showSmartToast, onWsError, t]);

		const handleSend = useCallback(() => {
			const engine = engineRef.current;
			const outgoing = engine ? engine.buildOutgoing() : null;
			const rawValue = outgoing ? outgoing.visibleText : inputRef.current?.value ?? draftRef.current;
			const input = [rawValue.trim(), ...pasteBlocks.map((block) => block.text.trim())].filter(Boolean).join("\n\n");
			if ((!input && uploads.length === 0 && inlineImages.length === 0) || isUploading) return;

			const resetComposer = () => {
				runtime.draftRef.current = "";
				runtime.pasteBlocks = [];
				runtime.draftResetEpoch += 1;
				notifyRuntime(runtime);
			};

			// While the current session is actively streaming, Enter queues a local
			// follow-up capsule (uploading any pending attachments first so nothing is lost).
			if (chatIsSending) {
				if (isWelcome || !currentSessionId) return;
				const pendingUploads = [...uploads];
				const pendingImages = [...inlineImages];
				const targetWorkspaceId = workspaceStore.activeWorkspaceId ?? uploadWorkspaceId ?? undefined;
				void (async () => {
					setIsUploading(true);
					try {
						const { attachments, hasFileAttachments, skippedTotal } = await prepareOutgoingAttachments({
							targetWorkspaceId,
							pendingUploads,
							outgoing,
							fallbackEngine: engine,
						});
						const imagesForFollowUp = pendingImages.length > 0
							? pendingImages.map((img) => ({ data: img.data, mimeType: img.mimeType, previewUrl: img.previewUrl }))
							: undefined;
						const messageContent = input || (
							pendingImages.length > 0
								? t("chat.describeImage")
								: hasFileAttachments
									? t("chat.describeAttachment")
									: ""
						);
						if (!messageContent && !imagesForFollowUp?.length && !hasAnyAttachments(attachments)) return;
						const queued = chatStore.enqueueFollowUp(currentSessionId, {
							prompt: messageContent,
							images: imagesForFollowUp,
							attachments,
						});
						if (!queued) {
							showSmartToast(t("chat.followUp.queueFull", "追问队列已满（最多 5 条）"), true);
							return;
						}
						clearComposerInput();
						setUploads((current) => current.filter((entry) => entry.status === "failed"));
						if (skippedTotal > 0) {
							showSmartToast(t("chat.smartInput.uploadSkippedCount", "有 {{count}} 个文件未上传成功，未随消息发送，已回到附件栏可重试", { count: skippedTotal }), true);
						}
					} catch (error) {
						onWsError(error instanceof Error ? error.message : t("chat.errCreateSession"));
					} finally {
						setIsUploading(false);
					}
				})();
				return;
			}

			onPinBottomForSend();
			const pendingUploads = [...uploads];
			const pendingImages = [...inlineImages];

			void (async () => {
				setIsUploading(true);
				try {
					let targetSessionId = currentSessionId;
					if (isWelcome) {
						const wsInput = buildSessionInput();
						if ("__error" in wsInput) {
							onWsError(wsInput.__error);
							return;
						}
						onWsError("");
						rememberWsChoice(wsMode, wsExistingId);
						targetSessionId = await sessionsStore.createSessionWith(wsInput);
						if (!targetSessionId) return;
					}
					if (!targetSessionId) return;

					const targetWorkspaceId = workspaceStore.activeWorkspaceId ?? uploadWorkspaceId ?? undefined;
					const { attachments, hasFileAttachments, skippedTotal } = await prepareOutgoingAttachments({
						targetWorkspaceId,
						pendingUploads,
						outgoing,
						fallbackEngine: engine,
					});

					const imagesToSend = pendingImages.length > 0 ? pendingImages.map(({ data, mimeType }) => ({ data, mimeType })) : undefined;
					const messageContent = input || (
						pendingImages.length > 0
							? t("chat.describeImage")
							: hasFileAttachments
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
					(runtime.engine ?? engineRef.current ?? engine)?.postSendCleanup();
					setUploads((current) => current.filter((entry) => entry.status === "failed"));
					setInlineImages([]);
					onWsError("");
					if (skippedTotal > 0) {
						showSmartToast(t("chat.smartInput.uploadSkippedCount", "有 {{count}} 个文件未上传成功，未随消息发送，已回到附件栏可重试", { count: skippedTotal }), true);
					}
					sessionsStore.showPendingSession(targetSessionId, messageContent);
					void chatStore.send(messageContent, imagesToSend, targetSessionId, attachments);
				} catch (error) {
					onWsError(error instanceof Error ? error.message : t("chat.errCreateSession"));
				} finally {
					setIsUploading(false);
				}
			})();
		}, [
			buildSessionInput,
			chatIsSending,
			clearComposerInput,
			currentSessionId,
			inlineImages,
			isUploading,
			isWelcome,
			onPinBottomForSend,
			onWsError,
			pasteBlocks,
			prepareOutgoingAttachments,
			resizeInput,
			runtime,
			setIsUploading,
			setUploads,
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
				engineRef.current?.syncNow();
				resizeInput();
			}
		}, [engineRef, resizeInput]);

		const loadMessageForEdit = useCallback((message: ChatMessage) => {
			if (chatStore.isSending || chatStore.pendingQuestion || isUploadingRef.current) return;
			const sessionId = currentSessionId;
			const entryId = message.entryId;
			if (!sessionId || !entryId) return;
			const normalizedContent = normalizeUserMessageContent(message.content);
			const attachments = message.attachments;
			const bindings = attachments?.bindings ?? [];
			const sessionRefs = attachments?.sessionRefs ?? [];
			const bindingFiles = bindings.flatMap((binding) => binding.files);
			const hasAttachments = hasAnyAttachments(attachments);
			if (!normalizedContent && !hasAttachments) return;
			const currentDraft = inputRef.current?.value ?? draftRef.current;
			const applyEdit = () => {
				editTargetRef.current = { sessionId, entryId };
				setInlineImages([]);
				setPasteBlocks([]);

				setComposerText(normalizedContent);
				const engine = smartInputEnabled ? engineRef.current : null;
				const unplacedBindings = engine
					? engine.restoreBindings(bindings, {
						sessionRefs,
						restoreAgentCommands: smartSettings?.allowAgentCommands === true,
					})
					: bindingFiles;
				const looseFiles = engine
					? [...(attachments?.loose ?? []), ...unplacedBindings]
					: [...bindingFiles, ...(attachments?.loose ?? [])];
				setUploads(pendingUploadsFromRefs(looseFiles));
				showSmartToast(t("chat.editLoaded"));
			};
			if (currentDraft.trim() && currentDraft.trim() !== normalizedContent.trim()) {
				void promptConfirm({ message: t("chat.replaceDraftConfirm") }).then((confirmed) => {
					if (confirmed) applyEdit();
				});
				return;
			}
			applyEdit();
		}, [currentSessionId, engineRef, setComposerText, setInlineImages, setPasteBlocks, setUploads, showSmartToast, smartInputEnabled, smartSettings?.allowAgentCommands, t]);

		useImperativeHandle(ref, () => ({
			focusInput: () => inputRef.current?.focus(),
			loadMessageForEdit,
			clearEditTarget: () => { editTargetRef.current = null; },
		}), [loadMessageForEdit]);

		const slashQuery = slashQueryFromDraft(draftValue);
		const slashPaletteOpen = slashQuery !== null && slashDismissedFor !== draftValue && !isUploading;
		const inlineTriggerKey = inlineTrigger ? `${inlineTrigger.trigger}:${inlineTrigger.start}:${inlineTrigger.query}` : null;
		const inlineMenuOpen = !slashPaletteOpen && inlineTrigger !== null && inlineDismissedKey !== inlineTriggerKey && !isUploading;
		const plusMenuOpen = attachMenuOpen && !slashPaletteOpen && !inlineMenuOpen && !isUploading;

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
			sessions: sessionsList,
			workspaces: workspacesList,
			activeWorkspaceId: activeWorkspaceId ?? null,
			currentSessionId,
		}), [sessionsList, workspacesList, activeWorkspaceId, currentSessionId]);

		const actionMenuMode = plusMenuOpen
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
			if (plusMenuOpen) setAttachMenuOpen(false);
			else if (inlineMenuOpen && inlineTriggerKey) setInlineDismissedKey(inlineTriggerKey);
		}, [plusMenuOpen, inlineMenuOpen, inlineTriggerKey]);

		const pickWorkspaceFiles = useCallback((paths: string[]) => {
			const uniquePaths = [...new Set(paths.filter(Boolean))];
			if (uniquePaths.length === 0) return;
			onWsError("");
			setUploads((current) => {
				const existing = new Set(current.filter((item) => item.source === "workspace").map((item) => item.path));
				const additions = uniquePaths
					.filter((path) => !existing.has(path))
					.map((path) => workspacePendingUpload(path));
				return additions.length > 0 ? [...current, ...additions] : current;
			});
		}, [onWsError]);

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
				if (smartInputEnabled && smartSettings?.allowAgentCommands === true) {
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
		}, [applyRangeEdit, engineRef, inlineMenuOpen, inlineTrigger, pickWorkspaceFiles, smartInputEnabled, smartSettings?.allowAgentCommands, t]);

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
			const agentCommands = slashCommands.filter((command) => command.source !== "extension" || command.webSafe === true);
			return buildSlashPaletteEntries(slashAppActions, agentCommands, slashQuery);
		}, [slashAppActions, slashCommands, slashQuery]);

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
				if (engineRef.current?.insertAgentCommandAsBubble(entry.name)) return;
			}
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
				if (chatIsSending && !isWelcome && (event.metaKey || event.ctrlKey)) {
					handleSteerFromComposer();
				} else {
					handleSend();
				}
			}
		}, [handleSend, handleSteerFromComposer, chatIsSending, isWelcome, slashPaletteOpen, slashEntries, slashActiveIndex, draftValue, handleSlashSelect, inlineMenuOpen, inlineTriggerKey, actionMenuEntries, actionMenuActiveIndex, handleActionMenuSelect]);

		const handleStop = useCallback(() => {
			if (chatStore.jobStreaming) {
				chatStore.cancelJobStream();
				return;
			}
			chatStore.cancel();
		}, []);
		const handleReconnect = useCallback(() => void chatStore.reconnect(), []);

		const addImageFiles = useCallback((files: File[]) => {
			filterUploadFiles(files).forEach((file) => {
				void prepareInlineImage(file).then((prepared) => setInlineImages((prev) => [...prev, prepared]));
			});
		}, [filterUploadFiles]);

		const addLocalFiles = useCallback((files: File[]) => {
			const accepted = filterUploadFiles(files);
			if (accepted.length === 0) return;
			onWsError("");
			setUploads((current) => [...current, ...accepted.map(localPendingUpload)]);
		}, [filterUploadFiles, onWsError]);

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
			engineRef.current?.syncNow();
			el.dispatchEvent(new Event("scroll"));
		}, [engineRef, pasteBlocks, resizeInput, syncSlashDraft]);

		const handlePaste = useCallback((event: ClipboardEvent<HTMLTextAreaElement>) => {
			if (event.defaultPrevented) return;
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
				onOpenWorkspaceFile={onOpenFilePreview}
			/>
		);

		return (
			<>
				{smartInputEnabled ? (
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
						onOpenSkillPanel={onOpenSkillPanel}
						workspaceFiles={workspaceFiles}
						workspaceFilesLoading={workspaceTreeLoading || (workspaceTree === null && !workspaceTreeError)}
						attachments={uploads}
						takeAttachment={takeAttachment}
						onWorkspaceHighlight={highlightWorkspace}
						refreshKey={smartPanelRefresh}
						preferredSide={isWelcome ? "bottom" : "top"}
						onOpenFilePreview={onOpenFilePreview}
					/>
				) : null}
				{!isWelcome && followUpItems.length > 0 ? (
					<FollowUpQueueBar
						items={followUpItems}
						paused={followUpPaused}
						isSending={chatIsSending}
						onSteer={handleSteerFollowUp}
						onEdit={handleEditFollowUp}
						onRemove={handleRemoveFollowUp}
						onResume={handleResumeFollowUps}
						onClearAll={handleClearFollowUps}
					/>
				) : null}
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
					contextUsageControl={!isWelcome && currentSessionId ? (
						<ContextUsage
							key={`${currentSessionId}:${currentModel?.provider}:${currentModel?.id}`}
							sessionId={currentSessionId}
							modelKey={`${currentModel?.provider ?? ""}:${currentModel?.id ?? ""}`}
							activating={openingSessionId === currentSessionId}
							streaming={chatIsSending || jobStreaming}
							revision={`${chatMessageCount}:${chatIsLoadingHistory}:${contextUsageRevision}`}
						/>
					) : null}
					permissionControl={<PermissionModeControl variant={isWelcome ? "pill" : "inline"} />}
					workspaceControl={isWelcome ? workspaceControl : undefined}
					modelPickerOpen={modelPickerOpen}
					attachMenuOpen={attachMenuOpen}
					workspaceFiles={workspaceFiles}
					smartInputEnabled={smartInputEnabled}
					mirrorRef={mirrorRef}
					hitRef={hitRef}
					chatIsSending={chatIsSending}
					jobStreaming={jobStreaming}
					canReconnect={canReconnect}
					isUploading={isUploading}
					hasSendableContent={hasSendableContent}
					hasPendingQuestion={hasPendingQuestion}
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
			</>
		);
	},
);
