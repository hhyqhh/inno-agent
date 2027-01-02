import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { flushSharedResizeCallbacks } from "../hooks.js";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import PdfPreview from "./PdfPreview.js";

const state = vi.hoisted(() => ({ viewers: [] as any[], tasks: [] as any[], resize: undefined as ((entries?: ResizeObserverEntry[]) => void) | undefined, disconnect: vi.fn(), navigateOutline: vi.fn(async () => {}) }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("pdfjs-dist", () => ({
	GlobalWorkerOptions: {},
	getDocument: vi.fn(() => {
		const task = { promise: Promise.resolve({ numPages: 67, getOutline: async () => [{ title: "Chapter one", dest: "chapter-one", items: [{ title: "Section one", dest: "section-one", items: [] }] }] }), destroy: vi.fn(async () => {}) };
		state.tasks.push(task);
		return task;
	}),
}));
vi.mock("pdfjs-dist/web/pdf_viewer.mjs", () => ({
	EventBus: class {
		listeners = new Map<string, Set<(data?: any) => void>>();
		on(name: string, callback: () => void) { if (!this.listeners.has(name)) this.listeners.set(name, new Set()); this.listeners.get(name)!.add(callback); }
		off(name: string, callback: () => void) { this.listeners.get(name)?.delete(callback); }
		dispatch(name: string, data?: any) { this.listeners.get(name)?.forEach((callback) => callback(data)); }
	},
	PDFLinkService: class { setViewer() {} setDocument() {} goToDestination = state.navigateOutline; },
	PDFViewer: class {
		bus: any;
		container: HTMLElement | undefined;
		pagesCount = 67;
		page = 1;
		scale = 1;
		preset = "";
		scaleValueCalls: string[] = [];
		update = vi.fn();
		setDocument = vi.fn((document: unknown) => { if (document) this.bus.dispatch("pagesinit"); });
		constructor({ container, eventBus }: any) { this.container = container; this.bus = eventBus; state.viewers.push(this); }
		getPageView() { return { width: 800 * this.scale, scale: this.scale }; }
		get currentPageNumber() { return this.page; }
		set currentPageNumber(value: number) { this.page = value; this.bus.dispatch("pagechanging", { pageNumber: value }); }
		get currentScale() { return this.scale; }
		set currentScale(value: number) { this.scale = value; this.preset = String(value); this.bus.dispatch("scalechanging", { scale: value }); }
		get currentScaleValue() { return this.preset; }
		set currentScaleValue(value: string) {
			this.scaleValueCalls.push(value);
			this.preset = value;
			const w = this.container?.clientWidth ?? 0;
			this.scale = w > 40 ? Number(((w - 40) / 800).toFixed(4)) : 0.67;
			this.bus.dispatch("scalechanging", { scale: this.scale, presetValue: value });
		}
	},
}));
import { getDocument } from "pdfjs-dist";

beforeEach(() => {
	state.viewers = [];
	state.tasks = [];
	vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
		return this.classList.contains("inno-pdf-main") ? 576 : 0;
	});
	vi.stubGlobal("ResizeObserver", class {
		constructor(callback: (entries?: ResizeObserverEntry[]) => void) { state.resize = callback; }
		observe() {}
		disconnect = state.disconnect;
	});
	vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); document.body.classList.remove("workspace-resizing", "inno-ui-resizing-columns"); delete document.body.dataset.windowResizing; delete document.body.dataset.windowLayoutResizing; vi.clearAllMocks(); vi.unstubAllGlobals(); delete document.documentElement.dataset.theme; });

