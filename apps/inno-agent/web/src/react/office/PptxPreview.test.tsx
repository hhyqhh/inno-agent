import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "../../stores/app-store.js";
import { usePluginsStore } from "../../stores/plugins-store.js";
import type { PluginDescriptor } from "../../types/plugins.js";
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

let initialZoom = 1;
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
			getScale: vi.fn(() => initialZoom),
		};
		scrollInstances.push(inst);
		return inst;
	}),
	PptxViewer: vi.fn().mockImplementation(function (this: unknown, canvas: HTMLCanvasElement, opts: Record<string, unknown> = {}) {
		// Mirror @silurus/ooxml's canvas-viewer-mechanics reparenting of <canvas>
		// into an internal wrapper, which previously triggered React removeChild crashes.
		const originalParent = canvas.parentNode;
		const wrapper = document.createElement("div");
		wrapper.dataset.ooxmlWrapper = "1";
		if (originalParent) {
			originalParent.insertBefore(wrapper, canvas);
			wrapper.appendChild(canvas);
		}
		const inst = {
			opts,
			load: vi.fn(async () => {
				const cb = opts.onSlideChange as ((index: number, total: number, complete: boolean) => void) | undefined;
				cb?.(0, 12, true);
			}),
			destroy: vi.fn(() => {
				if (originalParent && wrapper.parentNode === originalParent) {
					originalParent.insertBefore(canvas, wrapper);
					wrapper.remove();
				}
			}),
			goToSlide: vi.fn().mockResolvedValue(undefined),
			zoomIn: vi.fn().mockResolvedValue(undefined),
			zoomOut: vi.fn().mockResolvedValue(undefined),
			setScale: vi.fn().mockResolvedValue(undefined),
			fitWidth: vi.fn(async () => { expect(opts.zoomMax).toBe(1); }),
		};
		singleInstances.push(inst);
		return inst;
	}),
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("./PdfPreview.js", () => ({ default: ({ url, name }: { url: string; name: string }) => <div title={name} data-url={url} /> }));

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
	pdfPreviewUrl: "/api/workspace/word-preview?path=deck.pptx",
};

const pdfStreamUrl = "/api/workspace/word-preview?path=deck.pptx&v=v1";

function setOfficePluginStatus(status: "available" | "missing") {
	usePluginsStore.setState({
		hasLoaded: true,
		isLoading: false,
		officeInstallProgress: null,
		pendingFocusPluginId: null,
		pendingAutoInstallOffice: false,
		plugins: [
		{
			id: "office-engine",
			category: "office",
			enabled: status === "available",
			builtin: true,
			restartRequired: false,
			tools: [],
			source: { author: "LibreOffice", project: "LibreOffice", license: "MPL-2.0", url: "" },
			config: {
				officeEngine: {
					status,
					source: status === "available" ? "managed" : "none",
					platform: "darwin",
				},
			},
		} as unknown as PluginDescriptor,
	],
	});
}

