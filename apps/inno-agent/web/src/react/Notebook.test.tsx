import type { CytoscapeOptions } from "cytoscape";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../i18n/index.js";
import { useAppStore } from "../stores/app-store.js";
import { useNotebookStore } from "../stores/notebook-store.js";
import { Notebook } from "./Notebook.js";
import { renderWithTooltipProvider } from "./test-utils.js";

vi.mock("cytoscape", async (importOriginal) => {
	const { default: cytoscape } = await importOriginal<{ default: typeof import("cytoscape") }>();
	return {
		default: (options: CytoscapeOptions) =>
			cytoscape({ ...options, container: undefined, headless: true, styleEnabled: false }),
	};
});

vi.mock("./notebook/PageView.js", () => ({
	PageView: () => null,
}));

vi.mock("./notebook/ReviewView.js", () => ({
	ReviewView: () => null,
}));

vi.mock("./notebook/NotebookSidebar.js", () => ({
	NotebookSidebar: () => null,
}));

describe("Notebook topbar layout", () => {
	beforeEach(() => {
		vi.stubGlobal(
			"matchMedia",
			vi.fn((query: string) => ({
				matches: false,
				media: query,
				onchange: null,
				addListener: vi.fn(),
				removeListener: vi.fn(),
				addEventListener: vi.fn(),
				removeEventListener: vi.fn(),
				dispatchEvent: vi.fn(),
			})),
		);
		useNotebookStore.setState(useNotebookStore.getInitialState(), true);
		useNotebookStore.setState({
			loadAll: vi.fn(async () => undefined),
			view: "graph",
			nodes: [
				{ id: "a", title: "Page A", type: "source", tags: [], community: 0 },
				{ id: "b", title: "Page B", type: "concept", tags: [], community: 0 },
			],
			edges: [{ source: "a", target: "b", type: "link", weight: 1 }],
			communities: { count: 17, modularity: 0.42, lowCohesion: [] },
			reviews: Array.from({ length: 98 }, (_, idx) => ({
				id: `review-${idx}`,
				sourceId: `src-${idx}`,
				sourcePath: `reviews/${idx}.md`,
				title: `Review ${idx}`,
				type: "suggestion" as const,
				description: `Review ${idx}`,
				createdAt: "2026-10-11",
			})),
			currentPage: null,
			selectedNodeId: null,
			searchQuery: "",
			isLoadingGraph: false,
			isEditing: false,
		});
	});

	afterEach(() => {
		cleanup();
		useNotebookStore.setState(useNotebookStore.getInitialState(), true);
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it("prevents tabs from wrapping or overlapping graph header controls", async () => {
		renderWithTooltipProvider(<Notebook desktopManagedSidebar />);

		const topbar = screen.getByTestId("notebook-topbar");
		expect(topbar.className).toContain("@container");
		expect(topbar.className).toContain("flex-wrap");

		const tablist = screen.getByRole("tablist");
		expect(tablist.parentElement?.className).toContain("shrink-0");
		for (const tab of screen.getAllByRole("tab")) {
			expect(tab.className).toContain("shrink-0");
			expect(tab.className).toContain("whitespace-nowrap");
		}

		const headerActions = screen.getByTestId("notebook-header-actions");
		expect(headerActions.className).not.toContain("shrink-0");
		expect(headerActions.className).toContain("flex-wrap");

		// Graph stats portal into the topbar and scale via container query instead of viewport lg:flex
		const statsText = (await screen.findByText(/17 个社区|17 communities/)).closest("div");
		expect(statsText).not.toBeNull();
		expect(headerActions.contains(statsText)).toBe(true);
		expect(statsText?.className).toContain("@[980px]:flex");
		expect(statsText?.className).not.toContain("lg:flex");
	});

	it("previews standalone sidebar width via CSS variables without re-rendering Notebook during drag", async () => {
		vi.stubGlobal("innerWidth", 1440);
		useAppStore.setState({ sidebarWidth: 264 });
		let renders = 0;
		function TrackedNotebook() {
			renders += 1;
			return <Notebook />;
		}
		const { container } = renderWithTooltipProvider(<TrackedNotebook />);
		const grid = container.firstElementChild as HTMLElement;
		const handle = screen.getByRole("separator");
		expect(grid.style.getPropertyValue("--notebook-sidebar-w")).toBe("264px");
		expect(handle.getAttribute("aria-valuenow")).toBe("264");

		const rendersAfterMount = renders;
		const pointer = (target: HTMLElement | Window, type: string, clientX: number) => {
			const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY: 100 });
			Object.defineProperty(event, "pointerId", { value: 1 });
			fireEvent(target, event);
		};

		pointer(handle, "pointerdown", 264);
		pointer(window, "pointermove", 340);
		await act(async () => {
			await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
		});
		expect(grid.style.getPropertyValue("--notebook-sidebar-w")).toBe("340px");
		expect(useAppStore.getState().sidebarWidth).toBe(264);

		pointer(window, "pointerup", 340);
		expect(useAppStore.getState().sidebarWidth).toBe(340);
		expect(handle.getAttribute("aria-valuenow")).toBe("340");
		expect(grid.style.getPropertyValue("--notebook-sidebar-w")).toBe("340px");

		// Subsequent drag starts from the newly committed 340px width and external updates sync CSS var.
		pointer(handle, "pointerdown", 340);
		pointer(window, "pointermove", 380);
		pointer(window, "pointerup", 380);
		expect(useAppStore.getState().sidebarWidth).toBe(380);
		expect(handle.getAttribute("aria-valuenow")).toBe("380");

		act(() => useAppStore.getState().setSidebarWidth(300));
		expect(grid.style.getPropertyValue("--notebook-sidebar-w")).toBe("300px");
		expect(handle.getAttribute("aria-valuenow")).toBe("300");

		// Only the initial drag start/end resizing flag changes re-rendered Notebook;
		// external setSidebarWidth and consecutive handle value syncs never re-render it.
		expect(renders - rendersAfterMount).toBeLessThanOrEqual(4);
		useAppStore.setState(useAppStore.getInitialState(), true);
	});

	it("previews standalone notebook sidebar collapse past 100px, restores on drag-back, and commits on release", async () => {
		vi.stubGlobal("innerWidth", 1440);
		useAppStore.setState({ sidebarWidth: 300 });
		const { container } = renderWithTooltipProvider(<Notebook />);
		const grid = container.firstElementChild as HTMLElement;
		const handle = screen.getByRole("separator");
		const pointer = (target: HTMLElement | Window, type: string, clientX: number) => {
			const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY: 100 });
			Object.defineProperty(event, "pointerId", { value: 1 });
			fireEvent(target, event);
		};

		pointer(handle, "pointerdown", 300);
		pointer(window, "pointermove", 120);
		await act(async () => {
			await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
		});
		expect(grid.hasAttribute("data-sidebar-drag-collapsed")).toBe(true);
		expect(grid.style.gridTemplateColumns).toMatch(/^0px minmax\(0(?:px)?, 1fr\)$/);
		expect(document.body.classList.contains("inno-ui-resizing-columns")).toBe(true);

		// Dragging back past hysteresis restores the sidebar before release.
		pointer(window, "pointermove", 140);
		await act(async () => {
			await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
		});
		expect(grid.hasAttribute("data-sidebar-drag-collapsed")).toBe(false);
		expect(grid.style.gridTemplateColumns).toBe("var(--notebook-sidebar-w) minmax(0, 1fr)");

		// Dragging back past threshold and releasing commits collapse and restores saved width.
		pointer(window, "pointermove", 120);
		await act(async () => {
			await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
		});
		pointer(window, "pointerup", 120);
		expect(screen.queryByRole("separator")).toBeNull();
		expect(useAppStore.getState().sidebarWidth).toBe(300);
		expect(grid.style.getPropertyValue("--notebook-sidebar-w")).toBe("300px");
		useAppStore.setState(useAppStore.getInitialState(), true);
	});
});