async function open() {
	const view = render(<PdfPreview url="/preview.pdf" name="report.docx" />);
	await waitFor(() => expect(screen.getByText("67%")).toBeTruthy());
	return view;
}
it.each(["light", "dark"])("uses app chrome and exposes no download/print actions in %s mode", async (theme) => {
	document.documentElement.dataset.theme = theme;
	await open();
	expect(getDocument).toHaveBeenCalledWith(expect.objectContaining({ url: "/preview.pdf" }));
	expect(screen.getByRole("group", { name: "preview.pdfControls" })).toBeTruthy();
	expect(screen.getByRole("button", { name: "preview.previousPage" }).hasAttribute("disabled")).toBe(true);
	expect(document.querySelector("iframe")).toBeNull();
	expect(screen.queryByRole("button", { name: /download|print/i })).toBeNull();
	document.documentElement.dataset.theme = theme === "dark" ? "light" : "dark";
	expect(state.tasks).toHaveLength(1);
});
it("navigates, validates page input and follows continuous scrolling", async () => {
	await open();
	const input = screen.getByRole("textbox", { name: "preview.currentPage" }) as HTMLInputElement;
	fireEvent.click(screen.getByRole("button", { name: "preview.nextPage" }));
	expect(input.value).toBe("2");
	fireEvent.change(input, { target: { value: "67" } });
	fireEvent.keyDown(input, { key: "Enter" });
	expect(state.viewers[0].currentPageNumber).toBe(67);
	expect(screen.getByRole("button", { name: "preview.nextPage" }).hasAttribute("disabled")).toBe(true);
	for (const value of ["0", "68", "1.5", "garbage", ""]) {
		fireEvent.change(input, { target: { value } });
		fireEvent.blur(input);
		expect(input.value).toBe("67");
	}
	act(() => state.viewers[0].bus.dispatch("pagechanging", { pageNumber: 12 }));
	expect(input.value).toBe("12");
});
it("keeps fit-width on resize, preserves explicit zoom and restores fit-width", async () => {
	await open();
	const viewer = state.viewers[0];
	act(() => state.resize?.());
	expect(screen.getByRole("button", { name: "preview.fitWidth" }).getAttribute("aria-pressed")).toBe("true");
	fireEvent.click(screen.getByRole("button", { name: "preview.zoomIn" }));
	expect(viewer.currentScale).toBeCloseTo(0.804);
	expect(screen.getByRole("button", { name: "preview.fitWidth" }).getAttribute("aria-pressed")).toBe("false");
	act(() => state.resize?.());
	expect(viewer.currentScale).toBeCloseTo(0.804);
	fireEvent.click(screen.getByRole("button", { name: "preview.fitWidth" }));
	expect(screen.getByRole("button", { name: "preview.fitWidth" }).getAttribute("aria-pressed")).toBe("true");
	act(() => viewer.bus.dispatch("scalechanging", { scale: 4 }));
	expect(screen.getByRole("button", { name: "preview.zoomIn" }).hasAttribute("disabled")).toBe(true);
});
it("releases rendering, range requests, listeners and resize subscription on unmount", async () => {
	const view = await open();
	view.unmount();
	expect(state.tasks[0].destroy).toHaveBeenCalledOnce();
	expect(state.viewers[0].setDocument).toHaveBeenLastCalledWith(null);
	expect(state.disconnect).toHaveBeenCalledOnce();
	for (const listeners of state.viewers[0].bus.listeners.values()) expect(listeners.size).toBe(0);
});
it("offers a working retry after PDF loading fails", async () => {
	vi.mocked(getDocument).mockImplementationOnce(() => ({ promise: Promise.reject(new Error("bad PDF")), destroy: vi.fn(async () => {}) }) as any);
	render(<PdfPreview url="/preview.pdf" name="report.docx" />);
	expect(await screen.findByRole("alert")).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: "preview.wordRetry" }));
	await waitFor(() => expect(screen.getByText("67%")).toBeTruthy());
	expect(screen.queryByRole("alert")).toBeNull();
});
it("retains the document outline and nested destination navigation", async () => {
	await open();
	fireEvent.click(screen.getByRole("button", { name: "preview.documentNavigation" }));
	expect(screen.getByRole("complementary", { name: "preview.documentNavigation" })).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: "Chapter one", expanded: false }));
	fireEvent.click(screen.getByRole("button", { name: "Section one" }));
	expect(state.navigateOutline).toHaveBeenCalledWith("section-one");
	fireEvent.click(screen.getByRole("button", { name: "Chapter one", expanded: true }));
	expect(screen.queryByRole("button", { name: "Section one" })).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "preview.closeNavigation" }));
	expect(screen.queryByRole("complementary")).toBeNull();
});
it.each(["ctrlKey", "metaKey"])("handles document zoom shortcuts with %s and prevents browser zoom", async (modifier) => {
	await open();
	const viewport = screen.getByLabelText("preview.documentPages");
	const viewer = state.viewers[0];
	for (const key of ["=", "+"]) {
		const event = new KeyboardEvent("keydown", { key, [modifier]: true, bubbles: true, cancelable: true });
		fireEvent(viewport, event);
		expect(event.defaultPrevented).toBe(true);
	}
	expect(viewer.currentScale).toBeCloseTo(0.67 * 1.2 * 1.2);
	fireEvent.keyDown(viewport, { key: "-", [modifier]: true });
	expect(viewer.currentScale).toBeCloseTo(0.804);
	fireEvent.keyDown(viewport, { key: "0", [modifier]: true });
	expect(viewer.currentScale).toBe(1);
	fireEvent.click(screen.getByRole("button", { name: "preview.zoomIn" }));
	fireEvent.click(screen.getByRole("button", { name: "preview.resetZoom" }));
	expect(viewer.currentScale).toBe(1);
});

