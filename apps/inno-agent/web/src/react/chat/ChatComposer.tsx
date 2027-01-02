import {
	Spinner,
	IconButton,
	Popover,
	PopoverAnchor,
	Tooltip,
} from "../ui/index.js";
import { useState, type ChangeEvent, type ClipboardEvent, type CompositionEvent as ReactCompositionEvent, type DragEvent as ReactDragEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react";
import { X, ArrowUp, Square, RotateCcw, ScrollText, CornerDownLeft, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { InnoModelInfo, InnoThinkingLevel, InteractionBehavior } from "../../types/settings.js";
import type { PreparedInlineImage, PendingPasteBlock } from "./composer-utils.js";
import { ModelPicker } from "./ModelPicker.js";
import { PromptOptimizeIcon, PromptUndoIcon } from "./PromptAssistIcons.js";

interface ChatComposerModelState {
	models: InnoModelInfo[];
	defaultProvider: string;
	defaultModel: string;
	currentModelSupportsNativeImages: boolean;
	isSavingModel: boolean;
	/** A thinking-level change is being saved; locks the slider. */
	isSavingThinkingLevel?: boolean;
	/** Level the running session is at, shown before the model has one of its own. */
	activeThinkingLevel?: InnoThinkingLevel;
}

export interface ChatComposerProps {
	inputRef: RefObject<HTMLTextAreaElement | null>;
	fileInputRef: RefObject<HTMLInputElement | null>;
	imageInputRef: RefObject<HTMLInputElement | null>;
	placeholder: string;
	defaultValue: string;
	inlineImages: PreparedInlineImage[];
	pasteBlocks: PendingPasteBlock[];
	uploadChips: ReactNode;
	modelState: ChatComposerModelState;
	modelOptions: InnoModelInfo[];
	currentModel?: InnoModelInfo;
	/** Permission switcher; welcome uses a pill, conversation uses a frameless labeled control. */
	permissionControl?: ReactNode;
	/** Read-only context meter, shown next to the model picker in conversations. */
	contextUsageControl?: ReactNode;
	/** Workspace selector shown on the welcome composer sub-pill row. */
	workspaceControl?: ReactNode;
	/** Move conversation-only controls into the input card; welcome keeps the
	 *  existing sub-pill row layout. */
	conversationMode?: boolean;
	modelPickerOpen: boolean;
	attachMenuOpen: boolean;
	workspaceFiles: Array<{ name: string; path: string }>;
	smartInputEnabled: boolean;
	mirrorRef: RefObject<HTMLDivElement | null>;
	hitRef: RefObject<HTMLDivElement | null>;
	chatIsSending: boolean;
	/** Default mid-turn submit action: queue follow-up ("queue") or inject steering ("steer"). */
	interactionBehavior?: InteractionBehavior;
	canReconnect: boolean;
	isUploading: boolean;
	hasSendableContent: boolean;
	hasPendingQuestion: boolean;
	onInput: () => void;
	onCompositionStart: (event: ReactCompositionEvent<HTMLTextAreaElement>) => void;
	onCompositionEnd: (event: ReactCompositionEvent<HTMLTextAreaElement>) => void;
	onKeyDown: (event: ReactKeyboardEvent<HTMLTextAreaElement>) => void;
	onPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => void;
	onFiles: (event: ChangeEvent<HTMLInputElement>) => void;
	onImageFiles: (event: ChangeEvent<HTMLInputElement>) => void;
	onRemoveInlineImage: (index: number) => void;
	onShowPasteInTextField: (blockId: number) => void;
	onRemovePasteBlock: (blockId: number) => void;
	onToggleModelPicker: () => void;
	onCloseModelPicker: () => void;
	onModelSelect: (model: InnoModelInfo) => void;
	/** Change the current model's chat thinking level; null clears it back to the default. */
	onThinkingLevelChange?: (level: InnoThinkingLevel | null) => void;
	onOpenModelSettings: () => void;
	onToggleAttachMenu: () => void;
	onCloseAttachMenu: () => void;
	onPickWorkspaceFiles: (paths: string[]) => void;
	onDropFiles: (files: File[]) => void;
	onSend: () => void;
	onStop: () => void;
	onReconnect: () => void;
	/** Ref to the `+` action menu trigger button for outside-click coordination. */
	attachTriggerRef?: RefObject<HTMLButtonElement | null>;
	/** Slash-command palette rendered above the composer (ChatCenter owns its state). */
	slashPalette?: ReactNode;
	/** Full-width composer action menu (`+`, `@`, `$`) rendered above the composer. */
	actionMenu?: ReactNode;
	/** Claude Code style empty-box ghost suggestion for the user's likely next input. */
	ghostSuggestion?: string;
	/** Show the prompt-optimization button in the composer toolbar. */
	showOptimizePrompt?: boolean;
	/** True when the current draft has non-empty user text eligible for optimization. */
	canOptimizePrompt?: boolean;
	/** True while a prompt-optimization request is in flight. */
	isOptimizingPrompt?: boolean;
	/** True immediately after an optimization replacement until the user edits or undoes. */
	canUndoOptimizePrompt?: boolean;
	onOptimizePrompt?: () => void;
	onUndoOptimizePrompt?: () => void;
}

export function ChatComposer({
	inputRef,
	fileInputRef,
	imageInputRef,
	placeholder,
	defaultValue,
	inlineImages,
	pasteBlocks,
	uploadChips,
	modelState,
	modelOptions,
	currentModel,
	permissionControl,
	contextUsageControl,
	workspaceControl,
	conversationMode = false,
	modelPickerOpen,
	attachMenuOpen,
	smartInputEnabled,
	mirrorRef,
	hitRef,
	chatIsSending,
	interactionBehavior = "queue",
	canReconnect,
	isUploading,
	hasSendableContent,
	hasPendingQuestion,
	onInput,
	onCompositionStart,
	onCompositionEnd,
	onKeyDown,
	onPaste,
	onFiles,
	onImageFiles,
	onRemoveInlineImage,
	onShowPasteInTextField,
	onRemovePasteBlock,
	onToggleModelPicker,
	onCloseModelPicker,
	onModelSelect,
	onThinkingLevelChange,
	onOpenModelSettings,
	onToggleAttachMenu,
	onPickWorkspaceFiles,
	onDropFiles,
	onSend,
	onStop,
	onReconnect,
	attachTriggerRef,
	slashPalette,
	actionMenu,
	ghostSuggestion,
	showOptimizePrompt = false,
	canOptimizePrompt = false,
	isOptimizingPrompt = false,
	canUndoOptimizePrompt = false,
	onOptimizePrompt,
	onUndoOptimizePrompt,
}: ChatComposerProps) {
	const { t } = useTranslation();
	const [osFileDragOver, setOsFileDragOver] = useState(false);

	const isOsFileDrag = (event: ReactDragEvent<HTMLElement>): boolean =>
		Array.from(event.dataTransfer?.types ?? []).includes("Files");
	const isWorkspaceFileDrag = (event: ReactDragEvent<HTMLElement>): boolean =>
		Array.from(event.dataTransfer?.types ?? []).includes("application/x-inno-file");
	const isSmartBubbleDropTarget = (event: ReactDragEvent<HTMLElement>): boolean =>
		event.target instanceof Element && Boolean(event.target.closest(".inno-smart-chip"));
	const readWorkspaceFilePaths = (event: ReactDragEvent<HTMLElement>): string[] => {
		const raw = event.dataTransfer?.getData("application/x-inno-file");
		if (!raw) return [];
		try {
			const parsed = JSON.parse(raw) as {
				path?: unknown;
				source?: unknown;
				items?: unknown;
			};
			const candidates = Array.isArray(parsed.items) ? parsed.items : [parsed];
			return candidates.flatMap((candidate) => {
				if (!candidate || typeof candidate !== "object") return [];
				const item = candidate as { path?: unknown; source?: unknown };
				return item.source === "workspace" && typeof item.path === "string" ? [item.path] : [];
			});
		} catch {
			return [];
		}
	};

	const handleComposerDragOver = (event: ReactDragEvent<HTMLElement>) => {
		if (!isOsFileDrag(event) && !isWorkspaceFileDrag(event)) return;
		event.preventDefault();
		if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
		setOsFileDragOver(true);
	};

	const handleComposerDrop = (event: ReactDragEvent<HTMLElement>) => {
		if (isWorkspaceFileDrag(event)) {
			// A file that already became a bubble is still physically held until
			// mouse-up. Do not add that consumed drag to the loose attachment row.
			if (document.body.classList.contains("inno-smart-drag-consumed")) {
				event.preventDefault();
				event.stopPropagation();
				document.body.classList.remove("inno-smart-drag-consumed");
				setOsFileDragOver(false);
				return;
			}
			// Existing bubbles own their drop behavior; blank composer space adds
			// the workspace file to the attachment row above the input.
			if (isSmartBubbleDropTarget(event)) {
				setOsFileDragOver(false);
				return;
			}
			event.preventDefault();
			event.stopPropagation();
			setOsFileDragOver(false);
			const paths = readWorkspaceFilePaths(event);
			if (paths.length > 0) onPickWorkspaceFiles(paths);
			return;
		}
		if (!isOsFileDrag(event)) return;
		// The composer listens in both capture and bubble phases. Handle a
		// normal drop here once, otherwise the same local file is appended twice.
		// A smart bubble owns drops on itself so it can bind the file instead.
		if (isSmartBubbleDropTarget(event)) {
			setOsFileDragOver(false);
			return;
		}
		event.preventDefault();
		event.stopPropagation();
		setOsFileDragOver(false);
		const files = Array.from(event.dataTransfer?.files ?? []);
		if (files.length > 0) onDropFiles(files);
	};

	const renderInlineImagePreviews = () => (
		inlineImages.length > 0 ? (
			<div className="flex flex-wrap gap-1.5">
				{inlineImages.map((img, index) => (
					<span key={`${img.name}-${index}`} className="inno-inline-image-card group/img relative inline-flex h-[52px] w-[52px] items-center justify-center rounded-xl border border-inno-border bg-inno-surface-muted p-[3px] shadow-[0_1px_2px_rgba(31,35,40,0.06)]">
						<span className="inno-inline-image-preview pointer-events-none invisible absolute bottom-[calc(100%+8px)] left-1/2 z-40 flex max-h-[280px] max-w-[min(280px,calc(100vw-32px))] origin-bottom items-center justify-center rounded-xl border border-inno-border bg-inno-surface p-[5px] opacity-0 shadow-[0_10px_30px_rgba(31,35,40,0.2),0_2px_6px_rgba(31,35,40,0.1)] [transform:translate(-50%,6px)_scale(0.96)] transition-[opacity,transform,visibility] duration-[var(--inno-dur-fast)] ease-inno-out group-hover/img:visible group-hover/img:opacity-100 group-hover/img:[transform:translate(-50%,0)_scale(1)] group-focus-within/img:visible group-focus-within/img:opacity-100 group-focus-within/img:[transform:translate(-50%,0)_scale(1)]" aria-hidden="true">
							<img src={img.previewUrl} alt="" className="block max-h-[268px] max-w-[268px] rounded-md object-contain" />
						</span>
						<img src={img.previewUrl} alt={img.name} className="h-12 w-12 rounded object-cover" />
						<Tooltip label={t("chat.removeImage")}>
							<button
								type="button"
								className="absolute -right-1.5 -top-1.5 flex h-4 w-4 items-center justify-center rounded-full border border-[var(--inno-border)] bg-[var(--inno-surface)] text-[var(--inno-text-muted)] shadow-sm hover:bg-[var(--inno-accent-soft)] hover:text-[var(--inno-accent)]"
								aria-label={t("chat.removeImage")}
								onClick={() => onRemoveInlineImage(index)}
							>
								<X size={12} />
							</button>
						</Tooltip>
					</span>
				))}
			</div>
		) : null
	);

	const renderPasteBlock = (block: PendingPasteBlock) => {
		const compactText = block.text.replace(/\s+/g, " ").trim();
		const preview = Array.from(compactText).slice(0, 16).join("") || "…";
		const hasMoreText = Array.from(compactText).length > 16;
		const activate = () => onShowPasteInTextField(block.id);
		return (
			<div
				key={block.id}
				className="inno-paste-card flex min-h-[30px] w-[min(100%,240px)] cursor-pointer items-center gap-[5px] rounded-xl border-0 bg-inno-surface-muted px-1.5 py-1 shadow-none transition-[background,box-shadow] duration-[var(--inno-dur-fast)] ease-inno-out hover:bg-inno-surface-raised hover:shadow-[0_3px_10px_rgba(31,35,40,0.1)] focus-visible:bg-inno-surface-raised focus-visible:shadow-[0_3px_10px_rgba(31,35,40,0.1)] focus-visible:outline-none"
				role="button"
				tabIndex={0}
				aria-label={`${preview}${hasMoreText ? "…" : ""} · ${t("common.pasteCardCharCount", "{{count}} 字", { count: block.text.length })}`}
				onClick={activate}
				onKeyDown={(event) => {
					if (event.key === "Enter" || event.key === " ") {
						event.preventDefault();
						activate();
					}
				}}
			>
				<span className="inno-paste-card-icon inline-flex h-5 w-5 flex-none items-center justify-center rounded-[5px] bg-transparent text-inno-accent" aria-hidden="true">
					<ScrollText size={14} />
				</span>
				<Tooltip label={compactText}>
					<div className="inno-paste-card-copy flex min-w-0 flex-1 items-baseline gap-1 text-inno-micro leading-[1.2]">
						<span className="inno-paste-card-preview min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-inno-text">{preview}{hasMoreText ? "…" : ""}</span>
						<span className="inno-paste-card-count flex-none text-inno-text-subtle">· {t("common.pasteCardCharCount", "{{count}} 字", { count: block.text.length })}</span>
					</div>
				</Tooltip>
				<Tooltip label={t("common.pasteCardRemove")}>
					<button
						type="button"
						className="inno-paste-card-remove inline-flex h-[18px] w-[18px] flex-none cursor-pointer items-center justify-center rounded-full border-0 bg-transparent p-0 text-inno-text-muted hover:bg-inno-surface-muted hover:text-inno-text"
						aria-label={t("common.pasteCardRemove")}
						onClick={(event) => {
							event.stopPropagation();
							onRemovePasteBlock(block.id);
						}}
					>
						<X size={12} />
					</button>
				</Tooltip>
			</div>
		);
	};

	const renderComposerAttachments = () => (
		uploadChips || inlineImages.length > 0 || pasteBlocks.length > 0 ? (
			<div className="inno-composer-attachments relative mb-0 flex min-w-0 flex-wrap items-start gap-2 overflow-visible px-1 pt-0.5">
				{uploadChips}
				{renderInlineImagePreviews()}
				{pasteBlocks.map(renderPasteBlock)}
			</div>
		) : null
	);

	const renderAttachMenu = () => (
		<IconButton
			ref={attachTriggerRef}
			variant="ghost"
			size="md"
			shape="pill"
			className={composerActionClass}
			title={t("chat.uploadFiles")}
			aria-label={t("chat.uploadFiles")}
			aria-haspopup="listbox"
			aria-expanded={attachMenuOpen}
			disabled={isUploading}
			onClick={onToggleAttachMenu}
		>
			{isUploading ? <Spinner size={16} /> : <Plus size={18} />}
		</IconButton>
	);

	const renderModelPicker = () => (
		<ModelPicker
			models={modelOptions}
			currentModel={currentModel}
			activeThinkingLevel={modelState.activeThinkingLevel}
			open={modelPickerOpen}
			onOpenChange={(nextOpen) => {
				if (nextOpen && !modelPickerOpen) onToggleModelPicker();
				else if (!nextOpen && modelPickerOpen) onCloseModelPicker();
			}}
			onSelect={onModelSelect}
			onThinkingLevelChange={(level) => onThinkingLevelChange?.(level)}
			isSavingModel={modelState.isSavingModel}
			isSavingThinkingLevel={Boolean(modelState.isSavingThinkingLevel)}
			locked={chatIsSending}
			onOpenSettings={onOpenModelSettings}
		/>
	);

	const sendDisabled = !hasSendableContent || isUploading;
	const composerActionClass = conversationMode
		? "inno-composer-action"
		: "inno-composer-action border border-inno-border text-inno-text h-8 w-8 min-w-8 min-h-8";
	const promptAssistVisible = Boolean(
		showOptimizePrompt
		&& onOptimizePrompt
		&& (canOptimizePrompt || isOptimizingPrompt || canUndoOptimizePrompt),
	);
	const promptAssistButtonClass =
		"inno-composer-prompt-assist h-7 w-7 min-h-7 min-w-7 shrink-0 border-0 bg-transparent p-0 text-inno-text-muted shadow-none transition-[background-color,color,transform] duration-[var(--inno-dur-fast)] ease-inno-out enabled:hover:bg-inno-surface-muted/80 enabled:hover:text-inno-text active:enabled:scale-[0.94]";
	const renderPromptAssistControls = () => (
		promptAssistVisible ? (
			<span className="inno-composer-prompt-assist-group inline-flex shrink-0 items-center gap-0.5">
				{canUndoOptimizePrompt && onUndoOptimizePrompt ? (
					<IconButton
						variant="ghost"
						size="sm"
						shape="pill"
						className={promptAssistButtonClass}
						title={t("chat.promptAssist.undoOptimize", "撤回提示词优化")}
						aria-label={t("chat.promptAssist.undoOptimize", "撤回提示词优化")}
						disabled={isOptimizingPrompt || isUploading}
						onClick={onUndoOptimizePrompt}
					>
						<PromptUndoIcon size={15} />
					</IconButton>
				) : null}
				<IconButton
					variant="ghost"
					size="sm"
					shape="pill"
					className={promptAssistButtonClass}
					title={isOptimizingPrompt
						? t("chat.promptAssist.cancelOptimize", "取消优化")
						: t("chat.promptAssist.optimize", "优化提示词")}
					aria-label={isOptimizingPrompt
						? t("chat.promptAssist.cancelOptimize", "取消优化")
						: t("chat.promptAssist.optimize", "优化提示词")}
					disabled={(!canOptimizePrompt && !isOptimizingPrompt) || isUploading}
					onClick={onOptimizePrompt}
				>
					{isOptimizingPrompt ? <Spinner size={15} /> : <PromptOptimizeIcon size={18} />}
				</IconButton>
			</span>
		) : null
	);
	// Soft keyboards have no Shift+Enter, so touch users get an explicit
	// newline button (hidden on fine-pointer devices via pointer: coarse CSS).
	const insertNewline = () => {
		const el = inputRef.current;
		if (!el) return;
		const start = el.selectionStart ?? el.value.length;
		const end = el.selectionEnd ?? el.value.length;
		el.setRangeText("\n", start, end, "end");
		// The textarea is uncontrolled; notify React's onInput chain (smart-input
		// mirror, autosize) about the programmatic edit.
		el.dispatchEvent(new Event("input", { bubbles: true }));
		el.focus({ preventScroll: true });
	};
	return (
		<div
			className={`inno-composer relative flex min-w-0 flex-col gap-2.5 [container-type:inline-size] ${conversationMode ? "inno-composer--conversation" : "inno-composer--welcome"}`}
			onDragOverCapture={handleComposerDragOver}
			onDragOver={handleComposerDragOver}
			onDragLeave={(event) => {
				if (!event.currentTarget.contains(event.relatedTarget as Node)) setOsFileDragOver(false);
			}}
			onDropCapture={handleComposerDrop}
			onDrop={handleComposerDrop}
		>
			<Popover open={Boolean(slashPalette || actionMenu)}>
			<PopoverAnchor asChild>
			<div className={`inno-composer-card relative flex flex-col rounded-[24px] border bg-inno-surface transition-[border-color,box-shadow] duration-[var(--inno-dur-ui)] ease-inno-out ${conversationMode ? "px-2.5 py-2" : "inno-composer-card--welcome px-3.5 pt-[13px] pb-3"} ${osFileDragOver ? "is-osfile-over border-[color-mix(in_srgb,var(--inno-success)_45%,transparent)] shadow-[0_0_0_3px_color-mix(in_srgb,var(--inno-success)_12%,transparent)]" : conversationMode ? "border-inno-border shadow-[var(--inno-shadow-composer)] focus-within:border-inno-border-strong focus-within:shadow-[var(--inno-shadow-composer)]" : "border-transparent [background:linear-gradient(var(--inno-surface),var(--inno-surface))_padding-box,var(--inno-composer-accent-line)_border-box] shadow-[0_6px_26px_rgba(67,92,149,0.07),0_2px_5px_rgba(70,99,163,0.04)] dark:shadow-[0_6px_26px_rgba(0,0,0,0.28)] focus-within:border-inno-border-strong focus-within:[background:var(--inno-surface)]"}`}>
				<input ref={fileInputRef} id="file-input" type="file" className="hidden" multiple onChange={onFiles} />
				<input ref={imageInputRef} id="image-input" type="file" className="hidden" multiple accept="image/*" onChange={onImageFiles} />
				{renderComposerAttachments()}
				<div className={`inno-smart-wrap ${smartInputEnabled ? "is-active" : ""}`}>
					{smartInputEnabled ? <div ref={mirrorRef} className="inno-smart-mirror" aria-hidden="true" /> : null}
					{ghostSuggestion ? (
						<div
							aria-hidden="true"
							className={`inno-ghost-suggestion pointer-events-none absolute inset-0 z-[1] select-none overflow-hidden whitespace-pre-wrap break-words text-[var(--inno-text-subtle)] ${conversationMode ? "px-2 py-2 text-sm leading-5" : "px-1.5 py-1.5 text-base leading-[1.6] @max-[620px]/welcome:text-sm"}`}
						>
							<span>{ghostSuggestion}</span>
							<kbd className="ml-1.5 inline-flex items-center rounded border border-inno-border bg-inno-surface-muted/80 px-1 py-0 align-baseline font-sans text-[10px] font-medium leading-[15px] text-inno-text-subtle">
								Tab
							</kbd>
						</div>
					) : null}
					<textarea
						ref={inputRef}
						id="chat-input"
						defaultValue={defaultValue}
						className={`inno-composer-textarea block max-h-none w-full flex-none resize-none overflow-hidden rounded-none border-0 bg-transparent align-top text-[var(--inno-text)] shadow-none outline-none placeholder:text-[var(--inno-text-subtle)] focus:border-0 focus:shadow-none focus:outline-none focus-visible:border-0 focus-visible:shadow-none focus-visible:outline-none disabled:opacity-60 ${conversationMode ? "min-h-16 px-2 py-2 text-sm leading-5" : "min-h-[clamp(64px,10.4vh,94px)] px-1.5 py-1.5 text-base leading-[1.6] @max-[620px]/welcome:text-sm"}`}
						placeholder={ghostSuggestion ? "" : placeholder}
						rows={2}
						spellCheck={!smartInputEnabled}
						onKeyDown={onKeyDown}
						onInput={onInput}
						onCompositionStart={onCompositionStart}
						onCompositionEnd={onCompositionEnd}
						onPaste={onPaste}
						disabled={isUploading}
					/>
					{smartInputEnabled ? <div ref={hitRef} className="inno-smart-hit" /> : null}
				</div>
				<div className="inno-composer-toolbar flex min-h-9 shrink-0 select-none items-center justify-between gap-2">
					<div className="flex min-w-0 flex-1 items-center gap-1.5">
						{renderAttachMenu()}
						{conversationMode ? permissionControl : (
							<div className="inno-composer-subrow flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
								<span className="inno-composer-subrow-divider mx-0.5 h-[15px] w-px shrink-0 bg-inno-border [@container(max-width:460px)]:hidden" aria-hidden="true" />
								{workspaceControl}
								{permissionControl}
								<span className="min-w-0 flex-1" aria-hidden="true" />
								{renderPromptAssistControls()}
								{renderModelPicker()}
							</div>
						)}
					</div>
					<div className="flex shrink-0 items-center gap-1">
						<IconButton
							variant="ghost"
							size="md"
							shape="pill"
							className={`inno-composer-newline ${composerActionClass} hidden [@media(pointer:coarse)]:inline-flex`}
							title={t("chat.insertNewline")}
							aria-label={t("chat.insertNewline")}
							disabled={isUploading}
							onClick={insertNewline}
						>
							<CornerDownLeft size={16} />
						</IconButton>
						{conversationMode ? renderPromptAssistControls() : null}
						{conversationMode ? contextUsageControl : null}
						{conversationMode ? renderModelPicker() : null}
						{chatIsSending ? (
							<>
								{canReconnect ? (
									<IconButton
										variant="ghost"
										size="md"
										shape="pill"
										className={composerActionClass}
										title={t("chat.reconnect", "重新连接")}
										aria-label={t("chat.reconnect", "重新连接")}
										onClick={onReconnect}
									>
										<RotateCcw size={16} />
									</IconButton>
								) : null}
								{hasSendableContent && !isUploading ? (
									<IconButton
										variant="primary"
										size="sm"
										shape="pill"
										className="inno-composer-send border-0 bg-[var(--inno-send-bg)] text-[var(--inno-send-fg)] shadow-none enabled:hover:bg-[var(--inno-send-bg-hover)] enabled:hover:text-[var(--inno-send-fg)] enabled:hover:shadow-[0_1px_2px_rgba(15,23,42,0.1)] active:enabled:scale-[0.97] disabled:cursor-not-allowed disabled:bg-inno-surface-muted disabled:text-inno-text-muted disabled:shadow-none"
										title={interactionBehavior === "steer"
											? hasPendingQuestion
												? t("chat.followUp.steerQuestion", "取消问卷并自由回复")
												: t("chat.followUp.steerNowNoShortcut", "立即插话转向")
											: t("chat.followUp.enqueue", "加入追问队列")}
										aria-label={interactionBehavior === "steer"
											? hasPendingQuestion
												? t("chat.followUp.steerQuestion", "取消问卷并自由回复")
												: t("chat.followUp.steerNowNoShortcut", "立即插话转向")
											: t("chat.followUp.enqueue", "加入追问队列")}
										onClick={onSend}
									>
										<ArrowUp size={16} strokeWidth={2} />
									</IconButton>
								) : null}
								<IconButton
									variant="danger"
									size="md"
									shape="pill"
									className="inno-composer-stop border-0 bg-inno-danger text-white shadow-inno-soft enabled:hover:bg-inno-danger enabled:hover:text-white enabled:hover:shadow-inno-soft active:enabled:scale-[0.97]"
									title={t("chat.stopGeneration")}
									aria-label={t("chat.stopGeneration")}
									onClick={onStop}
								>
									<Square size={15} />
								</IconButton>
							</>
						) : (
							<IconButton
								variant="primary"
								size={conversationMode ? "sm" : "md"}
								shape="pill"
								className={`inno-composer-send border-0 shadow-none active:enabled:scale-[0.97] disabled:cursor-not-allowed disabled:shadow-none ${conversationMode ? "bg-[var(--inno-send-bg)] text-[var(--inno-send-fg)] enabled:hover:bg-[var(--inno-send-bg-hover)] enabled:hover:text-[var(--inno-send-fg)] enabled:hover:shadow-[0_1px_2px_rgba(15,23,42,0.1)] disabled:bg-inno-surface-muted disabled:text-inno-text-muted" : "bg-[var(--inno-welcome-send-bg)] text-[var(--inno-welcome-send-fg)] enabled:hover:bg-[var(--inno-welcome-send-bg-hover)] enabled:hover:text-[var(--inno-welcome-send-fg)] disabled:bg-[var(--inno-welcome-send-bg)] disabled:text-[var(--inno-welcome-send-fg)] disabled:opacity-45"} ${sendDisabled ? "is-disabled" : ""}`}
								title={t("chat.send")}
								aria-label={t("chat.send")}
								disabled={sendDisabled}
								onClick={onSend}
							>
								<ArrowUp size={conversationMode ? 16 : 18} strokeWidth={2} />
							</IconButton>
						)}
					</div>
				</div>
				{!conversationMode ? <div className="inno-composer-rim-glow" aria-hidden="true" /> : null}
			</div>
			</PopoverAnchor>
			{slashPalette ?? actionMenu}
			</Popover>
		</div>
	);
}
