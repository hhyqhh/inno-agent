import { useCallback, useState } from "react";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithTooltipProvider as render } from "./test-utils.js";
import { subscribeLiveLayoutResizeEnd } from "./hooks.js";
import { IconButton } from "./ui/index.js";
import { useTerminalStore } from "../stores/terminal-store.js";
import { useSessionsStore } from "../stores/sessions-store.js";
import { isStartTabKey, useWorkspaceStore } from "../stores/workspace-store.js";
import { ensureWorkspaceOpenSurface } from "../stores/workspace-surface.js";
import { useAppStore, WORKSPACE_WIDTH_STORAGE_KEY, type WorkspaceMode } from "../stores/app-store.js";
import { useSettingsStore } from "../stores/settings-store.js";
import { DESKTOP_SPLIT_BORDER_WIDTH, getEffectiveWorkspaceWidth, getSidebarLayoutWidth, getMaximumWorkspaceWidth } from "../stores/app-layout.js";
import { DesktopWindowChrome } from "./DesktopWindowChrome.js";
import { WorkspacePanel } from "./WorkspacePanel.js";
import { WorkspacePreviewTabs } from "./WorkspacePreviewTabs.js";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const previewRenders = vi.hoisted(() => vi.fn());
const throwInBrowser = vi.hoisted(() => ({ current: false }));
vi.mock("./BtwPanel.js", () => ({
	BtwDockedPanel: () => <div data-testid="btw-docked">btw</div>,
}));
vi.mock("./WorkspaceBrowser.js", () => ({
	WorkspaceBrowser: ({ variant }: { variant: string }) => {
		previewRenders();
		if (throwInBrowser.current) throw new Error("Simulated preview crash");
		return <article aria-label="File preview" data-variant={variant}>Preview content</article>;
	},
}));

function Layout({ desktop = true, workbench = desktop, terminal = false, notebook = false, onHeaderHostChange }: {
	desktop?: boolean;
	workbench?: boolean;
	terminal?: boolean;
	notebook?: boolean;
	onHeaderHostChange?: (host: HTMLDivElement | null) => void;
}) {
	const [mode, setMode] = useState<WorkspaceMode>("collapsed");
	const terminalOpen = useTerminalStore((s) => s.drawerOpen);
	return (
		<>
			<DesktopWindowChrome
				showWorkspaceControl={!notebook}
				showSidebarControl={workbench}
				showNewChatControl={false}
				showChatHeader={workbench && !notebook}
				showPageDragHeader={notebook}
				pageTitle={notebook ? "Notebook" : undefined}
				onHeaderHostChange={onHeaderHostChange}
				workbenchLayout={workbench}
				sidebarCollapsed={false}
				newChatLabel="New chat"
				sidebarExpandLabel="Expand sidebar"
				sidebarCollapseLabel="Collapse sidebar"
				workspaceCollapsed={mode === "collapsed"}
				workspaceOpenLabel="workspace.openWorkspace"
				workspaceCollapseLabel="workspace.collapseWorkspace"
				backLabel="Back"
				forwardLabel="Forward"
				canNavigateBack={false}
				canNavigateForward={false}
				onToggleSidebar={vi.fn()}
				onNewChat={vi.fn()}
				onNavigateBack={vi.fn()}
				onNavigateForward={vi.fn()}
				onToggleWorkspace={() => setMode((current) => {
					if (current === "collapsed") {
						if (workbench) ensureWorkspaceOpenSurface();
						return "half";
					}
					return "collapsed";
				})}
				workspaceMode={mode}
				workspaceFullLabel="workspace.full"
				workspaceRestoreLabel="workspace.half"
				onWorkspaceModeChange={setMode}
				workspaceTabs={<WorkspacePreviewTabs />}
				terminalControl={terminal ? (
					<IconButton
						size="xs"
						aria-label={terminalOpen ? "terminal.collapse" : "terminal.expand"}
						aria-pressed={terminalOpen}
						onClick={() => useTerminalStore.getState().setOpen(!terminalOpen)}
					>
						T
					</IconButton>
				) : undefined}
			/>
			<WorkspacePanel
				mode={mode}
				width={520}
				merged={workbench}
				showFileTree={!workbench}
				showTerminalToggle={terminal}
				onModeChange={setMode}
				onWidthChange={vi.fn()}
				onPreviewFile={vi.fn()}
			/>
		</>
	);
}