it("calls viewer.update() when resetting zoom from fit mode while currentScale is already 1", async () => {
	await open();
	const viewer = state.viewers[0];
	expect(viewer.currentScale).toBe(1);
	viewer.update.mockClear();
	fireEvent.click(screen.getByRole("button", { name: "preview.resetZoom" }));
	expect(viewer.update).toHaveBeenCalledOnce();
});
it("keeps text editing, directory tab navigation and shortcuts outside the preview untouched", async () => {
	await open();
	const input = screen.getByRole("textbox", { name: "preview.currentPage" });
	const event = new KeyboardEvent("keydown", { key: "=", ctrlKey: true, bubbles: true, cancelable: true });
	fireEvent(input, event);
	expect(event.defaultPrevented).toBe(false);
	fireEvent.keyDown(document.body, { key: "=", ctrlKey: true });
	fireEvent.keyDown(screen.getByLabelText("preview.documentPages"), { key: "=", ctrlKey: true, altKey: true });
	expect(screen.getByText("67%")).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: "preview.documentNavigation" }));
	fireEvent.keyDown(screen.getByRole("tab", { name: "preview.documentOutline" }), { key: "End" });
	expect(state.viewers[0].currentPageNumber).toBe(1);
});
it("supports page navigation keys only in the reading area", async () => {
	await open();
	const viewport = screen.getByLabelText("preview.documentPages");
	fireEvent.keyDown(viewport, { key: "PageDown" });
	expect(state.viewers[0].currentPageNumber).toBe(2);
	fireEvent.keyDown(viewport, { key: "PageUp" });
	expect(state.viewers[0].currentPageNumber).toBe(1);
	fireEvent.keyDown(viewport, { key: "End" });
	expect(state.viewers[0].currentPageNumber).toBe(67);
	fireEvent.keyDown(viewport, { key: "PageDown" });
	expect(state.viewers[0].currentPageNumber).toBe(67);
	fireEvent.keyDown(viewport, { key: "Home" });
	expect(state.viewers[0].currentPageNumber).toBe(1);
});
it("zooms the document with Ctrl+wheel, preserves normal scrolling and removes the listener on unmount", async () => {
	const view = await open();
	const viewport = screen.getByLabelText("preview.documentPages");
	const normal = new WheelEvent("wheel", { deltaY: -100, bubbles: true, cancelable: true });
	fireEvent(viewport, normal);
	expect(normal.defaultPrevented).toBe(false);
	expect(screen.getByText("67%")).toBeTruthy();
	const modified = new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true });
	fireEvent(viewport, modified);
	expect(modified.defaultPrevented).toBe(true);
	await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
	expect(state.viewers[0].currentScale).toBeCloseTo(0.67 * Math.exp(0.2));
	view.unmount();
	const afterUnmount = new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true });
	viewport.dispatchEvent(afterUnmount);
	expect(afterUnmount.defaultPrevented).toBe(false);
});
it.each(["drag", "fullscreen"])("keeps the native PDF canvas and selectable text through %s in both directions", async (gesture) => {
	const view = await open();
	const viewer = state.viewers[0];
	const scroll = screen.getByLabelText("preview.documentPages");
	const pages = view.container.querySelector<HTMLElement>(".pdfViewer")!;
	const viewport = scroll.parentElement!;
	const select = document.createElement("span");
	select.textContent = "selectable";
	pages.append(select);
	scroll.scrollTop = 400;
	const resize = (width: number) => {
		Object.defineProperty(viewport, "clientWidth", { configurable: true, value: width });
		act(() => state.resize?.([{ contentRect: { width } } as ResizeObserverEntry]));
	};
	const slide = (width: number) => {
		viewer.update.mockClear();
		if (gesture === "drag") document.body.classList.add("workspace-resizing");
		else view.container.setAttribute("data-animate-width", "");
		resize(740);
		resize(width);
		expect(viewer.update).not.toHaveBeenCalled();
		expect(pages.style.transform).toContain("scale(");
		document.body.classList.remove("workspace-resizing");
		view.container.removeAttribute("data-animate-width");
		act(() => flushSharedResizeCallbacks());
		expect(viewer.update).toHaveBeenCalledTimes(1);
		expect(pages.style.transform).toBe("");
		expect(viewer.currentScale).toBe(1);
		expect(select.isConnected).toBe(true);
		expect(scroll.scrollTop).toBe(400);
	};
	slide(1560);
	expect(screen.getByText("100%")).toBeTruthy();
	expect(scroll.style.transform).toBe("");
	slide(576);
	expect(screen.getByText("67%")).toBeTruthy();
	expect(scroll.style.transform).toBe("scale(0.67)");
	expect(viewer.scaleValueCalls).toHaveLength(0);
});

