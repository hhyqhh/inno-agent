import type { InlineImage } from "../../api/chat.js";
import type { WorkspaceTreeNode } from "../../types/workspace.js";

const PASTE_COLLAPSE_LINES = 20;
const PASTE_COLLAPSE_CHARS = 2000;
const COMPOSER_MIN_LINES = 2;
const COMPOSER_MAX_LINES = 8;

export interface PendingPasteBlock {
	id: number;
	text: string;
}

/**
 * A staged composer attachment. `local` items carry the OS File until send
 * time; `workspace` items reference an existing workspace file and bind/attach instantly.
 */
export interface PendingUpload {
	/** Stable identity for React keys — survives removal of earlier chips. */
	id: number;
	fileName: string;
	/** Workspace-relative path: upload target for local files, existing path for workspace files. */
	path: string;
	/** Present for files selected from the OS; retained for local previews. */
	file?: File;
	source: "local" | "workspace";
	/** Upload lifecycle for local files; workspace items stay "ready". */
	status: "ready" | "uploading" | "failed";
	/** 0-100 upload progress for local files. */
	pct: number;
}

let pendingUploadSeq = 0;

export function localPendingUpload(file: File): PendingUpload {
	return {
		id: ++pendingUploadSeq,
		fileName: file.name,
		path: file.name.replace(/[\\/?%*:|"<>]/g, "_").trim() || `upload-${Date.now()}`,
		file,
		source: "local",
		status: "ready",
		pct: 0,
	};
}

export function workspacePendingUpload(path: string): PendingUpload {
	const name = path.split("/").pop() ?? path;
	return { id: ++pendingUploadSeq, fileName: name, path, source: "workspace", status: "ready", pct: 100 };
}

export function pendingUploadId(): number {
	return ++pendingUploadSeq;
}

/** Flatten a workspace tree into file rows (depth-first, stable order). */
export function flattenWorkspaceFiles(
	node: Pick<WorkspaceTreeNode, "type" | "children">,
	out: Array<{ name: string; path: string; size?: number }> = [],
	limit = 60,
): Array<{ name: string; path: string; size?: number }> {
	for (const child of node.children ?? []) {
		if (out.length >= limit) return out;
		if (child.type === "file") out.push({ name: child.name, path: child.path, size: child.size });
		else if (child.type === "directory" && child.children) {
			flattenWorkspaceFiles(child, out, limit);
		}
	}
	return out;
}

export type PreparedInlineImage = InlineImage & { id?: number; name: string; previewUrl: string };

function parseCssPixels(value: string): number {
	const parsed = Number.parseFloat(value);
	return Number.isFinite(parsed) ? parsed : 0;
}

const composerMeasurements = new WeakMap<
	HTMLTextAreaElement,
	{ value: string; placeholder: string; geometry: string; height: number; minHeight: number; uiScale: string; inlineStyleKey: string }
>();

let coarsePointerMedia: MediaQueryList | null | undefined;
function isCoarseNarrowViewport(): boolean {
	if (typeof window === "undefined" || window.innerWidth > 960) return false;
	if (coarsePointerMedia === undefined) {
		coarsePointerMedia = typeof window.matchMedia === "function"
			? window.matchMedia("(pointer: coarse)")
			: null;
	}
	return Boolean(coarsePointerMedia?.matches);
}

/** Resize using the browser's actual wrapped-text height and keep the caret stable. */
export function resizeComposerTextarea(el: HTMLTextAreaElement): number {
	const previous = composerMeasurements.get(el);
	const uiScale = typeof document !== "undefined" ? (document.documentElement.dataset.uiScale ?? "") : "";
	const inlineStyleKey = [
		el.style.fontSize,
		el.style.lineHeight,
		el.style.padding,
		el.style.paddingTop,
		el.style.paddingBottom,
		el.style.border,
		el.style.borderTopWidth,
		el.style.borderBottomWidth,
	].join("|");

	// Fast path BEFORE getComputedStyle(el): when an empty draft was already
	// measured at its empty floor height (which may exceed 2*lineHeight due to
	// CSS min-height), width changes during window dragging or panel transitions
	// cannot change empty height, whereas reading getComputedStyle(el).width
	// forces a synchronous document reflow every frame.
	if (
		!isCoarseNarrowViewport()
		&& el.value === ""
		&& previous
		&& previous.value === ""
		&& previous.placeholder === el.placeholder
		&& previous.uiScale === uiScale
		&& previous.inlineStyleKey === inlineStyleKey
		&& el.style.height === `${previous.height}px`
		&& el.style.overflowY === "hidden"
	) {
		return previous.minHeight;
	}

	const styles = window.getComputedStyle(el);
	const fontSize = parseCssPixels(styles.fontSize) || 14;
	const lineHeight = parseCssPixels(styles.lineHeight) || fontSize * 1.25;
	const verticalPadding = parseCssPixels(styles.paddingTop) + parseCssPixels(styles.paddingBottom);
	const verticalBorder = parseCssPixels(styles.borderTopWidth) + parseCssPixels(styles.borderBottomWidth);
	const minHeight = Math.ceil(lineHeight * COMPOSER_MIN_LINES + verticalPadding + verticalBorder);
	const maxHeight = Math.ceil(lineHeight * COMPOSER_MAX_LINES + verticalPadding + verticalBorder);
	const width = styles.width;
	const geometry = [width, styles.fontFamily, styles.fontWeight, styles.letterSpacing, fontSize, lineHeight,
		styles.paddingLeft, styles.paddingRight, styles.borderLeftWidth, styles.borderRightWidth, verticalPadding, verticalBorder].join("|");
	// ResizeObserver and session commits can remeasure the same draft. Resetting
	// its height on those calls forces a synchronous layout in scrollHeight.
	if (previous?.geometry === geometry && previous.value === el.value && previous.placeholder === el.placeholder) return minHeight;
	const selectionStart = el.selectionStart;
	const selectionEnd = el.selectionEnd;
	const previousHeight = el.style.height;
	const previousOverflowY = el.style.overflowY;

	// Fast path when the draft is empty and already pinned to the single-line
	// floor (e.g. coarse narrow viewports): skip resetting height to "auto" and reading scrollHeight.
	if (
		el.value === ""
		&& previous
		&& previous.value === ""
		&& previous.placeholder === el.placeholder
		&& previous.height === minHeight
		&& previousHeight === `${minHeight}px`
		&& previousOverflowY === "hidden"
	) {
		composerMeasurements.set(el, { value: "", placeholder: el.placeholder, geometry, height: minHeight, minHeight, uiScale, inlineStyleKey });
		return minHeight;
	}

	// Fast path while typing forward: when the draft only grew and layout
	// geometry is unchanged, read scrollHeight directly without resetting
	// height to "auto" (which forces a synchronous document reflow on every
	// keystroke). Only reset to "auto" when shrinking or geometry changed.
	const isGrowingSameGeometry = Boolean(
		previous
		&& previous.geometry === geometry
		&& previous.placeholder === el.placeholder
		&& el.value.length > previous.value.length
		&& previousHeight === `${previous.height}px`,
	);
	let contentHeight: number;
	if (isGrowingSameGeometry && previous) {
		const measured = el.scrollHeight + verticalBorder;
		if (measured <= previous.height) {
			composerMeasurements.set(el, { value: el.value, placeholder: el.placeholder, geometry, height: previous.height, minHeight, uiScale, inlineStyleKey });
			return minHeight;
		}
		contentHeight = measured;
	} else {
		// Reset before measuring so shrinking after delete/cut/undo is symmetrical
		// with growth. scrollHeight is the browser's actual wrapped-text height.
		el.style.height = "auto";
		contentHeight = el.scrollHeight + verticalBorder;
	}
	const nextHeight = Math.max(minHeight, Math.min(contentHeight, maxHeight));
	const nextHeightStyle = `${nextHeight}px`;
	const nextOverflowY = contentHeight > maxHeight ? "auto" : "hidden";
	const layoutChanged = previousHeight !== nextHeightStyle || previousOverflowY !== nextOverflowY;
	el.style.height = nextHeightStyle;
	el.style.overflowY = nextOverflowY;
	el.style.overflowX = "hidden";
	if (parseCssPixels(width) > 0 && contentHeight > verticalBorder) {
		composerMeasurements.set(el, { value: el.value, placeholder: el.placeholder, geometry, height: nextHeight, minHeight, uiScale, inlineStyleKey });
	} else {
		composerMeasurements.delete(el);
	}

	// Re-applying the existing selection lets the browser keep the caret in
	// view after the textarea changes between intrinsic and scrollable height.
	if (layoutChanged && document.activeElement === el && selectionStart >= 0 && selectionEnd >= 0) {
		const restoreSelection = () => {
			if (document.activeElement === el) el.setSelectionRange(selectionStart, selectionEnd);
		};
		if (typeof requestAnimationFrame === "function") requestAnimationFrame(restoreSelection);
		else restoreSelection();
	}

	return minHeight;
}

export function countTextLines(text: string): number {
	return (text.match(/\r\n|\r|\n/g)?.length ?? 0) + 1;
}

export function isLargeTextPaste(text: string): boolean {
	return text.length > PASTE_COLLAPSE_CHARS || countTextLines(text) > PASTE_COLLAPSE_LINES;
}

// Inline chat images are sent to the provider as base64 inside the JSON body.
// Full-resolution photos can exceed reverse-proxy body limits, so large images
// are downscaled before they leave the browser.
const INLINE_IMAGE_MAX_DIMENSION = 1280;
const INLINE_IMAGE_TARGET_BYTES = 380 * 1024;
const INLINE_IMAGE_MAX_BYTES = 500 * 1024;

function rawInlineImage(file: File, dataUrl: string): PreparedInlineImage {
	const commaIdx = dataUrl.indexOf(",");
	const header = dataUrl.slice(0, commaIdx);
	return {
		id: pendingUploadId(),
		data: dataUrl.slice(commaIdx + 1),
		mimeType: header.match(/:(.*?);/)?.[1] ?? file.type,
		name: file.name || "image",
		previewUrl: dataUrl,
	};
}

/** Binary size estimate of a base64 data URL payload. */
function dataUrlBytes(dataUrl: string): number {
	return Math.floor((dataUrl.length - dataUrl.indexOf(",") - 1) * 3 / 4);
}

/** Re-encode a decoded image until the payload fits the request budget. */
function downscaleToFit(img: HTMLImageElement): string | undefined {
	const canvas = document.createElement("canvas");
	const ctx = canvas.getContext("2d");
	if (!ctx) return undefined;
	let scale = Math.min(1, INLINE_IMAGE_MAX_DIMENSION / Math.max(img.naturalWidth, img.naturalHeight));
	let quality = 0.8;
	let best: string | undefined;
	for (let attempt = 0; attempt < 5; attempt++) {
		canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
		canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
		ctx.fillStyle = "#ffffff";
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
		const outUrl = canvas.toDataURL("image/jpeg", quality);
		if (!best || outUrl.length < best.length) best = outUrl;
		if (dataUrlBytes(outUrl) <= INLINE_IMAGE_TARGET_BYTES) break;
		if (quality > 0.5) {
			quality -= 0.15;
		} else {
			scale *= 0.75;
			quality = 0.7;
		}
	}
	return best;
}

export async function prepareInlineImage(file: File): Promise<PreparedInlineImage> {
	const dataUrl = await new Promise<string>((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(reader.result as string);
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(file);
	});
	const passthrough = () => rawInlineImage(file, dataUrl);
	if (file.size <= INLINE_IMAGE_MAX_BYTES) return passthrough();
	try {
		const img = await new Promise<HTMLImageElement>((resolve, reject) => {
			const el = document.createElement("img");
			el.onload = () => resolve(el);
			el.onerror = () => reject(new Error("image decode failed"));
			el.src = dataUrl;
		});
		const outUrl = downscaleToFit(img);
		if (!outUrl || outUrl.length >= dataUrl.length) return passthrough();
		return {
			id: pendingUploadId(),
			data: outUrl.slice(outUrl.indexOf(",") + 1),
			mimeType: "image/jpeg",
			name: file.name || "image",
			previewUrl: outUrl,
		};
	} catch {
		return passthrough();
	}
}
