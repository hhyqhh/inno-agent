import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSharedResizeCallbacks } from "../hooks.js";
import { createScrollFit, createSingleFit, PAGE_PADDING } from "./ooxml-fit.js";

type ResizeCallback = (entries: ResizeObserverEntry[]) => void;

let resizeCallbacks: ResizeCallback[] = [];

function emitResize(width: number, height = 600) {
	const entry = {
		contentRect: { width, height } as DOMRectReadOnly,
	} as ResizeObserverEntry;
	for (const cb of [...resizeCallbacks]) cb([entry]);
}

function createScrollHostDom(initialHostWidth: number, gutterWidth = 16) {
	let hostWidth = initialHostWidth;
	let hostHeight = 600;
	const host = document.createElement("div");
	const wrapper = document.createElement("div");
	const scroll = document.createElement("div");
	wrapper.appendChild(scroll);
	host.appendChild(wrapper);
	document.body.appendChild(host);

	Object.defineProperty(host, "clientWidth", { configurable: true, get: () => hostWidth });
	Object.defineProperty(host, "clientHeight", { configurable: true, get: () => hostHeight });
	Object.defineProperty(scroll, "clientWidth", {
		configurable: true,
		get: () => {
			const pinned = Number.parseFloat(scroll.style.width);
			const w = Number.isFinite(pinned) && pinned > 0 ? pinned : hostWidth;
			return Math.max(0, w - gutterWidth);
		},
	});
	Object.defineProperty(scroll, "offsetWidth", {
		configurable: true,
		get: () => {
			const pinned = Number.parseFloat(scroll.style.width);
			return Number.isFinite(pinned) && pinned > 0 ? pinned : hostWidth;
		},
	});

	return {
		host,
		scroll,
		setSize(width: number, height = 600) {
			hostWidth = width;
			hostHeight = height;
		},
	};
}

beforeEach(() => {
	resizeCallbacks = [];
	document.body.className = "";
	vi.stubGlobal("ResizeObserver", class {
		constructor(private readonly cb: ResizeCallback) {}
		observe() { resizeCallbacks.push(this.cb); }
		disconnect() { resizeCallbacks = resizeCallbacks.filter((cb) => cb !== this.cb); }
	});
});

afterEach(() => {
	document.body.innerHTML = "";
	document.body.className = "";
	vi.unstubAllGlobals();
});

