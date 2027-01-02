import type { Core, CytoscapeOptions } from "cytoscape";
import { readFile } from "node:fs/promises";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import "../../i18n/index.js";
import { useNotebookStore } from "../../stores/notebook-store.js";
import { renderWithTooltipProvider } from "../test-utils.js";
import { GraphView } from "./GraphView.js";

const renderer = vi.hoisted(() => ({ cy: null as Core | null }));

// Use real Cytoscape geometry/events and real force ticks, replacing only the
// canvas renderer and container measurements that jsdom cannot provide.
vi.mock("cytoscape", async (importOriginal) => {
	const { default: cytoscape } = await importOriginal<{ default: typeof import("cytoscape") }>();
	return {
		default: (options: CytoscapeOptions) => {
			const cy = cytoscape({ ...options, container: undefined, headless: true, styleEnabled: true });
			vi.spyOn(cy, "width").mockReturnValue(426);
			vi.spyOn(cy, "height").mockReturnValue(600);
			renderer.cy = cy;
			return cy;
		},
	};
});

let themeStyle: HTMLStyleElement;
let themeCss: string;

beforeAll(async () => {
	themeCss = await readFile("apps/inno-agent/web/src/themes.css", "utf8");
});

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("matchMedia", vi.fn((query: string) => ({
		matches: false, media: query, onchange: null,
		addListener: vi.fn(), removeListener: vi.fn(),
		addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
	})));
	themeStyle = document.createElement("style");
	themeStyle.textContent = themeCss;
	document.head.appendChild(themeStyle);
	useNotebookStore.setState(useNotebookStore.getInitialState(), true);
	useNotebookStore.setState({
		nodes: [
			{ id: "a", title: "Page A", type: "source", tags: [], community: 0 },
			{ id: "b", title: "Page B", type: "entity", tags: [], community: 0 },
			{ id: "c", title: "Page C", type: "concept", tags: [], community: 0 },
			{ id: "isolate", title: "Isolated page", type: "analysis", tags: [], community: 1 },
		],
		edges: [
			{ source: "a", target: "b", type: "link", weight: 1 },
			{ source: "b", target: "c", type: "link", weight: 1 },
		],
		selectedNodeId: null,
		searchQuery: "",
		isLoadingGraph: false,
		communities: null,
	});
});

