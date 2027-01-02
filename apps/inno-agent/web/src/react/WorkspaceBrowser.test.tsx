import { readFile } from "node:fs/promises";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ARBORIST_INTERNAL_ROOT_ID, toArboristNodes } from "../types/workspace.js";
import { getActivePreviewTab, previewTabKey, useWorkspaceStore } from "../stores/workspace-store.js";
import type { WorkspaceFileDetail } from "../types/workspace.js";
import { useWorkspacesStore } from "../stores/workspaces-store.js";
import { useSessionsStore } from "../stores/sessions-store.js";
import { runWorkspaceBatch } from "./workspace/useWorkspaceSidebarActions.js";
import { WorkspaceBrowser } from "./WorkspaceBrowser.js";
import { renderWithTooltipProvider as render } from "./test-utils.js";
import { PromptHost } from "./ui/index.js";

vi.mock("./office/DocxPreview.js", () => ({ default: () => <div>Word preview</div> }));
vi.mock("./office/XlsxPreview.js", () => ({ default: () => <div>Workbook preview</div> }));
vi.mock("./office/PptxPreview.js", () => ({ default: () => <div>Presentation preview</div> }));
vi.mock("./LazyCodeEditor.js", () => ({
	LazyCodeEditor: ({ value, onChange }: { value: string; onChange(value: string): void }) => (
		<textarea aria-label="File editor" value={value} onChange={(event) => onChange(event.target.value)} />
	),
}));
vi.mock("react-i18next", () => {
	const t = (key: string, fallback?: string) => typeof fallback === "string" ? fallback : key;
	return { useTranslation: () => ({ t }) };
});

// jsdom has no dialog implementation; the shared Dialog drives showModal/close.
Object.defineProperties(HTMLDialogElement.prototype, {
	showModal: { configurable: true, value: function(this: HTMLDialogElement) { this.open = true; } },
	close: { configurable: true, value: function(this: HTMLDialogElement) { this.open = false; } },
});

function Browser({ onPreviewFile = vi.fn(), variant = "sidebar" }: { onPreviewFile?: (width: number) => void; variant?: "sidebar" | "workspace" | "preview" }) {
	return <WorkspaceBrowser variant={variant} onPreviewFile={onPreviewFile} />;
}

function setActiveTestFile(file: WorkspaceFileDetail, workspaceId: string | null = null) {
	const tab = { path: file.path, name: file.name, workspaceId, file, isLoading: false, isEditing: false, editBuffer: "", isSaving: false, error: "", requestId: 0 };
	useWorkspaceStore.setState({ previewTabs: [tab], activePreviewPath: previewTabKey(tab) });
}

