import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Popover, PopoverAnchor } from "../ui/index.js";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { ComposerActionMenu } from "./ComposerActionMenu.js";
import { buildPlusMenuEntries } from "./composer-action-menu-utils.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, args?: Record<string, string>) => args?.query ? `${key}:${args.query}` : key,
	}),
}));

afterEach(() => {
	cleanup();
});

describe("ComposerActionMenu", () => {
	it("renders Add, Skills, Files, Sessions groups and footer hints in plus mode", () => {
		const entries = buildPlusMenuEntries({
			skills: [{ name: "pdf", displayName: "PDF", description: "Read and edit PDFs" }],
			files: [{ name: "readme.md", path: "readme.md" }],
			sessions: [{ id: "s2", name: "Design review", updatedAt: "2026-01-02", createdAt: "2026-01-01" }],
		});
		const onSelect = vi.fn();
		render(
			<Popover open>
				<PopoverAnchor asChild><div /></PopoverAnchor>
				<ComposerActionMenu
					mode="plus"
					entries={entries}
					activeIndex={0}
					onSelect={onSelect}
					onActiveChange={vi.fn()}
					onClose={vi.fn()}
				/>
			</Popover>,
		);

		expect(screen.getByText("chat.actionMenu.groupAdd")).toBeTruthy();
		expect(screen.getByText("chat.actionMenu.groupSkills")).toBeTruthy();
		expect(screen.getByText("chat.actionMenu.groupFiles")).toBeTruthy();
		expect(screen.getByText("chat.actionMenu.groupSessions")).toBeTruthy();
		expect(screen.getByText("chat.actionMenu.footerContext")).toBeTruthy();
		expect(screen.getByText("chat.actionMenu.footerCommand")).toBeTruthy();
		expect(screen.getByText("chat.actionMenu.footerSkill")).toBeTruthy();

		fireEvent.click(screen.getByRole("option", { name: /Design review/ }));
		expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ kind: "session" }));
	});

	it("hides empty Files and Sessions sections while keeping Skills empty state in plus mode", () => {
		const entries = buildPlusMenuEntries({ skills: [], files: [], sessions: [] });
		render(
			<Popover open>
				<PopoverAnchor asChild><div /></PopoverAnchor>
				<ComposerActionMenu
					mode="plus"
					entries={entries}
					activeIndex={0}
					onSelect={vi.fn()}
					onActiveChange={vi.fn()}
					onClose={vi.fn()}
				/>
			</Popover>,
		);

		expect(screen.getByText("chat.actionMenu.groupAdd")).toBeTruthy();
		expect(screen.getByText("chat.actionMenu.groupSkills")).toBeTruthy();
		expect(screen.getByText("chat.actionMenu.skillsEmpty")).toBeTruthy();
		expect(screen.queryByText("chat.actionMenu.groupFiles")).toBeNull();
		expect(screen.queryByText("chat.actionMenu.groupSessions")).toBeNull();
	});

	it("supports keyboard navigation, Enter selection, and Escape dismissal in plus mode", () => {
		const entries = buildPlusMenuEntries({
			skills: [{ name: "pdf", displayName: "PDF", description: "Read PDFs" }],
			files: [],
			sessions: [],
		});
		const onSelect = vi.fn();
		const onActiveChange = vi.fn();
		const onClose = vi.fn();
		render(
			<Popover open>
				<PopoverAnchor asChild><div /></PopoverAnchor>
				<ComposerActionMenu
					mode="plus"
					entries={entries}
					activeIndex={0}
					onSelect={onSelect}
					onActiveChange={onActiveChange}
					onClose={onClose}
				/>
			</Popover>,
		);

		fireEvent.keyDown(document, { key: "ArrowDown" });
		expect(onActiveChange).toHaveBeenCalledWith(1);

		fireEvent.keyDown(document, { key: "Enter" });
		expect(onSelect).toHaveBeenCalledWith(entries[0]);

		fireEvent.keyDown(document, { key: "Escape" });
		expect(onClose).toHaveBeenCalledTimes(1);
	});

	it("opens downward when side='bottom' (welcome screen)", () => {
		const entries = buildPlusMenuEntries({ skills: [], files: [], sessions: [] });
		render(
			<Popover open>
				<PopoverAnchor asChild><div /></PopoverAnchor>
				<ComposerActionMenu
					mode="plus"
					side="bottom"
					entries={entries}
					activeIndex={0}
					onSelect={vi.fn()}
					onActiveChange={vi.fn()}
					onClose={vi.fn()}
				/>
			</Popover>,
		);

		expect(screen.getByRole("listbox").getAttribute("data-side")).toBe("bottom");
	});
});
