import { useCallback, useState, type ChangeEvent, type ClipboardEvent, type RefObject, type SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import { DEFAULT_UPLOAD_MAX_BYTES, DEFAULT_UPLOAD_MAX_LABEL, getOversizedFiles } from "../../../utils/upload-limits.js";
import {
	countTextLines,
	isLargeTextPaste,
	localPendingUpload,
	prepareInlineImage,
	type PendingPasteBlock,
	type PendingUpload,
	type PreparedInlineImage,
} from "../composer-utils.js";
import { pushNotice } from "../../ui/index.js";
import type { SmartInputEngine } from "../smart-input/engine.js";
import type { ComposerAttachmentItem } from "./attachment-strip-utils.js";
import { notifyRuntime, type ComposerRuntime } from "./composer-runtime.js";

function foldableStats(text: string) {
	if (!isLargeTextPaste(text) || /[\uE000-\uF8FF]/.test(text)) return null;
	return { chars: text.length, lines: countTextLines(text) };
}

function restoreAt<T>(items: T[], index: number, item: T) {
	return [...items.slice(0, index), item, ...items.slice(index)];
}

function moveFirst<T>(items: T[], item: T) {
	if (items[0] === item || !items.includes(item)) return items;
	return [item, ...items.filter((candidate) => candidate !== item)];
}

export interface UseComposerAttachmentsOptions {
	runtime: ComposerRuntime;
	engineRef: RefObject<SmartInputEngine | null>;
	inputRef: RefObject<HTMLTextAreaElement | null>;
	setUploads: (action: SetStateAction<PendingUpload[]>) => void;
	setInlineImages: (action: SetStateAction<PreparedInlineImage[]>) => void;
	setPasteBlocks: (action: SetStateAction<PendingPasteBlock[]>) => void;
	onWsError: (error: string) => void;
	showSmartToast: (message: string, error?: boolean) => void;
}

/**
 * Owns file/image staging, clipboard paste handling (files, images, large-text
 * paste cards), and upload chip mutations for ChatComposerSection.
 */
export function useComposerAttachments({
	runtime,
	engineRef,
	inputRef,
	setUploads,
	setInlineImages,
	setPasteBlocks,
	onWsError,
	showSmartToast,
}: UseComposerAttachmentsOptions) {
	const { t } = useTranslation();
	const { pasteBlockIdRef } = runtime;
	const [draftStats, setDraftStats] = useState(() => foldableStats(runtime.draftRef.current));
	const updateDraftStats = useCallback((text: string) => {
		const next = foldableStats(text);
		setDraftStats((prev) => prev?.chars === next?.chars && prev?.lines === next?.lines ? prev : next);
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

	const addImageFiles = useCallback((files: File[]) => {
		const epoch = runtime.draftResetEpoch;
		filterUploadFiles(files).forEach((file) => {
			void prepareInlineImage(file).then((prepared) => {
				if (runtime.draftResetEpoch === epoch) setInlineImages((prev) => [...prev, prepared]);
			});
		});
	}, [filterUploadFiles, runtime, setInlineImages]);

	const addLocalFiles = useCallback((files: File[]) => {
		const accepted = filterUploadFiles(files);
		if (accepted.length === 0) return;
		onWsError("");
		setUploads((current) => [...current, ...accepted.map(localPendingUpload)]);
	}, [filterUploadFiles, onWsError, setUploads]);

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

	const handleFiles = useCallback((event: ChangeEvent<HTMLInputElement>) => {
		const files = Array.from(event.target.files ?? []);
		if (files.length === 0) return;
		addLocalFiles(files);
		event.target.value = "";
	}, [addLocalFiles]);

	function offerUndo(title: string, undo: () => void) {
		const epoch = runtime.draftResetEpoch;
		const input = inputRef.current;
		pushNotice({
			title, scope: "chat", duration: 4000,
			action: {
				label: t("common.undo"),
				onClick: () => {
					// A notice can outlive the mounted session, or a send can replace its draft.
					if (!input || input !== inputRef.current || runtime.draftResetEpoch !== epoch || runtime.isUploading) return;
					undo();
				},
			},
		});
	}

	function retryUpload(id: number) {
		if (!runtime.uploads.some((item) => item.id === id && item.status === "failed")) return;
		setUploads((current) => current.map((item) => item.id === id ? { ...item, status: "ready", pct: 0 } : item));
		showSmartToast(t("chat.attachments.retryQueued"));
	}

	function moveToFront(entry: ComposerAttachmentItem) {
		if (entry.kind === "upload") setUploads((items) => moveFirst(items, entry.item));
		else if (entry.kind === "inline-image") setInlineImages((items) => moveFirst(items, entry.item));
		else setPasteBlocks((items) => moveFirst(items, entry.block));
	}

	function restoreBlock(block: PendingPasteBlock, index: number) {
		setPasteBlocks((items) => items.some((b) => b.id === block.id) ? items : restoreAt(items, index, block));
	}

	function remove(entry: ComposerAttachmentItem) {
		if (runtime.isUploading) return;
		const title = t("chat.attachments.removed");
		if (entry.kind === "upload") {
			const { item, uploadIndex } = entry;
			setUploads((items) => items.filter((other) => other.id !== item.id));
			offerUndo(title, () => setUploads((items) => {
				const exists = items.some((other) => other.id === item.id || sameFile(item, other));
				return exists ? items : restoreAt(items, uploadIndex, item);
			}));
		} else if (entry.kind === "inline-image") {
			const { item, imageIndex } = entry;
			setInlineImages((items) => items.filter((other) => other !== item));
			offerUndo(title, () => setInlineImages((items) => items.some((other) => sameImage(item, other))
				? items : restoreAt(items, imageIndex, item)));
		} else {
			const index = runtime.pasteBlocks.indexOf(entry.block);
			setPasteBlocks((items) => items.filter((block) => block.id !== entry.block.id));
			offerUndo(title, () => restoreBlock(entry.block, index));
		}
	}

	function clearAll() {
		if (runtime.isUploading) return;
		const { uploads, inlineImages, pasteBlocks } = runtime;
		// Publish the three arrays atomically so the sidebar never sees a partial restore.
		runtime.uploads = [];
		runtime.inlineImages = [];
		runtime.pasteBlocks = [];
		notifyRuntime(runtime);
		offerUndo(t("chat.attachments.cleared"), () => {
			runtime.uploads = [...uploads.filter((item) => !runtime.uploads.some((other) => item.id === other.id || sameFile(item, other))), ...runtime.uploads];
			runtime.inlineImages = [...inlineImages.filter((item) => !runtime.inlineImages.some((other) => sameImage(item, other))), ...runtime.inlineImages];
			runtime.pasteBlocks = [...pasteBlocks.filter((block) => !runtime.pasteBlocks.some((other) => other.id === block.id)), ...runtime.pasteBlocks];
			notifyRuntime(runtime);
		});
	}

	function saveText(text: string, block?: PendingPasteBlock) {
		if (!text.trim()) return;
		if (block) {
			setPasteBlocks((items) => items.map((item) => item.id === block.id ? { ...item, text } : item));
		} else {
			const id = pasteBlockIdRef.current++;
			setPasteBlocks((items) => [...items, { id, text }]);
		}
	}

	function syncInput(el: HTMLTextAreaElement) {
		// Reuse the uncontrolled input pipeline for prompt assist, sizing and inline menus.
		el.dispatchEvent(new Event("input", { bubbles: true }));
		engineRef.current?.syncNow();
		el.dispatchEvent(new Event("scroll"));
	}

	function insertText(text: string, block?: PendingPasteBlock) {
		const el = inputRef.current;
		if (!el || runtime.isUploading || !text.trim()) return;
		const { selectionStart: start, selectionEnd: end, value: before } = el;
		// Never replace a selected Smart Input token. Its binding cannot be rebuilt from raw text.
		const replaceEnd = /[\uE000-\uF8FF]/.test(before.slice(start, end)) ? start : end;
		const index = block ? runtime.pasteBlocks.indexOf(block) : -1;
		if (block) setPasteBlocks((items) => items.filter((item) => item.id !== block.id));
		el.setRangeText(text, start, replaceEnd, "end");
		syncInput(el);
		const after = el.value;
		offerUndo(t("chat.attachments.inserted"), () => {
			if (el.value !== after) return;
			el.value = before;
			el.setSelectionRange(start, end);
			if (block) restoreBlock({ ...block, text }, index);
			syncInput(el);
		});
	}

	function foldDraft() {
		const el = inputRef.current;
		if (!el || runtime.isUploading || !draftStats || !foldableStats(el.value)) return;
		const { selectionStart, selectionEnd, value: text } = el;
		const block = { id: pasteBlockIdRef.current++, text };
		setPasteBlocks((items) => [...items, block]);
		el.value = "";
		syncInput(el);
		el.focus({ preventScroll: true });
		offerUndo(t("chat.attachments.folded"), () => {
			if (el.value || !runtime.pasteBlocks.includes(block)) return;
			setPasteBlocks((items) => items.filter((item) => item !== block));
			el.value = text;
			el.setSelectionRange(selectionStart, selectionEnd);
			syncInput(el);
		});
	}

	function insertBubble(item: PendingUpload) {
		const engine = engineRef.current;
		if (!engine || item.status !== "ready" || runtime.isUploading) return;
		setUploads((items) => items.filter((other) => other.id !== item.id));
		engine.insertAttachmentAsBubble({ name: item.fileName, path: item.path, source: item.source, file: item.file });
	}

	return {
		notifyUploadLimitExceeded, addLocalFiles, handlePaste, handleImageFiles, handleFiles,
		draftStats, updateDraftStats, foldDraft,
		actions: { remove, clearAll, moveToFront, retryUpload, saveText, insertText, insertBubble },
	};
}

function sameFile(a: PendingUpload, b: PendingUpload) {
	return a.source === b.source && a.path === b.path && (a.source === "workspace" || a.file === b.file);
}

function sameImage(a: PreparedInlineImage, b: PreparedInlineImage) {
	return a === b || (a.id !== undefined && a.id === b.id);
}

export type AttachmentActions = ReturnType<typeof useComposerAttachments>["actions"];
