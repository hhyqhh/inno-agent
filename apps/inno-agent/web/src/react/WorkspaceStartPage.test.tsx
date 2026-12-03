import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { btwStore } from "../stores/btw-store.js";
import { sessionsStore } from "../stores/sessions-store.js";
import { terminalStore } from "../stores/terminal-store.js";
import { workspaceStore, isStartTab, previewTabKey } from "../stores/workspace-store.js";
import { workspacesStore } from "../stores/workspaces-store.js";
import { WorkspaceStartPage } from "./WorkspaceStartPage.js";
import { renderWithTooltipProvider as render } from "./test-utils.js";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }) }));

beforeEach(() => {
	window.localStorage.clear();
	vi.spyOn(workspaceStore, "loadActivity").mockResolvedValue();
	workspaceStore.activity = { files: [], trackingIncomplete: false };
	workspaceStore.activityError = "";
	workspacesStore.workspaces = [
		{ id: "current", name: "Current project" },
		{ id: "other", name: "Other project" },
	] as typeof workspacesStore.workspaces;
	sessionsStore.sessions = [
		{ id: "s-notes", name: "整理 Python 笔记", createdAt: "", updatedAt: "", messageCount: 2, preview: "", channels: [] },
	];
	sessionsStore.currentSessionId = null;
	workspaceStore.activeWorkspaceId = "current";
	workspaceStore.isLoadingTree = false;
	workspaceStore.error = "";
	workspaceStore.tree = {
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
	};
	workspaceStore.recentFiles = [
		{ workspaceId: "current", path: "recent.ts", name: "recent.ts", openedAt: Date.now() },
		{ workspaceId: "other", path: "private.md", name: "private.md", openedAt: Date.now() },
	];
	workspaceStore.previewTabs = [{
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
	}];
	workspaceStore.openStartPage();
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	delete document.documentElement.dataset.theme;
	vi.useRealTimers();
	window.localStorage.clear();
	workspaceStore.previewTabs = [];
	workspaceStore.activePreviewPath = null;
	workspaceStore.recentFiles = [];
	workspaceStore.tree = null;
	workspaceStore.error = "";
	sessionsStore.sessions = [];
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
		expect(workspaceStore.activePreviewPath).toBe(previewTabKey({ path: "draft.md", workspaceId: "current" }));
		expect(workspaceStore.editBuffer).toBe("unsaved draft");
		expect(workspaceStore.previewTabs.some(isStartTab)).toBe(true);
	});

	it("keeps automatic backups out of recent files, including legacy backup names", () => {
		const names = [
			"budget.backup-1793372128093-8b9d744f-88dd-47ea-914b-be27d1234567.xlsx",
			".office-backups/budget.xlsx/version.xlsx",
			"budget - 副本.xlsx",
		];
		for (const path of names) {
			workspaceStore.tree!.children!.push({ path, name: path.split("/").at(-1)!, type: "file", updatedAt: new Date().toISOString() });
			workspaceStore.recentFiles.push({ path, name: path.split("/").at(-1)!, workspaceId: "current", openedAt: Date.now() });
		}
		render(<WorkspaceStartPage />);
		expect(screen.queryByText(names[0])).toBeNull();
		expect(screen.queryByText("version.xlsx")).toBeNull();
		expect(screen.getByText("budget - 副本.xlsx")).toBeTruthy();
	});

	it("filters by path and unified filter dropdown (directory) and hides dot/internal folders", () => {
		workspaceStore.tree!.children.push(
			{ name: ".skills", path: ".skills", type: "directory", children: [] },
			{ name: "__REACT_ARBORIST_INTERNAL_ROOT__", path: "__REACT_ARBORIST_INTERNAL_ROOT__", type: "directory", children: [] },
		);
		render(<WorkspaceStartPage />);
		const filterTrigger = screen.getByRole("button", { name: "筛选" });
		fireEvent.keyDown(filterTrigger, { key: "Enter" });
		expect(screen.queryByRole("menuitem", { name: ".skills" })).toBeNull();
		expect(screen.queryByRole("menuitem", { name: "__REACT_ARBORIST_INTERNAL_ROOT__" })).toBeNull();
		fireEvent.click(screen.getByRole("menuitem", { name: "docs" }));
		expect(screen.queryByText("recent.ts")).toBeNull();
		expect(screen.getByText("newer.md")).toBeTruthy();
		fireEvent.keyDown(screen.getByRole("button", { name: "筛选" }), { key: "Enter" });
		fireEvent.click(screen.getByRole("menuitem", { name: "全部目录" }));
		const search = screen.getByRole("textbox", { name: "workspaceStart.search" });
		fireEvent.change(search, { target: { value: "unmatched" } });
		expect(screen.getByRole("status").textContent).toBe("workspaceStart.noMatches");
	});

	it("uploads dropped files into the currently selected folder", async () => {
		const upload = vi.spyOn(workspaceStore, "uploadFiles").mockResolvedValue();
		render(<WorkspaceStartPage />);
		fireEvent.keyDown(screen.getByRole("button", { name: "筛选" }), { key: "Enter" });
		fireEvent.click(screen.getByRole("menuitem", { name: "docs" }));
		const file = new File(["hello"], "note.txt", { type: "text/plain" });
		const region = screen.getByRole("region", { name: "workspaceStart.recent" });
		fireEvent.drop(region, { dataTransfer: { files: [file], types: ["Files"], getData: () => "" } });
		await vi.waitFor(() => {
			expect(upload).toHaveBeenCalledWith("docs", [file]);
		});
	});

	it("renders the 3-item Open launchpad above Recent files and opens terminal", () => {
		const openTerminal = vi.spyOn(terminalStore, "openInWorkspace").mockReturnValue("term-1");
		const setSurface = vi.spyOn(workspaceStore, "setActiveSurface");
		render(<WorkspaceStartPage />);
		const openRegion = screen.getByRole("region", { name: "打开" });
		const recentRegion = screen.getByRole("region", { name: "workspaceStart.recent" });
		expect(openRegion.compareDocumentPosition(recentRegion) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(within(openRegion).getAllByRole("button")).toHaveLength(3);

		fireEvent.click(within(openRegion).getByRole("button", { name: "打开终端" }));
		expect(openTerminal).toHaveBeenCalledOnce();
		expect(setSurface).toHaveBeenCalledWith("terminal");
	});

	it("revalidates a recent file and supports retrying a tree error", () => {
		const select = vi.spyOn(workspaceStore, "selectFile").mockResolvedValue();
		const reload = vi.spyOn(workspaceStore, "loadTree").mockResolvedValue();
		workspaceStore.error = "network";
		render(<WorkspaceStartPage />);
		fireEvent.click(screen.getByRole("button", { name: /recent.ts/ }));
		expect(select).toHaveBeenCalledWith("recent.ts", undefined, "current", { replaceStartTab: true });
		expect(screen.getByRole("alert").textContent).toBe("workspaceStart.loadFailed");
		fireEvent.click(screen.getByRole("button", { name: "workspaceStart.refresh" }));
		expect(reload).toHaveBeenCalledOnce();
	});

	it("shows other-workspace history only in All and opens with its owner", () => {
		const select = vi.spyOn(workspaceStore, "selectFile").mockResolvedValue();
		render(<WorkspaceStartPage />);
		fireEvent.keyDown(screen.getByRole("button", { name: "筛选" }), { key: "Enter" });
		fireEvent.click(screen.getByRole("menuitem", { name: "workspaceStart.scopeAll" }));
		fireEvent.click(screen.getByRole("button", { name: /private.md/ }));
		expect(select).toHaveBeenCalledWith("private.md", undefined, "other", { replaceStartTab: true });
		expect(workspaceStore.activeWorkspaceId).toBe("current");
		expect(screen.getByText(/Other project/)).toBeTruthy();
	});

	it("surfaces source session jump links for AI-written files and omits missing paths", () => {
		const openSession = vi.spyOn(sessionsStore, "openSession").mockResolvedValue();
		workspaceStore.activity.files = [
			{ path: "docs/newer.md", lastSeenAt: "2026-10-23T12:00:00Z", sessionId: "s-notes" },
			{ path: "missing.md", lastSeenAt: "2026-10-23T12:00:00Z", sessionId: "s-notes" },
		];
		render(<WorkspaceStartPage />);
		expect(screen.queryByText("missing.md")).toBeNull();
		const sessionLink = screen.getByRole("link", { name: /整理 Python 笔记/ });
		fireEvent.click(sessionLink);
		expect(openSession).toHaveBeenCalledWith("s-notes");
	});

	it("submits global side questions from the start page directly into a docked btw tab", async () => {
		const openGlobal = vi.spyOn(btwStore, "openGlobalQuestion").mockResolvedValue("btw-tab-1");
		const setSurface = vi.spyOn(workspaceStore, "setActiveSurface");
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
	});

	it("defaults to six files, expands all remaining files and can collapse again", () => {
		workspaceStore.recentFiles = Array.from({ length: 14 }, (_, index) => ({
			workspaceId: "current",
			path: `file-${index}.md`,
			name: `file-${index}.md`,
			openedAt: Date.now() - index * 1000,
		}));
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
		workspaceStore.recentFiles = names.map((name) => ({ workspaceId: "current", path: name, name, openedAt: Date.now() }));
		render(<WorkspaceStartPage />);
		fireEvent.keyDown(screen.getByRole("button", { name: "筛选" }), { key: "Enter" });
		fireEvent.click(screen.getByRole("menuitem", { name: "workspaceStart.types.code" }));
		expect(screen.getByText("lab.py")).toBeTruthy();
		expect(screen.queryByText("slides.pptx")).toBeNull();
		for (const [kind, file] of [["ppt", "slides.pptx"], ["xls", "table.xlsx"], ["image", "photo.png"]]) {
			fireEvent.keyDown(screen.getByRole("button", { name: "筛选" }), { key: "Enter" });
			fireEvent.click(screen.getByRole("menuitem", { name: `workspaceStart.types.${kind}` }));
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
});
