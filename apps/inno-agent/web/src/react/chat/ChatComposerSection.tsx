import {
	forwardRef,
	memo,
	useCallback,
	useEffect,
	useImperativeHandle,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	type ChangeEvent,
	type ClipboardEvent,
	type ReactNode,
	type SetStateAction,
} from "react";
import { useTranslation } from "react-i18next";
import { fetchSlashCommands, type SlashCommandItem } from "../../api/commands.js";
import type { CreateSessionInput, SessionMeta } from "../../api/sessions.js";
import type { WorkspaceMeta } from "../../api/workspaces.js";
import { useShallow } from "zustand/react/shallow";
import { useAppStore } from "../../stores/app-store.js";
import { useChatStore } from "../../stores/chat-store.js";
import { useSessionsStore } from "../../stores/sessions-store.js";
import { useSettingsStore } from "../../stores/settings-store.js";
import { useWorkspaceStore } from "../../stores/workspace-store.js";
import type { ChatMessage } from "../../types/chat.js";
import type { InnoModelInfo, InnoThinkingLevel } from "../../types/settings.js";
import { DEFAULT_UPLOAD_MAX_BYTES, DEFAULT_UPLOAD_MAX_LABEL, getOversizedFiles } from "../../utils/upload-limits.js";
import { isLiveLayoutResizing } from "../hooks.js";
import { pushNotice } from "../ui/index.js";
import { ChatComposer } from "./ChatComposer.js";
import { FollowUpQueueBar } from "./FollowUpQueueBar.js";
import { ChatUploadChips } from "./ChatUploadChips.js";
import { detectInlineTrigger, type InlineComposerTrigger } from "./composer-action-menu-utils.js";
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
import { slashQueryFromDraft } from "./slash-palette-utils.js";
import { SlashCommandPalette } from "./SlashCommandPalette.js";
import type { EngineAttachmentItem } from "./smart-input/engine.js";
import type { KwRange } from "./smart-input/rules.js";
import { SmartInputOverlay, type SmartPanelState } from "./smart-input/SmartInputOverlay.js";
import { useSmartInput } from "./smart-input/useSmartInput.js";
import type { WsMode } from "./useChatWorkspace.js";
import { cacheSlashCommands, createComposerRuntime, evictComposerRuntimeIfIdle, getComposerRuntime, notifyRuntime, syncComposerDraftState, type ComposerRuntime } from "./composer/composer-runtime.js";
import { useComposerMenus } from "./composer/useComposerMenus.js";
import { useComposerSubmission } from "./composer/useComposerSubmission.js";
import { useSkillQuickPrompt } from "./composer/useSkillQuickPrompt.js";

export { createComposerRuntime, getComposerRuntime, type ComposerRuntime };

const SMART_HOVER_OPEN_MS = 250;
// Stable fallbacks so selectors do not allocate fresh arrays on cold boot / idle.
const EMPTY_MODELS: InnoModelInfo[] = [];
const EMPTY_SESSIONS: SessionMeta[] = [];

export interface ChatComposerSectionHandle {
	focusInput: () => void;
	loadMessageForEdit: (message: ChatMessage) => void;
	clearEditTarget: () => void;
	insertSkillPrompt: (skillName: string, promptText: string) => void;
	fillPrompt: (promptText: string) => void;
}

export interface ChatComposerSectionProps {
	runtime: ComposerRuntime;
	placeholder: string;
	isWelcome: boolean;
	currentSessionId: string | null;
	openingSessionId: string | null;
	contextUsageRevision: number;
	sessionsList?: SessionMeta[];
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
export const ChatComposerSection = memo(forwardRef<ChatComposerSectionHandle, ChatComposerSectionProps>(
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

		const { t } = useTranslation();
		const inputRef = useRef<HTMLTextAreaElement | null>(null);
		const attachTriggerRef = useRef<HTMLButtonElement | null>(null);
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
		const [smartBoundRefresh, setSmartBoundRefresh] = useState(0);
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
		const [inlineTrigger, setInlineTrigger] = useState<InlineComposerTrigger | null>(null);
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
			if (runtime.slashCommands) return;
			let cancelled = false;
			fetchSlashCommands()
				.then((items) => {
					cacheSlashCommands(items);
					runtime.slashCommands = items;
					if (!cancelled) setSlashCommands(items);
				})
				.catch(() => { /* palette stays limited to app actions */ });
			return () => { cancelled = true; };
		}, [runtime]);