describe("Workspace header controls", () => {
	beforeEach(() => {
		useWorkspaceStore.setState({ previewTabs: [], activePreviewPath: null, streamingPreview: null });
		vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
		useTerminalStore.getState().setOpen(false);
	});
	afterEach(() => {
		cleanup();
		useTerminalStore.getState().setOpen(false);
		vi.unstubAllGlobals();
	});

	it("keeps the header portal and navigation mounted on the first and subsequent notebook round trips", () => {
		const onHost = vi.fn();
		const { container, rerender } = render(<Layout onHeaderHostChange={onHost} />);
		const header = container.querySelector<HTMLElement>(".inno-window-chrome-chat-header")!;
		const back = screen.getByRole("button", { name: "Back" });
		expect(onHost).toHaveBeenCalledWith(header);
		onHost.mockClear();
		for (let i = 0; i < 2; i++) {
			rerender(<Layout notebook onHeaderHostChange={onHost} />);
			expect(header.hidden).toBe(true);
			expect(header.hasAttribute("inert")).toBe(true);
			expect(screen.getByText("Notebook")).toBeTruthy();
			expect(screen.getByRole("button", { name: "Back" })).toBe(back);
			rerender(<Layout onHeaderHostChange={onHost} />);
			expect(container.querySelector(".inno-window-chrome-chat-header")).toBe(header);
			expect(header.hidden).toBe(false);
			expect(header.hasAttribute("inert")).toBe(false);
			expect(screen.queryByText("Notebook")).toBeNull();
		}
		expect(onHost).not.toHaveBeenCalled();
		rerender(<Layout workbench={false} onHeaderHostChange={onHost} />);
		expect(onHost).toHaveBeenCalled();
		expect(onHost.mock.calls.at(-1)?.[0] ?? null).toBeNull();
	});

	it("uses desktop navigation and the preview toolbar in the Web workbench", async () => {
		const { container } = render(<Layout desktop={false} workbench />);
		const toolbar = container.querySelector(".inno-window-chrome") as HTMLElement;
		expect(within(toolbar).getAllByRole("button").slice(0, 3).map((button) => button.getAttribute("aria-label"))).toEqual([
			"Back", "Forward", "Collapse sidebar",
		]);
		expect(toolbar.querySelector(".inno-window-chrome-chat-header")).not.toBeNull();

		fireEvent.click(screen.getByRole("button", { name: "workspace.openWorkspace" }));
		expect(within(toolbar).getByRole("button", { name: "workspace.full" })).toBeTruthy();
		expect(container.querySelector("#workspace-preview .inno-workspace-panel-header")).toBeNull();
		expect((await screen.findByRole("article", { name: "File preview" })).getAttribute("data-variant")).toBe("preview");
	});

	it.each([true, false])("keeps one workspace toggle in the upper toolbar in desktop=%s", async (desktop) => {
		render(<Layout desktop={desktop} />);
		expect(screen.queryByRole("button", { name: "workspace.collapseWorkspace" })).toBeNull();
		const toggle = screen.getByRole("button", { name: "workspace.openWorkspace" });
		const toolbar = toggle.closest(".inno-window-chrome") as HTMLElement;
		fireEvent.click(toggle);
		const close = screen.getByRole("button", { name: "workspace.collapseWorkspace" });
		if (desktop) expect(isStartTabKey(useWorkspaceStore.getState().activePreviewPath)).toBe(true);
		expect(within(toolbar).getByRole("button", { name: "workspace.collapseWorkspace" })).toBe(toggle);
		expect(close.getAttribute("aria-expanded")).toBe("true");
		expect(close.closest(".inno-workspace-header")).toBeNull();
		expect(screen.queryByRole("button", { name: "workspace.openWorkspace" })).toBeNull();
		expect(screen.queryByRole("button", { name: "terminal.expand" })).toBeNull();
		const preview = await screen.findByRole("article", { name: "File preview" });
		expect(preview.getAttribute("data-variant")).toBe(desktop ? "preview" : "workspace");
		fireEvent.click(close);
		expect(screen.queryByRole("button", { name: "workspace.collapseWorkspace" })).toBeNull();
		expect(screen.getByRole("button", { name: "workspace.openWorkspace" }).getAttribute("aria-expanded")).toBe("false");
		fireEvent.click(screen.getByRole("button", { name: "workspace.openWorkspace" }));
		expect(screen.getByRole("article", { name: "File preview" })).toBe(preview);
	});

	it("restores split view from fullscreen and can close directly from fullscreen", () => {
		render(<Layout />);
		fireEvent.click(screen.getByRole("button", { name: "workspace.openWorkspace" }));
		const tab = screen.getByRole("tab", { name: "workspaceStart.tab" });
		const track = tab.closest(".inno-window-chrome-preview-tabs")!;
		const actions = screen.getByRole("button", { name: "workspace.full" }).closest(".inno-window-chrome-preview-actions")!;
		expect(actions.contains(screen.getByRole("button", { name: "workspace.collapseWorkspace" }))).toBe(true);
		expect(actions.classList).toContain("absolute");
		expect(actions.classList).toContain("right-0");
		expect(actions.classList).toContain("w-max");
		expect(actions.classList).toContain("max-w-full");
		expect(actions.classList).toContain("[-webkit-app-region:no-drag]");
		expect(actions.classList).not.toContain("inset-0");
		expect(actions.classList).toContain("justify-end");
		expect(actions.classList).toContain("pr-4");
		expect(actions.contains(track)).toBe(false);
		const separator = track.querySelector(".inno-window-chrome-preview-divider");
		expect(separator?.parentElement).toBe(track);
		const plate = document.querySelector(".inno-window-chrome-drag-plate")!;
		expect(plate.parentElement).toBe(track.closest(".inno-window-chrome"));
		expect(plate.getAttribute("aria-hidden")).toBe("true");
		expect(screen.getByRole("button", { name: "workspaceStart.open" }).closest(".inno-window-chrome-preview-tabs")).toBe(track);
		fireEvent.click(screen.getByRole("button", { name: "workspace.full" }));
		expect(screen.getByRole("tab", { name: "workspaceStart.tab" })).toBe(tab);
		expect(track.querySelector(".inno-window-chrome-preview-divider")).toBe(separator);
		expect(screen.queryByRole("separator", { name: "workspace.resize" })).toBeNull();
		expect(screen.getByRole("button", { name: "workspace.half" }).getAttribute("aria-pressed")).toBe("true");
		expect(screen.getByRole("button", { name: "workspace.collapseWorkspace" }).closest(".inno-window-chrome")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "workspace.half" }));
		expect(screen.getByRole("button", { name: "workspace.full" }).getAttribute("aria-pressed")).toBe("false");
		expect(screen.getByRole("separator", { name: "workspace.resize" })).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "workspace.full" }));
		fireEvent.click(screen.getByRole("button", { name: "workspace.collapseWorkspace" }));
		expect(screen.getByRole("button", { name: "workspace.openWorkspace" })).toBeTruthy();
		expect(screen.queryByRole("tab")).toBeNull();
		expect(separator?.isConnected).toBe(true);
	});

	it("pins the start page to the settled width during the open slide, then releases it", async () => {
		render(<Layout />);
		fireEvent.click(screen.getByRole("button", { name: "workspace.openWorkspace" }));
		const tabPanel = document.querySelector<HTMLElement>("#workspace-preview .inno-ui-tab-panel")!;
		// The pin lands in the open commit itself: the engine never lays out at
		// width 0 or an intermediate slide width, and it matches the settled
		// inner TabPanel width (workspaceWidth - 1px border-left) with 0px shift.
		const expected = Math.max(0, getEffectiveWorkspaceWidth(useAppStore.getState().workspaceWidth, "half") - DESKTOP_SPLIT_BORDER_WIDTH);
		expect(tabPanel.style.width).toBe(`${expected}px`);
		expect(tabPanel.classList.contains("self-center")).toBe(false);
		expect(tabPanel.style.willChange).toBe("transform");
		expect(tabPanel.classList.contains("hidden")).toBe(false);
		await act(async () => { await new Promise((resolve) => setTimeout(resolve, 320)); });
		expect(tabPanel.style.width).toBe("");
		expect(tabPanel.style.willChange).toBe("");
		expect(tabPanel.classList.contains("hidden")).toBe(false);
	});

	it("prepares an inert desktop preview without creating a tab and reveals the same browser on first open", async () => {
		render(<Layout />);
		const panel = document.querySelector<HTMLElement>("#workspace-preview")!;
		const browser = await screen.findByLabelText("File preview");
		expect(panel.hasAttribute("inert")).toBe(true);
		expect(browser.style.display).toBe("none");
		expect(useWorkspaceStore.getState().previewTabs).toHaveLength(0);
		act(() => useWorkspaceStore.getState().openStartPage());
		expect(panel.contains(browser)).toBe(true);
		fireEvent.click(screen.getByRole("button", { name: "workspace.openWorkspace" }));
		expect(screen.getByRole("article", { name: "File preview" })).toBe(browser);
		expect(panel.hasAttribute("inert")).toBe(false);
		expect(useWorkspaceStore.getState().previewTabs).toHaveLength(1);
	});

	it("keeps the HTML viewport steady while its panel and toolbar slide, including a fast reversal", async () => {
		render(<Layout />);
		fireEvent.click(screen.getByRole("button", { name: "workspace.openWorkspace" }));
		const preview = await screen.findByRole("article", { name: "File preview" });
		const panel = preview.closest("aside")!;
		const frame = preview.appendChild(document.createElement("iframe"));
		frame.dataset.workspaceHtml = "";
		frame.setAttribute("sandbox", "allow-scripts");
		const finish = (el: Element) => fireEvent(el, Object.assign(new Event("transitionend", { bubbles: true }), { propertyName: "width" }));
		finish(panel);
		vi.spyOn(panel.parentElement!, "clientWidth", "get").mockReturnValue(1123);
		vi.spyOn(panel, "clientLeft", "get").mockReturnValue(1);
		for (const mode of ["full", "half", "full"]) {
			fireEvent.click(screen.getByRole("button", { name: `workspace.${mode}` }));
			finish(preview);
			expect(frame.style.width).toBe("1122px");
			expect(preview.closest<HTMLElement>(".inno-ui-tab-panel")?.style.width).toBe("");
		}
		finish(panel);
		expect(frame.style.width).toBe("");
		expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
		expect(panel.querySelector("iframe")).toBe(frame);

		fireEvent.click(screen.getByRole("button", { name: "workspace.half" }));
		expect(frame.style.width).toBe("1122px");
		fireEvent.click(screen.getByRole("button", { name: "workspace.collapseWorkspace" }));
		expect(frame.style.width).toBe("");
	});

	it.each(["hidden", "reduced"])("skips the HTML slide pin for a %s preview", async (reason) => {
		render(<Layout />);
		fireEvent.click(screen.getByRole("button", { name: "workspace.openWorkspace" }));
		const preview = await screen.findByRole("article", { name: "File preview" });
		const panel = preview.closest("aside")!;
		const frame = preview.appendChild(document.createElement("iframe"));
		frame.dataset.workspaceHtml = "";
		vi.spyOn(panel.parentElement!, "clientWidth", "get").mockReturnValue(1123);
		if (reason === "hidden") preview.setAttribute("inert", "");
		const previous = document.documentElement.dataset.reduceMotion;
		try {
			if (reason === "reduced") document.documentElement.dataset.reduceMotion = "on";
			fireEvent.click(screen.getByRole("button", { name: "workspace.full" }));
			expect(frame.style.width).toBe("");
			expect(panel.hasAttribute("data-animate-width")).toBe(false);
		} finally {
			if (previous === undefined) delete document.documentElement.dataset.reduceMotion;
			else document.documentElement.dataset.reduceMotion = previous;
		}
	});

	it.each(["pptx", "word"])("fits the desktop %s editor throughout maximize, restore and reversal", async (kind) => {
		render(<Layout />);
		fireEvent.click(screen.getByRole("button", { name: "workspace.openWorkspace" }));
		const preview = await screen.findByRole("article", { name: "File preview" });
		if (kind === "pptx") preview.setAttribute("data-pptx-viewport", "");
		else preview.classList.add("inno-word-editor");
		const content = preview.closest<HTMLElement>(".inno-ui-tab-panel")!;
		const panel = content.closest("aside")!;
		vi.spyOn(panel, "clientWidth", "get").mockReturnValue(717);
		for (const action of ["full", "half", "full"]) {
			fireEvent.click(screen.getByRole("button", { name: `workspace.${action}` }));
			expect(panel.getAttribute("data-animate-width")).toBe(kind);
			expect(content.style.width).toBe("");
			expect(content.classList.contains("self-center")).toBe(false);
			expect(screen.getByRole("article", { name: "File preview" })).toBe(preview);
		}
		fireEvent(panel, Object.assign(new Event("transitionend", { bubbles: true }), { propertyName: "width" }));
		expect(panel.hasAttribute("data-animate-width")).toBe(false);
	});

	it.each(["inno-ooxml-host", "inno-ooxml-single-stage"])("keeps %s on its original live-width transition", async (kind) => {
		render(<Layout />);
		fireEvent.click(screen.getByRole("button", { name: "workspace.openWorkspace" }));
		const preview = await screen.findByRole("article", { name: "File preview" });
		preview.classList.add("inno-pdf-preview");
		preview.appendChild(document.createElement("div")).className = kind;
		const content = preview.closest<HTMLElement>(".inno-ui-tab-panel")!;
		for (const action of ["full", "half"]) {
			fireEvent.click(screen.getByRole("button", { name: `workspace.${action}` }));
			expect(content.style.width).toBe("");
			expect(content.classList.contains("self-center")).toBe(false);
			expect(content.closest("aside")?.hasAttribute("data-animate-width")).toBe(false);
		}
	});

	it("lets PDF.js scale its existing pages throughout a fullscreen reversal and splitter drag", async () => {
		render(<Layout />);
		fireEvent.click(screen.getByRole("button", { name: "workspace.openWorkspace" }));
		const preview = await screen.findByRole("article", { name: "File preview" });
		preview.classList.add("inno-pdf-preview");
		preview.appendChild(document.createElement("div")).className = "inno-pdf-scroll";
		const content = preview.closest<HTMLElement>(".inno-ui-tab-panel")!;
		const panel = content.closest("aside")!;
		for (const action of ["full", "half"]) {
			fireEvent.click(screen.getByRole("button", { name: `workspace.${action}` }));
			expect(panel.hasAttribute("data-animate-width")).toBe(true);
			expect(content.style.width).toBe("");
			expect(content.style.flex).toBe("");
		}
		resizePointer(screen.getByRole("separator", { name: "workspace.resize" }), "pointerdown", 800);
		expect(content.style.width).toBe("");
		expect(content.style.flex).toBe("");
		resizePointer(window, "pointercancel", 800);
		expect(panel.hasAttribute("data-animate-width")).toBe(false);
	});

	it("settles PDF once at the end of the panel transition, before revealing its text layer", async () => {
		render(<Layout />);
		fireEvent.click(screen.getByRole("button", { name: "workspace.openWorkspace" }));
		const preview = await screen.findByRole("article", { name: "File preview" });
		preview.classList.add("inno-pdf-preview");
		preview.appendChild(document.createElement("div")).className = "inno-pdf-scroll";
		const panel = preview.closest("aside")!;
		const settle = vi.fn(() => panel.hasAttribute("data-animate-width"));
		const unsubscribe = subscribeLiveLayoutResizeEnd(settle);
		try {
			fireEvent.click(screen.getByRole("button", { name: "workspace.full" }));
			const end = new Event("transitionend", { bubbles: true });
			Object.defineProperty(end, "propertyName", { value: "width" });
			fireEvent(preview, end);
			expect(settle).not.toHaveBeenCalled();
			fireEvent(panel, end);
			expect(settle).toHaveBeenCalledTimes(1);
			expect(settle).toHaveReturnedWith(true);
			expect(panel.hasAttribute("data-animate-width")).toBe(false);
		} finally { unsubscribe(); }
	});

	it("releases a PDF resize interrupted by collapse after the workspace reopens", async () => {
		render(<Layout />);
		fireEvent.click(screen.getByRole("button", { name: "workspace.openWorkspace" }));
		const preview = await screen.findByRole("article", { name: "File preview" });
		preview.classList.add("inno-pdf-preview");
		preview.appendChild(document.createElement("div")).className = "inno-pdf-scroll";
		const panel = preview.closest("aside")!;
		const content = preview.closest<HTMLElement>(".inno-ui-tab-panel")!;
		fireEvent.click(screen.getByRole("button", { name: "workspace.full" }));
		fireEvent.click(screen.getByRole("button", { name: "workspace.collapseWorkspace" }));
		expect(parseFloat(content.style.width)).toBeGreaterThan(0);
		const settle = vi.fn();
		const unsubscribe = subscribeLiveLayoutResizeEnd(settle);
		try {
			fireEvent.click(screen.getByRole("button", { name: "workspace.openWorkspace" }));
			const end = new Event("transitionend", { bubbles: true });
			Object.defineProperty(end, "propertyName", { value: "width" });
			fireEvent(panel, end);
			expect(settle).toHaveBeenCalledTimes(1);
			expect(content.style.width).toBe("");
			expect(preview.isConnected).toBe(true);
		} finally { unsubscribe(); }
	});

	it("pins the browser PPT through restore even if the previous width transition ends late", async () => {
		vi.stubGlobal("innerWidth", 1500);
		const { container } = render(<Layout desktop={false} />);
		fireEvent.click(screen.getByRole("button", { name: "workspace.openWorkspace" }));
		const preview = await screen.findByRole("article", { name: "File preview" });
		preview.setAttribute("data-pptx-viewport", "");
		const panel = container.querySelector<HTMLElement>("#workspace-preview")!;
		const content = preview.closest<HTMLElement>(".inno-ui-tab-panel")!;
		const bounds = vi.spyOn(panel, "getBoundingClientRect");
		vi.spyOn(panel.parentElement!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1500, 700));
		const fullWidth = 1500 - getSidebarLayoutWidth(useAppStore.getState().sidebarCollapsed, true, useAppStore.getState().sidebarWidth);
		const finishWidthTransition = (width: number) => {
			bounds.mockReturnValue(new DOMRect(0, 0, width, 700));
			const event = new Event("transitionend", { bubbles: true });
			Object.defineProperty(event, "propertyName", { value: "width" });
			fireEvent(panel, event);
		};

		const tabs = screen.getByRole("tablist", { name: "files.previewTabs" });
		const newTab = screen.getByRole("button", { name: "workspaceStart.open" });
		fireEvent.click(newTab);
		const start = screen.getByRole("tab", { name: "workspaceStart.tab" });
		expect(content.getAttribute("aria-labelledby")).toBe(start.id);

		fireEvent.click(screen.getByRole("button", { name: "workspace.full" }));
		expect(content.style.width).toBe(`${fullWidth}px`);
		fireEvent.click(screen.getByRole("button", { name: "workspace.half" }));
		finishWidthTransition(fullWidth);
		expect(content.style.width).toBe(`${fullWidth}px`);
		finishWidthTransition(520);
		expect(content.style.width).toBe("");
		expect(screen.getByRole("tablist", { name: "files.previewTabs" })).toBe(tabs);
		expect(screen.getByRole("button", { name: "workspaceStart.open" })).toBe(newTab);
		expect(screen.getByRole("article", { name: "File preview" })).toBe(preview);
	});

	it("shows the shared tooltip over the preview fullscreen button", async () => {
		render(<Layout />);
		fireEvent.click(screen.getByRole("button", { name: "workspace.openWorkspace" }));
		const expand = screen.getByRole("button", { name: "workspace.full" });
		fireEvent.pointerMove(expand);
		expect(await screen.findByText("workspace.full")).toBeTruthy();
		// The hint renders through the shared Tooltip; the native title stays
		// empty so the browser tooltip never doubles up with it.
		expect(expand.getAttribute("title")).toBeNull();
	});

	it("keeps the start-page grid at its fixed width through collapse and rapid reopen", async () => {
		render(<Layout />);
		fireEvent.click(screen.getByRole("button", { name: "workspace.openWorkspace" }));
		const preview = await screen.findByRole("article", { name: "File preview" });
		const panel = document.querySelector<HTMLElement>("#workspace-preview .inno-ui-tab-panel")!;
		await act(async () => { await new Promise(resolve => setTimeout(resolve, 320)); });
		vi.spyOn(panel, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 517, 700));
		for (let i = 0; i < 2; i++) {
			fireEvent.click(screen.getByRole("button", { name: "workspace.collapseWorkspace" }));
			expect(panel.classList.contains("hidden")).toBe(false);
			// Closing disables interaction immediately, but CSS keeps the pinned
			// document painted until the panel's width transition finishes.
			expect(panel.parentElement?.dataset.state).toBe("closed");
			expect(panel.parentElement?.getAttribute("aria-hidden")).toBe("true");
			expect(panel.classList.contains("invisible")).toBe(false);
			expect(panel.style.width).toBe("517px");
			// The width must survive beyond the open animation's fallback timer.
			if (i === 0) await act(async () => { await new Promise(resolve => setTimeout(resolve, 320)); });
			expect(panel.style.width).toBe("517px");
			fireEvent.click(screen.getByRole("button", { name: "workspace.openWorkspace" }));
			expect(panel.parentElement?.dataset.state).toBe("open");
			expect(panel.classList.contains("invisible")).toBe(false);
			expect(parseFloat(panel.style.width)).toBeGreaterThan(0);
			expect(screen.getByRole("article", { name: "File preview" })).toBe(preview);
		}
	});

	it("keeps the optional terminal toggle in the same action row and exposes its state", () => {
		render(<Layout terminal />);
		fireEvent.click(screen.getByRole("button", { name: "workspace.openWorkspace" }));
		const terminal = screen.getByRole("button", { name: "terminal.expand" });
		const toolbar = terminal.closest(".inno-window-chrome") as HTMLElement;
		expect(within(toolbar).getByRole("button", { name: "workspace.full" })).toBeTruthy();
		fireEvent.click(terminal);
		expect(useTerminalStore.getState().drawerOpen).toBe(true);
		expect(screen.getByRole("button", { name: "terminal.collapse" }).getAttribute("aria-pressed")).toBe("true");
		fireEvent.click(screen.getByRole("button", { name: "terminal.collapse" }));
		expect(useTerminalStore.getState().drawerOpen).toBe(false);
	});
});

