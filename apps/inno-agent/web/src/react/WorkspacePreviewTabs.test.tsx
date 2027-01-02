import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getActivePreviewTab, isStartTab, isStartTabKey, previewTabKey, useWorkspaceStore } from "../stores/workspace-store.js";
import { useWorkspacesStore } from "../stores/workspaces-store.js";
import { useAppStore } from "../stores/app-store.js";
import { GLOBAL_BTW_SESSION_ID, useBtwStore } from "../stores/btw-store.js";
import { formatBtwTabTitle } from "./btw/btw-helpers.js";
import { formatTerminalTabTitle } from "./terminal/TerminalDrawer.js";
import { useSessionsStore } from "../stores/sessions-store.js";
import { useSubagentStore } from "../stores/subagent-store.js";
import { useTerminalStore } from "../stores/terminal-store.js";
import { useChatStore } from "../stores/chat-store.js";
import { WorkspacePreviewTabs } from "./WorkspacePreviewTabs.js";
import { renderWithTooltipProvider as render } from "./test-utils.js";
import { PromptHost, Tooltip } from "./ui/index.js";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

describe("Workspace preview tab activation", () => {
	beforeEach(() => {
		useAppStore.setState({ workspaceMode: "half" });
		useSessionsStore.setState(useSessionsStore.getInitialState(), true);
		useSessionsStore.setState({ currentSessionId: null, pendingNewSession: false });
		useChatStore.setState({ messages: [] });
		useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true);
		useWorkspaceStore.setState({
			activeSurface: "preview",
			previewTabs: ["a.ts", "b.ts"].map((path) => ({
				path, name: path, isLoading: false, isEditing: false, isSaving: false, editBuffer: "", error: "", requestId: 1,
				file: { path, name: path, kind: "text", mimeType: "text/plain", size: 1, updatedAt: "now", content: path },
			})),
			activePreviewPath: "a.ts",
			streamingPreview: null,
			selectFile: vi.fn(async () => undefined),
		});
	});

	afterEach(async () => {
		cleanup();
		useSubagentStore.setState(useSubagentStore.getInitialState(), true);
		useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true);
		await useTerminalStore.getState().disconnect();
		for (const sessionKey of ["global", GLOBAL_BTW_SESSION_ID]) {
			for (const tab of [...useBtwStore.getState().tabsFor(sessionKey)]) useBtwStore.getState().closeTab(sessionKey, tab.id);
			useBtwStore.getState().setDocked(false, sessionKey);
		}
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
	});

	it("keeps one workspace tab per child, reselects it and closes only that tab", () => {
		useSessionsStore.setState({ currentSessionId: "session-a" });
		useSubagentStore.setState({ loadDetail: vi.fn(async () => {}), stopRun: vi.fn(async () => true) });
		const store = useSubagentStore.getState();
		const first = { agent: "scout", runId: "parallel", index: 0 };
		const key = store.openTab("session-a", first);
		const other = store.openTab("session-a", { ...first, index: 1 });
		useWorkspaceStore.getState().setActiveSurface("subagent");
		render(<WorkspacePreviewTabs />);
		const tabs = screen.getAllByRole("tab");
		expect(tabs).toHaveLength(4);
		expect(tabs[2].textContent).not.toBe(tabs[3].textContent);
		expect(tabs[3].getAttribute("aria-selected")).toBe("true");
		act(() => { store.openTab("session-a", { ...first, childId: "step:0" }); });
		expect(screen.getAllByRole("tab")).toHaveLength(4);
		expect(tabs[2].getAttribute("aria-selected")).toBe("true");
		expect(store.activeTabFor("session-a")?.key).toBe(key);
		fireEvent.keyDown(tabs[2], { key: "Delete" });
		expect(store.tabsFor("session-a").map((tab) => tab.key)).toEqual([other]);
		expect(store.stopRun).not.toHaveBeenCalled();
		expect(useWorkspaceStore.getState().previewTabs).toHaveLength(2);
	});

	it("activates a loaded tab without refetching its preview", () => {
		render(<WorkspacePreviewTabs />);
		fireEvent.click(screen.getByRole("tab", { name: "b.ts" }));
		expect(useWorkspaceStore.getState().activePreviewPath).toBe("b.ts");
		expect(screen.getByRole("tab", { name: "b.ts" }).getAttribute("aria-selected")).toBe("true");
		expect(useWorkspaceStore.getState().selectFile).not.toHaveBeenCalled();
	});

	it("adds the live conversation only in fullscreen and switches surfaces without losing file drafts", async () => {
		vi.stubGlobal("innerWidth", 1600);
		useAppStore.setState({ workspaceMode: "full" });
		useSessionsStore.setState({
			currentSessionId: "session-a",
			sessions: [{ id: "session-a", name: "Optimization", hasTopic: true }] as ReturnType<typeof useSessionsStore.getState>["sessions"],
		});
		const tabs = useWorkspaceStore.getState().previewTabs;
		useWorkspaceStore.setState({
			previewTabs: [{ ...tabs[0], isEditing: true, editBuffer: "unsaved draft" }, ...tabs.slice(1)],
		});
		render(<WorkspacePreviewTabs />);
		const conversation = screen.getByRole("tab", { name: "Optimization" });
		expect(conversation.querySelector("[data-inno-tab-close]")).toBeNull();
		expect(conversation.getAttribute("aria-controls")).toBe("workspace-conversation-panel");
		fireEvent.click(conversation);
		expect(useWorkspaceStore.getState().activeSurface).toBe("conversation");
		expect(useWorkspaceStore.getState().activePreviewPath).toBe("a.ts");
		expect(conversation.getAttribute("aria-selected")).toBe("true");
		fireEvent.keyDown(conversation, { key: "ArrowRight" });
		await waitFor(() => expect(useWorkspaceStore.getState().activeSurface).toBe("preview"));
		expect(screen.getByRole("tab", { name: "a.ts" }).getAttribute("aria-selected")).toBe("true");
		expect(useWorkspaceStore.getState().previewTabs[0].editBuffer).toBe("unsaved draft");
		fireEvent.click(conversation);
		act(() => useAppStore.getState().setWorkspaceMode("half"));
		expect(screen.queryByRole("tab", { name: "Optimization" })).toBeNull();
		expect(useWorkspaceStore.getState().activeSurface).toBe("preview");
	});

	it("does not add a conversation tab on the welcome page", () => {
		useAppStore.setState({ workspaceMode: "full" });
		render(<WorkspacePreviewTabs />);
		expect(screen.getAllByRole("tab")).toHaveLength(2);
	});

	it("retries an unloaded tab when activated", () => {
		const tabs = useWorkspaceStore.getState().previewTabs;
		useWorkspaceStore.setState({
			previewTabs: [tabs[0], { ...tabs[1], file: null, error: "Failed to load" }],
		});
		render(<WorkspacePreviewTabs />);
		fireEvent.click(screen.getByRole("tab", { name: "b.ts" }));
		expect(useWorkspaceStore.getState().selectFile).toHaveBeenCalledWith("b.ts", undefined, null);
	});
	it("keeps same-path tabs from different workspaces separate and closes only the chosen owner", () => {
		useWorkspacesStore.setState({ workspaces: [{ id: "one", name: "First" }, { id: "two", name: "Second" }] as ReturnType<typeof useWorkspacesStore.getState>["workspaces"] });
		const base = useWorkspaceStore.getState().previewTabs[0];
		const tabs = ["one", "two"].map((workspaceId) => ({ ...base, workspaceId }));
		useWorkspaceStore.setState({ previewTabs: tabs, activePreviewPath: previewTabKey(tabs[0]) });
		render(<WorkspacePreviewTabs />);
		fireEvent.click(screen.getByRole("tab", { name: "a.ts · Second" }));
		expect(getActivePreviewTab(useWorkspaceStore.getState())?.workspaceId ?? null).toBe("two");
		fireEvent.keyDown(screen.getByRole("tab", { name: "a.ts · Second" }), { key: "Delete" });
		expect(useWorkspaceStore.getState().previewTabs.map((tab) => tab.workspaceId)).toEqual(["one"]);
		expect(getActivePreviewTab(useWorkspaceStore.getState())?.workspaceId ?? null).toBe("one");
	});
	it("mints a fresh start page per plus click and preserves edited files", () => {
		const tabs = useWorkspaceStore.getState().previewTabs;
		useWorkspaceStore.setState({
			previewTabs: [{ ...tabs[0], isEditing: true, editBuffer: "unsaved draft" }, ...tabs.slice(1)],
		});
		render(<WorkspacePreviewTabs />);
		fireEvent.click(screen.getByRole("button", { name: "workspaceStart.open" }));
		fireEvent.click(screen.getByRole("button", { name: "workspaceStart.open" }));
		expect(useWorkspaceStore.getState().previewTabs.filter(isStartTab)).toHaveLength(2);
		expect(useWorkspaceStore.getState().previewTabs[0].editBuffer).toBe("unsaved draft");
		expect(isStartTabKey(useWorkspaceStore.getState().activePreviewPath)).toBe(true);
		expect(useWorkspaceStore.getState().selectFile).not.toHaveBeenCalled();
	});
	it("mints a fresh start page per plus click at the far right, even after a docked terminal", () => {
		useWorkspaceStore.setState({ previewTabs: [], activePreviewPath: null });
		useWorkspaceStore.getState().newStartPage();
		useTerminalStore.getState().createTab("docked");
		useWorkspaceStore.getState().setActiveSurface("terminal");
		render(<WorkspacePreviewTabs />);
		fireEvent.click(screen.getByRole("button", { name: "workspaceStart.open" }));
		const labels = screen.getAllByRole("tab").map((tab) => tab.textContent);
		expect(labels).toEqual(["workspaceStart.tab", "terminal.title", "workspaceStart.tab"]);
		expect(isStartTabKey(useWorkspaceStore.getState().activePreviewPath)).toBe(true);
		expect(useWorkspaceStore.getState().activeSurface).toBe("preview");
	});
	it("closes tabs to the right across file and terminal tabs from the context menu", async () => {
		useWorkspaceStore.setState({ previewTabs: [], activePreviewPath: null });
		useWorkspaceStore.getState().newStartPage();
		useTerminalStore.getState().createTab("docked");
		useWorkspaceStore.getState().newStartPage();
		render(<WorkspacePreviewTabs />);
		const tabs = screen.getAllByRole("tab");
		expect(tabs).toHaveLength(3);
		fireEvent.contextMenu(tabs[0]);
		fireEvent.click(screen.getByRole("menuitem", { name: "files.closeTabsToRight" }));
		await waitFor(() => expect(screen.getAllByRole("tab")).toHaveLength(1));
		expect(useTerminalStore.getState().dockedTabs).toHaveLength(0);
		expect(useWorkspaceStore.getState().previewTabs).toHaveLength(1);
	});
	it("preserves scroll, focus and file drafts when the tab row enters and leaves a sidebar drag", () => {
		useAppStore.setState({ workspaceMode: "full" });
		useSessionsStore.setState({
			currentSessionId: "session-a",
			sessions: [{ id: "session-a", name: "Conversation", hasTopic: true }] as ReturnType<typeof useSessionsStore.getState>["sessions"],
		});
		const tabs = useWorkspaceStore.getState().previewTabs;
		useWorkspaceStore.setState({
			previewTabs: [{ ...tabs[0], isEditing: true, editBuffer: "unsaved draft" }, ...tabs.slice(1)],
		});
		const { rerender } = render(<WorkspacePreviewTabs />);
		const strip = screen.getByRole("tablist");
		const plus = screen.getByRole("button", { name: "workspaceStart.open" });
		strip.scrollLeft = 82;
		plus.focus();
		for (const resizing of [true, false, true, false]) {
			rerender(<WorkspacePreviewTabs resizing={resizing} />);
			expect(screen.getByRole("tablist")).toBe(strip);
			expect(strip.scrollLeft).toBe(82);
			expect(document.activeElement).toBe(plus);
		}
		fireEvent.click(plus);
		expect(useWorkspaceStore.getState().previewTabs.filter(isStartTab)).toHaveLength(1);
		expect(useWorkspaceStore.getState().previewTabs[0].editBuffer).toBe("unsaved draft");
	});
	it("keeps fullscreen tab geometry in the CSS track during sidebar toggles", () => {
		useAppStore.setState({ workspaceMode: "full" });
		useSessionsStore.setState({
			currentSessionId: "session-a",
			sessions: [{ id: "session-a", name: "Conversation", hasTopic: true }] as ReturnType<typeof useSessionsStore.getState>["sessions"],
		});
		const view = (collapsed: boolean) => (
			<div className={collapsed ? "app-layout--sidebar-collapsed" : "app-layout--sidebar-expanded"}>
				<WorkspacePreviewTabs />
			</div>
		);
		const { rerender } = render(view(false));
		const strip = screen.getByRole("tablist");
		const conversation = screen.getByRole("tab", { name: "Conversation" });
		const plus = screen.getByRole("button", { name: "workspaceStart.open" });
		const measure = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
		rerender(view(true));
		rerender(view(false));
		expect(screen.getByRole("tab", { name: "Conversation" })).toBe(conversation);
		expect(measure.mock.contexts.some((node) => node === plus || (node instanceof Node && strip.contains(node)))).toBe(false);
	});
	it("collapses the workspace when closing the last tab without opening a start page", () => {
		const originalSetWorkspaceMode = useAppStore.getState().setWorkspaceMode;
		const collapse = vi.fn((mode, viewportWidth) => originalSetWorkspaceMode(mode, viewportWidth));
		useAppStore.setState({ setWorkspaceMode: collapse });
		try {
			useWorkspaceStore.getState().openStartPage();
			render(<WorkspacePreviewTabs />);
			fireEvent.keyDown(screen.getByRole("tab", { name: "workspaceStart.tab" }), { key: "Delete" });
			expect(collapse).not.toHaveBeenCalled();
			expect(useWorkspaceStore.getState().previewTabs).toHaveLength(2);
			fireEvent.keyDown(screen.getByRole("tab", { name: "a.ts" }), { key: "Delete" });
			expect(collapse).not.toHaveBeenCalled();
			fireEvent.keyDown(screen.getByRole("tab", { name: "b.ts" }), { key: "Delete" });
			expect(collapse).toHaveBeenCalledWith("collapsed");
			expect(useWorkspaceStore.getState().previewTabs).toEqual([]);
		} finally {
			useAppStore.setState({ setWorkspaceMode: originalSetWorkspaceMode });
		}
	});
	it.each(["pointer", "keyboard"])("does not open the workspace tooltip after closing the last tab via %s", async (input) => {
		useWorkspaceStore.setState({ previewTabs: [], activePreviewPath: null });
		useWorkspaceStore.getState().openStartPage();
		render(<><Tooltip label="Open workspace"><button className="inno-window-chrome-workspace-button">Workspace toggle</button></Tooltip><WorkspacePreviewTabs /></>);
		const tab = screen.getByRole("tab", { name: "workspaceStart.tab" });
		if (input === "pointer") fireEvent.click(tab.querySelector("[data-inno-tab-close]")!);
		else fireEvent.keyDown(tab, { key: "Delete" });
		const toggle = screen.getByRole("button", { name: "Workspace toggle" });
		await waitFor(() => expect(document.activeElement).toBe(toggle));
		expect(screen.queryByRole("tooltip")).toBeNull();
		// Suppress only restoration; normal subsequent hovering must still work.
		fireEvent.pointerMove(toggle, { pointerType: "mouse", clientX: 10, clientY: 10 });
		expect(await screen.findByRole("tooltip")).toBeTruthy();
	});

	it("includes the active conversation in the vertical tabs popover only in full mode", async () => {
		useSessionsStore.setState({
			currentSessionId: "s-conv",
			pendingNewSession: false,
			sessions: [{ id: "s-conv", name: "验证 Python 的 print 误区", hasTopic: true }] as ReturnType<typeof useSessionsStore.getState>["sessions"],
		});
		useAppStore.setState({ workspaceMode: "full" });
		useWorkspaceStore.setState({ activeSurface: "preview" });

		try {
			const { rerender } = render(<WorkspacePreviewTabs />);
			fireEvent.click(screen.getByRole("button", { name: "workspaceTabs.expandAll" }));

			const dialog = screen.getByRole("dialog", { name: "workspaceTabs.openTabs" });
			expect(dialog.querySelector(".inno-workspace-vertical-count")?.textContent).toBe("3");
			const conversationItem = Array.from(dialog.querySelectorAll<HTMLElement>(".inno-workspace-vertical-item"))
				.find((item) => item.textContent?.includes("验证 Python 的 print 误区"));
			expect(conversationItem).toBeTruthy();

			const filterInput = screen.getByLabelText("workspaceTabs.filterLabel");
			fireEvent.change(filterInput, { target: { value: "print" } });
			expect(dialog.querySelectorAll(".inno-workspace-vertical-item")).toHaveLength(1);
			fireEvent.change(filterInput, { target: { value: "" } });

			fireEvent.click(conversationItem!);
			expect(useWorkspaceStore.getState().activeSurface).toBe("conversation");
			await waitFor(() => expect(screen.queryByRole("dialog", { name: "workspaceTabs.openTabs" })).toBeNull());

			useAppStore.setState({ workspaceMode: "half" });
			rerender(<WorkspacePreviewTabs />);
			// Close and reopen because the popover stays mounted under Radix control.
			fireEvent.click(screen.getByRole("button", { name: "workspaceTabs.expandAll" }));
			const halfDialog = screen.getByRole("dialog", { name: "workspaceTabs.openTabs" });
			expect(halfDialog.querySelector(".inno-workspace-vertical-count")?.textContent).toBe("2");
			expect(halfDialog.textContent).not.toContain("验证 Python 的 print 误区");
		} finally {
			useSessionsStore.setState({ currentSessionId: null, sessions: [] });
		}
	});

	it("auto-groups only when opened with >= 7 tabs, freezes while open, and locks manual sort choices", async () => {
		const makeFileTab = (name: string) => ({
			path: name,
			name,
			isLoading: false,
			isEditing: false,
			isSaving: false,
			editBuffer: "",
			error: "",
			requestId: 1,
			file: { path: name, name, kind: "text" as const, mimeType: "text/plain", size: 1, updatedAt: "now", content: name },
		});
		useWorkspaceStore.setState({
			previewTabs: ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts"].map(makeFileTab),
			activePreviewPath: "a.ts",
		});

		const { rerender } = render(<WorkspacePreviewTabs />);
		fireEvent.click(screen.getByRole("button", { name: "workspaceTabs.expandAll" }));
		let dialog = screen.getByRole("dialog", { name: "workspaceTabs.openTabs" });
		// 6 tabs -> flat tab order without group headers.
		expect(dialog.querySelectorAll(".inno-workspace-vertical-group-label")).toHaveLength(0);
		expect(screen.getByRole("button", { name: "workspaceTabs.sortLabel" }).textContent).toContain("workspaceTabs.sortOrder");
		fireEvent.keyDown(dialog, { key: "Escape" });

		// 7 tabs -> auto-grouped by type when opened.
		act(() => {
			useWorkspaceStore.setState({
				previewTabs: ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts", "g.docx"].map(makeFileTab),
			});
		});
		rerender(<WorkspacePreviewTabs />);
		fireEvent.click(screen.getByRole("button", { name: "workspaceTabs.expandAll" }));
		dialog = screen.getByRole("dialog", { name: "workspaceTabs.openTabs" });
		expect(dialog.querySelectorAll(".inno-workspace-vertical-group-label")).toHaveLength(1);
		expect(screen.getByRole("button", { name: "workspaceTabs.sortLabel" }).textContent).toContain("workspaceTabs.sortGroup");

		// Closing down from 7 -> 6 while open keeps group headers stable until reopened.
		const closeButtons = dialog.querySelectorAll<HTMLButtonElement>(".inno-workspace-vertical-close");
		fireEvent.click(closeButtons[closeButtons.length - 1]);
		expect(dialog.querySelectorAll(".inno-workspace-vertical-item")).toHaveLength(6);
		expect(dialog.querySelectorAll(".inno-workspace-vertical-group-label")).toHaveLength(1);
		// Let any queued restoreFocusAfterClose rAF flush; it must not steal focus
		// back to the tab strip and dismiss the open switcher popover.
		await act(async () => {
			await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
		});
		expect(screen.getByRole("dialog", { name: "workspaceTabs.openTabs" })).toBeTruthy();

		// Reopen with 6 tabs -> auto returns to tab order.
		fireEvent.keyDown(dialog, { key: "Escape" });
		fireEvent.click(screen.getByRole("button", { name: "workspaceTabs.expandAll" }));
		dialog = screen.getByRole("dialog", { name: "workspaceTabs.openTabs" });
		expect(dialog.querySelectorAll(".inno-workspace-vertical-group-label")).toHaveLength(0);

		// Manually switch to "最近使用" -> locks preference even when reopening with 7 tabs.
		fireEvent.pointerDown(screen.getByRole("button", { name: "workspaceTabs.sortLabel" }), { button: 0, ctrlKey: false });
		const recentOption = await screen.findByRole("menuitemradio", { name: "workspaceTabs.sortRecent" });
		fireEvent.click(recentOption);
		await waitFor(() => {
			expect(screen.getByRole("button", { name: "workspaceTabs.sortLabel" }).textContent).toContain("workspaceTabs.sortRecent");
		});

		fireEvent.keyDown(dialog, { key: "Escape" });
		act(() => {
			useWorkspaceStore.setState({
				previewTabs: ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts", "f.ts", "g.docx"].map(makeFileTab),
			});
		});
		rerender(<WorkspacePreviewTabs />);
		fireEvent.click(screen.getByRole("button", { name: "workspaceTabs.expandAll" }));
		expect(screen.getByRole("button", { name: "workspaceTabs.sortLabel" }).textContent).toContain("workspaceTabs.sortRecent");
	});

	it("supports combobox arrow navigation, layered Escape, guarded Delete, and MRU ordering", async () => {
		render(<WorkspacePreviewTabs />);
		// Switch a.ts -> b.ts -> a.ts so b.ts is second most recent.
		fireEvent.click(screen.getByRole("tab", { name: "b.ts" }));
		fireEvent.click(screen.getByRole("tab", { name: "a.ts" }));

		fireEvent.click(screen.getByRole("button", { name: "workspaceTabs.expandAll" }));
		const input = screen.getByRole("combobox", { name: "workspaceTabs.filterLabel" }) as HTMLInputElement;
		expect(input.getAttribute("aria-expanded")).toBe("true");

		fireEvent.keyDown(input, { key: "ArrowDown" });
		const firstId = input.getAttribute("aria-activedescendant");
		expect(firstId).toBeTruthy();
		fireEvent.keyDown(input, { key: "ArrowDown" });
		expect(input.getAttribute("aria-activedescendant")).not.toBe(firstId);

		// Enter activates the highlighted second row (b.ts) and closes the dialog.
		fireEvent.keyDown(input, { key: "Enter" });
		expect(useWorkspaceStore.getState().activePreviewPath).toBe("b.ts");
		await waitFor(() => expect(screen.queryByRole("dialog", { name: "workspaceTabs.openTabs" })).toBeNull());

		// Reopen, type a query, verify Escape clears query first instead of closing.
		fireEvent.click(screen.getByRole("button", { name: "workspaceTabs.expandAll" }));
		const search = screen.getByRole("combobox", { name: "workspaceTabs.filterLabel" }) as HTMLInputElement;
		fireEvent.change(search, { target: { value: "zzz-no-match" } });
		expect(screen.getByText("workspaceTabs.noMatchingTabs")).toBeTruthy();
		fireEvent.keyDown(search, { key: "Escape" });
		expect(search.value).toBe("");
		expect(screen.getByRole("dialog", { name: "workspaceTabs.openTabs" })).toBeTruthy();

		// Guarded Delete: mid-string cursor does NOT close the highlighted tab.
		fireEvent.change(search, { target: { value: "a.ts" } });
		fireEvent.keyDown(search, { key: "ArrowDown" });
		search.setSelectionRange(1, 1);
		fireEvent.keyDown(search, { key: "Delete" });
		expect(useWorkspaceStore.getState().previewTabs).toHaveLength(2);

		// Cursor at end DOES close the highlighted tab.
		search.setSelectionRange(search.value.length, search.value.length);
		fireEvent.keyDown(search, { key: "Delete" });
		expect(useWorkspaceStore.getState().previewTabs.map((tab) => tab.path)).toEqual(["b.ts"]);
	});

	it("renders path/workspace subtitles for duplicates and highlights matches", () => {
		useWorkspacesStore.setState({
			workspaces: [
				{ id: "ws-1", name: "Alpha" },
				{ id: "ws-2", name: "Beta" },
			] as ReturnType<typeof useWorkspacesStore.getState>["workspaces"],
		});
		const base = useWorkspaceStore.getState().previewTabs[0];
		const tabs = [
			{ ...base, workspaceId: "ws-1", path: "docs/report.docx", name: "report.docx" },
			{ ...base, workspaceId: "ws-2", path: "notes/report.docx", name: "report.docx" },
		];
		useWorkspaceStore.setState({ previewTabs: tabs, activePreviewPath: previewTabKey(tabs[0]) });
		render(<WorkspacePreviewTabs />);
		fireEvent.click(screen.getByRole("button", { name: "workspaceTabs.expandAll" }));

		const dialog = screen.getByRole("dialog", { name: "workspaceTabs.openTabs" });
		const activeRow = dialog.querySelector<HTMLElement>('[role="option"][aria-selected="true"]');
		expect(activeRow).toBeTruthy();
		expect(activeRow?.className).not.toContain("bg-inno-accent-soft");
		expect(activeRow?.className).not.toContain("text-inno-accent");
		expect(activeRow?.querySelector("svg")).toBeTruthy();
		expect(dialog.textContent).toContain("Alpha / docs");
		expect(dialog.textContent).toContain("Beta / notes");

		const search = screen.getByRole("combobox", { name: "workspaceTabs.filterLabel" });
		fireEvent.change(search, { target: { value: "Beta" } });
		expect(dialog.querySelectorAll(".inno-workspace-vertical-item")).toHaveLength(1);
		expect(dialog.querySelector("mark")?.textContent).toBe("Beta");
	});

	it("auto-closes the tab switcher when the workspace collapses and stays closed when reopened", async () => {
		render(<WorkspacePreviewTabs />);
		fireEvent.click(screen.getByRole("button", { name: "workspaceTabs.expandAll" }));
		expect(screen.getByRole("dialog", { name: "workspaceTabs.openTabs" })).toBeTruthy();

		act(() => useAppStore.getState().setWorkspaceMode("collapsed"));
		await waitFor(() => expect(screen.queryByRole("dialog", { name: "workspaceTabs.openTabs" })).toBeNull());

		// Reopening the workspace panel must not pop the stale switcher back open.
		act(() => useAppStore.getState().setWorkspaceMode("half"));
		expect(screen.queryByRole("dialog", { name: "workspaceTabs.openTabs" })).toBeNull();
	});

	it("auto-closes the tab switcher when closing the last open tab collapses the workspace", async () => {
		const onlyTab = useWorkspaceStore.getState().previewTabs[0];
		useWorkspaceStore.setState({ previewTabs: [onlyTab], activePreviewPath: previewTabKey(onlyTab) });
		render(<WorkspacePreviewTabs />);

		fireEvent.click(screen.getByRole("button", { name: "workspaceTabs.expandAll" }));
		const dialog = screen.getByRole("dialog", { name: "workspaceTabs.openTabs" });
		const closeBtn = dialog.querySelector<HTMLButtonElement>(".inno-workspace-vertical-close")!;
		fireEvent.click(closeBtn);

		await waitFor(() => {
			expect(useAppStore.getState().workspaceMode).toBe("collapsed");
			expect(screen.queryByRole("dialog", { name: "workspaceTabs.openTabs" })).toBeNull();
		});
	});

	it("auto-closes the tab switcher and context menu when splitter resizing starts", async () => {
		const { rerender } = render(<WorkspacePreviewTabs resizing={false} />);
		fireEvent.click(screen.getByRole("button", { name: "workspaceTabs.expandAll" }));
		expect(screen.getByRole("dialog", { name: "workspaceTabs.openTabs" })).toBeTruthy();

		rerender(<WorkspacePreviewTabs resizing />);
		await waitFor(() => expect(screen.queryByRole("dialog", { name: "workspaceTabs.openTabs" })).toBeNull());

		rerender(<WorkspacePreviewTabs resizing={false} />);
		expect(screen.queryByRole("dialog", { name: "workspaceTabs.openTabs" })).toBeNull();

		fireEvent.contextMenu(screen.getByRole("tab", { name: "a.ts" }));
		expect(screen.getByRole("menu")).toBeTruthy();
		rerender(<WorkspacePreviewTabs resizing />);
		expect(screen.queryByRole("menu")).toBeNull();
	});
});