it("caps automatic fit at 100% without limiting manual zoom and refits when requested", async () => {
	await open();
	const viewer = state.viewers[0];
	const scroll = screen.getByLabelText("preview.documentPages");
	const viewport = scroll.parentElement!;
	const resize = (width: number) => {
		Object.defineProperty(viewport, "clientWidth", { configurable: true, value: width });
		act(() => state.resize?.([{ contentRect: { width } } as ResizeObserverEntry]));
	};
	resize(1560);
	expect(screen.getByText("100%")).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: "preview.zoomIn" }));
	resize(480);
	expect(viewer.currentScale).toBe(1.2);
	expect(screen.getByText("120%")).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: "preview.fitWidth" }));
	expect(screen.getByText("55%")).toBeTruthy();
	expect(viewer.currentScale).toBe(1);
	resize(1560);
	expect(screen.getByText("100%")).toBeTruthy();
	expect(scroll.style.transform).toBe("");
});

it("cancels the live transform without re-rendering when width returns to its start", async () => {
	await open();
	const viewer = state.viewers[0];
	const pages = document.querySelector<HTMLElement>(".pdfViewer")!;
	viewer.update.mockClear();
	document.body.classList.add("workspace-resizing");
	act(() => state.resize?.([{ contentRect: { width: 700 } } as ResizeObserverEntry]));
	expect(pages.style.transform).toContain("scale(");
	document.body.classList.remove("workspace-resizing");
	act(() => flushSharedResizeCallbacks());
	expect(pages.style.transform).toBe("");
	expect(viewer.update).not.toHaveBeenCalled();
});

it("fits each native resize before paint, including wide reversals, and commits once", async () => {
	await open();
	const viewer = state.viewers[0];
	const pages = document.querySelector<HTMLElement>(".pdfViewer")!;
	const viewport = screen.getByLabelText("preview.documentPages").parentElement!;
	viewer.update.mockClear();
	document.body.dataset.windowLayoutResizing = "";
	// A frame queued by ResizeObserver only runs after this width has painted.
	vi.stubGlobal("requestAnimationFrame", vi.fn(() => 1));
	for (const width of [900, 255, 846, 280, 700]) {
		Object.defineProperty(viewport, "clientWidth", { configurable: true, value: width });
		act(() => state.resize?.([{ contentRect: { width } } as ResizeObserverEntry]));
		const ratio = Number(pages.style.transform.match(/scale\(([^)]+)\)/)?.[1]);
		expect(800 * 0.67 * ratio).toBeCloseTo(Math.min(width - 40, 800));
		expect(screen.getByText(`${Math.round(Math.min(100, (width - 40) / 8))}%`)).toBeTruthy();
	}
	expect(viewer.update).not.toHaveBeenCalled();
	delete document.body.dataset.windowLayoutResizing;
	act(() => flushSharedResizeCallbacks());
	expect(viewer.update).toHaveBeenCalledTimes(1);
	expect(pages.style.transform).toBe("");
	expect(screen.getByText("83%")).toBeTruthy();
});