function resizePointer(target: HTMLElement | Window, type: string, clientX: number, pointerId = 1) {
	const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX });
	Object.defineProperty(event, "pointerId", { value: pointerId });
	fireEvent(target, event);
}

// Drag moves are applied once per animation frame; let the pending frame run.
async function flushFrame() {
	await act(async () => {
		await new Promise((resolve) => requestAnimationFrame(resolve));
	});
}

describe("Workspace drag to fullscreen", () => {
	beforeEach(() => {
		const sidebarCollapsed = useAppStore.getState().sidebarCollapsed;
		useAppStore.setState({ sidebarCollapsed: true });
		vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
		vi.stubGlobal("innerWidth", 1400);
		vi.stubGlobal("innoDesktop", undefined);
		return () => { useAppStore.setState({ sidebarCollapsed }); };
	});
	const originalTheme = document.documentElement.getAttribute("data-theme");
	afterEach(() => {
		cleanup(); vi.unstubAllGlobals();
		if (originalTheme === null) document.documentElement.removeAttribute("data-theme");
		else document.documentElement.setAttribute("data-theme", originalTheme);
	});

	function startDrag(theme = "light", mode: WorkspaceMode = "half", renderedWidth = 520) {
		document.documentElement.setAttribute("data-theme", theme);
		const onModeChange = vi.fn();
		const onWidthChange = vi.fn();
		const view = render(<div className="app-layout"><WorkspacePanel mode={mode} width={520}
			onModeChange={onModeChange} onWidthChange={onWidthChange} onPreviewFile={vi.fn()} /></div>);
		const handle = screen.getByRole("separator", { name: "workspace.resize" });
		const panel = handle.closest("aside")!;
		vi.spyOn(panel, "getBoundingClientRect").mockReturnValue(new DOMRect(800, 48, renderedWidth, 700));
		const max = Number(handle.getAttribute("aria-valuemax"));
		resizePointer(handle, "pointerdown", 800);
		return { layout: view.container.firstElementChild as HTMLElement, panel, onModeChange, onWidthChange, edge: 800 - (max - 520), max };
	}

	it.each(["light", "dark"])("arms at 24px beyond the limit and enters fullscreen on release without overwriting saved width (%s)", async (theme) => {
		const { edge, onModeChange, onWidthChange } = startDrag(theme);
		resizePointer(window, "pointermove", edge - 23);
		await flushFrame();
		expect(screen.queryByText("workspace.releaseToFullscreen")).toBeNull();
		resizePointer(window, "pointermove", edge - 24);
		await flushFrame();
		expect(screen.getByText("workspace.releaseToFullscreen").textContent).toBe("workspace.releaseToFullscreen");
		expect(screen.getAllByRole("tooltip")).toHaveLength(1);
		expect(onModeChange).not.toHaveBeenCalled();
		expect(onWidthChange).not.toHaveBeenCalled();
		resizePointer(window, "pointerup", edge - 24);
		expect(onWidthChange).not.toHaveBeenCalled();
		expect(onModeChange).toHaveBeenCalledExactlyOnceWith("full");
		expect(screen.queryByText("workspace.releaseToFullscreen")).toBeNull();
		expect(document.body.classList.contains("workspace-resizing")).toBe(false);
	});

	it("shows live percentages in the top tooltip and clips the drag edge below the toolbar", async () => {
		const { layout } = startDrag();
		resizePointer(window, "pointermove", 760);
		await flushFrame();
		const total = 1400 - getSidebarLayoutWidth(useAppStore.getState().sidebarCollapsed, true, useAppStore.getState().sidebarWidth);
		expect(screen.getByRole("tooltip").textContent).toBe(`workspace.resize (${Math.round(560 / total * 100)}%)`);
		const preview = document.querySelector<HTMLElement>(".workspace-resize-preview")!;
		expect(preview.style.top).toBe("48px");
		expect(preview.style.right).toBe("80px");
		expect(preview.style.width).toBe("560px");
		expect(preview.querySelector('[role="tooltip"].workspace-resize-tooltip')).toBeTruthy();
		expect(preview.closest("[data-radix-popper-content-wrapper]")).toBeNull();
		expect(layout.style.getPropertyValue("--inno-workspace-drag-width")).toBe("560px");
		expect(layout.style.getPropertyValue("--inno-workspace-drag-left")).toBe("760px");
		fireEvent.keyDown(window, { key: "Escape" });
		expect(layout.style.getPropertyValue("--inno-workspace-drag-width")).toBe("");
		expect(layout.style.getPropertyValue("--inno-workspace-drag-left")).toBe("");
		expect(screen.queryByRole("tooltip")).toBeNull();
	});

	it("resolves the last pointer position before restoring transitions on a same-frame release", () => {
		const { panel, layout, onWidthChange } = startDrag();
		const edges: string[] = [];
		vi.spyOn(panel, "offsetWidth", "get").mockImplementation(() => {
			if (document.body.classList.contains("workspace-resizing")) {
				edges.push(layout.style.getPropertyValue("--inno-workspace-drag-left"));
			}
			return 570;
		});
		resizePointer(window, "pointermove", 760);
		resizePointer(window, "pointerup", 750);
		expect(edges).toEqual(["750px"]);
		expect(onWidthChange).toHaveBeenCalledExactlyOnceWith(570);
		expect(document.body.classList.contains("workspace-resizing")).toBe(false);
	});

	it("updates live geometry without committing width until release", async () => {
		const { layout, panel, onWidthChange } = startDrag();
		const preview = document.querySelector<HTMLElement>(".workspace-resize-preview")!;
		resizePointer(window, "pointermove", 760);
		await flushFrame();
		expect(layout.style.getPropertyValue("--inno-workspace-drag-left")).toBe("760px");
		expect(preview.style.width).toBe("560px");
		expect(panel.style.getPropertyValue("--inno-workspace-live-width")).toBe("560px");
		expect(layout.style.getPropertyValue("--inno-workspace-live-width")).toBe("");
		expect(screen.getByRole("separator", { name: "workspace.resize" }).getAttribute("aria-valuenow")).toBe("560");
		expect(onWidthChange).not.toHaveBeenCalled();
		// Release can arrive before the last animation frame. Commit its actual
		// pointer position, then remove the CSS override without a width snap.
		resizePointer(window, "pointermove", 780);
		resizePointer(window, "pointerup", 790);
		expect(onWidthChange).toHaveBeenCalledExactlyOnceWith(530);
		expect(panel.style.getPropertyValue("--inno-workspace-live-width")).toBe("");
	});

	it("keeps hover and drag hints on the same side aligned with the content top", async () => {
		render(<WorkspacePanel mode="half" width={520}
			onModeChange={vi.fn()} onWidthChange={vi.fn()} onPreviewFile={vi.fn()} />);
		const handle = screen.getByRole("separator", { name: "workspace.resize" });
		fireEvent.pointerMove(handle, { pointerType: "mouse" });
		const hoverHint = await screen.findByRole("tooltip");
		expect(hoverHint.getAttribute("data-side")).toBe("right");
		expect(hoverHint.getAttribute("data-align")).toBe("start");
		resizePointer(handle, "pointerdown", 800);
		const dragHint = screen.getByRole("tooltip");
		expect(dragHint.getAttribute("data-side")).toBe("right");
		expect(dragHint.getAttribute("data-align")).toBe("start");
	});

	it.each(["light", "dark"])("keeps the line style and measured toolbar edge consistent through the whole gesture (%s)", async (theme) => {
		const { layout, edge } = startDrag(theme, "half", 517);
		const preview = document.querySelector<HTMLElement>(".workspace-resize-preview")!;
		// A 3px shell inset must not move the line when the pointer first presses.
		expect(preview.style.width).toBe("517px");
		expect(layout.style.getPropertyValue("--inno-workspace-drag-left")).toBe("800px");
		for (const clientX of [760, edge, edge - 24, edge + 8]) {
			resizePointer(window, "pointermove", clientX);
			await flushFrame();
			expect(preview.className).toBe("workspace-resize-preview");
			const previewX = 1400 - Number.parseFloat(preview.style.right) - Number.parseFloat(preview.style.width);
			expect(Number.parseFloat(layout.style.getPropertyValue("--inno-workspace-drag-left"))).toBe(previewX);
			expect(preview.style.top).toBe("48px");
			expect(preview.style.bottom).toBe(`${window.innerHeight - 748}px`);
			expect(screen.getByRole("tooltip").classList.contains("workspace-resize-tooltip")).toBe(true);
		}
		fireEvent.keyDown(window, { key: "Escape" });
		expect(layout.style.getPropertyValue("--inno-workspace-drag-left")).toBe("");
	});

	it("withdraws the pending fullscreen when the pointer returns before release", async () => {
		const { edge, onModeChange } = startDrag();
		resizePointer(window, "pointermove", edge - 30);
		await flushFrame();
		expect(screen.getByText("workspace.releaseToFullscreen")).toBeTruthy();
		resizePointer(window, "pointermove", edge);
		await flushFrame();
		expect(screen.queryByText("workspace.releaseToFullscreen")).toBeNull();
		resizePointer(window, "pointerup", edge);
		expect(onModeChange).not.toHaveBeenCalled();
	});

	it.each([
		["half", 320],
		["quarter", 240],
	] as const)("previews collapse when dragged 100px past %s minimum width and commits on release without overwriting saved width", async (mode, minWidth) => {
		const { layout, panel, onModeChange, onWidthChange } = startDrag("light", mode);
		const minEdgeX = 800 + (520 - minWidth);
		resizePointer(window, "pointermove", minEdgeX + 99);
		await flushFrame();
		expect(onModeChange).not.toHaveBeenCalled();
		expect(layout.hasAttribute("data-workspace-drag-collapsed")).toBe(false);
		expect(document.body.classList.contains("workspace-resizing")).toBe(true);
		expect(screen.getByRole("separator", { name: "workspace.resize" }).getAttribute("aria-valuenow")).toBe(String(minWidth));

		// Past 100px threshold: visually collapses while keeping the drag alive for regret.
		resizePointer(window, "pointermove", minEdgeX + 100);
		await flushFrame();
		expect(onModeChange).not.toHaveBeenCalled();
		expect(layout.hasAttribute("data-workspace-drag-collapsed")).toBe(true);
		expect(panel.style.getPropertyValue("--inno-workspace-live-width")).toBe("0px");
		expect(document.body.classList.contains("workspace-resizing")).toBe(true);
		const preview = document.querySelector<HTMLElement>(".workspace-resize-preview")!;
		expect(preview.style.opacity).toBe("0");
		expect(preview.style.visibility).toBe("hidden");

		// Releasing while collapsed commits collapse without overwriting saved width.
		resizePointer(window, "pointerup", minEdgeX + 120);
		expect(onModeChange).toHaveBeenCalledExactlyOnceWith("collapsed");
		expect(onWidthChange).not.toHaveBeenCalled();
		expect(document.body.classList.contains("workspace-resizing")).toBe(false);
		expect(layout.hasAttribute("data-workspace-drag-collapsed")).toBe(false);
		expect(panel.style.getPropertyValue("--inno-workspace-live-width")).toBe("");
		expect(layout.style.getPropertyValue("--inno-workspace-drag-left")).toBe("");
	});

	it.each([
		["half", 320],
		["quarter", 240],
	] as const)("lets the user drag a collapsed %s workspace back out before release (with hysteresis) and commit a new width", async (mode, minWidth) => {
		const { layout, panel, onModeChange, onWidthChange } = startDrag("light", mode);
		const minEdgeX = 800 + (520 - minWidth);
		resizePointer(window, "pointermove", minEdgeX + 100);
		await flushFrame();
		expect(layout.hasAttribute("data-workspace-drag-collapsed")).toBe(true);

		// Minor leftward jitter within 20px hysteresis keeps collapse armed.
		resizePointer(window, "pointermove", minEdgeX + 81);
		await flushFrame();
		expect(layout.hasAttribute("data-workspace-drag-collapsed")).toBe(true);

		// Dragging back past hysteresis restores the workspace and preview before release.
		resizePointer(window, "pointermove", minEdgeX + 80);
		await flushFrame();
		expect(layout.hasAttribute("data-workspace-drag-collapsed")).toBe(false);
		expect(panel.style.getPropertyValue("--inno-workspace-live-width")).toBe(`${minWidth}px`);
		const preview = document.querySelector<HTMLElement>(".workspace-resize-preview")!;
		expect(preview.style.opacity).toBe("");
		expect(preview.style.visibility).toBe("");

		// Continuing outward resizes normally and commits on release without collapsing.
		resizePointer(window, "pointermove", 760);
		await flushFrame();
		expect(layout.hasAttribute("data-workspace-drag-restoring")).toBe(false);
		expect(panel.style.getPropertyValue("--inno-workspace-live-width")).toBe("560px");
		resizePointer(window, "pointerup", 760);
		expect(onModeChange).not.toHaveBeenCalled();
		expect(onWidthChange).toHaveBeenCalledExactlyOnceWith(560);
	});

	it("starts restoring after a short pull from the far edge and permits another reversal before release", async () => {
		const { layout, panel, onModeChange, onWidthChange } = startDrag("light", "half");
		const move = async (x: number) => {
			resizePointer(window, "pointermove", x);
			await flushFrame();
		};
		await move(1230);
		await move(1211);
		expect(layout.hasAttribute("data-workspace-drag-collapsed")).toBe(true);
		await move(1210);
		expect(layout.hasAttribute("data-workspace-drag-collapsed")).toBe(false);
		expect(layout.hasAttribute("data-workspace-drag-restoring")).toBe(true);
		await move(1180);
		await move(1200);
		expect(layout.hasAttribute("data-workspace-drag-collapsed")).toBe(true);
		expect(layout.hasAttribute("data-workspace-drag-restoring")).toBe(false);
		await move(800);
		expect(panel.style.getPropertyValue("--inno-workspace-live-width")).toBe("520px");
		expect(layout.hasAttribute("data-workspace-drag-restoring")).toBe(false);
		expect(onWidthChange).not.toHaveBeenCalled();
		resizePointer(window, "pointerup", 800);
		expect(onModeChange).not.toHaveBeenCalled();
		expect(onWidthChange).toHaveBeenCalledExactlyOnceWith(520);
	});

	it.each(["Escape", "pointercancel", "blur"])("cancels an armed workspace collapse on %s without collapsing", async (cancel) => {
		const { layout, panel, onModeChange, onWidthChange } = startDrag();
		const minEdgeX = 800 + (520 - 320);
		resizePointer(window, "pointermove", minEdgeX + 100);
		await flushFrame();
		expect(layout.hasAttribute("data-workspace-drag-collapsed")).toBe(true);
		if (cancel === "Escape") fireEvent.keyDown(window, { key: "Escape" });
		else if (cancel === "blur") fireEvent.blur(window);
		else resizePointer(window, cancel, minEdgeX + 100);
		expect(onModeChange).not.toHaveBeenCalled();
		expect(onWidthChange).not.toHaveBeenCalled();
		expect(layout.hasAttribute("data-workspace-drag-collapsed")).toBe(false);
		expect(panel.style.getPropertyValue("--inno-workspace-live-width")).toBe("");
		expect(document.body.classList.contains("workspace-resizing")).toBe(false);
	});

	it.each([0, 23])("keeps split view when released %spx beyond the maximum", async (overshoot) => {
		const { edge, max, onModeChange, onWidthChange } = startDrag();
		resizePointer(window, "pointermove", edge - overshoot);
		await flushFrame();
		resizePointer(window, "pointerup", edge - overshoot);
		expect(onModeChange).not.toHaveBeenCalled();
		expect(onWidthChange).toHaveBeenLastCalledWith(max);
	});

	it.each(["Escape", "pointercancel", "blur"])("cancels pending fullscreen on %s", async (cancel) => {
		const { edge, onModeChange, onWidthChange } = startDrag();
		resizePointer(window, "pointermove", edge - 30);
		await flushFrame();
		if (cancel === "Escape") fireEvent.keyDown(window, { key: "Escape" });
		else if (cancel === "blur") fireEvent.blur(window);
		else resizePointer(window, cancel, edge - 30);
		resizePointer(window, "pointerup", edge - 30);
		expect(onModeChange).not.toHaveBeenCalled();
		expect(onWidthChange).not.toHaveBeenCalled();
		expect(screen.queryByText("workspace.releaseToFullscreen")).toBeNull();
	});

	it("uses the release position and ignores other pointers in quarter mode", () => {
		const { edge, onModeChange } = startDrag("light", "quarter");
		resizePointer(window, "pointermove", edge - 30, 2);
		resizePointer(window, "pointerup", edge - 30, 2);
		expect(onModeChange).not.toHaveBeenCalled();
		resizePointer(window, "pointerup", edge - 24);
		expect(onModeChange).toHaveBeenCalledExactlyOnceWith("full");
	});

	it("measures the threshold against the desktop's left-side expansion capacity", async () => {
		vi.stubGlobal("innerWidth", 1265);
		vi.stubGlobal("innoDesktop", { getWindowWidthCapacity: vi.fn().mockResolvedValue(100) });
		const { edge, max, onModeChange, onWidthChange, layout } = startDrag();
		await act(async () => { await Promise.resolve(); });
		resizePointer(window, "pointermove", edge - 24);
		await flushFrame();
		expect(screen.queryByText("workspace.releaseToFullscreen")).toBeNull();
		expect(layout.style.getPropertyValue("--inno-workspace-drag-width")).toBe(`${max + 24}px`);
		expect(layout.style.getPropertyValue("--inno-workspace-drag-left")).toBe(`${edge - 24}px`);
		expect(document.querySelector<HTMLElement>(".workspace-resize-preview")!.style.width).toBe(`${max + 24}px`);
		const expandedMax = Math.min(920, max + 100);
		const expandedEdge = 800 - (expandedMax - 520);
		resizePointer(window, "pointermove", expandedEdge - 24);
		await flushFrame();
		expect(screen.getByText("workspace.releaseToFullscreen")).toBeTruthy();
		expect(layout.style.getPropertyValue("--inno-workspace-drag-left")).toBe(`${expandedEdge}px`);
		resizePointer(window, "pointerup", expandedEdge - 24);
		expect(onWidthChange).not.toHaveBeenCalled();
		expect(onModeChange).toHaveBeenCalledExactlyOnceWith("full");
	});

	it("does not offer deferred widths from right-side room that would move the release landing", async () => {
		const capacity = vi.fn(async (side: "left" | "right") => side === "left" ? 0 : 400);
		vi.stubGlobal("innoDesktop", { getWindowWidthCapacity: capacity });
		const { edge, onModeChange } = startDrag();
		await act(async () => { await Promise.resolve(); });
		expect(capacity).toHaveBeenCalledExactlyOnceWith("left");
		resizePointer(window, "pointerup", edge - 24);
		expect(onModeChange).toHaveBeenCalledExactlyOnceWith("full");
	});

	it("skips window expansion capacity and stays within split bounds when narrowWindowPanelMode is direct", async () => {
		const previousSettings = useSettingsStore.getState().settings;
		const previousInnerWidth = window.innerWidth;
		Object.defineProperty(window, "innerWidth", { value: 1100, configurable: true });
		useSettingsStore.setState({ settings: { ui: { narrowWindowPanelMode: "direct" } } as typeof previousSettings });
		try {
			const capacity = vi.fn().mockResolvedValue(200);
			vi.stubGlobal("innoDesktop", { getWindowWidthCapacity: capacity });
			const { edge, layout, onModeChange } = startDrag();
			await act(async () => { await Promise.resolve(); });
			expect(capacity).not.toHaveBeenCalled();
			resizePointer(window, "pointermove", edge - 24);
			await flushFrame();
			expect(layout.hasAttribute("data-workspace-resize-overlay")).toBe(false);
			resizePointer(window, "pointerup", edge - 24);
			expect(onModeChange).toHaveBeenCalledExactlyOnceWith("full");
		} finally {
			useSettingsStore.setState({ settings: previousSettings });
			Object.defineProperty(window, "innerWidth", { value: previousInnerWidth, configurable: true });
		}
	});

	it.each(["light", "dark"])("keeps the toolbar attached to the preview edge across deferred resizing and reversal (%s)", async (theme) => {
		vi.stubGlobal("innerWidth", 1265);
		vi.stubGlobal("innoDesktop", { getWindowWidthCapacity: vi.fn().mockResolvedValue(100) });
		const { edge, layout } = startDrag(theme, "half", 517);
		await act(async () => { await Promise.resolve(); });
		for (const clientX of [780, edge - 24, edge - 48, edge - 24, 780]) {
			resizePointer(window, "pointermove", clientX);
			await flushFrame();
			const preview = document.querySelector<HTMLElement>(".workspace-resize-preview")!;
			const previewX = window.innerWidth - parseFloat(preview.style.right) - parseFloat(preview.style.width);
			expect(Number.parseFloat(layout.style.getPropertyValue("--inno-workspace-drag-left"))).toBe(previewX);
			expect(layout.hasAttribute("data-workspace-resize-overlay")).toBe(clientX < edge);
			// Only deferred previews reveal the plate; ordinary live resizing
			// skips its layout measurements entirely.
			if (clientX < edge) {
				expect(Number.parseFloat(layout.style.getPropertyValue("--inno-drag-plate-left"))).toBe(previewX - 4);
				expect(layout.style.getPropertyValue("--inno-drag-plate-width")).toBe("19px");
			}
		}
		expect(layout.style.getPropertyValue("--inno-workspace-drag-width")).toBe("540px");
		resizePointer(window, "pointermove", edge - 24);
		await flushFrame();
		expect(layout.hasAttribute("data-workspace-resize-overlay")).toBe(true);
		fireEvent.keyDown(window, { key: "Escape" });
		expect(layout.style.getPropertyValue("--inno-workspace-drag-left")).toBe("");
		expect(layout.style.getPropertyValue("--inno-drag-plate-left")).toBe("");
		expect(layout.style.getPropertyValue("--inno-drag-plate-width")).toBe("");
		expect(layout.hasAttribute("data-workspace-resize-overlay")).toBe(false);
	});

	it("backs the real question/terminal widths and stops after the plus before fixed window controls", async () => {
		vi.stubGlobal("innerWidth", 1265);
		vi.stubGlobal("innoDesktop", { getWindowWidthCapacity: vi.fn().mockResolvedValue(100) });
		const { edge, layout } = startDrag();
		await act(async () => { await Promise.resolve(); });
		const question = document.createElement("div");
		question.className = "inno-conversation-header-actions";
		const terminal = document.createElement("div");
		terminal.className = "inno-window-chrome-preview-terminal";
		const track = document.createElement("div");
		track.className = "inno-window-chrome-preview-tabs";
		track.innerHTML = '<div class="inno-workspace-tabs"><button class="inno-workspace-vertical-trigger">list</button><div role="tablist"></div><button class="inno-workspace-tabs-add">+</button></div>';
		layout.append(question, terminal, track);
		vi.spyOn(layout, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 0, 1380, 800));
		vi.spyOn(question, "getBoundingClientRect").mockReturnValue(new DOMRect(430, 9, 90, 30));
		vi.spyOn(terminal, "getBoundingClientRect").mockReturnValue(new DOMRect(530, 10, 28, 28));
		vi.spyOn(track, "getBoundingClientRect").mockReturnValue(new DOMRect(580, 10, 720, 28));
		const verticalTrigger = track.querySelector<HTMLElement>(".inno-workspace-vertical-trigger")!;
		vi.spyOn(verticalTrigger, "getBoundingClientRect").mockReturnValue(new DOMRect(584, 10, 28, 28));
		const plus = track.querySelector<HTMLElement>(".inno-workspace-tabs-add")!;
		const plusBounds = vi.spyOn(plus, "getBoundingClientRect").mockReturnValue(new DOMRect(810, 10, 28, 28));
		resizePointer(window, "pointermove", edge - 24);
		await flushFrame();
		expect(layout.hasAttribute("data-workspace-resize-overlay")).toBe(true);
		expect(layout.style.getPropertyValue("--inno-drag-plate-left")).toBe("406px");
		expect(layout.style.getPropertyValue("--inno-drag-plate-width")).toBe("416px");
		// Even if a long list overflows, the plate stops at the track's fixed
		// right inset instead of painting under maximize/collapse.
		plusBounds.mockReturnValue(new DOMRect(1290, 10, 28, 28));
		resizePointer(window, "pointermove", edge - 24);
		await flushFrame();
		expect(layout.style.getPropertyValue("--inno-drag-plate-width")).toBe("878px");
		resizePointer(window, "pointermove", 800);
		await flushFrame();
		expect(layout.hasAttribute("data-workspace-resize-overlay")).toBe(false);
		resizePointer(window, "pointercancel", 800);
		expect(layout.style.getPropertyValue("--inno-drag-plate-width")).toBe("");
	});
});