afterEach(() => {
	cleanup();
	useNotebookStore.setState(useNotebookStore.getInitialState(), true);
	renderer.cy = null;
	themeStyle.remove();
	document.documentElement.removeAttribute("data-theme");
	delete document.body.dataset.windowLayoutResizing;
	delete document.body.dataset.windowResizing;
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

function settle() {
	act(() => vi.advanceTimersByTime(8_000));
}

describe("graph viewport interactions", () => {
	it("tracks live positions without rediscovering the connected components on every frame", () => {
		renderWithTooltipProvider(<GraphView />);
		const cy = renderer.cy!;
		const initial = { ...cy.pan() };
		const elements = vi.spyOn(cy, "elements");
		act(() => vi.advanceTimersByTime(160));
		expect(cy.pan()).not.toEqual(initial);
		expect(elements.mock.calls.filter(([selector]) => selector === ":visible")).toHaveLength(0);

		act(() => useNotebookStore.getState().selectNode("isolate"));
		act(() => vi.advanceTimersByTime(160));
		expect(cy.getElementById("isolate").renderedPosition()).toEqual({ x: 213, y: 300 });
		act(() => useNotebookStore.getState().selectNode(null));
		act(() => vi.advanceTimersByTime(160));
		expect(cy.getElementById("isolate").renderedPosition().x).not.toBeCloseTo(213);
	});

	it("restores graph selection when refreshed data replaces the canvas", () => {
		useNotebookStore.setState({ selectedNodeId: "b" });
		renderWithTooltipProvider(<GraphView />);
		const initial = renderer.cy!;
		act(() => useNotebookStore.setState((s) => ({ edges: s.edges.slice(1) })));
		expect(renderer.cy).not.toBe(initial);
		expect(renderer.cy!.getElementById("b").selected()).toBe(true);
	});

	it("recenters after the force layout settles and does so only once", () => {
		renderWithTooltipProvider(<GraphView />);
		const cy = renderer.cy!;
		const initialPan = { ...cy.pan() };
		settle();
		expect(cy.zoom()).toBeGreaterThanOrEqual(1);
		expect(cy.pan()).not.toEqual(initialPan);
		const settledPan = { ...cy.pan() };
		settle();
		expect(cy.pan()).toEqual(settledPan);
	});

	it.each(["dragpan", "scrollzoom", "pinchzoom", "grab"])("preserves the user's camera after %s during layout", (gesture) => {
		renderWithTooltipProvider(<GraphView />);
		const cy = renderer.cy!;
		act(() => {
			cy.viewport({ zoom: 0.45, pan: { x: 12, y: 34 } });
			cy.emit(gesture);
		});
		settle();
		expect(cy.zoom()).toBe(0.45);
		expect(cy.pan()).toEqual({ x: 12, y: 34 });
	});

	it("keeps full-graph mode after layout and restores the default view on request", () => {
		renderWithTooltipProvider(<GraphView />);
		const cy = renderer.cy!;
		fireEvent.click(screen.getByRole("button", { name: "查看全图" }));
		const fullView = { zoom: cy.zoom(), pan: { ...cy.pan() } };
		expect(fullView.zoom).toBeLessThan(1);
		settle();
		expect(cy.zoom()).toBe(fullView.zoom);
		expect(cy.pan()).toEqual(fullView.pan);
		fireEvent.click(screen.getByRole("button", { name: "回到默认视图" }));
		expect(cy.zoom()).toBeGreaterThanOrEqual(1);
	});

	it("centers an existing selection after the layout settles", () => {
		useNotebookStore.setState({ selectedNodeId: "isolate" });
		renderWithTooltipProvider(<GraphView />);
		settle();
		expect(renderer.cy!.getElementById("isolate").renderedPosition()).toEqual({ x: 213, y: 300 });
	});

	it("responds immediately to an external selection while the layout is running", () => {
		renderWithTooltipProvider(<GraphView />);
		act(() => useNotebookStore.getState().selectNode("isolate"));
		expect(renderer.cy!.getElementById("isolate").renderedPosition()).toEqual({ x: 213, y: 300 });
		settle();
		expect(renderer.cy!.getElementById("isolate").renderedPosition()).toEqual({ x: 213, y: 300 });
	});

	it("reveals the hovered name without labelling every neighbor", () => {
		renderWithTooltipProvider(<GraphView />);
		const cy = renderer.cy!;
		act(() => cy.getElementById("b").emit("mouseover"));
		expect(cy.getElementById("b").style("label")).toBe("Page B");
		expect(cy.getElementById("a").style("label")).toBe("");
		expect(cy.getElementById("c").style("label")).toBe("");
		expect(cy.getElementById("a").hasClass("hl")).toBe(true);
		act(() => cy.getElementById("a").emit("mouseover"));
		expect(cy.getElementById("a").style("label")).toBe("Page A");
		expect(cy.nodes(".focus").length).toBe(1);
	});

	it.each([
		["light", "rgb(68,71,70)"],
		["dark", "rgb(197,197,197)"],
	])("keeps readable default labels and theme colors in %s", (theme, labelColor) => {
		document.documentElement.setAttribute("data-theme", theme);
		renderWithTooltipProvider(<GraphView />);
		settle();
		const node = renderer.cy!.getElementById("a");
		expect(Number(node.numericStyle("font-size")) * renderer.cy!.zoom()).toBeGreaterThanOrEqual(12);
		expect(node.style("color")).toBe(labelColor);
		expect(node.numericStyle("min-zoomed-font-size")).toBe(10);
	});

	it("selects a node on single tap without leaving graph, and opens page on dbltap", () => {
		const selectPageSpy = vi.fn(async () => undefined);
		useNotebookStore.setState({ selectPage: selectPageSpy });
		renderWithTooltipProvider(<GraphView />);
		const cy = renderer.cy!;
		act(() => cy.getElementById("a").emit("tap"));
		expect(useNotebookStore.getState().selectedNodeId).toBe("a");
		expect(selectPageSpy).not.toHaveBeenCalled();
		expect(screen.getByText("Page A")).toBeTruthy();

		act(() => cy.getElementById("a").emit("dbltap"));
		expect(selectPageSpy).toHaveBeenCalledWith("a");
	});

	it("keeps query nodes visible by default and preserves search highlight after mouseout", () => {
		useNotebookStore.setState((state) => ({
			nodes: [
				...state.nodes,
				{ id: "q1", title: "Research Question", type: "query", tags: ["research"], community: 0 },
			],
			searchQuery: "Research",
		}));
		renderWithTooltipProvider(<GraphView />);
		const cy = renderer.cy!;
		expect(cy.getElementById("q1").hasClass("hidden")).toBe(false);
		expect(cy.getElementById("q1").hasClass("hl")).toBe(true);

		act(() => cy.getElementById("a").emit("mouseover"));
		act(() => cy.getElementById("a").emit("mouseout"));
		expect(cy.getElementById("q1").hasClass("hl")).toBe(true);
		expect(cy.getElementById("a").hasClass("dim")).toBe(true);
	});

	it("resizes synchronously on container size change without clipping and skips redundant internal resizes", () => {
		const observations: Array<{ target: Element; cb: ResizeObserverCallback }> = [];
		vi.stubGlobal("ResizeObserver", class {
			private cb: ResizeObserverCallback;
			constructor(cb: ResizeObserverCallback) { this.cb = cb; }
			observe(target: Element) { observations.push({ target, cb: this.cb }); }
			disconnect() {}
		});

		const { container } = renderWithTooltipProvider(<GraphView />);
		const cy = renderer.cy!;
		const onResizeSpy = vi.fn();
		cy.on("resize", onResizeSpy);
		const stageObs = observations.find((entry) => entry.target.className === "h-full w-full");
		expect(stageObs).toBeTruthy();
		const graphStage = stageObs!.target as HTMLElement;
		expect(container.contains(graphStage)).toBe(true);

		let width = 426;
		let height = 600;
		Object.defineProperty(graphStage, "clientWidth", { configurable: true, get: () => width });
		Object.defineProperty(graphStage, "clientHeight", { configurable: true, get: () => height });

		// Widening the container resizes immediately in the ResizeObserver frame
		// so the canvas never lags behind and clips against the old width.
		width = 640;
		stageObs!.cb([], {} as ResizeObserver);
		expect(onResizeSpy).toHaveBeenCalledTimes(1);

		// Cytoscape's delayed internal cy.resize() or duplicate ResizeObserver
		// ticks at the same dimensions should be skipped.
		cy.resize();
		stageObs!.cb([], {} as ResizeObserver);
		expect(onResizeSpy).toHaveBeenCalledTimes(1);

		// Collapsing to 0x0 temporarily should not wipe the sized canvas.
		width = 0;
		height = 0;
		stageObs!.cb([], {} as ResizeObserver);
		expect(onResizeSpy).toHaveBeenCalledTimes(1);
	});

	it("flushes the pending render synchronously when cy.resize clears a live canvas", () => {
		renderWithTooltipProvider(<GraphView />);
		const cy = renderer.cy!;
		const fakeRenderer = {
			destroyed: false,
			requestedFrame: false,
			renderOptions: { forced: false },
			render: vi.fn(),
		};
		const cyInternal = cy as unknown as {
			headless: () => boolean;
			batching: () => boolean;
			renderer: () => typeof fakeRenderer;
			notify: (eventName: string) => void;
		};
		vi.spyOn(cyInternal, "headless").mockReturnValue(false);
		vi.spyOn(cyInternal, "batching").mockReturnValue(false);
		vi.spyOn(cyInternal, "renderer").mockReturnValue(fakeRenderer);
		vi.spyOn(cyInternal, "notify").mockImplementation((eventName: string) => {
			if (eventName === "resize") {
				fakeRenderer.requestedFrame = true;
			}
		});

		cy.resize();

		expect(fakeRenderer.render).toHaveBeenCalledTimes(1);
		expect(fakeRenderer.render).toHaveBeenCalledWith(fakeRenderer.renderOptions);
		expect(fakeRenderer.requestedFrame).toBe(false);
	});

	it("preserves the Cytoscape instance and user viewport across inactive/active tab switches", () => {
		const { rerender } = renderWithTooltipProvider(<GraphView active />);
		const initialCy = renderer.cy!;
		settle();
		act(() => {
			initialCy.viewport({ zoom: 0.65, pan: { x: 42, y: 84 } });
			initialCy.emit("dragpan");
		});

		rerender(<GraphView active={false} />);
		expect(initialCy.destroyed()).toBe(false);
		expect(renderer.cy).toBe(initialCy);

		rerender(<GraphView active />);
		expect(initialCy.destroyed()).toBe(false);
		expect(renderer.cy).toBe(initialCy);
		expect(initialCy.zoom()).toBe(0.65);
		expect(initialCy.pan()).toEqual({ x: 42, y: 84 });
	});
});
