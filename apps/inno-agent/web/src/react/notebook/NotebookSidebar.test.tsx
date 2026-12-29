import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useNotebookStore } from "../../stores/notebook-store.js";
import type { WikiPageSummary } from "../../types/wiki.js";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { NotebookSidebar } from "./NotebookSidebar.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key,
	}),
}));

const SAMPLE_PAGES: WikiPageSummary[] = [
	{
		path: "analysis/priority.md",
		frontmatter: {
			title: "讲评优先级分档",
			type: "analysis",
			created: "2026-10-01",
			updated: "2026-10-11",
			tags: ["讲评"],
			sources: [],
			source_ids: [],
			status: "draft",
			confidence: "medium",
		},
		bodyPreview: "分析内容",
		sourceId: "src-1",
	},
	{
		path: "concepts/traffic.md",
		frontmatter: {
			title: "城市交通词汇辨析",
			type: "concept",
			created: "2026-09-01",
			updated: "2026-09-10",
			tags: ["交通"],
			sources: [],
			source_ids: [],
			status: "draft",
			confidence: "high",
		},
		bodyPreview: "概念内容",
		sourceId: "src-2",
	},
];

describe("NotebookSidebar", () => {
	const selectPageSpy = vi.fn(async () => undefined);

	beforeEach(() => {
		selectPageSpy.mockReset();
		useNotebookStore.setState(useNotebookStore.getInitialState(), true);
		useNotebookStore.setState({
			pages: [...SAMPLE_PAGES],
			filterType: "all",
			searchQuery: "",
			currentPage: null,
			selectedNodeId: null,
			isLoadingPages: false,
			isDeletingPage: false,
			loadPages: vi.fn(async () => undefined),
			selectPage: selectPageSpy,
		});
	});

	afterEach(() => {
		cleanup();
		useNotebookStore.setState(useNotebookStore.getInitialState(), true);
		vi.restoreAllMocks();
	});

	it("renders pages as sidebar rows, filters by type and search, and notifies selection", () => {
		const onSelectPage = vi.fn();
		render(<NotebookSidebar onSelectPage={onSelectPage} />);

		const titleEl = screen.getByText("讲评优先级分档");
		expect(titleEl.className).toContain("text-inno-caption");
		expect(titleEl.className).toContain("font-medium");
		expect(screen.getByText("2026-10-11").className).toContain("text-inno-micro");
		expect(screen.getByText("城市交通词汇辨析")).toBeTruthy();

		// Filter by concept
		fireEvent.click(screen.getByRole("button", { name: "concept" }));
		expect(screen.queryByText("讲评优先级分档")).toBeNull();
		expect(screen.getByText("城市交通词汇辨析")).toBeTruthy();

		// Reset to all and search
		fireEvent.click(screen.getByRole("button", { name: "all" }));
		const searchInput = screen.getByPlaceholderText("notebook.search");
		fireEvent.change(searchInput, { target: { value: "优先" } });
		expect(screen.getByText("讲评优先级分档")).toBeTruthy();
		expect(screen.queryByText("城市交通词汇辨析")).toBeNull();

		// Click item triggers selectPage and callback
		fireEvent.click(screen.getByText("讲评优先级分档"));
		expect(selectPageSpy).toHaveBeenCalledWith("analysis/priority.md");
		expect(onSelectPage).toHaveBeenCalledWith("analysis/priority.md");
	});

	it("scrolls the selected node into view when selection changes in graph view", () => {
		useNotebookStore.setState({ view: "graph" });
		render(<NotebookSidebar />);
		const row = document.querySelector<HTMLElement>('[data-notebook-page="concepts/traffic.md"]');
		expect(row).toBeTruthy();
		const scrollIntoView = vi.fn();
		row!.scrollIntoView = scrollIntoView;

		const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
			cb(0);
			return 1;
		});
		act(() => {
			useNotebookStore.getState().selectNode("concepts/traffic.md");
		});
		expect(scrollIntoView).toHaveBeenCalledWith({ block: "center", behavior: "smooth" });
		rafSpy.mockRestore();
	});

	it("feathers top and bottom page list edges on scroll instead of rendering a top border divider", () => {
		const { container } = render(<NotebookSidebar />);
		const scrollEl = container.querySelector<HTMLElement>(".sidebar-scroll.inno-scroll-edge-fade")!;
		expect(scrollEl).toBeTruthy();
		expect(scrollEl.className).toContain("[--inno-scroll-fade-top-size:16px]");

		let scrollTop = 0;
		Object.defineProperty(scrollEl, "scrollTop", { configurable: true, get: () => scrollTop, set: (v: number) => { scrollTop = v; } });
		Object.defineProperty(scrollEl, "clientHeight", { configurable: true, value: 200 });
		Object.defineProperty(scrollEl, "scrollHeight", { configurable: true, value: 520 });

		fireEvent.scroll(scrollEl);
		expect(scrollEl.getAttribute("data-scroll-fade-top")).toBeNull();
		expect(scrollEl.getAttribute("data-scroll-fade-bottom")).toBe("true");
		expect(container.querySelector(".h-px.bg-\\[var\\(--inno-border\\)\\]")).toBeNull();

		scrollTop = 48;
		fireEvent.scroll(scrollEl);
		expect(scrollEl.getAttribute("data-scroll-fade-top")).toBe("true");
		expect(scrollEl.getAttribute("data-scroll-fade-bottom")).toBe("true");
		expect(container.querySelector(".h-px.bg-\\[var\\(--inno-border\\)\\]")).toBeNull();

		scrollTop = 320;
		fireEvent.scroll(scrollEl);
		expect(scrollEl.getAttribute("data-scroll-fade-top")).toBe("true");
		expect(scrollEl.getAttribute("data-scroll-fade-bottom")).toBeNull();
	});
});
