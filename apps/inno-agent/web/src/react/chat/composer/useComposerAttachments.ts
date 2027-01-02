import { useCallback, type ChangeEvent, type ClipboardEvent, type MutableRefObject, type RefObject, type SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import { DEFAULT_UPLOAD_MAX_BYTES, DEFAULT_UPLOAD_MAX_LABEL, getOversizedFiles } from "../../../utils/upload-limits.js";
import {
	isLargeTextPaste,
	localPendingUpload,
	prepareInlineImage,
	type PendingPasteBlock,
	type PendingUpload,
	type PreparedInlineImage,
} from "../composer-utils.js";
import type { SmartInputEngine } from "../smart-input/engine.js";
import { syncComposerDraftState, type ComposerRuntime } from "./composer-runtime.js";

export interface UseComposerAttachmentsOptions {
	runtime: ComposerRuntime;
	inputRef: RefObject<HTMLTextAreaElement | null>;
	engineRef: MutableRefObject<SmartInputEngine | null>;
	draftRef: MutableRefObject<string>;
	pasteBlockIdRef: MutableRefObject<number>;
	pasteBlocks: PendingPasteBlock[];
	setUploads: (action: SetStateAction<PendingUpload[]>) => void;
	setInlineImages: (action: SetStateAction<PreparedInlineImage[]>) => void;
	setPasteBlocks: (action: SetStateAction<PendingPasteBlock[]>) => void;
	setDraftHasContent: (hasContent: boolean) => void;
	syncSlashDraft: (next: string, caret?: number) => void;
	resizeInput: () => void;
	onWsError: (error: string) => void;
	showSmartToast: (message: string, error?: boolean) => void;
	onDraftMutated?: () => void;
}

/**
 * Owns file/image staging, clipboard paste handling (files, images, large-text
 * paste cards), and upload chip mutations for ChatComposerSection.
 */
export function useComposerAttachments({
	runtime,
	inputRef,
	engineRef,
	draftRef,
	pasteBlockIdRef,
	pasteBlocks,
	setUploads,
	setInlineImages,
	setPasteBlocks,
	setDraftHasContent,
	syncSlashDraft,
	resizeInput,
	onWsError,
	showSmartToast,
	onDraftMutated,
}: UseComposerAttachmentsOptions) {
	const { t } = useTranslation();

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
		onDraftMutated?.();
		syncComposerDraftState(runtime);
		setPasteBlocks((prev) => prev.filter((item) => item.id !== blockId));
		resizeInput();
		engineRef.current?.syncNow();
		el.dispatchEvent(new Event("scroll"));
	}, [draftRef, engineRef, inputRef, onDraftMutated, pasteBlocks, resizeInput, runtime, setDraftHasContent, setPasteBlocks, syncSlashDraft]);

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

	return {
		notifyUploadLimitExceeded,
		addLocalFiles,
		showPasteInTextField,
		handlePaste,
		handleImageFiles,
		removeInlineImage,
		handleFiles,
		retryUpload,
		removeUpload,
	};
}
