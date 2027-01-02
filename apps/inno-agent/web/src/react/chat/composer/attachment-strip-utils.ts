import { getDesktopBridge } from "../../../platform/desktop-bridge.js";
import { resolvePreviewTabIconKind, type WorkspaceFileIconKind } from "../../workspace-tab-icons.js";
import { countTextLines, type PendingPasteBlock, type PendingUpload, type PreparedInlineImage } from "../composer-utils.js";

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

export function openLocalUpload(item: PendingUpload) {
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
}

export type AttachmentTintKey = "blue" | "teal" | "purple" | "orange" | "pink" | "neutral";

const TINTS: Record<WorkspaceFileIconKind, AttachmentTintKey> = {
	doc: "blue", md: "blue", sheet: "teal", note: "teal", image: "teal",
	code: "purple", slide: "orange", pdf: "pink", file: "neutral",
};

export type ComposerAttachmentItem =
	| {
		kind: "upload";
		key: string;
		uploadId: number;
		uploadIndex: number;
		item: PendingUpload;
		bytes?: number;
		iconKind: WorkspaceFileIconKind;
		tint: AttachmentTintKey;
		unknownExtBadge?: string;
		draggable: boolean;
	}
	| {
		kind: "inline-image";
		key: string;
		imageId?: number;
		imageIndex: number;
		item: PreparedInlineImage;
		bytes: number;
		tint: "teal";
		draggable: false;
	}
	| {
		kind: "paste";
		key: string;
		block: PendingPasteBlock;
		title: string;
		charCount: number;
		lineCount: number;
		tint: "purple";
		draggable: false;
	};

export function attachmentTitle(entry: ComposerAttachmentItem) {
	if (entry.kind === "paste") return entry.title;
	return entry.kind === "upload" ? entry.item.fileName : entry.item.name;
}

function extensionBadge(name: string) {
	const match = /\.(?:tar\.)?([a-z0-9][a-z0-9_+-]{0,3})$/i.exec(name);
	return match && match.index > 0 ? match[1].toUpperCase() : undefined;
}

export function projectAttachments(
	uploads: readonly PendingUpload[],
	images: readonly PreparedInlineImage[],
	blocks: readonly PendingPasteBlock[],
	sizes: ReadonlyMap<string, number | undefined>,
	fallbackTitle: string,
): ComposerAttachmentItem[] {
	const buckets: Record<PendingUpload["status"], ComposerAttachmentItem[]> = { failed: [], uploading: [], ready: [] };
	uploads.forEach((item, uploadIndex) => {
		const iconKind = resolvePreviewTabIconKind(item.fileName);
		buckets[item.status].push({
			kind: "upload", key: `upload:${item.id}`, uploadId: item.id, uploadIndex, item,
			bytes: item.source === "workspace" ? sizes.get(item.path) : item.file?.size,
			iconKind, tint: TINTS[iconKind], draggable: item.status === "ready",
			unknownExtBadge: iconKind === "file" ? extensionBadge(item.fileName) : undefined,
		});
	});
	const results = [...buckets.failed, ...buckets.uploading, ...buckets.ready];
	images.forEach((item, imageIndex) => results.push({
		kind: "inline-image", key: `image:${item.id ?? `idx-${imageIndex}`}`,
		imageId: item.id, imageIndex, item, bytes: Math.floor(item.data.length * 3 / 4),
		tint: "teal", draggable: false,
	}));
	blocks.forEach((block) => results.push({
		kind: "paste", key: `paste:${block.id}`, block,
		title: block.text.trimStart().split(/\r|\n/, 1)[0].trimEnd().slice(0, 120) || fallbackTitle,
		charCount: block.text.length, lineCount: countTextLines(block.text), tint: "purple", draggable: false,
	}));
	return results;
}

export function computeVisibleAttachmentCount({ containerWidth, totalCount, compact }: {
	containerWidth: number;
	totalCount: number;
	compact: boolean;
}) {
	if (containerWidth <= 0) return Math.min(4, totalCount);
	const minCardWidth = compact ? 132 : 142;
	const gap = compact ? 6 : 7;
	const moreWidth = compact ? 44 : 46;
	const fullFit = Math.max(1, Math.floor((containerWidth + gap) / (minCardWidth + gap)));
	if (totalCount <= fullFit) return totalCount;
	return Math.max(1, Math.floor((containerWidth - moreWidth) / (minCardWidth + gap)));
}
