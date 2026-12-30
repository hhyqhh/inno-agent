import { apiRawFetch } from "../../api/client.js";
import { getWorkspaceFileExcerpt, workspaceFileUrl } from "../../api/workspace.js";
import { getDesktopBridge } from "../../platform/desktop-bridge.js";
import { extensionOf, kindFromName } from "../chat/smart-input/kinds.js";

const THUMBNAIL_WIDTH = 640;
const THUMBNAIL_HEIGHT = 330;
const THUMBNAIL_CACHE_MAX = 96;
const MAX_CLIENT_THUMBNAIL_BYTES = 20 * 1024 * 1024;
const XLSX_PREVIEW_ROWS = 16;
const XLSX_PREVIEW_COLS = 8;

const OOXML_VISUAL_EXTS = new Set([".docx", ".pptx", ".xlsx"]);
const LEGACY_OFFICE_EXTS = new Set([".doc", ".ppt", ".xls"]);
const TEXT_EXCERPT_EXTS = new Set([
	".md", ".markdown", ".txt", ".json", ".yaml", ".yml", ".toml", ".xml", ".csv", ".tsv", ".log", ".env", ".ini", ".conf",
	".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".rs", ".go", ".java", ".kt", ".c", ".h", ".cpp", ".hpp", ".cs",
	".rb", ".php", ".swift", ".sh", ".bash", ".zsh", ".sql", ".html", ".htm", ".css", ".scss", ".less", ".vue", ".svelte",
]);

export interface FileThumbnailTarget {
	path: string;
	name: string;
	workspaceId?: string | null;
	size?: number;
	updatedAt?: string;
	hasInlinePreviewText?: boolean;
}

export type FileThumbnailResult =
	| {
		kind: "image";
		src: string;
		source: "native" | "ooxml" | "pdfjs";
		position: "center" | "top" | "left top";
	}
	| {
		kind: "excerpt";
		excerpt: string;
		meta?: string;
	}
	| {
		kind: "empty";
	};

type ThumbnailStrategy = "image" | "native-image" | "pdf" | "ooxml" | "legacy-office" | "excerpt" | "none";

function resolveStrategy(file: FileThumbnailTarget): ThumbnailStrategy {
	const kind = kindFromName(file.name);
	const ext = extensionOf(file.name);
	if (kind === "image") {
		// On desktop, route raster photos through QuickLook so grid cards do not
		// decode and resample multi-megapixel originals on every resize/scroll frame.
		return ext !== ".svg" && typeof getDesktopBridge()?.getWorkspaceFileThumbnail === "function"
			? "native-image"
			: "image";
	}
	if (ext === ".pdf") return "pdf";
	if (OOXML_VISUAL_EXTS.has(ext)) return "ooxml";
	if (LEGACY_OFFICE_EXTS.has(ext)) return "legacy-office";
	if (TEXT_EXCERPT_EXTS.has(ext)) return "excerpt";
	return "none";
}

function thumbnailPositionFor(name: string): "center" | "top" | "left top" {
	const kind = kindFromName(name);
	if (kind === "ppt") return "center";
	if (kind === "xls") return "left top";
	return "top";
}

export function fileThumbnailCacheKey(file: FileThumbnailTarget): string {
	return `${file.workspaceId ?? ""}\0${file.path}\0${file.size ?? ""}\0${file.updatedAt ?? ""}`;
}

export function shouldLoadFileThumbnail(file: FileThumbnailTarget): boolean {
	const strategy = resolveStrategy(file);
	if (strategy === "image" || strategy === "none") return false;
	if (strategy === "excerpt" && file.hasInlinePreviewText) return false;
	return true;
}

const cache = new Map<string, FileThumbnailResult>();
const inFlight = new Map<string, Promise<FileThumbnailResult>>();

function cacheGet(key: string): FileThumbnailResult | undefined {
	const hit = cache.get(key);
	if (!hit) return undefined;
	cache.delete(key);
	cache.set(key, hit);
	return hit;
}

function cacheSet(key: string, value: FileThumbnailResult): void {
	if (cache.has(key)) cache.delete(key);
	cache.set(key, value);
	while (cache.size > THUMBNAIL_CACHE_MAX) {
		const oldest = cache.keys().next().value;
		if (oldest === undefined) break;
		cache.delete(oldest);
	}
}

export function getCachedFileThumbnail(file: FileThumbnailTarget): FileThumbnailResult | undefined {
	if (!shouldLoadFileThumbnail(file)) return undefined;
	return cacheGet(fileThumbnailCacheKey(file));
}

export function clearFileThumbnailCache(): void {
	cache.clear();
	inFlight.clear();
}

function createLimiter(concurrency: number) {
	let active = 0;
	const queue: Array<() => void> = [];
	const runNext = () => {
		if (active >= concurrency) return;
		const next = queue.shift();
		if (!next) return;
		active += 1;
		next();
	};
	return async function schedule<T>(task: () => Promise<T>): Promise<T> {
		if (active >= concurrency) {
			await new Promise<void>((resolve) => queue.push(resolve));
		} else {
			active += 1;
		}
		try {
			return await task();
		} finally {
			active -= 1;
			runNext();
		}
	};
}

