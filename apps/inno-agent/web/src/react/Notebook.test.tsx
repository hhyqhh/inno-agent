import type { CytoscapeOptions } from "cytoscape";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../i18n/index.js";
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
});