describe("Workspace preview tab context menu", () => {
	const threeTabs = ["a.ts", "b.ts", "c.ts"].map((path) => ({
		path, name: path, isLoading: false, isEditing: false, isSaving: false, editBuffer: "", error: "", requestId: 1,
		file: { path, name: path, kind: "text" as const, mimeType: "text/plain", size: 1, updatedAt: "now", content: path },
	}));

	beforeEach(() => {
		useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true);
		useWorkspaceStore.setState({
			previewTabs: threeTabs.map((tab) => ({ ...tab })),
			activePreviewPath: "b.ts",
			streamingPreview: null,
			selectFile: vi.fn(async () => undefined),
		});
	});

	afterEach(() => {
		cleanup();
		useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true);
		vi.restoreAllMocks();
	});

	it("closes other tabs from the context menu", () => {
		render(<WorkspacePreviewTabs />);
		fireEvent.contextMenu(screen.getByRole("tab", { name: "b.ts" }));
		fireEvent.click(screen.getByRole("menuitem", { name: "files.closeOtherTabs" }));
		expect(useWorkspaceStore.getState().previewTabs.map((tab) => tab.path)).toEqual(["b.ts"]);
		expect(useWorkspaceStore.getState().activePreviewPath).toBe("b.ts");
	});

	it("closes tabs to the right, reactivating the anchor when the active tab was closed", () => {
		useWorkspaceStore.setState({ activePreviewPath: "c.ts" });
		render(<WorkspacePreviewTabs />);
		fireEvent.contextMenu(screen.getByRole("tab", { name: "a.ts" }));
		fireEvent.click(screen.getByRole("menuitem", { name: "files.closeTabsToRight" }));
		expect(useWorkspaceStore.getState().previewTabs.map((tab) => tab.path)).toEqual(["a.ts"]);
		expect(useWorkspaceStore.getState().activePreviewPath).toBe("a.ts");
	});

	it("closes all tabs from the context menu and collapses the workspace", () => {
		const originalSetWorkspaceMode = useAppStore.getState().setWorkspaceMode;
		const collapse = vi.fn((mode, viewportWidth) => originalSetWorkspaceMode(mode, viewportWidth));
		useAppStore.setState({ setWorkspaceMode: collapse });
		try {
			render(<WorkspacePreviewTabs />);
			fireEvent.contextMenu(screen.getByRole("tab", { name: "c.ts" }));
			fireEvent.click(screen.getByRole("menuitem", { name: "files.closeAllTabs" }));
			expect(useWorkspaceStore.getState().previewTabs).toEqual([]);
			expect(useWorkspaceStore.getState().activePreviewPath).toBeNull();
			expect(collapse).toHaveBeenCalledWith("collapsed");
		} finally {
			useAppStore.setState({ setWorkspaceMode: originalSetWorkspaceMode });
		}
	});

	it("offers only close-all over the streaming tab without touching file tabs", () => {
		useWorkspaceStore.setState({
			streamingPreview: {
				id: "s1", title: "generated.ts", language: "ts", content: "x", status: "streaming", source: "assistant", createdAt: 0, updatedAt: 0,
			},
		});
		render(<WorkspacePreviewTabs />);
		fireEvent.contextMenu(screen.getByRole("tab", { name: "generated.ts" }));
		expect(screen.queryByRole("menuitem", { name: "files.closeOtherTabs" })).toBeNull();
		fireEvent.click(screen.getByRole("menuitem", { name: "files.closeAllTabs" }));
		expect(useWorkspaceStore.getState().previewTabs).toEqual([]);
		expect(useWorkspaceStore.getState().activePreviewPath).toBeNull();
		expect(useWorkspaceStore.getState().streamingPreview?.title).toBe("generated.ts");
	});

	it("defers tab-strip overflow measurement while window layout resizing is active", () => {
		const observers: Array<{ callback: ResizeObserverCallback; target: Element }> = [];
		const OriginalResizeObserver = globalThis.ResizeObserver;
		class MockResizeObserver {
			callback: ResizeObserverCallback;
			constructor(callback: ResizeObserverCallback) { this.callback = callback; }
			observe(target: Element) { observers.push({ callback: this.callback, target }); }
			unobserve() {}
			disconnect() {}
		}
		vi.stubGlobal("ResizeObserver", MockResizeObserver);
		vi.useFakeTimers();
		try {
			const { container } = render(<WorkspacePreviewTabs />);
			const strip = container.querySelector<HTMLElement>(".inno-workspace-tabs-strip")!;
			const scrollWidthSpy = vi.fn(() => 600);
			Object.defineProperty(strip, "clientWidth", { configurable: true, get: () => 200 });
			Object.defineProperty(strip, "scrollWidth", { configurable: true, get: scrollWidthSpy });

			document.body.setAttribute("data-window-layout-resizing", "");
			act(() => {
				for (const entry of observers) {
					if (entry.target === strip) entry.callback([], {} as ResizeObserver);
				}
			});
			expect(scrollWidthSpy).not.toHaveBeenCalled();

			document.body.removeAttribute("data-window-layout-resizing");
			act(() => {
				vi.advanceTimersByTime(150);
			});
			expect(scrollWidthSpy).toHaveBeenCalledTimes(1);
			expect(container.querySelector(".inno-workspace-tabs-strip.has-fade-right")).toBeTruthy();
		} finally {
			document.body.removeAttribute("data-window-layout-resizing");
			vi.useRealTimers();
			vi.stubGlobal("ResizeObserver", OriginalResizeObserver);
		}
	});

	it("prompts once via PromptHost when batch-closing multiple dirty tabs and preserves all tabs on cancel", async () => {
		const tabs = useWorkspaceStore.getState().previewTabs;
		useWorkspaceStore.setState({
			previewTabs: [
				{ ...tabs[0], isEditing: true, editBuffer: "dirty-a" },
				{ ...tabs[1], isEditing: true, editBuffer: "dirty-b" },
				tabs[2],
			],
		});
		const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(false);
		try {
			render(<><PromptHost /><WorkspacePreviewTabs /></>);
			fireEvent.contextMenu(screen.getByRole("tab", { name: "a.ts" }));
			fireEvent.click(screen.getByRole("menuitem", { name: "files.closeAllTabs" }));
			const cancelDialog = await screen.findByRole("alertdialog");
			expect(confirmSpy).not.toHaveBeenCalled();
			fireEvent.click(cancelDialog.querySelector("button")!);
			await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
			expect(useWorkspaceStore.getState().previewTabs).toHaveLength(3);

			fireEvent.contextMenu(screen.getByRole("tab", { name: "a.ts" }));
			fireEvent.click(screen.getByRole("menuitem", { name: "files.closeAllTabs" }));
			const confirmDialog = await screen.findByRole("alertdialog");
			const buttons = confirmDialog.querySelectorAll("button");
			fireEvent.click(buttons[buttons.length - 1]!);
			await waitFor(() => expect(useWorkspaceStore.getState().previewTabs).toEqual([]));
			expect(confirmSpy).not.toHaveBeenCalled();
		} finally {
			confirmSpy.mockRestore();
		}
	});

	it("omits numeric suffixes for a single btw or terminal tab and compacts numbers when tabs close", async () => {
		const translate = (key: string, options?: Record<string, unknown>) => {
			if (key === "btw.title") return "随便问问";
			if (key === "btw.tabLabel") return `随便问问 ${options?.number}`;
			if (key === "terminal.title") return "终端";
			if (key === "terminal.tabLabel") return `终端 ${options?.number}`;
			return key;
		};
		const tabA = { id: "b1", number: 1, draft: "", scrollTop: 0, exchanges: [] };
		const tabB = { id: "b2", number: 2, draft: "", scrollTop: 0, exchanges: [] };
		const asked = {
			id: "b0",
			number: 1,
			draft: "",
			scrollTop: 0,
			exchanges: [{ id: "e1", question: "为什么会变大", answer: "答", status: "done" as const }],
		};

		expect(formatBtwTabTitle(tabA, [tabA], translate)).toBe("随便问问");
		expect(formatBtwTabTitle(tabA, [tabA, tabB], translate)).toBe("随便问问 1");
		expect(formatBtwTabTitle(tabB, [tabA, tabB], translate)).toBe("随便问问 2");
		// One asked tab + one unasked tab -> the lone unasked tab omits the number.
		expect(formatBtwTabTitle(tabB, [asked, tabB], translate)).toBe("随便问问");
		expect(formatBtwTabTitle(asked, [asked, tabB], translate)).toBe("为什么会变大");

		expect(formatTerminalTabTitle({ number: 1 }, 1, translate)).toBe("终端");
		expect(formatTerminalTabTitle({ number: 1 }, 2, translate)).toBe("终端 1");
		expect(formatTerminalTabTitle({ number: 2 }, 2, translate)).toBe("终端 2");

		// Verify live WorkspacePreviewTabs transitions for single vs multi docked btw/terminal tabs.
		useWorkspaceStore.setState({ previewTabs: [], activePreviewPath: null });
		const btw1 = useBtwStore.getState().createTab(GLOBAL_BTW_SESSION_ID)!;
		useBtwStore.getState().setDocked(true, GLOBAL_BTW_SESSION_ID);
		const term1 = useTerminalStore.getState().createTab("docked")!;
		const { rerender } = render(<WorkspacePreviewTabs />);
		expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["btw.title", "terminal.title"]);

		act(() => {
			useBtwStore.getState().createTab(GLOBAL_BTW_SESSION_ID);
			useTerminalStore.getState().createTab("docked");
		});
		rerender(<WorkspacePreviewTabs />);
		expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
			"btw.tabLabel",
			"terminal.tabLabel",
			"btw.tabLabel",
			"terminal.tabLabel",
		]);

		await act(async () => {
			useBtwStore.getState().closeTab(GLOBAL_BTW_SESSION_ID, btw1);
			await useTerminalStore.getState().closeTab(term1);
		});
		rerender(<WorkspacePreviewTabs />);
		expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["btw.title", "terminal.title"]);
	});

	it("does not tear down ResizeObserver on streaming content chunks or repeated editBuffer keystrokes", () => {
		const observeSpy = vi.fn();
		const disconnectSpy = vi.fn();
		class MockResizeObserver {
			observe = observeSpy;
			disconnect = disconnectSpy;
			unobserve = vi.fn();
		}
		vi.stubGlobal("ResizeObserver", MockResizeObserver);

		useWorkspaceStore.getState().startStreamingPreview({
			id: "tool-stream-1",
			title: "Writing report.md",
			path: "report.md",
			language: "markdown",
			content: "chunk 1",
			stage: "streaming",
			source: "tool",
		});
		render(<WorkspacePreviewTabs />);
		expect(observeSpy).toHaveBeenCalledTimes(1);
		expect(disconnectSpy).not.toHaveBeenCalled();

		// 40ms streaming content updates must not recreate the tab strip ResizeObserver.
		act(() => {
			useWorkspaceStore.getState().updateStreamingPreview("tool-stream-1", { content: "chunk 1\nchunk 2" });
			useWorkspaceStore.getState().updateStreamingPreview("tool-stream-1", { content: "chunk 1\nchunk 2\nchunk 3" });
		});
		expect(observeSpy).toHaveBeenCalledTimes(1);
		expect(disconnectSpy).not.toHaveBeenCalled();

		// Repeated editBuffer keystrokes once dirty must not re-run tab strip observer setup either.
		act(() => {
			useWorkspaceStore.getState().startEditing();
			useWorkspaceStore.getState().updateEditBuffer("x");
			useWorkspaceStore.getState().updateEditBuffer("xy");
			useWorkspaceStore.getState().updateEditBuffer("xyz");
		});
		expect(observeSpy).toHaveBeenCalledTimes(1);
		expect(disconnectSpy).not.toHaveBeenCalled();
	});
});