// Keep heavy native/WASM renders capped at 2 so scrolling a grid stays responsive.
const runHeavyThumbnailTask = createLimiter(2);
const runExcerptTask = createLimiter(4);

function bitmapToJpegDataUrl(bitmap: ImageBitmap): string | null {
	if (typeof document === "undefined") return null;
	const canvas = document.createElement("canvas");
	canvas.width = Math.max(1, bitmap.width);
	canvas.height = Math.max(1, bitmap.height);
	const ctx = canvas.getContext("2d");
	if (!ctx) return null;
	ctx.fillStyle = "#ffffff";
	ctx.fillRect(0, 0, canvas.width, canvas.height);
	ctx.drawImage(bitmap, 0, 0);
	return canvas.toDataURL("image/jpeg", 0.86);
}

async function fetchWorkspaceBytes(file: FileThumbnailTarget): Promise<ArrayBuffer | null> {
	if (typeof file.size === "number" && file.size > MAX_CLIENT_THUMBNAIL_BYTES) return null;
	const url = workspaceFileUrl(file.path, file.workspaceId ?? undefined);
	const res = await apiRawFetch(url);
	if (!res.ok) return null;
	const contentLength = Number(res.headers.get("content-length") ?? "");
	if (Number.isFinite(contentLength) && contentLength > MAX_CLIENT_THUMBNAIL_BYTES) return null;
	const bytes = await res.arrayBuffer();
	if (bytes.byteLength === 0 || bytes.byteLength > MAX_CLIENT_THUMBNAIL_BYTES) return null;
	return bytes;
}

async function tryNativeThumbnail(file: FileThumbnailTarget): Promise<string | null> {
	const bridge = getDesktopBridge();
	if (typeof bridge?.getWorkspaceFileThumbnail !== "function") return null;
	try {
		const dataUrl = await bridge.getWorkspaceFileThumbnail(
			file.path,
			file.workspaceId ?? null,
			{ width: THUMBNAIL_WIDTH, height: THUMBNAIL_HEIGHT },
		);
		return typeof dataUrl === "string" && dataUrl.startsWith("data:image/") ? dataUrl : null;
	} catch {
		return null;
	}
}

async function tryPdfThumbnail(file: FileThumbnailTarget): Promise<string | null> {
	if (typeof document === "undefined") return null;
	const bytes = await fetchWorkspaceBytes(file);
	if (!bytes) return null;
	const [pdfjs, workerModule] = await Promise.all([
		import("pdfjs-dist"),
		import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
	]);
	if (!pdfjs.GlobalWorkerOptions.workerSrc) {
		pdfjs.GlobalWorkerOptions.workerSrc = workerModule.default;
	}
	const task = pdfjs.getDocument({ data: new Uint8Array(bytes), useSystemFonts: true });
	try {
		const doc = await task.promise;
		if (doc.numPages < 1) return null;
		const page = await doc.getPage(1);
		const baseViewport = page.getViewport({ scale: 1 });
		if (baseViewport.width <= 0 || baseViewport.height <= 0) return null;
		const scale = Math.min(2, THUMBNAIL_WIDTH / baseViewport.width);
		const viewport = page.getViewport({ scale });
		const canvas = document.createElement("canvas");
		canvas.width = Math.max(1, Math.ceil(viewport.width));
		canvas.height = Math.max(1, Math.ceil(viewport.height));
		const ctx = canvas.getContext("2d");
		if (!ctx) return null;
		ctx.fillStyle = "#ffffff";
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		await page.render({ canvas, viewport }).promise;
		return canvas.toDataURL("image/jpeg", 0.86);
	} catch {
		return null;
	} finally {
		await task.destroy().catch(() => undefined);
	}
}