describe("createScrollFit live splitter drag preview", () => {
	it("scales and centers the scroll host via GPU transform during workspace-resizing and commits once on release", () => {
		// Natural document width = 800px; host = 848px, gutter = 16px => content = 832px, avail = 800px => scale = 1.
		const { host, scroll, setSize } = createScrollHostDom(848, 16);
		let scale = 1;
		const viewer = {
			getScale: vi.fn(() => scale),
			setScale: vi.fn((next: number) => { scale = next; }),
			fitWidth: vi.fn(),
		};

		const fit = createScrollFit(host);
		fit.attach(viewer);
		expect(viewer.setScale).not.toHaveBeenCalled();

		// Start splitter drag and shrink to 448px => avail = 448 - 16 - 32 = 400px => ratio = 0.5.
		document.body.classList.add("workspace-resizing");
		setSize(448, 600);
		emitResize(448, 600);

		expect(viewer.setScale).not.toHaveBeenCalled();
		expect(scroll.style.width).toBe("848px");
		expect(scroll.style.right).toBe("auto");
		expect(scroll.style.overflowX).toBe("hidden");
		expect(scroll.style.height).toBe("1200px");
		// tx = (448 - 848 * 0.5) / 2 = 12px
		expect(scroll.style.transform).toBe("translate3d(12px, 0px, 0px) scale(0.5)");

		// Drag back wider to 648px => avail = 600px => ratio = 0.75.
		setSize(648, 600);
		emitResize(648, 600);
		expect(viewer.setScale).not.toHaveBeenCalled();
		// tx = (648 - 848 * 0.75) / 2 = 6px
		expect(scroll.style.transform).toBe("translate3d(6px, 0px, 0px) scale(0.75)");
		expect(scroll.style.height).toBe("800px");

		// Release splitter drag: restore styles and commit exact scale once.
		document.body.classList.remove("workspace-resizing");
		flushSharedResizeCallbacks();

		expect(scroll.style.transform).toBe("");
		expect(scroll.style.width).toBe("");
		expect(scroll.style.height).toBe("");
		expect(scroll.style.right).toBe("");
		expect(scroll.style.bottom).toBe("");
		expect(scroll.style.overflowX).toBe("");
		expect(viewer.setScale).toHaveBeenCalledTimes(1);
		expect(viewer.setScale).toHaveBeenCalledWith(0.75);

		fit.disconnect();
	});

	it("keeps wide documents centered at 100% scale during drag without exceeding 1x", () => {
		// Natural document width = 800px; host = 1248px => scale = 1.
		const { host, scroll, setSize } = createScrollHostDom(1248, 16);
		let scale = 1.5; // initial fitWidth() ratio for 1200 / 800
		const viewer = {
			getScale: vi.fn(() => scale),
			setScale: vi.fn((next: number) => { scale = next; }),
			fitWidth: vi.fn(),
		};

		const fit = createScrollFit(host);
		fit.attach(viewer);
		expect(scale).toBe(1);
		viewer.setScale.mockClear();

		document.body.classList.add("workspace-resizing");
		setSize(1448, 600);
		emitResize(1448, 600);

		// Still capped at 1x, shifted right by (1448 - 1248) / 2 = 100px to stay centered.
		expect(scroll.style.transform).toBe("translate3d(100px, 0px, 0px) scale(1)");
		expect(viewer.setScale).not.toHaveBeenCalled();

		document.body.classList.remove("workspace-resizing");
		flushSharedResizeCallbacks();
		expect(scroll.style.transform).toBe("");
		expect(viewer.setScale).not.toHaveBeenCalled();

		fit.disconnect();
	});

	it("leaves manual zoom untouched during live drags and restores styles on disconnect", () => {
		const { host, scroll, setSize } = createScrollHostDom(848, 16);
		let scale = 1;
		const viewer = {
			getScale: vi.fn(() => scale),
			setScale: vi.fn((next: number) => { scale = next; }),
			fitWidth: vi.fn(),
		};

		const fit = createScrollFit(host);
		fit.attach(viewer);

		// User zooms manually.
		scale = 1.4;
		fit.onScaleChange();

		document.body.classList.add("workspace-resizing");
		setSize(500, 600);
		emitResize(500, 600);
		expect(scroll.style.transform).toBe("");

		// Re-enable auto fit, drag, then disconnect mid-drag.
		document.body.classList.remove("workspace-resizing");
		fit.fitWidth();
		document.body.classList.add("workspace-resizing");
		setSize(400, 600);
		emitResize(400, 600);
		expect(scroll.style.transform).toContain("scale(");

		fit.disconnect();
		expect(scroll.style.transform).toBe("");
		expect(scroll.style.width).toBe("");
	});

	it("ignores zero-width collapse frames safely", () => {
		const { host, scroll, setSize } = createScrollHostDom(848, 16);
		let scale = 1;
		const viewer = {
			getScale: vi.fn(() => scale),
			setScale: vi.fn((next: number) => { scale = next; }),
			fitWidth: vi.fn(),
		};

		const fit = createScrollFit(host);
		fit.attach(viewer);

		document.body.classList.add("workspace-resizing");
		setSize(0, 600);
		emitResize(0, 600);
		expect(scroll.style.transform).toBe("");

		fit.disconnect();
	});
});

describe("createSingleFit live splitter drag preview", () => {
	it("scales the slide wrapper via CSS transform during workspace-resizing and refits on release", async () => {
		let hostWidth = 832; // avail = 800
		const host = document.createElement("div");
		const wrapper = document.createElement("div");
		host.appendChild(wrapper);
		document.body.appendChild(host);
		Object.defineProperty(host, "clientWidth", { configurable: true, get: () => hostWidth });
		Object.defineProperty(wrapper, "offsetWidth", { configurable: true, get: () => 800 });

		let currentScale = 1;
		const viewer = {
			fitWidth: vi.fn(async () => {
				currentScale = Math.min(1, (hostWidth - 2 * PAGE_PADDING) / 800);
			}),
			getScale: () => currentScale,
		};

		const fit = createSingleFit(host, viewer, vi.fn());
		await fit.fitWidth();
		viewer.fitWidth.mockClear();

		document.body.classList.add("workspace-resizing");
		hostWidth = 432; // avail = 400 => ratio = 0.5
		emitResize(432, 600);

		expect(viewer.fitWidth).not.toHaveBeenCalled();
		expect(wrapper.style.transform).toBe("scale(0.5)");

		document.body.classList.remove("workspace-resizing");
		flushSharedResizeCallbacks();

		expect(wrapper.style.transform).toBe("");
		expect(viewer.fitWidth).toHaveBeenCalledTimes(1);

		fit.disconnect();
	});
});
