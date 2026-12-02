import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceFileDetail } from "../../types/workspace.js";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import PptxPreview from "./PptxPreview.js";

const scrollInstances: Array<{
	load: ReturnType<typeof vi.fn>;
	destroy: ReturnType<typeof vi.fn>;
	scrollToSlide: ReturnType<typeof vi.fn>;
	zoomIn: ReturnType<typeof vi.fn>;
	zoomOut: ReturnType<typeof vi.fn>;
	setScale: ReturnType<typeof vi.fn>;
	fitWidth: ReturnType<typeof vi.fn>;
	getScale: ReturnType<typeof vi.fn>;
	slideCount: number;
	topVisibleSlide: number;
	opts: Record<string, unknown>;
}> = [];

const singleInstances: Array<{
	load: ReturnType<typeof vi.fn>;
	destroy: ReturnType<typeof vi.fn>;
	goToSlide: ReturnType<typeof vi.fn>;
	fitWidth: ReturnType<typeof vi.fn>;
	opts: Record<string, unknown>;
}> = [];

let nextScrollLoadImpl: ((url: string) => Promise<void>) | null = null;

vi.mock("./ooxml-preview-utils.js", () => ({
	createOoxmlFontSources: () => [{ __mockFonts: true }],
}));
vi.mock("@silurus/ooxml/math", () => ({ math: { __mockMath: true } }));
vi.mock("@silurus/ooxml/pptx", () => ({
	PptxScrollViewer: vi.fn().mockImplementation(function (this: unknown, _container: HTMLElement, opts: Record<string, unknown> = {}) {
		const inst = {
			slideCount: 12,
			topVisibleSlide: 0,
			opts,
			load: vi.fn((url: string) => {
				if (nextScrollLoadImpl) {
					const fn = nextScrollLoadImpl;
					nextScrollLoadImpl = null;
					return fn(url);
				}
				return Promise.resolve();
			}),
			destroy: vi.fn(),
			scrollToSlide: vi.fn(),
			zoomIn: vi.fn(),
			zoomOut: vi.fn(),
			setScale: vi.fn(),
			fitWidth: vi.fn(),
			getScale: vi.fn(() => 1),
		};
		scrollInstances.push(inst);
		return inst;
	}),
	PptxViewer: vi.fn().mockImplementation(function (this: unknown, _canvas: HTMLCanvasElement, opts: Record<string, unknown> = {}) {
		const inst = {
			opts,
			load: vi.fn(async () => {
				const cb = opts.onSlideChange as ((index: number, total: number, complete: boolean) => void) | undefined;
				cb?.(0, 12, true);
			}),
			destroy: vi.fn(),
			goToSlide: vi.fn().mockResolvedValue(undefined),
			zoomIn: vi.fn().mockResolvedValue(undefined),
			zoomOut: vi.fn().mockResolvedValue(undefined),
			setScale: vi.fn().mockResolvedValue(undefined),
			fitWidth: vi.fn().mockResolvedValue(undefined),
		};
		singleInstances.push(inst);
		return inst;
	}),
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const pptxFile: WorkspaceFileDetail = {
	path: "deck.pptx",
	name: "deck.pptx",
	kind: "office",
	format: "pptx",
	mimeType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
	size: 4096,
	updatedAt: "v1",
	url: "/api/workspace/raw?path=deck.pptx",
	previewUrl: "/api/workspace/pptx-preview?path=deck.pptx",
};

beforeEach(() => {
	scrollInstances.length = 0;
	singleInstances.length = 0;
	nextScrollLoadImpl = null;
	vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
		ok: true,
		json: async () => ({ slides: [{ index: 1, svg: "<svg></svg>" }], canvasPx: [960, 540] }),
	}));
});

afterEach(() => {
	cleanup();
	delete document.documentElement.dataset.theme;
	vi.unstubAllGlobals();
});

describe("PPTX preview (@silurus/ooxml + legacy SVG fallback)", () => {
	it.each(["light", "dark"])("defaults to continuous scroll in %s mode using worker + math without calling pptx-preview", async (theme) => {
		document.documentElement.dataset.theme = theme;
		render(<PptxPreview file={pptxFile} />);
		await waitFor(() => expect(screen.getByText("/ 12")).toBeTruthy());
		expect(scrollInstances).toHaveLength(1);
		expect(scrollInstances[0].opts.mode).toBe("worker");
		expect(scrollInstances[0].opts.progressiveLayout).toBe(false);
		expect(scrollInstances[0].opts.overscan).toBe(4);
		expect(fetch).not.toHaveBeenCalled();
	});

	it("toggles between continuous scroll and single-slide mode and cleans up workers", async () => {
		render(<PptxPreview file={pptxFile} />);
		await waitFor(() => expect(screen.getByText("/ 12")).toBeTruthy());
		fireEvent.click(screen.getByRole("button", { name: "preview.pptxSingleView" }));
		await waitFor(() => expect(singleInstances).toHaveLength(1));
		expect(scrollInstances[0].destroy).toHaveBeenCalledTimes(1);
		expect(singleInstances[0].fitWidth).toHaveBeenCalledTimes(1);
		fireEvent.click(screen.getByRole("button", { name: "preview.nextPage" }));
		expect(singleInstances[0].goToSlide).toHaveBeenCalledWith(1);
	});

	it("falls back to legacy Python SVG endpoint on user action when Canvas rendering fails", async () => {
		nextScrollLoadImpl = () => Promise.reject(new Error("unsupported slide"));
		render(<PptxPreview file={pptxFile} />);
		expect((await screen.findByRole("alert")).textContent).toContain("unsupported slide");
		fireEvent.click(screen.getByRole("button", { name: "preview.pptxUseLegacySvg" }));
		await waitFor(() => expect(fetch).toHaveBeenCalledWith(pptxFile.previewUrl));
		expect(await screen.findByText("preview.pptxSlide")).toBeTruthy();
	});
});
