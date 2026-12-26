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
			{ id: "current", name: "Current project" },
			{ id: "other", name: "Other project" },
		] as ReturnType<typeof useWorkspacesStore.getState>["workspaces"],
	});
	useSessionsStore.setState(useSessionsStore.getInitialState(), true);
	useSessionsStore.setState({
		sessions: [
			{ id: "s-notes", name: "整理 Python 笔记", createdAt: "", updatedAt: "", messageCount: 2, preview: "", channels: [] },
		],
		currentSessionId: null,
	});
	useWorkspaceStore.setState({
		loadActivity: vi.fn(async () => undefined),
		activity: { files: [], trackingIncomplete: false },
		activityError: "",
		activeWorkspaceId: "current",
		isLoadingTree: false,
		error: "",
		tree: {
			name: "Current project",
			path: "",
			root: "project",
			type: "directory",
			children: [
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
	useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true);
	useSessionsStore.setState(useSessionsStore.getInitialState(), true);
});

describe("File start page", () => {
	it.each(["light", "dark"])("merges recent and modified files and preserves subdued drafts in %s mode", (theme) => {
		document.documentElement.dataset.theme = theme;
		const { container } = render(<WorkspaceStartPage />);
		expect(container.firstElementChild?.classList.contains("inno-workspace-start")).toBe(true);
		expect(screen.getByText("Current project")).toBeTruthy();
		expect(screen.queryByText("private.md")).toBeNull();
		const recent = screen.getByRole("region", { name: "workspaceStart.recent" });
		const fileButtons = within(recent).getAllByRole("button").filter((b) => !b.getAttribute("aria-label")?.includes("置顶"));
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
			".office-backups/budget.xlsx/version.xlsx",
			"budget - 副本.xlsx",
		];
		const state = useWorkspaceStore.getState();
		useWorkspaceStore.setState({
			tree: {
				...state.tree!,
				children: [
					...state.tree!.children!,
					...names.map((path) => ({ path, name: path.split("/").at(-1)!, type: "file" as const, updatedAt: new Date().toISOString() })),
				],
			},
			recentFiles: [
				...state.recentFiles,
				...names.map((path) => ({ path, name: path.split("/").at(-1)!, workspaceId: "current", openedAt: Date.now() })),
			],
		});
		render(<WorkspaceStartPage />);
		expect(screen.queryByText(names[0])).toBeNull();
		expect(screen.queryByText("version.xlsx")).toBeNull();
		expect(screen.getByText("budget - 副本.xlsx")).toBeTruthy();
	});

	it("filters by path and unified filter popover (directory) and hides dot/internal folders", () => {
		const tree = useWorkspaceStore.getState().tree!;
		useWorkspaceStore.setState({
			tree: {
				...tree,
				children: [
					...tree.children!,
					{ name: ".skills", path: ".skills", type: "directory", children: [] },
					{ name: "__REACT_ARBORIST_INTERNAL_ROOT__", path: "__REACT_ARBORIST_INTERNAL_ROOT__", type: "directory", children: [] },
				],
			},
		});
		render(<WorkspaceStartPage />);
		const filterTrigger = screen.getByRole("button", { name: "workspaceStart.filter" });
		fireEvent.click(filterTrigger);
		const panel = screen.getByRole("dialog", { name: "workspaceStart.filter" });
		expect(within(panel).queryByRole("button", { name: ".skills" })).toBeNull();
		expect(within(panel).queryByRole("button", { name: "__REACT_ARBORIST_INTERNAL_ROOT__" })).toBeNull();
		const docsButton = within(panel).getByRole("button", { name: "docs" });
		fireEvent.click(docsButton);
		expect(docsButton.getAttribute("aria-pressed")).toBe("true");
		expect(screen.queryByText("recent.ts")).toBeNull();
		expect(screen.getByText("newer.md")).toBeTruthy();
		// Popover stays open so multiple filters can be combined; reset clears them all.
		fireEvent.click(within(panel).getByRole("button", { name: "workspaceStart.allFolders" }));
		expect(screen.getByText("recent.ts")).toBeTruthy();
		fireEvent.click(docsButton);
		fireEvent.click(within(panel).getByRole("button", { name: "workspaceStart.resetFilter" }));
		expect(screen.getByText("recent.ts")).toBeTruthy();
		const search = screen.getByRole("textbox", { name: "workspaceStart.search" });
		fireEvent.change(search, { target: { value: "unmatched" } });
		expect(screen.getByRole("status").textContent).toBe("workspaceStart.noMatches");
	});

	it("uploads dropped files into the currently selected folder", async () => {
		const upload = vi.fn(async () => undefined);
		useWorkspaceStore.setState({ uploadFiles: upload });
		render(<WorkspaceStartPage />);
		fireEvent.click(screen.getByRole("button", { name: "workspaceStart.filter" }));
		const panel = screen.getByRole("dialog", { name: "workspaceStart.filter" });
		fireEvent.click(within(panel).getByRole("button", { name: "docs" }));
		const file = new File(["hello"], "note.txt", { type: "text/plain" });
		const region = screen.getByRole("region", { name: "workspaceStart.recent" });
		fireEvent.drop(region, { dataTransfer: { files: [file], types: ["Files"], getData: () => "" } });
		await vi.waitFor(() => {
			expect(upload).toHaveBeenCalledWith("docs", [file]);
		});
	});

	it("renders the 3-item Open launchpad above Recent files and opens terminal", () => {
		const originalOpenInWorkspace = useTerminalStore.getState().openInWorkspace;
		const openTerminal = vi.fn(() => "term-1");
		const setSurface = vi.fn();
		useTerminalStore.setState({ openInWorkspace: openTerminal });
		useWorkspaceStore.setState({ setActiveSurface: setSurface });
		try {
			render(<WorkspaceStartPage />);
			const openRegion = screen.getByRole("region", { name: "打开" });
			const recentRegion = screen.getByRole("region", { name: "workspaceStart.recent" });
			expect(openRegion.compareDocumentPosition(recentRegion) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
			expect(within(openRegion).getAllByRole("button")).toHaveLength(3);

			fireEvent.click(within(openRegion).getByRole("button", { name: "打开终端" }));
			expect(openTerminal).toHaveBeenCalledOnce();
			expect(setSurface).toHaveBeenCalledWith("terminal");
		} finally {
			useTerminalStore.setState({ openInWorkspace: originalOpenInWorkspace });
		}
	});

	it("revalidates a recent file and supports retrying a tree error", () => {
		const select = vi.fn(async () => undefined);
		const reload = vi.fn(async () => undefined);
		useWorkspaceStore.setState({ selectFile: select, loadTree: reload, error: "network" });
		render(<WorkspaceStartPage />);
		fireEvent.click(screen.getByRole("button", { name: /recent.ts/ }));
		expect(select).toHaveBeenCalledWith("recent.ts", undefined, "current", { replaceStartTab: true });
		expect(screen.getByRole("alert").textContent).toBe("workspaceStart.loadFailed");
		fireEvent.click(screen.getByRole("button", { name: "workspaceStart.refresh" }));
		expect(reload).toHaveBeenCalledOnce();
	});

	it("shows other-workspace history only in All and opens with its owner", () => {
		const select = vi.fn(async () => undefined);
		useWorkspaceStore.setState({ selectFile: select });
		render(<WorkspaceStartPage />);
		fireEvent.click(screen.getByRole("button", { name: "workspaceStart.filter" }));
		const panel = screen.getByRole("dialog", { name: "workspaceStart.filter" });
		fireEvent.click(within(panel).getByRole("radio", { name: "workspaceStart.scopeAll" }));
		expect(within(panel).queryByRole("group", { name: "目录" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: /private.md/ }));
		expect(select).toHaveBeenCalledWith("private.md", undefined, "other", { replaceStartTab: true });
		expect(useWorkspaceStore.getState().activeWorkspaceId).toBe("current");
		expect(screen.getByText(/Other project/)).toBeTruthy();
	});

	it("surfaces source session jump links for AI-written files and omits missing paths", () => {
		const openSession = vi.fn(async () => undefined);
		useSessionsStore.setState({ openSession });
		useWorkspaceStore.setState({
			activity: {
				files: [
					{ path: "docs/newer.md", lastSeenAt: "2026-10-23T12:00:00Z", sessionId: "s-notes" },
					{ path: "missing.md", lastSeenAt: "2026-10-23T12:00:00Z", sessionId: "s-notes" },
				],
				trackingIncomplete: false,
			},
		});
		render(<WorkspaceStartPage />);
		expect(screen.queryByText("missing.md")).toBeNull();
		const sessionLink = screen.getByRole("link", { name: /整理 Python 笔记/ });
		fireEvent.click(sessionLink);
		expect(openSession).toHaveBeenCalledWith("s-notes");
	});

	it("submits global side questions from the start page directly into a docked btw tab", async () => {
		const originalOpenGlobal = useBtwStore.getState().openGlobalQuestion;
		const openGlobal = vi.fn(async () => "btw-tab-1");
		const setSurface = vi.fn();
		useBtwStore.setState({ openGlobalQuestion: openGlobal });
		useWorkspaceStore.setState({ setActiveSurface: setSurface });
		try {
			render(<WorkspaceStartPage />);
			const input = screen.getByRole("textbox", { name: "随便问问" });
			fireEvent.change(input, { target: { value: "哪份笔记写了 f-string？" } });
			fireEvent.keyDown(input, { key: "Enter" });
			await vi.waitFor(() => {
				expect(openGlobal).toHaveBeenCalledWith("__global__", "哪份笔记写了 f-string？", {
					investigate: true,
					activeWorkspaceId: "current",
				});
				expect(setSurface).toHaveBeenCalledWith("btw");
			});
		} finally {
			useBtwStore.setState({ openGlobalQuestion: originalOpenGlobal });
		}
	});

	it("defaults to six files, expands all remaining files and can collapse again", () => {
		useWorkspaceStore.setState({
			recentFiles: Array.from({ length: 14 }, (_, index) => ({
				workspaceId: "current",
				path: `file-${index}.md`,
				name: `file-${index}.md`,
				openedAt: Date.now() - index * 1000,
			})),
		});
		render(<WorkspaceStartPage />);
		const recent = screen.getByRole("region", { name: "workspaceStart.recent" });
		expect(within(recent).getAllByRole("button", { name: /file-\d+\.md/ })).toHaveLength(6);
		expect(screen.queryByText("file-13.md")).toBeNull();
		const expand = screen.getByRole("button", { name: "workspaceStart.showMore" });
		expect(expand.getAttribute("aria-expanded")).toBe("false");
		fireEvent.click(expand);
		expect(screen.getByText("file-13.md")).toBeTruthy();
		expect(within(recent).getAllByRole("button", { name: /file-\d+\.md/ })).toHaveLength(14);
		const collapse = screen.getByRole("button", { name: "workspaceStart.showLess" });
		fireEvent.click(collapse);
		expect(within(recent).getAllByRole("button", { name: /file-\d+\.md/ })).toHaveLength(6);
	});

	it("applies file-type filters including code to drafts and recent files", () => {
		const names = ["report.DOCX", "guide.pdf", "slides.pptx", "table.xlsx", "photo.png", "lab.py"];
		useWorkspaceStore.setState({
			recentFiles: names.map((name) => ({ workspaceId: "current", path: name, name, openedAt: Date.now() })),
		});
		render(<WorkspaceStartPage />);
		fireEvent.click(screen.getByRole("button", { name: "workspaceStart.filter" }));
		const panel = screen.getByRole("dialog", { name: "workspaceStart.filter" });
		const codeButton = within(panel).getByRole("button", { name: "workspaceStart.types.code" });
		fireEvent.click(codeButton);
		expect(codeButton.getAttribute("aria-pressed")).toBe("true");
		expect(screen.getByText("lab.py")).toBeTruthy();
		expect(screen.queryByText("slides.pptx")).toBeNull();
		for (const [kind, file] of [["ppt", "slides.pptx"], ["xls", "table.xlsx"], ["image", "photo.png"]]) {
			const button = within(panel).getByRole("button", { name: `workspaceStart.types.${kind}` });
			fireEvent.click(button);
			expect(button.getAttribute("aria-pressed")).toBe("true");
			expect(screen.getByText(file)).toBeTruthy();
			expect(screen.queryByText("draft.md")).toBeNull();
		}
	});

	it("supports pinning and unpinning files in the current workspace", () => {
		render(<WorkspaceStartPage />);
		const pinButtons = screen.getAllByRole("button", { name: "置顶" });
		fireEvent.click(pinButtons[0]!);
		expect(screen.getByRole("button", { name: /取消置顶 recent.ts/ })).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: /取消置顶 recent.ts/ }));
		expect(screen.queryByRole("button", { name: /取消置顶 recent.ts/ })).toBeNull();
	});

	it("locks the filter popover side while open across scope height changes and recalculates on reopen", async () => {
		let viewportHeight = 650;
		const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
		const origOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
		const origOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth");
		const origInnerHeight = Object.getOwnPropertyDescriptor(window, "innerHeight");
		const origGetRect = Element.prototype.getBoundingClientRect;
		const rect = (left: number, top: number, width: number, height: number): DOMRect =>
			({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) } as DOMRect);
		const floatingHeight = (el: Element) => (el.querySelector('[role="group"][aria-label="workspaceStart.folder"]') ? 280 : 100);

		Object.defineProperty(HTMLElement.prototype, "clientHeight", {
			configurable: true,
			get() {
				return this === document.documentElement ? viewportHeight : 0;
			},
		});
		Object.defineProperty(HTMLElement.prototype, "offsetWidth", {
			configurable: true,
			get() {
				return this.hasAttribute("data-radix-popper-content-wrapper") ? 280 : 0;
			},
		});
		Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
			configurable: true,
			get() {
				return this.hasAttribute("data-radix-popper-content-wrapper") ? floatingHeight(this) : 0;
			},
		});
		Object.defineProperty(window, "innerHeight", {
			configurable: true,
			get: () => viewportHeight,
		});
		Element.prototype.getBoundingClientRect = function () {
			if (this.getAttribute("aria-label") === "workspaceStart.filter" && this.tagName === "BUTTON") {
				return rect(500, 500, 72, 32);
			}
			if (this.hasAttribute("data-radix-popper-content-wrapper")) {
				return rect(292, 0, 280, floatingHeight(this));
			}
			return rect(0, 0, 0, 0);
		};

		try {
			render(<WorkspaceStartPage />);
			const trigger = screen.getByRole("button", { name: "workspaceStart.filter" });
			fireEvent.click(trigger);
			const panel = screen.getByRole("dialog", { name: "workspaceStart.filter" });
			await vi.waitFor(() => {
				expect(panel.getAttribute("data-side")).toBe("top");
			});

			// Switching to "all" unmounts the directory group (shorter panel), which fits below
			// the trigger, yet the side must stay locked to "top" until the popover closes.
			fireEvent.click(within(panel).getByRole("radio", { name: "workspaceStart.scopeAll" }));
			expect(within(panel).queryByRole("group", { name: "workspaceStart.folder" })).toBeNull();
			// Explicitly trigger Floating UI autoUpdate's resize listener so an unlocked
			// popover (avoidCollisions=true) would flip back to "bottom" immediately.
			window.dispatchEvent(new Event("resize"));
			await new Promise((resolve) => setTimeout(resolve, 30));
			expect(panel.getAttribute("data-side")).toBe("top");

			// Closing and reopening with ample bottom space should measure fresh and open below.
			fireEvent.click(trigger);
			viewportHeight = 900;
			fireEvent.click(trigger);
			const reopened = screen.getByRole("dialog", { name: "workspaceStart.filter" });
			await vi.waitFor(() => {
				expect(reopened.getAttribute("data-side")).toBe("bottom");
			});
		} finally {
			Element.prototype.getBoundingClientRect = origGetRect;
			if (origClientHeight) Object.defineProperty(HTMLElement.prototype, "clientHeight", origClientHeight);
			else Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
			if (origOffsetHeight) Object.defineProperty(HTMLElement.prototype, "offsetHeight", origOffsetHeight);
			else Reflect.deleteProperty(HTMLElement.prototype, "offsetHeight");
			if (origOffsetWidth) Object.defineProperty(HTMLElement.prototype, "offsetWidth", origOffsetWidth);
			else Reflect.deleteProperty(HTMLElement.prototype, "offsetWidth");
			if (origInnerHeight) Object.defineProperty(window, "innerHeight", origInnerHeight);
			else Reflect.deleteProperty(window, "innerHeight");
		}
	});
});