it("centres the paper between stable scrollbar gutters and keeps the last page in view", async () => {
	await open();
	const scroll = screen.getByLabelText("preview.documentPages");
	const pages = scroll.querySelector<HTMLElement>(".pdfViewer")!;
	Object.defineProperties(scroll, { clientLeft: { value: 10 }, scrollHeight: { value: 6000 } });
	scroll.scrollTop = 5000;
	document.body.dataset.windowLayoutResizing = "";
	act(() => state.resize?.([{ contentRect: { width: 308, height: 670 } } as ResizeObserverEntry]));
	const transform = pages.style.transform.match(/translate3d\(([-.\d]+)px, ([-.\d]+)px,/);
	expect(Number(transform?.[1])).toBeCloseTo(10 / 0.67 - 10);
	expect(Number(transform?.[2])).toBeCloseTo(3000);
});

it("restores the percentage on reversal and leaves manual zoom alone during window resize", async () => {
	await open();
	const pages = document.querySelector<HTMLElement>(".pdfViewer")!;
	const resize = () => act(() => state.resize?.([{ contentRect: { width: 280 } } as ResizeObserverEntry]));
	document.body.dataset.windowLayoutResizing = "";
	resize();
	expect(screen.getByText("30%")).toBeTruthy();
	delete document.body.dataset.windowLayoutResizing;
	act(() => flushSharedResizeCallbacks());
	expect(screen.getByText("67%")).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: "preview.resetZoom" }));
	document.body.dataset.windowLayoutResizing = "";
	resize();
	expect(screen.getByText("100%")).toBeTruthy();
	expect(pages.style.transform).toBe("");
});

it("restores the reading page first and prioritizes immediate cross-page selection", async () => {
	const view = await open();
	const pages = view.container.querySelector<HTMLElement>(".pdfViewer")!;
	const scroll = screen.getByLabelText("preview.documentPages");
	const layers = [1, 2, 3].map((pageNumber) => {
		const page = pages.appendChild(document.createElement("div"));
		page.className = "page";
		page.dataset.pageNumber = String(pageNumber);
		const layer = page.appendChild(document.createElement("div"));
		layer.className = "textLayer";
		return layer;
	});
	act(() => { state.viewers[0].currentPageNumber = 2; });
	view.container.setAttribute("data-animate-width", "");
	act(() => state.resize?.([{ contentRect: { width: 730 } } as ResizeObserverEntry]));
	act(() => flushSharedResizeCallbacks());
	view.container.removeAttribute("data-animate-width");
	expect(layers.map((layer) => layer.style.contentVisibility)).toEqual(["hidden", "", "hidden"]);
	fireEvent.pointerDown(scroll);
	expect(layers.every((layer) => !layer.style.contentVisibility)).toBe(true);
});

it("restores a cached selection layer when scrolling to its page and clears pending layers on unmount", async () => {
	const view = await open();
	const pages = view.container.querySelector<HTMLElement>(".pdfViewer")!;
	const layers = [1, 2, 3].map((number) => {
		const page = pages.appendChild(document.createElement("div"));
		page.className = "page";
		page.dataset.pageNumber = String(number);
		const layer = page.appendChild(document.createElement("div"));
		layer.className = "textLayer";
		return layer;
	});
	let enter!: (target: HTMLElement) => void;
	const disconnect = vi.fn();
	vi.stubGlobal("IntersectionObserver", class {
		constructor(callback: (entries: { target: Element; isIntersecting: boolean }[], source: object) => void, options: IntersectionObserverInit) {
			expect(options.root).toBe(pages.parentElement);
			expect(options.rootMargin ?? "0px").toBe("0px");
			enter = (target) => callback([{ target, isIntersecting: true }], this);
		}
		observe() {}
		unobserve() {}
		disconnect = disconnect;
	});
	document.body.classList.add("workspace-resizing");
	act(() => state.resize?.([{ contentRect: { width: 740 } } as ResizeObserverEntry]));
	document.body.classList.remove("workspace-resizing");
	act(() => flushSharedResizeCallbacks());
	enter(layers[1]);
	expect(layers.map((layer) => layer.style.contentVisibility)).toEqual(["", "", "hidden"]);
	view.unmount();
	expect(disconnect).toHaveBeenCalled();
	expect(layers[2].style.contentVisibility).toBe("");
});
