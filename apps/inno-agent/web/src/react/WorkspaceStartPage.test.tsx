import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBtwStore } from "../stores/btw-store.js";
import { useSessionsStore } from "../stores/sessions-store.js";
import { useTerminalStore } from "../stores/terminal-store.js";
import { getActivePreviewTab, isStartTab, previewTabKey, useWorkspaceStore } from "../stores/workspace-store.js";
import { useWorkspacesStore } from "../stores/workspaces-store.js";
import { WorkspaceStartPage } from "./WorkspaceStartPage.js";
import { renderWithTooltipProvider as render } from "./test-utils.js";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }) }));

beforeEach(() => {
	window.localStorage.clear();
	useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true);
	useWorkspacesStore.setState({
		workspaces: [
			{ id: "current", name: "Current project", relPath: "current", createdAt: "2026-01-01", updatedAt: "2026-01-01", isTemp: false },
			{ id: "other", name: "Other project", relPath: "other", createdAt: "2026-01-01", updatedAt: "2026-01-01", isTemp: false },
		],
	});
	useWorkspaceStore.setState({
		activeWorkspaceId: "current",
		tree: {
			name: "Current project",
			path: "",
			root: "project",
			type: "directory",
			children: [
				{
					name: ".skills",
					path: ".skills",
					type: "directory",
					children: [{ name: "SKILL.md", path: ".skills/SKILL.md", type: "file", updatedAt: "2026-10-25T10:00:00Z" }],
				},
				{ name: "__REACT_ARBORIST_INTERNAL_ROOT__", path: "__REACT_ARBORIST_INTERNAL_ROOT__", type: "directory", children: [] },
				{
					name: "docs",
					path: "docs",
					type: "directory",
					children: [
						{ name: "older.md", path: "docs/older.md", type: "file", updatedAt: "2026-10-01T10:00:00Z" },
						{ name: "newer.md", path: "docs/newer.md", type: "file", updatedAt: "2026-10-23T10:00:00Z" },
					],
				},
			],
		},
		recentFiles: [
			{ workspaceId: "current", path: "recent.ts", name: "recent.ts", openedAt: Date.now() },
			{ workspaceId: "other", path: "private.md", name: "private.md", openedAt: Date.now() },
		],
		previewTabs: [{
			path: "draft.md",
			workspaceId: "current",
			name: "draft.md",
			isEditing: true,
			editBuffer: "unsaved draft",
			isSaving: false,
			isLoading: false,
			error: "",
			requestId: 1,
			file: { path: "draft.md", name: "draft.md", content: "original", updatedAt: "now", size: 8, kind: "markdown", mimeType: "text/markdown" },
		}],
	});
	useWorkspaceStore.getState().openStartPage();
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	delete document.documentElement.dataset.theme;
	vi.useRealTimers();
	window.localStorage.clear();
});

function openFilters() {
	fireEvent.keyDown(screen.getByRole("button", { name: "workspaceStart.filter" }), { key: "Enter" });
	return within(screen.getByRole("menu", { name: "workspaceStart.filter" }));
}