describe("Workspace resize render and persistence cost", () => {
	const initialState = {
		workspaceWidth: useAppStore.getState().workspaceWidth,
		workspaceMode: useAppStore.getState().workspaceMode,
		sidebarCollapsed: useAppStore.getState().sidebarCollapsed,
	};
	const initialTheme = document.documentElement.getAttribute("data-theme");
	beforeEach(() => {
		useAppStore.setState({ workspaceWidth: 520, workspaceMode: "half", sidebarCollapsed: true });
		vi.stubGlobal("innerWidth", 1400);
		vi.stubGlobal("innoDesktop", undefined);
		vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
	});
	afterEach(() => {
		cleanup();
		useAppStore.setState(initialState);
		if (initialTheme === null) document.documentElement.removeAttribute("data-theme");
		else document.documentElement.setAttribute("data-theme", initialTheme);
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	function PersistentLayout() {
		const width = useAppStore((s) => s.workspaceWidth);
		const commit = useCallback((next: number) => useAppStore.getState().setWorkspaceWidth(next), []);
		const mode = useCallback((next: WorkspaceMode) => useAppStore.getState().setWorkspaceMode(next), []);
		return <div className="app-layout" data-width={width}><WorkspacePanel
			mode="half" width={width} onModeChange={mode} onWidthChange={commit} onPreviewFile={vi.fn()}
		/></div>;
	}

	it.each(["light", "dark"])("keeps repeated moves out of app renders, editor renders and storage (%s)", async (theme) => {
		document.documentElement.setAttribute("data-theme", theme);
		const view = render(<PersistentLayout />);
		await screen.findByRole("article", { name: "File preview" });
		const layout = view.container.firstElementChild as HTMLElement;
		const handle = screen.getByRole("separator", { name: "workspace.resize" });
		const panel = handle.closest("aside")!;
		const storage = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {});
		const notify = vi.fn();
		const unsubscribe = useAppStore.subscribe(notify);
		try {
			resizePointer(handle, "pointerdown", 800);
			const measure = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
			const renders = previewRenders.mock.calls.length;
			for (let x = 792; x >= 704; x -= 8) {
				resizePointer(window, "pointermove", x);
				await flushFrame();
			}
			expect(panel.style.getPropertyValue("--inno-workspace-live-width")).toBe("616px");
			expect(layout.style.getPropertyValue("--inno-workspace-live-width")).toBe("");
			expect(layout.getAttribute("data-width")).toBe("520");
			expect(previewRenders).toHaveBeenCalledTimes(renders);
			expect(notify).not.toHaveBeenCalled();
			expect(storage).not.toHaveBeenCalled();
			// Direct moves need zero synchronous geometry reads (neither root nor drag tooltip).
			expect(measure).not.toHaveBeenCalled();
			resizePointer(window, "pointerup", 700);
			expect(layout.getAttribute("data-width")).toBe("620");
			expect(notify).toHaveBeenCalledTimes(1);
			expect(storage).toHaveBeenCalledExactlyOnceWith(WORKSPACE_WIDTH_STORAGE_KEY, "620");
			expect(panel.style.getPropertyValue("--inno-workspace-live-width")).toBe("");
		} finally { unsubscribe(); }
	});

	it("keeps the start page live during a splitter drag", async () => {
		render(<PersistentLayout />);
		const preview = await screen.findByRole("article", { name: "File preview" });
		const content = preview.closest<HTMLElement>(".inno-ui-tab-panel")!;
		const handle = screen.getByRole("separator", { name: "workspace.resize" });
		resizePointer(handle, "pointerdown", 800);
		expect(content.style.flex).toBe("");
		expect(content.style.width).toBe("");
		resizePointer(window, "pointermove", 740);
		await flushFrame();
		expect(content.style.width).toBe("");
		resizePointer(window, "pointerup", 740);
		expect(content.style.flex).toBe("");
		expect(content.style.width).toBe("");
	});

	it("scopes live width to the workspace and chat panes without mutating .app-layout", async () => {
		const width = useAppStore.getState().workspaceWidth;
		const commit = vi.fn((next: number) => useAppStore.getState().setWorkspaceWidth(next));
		const view = render(
			<div className="app-layout app-layout--desktop app-layout--chat">
				<div className="inno-desktop-workbench">
					<main className="inno-desktop-chat-content" />
					<WorkspacePanel mode="half" width={width} merged onModeChange={vi.fn()} onWidthChange={commit} onPreviewFile={vi.fn()} />
				</div>
				<div className="inno-window-chrome" />
			</div>,
		);
		await screen.findByRole("article", { name: "File preview" });
		const layout = view.container.firstElementChild as HTMLElement;
		const chatContent = layout.querySelector<HTMLElement>(".inno-desktop-chat-content")!;
		const chrome = layout.querySelector<HTMLElement>(".inno-window-chrome")!;
		const handle = screen.getByRole("separator", { name: "workspace.resize" });
		const panel = handle.closest("aside")!;
		const events: string[] = [];
		const onCommitWithLog = vi.fn((next: number) => {
			events.push(`commit:${next}`);
			commit(next);
		});
		const unsubEnd = subscribeLiveLayoutResizeEnd(() => {
			events.push(`resizeEnd:${document.body.classList.contains("workspace-resizing")}`);
		});
		try {
			view.rerender(
				<div className="app-layout app-layout--desktop app-layout--chat">
					<div className="inno-desktop-workbench">
						<main className="inno-desktop-chat-content" />
						<WorkspacePanel mode="half" width={width} merged onModeChange={vi.fn()} onWidthChange={onCommitWithLog} onPreviewFile={vi.fn()} />
					</div>
					<div className="inno-window-chrome" />
				</div>,
			);
			resizePointer(handle, "pointerdown", 800);
			resizePointer(window, "pointermove", 740);
			await flushFrame();
			expect(panel.style.getPropertyValue("--inno-workspace-live-width")).toBe("580px");
			expect(chatContent.style.getPropertyValue("--inno-workspace-live-width")).toBe("580px");
			expect(chrome.style.getPropertyValue("--inno-workspace-drag-width")).toBe("580px");
			expect(layout.style.getPropertyValue("--inno-workspace-live-width")).toBe("");
			expect(layout.style.getPropertyValue("--inno-workspace-drag-width")).toBe("");
			expect(layout.style.getPropertyValue("--inno-workspace-drag-left")).toBe("");
			expect(events).toEqual([]);
			resizePointer(window, "pointerup", 740);
			expect(panel.style.getPropertyValue("--inno-workspace-live-width")).toBe("");
			expect(chatContent.style.getPropertyValue("--inno-workspace-live-width")).toBe("");
			expect(commit).toHaveBeenCalledExactlyOnceWith(580);
			expect(events).toEqual(["commit:580", "resizeEnd:false"]);
		} finally {
			unsubEnd();
		}
	});

	it("keeps live resizing when a PPT editor is open in a background tab", async () => {
		render(<PersistentLayout />);
		const preview = await screen.findByRole("article", { name: "File preview" });
		const backgroundEditor = document.createElement("div");
		backgroundEditor.setAttribute("inert", "");
		const viewport = document.createElement("div");
		viewport.setAttribute("data-pptx-viewport", "");
		backgroundEditor.append(viewport);
		preview.after(backgroundEditor);

		const handle = screen.getByRole("separator", { name: "workspace.resize" });
		const panel = handle.closest("aside")!;
		resizePointer(handle, "pointerdown", 800);
		resizePointer(window, "pointermove", 760);
		await flushFrame();
		expect(panel.style.getPropertyValue("--inno-workspace-live-width")).toBe("560px");
		resizePointer(window, "pointerup", 760);
	});

	it.each(["pointerup", "Escape", "lostpointercapture"])("live-resizes the shell in the safe area while pinning PPT content until %s", async (ending) => {
		const view = render(<PersistentLayout />);
		const viewport = await screen.findByRole("article", { name: "File preview" });
		viewport.setAttribute("data-pptx-viewport", "");
		const content = viewport.closest<HTMLElement>(".inno-ui-tab-panel")!;
		const layout = view.container.firstElementChild as HTMLElement;
		const chrome = document.createElement("div");
		chrome.className = "inno-window-chrome";
		layout.append(chrome);
		const handle = screen.getByRole("separator", { name: "workspace.resize" });
		const panel = handle.closest("aside")!;
		resizePointer(handle, "pointerdown", 800);
		// PPT inner viewport stays pinned during the drag so SVG/iframe avoids per-frame reflows.
		expect(content.style.width).not.toBe("");
		expect(content.style.flex).toBe("");
		for (const x of [760, 845, 720]) {
			resizePointer(window, "pointermove", x);
			await flushFrame();
			expect(panel.style.getPropertyValue("--inno-workspace-live-width")).toBe(`${520 + 800 - x}px`);
			expect(layout.style.getPropertyValue("--inno-workspace-live-width")).toBe("");
			expect(layout.style.getPropertyValue("--inno-workspace-drag-left")).toBe("");
			expect(chrome.style.getPropertyValue("--inno-workspace-drag-width")).toBe(`${520 + 800 - x}px`);
		}
		if (ending === "pointerup") {
			const lostCapture = new MouseEvent("lostpointercapture", { bubbles: true, buttons: 1 });
			Object.defineProperty(lostCapture, "pointerId", { value: 1 });
			fireEvent(handle, lostCapture);
			expect(document.body.classList.contains("workspace-resizing")).toBe(true);
		}
		if (ending === "Escape") fireEvent.keyDown(window, { key: "Escape" });
		else resizePointer(handle, ending, 720);
		expect(document.body.classList.contains("workspace-resizing")).toBe(false);
		expect(document.querySelector(".workspace-resize-preview")).toBeNull();
		expect(panel.style.getPropertyValue("--inno-workspace-live-width")).toBe("");
		expect(chrome.style.getPropertyValue("--inno-workspace-drag-left")).toBe("");
		expect(content.style.width).toBe("");
		expect(screen.getByRole("article", { name: "File preview" })).toBe(viewport);
		expect(layout.getAttribute("data-width")).toBe(ending === "pointerup" ? "600" : "520");
	});

	it.each([440, 600])("pins the PPT viewport during safe-area drag and adapts once on release to %i", async (targetWidth) => {
		const view = render(<PersistentLayout />);
		const preview = await screen.findByRole("article", { name: "File preview" });
		preview.setAttribute("data-pptx-viewport", "");
		const content = preview.closest<HTMLElement>(".inno-ui-tab-panel")!;
		const panel = content.closest("aside")!;
		vi.spyOn(panel, "clientWidth", "get").mockReturnValue(519);
		vi.spyOn(panel, "clientLeft", "get").mockReturnValue(1);
		const handle = screen.getByRole("separator", { name: "workspace.resize" });
		resizePointer(handle, "pointerdown", 800);
		expect(content.style.width).toBe("519px");
		expect(panel.hasAttribute("data-animate-width")).toBe(false);

		resizePointer(window, "pointermove", 800 + 520 - targetWidth);
		await flushFrame();
		expect(content.style.width).toBe("519px");

		resizePointer(window, "pointerup", 800 + 520 - targetWidth);
		expect(view.container.firstElementChild?.getAttribute("data-width")).toBe(String(targetWidth));
		expect(document.body.classList.contains("workspace-resizing")).toBe(false);
		expect(content.style.width).toBe("");
		expect(panel.hasAttribute("data-animate-width")).toBe(false);
	});

	it.each(["Escape", "pointercancel", "blur"])("restores stored geometry without saving cancelled moves (%s)", async (cancel) => {
		const view = render(<PersistentLayout />);
		const layout = view.container.firstElementChild as HTMLElement;
		const handle = screen.getByRole("separator", { name: "workspace.resize" });
		const panel = handle.closest("aside")!;
		const storage = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {});
		resizePointer(handle, "pointerdown", 800);
		resizePointer(window, "pointermove", 700);
		await flushFrame();
		if (cancel === "Escape") fireEvent.keyDown(window, { key: "Escape" });
		else if (cancel === "blur") fireEvent.blur(window);
		else resizePointer(window, cancel, 700);
		resizePointer(window, "pointerup", 700);
		expect(layout.getAttribute("data-width")).toBe("520");
		expect(panel.style.getPropertyValue("--inno-workspace-live-width")).toBe("");
		expect(storage).not.toHaveBeenCalled();
	});

	it.each(["pointerup", "pointercancel", "blur", "Escape"])("never exposes active drag positioning without its edge coordinate during %s", async (ending) => {
		const view = render(<PersistentLayout />);
		const layout = view.container.firstElementChild as HTMLElement;
		resizePointer(screen.getByRole("separator", { name: "workspace.resize" }), "pointerdown", 800);
		resizePointer(window, "pointermove", 700);
		await flushFrame();
		// Read within the same native event, before React's batched end state
		// commits. A later act()/RAF-only check misses this invalid CSS interval.
		let invalidPosition = false;
		const readRelease = () => {
			invalidPosition = document.body.classList.contains("workspace-resizing")
				&& !layout.style.getPropertyValue("--inno-workspace-drag-left");
		};
		const eventName = ending === "Escape" ? "keydown" : ending;
		window.addEventListener(eventName, readRelease);
		try {
			if (ending === "Escape") fireEvent.keyDown(window, { key: "Escape" });
			else if (ending === "blur") fireEvent.blur(window);
			else resizePointer(window, ending, 700);
			expect(invalidPosition).toBe(false);
		} finally { window.removeEventListener(eventName, readRelease); }
	});
});

