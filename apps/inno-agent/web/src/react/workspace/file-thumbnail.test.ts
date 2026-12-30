// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearFileThumbnailCache, loadFileThumbnail } from "./file-thumbnail.js";

const mocks = vi.hoisted(() => ({
	apiRawFetch: vi.fn(),
	getWorkspaceFileExcerpt: vi.fn(),
	getWorkspaceFileThumbnail: vi.fn(),
	docxLoad: vi.fn(),
	pptxLoad: vi.fn(),
	xlsxLoad: vi.fn(),
	pdfGetDocument: vi.fn(),
}));

vi.mock("../../api/client.js", () => ({
	apiRawFetch: (...args: unknown[]) => mocks.apiRawFetch(...args),
}));

vi.mock("../../api/workspace.js", () => ({
	workspaceFileUrl: (path: string, wsId?: string) =>
		`/api/workspace/raw?path=${encodeURIComponent(path)}${wsId ? `&workspaceId=${encodeURIComponent(wsId)}` : ""}`,
	getWorkspaceFileExcerpt: (...args: unknown[]) => mocks.getWorkspaceFileExcerpt(...args),
}));

vi.mock("@silurus/ooxml/docx", () => ({
	DocxDocument: { load: (...args: unknown[]) => mocks.docxLoad(...args) },
	fontResolver: vi.fn(() => ({})),
	officeFontSubstitutions: {},
}));

vi.mock("@silurus/ooxml/pptx", () => ({
	PptxPresentation: { load: (...args: unknown[]) => mocks.pptxLoad(...args) },
}));

vi.mock("@silurus/ooxml/xlsx", () => ({
	XlsxWorkbook: { load: (...args: unknown[]) => mocks.xlsxLoad(...args) },
}));

vi.mock("@silurus/ooxml/math", () => ({
	math: {},
}));

vi.mock("../office/ooxml-preview-utils.js", () => ({
	createOoxmlFontSources: () => [],
	normalizeDocxForOoxmlPreview: (buf: ArrayBuffer) => buf,
}));

vi.mock("pdfjs-dist", () => ({
	GlobalWorkerOptions: { workerSrc: "" },
	getDocument: (...args: unknown[]) => mocks.pdfGetDocument(...args),
}));

vi.mock("pdfjs-dist/build/pdf.worker.min.mjs?url", () => ({
	default: "/mock-pdf-worker.js",
}));

