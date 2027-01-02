import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { SearchableSelect, type SearchableSelectSection } from "./SearchableSelect.js";
import { renderWithTooltipProvider as render } from "../test-utils.js";

beforeAll(() => {
	if (!Element.prototype.scrollIntoView) {
		Element.prototype.scrollIntoView = vi.fn();
	}
	if (typeof globalThis.ResizeObserver === "undefined") {
		globalThis.ResizeObserver = class ResizeObserver {
			observe() {}
			unobserve() {}
			disconnect() {}
		};
	}
});

afterEach(() => {
	cleanup();
});

const SECTIONS: SearchableSelectSection[] = [
	{
		id: "recent",
		label: "Recent",
		options: [
			{ value: "ws-alpha", label: "Alpha Project", searchText: "frontend react" },
			{ value: "ws-beta", label: "Beta Service", searchText: "backend node" },
			{ value: "ws-disabled", label: "Archived Repo", disabled: true },
		],
	},
];

describe("SearchableSelect", () => {
	it("filters options by label and searchText and selects on click", () => {
		const onValueChange = vi.fn();
		render(
			<SearchableSelect
				trigger={<button type="button">Choose workspace</button>}
				sections={SECTIONS}
				value="ws-alpha"
				onValueChange={onValueChange}
				searchPlaceholder="Search workspaces…"
				emptyMessage="No workspaces found"
				ariaLabel="Workspaces"
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Choose workspace" }));
		const input = screen.getByPlaceholderText("Search workspaces…");
		expect(screen.getByText("Alpha Project")).toBeTruthy();
		expect(screen.getByText("Beta Service")).toBeTruthy();

		fireEvent.change(input, { target: { value: "backend" } });
		expect(screen.queryByText("Alpha Project")).toBeNull();
		expect(screen.getByText("Beta Service")).toBeTruthy();

		fireEvent.click(screen.getByText("Beta Service"));
		expect(onValueChange).toHaveBeenCalledWith("ws-beta");
	});

	it("shows emptyMessage when no options match and clears search with the clear button", () => {
		render(
			<SearchableSelect
				trigger={<button type="button">Choose workspace</button>}
				sections={SECTIONS}
				onValueChange={vi.fn()}
				searchPlaceholder="Search workspaces…"
				clearSearchLabel="Clear search"
				emptyMessage="No workspaces found"
				ariaLabel="Workspaces"
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Choose workspace" }));
		const input = screen.getByPlaceholderText("Search workspaces…") as HTMLInputElement;
		fireEvent.change(input, { target: { value: "does-not-exist" } });
		expect(screen.getByText("No workspaces found")).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
		expect(input.value).toBe("");
		expect(screen.getByText("Alpha Project")).toBeTruthy();
	});

	it("supports keyboard navigation and footer actions", () => {
		const onValueChange = vi.fn();
		const onCreate = vi.fn();
		render(
			<SearchableSelect
				trigger={<button type="button">Choose workspace</button>}
				sections={SECTIONS}
				onValueChange={onValueChange}
				searchPlaceholder="Search workspaces…"
				emptyMessage="No workspaces found"
				ariaLabel="Workspaces"
				actions={[{ id: "create", label: "New workspace", onSelect: onCreate }]}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Choose workspace" }));
		const input = screen.getByPlaceholderText("Search workspaces…");
		fireEvent.keyDown(input, { key: "ArrowDown" });
		fireEvent.keyDown(input, { key: "Enter" });
		expect(onValueChange).toHaveBeenCalledWith("ws-beta");

		fireEvent.click(screen.getByRole("button", { name: "Choose workspace" }));
		fireEvent.click(screen.getByRole("button", { name: "New workspace" }));
		expect(onCreate).toHaveBeenCalledOnce();
	});

	it("applies the shared thin scrollbar class to the option list", () => {
		// DESIGN.md forbids bare overflow-y-auto: only the shared class carries both the
		// reserved gutter and the thin scrollbar, so an inline [scrollbar-gutter:stable]
		// silently falls back to the native scrollbar on "always show" systems.
		render(
			<SearchableSelect
				trigger={<button type="button">Choose workspace</button>}
				sections={SECTIONS}
				onValueChange={vi.fn()}
				searchPlaceholder="Search workspaces…"
				emptyMessage="No workspaces found"
				ariaLabel="Workspaces"
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: "Choose workspace" }));
		const list = document.querySelector(".inno-ui-searchable-select-list") as HTMLElement;
		expect(list.classList.contains("inno-stable-scroll")).toBe(true);
	});
});
