import { useState } from "react";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Popover, PopoverAnchor } from "../ui/index.js";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { ComposerActionMenu } from "./ComposerActionMenu.js";
import { buildMcpMentionEntries, buildPlusMenuEntries } from "./composer-action-menu-utils.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, args?: Record<string, string>) => args?.query ? `${key}:${args.query}` : key,
	}),
}));

afterEach(() => {
	cleanup();
});

describe("ComposerActionMenu", () => {
	it("uses one active option for pointer movement, arrow keys and Enter without scrolling on hover", () => {
		const entries = buildPlusMenuEntries({ skills: [], files: [], sessions: [] });
		const onSelect = vi.fn();
		function Menu() {
			const [index, setIndex] = useState(0);
			return (
				<Popover open>
					<PopoverAnchor asChild><div /></PopoverAnchor>
					<ComposerActionMenu mode="plus" entries={entries} activeIndex={index}
						onSelect={onSelect} onActiveChange={setIndex} onClose={vi.fn()} />
				</Popover>
			);
		}
		render(<Menu />);
		const [file, paste] = screen.getAllByRole("option");
		file.scrollIntoView = vi.fn();
		paste.scrollIntoView = vi.fn();
		fireEvent.pointerMove(paste, { pointerType: "mouse" });
		expect(screen.getByRole("option", { selected: true })).toBe(paste);
		expect(document.querySelectorAll('[role="option"][data-highlighted]')).toHaveLength(1);
		expect(paste.hasAttribute("data-highlighted")).toBe(true);
		expect(paste.scrollIntoView).not.toHaveBeenCalled();
		fireEvent.keyDown(document, { key: "ArrowUp" });
		expect(screen.getByRole("option", { selected: true })).toBe(file);
		expect(paste.hasAttribute("data-highlighted")).toBe(false);
		expect(file.scrollIntoView).toHaveBeenCalledTimes(1);
		fireEvent.pointerMove(paste, { pointerType: "touch" });
		expect(screen.getByRole("option", { selected: true })).toBe(file);
		fireEvent.pointerMove(paste, { pointerType: "mouse" });
		fireEvent.keyDown(document, { key: "Enter" });
		expect(onSelect).toHaveBeenCalledWith(entries[1]);
	});

	it("renders Add, Skills, MCP, Files, Sessions groups and footer hints in plus mode", () => {
		const entries = buildPlusMenuEntries({
			attachmentCount: 3,
			skills: [{ name: "pdf", displayName: "PDF", description: "Read and edit PDFs" }],
			mcpServers: [{ name: "github", transport: "stdio", status: "connected", toolCount: 3 }],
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
		expect(screen.getByText("chat.actionMenu.groupMcp")).toBeTruthy();
		expect(screen.getByText("chat.actionMenu.groupFiles")).toBeTruthy();
		expect(screen.getByText("chat.actionMenu.groupSessions")).toBeTruthy();
		expect(screen.getByText("chat.actionMenu.footerContext")).toBeTruthy();
		expect(screen.getByText("chat.actionMenu.footerCommand")).toBeTruthy();
		expect(screen.getByText("chat.actionMenu.footerSkill")).toBeTruthy();
		expect(screen.getByText("chat.actionMenu.footerMcp")).toBeTruthy();

		fireEvent.click(screen.getByRole("option", { name: /addText/ }));
		expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ key: "add:paste" }));
		fireEvent.click(screen.getByRole("option", { name: /attachments.manage.*3/ }));
		expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ key: "add:manage-attachments", count: 3 }));
		fireEvent.click(screen.getByRole("option", { name: /github/ }));
		expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ kind: "mcp" }));

		fireEvent.click(screen.getByRole("option", { name: /Design review/ }));
		expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ kind: "session" }));
	});

	it("hides empty Files and Sessions sections while keeping Skills and MCP empty states in plus mode", () => {
		const entries = buildPlusMenuEntries({ skills: [], mcpServers: [], files: [], sessions: [] });
		const onSelect = vi.fn();
		render(
			<Popover open>
				<PopoverAnchor asChild><div /></PopoverAnchor>
				<ComposerActionMenu
					mode="plus"
					entries={entries}
					activeIndex={0}
					mcpEnabled={false}
					onSelect={onSelect}
					onActiveChange={vi.fn()}
					onClose={vi.fn()}
				/>
			</Popover>,
		);

		expect(screen.getByText("chat.actionMenu.groupAdd")).toBeTruthy();
		expect(screen.getByText("chat.actionMenu.groupSkills")).toBeTruthy();
		expect(screen.getByText("chat.actionMenu.skillsEmpty")).toBeTruthy();
		expect(screen.getByText("chat.actionMenu.groupMcp")).toBeTruthy();
		expect(screen.getByText("chat.actionMenu.mcpDisabled")).toBeTruthy();
		fireEvent.click(screen.getByRole("option", { name: /chat\.actionMenu\.mcpManage/ }));
		expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ kind: "mcp-settings" }));
		expect(screen.queryByText("chat.actionMenu.groupFiles")).toBeNull();
		expect(screen.queryByText("chat.actionMenu.groupSessions")).toBeNull();
	});

	it("renders empty query state in # mcp mode", () => {
		const entries = buildMcpMentionEntries({ servers: [], query: "missing" });
		render(
			<Popover open>
				<PopoverAnchor asChild><div /></PopoverAnchor>
				<ComposerActionMenu
					mode="mcp"
					query="missing"
					entries={entries}
					activeIndex={0}
					onSelect={vi.fn()}
					onActiveChange={vi.fn()}
					onClose={vi.fn()}
				/>
			</Popover>,
		);
		expect(screen.getByText("chat.actionMenu.mcpQueryEmpty:missing")).toBeTruthy();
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

	it("renders collapsed count + show more option, and header show less when expanded", () => {
		const skills = Array.from({ length: 6 }, (_, i) => ({ name: `s${i}`, displayName: `Skill ${i}`, description: `Desc ${i}` }));
		const collapsed = buildPlusMenuEntries({ skills, files: [], sessions: [] });
		const onSelect = vi.fn();

		const { rerender } = render(
			<Popover open>
				<PopoverAnchor asChild><div /></PopoverAnchor>
				<ComposerActionMenu
					mode="plus"
					entries={collapsed}
					activeIndex={0}
					onSelect={onSelect}
					onActiveChange={vi.fn()}
					onClose={vi.fn()}
				/>
			</Popover>,
		);

		expect(screen.getByText("6")).toBeTruthy();
		expect(screen.getByText("chat.actionMenu.moreCount")).toBeTruthy();
		expect(screen.queryByText("Skill 3")).toBeNull();

		const showMore = screen.getByRole("option", { name: /chat\.actionMenu\.showMore/ });
		fireEvent.click(showMore);
		expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ kind: "group-toggle", group: "skills", expanded: false }));

		const expanded = buildPlusMenuEntries({ skills, files: [], sessions: [], expandedGroups: new Set(["skills"]) });
		rerender(
			<Popover open>
				<PopoverAnchor asChild><div /></PopoverAnchor>
				<ComposerActionMenu
					mode="plus"
					entries={expanded}
					activeIndex={0}
					onSelect={onSelect}
					onActiveChange={vi.fn()}
					onClose={vi.fn()}
				/>
			</Popover>,
		);

		expect(screen.getByText("Skill 5")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: /chat\.actionMenu\.showLess/ }));
		expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "group-toggle", group: "skills", expanded: true }));
	});
});