		const modelState = useSettingsStore(
			useShallow((s) => {
				const settings = s.settings;
				const models = settings?.availableModels ?? settings?.configuredModels ?? EMPTY_MODELS;
				const current = models.find((model) => model.provider === settings?.defaultProvider && model.id === settings?.defaultModel);
				return {
					models,
					defaultProvider: settings?.defaultProvider ?? "",
					defaultModel: settings?.defaultModel ?? "",
					currentModelSupportsNativeImages: current?.input.includes("image") ?? true,
					isSavingModel: s.isSavingModel,
					isSavingThinkingLevel: s.isSavingThinkingLevel,
					activeThinkingLevel: settings?.activeThinkingLevel,
				};
			}),
		);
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

		const smartSettings = useSettingsStore((s) => s.settings?.smartInput);
		const smartInputEnabled = smartSettings?.enabled === true;
		const interactionBehavior = useSettingsStore((s) => s.settings?.ui?.interactionBehavior ?? "queue");
		const sendKeyBehavior = useSettingsStore((s) => s.settings?.ui?.sendKeyBehavior ?? "enter");

		const workspaceTree = useWorkspaceStore((s) => s.tree);
		const workspaceTreeLoading = useWorkspaceStore((s) => s.isLoadingTree);
		const workspaceTreeError = useWorkspaceStore((s) => s.error);
		const workspaceFiles = useMemo(() => workspaceTree ? flattenWorkspaceFiles(workspaceTree) : [], [workspaceTree]);

		const closeModelPicker = useCallback(() => setModelPickerOpen(false), []);
		const toggleModelPicker = useCallback(() => setModelPickerOpen((open) => !open), []);
		const handleModelSelect = useCallback((model: InnoModelInfo) => {
			if (model.provider === modelState.defaultProvider && model.id === modelState.defaultModel) return;
			void useSettingsStore.getState().switchModel(model.provider, model.id);
		}, [modelState.defaultModel, modelState.defaultProvider]);
		const handleThinkingLevelChange = useCallback((level: InnoThinkingLevel | null) => {
			if (modelState.defaultProvider && modelState.defaultModel) void useSettingsStore.getState().setThinkingLevel(modelState.defaultProvider, modelState.defaultModel, level);
		}, [modelState.defaultModel, modelState.defaultProvider]);
		const openModelSettings = useCallback(() => {
			setModelPickerOpen(false);
			useAppStore.getState().openSettings("models");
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
			syncComposerDraftState(runtime);
			if (isComposingRef.current) return;
			syncSlashDraft(el.value, el.selectionStart ?? el.value.length);
			scheduleResizeInput();
		}, [draftRef, runtime, scheduleResizeInput, syncSlashDraft]);

		const handleCompositionStart = useCallback(() => {
			isComposingRef.current = true;
		}, []);

