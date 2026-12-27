import { useCallback, useEffect, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import type { TFunction } from "i18next";
import { useWorkspaceStore } from "../../stores/workspace-store.js";
import { DEFAULT_UPLOAD_MAX_LABEL, getOversizedFiles } from "../../utils/upload-limits.js";
import { filesFromDataTransfer } from "./workspace-file-utils.js";

export interface UseWorkspaceTreeDragUploadParams {
	t: TFunction;
	selectedParentPath: () => string;
}

export function useWorkspaceTreeDragUpload({ t, selectedParentPath }: UseWorkspaceTreeDragUploadParams) {
	const [isDragOver, setIsDragOver] = useState(false);
	const [uploadError, setUploadError] = useState("");
	const uploadErrorTimerRef = useRef<number | null>(null);

	useEffect(() => () => {
		if (uploadErrorTimerRef.current !== null) window.clearTimeout(uploadErrorTimerRef.current);
	}, []);

	const showUploadError = useCallback((message: string) => {
		if (uploadErrorTimerRef.current !== null) window.clearTimeout(uploadErrorTimerRef.current);
		setUploadError(message);
		uploadErrorTimerRef.current = window.setTimeout(() => {
			uploadErrorTimerRef.current = null;
			setUploadError("");
		}, 2200);
	}, []);

	const clearUploadError = useCallback(() => {
		if (uploadErrorTimerRef.current !== null) {
			window.clearTimeout(uploadErrorTimerRef.current);
			uploadErrorTimerRef.current = null;
		}
		setUploadError("");
	}, []);

	const filterUploadFiles = useCallback((files: File[]): File[] => {
		const oversized = getOversizedFiles(files);
		if (oversized.length > 0) {
			showUploadError(t("files.uploadTooLarge", "有 {{count}} 个文件超过 {{limit}} 上限，未上传。", {
				count: oversized.length,
				limit: DEFAULT_UPLOAD_MAX_LABEL,
			}));
		} else {
			clearUploadError();
		}
		return files.filter((file) => !oversized.includes(file));
	}, [clearUploadError, showUploadError, t]);

	const handleSkillUploadChange = useCallback((e: ChangeEvent<HTMLInputElement>) => {
		const files = e.target.files;
		if (files?.length) {
			for (const file of filterUploadFiles(Array.from(files))) {
				void useWorkspaceStore.getState().uploadSkillPackage(file);
			}
			e.target.value = "";
		}
	}, [filterUploadFiles]);

	/** Only true when dragging files from OS (not internal react-dnd tree drags). */
	const isExternalFileDrag = useCallback((e: DragEvent) => {
		return Array.from(e.dataTransfer?.types ?? []).includes("Files")
			|| Array.from(e.dataTransfer?.items ?? []).some((item) => item.kind === "file");
	}, []);

	const handleDragOver = useCallback((e: DragEvent) => {
		if (!isExternalFileDrag(e)) return;
		e.preventDefault();
		e.dataTransfer.dropEffect = "copy";
		const oversized = getOversizedFiles(filesFromDataTransfer(e.dataTransfer));
		if (oversized.length > 0) {
			if (uploadErrorTimerRef.current !== null) {
				window.clearTimeout(uploadErrorTimerRef.current);
				uploadErrorTimerRef.current = null;
			}
			setUploadError(t("files.uploadTooLarge", "有 {{count}} 个文件超过 {{limit}} 上限，未上传。", {
				count: oversized.length,
				limit: DEFAULT_UPLOAD_MAX_LABEL,
			}));
		} else if (uploadError) {
			clearUploadError();
		}
		setIsDragOver(true);
	}, [clearUploadError, isExternalFileDrag, t, uploadError]);

	const handleDragLeave = useCallback((e: DragEvent) => {
		if (!isExternalFileDrag(e)) return;
		e.preventDefault();
		setIsDragOver(false);
		clearUploadError();
	}, [clearUploadError, isExternalFileDrag]);

	const handleDrop = useCallback((e: DragEvent) => {
		if (!isExternalFileDrag(e)) return;
		e.preventDefault();
		e.stopPropagation();
		setIsDragOver(false);
		const droppedFiles = filesFromDataTransfer(e.dataTransfer);
		if (droppedFiles.length > 0) {
			const files = filterUploadFiles(droppedFiles);
			if (files.length > 0) void useWorkspaceStore.getState().uploadFiles(selectedParentPath(), files);
		} else {
			clearUploadError();
		}
	}, [clearUploadError, selectedParentPath, isExternalFileDrag, filterUploadFiles]);

	return {
		isDragOver,
		uploadError,
		handleSkillUploadChange,
		handleDragOver,
		handleDragLeave,
		handleDrop,
	};
}