describe("Sidebar workspace browser", () => {
	const observed: Element[] = [];
	beforeEach(() => {
		observed.length = 0;
		vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
		vi.stubGlobal("ResizeObserver", class {
			observe(element: Element) { observed.push(element); }
			unobserve() {}
			disconnect() {}
		});
		useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true);
		useWorkspaceStore.setState({
			tree: {
				name: "Project", path: "", root: "project", type: "directory",
				children: [
					{ name: "report.md", path: "report.md", type: "file", size: 100 },
					{ name: "photo.png", path: "photo.png", type: "file", size: 200 },
					{ name: "data.csv", path: "data.csv", type: "file", size: 300 },
					{ name: "docs", path: "docs", type: "directory", children: [
						{ name: "report.pdf", path: "docs/report.pdf", type: "file", size: 400 },
					] },
				],
			},
			previewTabs: [],
			activePreviewPath: null,
			streamingPreview: null,
			error: "",
			isLoadingTree: false,
			isMutating: false,
			activeWorkspaceId: null,
			loadTree: vi.fn(async () => undefined),
			selectFile: vi.fn(async () => undefined),
		});
		useSessionsStore.setState({ currentSessionId: null });
		useWorkspacesStore.setState({ load: vi.fn(async () => undefined) });
	});

	afterEach(() => {
		cleanup();
		useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true);
		delete document.documentElement.dataset.theme;
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it("prepares start cards without fetching data or creating a tab until reveal", () => {
		const loadActivity = vi.fn(async () => undefined);
		const ensurePinsLoaded = vi.fn(() => []);
		useWorkspaceStore.setState({ loadActivity, ensurePinsLoaded });
		const view = render(<Browser variant="preview" />);
		const page = view.container.querySelector(".inno-workspace-start");
		expect(page).toBeTruthy();
		expect(useWorkspaceStore.getState().previewTabs).toHaveLength(0);
		expect(loadActivity).not.toHaveBeenCalled();
		expect(ensurePinsLoaded).not.toHaveBeenCalled();
		act(() => useWorkspaceStore.getState().openStartPage());
		expect(view.container.querySelector(".inno-workspace-start")).toBe(page);
		expect(loadActivity).toHaveBeenCalledOnce();
		expect(ensurePinsLoaded).toHaveBeenCalledOnce();
	});

	it.each([300, 900])("shows the desktop preview without a duplicate file tree at %spx", (width) => {
		vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width, height: 700 } as DOMRect);
		setActiveTestFile({
			name: "report.txt", path: "report.txt", kind: "text", mimeType: "text/plain",
			size: 100, updatedAt: "2026-10-24T00:00:00.000Z", content: "Preview remains visible",
		});
		const { container } = render(<Browser variant="preview" />);
		expect(screen.getByText("Preview remains visible")).toBeTruthy();
		expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
		expect(container.querySelector(".inno-workspace-tree-pane")).toBeNull();
		expect(screen.queryByRole("tree")).toBeNull();
		expect(screen.queryByRole("button", { name: "workspace.filters.all" })).toBeNull();
		expect(screen.queryByRole("button", { name: /sidebar/i })).toBeNull();
	});

	it.each(["light", "dark"])("opens the owner workspace file before the Edit action in %s", async (theme) => {
		document.documentElement.dataset.theme = theme;
		const openWorkspaceFile = vi.fn(async () => true);
		vi.stubGlobal("innoDesktop", { openWorkspaceFile });
		const file = { name: "report.txt", path: "docs/report.txt", kind: "text" as const, mimeType: "text/plain", size: 1, updatedAt: "now", content: "Preview" };
		const tab = { path: file.path, name: file.name, workspaceId: "owner", file, isLoading: false, isEditing: false, editBuffer: "", isSaving: false, error: "", requestId: 0 };
		useWorkspaceStore.setState({
			activeWorkspaceId: "other",
			previewTabs: [tab],
			// Use the store's canonical tab key, including its workspace delimiter.
			activePreviewPath: previewTabKey(tab),
		});
		render(<Browser variant="preview" />);
		const open = screen.getByRole("button", { name: "使用其他应用打开" });
		expect(open.compareDocumentPosition(screen.getByRole("button", { name: "Edit" })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		fireEvent.keyDown(open, { key: "Enter" });
		fireEvent.click(await screen.findByRole("menuitem", { name: "系统默认应用" }));
		await waitFor(() => expect(openWorkspaceFile).toHaveBeenCalledExactlyOnceWith("docs/report.txt", "owner", "system-default"));
		await waitFor(() => expect((open as HTMLButtonElement).disabled).toBe(false));
		useWorkspaceStore.setState({ previewTabs: [], activePreviewPath: null });
	});
	it.each(["doc", "docx", "xlsx", "pptx"] as const)("offers external opening for %s previews while preserving current editing", (format) => {
		vi.stubGlobal("innoDesktop", { openWorkspaceFile: vi.fn(async () => true) });
		setActiveTestFile({ name: `report.${format}`, path: `report.${format}`, kind: "office", format, mimeType: "application/octet-stream", size: 1, updatedAt: "now", url: "/file" });
		render(<Browser variant="preview" />);
		expect(screen.getByRole("button", { name: "使用其他应用打开" })).toBeTruthy();
		expect(!!screen.queryByRole("button", { name: "Edit" })).toBe(format !== "doc");
	});
	it("shows opening failures without replacing the preview", async () => {
		vi.stubGlobal("innoDesktop", { openWorkspaceFile: vi.fn(async () => false) });
		setActiveTestFile({ name: "a.txt", path: "a.txt", kind: "text", mimeType: "text/plain", size: 1, updatedAt: "now", content: "Still visible" });
		render(<Browser variant="preview" />);
		fireEvent.keyDown(screen.getByRole("button", { name: "使用其他应用打开" }), { key: "Enter" });
		fireEvent.click(await screen.findByRole("menuitem", { name: "系统默认应用" }));
		expect(await screen.findByRole("alert")).toBeTruthy();
		expect(screen.getByText("Still visible")).toBeTruthy();
	});
	it("downloads identical paths from the owning browser preview tab", async () => {
		vi.stubGlobal("innoDesktop", undefined);
		const downloads: string[] = [];
		vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
			downloads.push(new URL(this.href).searchParams.get("workspaceId")!);
		});
		const file = { name: "report.docx", path: "docs/report.docx", kind: "office" as const, format: "docx" as const, mimeType: "application/octet-stream", size: 1, updatedAt: "now", url: "/file" };
		const tabs = ["owner-a", "owner-b"].map((workspaceId) => ({
			name: file.name, path: file.path, workspaceId, file, isLoading: false, isEditing: false, editBuffer: "", isSaving: false, error: "", requestId: 0,
		}));
		useWorkspaceStore.setState({
			activeWorkspaceId: "other",
			previewTabs: tabs,
			activePreviewPath: previewTabKey(tabs[0]),
		});
		render(<Browser variant="preview" />);
		for (const tab of tabs) {
			act(() => useWorkspaceStore.getState().activatePreview(previewTabKey(tab)));
			const trigger = screen.getByRole("button", { name: "打开方式" });
			fireEvent.keyDown(trigger, { key: "Enter" });
			expect(await screen.findByRole("menuitem", { name: "在文件预览中打开（默认）" })).toBeTruthy();
			expect(screen.queryByRole("menuitem", { name: "系统默认应用" })).toBeNull();
			fireEvent.click(screen.getByRole("menuitem", { name: "下载副本" }));
		}
		expect(downloads).toEqual(["owner-a", "owner-b"]);
	});

	it("opens a filtered file's keyboard menu and previews it in the displayed workspace", async () => {
		vi.stubGlobal("innoDesktop", undefined);
		useWorkspaceStore.setState({ activeWorkspaceId: "filtered-owner" });
		const onPreviewFile = vi.fn();
		render(<Browser onPreviewFile={onPreviewFile} />);
		fireEvent.click(screen.getByRole("button", { name: "workspace.filters.images" }));
		const row = screen.getByRole("button", { name: /photo.png/ });
		row.focus();
		fireEvent.keyDown(row, { key: "F10", shiftKey: true });
		const menu = await screen.findByRole("menu");
		fireEvent.keyDown(menu, { key: "Escape" });
		expect(document.activeElement).toBe(row);
		fireEvent.keyDown(row, { key: "ContextMenu" });
		expect(screen.queryByRole("menuitem", { name: "Rename" })).toBeNull();
		fireEvent.click(await screen.findByRole("menuitem", { name: "在文件预览中打开" }));
		expect(onPreviewFile).toHaveBeenCalledOnce();
		expect(useWorkspaceStore.getState().selectFile).toHaveBeenCalledExactlyOnceWith("photo.png", undefined, "filtered-owner");
	});


	it("keeps a selected file visible in a compact browser pane and lets the tree reopen", () => {
		vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 350, 700));
		setActiveTestFile({
			name: "report.txt", path: "report.txt", kind: "text", mimeType: "text/plain",
			size: 100, updatedAt: "2026-10-24T00:00:00.000Z", content: "Compact preview",
		});
		const { container } = render(<Browser variant="workspace" />);
		const preview = screen.getByText("Compact preview");
		const tree = container.querySelector(".inno-workspace-tree-pane")!;
		expect(tree.hasAttribute("inert")).toBe(true);
		fireEvent.click(screen.getByRole("button", { name: "展开侧栏" }));
		expect(tree.hasAttribute("inert")).toBe(false);
		fireEvent.click(within(tree as HTMLElement).getByRole("button", { name: "收起侧栏" }));
		expect(tree.hasAttribute("inert")).toBe(true);
		expect(screen.getByText("Compact preview")).toBe(preview);
	});

	it("keeps editing and saving available in the desktop preview", async () => {
		setActiveTestFile({
			name: "report.txt", path: "report.txt", kind: "text", mimeType: "text/plain",
			size: 100, updatedAt: "2026-10-24T00:00:00.000Z", content: "Original content",
		});
		const save = vi.fn(async () => true);
		useWorkspaceStore.setState({ saveFile: save });
		const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
		try {
			render(<><PromptHost /><Browser variant="preview" /></>);
			fireEvent.click(screen.getByRole("button", { name: "Edit" }));
			expect((screen.getByRole("textbox", { name: "File editor" }) as HTMLTextAreaElement).value).toBe("Original content");
			fireEvent.change(screen.getByRole("textbox", { name: "File editor" }), { target: { value: "Edited content" } });
			expect(getActivePreviewTab(useWorkspaceStore.getState())?.editBuffer).toBe("Edited content");
			fireEvent.click(screen.getByRole("button", { name: "Save" }));
			expect(save).toHaveBeenCalledOnce();
			fireEvent.click(screen.getByRole("button", { name: "返回预览" }));
			const dialog = await screen.findByRole("alertdialog");
			expect(confirmSpy).not.toHaveBeenCalled();
			const buttons = dialog.querySelectorAll("button");
			fireEvent.click(buttons[buttons.length - 1]!);
			await waitFor(() => expect(screen.getByText("Original content")).toBeTruthy());
		} finally {
			confirmSpy.mockRestore();
		}
	});

	it("keeps generated content visible without a file tree or its toggle", () => {
		useWorkspaceStore.setState({
			streamingPreview: {
				id: "generated-preview", title: "Generated result", language: "text", content: "Generating result content",
				status: "streaming", source: "assistant", createdAt: 1, updatedAt: 1,
			},
		});
		const { container } = render(<Browser variant="preview" />);
		expect(screen.getByText("Generated result")).toBeTruthy();
		expect(screen.getByText("Generating result content")).toBeTruthy();
		expect(container.querySelector(".inno-workspace-tree-pane")).toBeNull();
		expect(screen.queryByRole("button", { name: /侧栏|sidebar/i })).toBeNull();
	});

	it("searches nested files, combines type filters, and opens files through the shared store", () => {
		const onPreviewFile = vi.fn();
		const { container } = render(<Browser onPreviewFile={onPreviewFile} />);
		const initialTreeContainer = container.querySelector<HTMLElement>(".inno-scroll-bottom-fade")!;
		expect(initialTreeContainer).toBeTruthy();
		// Regression: the overflow-hidden wrapper must not reserve a phantom
		// scrollbar gutter; react-arborist's inner list owns `.sidebar-scroll`.
		expect(initialTreeContainer.classList.contains("workspace-scroll")).toBe(false);
		expect(initialTreeContainer.classList.contains("mx-1.5")).toBe(false);
		expect(container.querySelector('[role="tree"] > div.sidebar-scroll')).toBeTruthy();
		const firstTreeRow = container.querySelector<HTMLElement>('[role="treeitem"]')!;
		expect(firstTreeRow.classList.contains("pl-1.5")).toBe(true);
		expect(firstTreeRow.classList.contains("pr-1")).toBe(true);
		const privateSkillsWrap = container.querySelector('section[aria-label="私有技能"]')?.parentElement;
		expect(privateSkillsWrap?.classList.contains("inno-stable-scroll")).toBe(false);

		fireEvent.change(screen.getByRole("textbox", { name: "files.searchFiles" }), { target: { value: "report" } });
		const flatList = container.querySelector<HTMLElement>(".sidebar-scroll.overflow-y-auto.inno-scroll-bottom-fade");
		expect(flatList).toBeTruthy();
		expect(flatList?.classList.contains("mx-1")).toBe(false);
		expect(container.querySelectorAll("[data-ws-path]")).toHaveLength(2);
		fireEvent.click(container.querySelector('[data-ws-path="docs/report.pdf"]')!);
		expect(onPreviewFile).toHaveBeenCalledWith(480);
		expect(useWorkspaceStore.getState().selectFile).toHaveBeenCalledWith("docs/report.pdf", undefined, null);
		fireEvent.click(screen.getByRole("button", { name: "workspace.filters.images" }));
		expect(screen.getByText("files.noResults")).toBeTruthy();
		fireEvent.change(screen.getByRole("textbox", { name: "files.searchFiles" }), { target: { value: "" } });
		expect(container.querySelectorAll("[data-ws-path]")).toHaveLength(1);
		expect(container.querySelector('[data-ws-path="photo.png"]')).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "workspace.filters.all" }));
		const treeContainer = container.querySelector(".inno-scroll-bottom-fade");
		expect(observed).toContain(treeContainer);
	});

	it("keeps workspace-scroll on the real inner arborist list in split workspace mode", () => {
		const { container } = render(<Browser variant="workspace" />);
		const tree = container.querySelector<HTMLElement>('[role="tree"]');
		expect(tree?.parentElement?.classList.contains("workspace-scroll")).toBe(false);
		expect(container.querySelector('[role="tree"] > div.workspace-scroll')).toBeTruthy();
	});

	it("keeps the sidebar as a file list even when there is room for a full content pane", () => {
		vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ width: 900, height: 700 } as DOMRect);
		const { container } = render(<Browser />);
		expect(container.querySelector(".inno-workspace-preview-pane")).toBeNull();
		expect(container.querySelector(".inno-workspace-selection-card")).toBeNull();
		expect(useWorkspaceStore.getState().loadTree).not.toHaveBeenCalled();
	});

	it.each(["light", "dark"])("omits the attachment drag hint on file hover in %s", async (theme) => {
		document.documentElement.dataset.theme = theme;
		const { container } = render(<><Browser /><Browser variant="workspace" /></>);
		for (const row of container.querySelectorAll('[data-ws-path="report.md"]')) {
			fireEvent.pointerMove(row, { pointerType: "mouse" });
			await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
			expect(screen.queryByRole("tooltip")).toBeNull();
			expect(row.getAttribute("title")).toBeNull();
			fireEvent.pointerLeave(row);
		}
	});

	it.each(["sidebar", "workspace"] as const)("retains file attachment dragging in the %s browser", (variant) => {
		const { container } = render(<Browser variant={variant} />);
		const row = container.querySelector<HTMLDivElement>('[data-ws-path="report.md"]')!;
		const transfer = { setData: vi.fn(), setDragImage: vi.fn(), effectAllowed: "" };
		const dispatch = vi.spyOn(window, "dispatchEvent");
		const item = { name: "report.md", path: "report.md", source: "workspace" };

		expect(row.draggable).toBe(true);
		fireEvent.dragStart(row, { dataTransfer: transfer });
		expect(transfer.setData).toHaveBeenCalledWith("application/x-inno-file", JSON.stringify(item));
		expect(transfer.setData).toHaveBeenCalledWith("text/plain", "ws:report.md");
		expect(transfer.effectAllowed).toBe("copy");
		expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "inno-smart-dragstart", detail: { items: [item] } }));
		fireEvent.dragEnd(row);
		expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "inno-smart-dragend" }));
	});

	it("opens only one context menu when sidebar and right-panel browsers coexist and portals the anchor to body", () => {
		const { container } = render(
			<>
				<div className="inno-desktop-sidebar-panel">
					<Browser />
				</div>
				<Browser variant="workspace" />
			</>,
		);
		const row = container.querySelector('[data-ws-path="report.md"]')!;
		fireEvent.contextMenu(row, { clientX: 124, clientY: 186 });
		expect(screen.getAllByRole("menu")).toHaveLength(1);
		expect(screen.getAllByRole("menuitem", { name: "Rename" })).toHaveLength(1);
		// Regression: .inno-desktop-sidebar-panel uses `contain: layout`, so an
		// in-place fixed anchor was offset by the sidebar's viewport origin.
		expect(container.querySelector(".inno-context-menu-anchor")).toBeNull();
		const anchor = document.body.querySelector<HTMLElement>(":scope > .inno-context-menu-anchor");
		expect(anchor).toBeTruthy();
		expect(anchor?.style.left).toBe("124px");
		expect(anchor?.style.top).toBe("186px");
		const menu = screen.getByRole("menu");
		expect(menu.querySelectorAll(".inno-ui-menu-item-icon").length).toBeGreaterThanOrEqual(4);
		expect(menu.querySelector(".inno-ui-menu-separator")).toBeTruthy();
	});

	it("places sidebar actions in the title row, uses 6 lightweight filter pills, and keeps file rows aligned in multi-select", () => {
		const { container } = render(<Browser />);
		const header = container.querySelector<HTMLElement>(".inno-sidebar-header")!;
		const sectionHead = container.querySelector<HTMLElement>(".inno-sidebar-files-section-head")!;
		expect(within(header).getByRole("button", { name: "上传文件" }).className).toContain("rounded-full");
		expect(within(header).getByRole("button", { name: "Refresh" }).className).toContain("rounded-full");
		expect(within(header).getByRole("button", { name: "新建或上传" }).className).toContain("rounded-full");
		expect(within(header).getByRole("button", { name: "更多文件操作" }).className).toContain("rounded-full");
		expect(within(header).queryByRole("button", { name: "收起侧栏" })).toBeNull();
		expect(within(sectionHead).getByRole("button", { name: "Select multiple files" }).className).toContain("rounded-full");
		expect(within(sectionHead).getByRole("button", { name: "排序" }).className).toContain("rounded-full");

		const allFilter = screen.getByRole("button", { name: "workspace.filters.all" });
		const pptFilter = screen.getByRole("button", { name: "workspace.filters.ppt" });
		const codeFilter = screen.getByRole("button", { name: "workspace.filters.code" });
		const imagesFilter = screen.getByRole("button", { name: "workspace.filters.images" });
		expect(allFilter.getAttribute("aria-pressed")).toBe("true");
		expect(allFilter.className).toContain("bg-inno-accent-soft");
		expect(allFilter.className).toContain("text-inno-accent");
		expect(allFilter.classList.contains("inno-primary-button")).toBe(false);
		expect(allFilter.classList.contains("inno-secondary-button")).toBe(false);
		expect(pptFilter.classList.contains("inno-ghost-button")).toBe(true);
		expect(codeFilter.classList.contains("inno-ghost-button")).toBe(true);
		expect(imagesFilter.classList.contains("inno-ghost-button")).toBe(true);

		const searchInput = screen.getByRole("textbox", { name: "files.searchFiles" }) as HTMLInputElement;
		fireEvent.change(searchInput, { target: { value: "docs" } });
		const folderResult = container.querySelector<HTMLButtonElement>('[data-ws-path="docs"]')!;
		expect(folderResult).toBeTruthy();
		fireEvent.click(folderResult);
		expect(searchInput.value).toBe("");
		fireEvent.change(searchInput, { target: { value: "report" } });
		fireEvent.click(screen.getByRole("button", { name: "清空" }));
		expect(searchInput.value).toBe("");

		const fileRowBefore = container.querySelector<HTMLElement>('[data-ws-path="report.md"]')!;
		const dirRowBefore = container.querySelector<HTMLElement>('[data-ws-path="docs"]')!;
		expect(fileRowBefore.querySelectorAll(".inno-sidebar-file-leading")).toHaveLength(1);
		expect(dirRowBefore.querySelectorAll(".inno-sidebar-file-leading")).toHaveLength(1);
		// Gradient file icon renders in tree rows at >= 24px.
		const fileIcon = fileRowBefore.querySelector<HTMLImageElement>("img.inno-file-type-icon");
		expect(fileIcon?.getAttribute("height")).toBe("26");
		expect(fileIcon?.getAttribute("src")).toBe("/tab-icons/md.svg");

		fireEvent.click(within(sectionHead).getByRole("button", { name: "Select multiple files" }));
		const fileRowAfter = container.querySelector<HTMLElement>('[data-ws-path="report.md"]')!;
		const dirRowAfter = container.querySelector<HTMLElement>('[data-ws-path="docs"]')!;
		// Regression: entering multi-select must reuse the single leading slot
		// instead of stacking a checkbox in front of an invisible chevron spacer.
		expect(fileRowAfter.querySelectorAll(".inno-sidebar-file-leading")).toHaveLength(1);
		expect(fileRowAfter.querySelector(".inno-sidebar-file-chevron")).toBeNull();
		expect(dirRowAfter.querySelector(".inno-sidebar-file-leading .inno-sidebar-file-chevron")).toBeTruthy();

		const checkbox = within(fileRowAfter).getByRole("checkbox", { name: "report.md" });
		expect(checkbox.getAttribute("aria-checked")).toBe("false");
		const footer = container.querySelector<HTMLElement>(".inno-sidebar-files-footer")!;
		expect(within(footer).getByRole("button", { name: "Select all" })).toBeTruthy();
		expect(within(footer).getByRole("button", { name: "完成" })).toBeTruthy();
		expect(within(footer).queryByRole("button", { name: "Delete" })).toBeNull();

		fireEvent.click(fileRowAfter);
		expect(checkbox.getAttribute("aria-checked")).toBe("true");
		expect(footer.querySelector(".inno-ui-checkbox")?.getAttribute("aria-checked")).toBe("mixed");
		const deleteBtn = within(footer).getByRole("button", { name: "Delete" });
		expect(deleteBtn.classList.contains("inno-danger-button")).toBe(true);
		expect(within(footer).getByRole("button", { name: "files.addToChatShort" })).toBeTruthy();

		fireEvent.click(within(footer).getByRole("button", { name: "Select all" }));
		expect(footer.querySelector(".inno-ui-checkbox")?.getAttribute("aria-checked")).toBe("true");
		fireEvent.click(within(footer).getByRole("button", { name: "Deselect all" }));
		expect(within(footer).queryByRole("button", { name: "Delete" })).toBeNull();

		fireEvent.keyDown(fileRowAfter, { key: "Escape" });
		expect(within(fileRowAfter).queryByRole("checkbox")).toBeNull();
		expect(within(footer).getByText("files.fileAndFolderCount")).toBeTruthy();
	});


	it("stops a multi-file move before touching a same-named file in another workspace", async () => {
		const move = vi.fn(async () => { useWorkspaceStore.setState({ activeWorkspaceId: "b" }); });
		useWorkspaceStore.setState({ activeWorkspaceId: "a", moveItem: move });
		await runWorkspaceBatch("a", ["file.md", "same.md"], (path) => useWorkspaceStore.getState().moveItem(path, "target"));
		expect(move).toHaveBeenCalledExactlyOnceWith("file.md", "target");
	});

	it("stops the remaining deletes when navigation changes workspace during a batch", async () => {
		const first = Promise.withResolvers<void>();
		const deleteItem = vi.fn(async () => first.promise);
		useWorkspaceStore.setState({ deleteItem, activeWorkspaceId: "a" });
		const { container } = render(<Browser />);
		fireEvent.click(screen.getByRole("button", { name: "Select multiple files" }));
		for (const path of ["report.md", "photo.png"]) fireEvent.click(container.querySelector('[data-ws-path="' + path + '"]')!);
		fireEvent.click(screen.getByRole("button", { name: "Delete" }));
		const dialog = await screen.findByRole("dialog", { name: "Delete?" });
		fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
		expect(deleteItem).toHaveBeenCalledOnce();
		await act(async () => {
			useWorkspaceStore.setState({ activeWorkspaceId: "b" });
			first.resolve();
		});
		expect(deleteItem).toHaveBeenCalledOnce();
		expect(screen.queryByRole("dialog", { name: "Delete?" })).toBeNull();
	});

	it("confirms file deletion through a dialog portaled to the body top layer", async () => {
		// Regression: the old in-place fixed overlay was clipped by the desktop
		// sidebar panel's clip-path, leaving the mask visible and the dialog
		// cropped away. The confirm must be a body-portaled dialog instead.
		const deleteItem = vi.fn(async () => undefined);
		useWorkspaceStore.setState({ deleteItem });
		const { container } = render(<Browser />);
		fireEvent.contextMenu(container.querySelector('[data-ws-path="report.md"]')!, { clientX: 100, clientY: 120 });
		fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
		const dialog = await screen.findByRole("dialog", { name: "Delete?" });
		expect(container.contains(dialog)).toBe(false);
		expect(dialog.closest(".inno-dialog-overlay")?.parentElement).toBe(document.body);
		expect(within(dialog).getByText("report.md")).toBeTruthy();
		fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
		await waitFor(() => expect(deleteItem).toHaveBeenCalledExactlyOnceWith("report.md"));
		await waitFor(() => expect(screen.queryByRole("dialog", { name: "Delete?" })).toBeNull());
	});

	it("cancels file deletion without touching the store", async () => {
		const deleteItem = vi.fn(async () => undefined);
		useWorkspaceStore.setState({ deleteItem });
		const { container } = render(<Browser />);
		fireEvent.contextMenu(container.querySelector('[data-ws-path="photo.png"]')!, { clientX: 80, clientY: 90 });
		fireEvent.click(await screen.findByRole("menuitem", { name: "Delete" }));
		const dialog = await screen.findByRole("dialog", { name: "Delete?" });
		fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
		await waitFor(() => expect(screen.queryByRole("dialog", { name: "Delete?" })).toBeNull());
		expect(deleteItem).not.toHaveBeenCalled();
	});

	it("overrides react-arborist min-width:max-content so long filenames truncate instead of triggering horizontal scroll", async () => {
		const css = await readFile("apps/inno-agent/web/src/styles/workspace.css", "utf8");
		expect(css).toMatch(/\.inno-workspace-tree-pane \[role="treeitem"\]\s*\{[^}]*min-width:\s*0\s*!important;/);
		expect(css).toMatch(/\.inno-workspace-tree-pane \[role="tree"\] > div\s*\{[^}]*overflow-x:\s*hidden\s*!important;/);
	});

	it("renders the arborist tree with width 100% so sidebar dragging updates filename truncation live", () => {
		const { container } = render(<Browser />);
		const tree = container.querySelector<HTMLElement>('[role="tree"]');
		expect(tree?.style.width).toBe("100%");
		const list = tree?.firstElementChild as HTMLElement | null;
		expect(list?.style.width).toBe("100%");
	});

	it("filters __REACT_ARBORIST_INTERNAL_ROOT__ when building arborist tree nodes", () => {
		const nodes = toArboristNodes([
			{ name: ARBORIST_INTERNAL_ROOT_ID, path: ARBORIST_INTERNAL_ROOT_ID, type: "directory", children: [{ name: "a.txt", path: `${ARBORIST_INTERNAL_ROOT_ID}/a.txt`, type: "file" }] },
			{ name: "docs", path: "docs", type: "directory", children: [{ name: ARBORIST_INTERNAL_ROOT_ID, path: `docs/${ARBORIST_INTERNAL_ROOT_ID}`, type: "directory", children: [] }, { name: "readme.md", path: "docs/readme.md", type: "file" }] },
		]);
		expect(nodes).toHaveLength(1);
		expect(nodes[0]?.name).toBe("docs");
		expect(nodes[0]?.children?.map((child) => child.name)).toEqual(["readme.md"]);
	});

	it("recovers to the temporary workspace when activeWorkspaceId is missing from the loaded registry", async () => {
		const setActiveWorkspace = vi.fn(async () => undefined);
		useWorkspaceStore.setState({ activeWorkspaceId: "workspace-a58920be", setActiveWorkspace });
		useWorkspacesStore.setState({
			hasLoaded: true,
			workspaces: [
				{
					id: "tmp",
					name: "临时工作区",
					relPath: ".tmp",
					createdAt: "2026-11-28T00:00:00Z",
					updatedAt: "2026-11-28T00:00:00Z",
					isTemp: true,
				},
			],
		});

		render(<Browser />);

		await waitFor(() => expect(setActiveWorkspace).toHaveBeenCalledWith("tmp"));
	});
});