		const handleCompositionEnd = useCallback(() => {
			isComposingRef.current = false;
			const el = inputRef.current;
			if (el) {
				draftRef.current = el.value;
				setDraftHasContent(el.value.trim().length > 0);
				syncComposerDraftState(runtime);
				syncSlashDraft(el.value, el.selectionStart ?? el.value.length);
			}
			scheduleResizeInput();
		}, [draftRef, runtime, scheduleResizeInput, syncSlashDraft]);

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
		}, [setUploads]);

		const returnAttachment = useCallback((item: EngineAttachmentItem) => {
			setUploads((current) => {
				if (current.some((entry) => entry.path === item.path && entry.source === item.source)) return current;
				return [...current, item.source === "workspace"
					? workspacePendingUpload(item.path)
					: { id: pendingUploadId(), fileName: item.name, path: item.path, source: "local", status: "ready", pct: 0, file: item.file }];
			});
		}, [setUploads]);

		const handleSmartChange = useCallback(() => {
			const el = inputRef.current;
			if (!el) return;
			draftRef.current = el.value;
			setDraftHasContent(el.value.trim().length > 0);
			syncComposerDraftState(runtime);
			if (isComposingRef.current) return;
			syncSlashDraft(el.value);
			scheduleResizeInput();
		}, [draftRef, runtime, scheduleResizeInput, syncSlashDraft]);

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
			const workspace = useWorkspaceStore.getState();
			if (kind === "fill" && workspace.tree === null && !workspace.isLoadingTree) void workspace.loadTree();
			updateSmartPanel({ kind, slotId: slot.id, anchor: rectOfChip(chip) });
		}, [updateSmartPanel]);

		const openSmartAgentPanel = useCallback((anchor: HTMLElement, target: Pick<SmartPanelState, "slotId" | "agentKeyword">) => {
			if (!smartInputEnabled || smartSettings?.allowAgentCommands === false) return;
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
			remountKey: runtime.scopeKey,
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
				syncComposerDraftState(runtime);
				if (smartBoundFileCountRef.current !== snapshot.boundFileCount) {
					smartBoundFileCountRef.current = snapshot.boundFileCount;
					setSmartBoundRefresh((value) => value + 1);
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
			isPanelOpen: () => smartPanelRef.current !== null,
			onUploadLimitExceeded: notifyUploadLimitExceeded,
			onWorkspaceHighlight: highlightWorkspace,
		});

		useEffect(() => {
			if (smartPanel) engineRef.current?.hideTooltip(true);
		}, [smartPanel, engineRef]);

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
				evictComposerRuntimeIfIdle(runtime.scopeKey);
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

		const {
			followUpItems,
			followUpPaused,
			handleEditFollowUp,
			handleRemoveFollowUp,
			handleReorderFollowUps,
			handleResumeFollowUps,
			handleClearFollowUps,
			handleSteerFollowUp,
			handleSteerFromComposer,
			handleSend,
			setComposerText,
			loadMessageForEdit,
		} = useComposerSubmission({
			runtime,
			inputRef,
			engineRef,
			isUploadingRef,
			currentSessionId,
			isWelcome,
			chatIsSending,
			isUploading,
			uploadWorkspaceId,
			wsMode,
			wsExistingId,
			uploads,
			inlineImages,
			pasteBlocks,
			smartInputEnabled,
			allowAgentCommands: smartSettings?.allowAgentCommands !== false,
			buildSessionInput,
			onWsError,
			onPinBottomForSend,
			setUploads,
			setInlineImages,
			setPasteBlocks,
			setIsUploading,
			setDraftValue,
			setDraftHasContent,
			resizeInput,
			showSmartToast,
		});

		const pickWorkspaceFiles = useCallback((paths: string[]) => {
			const uniquePaths = [...new Set(paths.filter(Boolean))];
			if (uniquePaths.length === 0) return;
			onWsError("");
			setUploads((current) => {
				const existing = new Set(current.filter((item) => item.source === "workspace").map((item) => item.path));
				const additions = uniquePaths.filter((path) => !existing.has(path)).map((path) => workspacePendingUpload(path));
				return additions.length > 0 ? [...current, ...additions] : current;
			});
		}, [onWsError, setUploads]);

		const { insertSkillPrompt, fillPrompt } = useSkillQuickPrompt({
			inputRef, engineRef, smartInputEnabled,
			allowAgentCommands: smartSettings?.allowAgentCommands !== false,
			workspaceId: isWelcome ? (wsMode === "existing" ? (wsExistingId || null) : null) : activeWorkspaceId,
			workspacesList,
			setComposerText, setDraftHasContent, onPickWorkspaceFiles: pickWorkspaceFiles,
		});

		useImperativeHandle(ref, () => ({
			focusInput: () => inputRef.current?.focus(),
			loadMessageForEdit,
			clearEditTarget: () => { editTargetRef.current = null; },
			insertSkillPrompt,
			fillPrompt,
		}), [editTargetRef, fillPrompt, insertSkillPrompt, loadMessageForEdit]);

		const subscribedSessions = useSessionsStore((s) => ((inlineTrigger || attachMenuOpen) && !sessionsList ? s.sessions : EMPTY_SESSIONS));
		const {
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
		} = useComposerMenus({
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
			sessionsList: sessionsList ?? subscribedSessions,
			workspacesList,
			workspaceFiles,
			slashCommands,
			attachMenuOpen,
			setAttachMenuOpen,
			inlineTrigger,
			setInlineTrigger,
			setModelPickerOpen,
			smartInputEnabled,
			allowAgentCommands: smartSettings?.allowAgentCommands !== false,
			interactionBehavior, sendKeyBehavior,
			setComposerText,
			pickWorkspaceFiles,
			handleSend,
			handleSteerFromComposer,
		});

		const handlePrimarySend = chatIsSending && !isWelcome && interactionBehavior === "steer"
			? handleSteerFromComposer
			: handleSend;

		const handleStop = useCallback(() => {
			const chat = useChatStore.getState();
			if (chat.jobStreaming) {
				chat.cancelJobStream();
				return;
			}
			chat.cancel();
		}, []);
		const handleReconnect = useCallback(() => void useChatStore.getState().reconnect(), []);

		const addImageFiles = useCallback((files: File[]) => {
			filterUploadFiles(files).forEach((file) => {
				void prepareInlineImage(file).then((prepared) => setInlineImages((prev) => [...prev, prepared]));
			});
		}, [filterUploadFiles, setInlineImages]);

		const addLocalFiles = useCallback((files: File[]) => {
			const accepted = filterUploadFiles(files);
			if (accepted.length === 0) return;
			onWsError("");
			setUploads((current) => [...current, ...accepted.map(localPendingUpload)]);
		}, [filterUploadFiles, onWsError, setUploads]);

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
			syncComposerDraftState(runtime);
			setPasteBlocks((prev) => prev.filter((item) => item.id !== blockId));
			resizeInput();
			engineRef.current?.syncNow();
			el.dispatchEvent(new Event("scroll"));
		}, [draftRef, engineRef, pasteBlocks, resizeInput, runtime, setPasteBlocks, syncSlashDraft]);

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
		}, [addImageFiles, addLocalFiles, pasteBlockIdRef, setPasteBlocks]);

		const handleImageFiles = useCallback((event: ChangeEvent<HTMLInputElement>) => {
			const files = Array.from(event.target.files ?? []).filter((file) => file.type.startsWith("image/"));
			if (files.length === 0) return;
			addImageFiles(files);
			event.target.value = "";
		}, [addImageFiles]);
		const removeInlineImage = useCallback((index: number) => {
			setInlineImages((prev) => prev.filter((_, currentIndex) => currentIndex !== index));
		}, [setInlineImages]);

		const handleFiles = useCallback((event: ChangeEvent<HTMLInputElement>) => {
			const files = Array.from(event.target.files ?? []);
			if (files.length === 0) return;
			addLocalFiles(files);
			event.target.value = "";
		}, [addLocalFiles]);

		const retryUpload = useCallback((index: number) => {
			setUploads((current) => current.map((item, currentIndex) =>
				currentIndex === index && item.status === "failed" ? { ...item, status: "ready", pct: 0 } : item));
		}, [setUploads]);

		const removeUpload = useCallback((index: number) => {
			setUploads((current) => current.filter((_, currentIndex) => currentIndex !== index));
		}, [setUploads]);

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

		const closeSmartPanel = useCallback(() => updateSmartPanel(null), [updateSmartPanel]);
		const effectivePlaceholder = !isWelcome && hasPendingQuestion
			? chatIsSending
				? interactionBehavior === "steer"
					? t("chat.composerPlaceholderQuestionSteer", "直接输入将取消上方问卷并自由回复…")
					: t("chat.composerPlaceholderQuestionQueue", "输入加入队列，或 ⌘/Ctrl+Enter 取消问卷并自由回复…")
				: t("chat.composerPlaceholderQuestionRestored", "完成上方问卷，或直接输入自由回复…")
			: placeholder;

		return (
			<>
				{smartInputEnabled ? (
					<SmartInputOverlay
						engine={engineRef.current}
						panel={smartPanel}
						onClose={closeSmartPanel}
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
						refreshKey={smartPanel ? layoutShiftKey * 100_000 + smartBoundRefresh : 0}
						preferredSide={isWelcome ? "bottom" : "top"}
						onOpenFilePreview={onOpenFilePreview}
					/>
				) : null}
				{!isWelcome ? (
					<FollowUpQueueBar
						items={followUpItems}
						paused={followUpPaused}
						isSending={chatIsSending}
						interactionBehavior={interactionBehavior}
						hasPendingQuestion={hasPendingQuestion}
						onSteer={handleSteerFollowUp}
						onEdit={handleEditFollowUp}
						onRemove={handleRemoveFollowUp}
						onReorder={handleReorderFollowUps}
						onResume={handleResumeFollowUps}
						onClearAll={handleClearFollowUps}
					/>
				) : null}
				<ChatComposer
					inputRef={inputRef}
					fileInputRef={fileInputRef}
					imageInputRef={imageInputRef}
					placeholder={effectivePlaceholder}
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
					interactionBehavior={interactionBehavior}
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
					onSend={handlePrimarySend}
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
));