async function tryOoxmlThumbnail(file: FileThumbnailTarget): Promise<string | null> {
	if (typeof document === "undefined") return null;
	const ext = extensionOf(file.name);
	const bytes = await fetchWorkspaceBytes(file);
	if (!bytes) return null;
	const { createOoxmlFontSources, normalizeDocxForOoxmlPreview } = await import("../office/ooxml-preview-utils.js");
	const fonts = createOoxmlFontSources();

	if (ext === ".docx") {
		const [{ DocxDocument }, { math }] = await Promise.all([
			import("@silurus/ooxml/docx"),
			import("@silurus/ooxml/math"),
		]);
		const doc = await DocxDocument.load(normalizeDocxForOoxmlPreview(bytes), {
			math,
			fonts,
			cjkFallback: "sc",
			regionalFormat: "zh-CN",
			mode: "worker",
		});
		let bitmap: ImageBitmap | null = null;
		try {
			if (doc.pageCount < 1) return null;
			bitmap = await doc.renderPageToBitmap(0, { width: THUMBNAIL_WIDTH, dpr: 1 });
			return bitmapToJpegDataUrl(bitmap);
		} finally {
			bitmap?.close();
			doc.destroy();
		}
	}

	if (ext === ".pptx") {
		const [{ PptxPresentation }, { math }] = await Promise.all([
			import("@silurus/ooxml/pptx"),
			import("@silurus/ooxml/math"),
		]);
		const deck = await PptxPresentation.load(bytes, {
			math,
			fonts,
			cjkFallback: "sc",
			regionalFormat: "zh-CN",
			mode: "worker",
		});
		let bitmap: ImageBitmap | null = null;
		try {
			if (deck.slideCount < 1) return null;
			bitmap = await deck.renderSlideToBitmap(0, { width: THUMBNAIL_WIDTH, dpr: 1 });
			return bitmapToJpegDataUrl(bitmap);
		} finally {
			bitmap?.close();
			deck.destroy();
		}
	}

	if (ext === ".xlsx") {
		const { XlsxWorkbook } = await import("@silurus/ooxml/xlsx");
		const workbook = await XlsxWorkbook.load(bytes, {
			fonts,
			cjkFallback: "sc",
			regionalFormat: "zh-CN",
			mode: "worker",
		});
		let bitmap: ImageBitmap | null = null;
		try {
			if (workbook.sheetCount < 1) return null;
			let sheetIndex = 0;
			for (let i = 0; i < workbook.sheetCount; i += 1) {
				if (workbook.sheetVisibility(i) === "visible") {
					sheetIndex = i;
					break;
				}
			}
			bitmap = await workbook.renderViewportToBitmap(
				sheetIndex,
				{ row: 0, col: 0, rows: XLSX_PREVIEW_ROWS, cols: XLSX_PREVIEW_COLS },
				{ width: THUMBNAIL_WIDTH, height: THUMBNAIL_HEIGHT, dpr: 1, cellScale: 0.9 },
			);
			return bitmapToJpegDataUrl(bitmap);
		} finally {
			bitmap?.close();
			workbook.destroy();
		}
	}

	return null;
}

async function tryExcerptFallback(file: FileThumbnailTarget): Promise<FileThumbnailResult> {
	try {
		const data = await getWorkspaceFileExcerpt(file.path, file.workspaceId ?? undefined);
		const excerpt = data.excerpt?.trim() ?? "";
		const meta = data.meta?.trim() || undefined;
		if (data.supported && (excerpt || meta)) {
			return { kind: "excerpt", excerpt, meta };
		}
	} catch {
		// Fall through to honest metadata-only card.
	}
	return { kind: "empty" };
}

async function resolveFileThumbnail(file: FileThumbnailTarget, strategy: ThumbnailStrategy): Promise<FileThumbnailResult> {
	const position = thumbnailPositionFor(file.name);

	if (strategy === "native-image") {
		return runHeavyThumbnailTask(async () => {
			const nativeSrc = await tryNativeThumbnail(file);
			return nativeSrc
				? { kind: "image", src: nativeSrc, source: "native", position: "center" }
				: { kind: "empty" };
		});
	}

	if (strategy === "excerpt") {
		return runExcerptTask(() => tryExcerptFallback(file));
	}

	if (strategy === "pdf" || strategy === "ooxml" || strategy === "legacy-office") {
		const heavyResult = await runHeavyThumbnailTask<FileThumbnailResult | null>(async () => {
			// Tier B: Electron native QuickLook / Shell thumbnail (macOS / Windows).
			const nativeSrc = await tryNativeThumbnail(file);
			if (nativeSrc) {
				return { kind: "image", src: nativeSrc, source: "native", position };
			}
			// Tier A: client-side PDF.js / @silurus/ooxml first-page render.
			if (strategy === "pdf") {
				const pdfSrc = await tryPdfThumbnail(file).catch(() => null);
				if (pdfSrc) return { kind: "image", src: pdfSrc, source: "pdfjs", position };
			} else if (strategy === "ooxml") {
				const ooxmlSrc = await tryOoxmlThumbnail(file).catch(() => null);
				if (ooxmlSrc) return { kind: "image", src: ooxmlSrc, source: "ooxml", position };
			}
			return null;
		});
		if (heavyResult) return heavyResult;

		// Tier C: fast bounded text/sheet-name excerpt via /api/workspace/file-excerpt.
		if (strategy === "ooxml") {
			return runExcerptTask(() => tryExcerptFallback(file));
		}
	}

	return { kind: "empty" };
}

/**
 * Resolve a real preview thumbnail or excerpt for a workspace card using
 * Tier B (Electron native) → Tier A (PDF.js / @silurus/ooxml) → Tier C (file-excerpt).
 */
export function loadFileThumbnail(file: FileThumbnailTarget): Promise<FileThumbnailResult> {
	const strategy = resolveStrategy(file);
	if (!shouldLoadFileThumbnail(file)) {
		return Promise.resolve({ kind: "empty" });
	}
	const key = fileThumbnailCacheKey(file);
	const cached = cacheGet(key);
	if (cached) return Promise.resolve(cached);
	const existing = inFlight.get(key);
	if (existing) return existing;

	const pending = resolveFileThumbnail(file, strategy)
		.then((result) => {
			cacheSet(key, result);
			return result;
		})
		.finally(() => {
			inFlight.delete(key);
		});
	inFlight.set(key, pending);
	return pending;
}