describe("Workspace deferred resize handoff", () => {
	const savedSidebar = useAppStore.getState().sidebarCollapsed;
	beforeEach(() => {
		useAppStore.setState({ sidebarCollapsed: true });
		vi.stubGlobal("innerWidth", 1068);
		vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
	});
	afterEach(() => {
		cleanup();
		useAppStore.setState({ sidebarCollapsed: savedSidebar });
		vi.unstubAllGlobals();
	});

	function HandoffLayout({ onCommit, onResizingChange }: { onCommit: (width: number) => void; onResizingChange: (resizing: boolean) => void }) {
		const [width, setWidth] = useState(588);
		const changeMode = useCallback(() => {}, []);
		const commit = useCallback((nextWidth: number) => {
			setWidth(Math.min(nextWidth, getMaximumWorkspaceWidth(window.innerWidth, true, "half", true)));
			onCommit(nextWidth);
		}, [onCommit]);
		return <div className="app-layout" data-width={width}><WorkspacePanel mode="half" width={width}
			onModeChange={changeMode} onWidthChange={commit} onResizingChange={onResizingChange} onPreviewFile={vi.fn()} /></div>;
	}

	function startHandoff(onCommit = vi.fn()) {
		const onResizingChange = vi.fn();
		let resolveExpansion!: (expanded: boolean) => void;
		const expand = vi.fn(() => new Promise<boolean>((resolve) => { resolveExpansion = resolve; }));
		vi.stubGlobal("innoDesktop", { getWindowWidthCapacity: vi.fn(async () => 300), expandWindowWidth: expand });
		const view = render(<HandoffLayout onCommit={onCommit} onResizingChange={onResizingChange} />);
		const layout = view.container.firstElementChild as HTMLElement;
		const handle = screen.getByRole("separator", { name: "workspace.resize" });
		const panel = handle.closest("aside")!;
		vi.spyOn(panel, "getBoundingClientRect").mockReturnValue(new DOMRect(612, 48, 588, 700));
		resizePointer(handle, "pointerdown", 612);
		return { layout, panel, expand, onCommit, onResizingChange, resolveExpansion: (value: boolean) => resolveExpansion(value), unmount: view.unmount };
	}

	it.each(["light", "dark"])("holds the preview through native expansion and hands off to the body without a release jump (%s)", async (theme) => {
		const previousTheme = document.documentElement.getAttribute("data-theme");
		document.documentElement.setAttribute("data-theme", theme);
		try {
			const { layout, panel, expand, onCommit, resolveExpansion } = startHandoff();
			await act(async () => { await Promise.resolve(); });
			resizePointer(window, "pointermove", 432);
			await flushFrame();
			const preview = document.querySelector<HTMLElement>(".workspace-resize-preview")!;
			expect(layout.getAttribute("data-width")).toBe("588");
			expect(layout.style.getPropertyValue("--inno-workspace-drag-left")).toBe("432px");
			resizePointer(window, "pointerup", 432);
			await act(async () => { await Promise.resolve(); });
			expect(expand).toHaveBeenCalledExactlyOnceWith("left", 180);
			expect(document.querySelector(".workspace-resize-preview")).toBe(preview);
			expect(layout.hasAttribute("data-workspace-resize-overlay")).toBe(true);
			// Native left growth changes renderer-local X, while screen-space X
			// stays at release. The body uses each newly available increment.
			vi.stubGlobal("innerWidth", 1158);
			fireEvent.resize(window);
			expect(layout.style.getPropertyValue("--inno-workspace-drag-left")).toBe("522px");
			expect(layout.getAttribute("data-width")).toBe("588");
			expect(panel.style.getPropertyValue("--inno-workspace-live-width")).toBe("678px");
			vi.stubGlobal("innerWidth", 1248);
			fireEvent.resize(window);
			expect(layout.getAttribute("data-width")).toBe("588");
			expect(panel.style.getPropertyValue("--inno-workspace-live-width")).toBe("768px");
			expect(onCommit).not.toHaveBeenCalled();
			expect(layout.style.getPropertyValue("--inno-workspace-drag-left")).toBe("612px");
			expect(document.body.classList.contains("workspace-resizing")).toBe(true);
			await act(async () => { resolveExpansion(true); });
			await flushFrame();
			await flushFrame();
			expect(onCommit).toHaveBeenCalledExactlyOnceWith(768);
			expect(layout.getAttribute("data-width")).toBe("768");
			expect(document.querySelector(".workspace-resize-preview")).toBeNull();
			expect(layout.style.getPropertyValue("--inno-workspace-drag-left")).toBe("");
			expect(document.body.classList.contains("workspace-resizing")).toBe(false);
		} finally {
			if (previousTheme === null) document.documentElement.removeAttribute("data-theme");
			else document.documentElement.setAttribute("data-theme", previousTheme);
		}
	});

	it("cleans up the held preview if native expansion fails", async () => {
		const { layout, resolveExpansion } = startHandoff();
		await act(async () => { await Promise.resolve(); });
		resizePointer(window, "pointerup", 432);
		await flushFrame();
		await act(async () => { resolveExpansion(false); });
		await flushFrame();
		await flushFrame();
		expect(layout.getAttribute("data-width")).toBe("588");
		expect(document.querySelector(".workspace-resize-preview")).toBeNull();
		expect(layout.hasAttribute("data-workspace-resize-overlay")).toBe(false);
	});

	it("keeps toolbar projection disabled after release until the native handoff completes", async () => {
		const { onResizingChange, resolveExpansion } = startHandoff();
		await act(async () => { await Promise.resolve(); });
		expect(onResizingChange).toHaveBeenLastCalledWith(true);
		resizePointer(window, "pointerup", 432);
		await flushFrame();
		expect(onResizingChange).toHaveBeenLastCalledWith(true);
		vi.stubGlobal("innerWidth", 1248);
		fireEvent.resize(window);
		expect(onResizingChange).toHaveBeenLastCalledWith(true);
		await act(async () => { resolveExpansion(true); });
		await flushFrame();
		await flushFrame();
		expect(onResizingChange).toHaveBeenLastCalledWith(false);
	});

	it.each(["pointercancel", "blur", "unmount"])("releases the toolbar projection lock on %s", (cancel) => {
		const { onResizingChange, unmount } = startHandoff();
		expect(onResizingChange).toHaveBeenLastCalledWith(true);
		if (cancel === "unmount") unmount();
		else if (cancel === "blur") fireEvent.blur(window);
		else resizePointer(window, "pointercancel", 612);
		expect(onResizingChange).toHaveBeenLastCalledWith(false);
	});

	it("does not let an old native expansion commit after the panel unmounts", async () => {
		const { unmount, onCommit, resolveExpansion } = startHandoff();
		await act(async () => { await Promise.resolve(); });
		resizePointer(window, "pointerup", 432);
		await flushFrame();
		unmount();
		vi.stubGlobal("innerWidth", 1248);
		await act(async () => { resolveExpansion(true); });
		await flushFrame();
		await flushFrame();
		expect(onCommit).not.toHaveBeenCalled();
		expect(document.body.classList.contains("workspace-resizing")).toBe(false);
	});

	it("does not mark the fullscreen workspace panel inert when there is no active conversation", () => {
		useSessionsStore.setState({ currentSessionId: null });
		useWorkspaceStore.getState().setActiveSurface("conversation");

		const { container } = render(
			
				<WorkspacePanel
					mode="full"
					width={640}
					merged
					showFileTree={false}
					onModeChange={vi.fn()}
					onWidthChange={vi.fn()}
					onPreviewFile={vi.fn()}
				/>
			,
		);
		const aside = container.querySelector("#workspace-preview");
		expect(aside?.hasAttribute("inert")).toBe(false);
		expect(aside?.getAttribute("aria-hidden")).toBeNull();
	});

	it("recovers WorkspaceContentErrorBoundary automatically when switching active surface or tab", async () => {
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
		throwInBrowser.current = true;
		useWorkspaceStore.getState().openStartPage();

		render(
			
				<WorkspacePanel
					mode="half"
					width={520}
					merged
					showFileTree={false}
					onModeChange={vi.fn()}
					onWidthChange={vi.fn()}
					onPreviewFile={vi.fn()}
				/>
			,
		);

		expect(await screen.findByText("workspacePanel.loadFailed")).toBeTruthy();

		throwInBrowser.current = false;
		act(() => {
			useWorkspaceStore.getState().setActiveSurface("terminal");
		});
		act(() => {
			useWorkspaceStore.getState().setActiveSurface("preview");
		});

		expect(await screen.findByLabelText("File preview")).toBeTruthy();
		consoleError.mockRestore();
	});

	it.each(["btw", "terminal"] as const)("keeps the outgoing %s surface when switching to conversation without flashing the skeleton", (surface) => {
		const prevSessionId = useSessionsStore.getState().currentSessionId;
		const prevSurface = useWorkspaceStore.getState().activeSurface;
		try {
			useSessionsStore.setState({ currentSessionId: "session-1", pendingNewSession: false });
			useWorkspaceStore.getState().setActiveSurface(surface);
			previewRenders.mockClear();

			const { container } = render(
				
					<WorkspacePanel
						mode="full"
						width={640}
						merged
						showFileTree={false}
						onModeChange={vi.fn()}
						onWidthChange={vi.fn()}
						onPreviewFile={vi.fn()}
					/>
				,
			);
			if (surface === "btw") {
				expect(screen.getByTestId("btw-docked")).toBeTruthy();
			}

			act(() => {
				useWorkspaceStore.getState().setActiveSurface("conversation");
			});

			const aside = container.querySelector("#workspace-preview");
			expect(aside?.hasAttribute("inert")).toBe(true);
			expect(aside?.getAttribute("aria-hidden")).toBe("true");
			expect(container.querySelector('[role="status"][aria-busy="true"]')).toBeNull();
			expect(previewRenders).not.toHaveBeenCalled();
			if (surface === "btw") {
				expect(screen.getByTestId("btw-docked")).toBeTruthy();
			}
		} finally {
			useSessionsStore.setState({ currentSessionId: prevSessionId });
			useWorkspaceStore.getState().setActiveSurface(prevSurface);
		}
	});

	it("reuses the resolved WorkspaceBrowser lazy wrapper when returning from btw to preview", async () => {
		const prevSurface = useWorkspaceStore.getState().activeSurface;
		try {
			useWorkspaceStore.getState().setActiveSurface("preview");
			const { container } = render(
				
					<WorkspacePanel
						mode="half"
						width={520}
						merged
						showFileTree={false}
						onModeChange={vi.fn()}
						onWidthChange={vi.fn()}
						onPreviewFile={vi.fn()}
					/>
				,
			);
			expect(await screen.findByLabelText("File preview")).toBeTruthy();

			act(() => {
				useWorkspaceStore.getState().setActiveSurface("btw");
			});
			expect(screen.getByTestId("btw-docked")).toBeTruthy();

			act(() => {
				useWorkspaceStore.getState().setActiveSurface("preview");
			});
			// Must render synchronously without suspending back to WorkspacePanelSkeleton.
			expect(screen.getByLabelText("File preview")).toBeTruthy();
			expect(container.querySelector('[role="status"][aria-busy="true"]')).toBeNull();
		} finally {
			useWorkspaceStore.getState().setActiveSurface(prevSurface);
		}
	});
});