beforeEach(() => {
	scrollInstances.length = 0;
	initialZoom = 1;
	singleInstances.length = 0;
	nextScrollLoadImpl = null;
	useAppStore.getState().setPage("chat", "none");
	setOfficePluginStatus("available");
	vi.stubGlobal("fetch", vi.fn((url: string) => {
		if (String(url).includes("/api/workspace/word-preview")) {
			return Promise.resolve({
				ok: true,
				json: async () => ({ url: pdfStreamUrl, size: 1024 }),
			});
		}
		return Promise.resolve({
			ok: true,
			json: async () => ({ slides: [{ index: 1, svg: "<svg></svg>" }], canvasPx: [960, 540] }),
		});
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

	it("caps the native 157% fit on wide presentations without a manual zoom limit", async () => {
		initialZoom = 1.57;
		const { container } = render(<PptxPreview file={pptxFile} />);
		Object.defineProperty(container.querySelector(".inno-ooxml-host")!, "clientWidth", { value: 1600 });
		await waitFor(() => expect(scrollInstances[0].setScale).toHaveBeenCalledWith(1));
		expect(scrollInstances[0].opts.zoomMax).toBeUndefined();
		expect(scrollInstances[0].opts.enableTextSelection).toBe(true);
	});

	it("refits a single slide opened in a narrow pane and preserves manual zoom", async () => {
		let resize = () => {};
		vi.stubGlobal("ResizeObserver", class {
			constructor(private callback: () => void) {}
			observe(el: Element) { if (el.classList.contains("inno-ooxml-single-stage")) resize = this.callback; }
			unobserve() {}
			disconnect() {}
		});
		const { container } = render(<PptxPreview file={pptxFile} />);
		await screen.findByText("/ 12");
		fireEvent.pointerDown(screen.getByRole("button", { name: "preview.pptxScrollView" }));
		fireEvent.click(await screen.findByRole("menuitemradio", { name: /preview\.pptxSingleView/ }));
		await waitFor(() => expect(singleInstances[0].fitWidth).toHaveBeenCalledOnce());
		const single = singleInstances[0];
		expect(single.opts.zoomMax).toBe(4);
		const host = container.querySelector<HTMLElement>(".inno-ooxml-single-stage")!;
		let width = 1500;
		Object.defineProperty(host, "clientWidth", { get: () => width });
		await act(async () => resize());
		await waitFor(() => expect(single.fitWidth).toHaveBeenCalledTimes(2));
		fireEvent.click(screen.getByRole("button", { name: "preview.zoomIn" }));
		width = 900;
		await act(async () => resize());
		expect(single.fitWidth).toHaveBeenCalledTimes(2);
	});

	it("toggles between continuous scroll and single-slide mode (and back) without DOM removeChild errors", async () => {
		render(<PptxPreview file={pptxFile} />);
		await waitFor(() => expect(screen.getByText("/ 12")).toBeTruthy());
		fireEvent.pointerDown(screen.getByRole("button", { name: "preview.pptxScrollView" }));
		expect(await screen.findByRole("separator")).toBeTruthy();
		fireEvent.click(await screen.findByRole("menuitemradio", { name: /preview\.pptxSingleView/ }));
		await waitFor(() => expect(singleInstances).toHaveLength(1));
		expect(scrollInstances[0].destroy).toHaveBeenCalledTimes(1);
		expect(singleInstances[0].fitWidth).toHaveBeenCalledTimes(1);
		fireEvent.click(screen.getByRole("button", { name: "preview.nextPage" }));
		expect(singleInstances[0].goToSlide).toHaveBeenCalledWith(1);

		// Switching back from single-slide (where PptxViewer reparented <canvas>) to scroll must not throw.
		fireEvent.pointerDown(screen.getByRole("button", { name: "preview.pptxSingleView" }));
		fireEvent.click(await screen.findByRole("menuitemradio", { name: /preview\.pptxScrollView/ }));
		await waitFor(() => expect(scrollInstances).toHaveLength(2));
		expect(singleInstances[0].destroy).toHaveBeenCalledTimes(1);
	});

	it("switches to LibreOffice high-fidelity PDF view and back to fast preview", async () => {
		render(<PptxPreview file={pptxFile} />);
		await waitFor(() => expect(screen.getByText("/ 12")).toBeTruthy());
		fireEvent.pointerDown(screen.getByRole("button", { name: "preview.pptxScrollView" }));
		fireEvent.click(await screen.findByRole("menuitemradio", { name: /preview\.wordPdfView/ }));
		await waitFor(() => expect(screen.getByTitle(pptxFile.name).getAttribute("data-url")).toBe(pdfStreamUrl));
		expect(fetch).toHaveBeenCalledWith(`${pptxFile.pdfPreviewUrl}&metadata=1`, expect.objectContaining({ cache: "no-store" }));

		fireEvent.pointerDown(screen.getByRole("button", { name: "preview.wordPdfView" }));
		fireEvent.click(await screen.findByRole("menuitemradio", { name: /preview\.pptxScrollView/ }));
		await waitFor(() => expect(scrollInstances).toHaveLength(2));
	});

	it("navigates to Plugins and queues LibreOffice auto-install when engine is missing", async () => {
		setOfficePluginStatus("missing");
		render(<PptxPreview file={pptxFile} />);
		await waitFor(() => expect(screen.getByText("/ 12")).toBeTruthy());
		fireEvent.pointerDown(screen.getByRole("button", { name: "preview.pptxScrollView" }));
		fireEvent.click(await screen.findByRole("menuitemradio", { name: /preview\.wordPdfView/ }));
		expect(useAppStore.getState().page).toBe("plugins");
		expect(usePluginsStore.getState().pendingFocusPluginId).toBe("office-engine");
		expect(usePluginsStore.getState().pendingAutoInstallOffice).toBe(true);
	});

	it("falls back to legacy Python SVG endpoint on user action when Canvas rendering fails", async () => {
		nextScrollLoadImpl = () => Promise.reject(new Error("unsupported slide"));
		render(<PptxPreview file={pptxFile} />);
		expect((await screen.findByRole("alert")).textContent).toContain("unsupported slide");
		fireEvent.click(screen.getByRole("button", { name: "preview.pptxUseLegacySvg" }));
		await waitFor(() => expect(fetch).toHaveBeenCalledWith(pptxFile.previewUrl, expect.objectContaining({ signal: expect.any(AbortSignal) })));
		expect(await screen.findByText("preview.pptxSlide")).toBeTruthy();
	});

	it("sanitizes legacy SVG slide markup before rendering", async () => {
		nextScrollLoadImpl = () => Promise.reject(new Error("unsupported slide"));
		vi.stubGlobal("fetch", vi.fn(async () => ({
			ok: true,
			json: async () => ({
				slides: [{
					index: 1,
					svg: '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><rect width="10" height="10" /></svg>',
				}],
				canvasPx: [960, 540],
			}),
		})));
		const { container } = render(<PptxPreview file={pptxFile} />);
		await screen.findByRole("alert");
		fireEvent.click(screen.getByRole("button", { name: "preview.pptxUseLegacySvg" }));
		await screen.findByText("preview.pptxSlide");
		const slideHost = container.querySelector(".pptx-slide")!;
		const renderedMarkup = slideHost.shadowRoot?.innerHTML ?? slideHost.innerHTML;
		expect(slideHost.shadowRoot).not.toBeNull();
		expect(renderedMarkup).toContain("<rect");
		expect(renderedMarkup).not.toContain("<script");
		expect(renderedMarkup).not.toContain("onload");
	});
});