describe("WorkspaceStartPage v2", () => {
	it.each(["light", "dark"])("merges recent and modified files and preserves subdued drafts in %s mode", (theme) => {
		document.documentElement.dataset.theme = theme;
		const { container } = render(<WorkspaceStartPage />);
		expect(container.firstElementChild?.classList.contains("inno-workspace-start")).toBe(true);
		expect(screen.getByText("Current project")).toBeTruthy();
		expect(screen.queryByText("private.md")).toBeNull();
		const recent = screen.getByRole("region", { name: "workspaceStart.recent" });
		const fileButtons = within(recent).getAllByRole("button").filter((b) => b.getAttribute("title")?.includes("Current project"));
		expect(fileButtons.map((button) => button.textContent)).toEqual([
			expect.stringContaining("recent.ts"),
			expect.stringContaining("newer.md"),
			expect.stringContaining("older.md"),
		]);
		fireEvent.click(screen.getByRole("button", { name: /draft.md/ }));
		expect(useWorkspaceStore.getState().activePreviewPath).toBe(previewTabKey({ path: "draft.md", workspaceId: "current" }));
		expect(getActivePreviewTab(useWorkspaceStore.getState())?.editBuffer).toBe("unsaved draft");
		expect(useWorkspaceStore.getState().previewTabs.some(isStartTab)).toBe(true);
	});

	it("keeps automatic backups out of recent files, including legacy backup names", () => {
		const names = [
			"budget.backup-1793372128093-8b9d744f-88dd-47ea-914b-be27d1234567.xlsx",
			"budget - 副本.xlsx",
		];
		useWorkspaceStore.setState({
			tree: {
				name: "Current project",
				path: "",
				root: "project",
				type: "directory",
				children: [
					{ name: names[0]!, path: names[0]!, type: "file", updatedAt: "2026-10-24T10:00:00Z" },
					{ name: names[1]!, path: names[1]!, type: "file", updatedAt: "2026-10-24T10:00:00Z" },
					{ name: ".office-backups", path: ".office-backups", type: "directory", children: [{ name: "version.xlsx", path: ".office-backups/budget.xlsx/version.xlsx", type: "file", updatedAt: "2026-10-24T10:00:00Z" }] },
				],
			},
			recentFiles: names.map((name) => ({ workspaceId: "current", path: name, name, openedAt: Date.now() })),
		});
		render(<WorkspaceStartPage />);
		expect(screen.queryByText(names[0]!)).toBeNull();
		expect(screen.queryByText("version.xlsx")).toBeNull();
		expect(screen.getByText(/budget - 副本/)).toBeTruthy();
	});

	it("filters by expandable search, shared filter menu (directory/draftsOnly), and hides dot/internal folders", () => {
		render(<WorkspaceStartPage />);
		const panel = openFilters();
		expect(panel.getByRole("menuitemradio", { name: "workspaceStart.scopeCurrent", checked: true })).toBeTruthy();
		expect(panel.getByRole("menuitemradio", { name: "workspaceStart.scopeAll", checked: false })).toBeTruthy();
		fireEvent.click(panel.getByRole("menuitem", { name: "workspaceStart.folder" }));
		const allFolders = screen.getByRole("menuitemradio", { name: "workspaceStart.allFolders", checked: true });
		expect(allFolders.className).not.toContain("bg-inno-accent-soft");
		expect(allFolders.className).not.toContain("text-inno-accent");
		expect(screen.queryByRole("menuitemradio", { name: ".skills" })).toBeNull();
		expect(screen.queryByRole("menuitemradio", { name: "__REACT_ARBORIST_INTERNAL_ROOT__" })).toBeNull();
		const docsButton = screen.getByRole("menuitemradio", { name: "docs" });
		fireEvent.click(docsButton);
		expect(screen.queryByRole("button", { name: /recent\.ts/ })).toBeNull();
		expect(screen.getByRole("button", { name: /newer\.md/ })).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "workspaceStart.resetFilter" }));
		fireEvent.click(openFilters().getByRole("menuitemcheckbox", { name: "workspaceStart.draftsOnly", checked: false }));
		expect(screen.queryByRole("button", { name: /newer\.md/ })).toBeNull();
		expect(screen.getAllByRole("button", { name: /draft\.md/ }).length).toBeGreaterThanOrEqual(1);

		fireEvent.click(screen.getByRole("button", { name: "workspaceStart.resetFilter" }));
		expect(screen.getByRole("button", { name: /recent\.ts/ })).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "workspaceStart.search" }));
		const search = screen.getByRole("textbox", { name: "workspaceStart.search" });
		fireEvent.change(search, { target: { value: "unmatched" } });
		expect(screen.getByRole("status").textContent).toBe("workspaceStart.noMatches");
	});

	it("returns to all folders from the shared submenu without clearing the file type", () => {
		render(<WorkspaceStartPage />);
		fireEvent.click(screen.getByRole("button", { name: "workspaceStart.types.code" }));
		fireEvent.click(openFilters().getByRole("menuitem", { name: "workspaceStart.folder" }));
		fireEvent.click(screen.getByRole("menuitemradio", { name: "docs" }));
		expect(screen.queryByRole("button", { name: /recent\.ts/ })).toBeNull();
		fireEvent.click(openFilters().getByRole("menuitem", { name: "workspaceStart.folder" }));
		expect(screen.getByRole("menuitemradio", { name: "docs", checked: true })).toBeTruthy();
		fireEvent.click(screen.getByRole("menuitemradio", { name: "workspaceStart.allFolders" }));
		expect(screen.getByRole("button", { name: /recent\.ts/ })).toBeTruthy();
		expect(screen.queryByRole("button", { name: /newer\.md/ })).toBeNull();
	});

	it("filters by current workspace AI writes, intersects with drafts, and resets both checkboxes", () => {
		useWorkspaceStore.setState({
			activity: {
				files: [
					{ path: "docs/older.md", lastSeenAt: "2026-10-24T10:00:00Z" },
					{ path: "missing.md", lastSeenAt: "2026-10-24T10:00:00Z" },
				],
				trackingIncomplete: false,
			},
		});
		render(<WorkspaceStartPage />);
		fireEvent.click(openFilters().getByRole("menuitemradio", { name: "workspaceStart.scopeAll" }));
		fireEvent.click(openFilters().getByRole("menuitemcheckbox", { name: "workspaceStart.aiGenerated", checked: false }));
		expect(screen.getByRole("button", { name: /older\.md/ })).toBeTruthy();
		expect(screen.queryByText(/newer\.md|missing\.md|private\.md|draft\.md/)).toBeNull();
		const filters = openFilters();
		expect(filters.getByRole("menuitemradio", { name: "workspaceStart.scopeCurrent", checked: true })).toBeTruthy();
		fireEvent.click(filters.getByRole("menuitemcheckbox", { name: "workspaceStart.draftsOnly" }));
		expect(screen.getByRole("status").textContent).toBe("workspaceStart.noMatches");
		fireEvent.click(openFilters().getByRole("menuitem", { name: "workspaceStart.resetFilter" }));
		expect(screen.getByRole("button", { name: /newer\.md/ })).toBeTruthy();
		const reset = openFilters();
		expect(reset.getByRole("menuitemcheckbox", { name: "workspaceStart.aiGenerated", checked: false })).toBeTruthy();
		expect(reset.getByRole("menuitemcheckbox", { name: "workspaceStart.draftsOnly", checked: false })).toBeTruthy();
	});

	it("uploads dropped files into the currently selected folder", async () => {
		const upload = vi.fn(async () => undefined);
		useWorkspaceStore.setState({ uploadFiles: upload });
		render(<WorkspaceStartPage />);
		const panel = openFilters();
		fireEvent.click(panel.getByRole("menuitem", { name: "workspaceStart.folder" }));
		fireEvent.click(screen.getByRole("menuitemradio", { name: "docs" }));
		const file = new File(["hello"], "notes.md", { type: "text/markdown" });
		const region = screen.getByRole("region", { name: "workspaceStart.recent" });
		fireEvent.drop(region, { dataTransfer: { files: [file], types: ["Files"] } });
		await vi.waitFor(() => {
			expect(upload).toHaveBeenCalledWith("docs", [file]);
		});
	});

	it("opens terminal from the top-header New menu without a separate 3-row Open launchpad", () => {
		const openTerminal = vi.fn(() => "term-1");
		const createTab = vi.fn(() => null);
		const setSurface = vi.fn();
		useTerminalStore.setState({ openInWorkspace: openTerminal, createTab });
		useWorkspaceStore.setState({ setActiveSurface: setSurface });

		render(<WorkspaceStartPage />);
		expect(screen.queryByRole("region", { name: "打开" })).toBeNull();
		const newMenuTrigger = screen.getByRole("button", { name: "workspaceStart.newAction" });
		fireEvent.pointerDown(newMenuTrigger);
		fireEvent.click(newMenuTrigger);
		const terminalItem = screen.getByRole("menuitem", { name: "workspaceStart.terminalAction" });
		fireEvent.click(terminalItem);
		expect(openTerminal).toHaveBeenCalledOnce();
		expect(setSurface).toHaveBeenCalledWith("terminal");
	});

	it("revalidates a recent file and supports retrying a tree error", () => {
		const select = vi.fn(async () => undefined);
		const reload = vi.fn(async () => undefined);
		useWorkspaceStore.setState({ selectFile: select, loadTree: reload, error: "network" });
		render(<WorkspaceStartPage />);
		fireEvent.click(screen.getByRole("button", { name: /recent\.ts/ }));
		expect(select).toHaveBeenCalledWith("recent.ts", undefined, "current", { replaceStartTab: true });
		expect(screen.getByRole("alert").textContent).toBe("workspaceStart.loadFailed");
		fireEvent.click(screen.getByRole("button", { name: "workspaceStart.refresh" }));
		expect(reload).toHaveBeenCalledOnce();
	});

	it("shows other-workspace history only in All and opens with its owner", () => {
		const select = vi.fn(async () => undefined);
		useWorkspaceStore.setState({ selectFile: select });
		render(<WorkspaceStartPage />);
		expect(screen.queryByText(/private\.md/)).toBeNull();
		fireEvent.click(openFilters().getByRole("menuitemradio", { name: "workspaceStart.scopeAll" }));
		fireEvent.click(screen.getByRole("button", { name: /private\.md/ }));
		expect(select).toHaveBeenCalledWith("private.md", undefined, "other", { replaceStartTab: true });
	});

	it("surfaces source session jump links for AI-written files and omits missing paths", () => {
		const openSession = vi.fn(async () => undefined);
		useSessionsStore.setState({
			sessions: [{ id: "sess-ai", name: "数学课件会话", updatedAt: "2026-10-24T10:00:00Z", createdAt: "2026-10-24T09:00:00Z", archived: false }] as never,
			openSession,
		});
		useWorkspaceStore.setState({
			activity: {
				files: [
					{ path: "docs/newer.md", sessionId: "sess-ai", lastSeenAt: "2026-10-24T10:00:00Z" },
					{ path: "deleted.md", sessionId: "sess-ai", lastSeenAt: "2026-10-24T10:00:00Z" },
				],
			} as never,
		});
		render(<WorkspaceStartPage />);
		const jumpLink = screen.getByRole("link", { name: /数学课件会话/ });
		fireEvent.click(jumpLink);
		expect(openSession).toHaveBeenCalledWith("sess-ai");
		expect(screen.queryByText(/deleted\.md/)).toBeNull();
	});

	it("submits global side questions from the compact gradient askLine directly into a docked btw tab", async () => {
		const openGlobal = vi.fn(async () => "btw-tab-1");
		const setSurface = vi.fn();
		useBtwStore.setState({ openGlobalQuestion: openGlobal });
		useWorkspaceStore.setState({ setActiveSurface: setSurface });

		render(<WorkspaceStartPage />);
		const input = screen.getByRole("textbox", { name: "workspaceStart.askTitle" });
		fireEvent.change(input, { target: { value: "哪份笔记写了 f-string？" } });
		fireEvent.submit(input.closest("form")!);
		await vi.waitFor(() => {
			expect(openGlobal).toHaveBeenCalledWith("__global__", "哪份笔记写了 f-string？", {
				investigate: true,
				activeWorkspaceId: "current",
			});
			expect(setSurface).toHaveBeenCalledWith("btw");
		});
	});

	it("defaults to six files, expands all remaining files and can collapse again", () => {
		const many = Array.from({ length: 14 }, (_, index) => ({
			name: `file-${index}.md`,
			path: `file-${index}.md`,
			type: "file" as const,
			updatedAt: `2026-10-${String(24 - Math.floor(index / 2)).padStart(2, "0")}T10:00:00Z`,
		}));
		useWorkspaceStore.setState({
			tree: { name: "Current project", path: "", root: "project", type: "directory", children: many },
			recentFiles: many.map((item, index) => ({
				workspaceId: "current",
				path: item.path,
				name: item.name,
				openedAt: Date.now() - index * 1000,
			})),
		});
		render(<WorkspaceStartPage />);
		const recent = screen.getByRole("region", { name: "workspaceStart.recent" });
		expect(within(recent).getAllByRole("button", { name: /file-\d+\.md/ })).toHaveLength(6);
		expect(screen.queryByText(/file-13/)).toBeNull();
		const expand = screen.getByRole("button", { name: "workspaceStart.showMore" });
		expect(expand.getAttribute("aria-expanded")).toBe("false");
		fireEvent.click(expand);
		expect(screen.getByText(/file-13/)).toBeTruthy();
		expect(within(recent).getAllByRole("button", { name: /file-\d+\.md/ })).toHaveLength(14);
		const collapse = screen.getByRole("button", { name: "workspaceStart.showLess" });
		fireEvent.click(collapse);
		expect(within(recent).getAllByRole("button", { name: /file-\d+\.md/ })).toHaveLength(6);
	});

	it("applies single-row file-type filter pills including code to drafts and recent files", () => {
		const names = ["report.DOCX", "guide.pdf", "slides.pptx", "table.xlsx", "photo.png", "lab.py"];
		useWorkspaceStore.setState({
			recentFiles: names.map((name) => ({ workspaceId: "current", path: name, name, openedAt: Date.now() })),
		});
		render(<WorkspaceStartPage />);
		const recent = screen.getByRole("region", { name: "workspaceStart.recent" });
		const codeBtn = within(recent).getByRole("button", { name: "workspaceStart.types.code" });
		fireEvent.click(codeBtn);
		expect(codeBtn.getAttribute("aria-pressed")).toBe("true");
		expect(screen.getByRole("button", { name: /lab\.py/ })).toBeTruthy();
		expect(screen.queryByRole("button", { name: /slides\.pptx/ })).toBeNull();
		for (const [kind, fileStem] of [["ppt", "slides"], ["xls", "table"], ["image", "photo"]]) {
			const button = within(recent).getByRole("button", { name: `workspaceStart.types.${kind}` });
			fireEvent.click(button);
			expect(button.getAttribute("aria-pressed")).toBe("true");
			expect(screen.getByRole("button", { name: new RegExp(fileStem) })).toBeTruthy();
			expect(screen.queryByRole("button", { name: /draft\.md/ })).toBeNull();
		}
	});

	it("pins files via row menu, shows collapsible StartPagePinnedGrid with FileCoverArt, and toggles grid view", () => {
		useWorkspaceStore.setState({
			tree: {
				name: "Current project",
				path: "",
				root: "project",
				type: "directory",
				children: [
					{ name: "recent.ts", path: "recent.ts", type: "file", updatedAt: "2026-10-24T10:00:00Z", size: 2048 },
					{ name: "deck.pptx", path: "deck.pptx", type: "file", updatedAt: "2026-10-24T10:00:00Z", size: 4096 },
				],
			},
			recentFiles: [
				{ workspaceId: "current", path: "recent.ts", name: "recent.ts", openedAt: Date.now() },
				{ workspaceId: "current", path: "deck.pptx", name: "deck.pptx", openedAt: Date.now() - 1000 },
			],
		});
		render(<WorkspaceStartPage />);
		expect(screen.queryByRole("region", { name: "workspaceStart.pinnedFiles" })).toBeNull();

		// Pin deck.pptx from row menu
		const deckMenuBtns = screen.getAllByRole("button", { name: "workspaceStart.moreFileActions" });
		expect(deckMenuBtns.length).toBeGreaterThanOrEqual(2);
		fireEvent.pointerDown(deckMenuBtns[1]!);
		fireEvent.click(deckMenuBtns[1]!);
		fireEvent.click(screen.getByRole("menuitem", { name: "workspaceStart.pinFile" }));

		const pinnedRegion = screen.getByRole("region", { name: "workspaceStart.pinnedFiles" });
		expect(pinnedRegion).toBeTruthy();
		expect(within(pinnedRegion).getAllByText("deck").length).toBeGreaterThanOrEqual(1);

		// Switch recent files to thumbnail grid view
		fireEvent.click(screen.getByRole("button", { name: "workspaceStart.gridView" }));
		expect(screen.getByRole("button", { name: "workspaceStart.listView" }).getAttribute("aria-pressed")).toBe("true");

		// Unpin from pinned card
		fireEvent.click(within(pinnedRegion).getByRole("button", { name: "workspaceStart.unpinFileAria" }));
		expect(screen.queryByRole("region", { name: "workspaceStart.pinnedFiles" })).toBeNull();
	});

	it("renames a workspace file from the row menu and updates its pinned path", async () => {
		const renameItem = vi.fn(async () => undefined);
		useWorkspaceStore.setState({
			renameItem,
			error: "",
			tree: {
				name: "Current project",
				path: "",
				root: "project",
				type: "directory",
				children: [
					{ name: "deck.pptx", path: "deck.pptx", type: "file", updatedAt: "2026-10-24T10:00:00Z" },
				],
			},
			recentFiles: [
				{ workspaceId: "current", path: "deck.pptx", name: "deck.pptx", openedAt: Date.now() },
			],
		});
		window.localStorage.setItem("inno-start-pins:current", JSON.stringify(["file:deck.pptx"]));

		render(<WorkspaceStartPage />);
		const filterBtn = screen.getByRole("button", { name: "workspaceStart.types.ppt" });
		fireEvent.click(filterBtn);

		const menuBtn = screen.getByRole("button", { name: "workspaceStart.moreFileActions" });
		fireEvent.pointerDown(menuBtn);
		fireEvent.click(menuBtn);
		fireEvent.click(screen.getByRole("menuitem", { name: "common.rename" }));

		const input = screen.getByRole("textbox", { name: "workspaceStart.fileNamePlaceholder" });
		fireEvent.change(input, { target: { value: "slides.pptx" } });
		fireEvent.submit(input.closest("form")!);

		await vi.waitFor(() => {
			expect(renameItem).toHaveBeenCalledWith("deck.pptx", "slides.pptx");
		});
		expect(JSON.parse(window.localStorage.getItem("inno-start-pins:current") ?? "[]")).toEqual(["file:slides.pptx"]);
	});

	it("auto-loads a missing tree at most once on failure and keeps the error visible until manual refresh", async () => {
		const loadTree = vi.fn(async () => {
			useWorkspaceStore.setState({ isLoadingTree: true, error: "" });
			await Promise.resolve();
			useWorkspaceStore.setState({ tree: null, error: "network", isLoadingTree: false });
		});
		useWorkspaceStore.setState({ tree: null, isLoadingTree: false, error: "", loadTree });

		render(<WorkspaceStartPage />);

		await vi.waitFor(() => {
			expect(screen.getByRole("alert").textContent).toBe("workspaceStart.loadFailed");
		});
		expect(loadTree).toHaveBeenCalledTimes(1);

		fireEvent.click(screen.getByRole("button", { name: "workspaceStart.refresh" }));
		await vi.waitFor(() => {
			expect(loadTree).toHaveBeenCalledTimes(2);
		});
		expect(screen.getByRole("alert").textContent).toBe("workspaceStart.loadFailed");
	});

	it("does not loop auto-load when loadTree leaves both tree null and error empty", async () => {
		const loadTree = vi.fn(async () => {
			useWorkspaceStore.setState({ isLoadingTree: true, error: "" });
			await Promise.resolve();
			useWorkspaceStore.setState({ tree: null, error: "", isLoadingTree: false });
		});
		useWorkspaceStore.setState({ tree: null, isLoadingTree: false, error: "", loadTree });

		render(<WorkspaceStartPage />);

		await vi.waitFor(() => {
			expect(loadTree).toHaveBeenCalledTimes(1);
		});
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(loadTree).toHaveBeenCalledTimes(1);
	});

	it("reuses the searchable WorkspaceSwitcher with layered folder icons in the start page header", () => {
		const setActiveWorkspace = vi.fn(async () => undefined);
		useWorkspacesStore.setState({
			workspaces: [
				{ id: "temp-ws", name: "临时工作区", relPath: "temp", createdAt: "2026-01-01", updatedAt: "2026-01-01", isTemp: true },
				{ id: "current", name: "Current project", relPath: "current", icon: "leaf", createdAt: "2026-01-01", updatedAt: "2026-01-02", isTemp: false },
				{ id: "other", name: "Other project", relPath: "other", icon: "orbit", createdAt: "2026-01-01", updatedAt: "2026-01-03", isTemp: false },
			],
		});
		useWorkspaceStore.setState({ setActiveWorkspace });

		render(<WorkspaceStartPage />);
		const trigger = screen.getByRole("button", { name: "Current project" });
		// Regression: negative left margin must sit on the outer wrapper, never on
		// the `max-w-full` trigger button, or shrink-to-fit steals 4px and truncates short labels.
		expect(trigger.className).not.toContain("-ml-1");
		expect(trigger.closest(".inno-workspace-switcher")?.className).toContain("-ml-1");
		expect(trigger.querySelector("img")?.getAttribute("src")).toBe("/workspace-icons/leaf.svg");

		fireEvent.click(trigger);
		const listbox = screen.getByRole("listbox", { name: "workspace.title" });
		expect(screen.getByRole("combobox", { name: "workspace.searchPlaceholder" })).toBeTruthy();

		const tempOption = within(listbox).getByRole("option", { name: "临时工作区" });
		expect(tempOption.querySelector("img")?.getAttribute("src")).toBe("/workspace-icons/temp.svg");
		const otherOption = within(listbox).getByRole("option", { name: /Other project/ });
		expect(otherOption.querySelector("img")?.getAttribute("src")).toBe("/workspace-icons/orbit.svg");

		fireEvent.click(otherOption);
		expect(setActiveWorkspace).toHaveBeenCalledWith("other");
	});
});
