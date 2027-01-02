import { useCallback, type MutableRefObject, type RefObject, type SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import type { SlashCommandItem } from "../../../api/commands.js";
import { branchSessionBeforeMessage, type CreateSessionInput } from "../../../api/sessions.js";
import { uploadWorkspaceFileWithProgress } from "../../../api/workspace.js";
import { useChatStore } from "../../../stores/chat-store.js";
import { useSessionsStore } from "../../../stores/sessions-store.js";
import { useWorkspaceStore } from "../../../stores/workspace-store.js";
import type { AttachmentRef, ChatAttachments, ChatMessage, CommandReference } from "../../../types/chat.js";
import {
	countCommandOccurrencesBefore,
	findAgentCommandRanges,
	hasAnyAttachments,
	normalizeUserMessageContent,
} from "../../../utils/user-message-segments.js";
import { promptConfirm } from "../../ui/index.js";
import { clearPendingQuestionDismiss, markPendingQuestionDismiss } from "../QuestionPrimitives.js";
import { pendingUploadId, type PendingPasteBlock, type PendingUpload, type PreparedInlineImage } from "../composer-utils.js";
import type { SmartInputEngine } from "../smart-input/engine.js";
import { kindFromName } from "../smart-input/kinds.js";
import { rememberWsChoice, type WsMode } from "../useChatWorkspace.js";
import { notifyRuntime, pendingUploadsFromRefs, syncComposerDraftState, type ComposerRuntime } from "./composer-runtime.js";
import { hasOptimizableText } from "./usePromptAssist.js";

function ownsComposer(sessionId: string): boolean {
	return useSessionsStore.getState().currentSessionId === sessionId;
}

export interface UseComposerSubmissionOptions {
	runtime: ComposerRuntime;
	inputRef: RefObject<HTMLTextAreaElement | null>;
	engineRef: MutableRefObject<SmartInputEngine | null>;
	isUploadingRef: MutableRefObject<boolean>;
	currentSessionId: string | null;
	isWelcome: boolean;
	chatIsSending: boolean;
	isUploading: boolean;
	uploadWorkspaceId: string | undefined | null;
	wsMode: WsMode;
	wsExistingId: string;
	uploads: PendingUpload[];
	inlineImages: PreparedInlineImage[];
	pasteBlocks: PendingPasteBlock[];
	smartInputEnabled: boolean;
	allowAgentCommands: boolean;
	allowMcpKeywords?: boolean;
	slashCommands?: readonly SlashCommandItem[];
	buildSessionInput: () => CreateSessionInput | { __error: string };
	onWsError: (error: string) => void;
	onPinBottomForSend: () => void;
	setUploads: (action: SetStateAction<PendingUpload[]>) => void;
	setInlineImages: (action: SetStateAction<PreparedInlineImage[]>) => void;
	setPasteBlocks: (action: SetStateAction<PendingPasteBlock[]>) => void;
	setIsUploading: (action: SetStateAction<boolean>) => void;
	setDraftValue: (value: string) => void;
	setDraftHasContent?: (hasContent: boolean) => void;
	setCanOptimizeDraft?: (canOptimize: boolean) => void;
	onDraftMutated?: () => void;
	resizeInput: () => void;
	showSmartToast: (message: string, error?: boolean) => void;
}

export function useComposerSubmission({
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
	allowAgentCommands,
	allowMcpKeywords = true,
	slashCommands = [],
	buildSessionInput,
	onWsError,
	onPinBottomForSend,
	setUploads,
	setInlineImages,
	setPasteBlocks,
	setIsUploading,
	setDraftValue,
	setDraftHasContent,
	setCanOptimizeDraft,
	onDraftMutated,
	resizeInput,
	showSmartToast,
}: UseComposerSubmissionOptions) {
	const { t } = useTranslation();
	const draftRef = runtime.draftRef;
	const editTargetRef = runtime.editTargetRef;

	const clearComposerInput = useCallback(() => {
		// Return failed uploads from live SmartInput slots before clearing them.
		engineRef.current?.postSendCleanup();
		runtime.draftRef.current = "";
		// Publish the cleared draft and remaining failed files together. The
		// runtime listener measures the input once when the reset epoch changes.
		if (runtime.pasteBlocks.length) runtime.pasteBlocks = [];
		if (runtime.inlineImages.length) runtime.inlineImages = [];
		if (runtime.uploads.length) runtime.uploads = runtime.uploads.filter((entry) => entry.status === "failed");
		runtime.stashedSlotsRef.current = [];
		runtime.draftResetEpoch += 1;
		if (inputRef.current) inputRef.current.value = "";
		// Repaint the mirror only after clearing ta.value so same-session clears
		// never leave residual text or raw PUA slot tokens in the overlay.
		engineRef.current?.syncNow();
		notifyRuntime(runtime);
	}, [engineRef, inputRef, runtime]);

	const handleEditFollowUp = useCallback((id: string) => {
		if (!currentSessionId) return;
		const item = useChatStore.getState().popFollowUpForEdit(currentSessionId, id);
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
				id: pendingUploadId(),
				name: `image-${idx + 1}`,
				data: img.data,
				mimeType: img.mimeType,
				previewUrl: `data:${img.mimeType};base64,${img.data}`,
			})),
		);
		const engine = smartInputEnabled ? engineRef.current : null;
		const bindings = item.attachments?.bindings ?? [];
		const sessionRefs = item.attachments?.sessionRefs ?? [];
		const mcpRefs = item.attachments?.mcpRefs ?? [];
		const commandRefs = item.attachments?.commandRefs ?? [];
		const bindingFiles = bindings.flatMap((binding) => binding.files);
		const unplacedBindings = engine
			? engine.restoreBindings(bindings, {
				sessionRefs,
				mcpRefs: allowMcpKeywords ? mcpRefs : undefined,
				commandRefs: allowAgentCommands ? commandRefs : undefined,
				restoreAgentCommands: allowAgentCommands,
			})
			: bindingFiles;
		const looseFiles = engine
			? [...(item.attachments?.loose ?? []), ...unplacedBindings]
			: [...bindingFiles, ...(item.attachments?.loose ?? [])];
		setUploads(pendingUploadsFromRefs(looseFiles));
		engineRef.current?.syncNow();
		resizeInput();
	}, [allowAgentCommands, allowMcpKeywords, currentSessionId, engineRef, inputRef, resizeInput, runtime, setInlineImages, setUploads, smartInputEnabled]);

	const handleRemoveFollowUp = useCallback((id: string) => {
		if (!currentSessionId) return;
		useChatStore.getState().removeFollowUp(currentSessionId, id);
	}, [currentSessionId]);

	const handleReorderFollowUps = useCallback((orderedIds: string[]) => {
		if (!currentSessionId) return;
		useChatStore.getState().reorderFollowUps(currentSessionId, orderedIds);
	}, [currentSessionId]);

	const handleResumeFollowUps = useCallback(() => {
		if (!currentSessionId) return;
		useChatStore.getState().resumeFollowUps(currentSessionId);
	}, [currentSessionId]);

	const handleClearFollowUps = useCallback(() => {
		if (!currentSessionId) return;
		useChatStore.getState().clearFollowUps(currentSessionId);
	}, [currentSessionId]);

	const handleSteerFollowUp = useCallback((id: string) => {
		if (!currentSessionId) return;
		const liveQuestion = useChatStore.getState().pendingQuestion;
		const liveQuestionId = liveQuestion && !liveQuestion.restored && liveQuestion.sessionId === currentSessionId
			? liveQuestion.questionId
			: null;
		if (liveQuestionId) markPendingQuestionDismiss(liveQuestionId);
		void useChatStore.getState().steerFollowUp(currentSessionId, id).then((ok) => {
			if (ok) {
				showSmartToast(
					liveQuestionId
						? t("chat.followUp.steeredQuestionToast", "已取消问卷，Agent 将按你的自由回复继续")
						: t("chat.followUp.steeredToast", "已注入当前回复，Agent 将在下一步调整方向"),
				);
			} else {
				if (liveQuestionId) clearPendingQuestionDismiss(liveQuestionId);
				showSmartToast(t("chat.followUp.steerFailed", "当前回复已结束或暂不可插话，已保留在队列中"), true);
			}
		});
	}, [currentSessionId, showSmartToast, t]);

	/**
	 * Shared attachment & smart-bubble upload pipeline used by normal sends,
	 * queued follow-ups, and live mid-turn steers so attachments/bindings/session
	 * references are never dropped while a turn is streaming.
	 */
	const prepareOutgoingAttachments = useCallback(async (params: {
		sessionId: string;
		targetWorkspaceId: string | undefined;
		pendingUploads: PendingUpload[];
		outgoing: ReturnType<SmartInputEngine["buildOutgoing"]> | null;
		fallbackEngine: SmartInputEngine | null;
		promptText: string;
	}): Promise<{
		attachments: ChatAttachments | undefined;
		hasFileAttachments: boolean;
		skippedTotal: number;
	}> => {
		const { targetWorkspaceId, pendingUploads, outgoing, fallbackEngine } = params;
		const initialWorkspaceId = useWorkspaceStore.getState().activeWorkspaceId;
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
		const currentEngine = () => runtime.engineRef.current ?? (ownsComposer(params.sessionId) ? engineRef.current : null) ?? fallbackEngine;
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

		if (ownsComposer(params.sessionId) && initialWorkspaceId === useWorkspaceStore.getState().activeWorkspaceId
			&& (loose.length > 0 || uploadedForBindings.length > 0)) {
			// Refresh the sidebar file tree for newly uploaded attachments without
			// auto-opening the preview-only right workspace panel (which would render blank).
			const normalizedWorkspaceId = targetWorkspaceId ?? null;
			if (useWorkspaceStore.getState().activeWorkspaceId !== normalizedWorkspaceId) {
				await useWorkspaceStore.getState().setActiveWorkspace(normalizedWorkspaceId);
			} else {
				await useWorkspaceStore.getState().loadTree();
			}
		}

		const activeEngine = currentEngine();
		const bindings = activeEngine && outgoing
			? activeEngine.finalizeBindings(outgoing.readyBindings, uploadedForBindings)
			: [];
		const sessionRefs = outgoing?.sessionRefs ?? [];
		const mcpRefs = outgoing?.mcpRefs ?? [];
		const commandRefs: CommandReference[] = [...(outgoing?.commandRefs ?? [])];
		const trimmedPrompt = params.promptText.trim();
		if (trimmedPrompt) {
			const allowedCommands = new Set<string>();
			for (const cmd of slashCommands) {
				if (cmd.source === "extension" && cmd.webSafe !== true) continue;
				const normalized = cmd.name.trim().replace(/^\/+/, "");
				if (normalized) allowedCommands.add(normalized);
			}
			const seenCommandKeys = new Set(commandRefs.map((ref) => `${ref.word}#${ref.wordIndex}`));
			for (const range of findAgentCommandRanges(trimmedPrompt, { allowedCommands })) {
				const wordIndex = countCommandOccurrencesBefore(trimmedPrompt, range.raw, range.start);
				const key = `${range.raw}#${wordIndex}`;
				if (seenCommandKeys.has(key)) continue;
				seenCommandKeys.add(key);
				commandRefs.push({ command: range.command, word: range.raw, wordIndex });
			}
		}
		const attachments: ChatAttachments | undefined = (bindings.length > 0 || loose.length > 0 || sessionRefs.length > 0 || mcpRefs.length > 0 || commandRefs.length > 0)
			? {
				bindings,
				loose,
				...(sessionRefs.length > 0 ? { sessionRefs } : {}),
				...(mcpRefs.length > 0 ? { mcpRefs } : {}),
				...(commandRefs.length > 0 ? { commandRefs } : {}),
			}
			: undefined;
		const hasFileAttachments = Boolean(
			attachments && (
				attachments.loose.length > 0
				|| attachments.bindings.some((binding) => binding.files.length > 0)
			),
		);
		const skippedTotal = failedNames.length + engineSkipped + (outgoing?.skippedCount ?? 0);
		return { attachments, hasFileAttachments, skippedTotal };
	}, [engineRef, runtime, setUploads, slashCommands, t]);

	const handleSteerFromComposer = useCallback(() => {
		if (!chatIsSending || isWelcome || !currentSessionId || isUploading) return;
		const engine = engineRef.current;
		const outgoing = engine ? engine.buildOutgoing() : null;
		const rawValue = outgoing ? outgoing.visibleText : inputRef.current?.value ?? draftRef.current;
		const input = [rawValue.trim(), ...pasteBlocks.map((block) => block.text.trim())].filter(Boolean).join("\n\n");
		if (!input && uploads.length === 0 && inlineImages.length === 0) return;

		const pendingUploads = [...uploads];
		const pendingImages = [...inlineImages];
		const targetWorkspaceId = useWorkspaceStore.getState().activeWorkspaceId ?? uploadWorkspaceId ?? undefined;

		void (async () => {
			setIsUploading(true);
			try {
				const { attachments, hasFileAttachments, skippedTotal } = await prepareOutgoingAttachments({
					sessionId: currentSessionId,
					targetWorkspaceId,
					pendingUploads,
					outgoing,
					fallbackEngine: engine,
					promptText: input,
				});
				if (!ownsComposer(currentSessionId)) return;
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
				const liveQuestion = useChatStore.getState().pendingQuestion;
				const liveQuestionId = liveQuestion && !liveQuestion.restored && liveQuestion.sessionId === currentSessionId
					? liveQuestion.questionId
					: null;
				if (liveQuestionId) markPendingQuestionDismiss(liveQuestionId);
				const ok = await useChatStore.getState().steerCurrentTurn(messageContent, imagesForSteer, attachments, currentSessionId);
				if (!ownsComposer(currentSessionId)) {
					if (liveQuestionId) clearPendingQuestionDismiss(liveQuestionId);
					return;
				}
				if (ok) {
					clearComposerInput();
					if (skippedTotal > 0) {
						showSmartToast(t("chat.smartInput.uploadSkippedCount", "有 {{count}} 个文件未上传成功，未随消息发送，已回到附件栏可重试", { count: skippedTotal }), true);
					} else {
						showSmartToast(
							liveQuestionId
								? t("chat.followUp.steeredQuestionToast", "已取消问卷，Agent 将按你的自由回复继续")
								: t("chat.followUp.steeredToast", "已注入当前回复，Agent 将在下一步调整方向"),
						);
					}
				} else {
					if (liveQuestionId) clearPendingQuestionDismiss(liveQuestionId);
					// Fall back to queueing so user input and prepared attachments are never dropped.
					const queued = useChatStore.getState().enqueueFollowUp(currentSessionId, {
						prompt: messageContent,
						images: imagesForSteer,
						attachments,
					});
					if (queued) {
						clearComposerInput();
						showSmartToast(t("chat.followUp.steerFallbackQueued", "当前暂不可直接插话，已自动加入追问队列"));
					}
				}
			} catch (error) {
				onWsError(error instanceof Error ? error.message : t("chat.errCreateSession"));
			} finally {
				setIsUploading(false);
			}
		})();
	}, [chatIsSending, isWelcome, currentSessionId, isUploading, engineRef, inputRef, draftRef, pasteBlocks, uploads, inlineImages, uploadWorkspaceId, prepareOutgoingAttachments, clearComposerInput, setIsUploading, showSmartToast, onWsError, t]);

	const handleSend = useCallback(() => {
		const engine = engineRef.current;
		const outgoing = engine ? engine.buildOutgoing() : null;
		const rawValue = outgoing ? outgoing.visibleText : inputRef.current?.value ?? draftRef.current;
		const input = [rawValue.trim(), ...pasteBlocks.map((block) => block.text.trim())].filter(Boolean).join("\n\n");
		if ((!input && uploads.length === 0 && inlineImages.length === 0) || isUploading) return;

		const resetComposer = () => {
			runtime.draftRef.current = "";
			runtime.pasteBlocks = [];
			// Clear stashed slots on the originating runtime even if the composer
			// unmounted during the welcome -> session transition.
			runtime.stashedSlotsRef.current = [];
			runtime.draftResetEpoch += 1;
			notifyRuntime(runtime);
		};

		// While the current session is actively streaming, Enter queues a local
		// follow-up capsule (uploading any pending attachments first so nothing is lost).
		if (chatIsSending) {
			if (isWelcome || !currentSessionId) return;
			const pendingUploads = [...uploads];
			const pendingImages = [...inlineImages];
			const targetWorkspaceId = useWorkspaceStore.getState().activeWorkspaceId ?? uploadWorkspaceId ?? undefined;
			void (async () => {
				setIsUploading(true);
				try {
					const { attachments, hasFileAttachments, skippedTotal } = await prepareOutgoingAttachments({
						sessionId: currentSessionId,
						targetWorkspaceId,
						pendingUploads,
						outgoing,
						fallbackEngine: engine,
						promptText: input,
					});
					if (!ownsComposer(currentSessionId)) return;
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
					const queued = useChatStore.getState().enqueueFollowUp(currentSessionId, {
						prompt: messageContent,
						images: imagesForFollowUp,
						attachments,
					});
					if (!queued) {
						showSmartToast(t("chat.followUp.queueFull", "追问队列已满（最多 5 条）"), true);
						return;
					}
					clearComposerInput();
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
					targetSessionId = await useSessionsStore.getState().createSessionWith(wsInput);
					if (!targetSessionId) return;
				}
				if (!targetSessionId || !ownsComposer(targetSessionId)) return;

				const targetWorkspaceId = useWorkspaceStore.getState().activeWorkspaceId ?? uploadWorkspaceId ?? undefined;
				const { attachments, hasFileAttachments, skippedTotal } = await prepareOutgoingAttachments({
					sessionId: targetSessionId,
					targetWorkspaceId,
					pendingUploads,
					outgoing,
					fallbackEngine: engine,
					promptText: input,
				});
				if (!ownsComposer(targetSessionId) || useChatStore.getState().isSending) return;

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
					if (!useChatStore.getState().messages.some((message) => message.entryId === editTarget.entryId && message.role === "user")) {
						throw new Error(t("chat.editTargetMissing"));
					}
					await branchSessionBeforeMessage(editTarget.sessionId, editTarget.entryId);
					if (!ownsComposer(targetSessionId) || useChatStore.getState().isSending) return;
					if (!useChatStore.getState().branchBefore(editTarget.entryId)) throw new Error(t("chat.editTargetMissing"));
					editTargetRef.current = null;
				} else if (editTarget) {
					editTargetRef.current = null;
				}

				// Do not clear a draft until dismissal succeeds and the original view still owns it.
				const question = useChatStore.getState().pendingQuestion;
				if (question) {
					if (question.sessionId !== targetSessionId) return;
					markPendingQuestionDismiss(question.questionId);
					const dismissed = await useChatStore.getState().dismissQuestion(question.questionId);
					if (!dismissed || !ownsComposer(targetSessionId) || useChatStore.getState().isSending || useChatStore.getState().pendingQuestion) {
						clearPendingQuestionDismiss(question.questionId);
						return;
					}
				}
				const activeEngine = runtime.engineRef.current ?? engineRef.current ?? engine;
				activeEngine?.postSendCleanup();
				resetComposer();
				// Re-sync after resetComposer() clears ta.value via syncFromRuntime;
				// detached engines (welcome -> session transition) early-return safely.
				activeEngine?.syncNow();
				setUploads((current) => current.filter((entry) => entry.status === "failed"));
				setInlineImages([]);
				onWsError("");
				if (skippedTotal > 0) {
					showSmartToast(t("chat.smartInput.uploadSkippedCount", "有 {{count}} 个文件未上传成功，未随消息发送，已回到附件栏可重试", { count: skippedTotal }), true);
				}
				useSessionsStore.getState().showPendingSession(targetSessionId, messageContent);
				void useChatStore.getState().send(messageContent, imagesToSend, targetSessionId, attachments);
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
		draftRef,
		editTargetRef,
		engineRef,
		inlineImages,
		inputRef,
		isUploading,
		isWelcome,
		onPinBottomForSend,
		onWsError,
		pasteBlocks,
		prepareOutgoingAttachments,
		runtime,
		setInlineImages,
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
		setDraftHasContent?.(text.trim().length > 0);
		setCanOptimizeDraft?.(hasOptimizableText(text));
		onDraftMutated?.();
		syncComposerDraftState(runtime);
		const el = inputRef.current;
		if (el) {
			el.value = text;
			el.focus({ preventScroll: true });
			engineRef.current?.syncNow();
			resizeInput();
		}
	}, [draftRef, engineRef, inputRef, onDraftMutated, resizeInput, runtime, setCanOptimizeDraft, setDraftHasContent, setDraftValue]);

	const loadMessageForEdit = useCallback((message: ChatMessage) => {
		if (useChatStore.getState().isSending || useChatStore.getState().pendingQuestion || isUploadingRef.current) return;
		const sessionId = currentSessionId;
		const entryId = message.entryId;
		if (!sessionId || !entryId) return;
		const normalizedContent = normalizeUserMessageContent(message.content);
		const attachments = message.attachments;
		const bindings = attachments?.bindings ?? [];
		const sessionRefs = attachments?.sessionRefs ?? [];
		const mcpRefs = attachments?.mcpRefs ?? [];
		const commandRefs = attachments?.commandRefs ?? [];
		const bindingFiles = bindings.flatMap((binding) => binding.files);
		const hasAttachments = hasAnyAttachments(attachments);
		if (!normalizedContent && !hasAttachments) return;
		const currentDraft = inputRef.current?.value ?? draftRef.current;
		const applyEdit = () => {
			runtime.draftResetEpoch += 1;
			editTargetRef.current = { sessionId, entryId };
			setInlineImages([]);
			setPasteBlocks([]);

			setComposerText(normalizedContent);
			const engine = smartInputEnabled ? engineRef.current : null;
			const unplacedBindings = engine
				? engine.restoreBindings(bindings, {
					sessionRefs,
					mcpRefs: allowMcpKeywords ? mcpRefs : undefined,
					commandRefs: allowAgentCommands ? commandRefs : undefined,
					restoreAgentCommands: allowAgentCommands,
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
	}, [allowAgentCommands, allowMcpKeywords, currentSessionId, draftRef, editTargetRef, engineRef, inputRef, isUploadingRef, runtime, setComposerText, setInlineImages, setPasteBlocks, setUploads, showSmartToast, smartInputEnabled, t]);

	return {
		clearComposerInput,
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
	};
}
