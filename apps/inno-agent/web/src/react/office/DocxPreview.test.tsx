import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "../../stores/app-store.js";
import { usePluginsStore } from "../../stores/plugins-store.js";
import type { PluginDescriptor } from "../../types/plugins.js";
import type { WorkspaceFileDetail } from "../../types/workspace.js";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import DocxPreview from "./DocxPreview.js";

const mockInstances: Array<{
	load: ReturnType<typeof vi.fn>;
	destroy: ReturnType<typeof vi.fn>;
	scrollToPage: ReturnType<typeof vi.fn>;
	zoomIn: ReturnType<typeof vi.fn>;
	zoomOut: ReturnType<typeof vi.fn>;
	setScale: (scale: number) => void;
	fitWidth: ReturnType<typeof vi.fn>;
	getScale: () => number;
	pageCount: number;
	topVisiblePage: number;
	opts: Record<string, unknown>;
}> = [];

let initialScale = 1;
let nextLoadImpl: ((source: string | ArrayBuffer) => Promise<void>) | null = null;

vi.mock("./ooxml-preview-utils.js", () => ({
	createOoxmlFontSources: () => [{ __mockFonts: true }],
	normalizeDocxForOoxmlPreview: (buf: ArrayBuffer) => buf,
}));
vi.mock("@silurus/ooxml/math", () => ({ math: { __mockMath: true } }));
vi.mock("@silurus/ooxml/docx", () => ({
	DocxScrollViewer: vi.fn().mockImplementation(function (this: unknown, _container: HTMLElement, opts: Record<string, unknown> = {}) {
		let scale = initialScale;
		const inst = {
			pageCount: 5,
			topVisiblePage: 0,
			opts,
			load: vi.fn((source: string | ArrayBuffer) => {
				if (nextLoadImpl) {
					const fn = nextLoadImpl;
					nextLoadImpl = null;
					return fn(source);
				}
				return Promise.resolve();
			}),
			destroy: vi.fn(),
			scrollToPage: vi.fn(),
			zoomIn: vi.fn(),
			zoomOut: vi.fn(),
			setScale: vi.fn((value: number) => {
				scale = value;
				(opts.onScaleChange as (scale: number) => void)(value);
			}),
			fitWidth: vi.fn(),
			getScale: vi.fn(() => scale),
		};
		mockInstances.push(inst);
		return inst;
	}),
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("./PdfPreview.js", () => ({ default: ({ url, name }: { url: string; name: string }) => <div title={name} data-url={url} /> }));

const docxFile: WorkspaceFileDetail = {
	path: "report.docx",
	name: "report.docx",
	kind: "office",
	format: "docx",
	mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	size: 123,
	updatedAt: "version1",
	url: "/api/workspace/raw?path=report.docx",
	previewUrl: "/api/workspace/word-preview?path=report.docx",
};

const legacyDocFile: WorkspaceFileDetail = {
	...docxFile,
	path: "legacy.doc",
	name: "legacy.doc",
	format: "doc",
	url: "/api/workspace/raw?path=legacy.doc",
	previewUrl: "/api/workspace/word-preview?path=legacy.doc",
};

const previewUrl = "/api/workspace/word-preview?path=report.docx&v=version1";
const pdfResponse = () => ({ ok: true, json: async () => ({ url: previewUrl, size: 123 }) });
const rawDocxResponse = () => ({ ok: true, arrayBuffer: async () => new Uint8Array([80, 75, 3, 4]).buffer });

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
	mockInstances.length = 0;
	initialScale = 1;
	nextLoadImpl = null;
	useAppStore.getState().setPage("chat", "none");
	setOfficePluginStatus("available");
	vi.stubGlobal("fetch", vi.fn((url: string) => {
		if (String(url).includes("/api/workspace/raw")) return Promise.resolve(rawDocxResponse());
		return Promise.resolve(pdfResponse());
	}));
});

afterEach(() => {
	cleanup();
	delete document.documentElement.dataset.theme;
	vi.unstubAllGlobals();
});

describe("Word preview (@silurus/ooxml + LibreOffice PDF fallback)", () => {
	it.each(["light", "dark"])("renders .docx directly via DocxScrollViewer in %s mode without calling word-preview", async (theme) => {
		document.documentElement.dataset.theme = theme;
		render(<DocxPreview file={docxFile} />);
		await waitFor(() => expect(screen.getByText("/ 5")).toBeTruthy());
		expect(mockInstances).toHaveLength(1);
		expect(mockInstances[0].opts.mode).toBe("worker");
		expect(mockInstances[0].opts.progressiveLayout).toBe(false);
		expect(mockInstances[0].opts.overscan).toBe(3);
		expect(mockInstances[0].opts.cjkFallback).toBe("sc");
		expect(mockInstances[0].load).toHaveBeenCalledWith(expect.any(ArrayBuffer));
		expect(fetch).toHaveBeenCalledWith(expect.stringContaining("/api/workspace/raw?path=report.docx&v="), expect.any(Object));
		expect(fetch).not.toHaveBeenCalledWith(expect.stringContaining("/api/workspace/word-preview"), expect.anything());
	});

	it("keeps Word fit below 100% on wide windows and leaves manual zoom alone", async () => {
		initialScale = 1.9;
		let resize = () => {};
		vi.stubGlobal("ResizeObserver", class {
			constructor(callback: () => void) { resize = callback; }
			observe() {}
			disconnect() {}
		});
		const { container } = render(<DocxPreview file={docxFile} />);
		const host = container.querySelector<HTMLElement>(".inno-ooxml-host")!;
		let width = 1552;
		Object.defineProperty(host, "clientWidth", { get: () => width });
		await waitFor(() => expect(screen.getByText("/ 5")).toBeTruthy());
		const viewer = mockInstances[0];
		expect(viewer.getScale()).toBe(1);
		expect(viewer.opts.enableTextSelection).toBe(true);
		width = 432;
		act(() => resize());
		expect(viewer.getScale()).toBeCloseTo(0.5);
		width = 1552;
		act(() => resize());
		expect(viewer.getScale()).toBe(1);
		act(() => viewer.setScale(1.2));
		width = 512;
		act(() => resize());
		expect(viewer.getScale()).toBe(1.2);
		fireEvent.click(screen.getByRole("button", { name: "preview.fitWidth" }));
		expect(viewer.getScale()).toBeCloseTo(0.6);
	});

	it("destroys the previous viewer and reloads after the same .docx is saved", async () => {
		const { rerender } = render(<DocxPreview file={docxFile} />);
		await waitFor(() => expect(screen.getByText("/ 5")).toBeTruthy());
		rerender(<DocxPreview file={{ ...docxFile, updatedAt: "version2" }} />);
		await waitFor(() => expect(mockInstances).toHaveLength(2));
		expect(mockInstances[0].destroy).toHaveBeenCalledTimes(1);
		expect(fetch).toHaveBeenCalledWith(expect.stringContaining("version2"), expect.any(Object));
	});

	it("allows switching a .docx to LibreOffice PDF view and back to fast preview", async () => {
		render(<DocxPreview file={docxFile} />);
		await waitFor(() => expect(screen.getByText("/ 5")).toBeTruthy());
		fireEvent.pointerDown(screen.getByRole("button", { name: "preview.wordSwitchToPdf" }));
		fireEvent.click(await screen.findByRole("menuitemradio", { name: /preview\.wordPdfView/ }));
		await waitFor(() => expect(screen.getByTitle(docxFile.name).getAttribute("data-url")).toBe(previewUrl));
		expect(fetch).toHaveBeenCalledWith(`${docxFile.previewUrl}&metadata=1`, expect.objectContaining({ cache: "no-store" }));
		fireEvent.pointerDown(screen.getByRole("button", { name: "preview.wordSwitchToFast" }));
		fireEvent.click(await screen.findByRole("menuitemradio", { name: /preview\.wordFastView/ }));
		await waitFor(() => expect(mockInstances).toHaveLength(2));
	});

	it("navigates to Plugins and queues LibreOffice auto-install when missing", async () => {
		setOfficePluginStatus("missing");
		render(<DocxPreview file={docxFile} />);
		await waitFor(() => expect(screen.getByText("/ 5")).toBeTruthy());
		fireEvent.pointerDown(screen.getByRole("button", { name: "preview.wordSwitchToPdf" }));
		fireEvent.click(await screen.findByRole("menuitemradio", { name: /preview\.wordPdfView/ }));
		expect(useAppStore.getState().page).toBe("plugins");
		expect(usePluginsStore.getState().pendingFocusPluginId).toBe("office-engine");
		expect(usePluginsStore.getState().pendingAutoInstallOffice).toBe(true);
	});

	it("shows retry and PDF fallback when .docx Canvas rendering fails", async () => {
		nextLoadImpl = () => Promise.reject(new Error("corrupt ooxml"));
		render(<DocxPreview file={docxFile} />);
		expect((await screen.findByRole("alert")).textContent).toContain("preview.docxFailed");
		fireEvent.click(screen.getByRole("button", { name: "preview.wordPdfView" }));
		await waitFor(() => expect(screen.getByTitle(docxFile.name).getAttribute("data-url")).toBe(previewUrl));
	});

	it("uses LibreOffice PDF pipeline directly for legacy .doc files", async () => {
		render(<DocxPreview file={legacyDocFile} />);
		expect(screen.getByRole("status").textContent).toContain("preview.wordOpening");
		await waitFor(() => expect(screen.getByTitle(legacyDocFile.name).getAttribute("data-url")).toBe(previewUrl));
		expect(mockInstances).toHaveLength(0);
	});

	it.each(["light", "dark"])("shows actionable LibreOffice engine errors and install action for legacy .doc in %s mode", async (theme) => {
		document.documentElement.dataset.theme = theme;
		setOfficePluginStatus("missing");
		vi.mocked(fetch).mockResolvedValueOnce({ ok: false, json: async () => ({ code: "WORD_ENGINE_UNAVAILABLE" }) } as Response);
		render(<DocxPreview file={legacyDocFile} />);
		expect((await screen.findByRole("alert")).textContent).toContain("preview.wordEngineMissing");
		fireEvent.click(screen.getByRole("button", { name: /preview.wordInstallEngine/ }));
		expect(useAppStore.getState().page).toBe("plugins");
		expect(usePluginsStore.getState().pendingFocusPluginId).toBe("office-engine");
		expect(usePluginsStore.getState().pendingAutoInstallOffice).toBe(true);
		fireEvent.click(screen.getByRole("button", { name: /preview.wordRetry/ }));
		await screen.findByTitle(legacyDocFile.name);
	});
});