describe("file-thumbnail fallback chain", () => {
	beforeEach(() => {
		clearFileThumbnailCache();
		mocks.apiRawFetch.mockReset();
		mocks.getWorkspaceFileExcerpt.mockReset();
		mocks.getWorkspaceFileThumbnail.mockReset();
		mocks.docxLoad.mockReset();
		mocks.pptxLoad.mockReset();
		mocks.xlsxLoad.mockReset();
		mocks.pdfGetDocument.mockReset();
		vi.stubGlobal("innoDesktop", {
			getWorkspaceFileThumbnail: mocks.getWorkspaceFileThumbnail,
		});
		vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
			fillStyle: "",
			fillRect: vi.fn(),
			drawImage: vi.fn(),
		} as unknown as CanvasRenderingContext2D);
		vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/jpeg;base64,RENDERED");
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it("prefers Electron native thumbnails (Tier B) without fetching file bytes or excerpts", async () => {
		mocks.getWorkspaceFileThumbnail.mockResolvedValue("data:image/png;base64,NATIVE");
		const result = await loadFileThumbnail({
			path: "scores.xlsx",
			name: "scores.xlsx",
			workspaceId: "ws1",
			size: 1024,
			updatedAt: "2026-12-30T08:00:00Z",
		});
		expect(result).toEqual({
			kind: "image",
			src: "data:image/png;base64,NATIVE",
			source: "native",
			position: "left top",
		});
		expect(mocks.apiRawFetch).not.toHaveBeenCalled();
		expect(mocks.getWorkspaceFileExcerpt).not.toHaveBeenCalled();

		// Cached on repeat call with same version key.
		await loadFileThumbnail({
			path: "scores.xlsx",
			name: "scores.xlsx",
			workspaceId: "ws1",
			size: 1024,
			updatedAt: "2026-12-30T08:00:00Z",
		});
		expect(mocks.getWorkspaceFileThumbnail).toHaveBeenCalledTimes(1);

		// Invalidated when updatedAt changes.
		await loadFileThumbnail({
			path: "scores.xlsx",
			name: "scores.xlsx",
			workspaceId: "ws1",
			size: 1024,
			updatedAt: "2026-12-30T09:00:00Z",
		});
		expect(mocks.getWorkspaceFileThumbnail).toHaveBeenCalledTimes(2);
	});

	it("falls back from Tier B to @silurus/ooxml (Tier A) for .xlsx and uses first visible sheet", async () => {
		mocks.getWorkspaceFileThumbnail.mockResolvedValue(null);
		mocks.apiRawFetch.mockResolvedValue({
			ok: true,
			headers: new Headers(),
			arrayBuffer: async () => new ArrayBuffer(16),
		});
		const bitmap = { width: 640, height: 330, close: vi.fn() };
		const renderViewportToBitmap = vi.fn(async () => bitmap);
		const destroy = vi.fn();
		mocks.xlsxLoad.mockResolvedValue({
			sheetCount: 2,
			sheetVisibility: (idx: number) => (idx === 0 ? "hidden" : "visible"),
			renderViewportToBitmap,
			destroy,
		});

		const result = await loadFileThumbnail({ path: "data.xlsx", name: "data.xlsx", workspaceId: "ws1", size: 2048 });
		expect(result).toEqual({
			kind: "image",
			src: "data:image/jpeg;base64,RENDERED",
			source: "ooxml",
			position: "left top",
		});
		expect(renderViewportToBitmap).toHaveBeenCalledWith(
			1,
			{ row: 0, col: 0, rows: 16, cols: 8 },
			{ width: 640, height: 330, dpr: 1, cellScale: 0.9 },
		);
		expect(bitmap.close).toHaveBeenCalledOnce();
		expect(destroy).toHaveBeenCalledOnce();
	});

	it("falls back to /api/workspace/file-excerpt (Tier C) when Tier B and Tier A fail or file exceeds cap", async () => {
		mocks.getWorkspaceFileThumbnail.mockResolvedValue(null);
		mocks.getWorkspaceFileExcerpt.mockResolvedValue({
			supported: true,
			excerpt: "姓名 · 语文 · 数学",
			meta: "工作表：一年级",
		});
		const oversized = await loadFileThumbnail({
			path: "huge.xlsx",
			name: "huge.xlsx",
			workspaceId: "ws1",
			size: 25 * 1024 * 1024,
		});
		expect(oversized).toEqual({
			kind: "excerpt",
			excerpt: "姓名 · 语文 · 数学",
			meta: "工作表：一年级",
		});
		expect(mocks.apiRawFetch).not.toHaveBeenCalled();

		mocks.apiRawFetch.mockResolvedValue({
			ok: true,
			headers: new Headers(),
			arrayBuffer: async () => new ArrayBuffer(16),
		});
		mocks.docxLoad.mockRejectedValue(new Error("wasm failed"));
		const failedDocx = await loadFileThumbnail({
			path: "broken.docx",
			name: "broken.docx",
			workspaceId: "ws1",
			size: 1024,
		});
		expect(failedDocx.kind).toBe("excerpt");
	});

	it("skips Tier B/A for text/csv files and respects inline previewText", async () => {
		mocks.getWorkspaceFileExcerpt.mockResolvedValue({ supported: true, excerpt: "# Title\nHello" });
		const mdResult = await loadFileThumbnail({ path: "README.md", name: "README.md", workspaceId: "ws1" });
		expect(mdResult).toEqual({ kind: "excerpt", excerpt: "# Title\nHello", meta: undefined });
		expect(mocks.getWorkspaceFileThumbnail).not.toHaveBeenCalled();
		expect(mocks.apiRawFetch).not.toHaveBeenCalled();

		const inlineResult = await loadFileThumbnail({
			path: "notes.md",
			name: "notes.md",
			workspaceId: "ws1",
			hasInlinePreviewText: true,
		});
		expect(inlineResult).toEqual({ kind: "empty" });
		expect(mocks.getWorkspaceFileExcerpt).toHaveBeenCalledTimes(1);
	});

	it("routes raster images through native thumbnails on desktop, skips SVGs, and never fetches excerpts", async () => {
		mocks.getWorkspaceFileThumbnail.mockResolvedValueOnce("data:image/png;base64,PHOTO_THUMB");
		const photo = await loadFileThumbnail({ path: "photo.png", name: "photo.png", workspaceId: "ws1" });
		expect(photo).toEqual({
			kind: "image",
			src: "data:image/png;base64,PHOTO_THUMB",
			source: "native",
			position: "center",
		});
		expect(mocks.apiRawFetch).not.toHaveBeenCalled();
		expect(mocks.getWorkspaceFileExcerpt).not.toHaveBeenCalled();

		mocks.getWorkspaceFileThumbnail.mockResolvedValueOnce(null);
		const missing = await loadFileThumbnail({ path: "photo2.jpg", name: "photo2.jpg", workspaceId: "ws1" });
		expect(missing).toEqual({ kind: "empty" });
		expect(mocks.apiRawFetch).not.toHaveBeenCalled();

		const svg = await loadFileThumbnail({ path: "icon.svg", name: "icon.svg", workspaceId: "ws1" });
		expect(svg).toEqual({ kind: "empty" });
		expect(mocks.getWorkspaceFileThumbnail).toHaveBeenCalledTimes(2);
	});

	it("returns empty for legacy office files when native thumbnail is unavailable", async () => {
		mocks.getWorkspaceFileThumbnail.mockResolvedValue(null);
		const result = await loadFileThumbnail({ path: "old.xls", name: "old.xls", workspaceId: "ws1" });
		expect(result).toEqual({ kind: "empty" });
		expect(mocks.apiRawFetch).not.toHaveBeenCalled();
		expect(mocks.getWorkspaceFileExcerpt).not.toHaveBeenCalled();
	});

	it("deduplicates in-flight requests and caps heavy thumbnail concurrency at 2", async () => {
		let active = 0;
		let maxActive = 0;
		const resolvers: Array<() => void> = [];
		mocks.getWorkspaceFileThumbnail.mockImplementation(
			() => new Promise<string>((resolve) => {
				active += 1;
				maxActive = Math.max(maxActive, active);
				resolvers.push(() => {
					active -= 1;
					resolve("data:image/png;base64,OK");
				});
			}),
		);

		const dupA = loadFileThumbnail({ path: "a.pdf", name: "a.pdf", workspaceId: "ws1" });
		const dupB = loadFileThumbnail({ path: "a.pdf", name: "a.pdf", workspaceId: "ws1" });
		const p2 = loadFileThumbnail({ path: "b.pdf", name: "b.pdf", workspaceId: "ws1" });
		const p3 = loadFileThumbnail({ path: "c.pdf", name: "c.pdf", workspaceId: "ws1" });
		const p4 = loadFileThumbnail({ path: "d.pdf", name: "d.pdf", workspaceId: "ws1" });

		await Promise.resolve();
		expect(maxActive).toBe(2);
		expect(mocks.getWorkspaceFileThumbnail).toHaveBeenCalledTimes(2);

		while (resolvers.length > 0) {
			resolvers.shift()!();
			await Promise.resolve();
			await Promise.resolve();
		}
		await Promise.all([dupA, dupB, p2, p3, p4]);
		expect(maxActive).toBe(2);
		expect(mocks.getWorkspaceFileThumbnail).toHaveBeenCalledTimes(4);
	});
});
