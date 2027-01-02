import { access, readFile } from "node:fs/promises";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { flushSharedResizeCallbacks } from "../hooks.js";
import { FILE_FILTERS } from "./start-page-utils.js";
import { StartPageFilterBar } from "./StartPageFilterBar.js";
import { FILTER_ORDER } from "./workspace-file-utils.js";
import { START_PAGE_FILTER_ICONS, WORKSPACE_FILTER_ICONS, WorkspaceFilterBar } from "./WorkspaceFilterBar.js";

vi.mock("react-i18next", () => {
	const t = (key: string) => key;
	return { useTranslation: () => ({ t }) };
});

describe("WorkspaceFilterBar", () => {
	let resizeCallback: ResizeObserverCallback | null = null;
	const observedEls: Element[] = [];

	beforeEach(() => {
		resizeCallback = null;
		observedEls.length = 0;
		vi.stubGlobal("ResizeObserver", class {
			constructor(cb: ResizeObserverCallback) { resizeCallback = cb; }
			observe(el: Element) { observedEls.push(el); }
			unobserve() {}
			disconnect() {}
		});
		vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
			cb(0);
			return 1;
		});
		vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
	});

	afterEach(() => {
		cleanup();
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it("bundles all 6 gradient filter SVG icons under public/tab-icons/ with valid SVG hygiene", async () => {
		for (const filter of FILTER_ORDER) {
			const src = WORKSPACE_FILTER_ICONS[filter];
			expect(src.startsWith("/tab-icons/")).toBe(true);
			const fileName = src.slice("/tab-icons/".length);
			const filePath = `apps/inno-agent/web/public/tab-icons/${fileName}`;
			await expect(access(filePath)).resolves.toBeUndefined();
			const svg = await readFile(filePath, "utf8");
			expect(svg.startsWith("<svg "), filter).toBe(true);
			expect(svg, filter).not.toMatch(/currentColor|<title|="True"|="False"/);
			expect(svg.length, filter).toBeLessThan(4096);
		}
	});

	it("renders soft accent pill active styling and adapts smoothly from comfortable -> compact -> icon without wrapping", () => {
		const onChange = vi.fn();
		const measure = vi.spyOn(HTMLElement.prototype, "offsetWidth", "get");
		const { container } = render(
			<WorkspaceFilterBar isSidebar value="all" onChange={onChange} />,
		);
		expect(measure).not.toHaveBeenCalled();

		const bar = container.querySelector<HTMLElement>(".inno-workspace-filter-bar")!;
		const comfortableProbe = container.querySelector<HTMLElement>('[data-filter-probe="comfortable"]')!;
		const compactProbe = container.querySelector<HTMLElement>('[data-filter-probe="compact"]')!;
		const containerEl = observedEls.find((el) => el !== comfortableProbe && el !== compactProbe)!;
		expect(observedEls).toContain(comfortableProbe);
		expect(observedEls).toContain(compactProbe);

		const emitEntries = (items: Array<[Element, number]>) => {
			act(() => {
				resizeCallback?.(
					items.map(([target, width]) => ({
						target,
						contentRect: { width } as DOMRectReadOnly,
						borderBoxSize: [{ inlineSize: width, blockSize: 28 }],
					}) as unknown as ResizeObserverEntry),
					{} as ResizeObserver,
				);
			});
		};

		// Wide pane -> comfortable text pills matching StartPageFilterBar active styling.
		emitEntries([
			[comfortableProbe, 284],
			[compactProbe, 226],
			[containerEl, 320],
		]);
		expect(bar.dataset.filterMode).toBe("comfortable");
		expect(bar.firstElementChild?.classList.contains("justify-center")).toBe(true);
		const allBtn = screen.getByRole("button", { name: "workspace.filters.all" });
		const docsBtn = screen.getByRole("button", { name: "workspace.filters.docs" });
		expect(allBtn.getAttribute("aria-pressed")).toBe("true");
		expect(allBtn.className).toContain("bg-inno-accent-soft");
		expect(allBtn.className).toContain("text-inno-accent");
		expect(allBtn.className).toContain("!px-2.5");
		expect(docsBtn.className).toContain("text-inno-text-subtle");
		expect(container.querySelectorAll("button img")).toHaveLength(0);

		// Medium pane -> tighter text pills still on one row.
		emitEntries([[containerEl, 244]]);
		expect(bar.dataset.filterMode).toBe("compact");
		expect(screen.getByRole("button", { name: "workspace.filters.all" }).className).toContain("!px-1.5");
		expect(container.querySelectorAll("button img")).toHaveLength(0);

		// Narrow pane -> gradient SVG icons with accessible labels preserved.
		emitEntries([[containerEl, 200]]);
		expect(bar.dataset.filterMode).toBe("icon");
		const iconImgs = container.querySelectorAll<HTMLImageElement>("button img");
		expect(iconImgs).toHaveLength(FILTER_ORDER.length);
		expect(Array.from(iconImgs).map((img) => img.getAttribute("src"))).toEqual(
			FILTER_ORDER.map((filter) => WORKSPACE_FILTER_ICONS[filter]),
		);

		const codeBtn = screen.getByRole("button", { name: "workspace.filters.code" });
		expect(codeBtn.getAttribute("aria-label")).toBe("workspace.filters.code");
		fireEvent.click(codeBtn);
		expect(onChange).toHaveBeenCalledWith("code");

		// Widening back restores comfortable text pills.
		emitEntries([[containerEl, 310]]);
		expect(bar.dataset.filterMode).toBe("comfortable");
		expect(container.querySelectorAll("button img")).toHaveLength(0);
	});

	it("shares the same single-row icon fallback inside StartPageFilterBar when narrow", () => {
		const onKindChange = vi.fn();
		const { container } = render(
			<StartPageFilterBar
				scope="current"
				onScopeChange={vi.fn()}
				folderFilter={null}
				folders={[]}
				onFolderFilterChange={vi.fn()}
				draftsOnly={false}
				onDraftsOnlyChange={vi.fn()}
				aiOnly={false}
				onAiOnlyChange={vi.fn()}
				searchOpen={false}
				onSearchOpenChange={vi.fn()}
				query=""
				onQueryChange={vi.fn()}
				kind="all"
				onKindChange={onKindChange}
				viewMode="list"
				onViewModeChange={vi.fn()}
				onReset={vi.fn()}
			/>,
		);

		const typeBar = container.querySelector<HTMLElement>("[data-filter-mode]")!;
		expect(typeBar.firstElementChild?.classList.contains("justify-center")).toBe(false);
		const comfortableProbe = typeBar.querySelector<HTMLElement>('[data-filter-probe="comfortable"]')!;
		const compactProbe = typeBar.querySelector<HTMLElement>('[data-filter-probe="compact"]')!;
		const containerEl = observedEls.find((el) => el !== comfortableProbe && el !== compactProbe)!;

		act(() => {
			resizeCallback?.(
				[
					[comfortableProbe, 284],
					[compactProbe, 226],
					[containerEl, 200],
				].map(([target, width]) => ({
					target,
					contentRect: { width } as DOMRectReadOnly,
					borderBoxSize: [{ inlineSize: width, blockSize: 28 }],
				}) as unknown as ResizeObserverEntry),
				{} as ResizeObserver,
			);
		});

		expect(typeBar.dataset.filterMode).toBe("icon");
		const iconImgs = typeBar.querySelectorAll<HTMLImageElement>("button img");
		expect(iconImgs).toHaveLength(FILE_FILTERS.length);
		expect(Array.from(iconImgs).map((img) => img.getAttribute("src"))).toEqual(
			FILE_FILTERS.map((filter) => START_PAGE_FILTER_ICONS[filter]),
		);

		fireEvent.click(screen.getByRole("button", { name: "workspaceStart.types.code" }));
		expect(onKindChange).toHaveBeenCalledWith("code");

		fireEvent.keyDown(screen.getByRole("button", { name: "workspaceStart.filter" }), { key: "Enter" });
		expect(screen.getByRole("menuitemradio", { name: "workspaceStart.scopeCurrent", checked: true })).toBeTruthy();
		expect(screen.queryByRole("menuitem", { name: "workspaceStart.folder" })).toBeNull();
		expect(screen.getByRole("menuitemcheckbox", { name: "workspaceStart.aiGenerated", checked: false })).toBeTruthy();
	});

	it("defers mode updates while live window resizing is active and flushes on resize end", () => {
		const { container } = render(
			<WorkspaceFilterBar isSidebar value="all" onChange={vi.fn()} />,
		);
		const bar = container.querySelector<HTMLElement>(".inno-workspace-filter-bar")!;
		const comfortableProbe = container.querySelector<HTMLElement>('[data-filter-probe="comfortable"]')!;
		const compactProbe = container.querySelector<HTMLElement>('[data-filter-probe="compact"]')!;
		const containerEl = observedEls.find((el) => el !== comfortableProbe && el !== compactProbe)!;
		const emit = (items: Array<[Element, number]>) => {
			act(() => {
				resizeCallback?.(
					items.map(([target, width]) => ({
						target,
						contentRect: { width } as DOMRectReadOnly,
						borderBoxSize: [{ inlineSize: width, blockSize: 28 }],
					}) as unknown as ResizeObserverEntry),
					{} as ResizeObserver,
				);
			});
		};

		emit([
			[comfortableProbe, 284],
			[compactProbe, 226],
			[containerEl, 320],
		]);
		expect(bar.dataset.filterMode).toBe("comfortable");

		document.body.dataset.windowLayoutResizing = "";
		try {
			emit([[containerEl, 180]]);
			expect(bar.dataset.filterMode).toBe("comfortable");
		} finally {
			delete document.body.dataset.windowLayoutResizing;
		}
		act(() => {
			flushSharedResizeCallbacks();
		});
		expect(bar.dataset.filterMode).toBe("icon");
	});
});
