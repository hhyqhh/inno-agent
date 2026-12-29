import { useEffect, useState } from "react";
import { RotateCcw, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { getDesktopBridge } from "../../platform/desktop-bridge.js";
import type { PendingUpload } from "./composer-utils.js";
import type { SmartInputRule } from "../../types/settings.js";
import { anyActiveRuleMatches, kindFromName } from "./smart-input/kinds.js";
import {
	ContextMenu,
	type ContextMenuItem,
	IconButton,
} from "../ui/index.js";
import { buildDragFilePanel, hiddenDragImage } from "./smart-input/drag-utils.js";
import { workspaceFileUrl } from "../../api/workspace.js";
import { FileName } from "../FileName.js";
import { FileTypeIcon } from "../FileTypeIcon.js";

const SAFE_BROWSER_BLOB_PREVIEW_MIMES = new Set([
	"image/png",
	"image/jpeg",
	"image/webp",
	"image/gif",
	"image/avif",
	"image/bmp",
	"application/pdf",
	"text/plain",
]);

const ACTIVE_DOCUMENT_EXT_RE = /\.(?:x?html?|svgz?|xml|mhtml?|js|mjs|cjs)$/i;

function canPreviewBlobInBrowserTab(file: File, fileName: string): boolean {
	if (ACTIVE_DOCUMENT_EXT_RE.test(fileName) || ACTIVE_DOCUMENT_EXT_RE.test(file.name)) {
		return false;
	}
	const mime = file.type.split(";", 1)[0].trim().toLowerCase();
	return SAFE_BROWSER_BLOB_PREVIEW_MIMES.has(mime);
}

export interface ChatUploadChipsProps {
	uploads: PendingUpload[];
	onRemove: (index: number) => void;
	/** Re-arm a failed local upload so the next send retries it. */
	onRetry?: (index: number) => void;
	/** Present when smart input is on: right-click "insert as bubble". */
	onInsertAsBubble?: (path: string) => void;
	/** Smart-input rules used to gate "insert as bubble" on the file's format. */
	rules?: SmartInputRule[];
	/** Workspace context used to resolve previews for existing image files. */
	workspaceId?: string;
	/** Open a workspace file in the app's preview panel (click on chip). */
	onOpenWorkspaceFile?: (path: string) => void;
}

function AttachmentImagePreview({ item, workspaceId, dragging }: { item: PendingUpload; workspaceId?: string; dragging: boolean }) {
	const [localUrl, setLocalUrl] = useState<string | null>(null);

	useEffect(() => {
		if (item.source !== "local" || !item.file) {
			setLocalUrl(null);
			return;
		}
		const url = URL.createObjectURL(item.file);
		setLocalUrl(url);
		return () => URL.revokeObjectURL(url);
	}, [item.file, item.source]);

	const src = localUrl ?? (item.source === "workspace" ? workspaceFileUrl(item.path, workspaceId) : null);
	if (!src) return null;
	return (
		<>
			<span className="inno-upload-image-thumb inline-flex h-5 w-5 flex-none items-center justify-center overflow-hidden rounded-lg border border-inno-border bg-inno-surface" aria-hidden="true">
				<img src={src} alt="" decoding="async" className="block h-full w-full object-cover" />
			</span>
			<span
				className={`inno-upload-image-preview pointer-events-none invisible absolute bottom-[calc(100%+8px)] left-1/2 z-[80] flex w-max max-h-[280px] max-w-[min(280px,calc(100vw-32px))] origin-bottom items-center justify-center rounded-xl border border-inno-border bg-inno-surface p-[5px] opacity-0 shadow-[0_10px_30px_rgba(31,35,40,0.2),0_2px_6px_rgba(31,35,40,0.1)] [transform:translate(-50%,6px)_scale(0.96)] transition-[opacity,transform,visibility] duration-[var(--inno-dur-fast)] ease-inno-out ${dragging ? "" : "group-hover/img:visible group-hover/img:opacity-100 group-hover/img:[transform:translate(-50%,0)_scale(1)] group-focus-within/img:visible group-focus-within/img:opacity-100 group-focus-within/img:[transform:translate(-50%,0)_scale(1)]"}`}
				aria-hidden="true"
			>
				<img src={src} alt="" loading="lazy" decoding="async" className="block max-h-[268px] max-w-[268px] rounded-md object-contain" />
			</span>
		</>
	);
}

function createUploadDragImage(item: PendingUpload): HTMLElement {
	// Same shared panel the smart-input follower uses, so drags look identical
	// whether or not smart input is enabled.
	return buildDragFilePanel([{ name: item.fileName }], true);
}

/**
 * Composer attachment row: workspace files attach instantly ("工作区" tag),
 * local files stay local until send time and are then placed in the workspace
 * selected for that send. Chips are draggable onto keyword bubbles and expose
 * a right-click menu when smart input is enabled.
 */
export function ChatUploadChips({ uploads, onRemove, onRetry, onInsertAsBubble, rules, workspaceId, onOpenWorkspaceFile }: ChatUploadChipsProps) {
	const { t } = useTranslation();
	const [menu, setMenu] = useState<{ x: number; y: number; index: number } | null>(null);
	const [draggingId, setDraggingId] = useState<number | null>(null);

	// A drag can remove its source chip before the source element receives
	// dragend (for example when dropping onto a smart-input bubble). Always
	// clear the visual drag state from the window-level lifecycle as well.
	useEffect(() => {
		const clearDragging = () => setDraggingId(null);
		window.addEventListener("dragend", clearDragging, true);
		window.addEventListener("drop", clearDragging, true);
		window.addEventListener("inno-smart-dragend", clearDragging);
		return () => {
			window.removeEventListener("dragend", clearDragging, true);
			window.removeEventListener("drop", clearDragging, true);
			window.removeEventListener("inno-smart-dragend", clearDragging);
		};
	}, []);

	// If the dragged source was unmounted, no event is guaranteed to reach the
	// old element. Stable ids prevent another item from inheriting its opacity;
	// this effect also releases the stale state for the next drag.
	useEffect(() => {
		if (draggingId !== null && !uploads.some((file) => file.id === draggingId)) setDraggingId(null);
	}, [draggingId, uploads]);

	if (uploads.length === 0) return null;

	/**
	 * Click on a chip: local files open with the OS default handler (Electron
	 * shell), workspace files open in the app preview panel. Inner buttons
	 * (remove/retry) handle their own clicks.
	 */
	const openUpload = (item: PendingUpload) => {
		if (item.source === "workspace") {
			onOpenWorkspaceFile?.(item.path);
			return;
		}
		const desktop = getDesktopBridge();
		if (item.file && desktop?.openLocalFile) {
			void desktop.openLocalFile(item.file);
			return;
		}
		// Browser fallback: only open passive, non-scriptable types in a new tab.
		// Same-origin blob: URLs preserve active document MIME types (HTML/SVG)
		// even with "noopener", which would execute scripts in the app's origin.
		// Fall back to a safe file download for everything outside the allowlist.
		if (item.file) {
			const safePreview = canPreviewBlobInBrowserTab(item.file, item.fileName);
			const mime = item.file.type.split(";", 1)[0].trim().toLowerCase();
			const blob = safePreview && mime === "text/plain"
				? new Blob([item.file], { type: "text/plain;charset=utf-8" })
				: item.file;
			const url = URL.createObjectURL(blob);
			if (safePreview) {
				window.open(url, "_blank", "noopener");
				window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
			} else {
				const link = document.createElement("a");
				link.href = url;
				link.download = item.fileName || item.file.name || "attachment";
				link.rel = "noopener";
				link.click();
				window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
			}
		}
	};

	const startPageDrag = (item: PendingUpload) => {
		const detail = { name: item.fileName, path: item.path, source: item.source, file: item.file };
		window.dispatchEvent(new CustomEvent("inno-smart-dragstart", { detail }));
	};
	const activeUpload = menu ? uploads[menu.index] : undefined;
	const canInsertAsBubble = Boolean(activeUpload && onInsertAsBubble && rules && anyActiveRuleMatches(activeUpload.fileName, rules));
	const menuItems: ContextMenuItem[] = activeUpload ? [
		...(canInsertAsBubble ? [{
			label: t("chat.smartInput.insertAsBubble", "插入为气泡"),
			onSelect: () => onInsertAsBubble?.(activeUpload.path),
		}] : []),
		{
			label: t("chat.smartInput.removeAttachment", "移除附件"),
			danger: true,
			onSelect: () => onRemove(menu!.index),
		},
	] : [];

	return (
		<div className="flex flex-wrap gap-1.5">
			{uploads.map((file, index) => {
				const kind = kindFromName(file.fileName);
				const failed = file.status === "failed";
				return (
					<span
						key={file.id}
						draggable
						onDragStart={(event) => {
							const dragImage = createUploadDragImage(file);
							setDraggingId(file.id);
							event.dataTransfer.setData("application/x-inno-file", JSON.stringify({ name: file.fileName, path: file.path, source: file.source }));
							event.dataTransfer.setData("text/plain", `ws:${file.path}`);
							event.dataTransfer.effectAllowed = "copy";
							startPageDrag(file);
							// Smart input renders its own live follower (file panel +
							// drop status); hide the native snapshot so only one panel shows.
							if (document.body.classList.contains("inno-smart-dragging")) {
								event.dataTransfer.setDragImage(hiddenDragImage(), 0, 0);
							} else {
								// Keep the preview above the pointer so it does not cover the
								// attachment row or the smart-input drop feedback.
								event.dataTransfer.setDragImage(dragImage, dragImage.offsetWidth / 2, dragImage.offsetHeight + 2);
							}
							window.setTimeout(() => dragImage.remove(), 0);
						}}
							onDragEnd={() => {
								setDraggingId(null);
							window.dispatchEvent(new CustomEvent("inno-smart-dragend"));
						}}
						onContextMenu={(event) => {
							if (!onInsertAsBubble) return;
							event.preventDefault();
							setMenu({ x: event.clientX, y: event.clientY, index });
						}}
						onClick={(event) => {
							if ((event.target as HTMLElement).closest("button")) return;
							openUpload(file);
						}}
						className={`inno-upload-chip box-border inline-flex h-[30px] min-h-[30px] cursor-grab items-center gap-1.5 border px-2 py-1 text-xs shadow-sm ${
							draggingId === file.id ? "is-dragging cursor-grabbing opacity-50" : ""
						} ${
							kind === "image" ? "inno-upload-image-card group/img relative overflow-visible rounded-xl" : "rounded-full"
						} ${
							failed
								? "border-[var(--inno-danger-border)] bg-[var(--inno-danger-bg)]"
								: "border-[var(--inno-border)] bg-[var(--inno-surface-muted)]"
						}`}
					>
						{kind === "image" ? (
							<AttachmentImagePreview item={file} workspaceId={workspaceId} dragging={draggingId === file.id} />
						) : (
							<FileTypeIcon kind={kind} size={14} />
						)}
						<FileName name={file.fileName} className="min-w-0 max-w-[220px] flex-1 text-[var(--inno-text)]" />
						{file.source === "workspace" ? (
							<span className="text-[length:var(--inno-font-size-micro)] text-[var(--inno-text-subtle)]">{t("chat.smartInput.sourceWorkspace", "工作区")}</span>
						) : failed ? (
							<span className="flex items-center gap-0.5">
								<span className="text-[length:var(--inno-font-size-micro)] text-[var(--inno-danger)]">{t("chat.smartInput.uploadFailed", "失败")}</span>
								{onRetry ? (
									<IconButton
										variant="danger"
										size="compact"
										title={t("chat.smartInput.retryUpload", "重试上传（随下次发送）")}
										aria-label={t("chat.smartInput.retryUpload", "重试上传（随下次发送）")}
										className="inno-smart-retry-btn h-5 rounded text-inno-danger"
										onClick={() => onRetry(index)}
									>
										<RotateCcw size={12} />
									</IconButton>
								) : null}
							</span>
						) : (
							<span className="text-[length:var(--inno-font-size-micro)] text-[var(--inno-text-subtle)]">{t("chat.smartInput.sourceUpload", "本地")}</span>
						)}
						<IconButton
							size="compact"
							title={t("chat.removeUpload")}
							aria-label={t("chat.removeUpload")}
							className="h-5 rounded text-[var(--inno-text-muted)]"
							onClick={() => onRemove(index)}
						>
							<X size={14} />
						</IconButton>
					</span>
				);
			})}
			{menu && activeUpload ? (
				<ContextMenu x={menu.x} y={menu.y} items={menuItems} onClose={() => setMenu(null)} />
			) : null}
		</div>
	);
}
