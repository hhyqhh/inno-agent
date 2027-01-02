// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { watchWordSlide } from "./word-slide.js";

const fit = { type: "fit", fit: "pageWidth", minZoom: 0.5, maxZoom: 1 } as const;
const fixed = { type: "fixed" } as const;

function fixture(initial: typeof fit | typeof fixed = fit) {
	document.body.innerHTML = `<aside class="workspace-panel"><section>
		<div class="docx-editor__scroll-container">
			<div class="docx-paginated-surface" style="will-change: opacity">
				<div class="docx-page" style="width:400px"></div>
			</div>
		</div></section></aside>`;
	const panel = document.querySelector("aside")!;
	const stage = document.querySelector("section")!;
	const viewport = stage.querySelector<HTMLElement>(".docx-editor__scroll-container")!;
	const surface = viewport.querySelector<HTMLElement>(".docx-paginated-surface")!;
	Object.defineProperties(viewport, { clientHeight: { value: 600 }, scrollHeight: { value: 4048 } });
	Object.defineProperties(surface, { offsetWidth: { value: 400 }, offsetHeight: { value: 4000 }, offsetTop: { value: 24 } });
	Object.defineProperty(surface.firstElementChild, "offsetWidth", { value: 400 });
	let resize: (width: number) => void;
	const disconnect = vi.fn();
	vi.stubGlobal("ResizeObserver", class {
		constructor(callback: (entries: { contentRect: { width: number } }[]) => void) {
			resize = width => callback([{ contentRect: { width } }]);
		}
		observe() {}
		disconnect = disconnect;
	});
	let zoom = 0.5;
	let mode = initial;
	const editor = {
		getZoom: () => zoom,
		getZoomMode: () => mode,
		setZoomMode: vi.fn((next: typeof fit | typeof fixed) => {
			mode = next;
			if (next.type === "fit") zoom = 1;
			return { ok: true, changed: false } as const;
		}),
	};
	const cleanup = watchWordSlide(stage, editor);
	if (!cleanup) throw new Error("Missing workspace panel");
	return { panel, viewport, surface, editor, cleanup, disconnect, resize: (width: number) => resize(width), zoomTo: (value: number) => { zoom = value; } };
}

afterEach(() => {
	document.body.replaceChildren();
	vi.unstubAllGlobals();
});

it("scales the shared page surface through reversals and refits once at the same document point", async () => {
	const { panel, viewport, surface, editor, cleanup, disconnect, resize } = fixture();
	viewport.scrollTop = 1000;
	panel.dataset.animateWidth = "word";
	await Promise.resolve();
	expect(editor.setZoomMode).toHaveBeenCalledWith(fixed);
	resize(648);
	expect(surface.style.transform).toContain("scale(1.5)");
	resize(448);
	resize(1400);
	expect(surface.style.transform).toContain("scale(2)");
	expect(editor.setZoomMode).toHaveBeenCalledOnce();
	delete panel.dataset.animateWidth;
	await Promise.resolve();
	expect(editor.setZoomMode).toHaveBeenLastCalledWith(fit);
	expect(viewport.scrollTop).toBe(2276);
	expect(surface.style.transform).toBe("");
	expect(surface.style.willChange).toBe("opacity");
	expect(viewport.style.overflowX).toBe("");
	cleanup();
	expect(disconnect).toHaveBeenCalledOnce();
});

it("restores hit testing before pointer input and ignores a late resize or cleanup", async () => {
	const { panel, surface, editor, cleanup, resize, disconnect } = fixture();
	panel.dataset.animateWidth = "word";
	await Promise.resolve();
	resize(648);
	surface.dispatchEvent(new Event("pointerdown", { bubbles: true }));
	expect(surface.style.transform).toBe("");
	expect(editor.getZoomMode()).toBe(fit);
	resize(1024);
	cleanup();
	expect(surface.style.transform).toBe("");
	expect(disconnect).toHaveBeenCalledOnce();
});

it("keeps manual zoom, including changes during an in-flight slide", async () => {
	const manual = fixture(fixed);
	manual.panel.dataset.animateWidth = "word";
	await Promise.resolve();
	manual.cleanup();
	expect(manual.editor.setZoomMode).not.toHaveBeenCalled();
	const auto = fixture();
	auto.panel.dataset.animateWidth = "word";
	await Promise.resolve();
	auto.zoomTo(1.4);
	auto.cleanup();
	expect(auto.editor.getZoom()).toBe(1.4);
	expect(auto.editor.getZoomMode()).toEqual(fixed);
});

it("ignores other panels and restores the bottom anchor when the active tab changes", async () => {
	const { panel, editor, viewport, cleanup } = fixture();
	viewport.scrollTop = 3448;
	panel.dataset.animateWidth = "pptx";
	await Promise.resolve();
	expect(editor.setZoomMode).not.toHaveBeenCalled();
	panel.dataset.animateWidth = "word";
	await Promise.resolve();
	cleanup();
	expect(editor.getZoomMode()).toBe(fit);
	// A browser clamps the assignment to its new maximum.
	expect(viewport.scrollTop).toBe(viewport.scrollHeight);
});

it("uses the same compositor slide while the native window edge is moving", async () => {
	const { panel, editor, surface, cleanup, resize } = fixture();
	document.body.dataset.windowResizing = "w";
	await Promise.resolve();
	expect(editor.setZoomMode).toHaveBeenCalledWith(fixed);
	resize(500);
	expect(surface.style.transform).toContain("scale(1.13");
	delete document.body.dataset.windowResizing;
	await Promise.resolve();
	expect(editor.setZoomMode).toHaveBeenLastCalledWith(fit);
	expect(surface.style.transform).toBe("");
	expect(panel.dataset.animateWidth).toBeUndefined();
	cleanup();
});

it("leaves a fixed-width Word split alone when resizing the session sidebar", async () => {
	const { panel, editor, cleanup } = fixture();
	panel.classList.add("app-layout--workspace-half");
	document.body.classList.add("inno-ui-resizing-columns");
	await Promise.resolve();
	document.body.classList.remove("inno-ui-resizing-columns");
	await Promise.resolve();
	expect(editor.setZoomMode).not.toHaveBeenCalled();
	cleanup();
});

it("keeps the auto-centred Word surface centred when the sidebar moves in full view", async () => {
	const { panel, editor, surface, cleanup, resize } = fixture();
	panel.classList.add("app-layout--workspace-full");
	document.body.classList.add("inno-ui-resizing-columns");
	await Promise.resolve();
	expect(editor.setZoomMode).toHaveBeenCalledWith(fixed);
	resize(500);
	expect(surface.style.transform).toContain("scale(1.13");
	expect(surface.style.transform).toMatch(/^translate\(0px[,)]/);
	document.body.classList.remove("inno-ui-resizing-columns");
	await Promise.resolve();
	expect(editor.setZoomMode).toHaveBeenLastCalledWith(fit);
	expect(surface.style.transform).toBe("");
	cleanup();
});
