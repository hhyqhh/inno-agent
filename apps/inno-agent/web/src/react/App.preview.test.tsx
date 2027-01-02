import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithTooltipProvider as render } from "./test-utils.js";
import { useAppStore, WORKSPACE_WIDTH_STORAGE_KEY } from "../stores/app-store.js";
import { useSessionsStore } from "../stores/sessions-store.js";
import { useWorkspacesStore } from "../stores/workspaces-store.js";
import { getActivePreviewTab, previewTabKey, useWorkspaceStore } from "../stores/workspace-store.js";
import * as workspaceApi from "../api/workspace.js";
import { useSettingsStore } from "../stores/settings-store.js";
import type { SearchResult } from "../../../src/shared/search.js";
import type { ChatCenter } from "./ChatCenter.js";
import { DesktopWorkbench } from "./DesktopWorkbench.js";

const mocks = vi.hoisted(() => ({ ensure: vi.fn(), chatRenders: vi.fn(), wsRenders: vi.fn() }));
vi.mock("../stores/window-expansion.js", () => ({
	ensureWindowForPanel: mocks.ensure,
	isProgrammaticWindowExpanding: () => false,
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("./ChatCenter.js", async () => {
	const { memo } = await import("react");
	const { WelcomeIntroContext } = await import("./chat/ChatWelcome.js");
	return {
		ChatCenter: memo(({ searchTarget }: import("react").ComponentProps<typeof ChatCenter>) => {
			mocks.chatRenders();
			return <WelcomeIntroContext.Consumer>
				{(ready) => <output data-testid="chat-search-target" data-intro={ready}>{searchTarget?.entryId}</output>}
			</WelcomeIntroContext.Consumer>;
		}),
	};
});
vi.mock("./FeaturePage.js", () => ({ FeaturePage: () => null }));
vi.mock("./WorkspacePanel.js", async () => {
	const { memo } = await import("react");
	return {
		WorkspacePanel: memo(({ showFileTree, merged }: { showFileTree?: boolean; merged?: boolean }) => {
			mocks.wsRenders();
			return <div data-testid="workspace-panel" className={merged ? "workspace-panel--merged" : undefined} data-file-tree={showFileTree} data-merged={merged} />;
		}),
	};
});
vi.mock("./WorkspacePreviewTabs.js", async (importOriginal) => ({
	...await importOriginal<typeof import("./WorkspacePreviewTabs.js")>(),
	WorkspacePreviewTabs: ({ resizing }: { resizing: boolean }) => <output data-testid="tabs-resizing">{String(resizing)}</output>,
}));
vi.mock("./DesktopWindowChrome.js", () => ({
	DesktopWindowChrome: ({ onToggleSidebar, onToggleWorkspace, onNewChat, showNewChatControl, sidebarCollapsed, workspaceTabs }: { onToggleSidebar: () => void; onToggleWorkspace: () => void; onNewChat: () => void; showNewChatControl: boolean; sidebarCollapsed: boolean; workspaceTabs: import("react").ReactNode }) =>
		<div className="inno-window-chrome"><button onClick={onToggleSidebar} aria-expanded={!sidebarCollapsed}>Toggle sidebar</button>{showNewChatControl ? <button onClick={onNewChat}>New chat</button> : null}<button onClick={onToggleWorkspace}>Toggle workspace</button>{workspaceTabs}</div>,
}));
vi.mock("./SearchPanel.js", () => ({
	SearchPanel: ({ onNavigate }: { onNavigate: (result: SearchResult) => Promise<void> }) => (
		<div role="dialog" aria-label="Global search">
			<button onClick={() => void onNavigate({ id: "history", category: "conversation", title: "Chat", subtitle: "", snippet: "", sessionId: "current.jsonl", entryId: "older-entry", query: "history" })}>History hit</button>
			{["owner-a", "owner-b"].map((workspaceId) =>
				<button key={workspaceId} onClick={() => void onNavigate({ id: workspaceId, category: "file", title: "notes.txt", subtitle: workspaceId, snippet: "", workspaceId, path: "notes.txt" })}>{workspaceId}</button>
			)}
		</div>
	),
}));
vi.mock("./SessionSidebar.js", () => ({
	startNewChat: vi.fn(),
	SessionSidebar: ({ chatContent, workspaceContent, overlayOpen, onDismissOverlay, onPreviewFile, onResizingChange, onSidebarViewChange }: import("react").ComponentProps<typeof import("./SessionSidebar.js").SessionSidebar>) => {
		const mode = useAppStore((s) => s.workspaceMode);
		const surface = useWorkspaceStore((s) => s.activeSurface);
		return <>
			<output data-testid="sidebar-overlay-open">{String(Boolean(overlayOpen))}</output>
			<button onClick={() => onDismissOverlay?.()}>Dismiss sidebar overlay</button>
			<button onClick={() => onSidebarViewChange?.("files")}>Show sidebar files</button>
			<button onClick={() => onSidebarViewChange?.("messages")}>Show sidebar messages</button>
			<button onClick={() => void onPreviewFile(560)}>Open file</button>
			<button onClick={() => onResizingChange?.(true)}>Start sidebar drag</button>
			<button onClick={() => onResizingChange?.(false)}>End sidebar drag</button>
			<DesktopWorkbench mode={mode} conversationActive={surface === "conversation"} chatContent={chatContent} workspaceContent={workspaceContent} />
		</>;
	},
}));
import { App } from "./App.js";

const previous = {
	sidebarWidth: useAppStore.getState().sidebarWidth,
	sidebarCollapsed: useAppStore.getState().sidebarCollapsed,
	workspaceMode: useAppStore.getState().workspaceMode,
	workspaceWidth: useAppStore.getState().workspaceWidth,
	page: useAppStore.getState().page,
};
const previousWorkspace = {
	previewTabs: useWorkspaceStore.getState().previewTabs,
	activePreviewPath: useWorkspaceStore.getState().activePreviewPath,
	activeSurface: useWorkspaceStore.getState().activeSurface,
};

beforeEach(() => {
	useSessionsStore.setState(useSessionsStore.getInitialState(), true);
	useSessionsStore.setState({ load: vi.fn(async () => undefined) });
	useWorkspacesStore.setState({ load: vi.fn(async () => undefined) });
	useSettingsStore.setState(useSettingsStore.getInitialState(), true);
	useSettingsStore.setState({ load: vi.fn(async () => undefined) });
	vi.stubGlobal("innerWidth", 612);
	vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
	useAppStore.setState({
		sidebarCollapsed: true,
		workspaceMode: "collapsed",
		workspaceWidth: 520,
		page: "chat",
	});
	useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true);
	useWorkspaceStore.setState({
		previewTabs: [],
		activePreviewPath: null,
		activeSurface: "preview",
	});
	mocks.ensure.mockReset();
});
afterEach(() => {
	cleanup();
	useSessionsStore.setState(useSessionsStore.getInitialState(), true);
	useSettingsStore.setState(useSettingsStore.getInitialState(), true);
	useAppStore.setState(previous);
	useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true);
	useWorkspaceStore.setState(previousWorkspace);
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

it("replays the welcome entrance on each return without remounting the chat", () => {
	render(<App />);
	const home = screen.getByTestId("chat-search-target");
	mocks.chatRenders.mockClear();
	expect(home.dataset.intro).toBe("true");
	for (const page of ["notebook", "skills"] as const) {
		act(() => useAppStore.getState().setPage(page, "none"));
		expect(home.isConnected).toBe(true);
		expect(home.dataset.intro).toBe("false");
		act(() => useAppStore.getState().setPage("chat", "none"));
		expect(screen.getByTestId("chat-search-target")).toBe(home);
		expect(home.dataset.intro).toBe("true");
	}
	expect(mocks.chatRenders).not.toHaveBeenCalled();
});

it("keeps the welcome trigger inactive when navigating back to a conversation", () => {
	useSessionsStore.setState({ currentSessionId: "current.jsonl", pendingNewSession: false });
	render(<App />);
	const chat = screen.getByTestId("chat-search-target");
	mocks.chatRenders.mockClear();
	act(() => useAppStore.getState().setPage("skills", "none"));
	act(() => useAppStore.getState().setPage("chat", "none"));
	expect(screen.getByTestId("chat-search-target")).toBe(chat);
	expect(chat.dataset.intro).toBe("false");
	expect(mocks.chatRenders).not.toHaveBeenCalled();
});

it("routes a search hit to the open chat without reloading its session", () => {
	const previousSession = useSessionsStore.getState().currentSessionId;
	const openSession = vi.fn(async () => undefined);
	useSessionsStore.setState({ currentSessionId: "current.jsonl", openSession });
	let navigate!: (result: SearchResult) => void;
	vi.stubGlobal("innoDesktop", { onSearchNavigation: (handler: (result: SearchResult) => void) => { navigate = handler; return () => {}; } });
	try {
		render(<App />);
		act(() => navigate({
			id: "search-result", category: "conversation", title: "Chat", subtitle: "", snippet: "",
			sessionId: "current.jsonl", entryId: "older-entry",
		}));
		expect(openSession).not.toHaveBeenCalled();
		expect(screen.getByTestId("chat-search-target").textContent).toBe("older-entry");
	} finally {
		useSessionsStore.setState({ currentSessionId: previousSession });
	}
});

describe.each(["light", "dark"])("sidebar scrim in the %s theme", (theme) => {
	beforeEach(() => {
		const previousTheme = document.documentElement.getAttribute("data-theme");
		document.documentElement.setAttribute("data-theme", theme);
		return () => {
			if (previousTheme === null) document.documentElement.removeAttribute("data-theme");
			else document.documentElement.setAttribute("data-theme", previousTheme);
		};
	});

	it.each([612, 856, 960])("keeps the Electron sidebar unobstructed at %ipx", async (width) => {
		vi.stubGlobal("innerWidth", width);
		vi.stubGlobal("innoDesktop", { onSearchNavigation: () => () => {} });
		mocks.ensure.mockResolvedValue("ready");
		const { container } = render(<App />);
		fireEvent.click(screen.getByRole("button", { name: "Toggle sidebar" }));
		await waitFor(() => expect(useAppStore.getState().sidebarCollapsed).toBe(false));
		expect(container.querySelector(".app-layout-scrim")).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Toggle sidebar" }));
		expect(useAppStore.getState().sidebarCollapsed).toBe(true);
	});

	it("keeps tap-to-dismiss on the narrow browser drawer", async () => {
		vi.stubGlobal("innoDesktop", undefined);
		mocks.ensure.mockResolvedValue("ready");
		const { container } = render(<App />);
		expect(container.querySelector(".app-layout-scrim")).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Toggle sidebar" }));
		await waitFor(() => expect(useAppStore.getState().sidebarCollapsed).toBe(false));
		const scrim = container.querySelector(".app-layout-scrim");
		expect(scrim).not.toBeNull();
		fireEvent.click(scrim!);
		expect(useAppStore.getState().sidebarCollapsed).toBe(true);
		expect(container.querySelector(".app-layout-scrim")).toBeNull();
	});
});

it("suspends tab animations for the entire sidebar drag", () => {
	vi.stubGlobal("innoDesktop", { onSearchNavigation: () => () => {} });
	// App reconciles empty open workspaces to collapsed on mount, so open a tab first.
	useWorkspaceStore.getState().openStartPage();
	useAppStore.setState({ workspaceMode: "full" });
	render(<App />);
	// The top track's animation suspension is CSS-owned (see app.css.test.ts);
	// the JS-side Motion projection lives in the tabs row.
	expect(screen.getByTestId("tabs-resizing").textContent).toBe("false");
	fireEvent.click(screen.getByRole("button", { name: "Start sidebar drag" }));
	expect(screen.getByTestId("tabs-resizing").textContent).toBe("true");
	act(() => useAppStore.getState().setSidebarWidth(useAppStore.getState().sidebarWidth + 32));
	expect(screen.getByTestId("tabs-resizing").textContent).toBe("true");
	fireEvent.click(screen.getByRole("button", { name: "End sidebar drag" }));
	expect(screen.getByTestId("tabs-resizing").textContent).toBe("false");
});

describe("opening a file from a minimum-width window", () => {
	it("expands Electron before opening a split preview without persisting the auto-open width", async () => {
		vi.stubGlobal("innoDesktop", { onSearchNavigation: () => () => {} });
		const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
		mocks.ensure.mockImplementation(async () => { vi.stubGlobal("innerWidth", 1172); return "ready"; });
		render(<App />);
		fireEvent.click(screen.getByRole("button", { name: "Open file" }));
		await waitFor(() => expect(useAppStore.getState().workspaceMode).toBe("half"));
		expect(mocks.ensure).toHaveBeenCalledExactlyOnceWith(
			"right",
			560,
			"half",
			expect.objectContaining({ onExpansionStart: expect.any(Function) }),
		);
		expect(useAppStore.getState().workspaceWidth).toBe(560);
		expect(setItemSpy).not.toHaveBeenCalledWith(WORKSPACE_WIDTH_STORAGE_KEY, expect.anything());
	});

	it("locks chat width to workbench content-box during native right expansion with zero post-expansion shift", async () => {
		vi.stubGlobal("innoDesktop", { onSearchNavigation: () => () => {} });
		let releaseExpansion!: (value: "ready") => void;
		const captured: { layout: HTMLElement | null; chatWidth: string; splitLeft: string } = {
			layout: null,
			chatWidth: "",
			splitLeft: "",
		};
		mocks.ensure.mockImplementation((_side, _width, _mode, options?: { onExpansionStart?: (plan: { side: "right"; additionalWidth: number; targetViewportWidth: number }) => void }) => {
			options?.onExpansionStart?.({ side: "right", additionalWidth: 560, targetViewportWidth: 1172 });
			const layout = document.querySelector<HTMLElement>(".app-layout");
			captured.layout = layout;
			captured.chatWidth = layout?.style.getPropertyValue("--inno-expanding-chat-w") ?? "";
			captured.splitLeft = layout?.style.getPropertyValue("--inno-expanding-split-left") ?? "";
			return new Promise((resolve) => {
				releaseExpansion = (val) => {
					vi.stubGlobal("innerWidth", 1172);
					resolve(val);
				};
			});
		});
		const { container } = render(<App />);
		const workbench = container.querySelector<HTMLElement>(".inno-desktop-workbench")!;
		// Simulate border-box (428px) vs content-box excluding 1px border-left (427px).
		vi.spyOn(workbench, "getBoundingClientRect").mockReturnValue(new DOMRect(52, 44, 428, 756));
		vi.spyOn(workbench, "clientWidth", "get").mockReturnValue(427);
		fireEvent.click(screen.getByRole("button", { name: "Open file" }));
		await waitFor(() => expect(captured.layout?.getAttribute("data-window-expanding")).toBe("right"));
		expect(useAppStore.getState().workspaceMode).toBe("half");
		expect(captured.chatWidth).toBe("427px");
		expect(captured.splitLeft).toBe("612px");

		act(() => releaseExpansion("ready"));
		await waitFor(() => expect(container.querySelector(".app-layout")?.hasAttribute("data-window-expanding")).toBe(false));
	});

	it("skips right-expansion lock when native growth is narrower than the full workspace width", async () => {
		vi.stubGlobal("innoDesktop", { onSearchNavigation: () => () => {} });
		const captured: { expandingAttr: string | null } = { expandingAttr: null };
		mocks.ensure.mockImplementation((_side, _width, _mode, options?: { onExpansionStart?: (plan: { side: "right"; additionalWidth: number; targetViewportWidth: number }) => void }) => {
			// Even 1px short of the full 560px workspace must not lock chat to a wider width.
			options?.onExpansionStart?.({ side: "right", additionalWidth: 559, targetViewportWidth: 1172 });
			captured.expandingAttr = document.querySelector<HTMLElement>(".app-layout")?.getAttribute("data-window-expanding") ?? null;
			vi.stubGlobal("innerWidth", 1172);
			return Promise.resolve("ready" as const);
		});
		render(<App />);
		fireEvent.click(screen.getByRole("button", { name: "Open file" }));
		await waitFor(() => expect(useAppStore.getState().workspaceMode).toBe("half"));
		expect(captured.expandingAttr).toBeNull();
	});

	it("still opens a readable overlay if Electron cannot expand", async () => {
		vi.stubGlobal("innoDesktop", { onSearchNavigation: () => () => {} });
		mocks.ensure.mockResolvedValue("unavailable");
		render(<App />);
		fireEvent.click(screen.getByRole("button", { name: "Open file" }));
		await waitFor(() => expect(useAppStore.getState().workspaceMode).toBe("full"));
		expect(mocks.ensure).toHaveBeenCalledOnce();
	});

	it("keeps the narrow browser overlay without requesting native expansion", async () => {
		vi.stubGlobal("innoDesktop", undefined);
		render(<App />);
		fireEvent.click(screen.getByRole("button", { name: "Open file" }));
		await waitFor(() => expect(useAppStore.getState().workspaceMode).toBe("full"));
		expect(mocks.ensure).not.toHaveBeenCalled();
	});
});

describe("browser fullscreen workspace", () => {
	beforeEach(() => {
		vi.stubGlobal("innoDesktop", undefined);
		vi.stubGlobal("innerWidth", 1500);
	});

	it("switches between the preview and the same mounted conversation", () => {
		const previousSession = useSessionsStore.getState().currentSessionId;
		const previousSurface = useWorkspaceStore.getState().activeSurface;
		useSessionsStore.setState({ currentSessionId: "current.jsonl", pendingNewSession: false });
		useWorkspaceStore.getState().openStartPage();
		useAppStore.setState({ workspaceMode: "full" });
		useWorkspaceStore.getState().setActiveSurface("preview");
		try {
			const { container } = render(<App />);
			const conversation = container.querySelector("#workspace-conversation-panel")!;
			expect(conversation.hasAttribute("inert")).toBe(true);

			act(() => useWorkspaceStore.getState().setActiveSurface("conversation"));
			expect(screen.getByRole("tabpanel")).toBe(conversation);
			expect(conversation.hasAttribute("inert")).toBe(false);

			act(() => useWorkspaceStore.getState().setActiveSurface("preview"));
			expect(conversation.hasAttribute("inert")).toBe(true);
			expect(conversation.isConnected).toBe(true);
		} finally {
			useSessionsStore.setState({ currentSessionId: previousSession });
			useWorkspaceStore.getState().setActiveSurface(previousSurface);
		}
	});

	it("handles Ctrl+K before the focused editor can use the key", async () => {
		const { container } = render(<App />);
		const editor = document.createElement("textarea");
		container.appendChild(editor);
		const editorCommand = vi.fn((event: KeyboardEvent) => event.preventDefault());
		editor.addEventListener("keydown", editorCommand);
		editor.focus();

		fireEvent.keyDown(editor, { key: "k", ctrlKey: true });
		expect(await screen.findByRole("dialog", { name: "Global search" })).toBeTruthy();
		expect(editorCommand).not.toHaveBeenCalled();
	});

	it("reveals the historical search hit above the fullscreen preview", async () => {
		const previousSession = useSessionsStore.getState().currentSessionId;
		const previousSurface = useWorkspaceStore.getState().activeSurface;
		const openSession = vi.fn(async () => undefined);
		useSessionsStore.setState({ currentSessionId: "current.jsonl", openSession });
		useWorkspaceStore.getState().openStartPage();
		useAppStore.setState({ workspaceMode: "full" });
		useWorkspaceStore.getState().setActiveSurface("preview");
		try {
			const { container } = render(<App />);
			const conversation = container.querySelector("#workspace-conversation-panel")!;
			expect(conversation.hasAttribute("inert")).toBe(true);
			fireEvent.keyDown(window, { key: "k", metaKey: true });
			fireEvent.click(await screen.findByRole("button", { name: "History hit" }));
			expect(screen.queryByRole("dialog", { name: "Global search" })).toBeNull();
			expect(conversation.hasAttribute("inert")).toBe(false);
			expect(screen.getByTestId("chat-search-target").textContent).toBe("older-entry");
			expect(openSession).not.toHaveBeenCalled();
		} finally {
			useSessionsStore.setState({ currentSessionId: previousSession });
			useWorkspaceStore.getState().setActiveSurface(previousSurface);
		}
	});

	it("keeps same-named search hits in their own tabs while an earlier tree loads", async () => {
		const saved = {
			previewTabs: useWorkspaceStore.getState().previewTabs,
			activePreviewPath: useWorkspaceStore.getState().activePreviewPath,
			activeWorkspaceId: useWorkspaceStore.getState().activeWorkspaceId,
			activeSurface: useWorkspaceStore.getState().activeSurface,
		};
		const file = { name: "notes.txt", path: "notes.txt", kind: "text" as const, mimeType: "text/plain", updatedAt: "now", size: 1, content: "Original" };
		const draft = { name: file.name, path: file.path, workspaceId: "draft-owner", file, isLoading: false, isEditing: true, editBuffer: "Unsaved", isSaving: false, error: "", requestId: 0 };
		let finishFirstTree!: () => void;
		const loadTree = vi.fn<() => Promise<void>>()
			.mockImplementationOnce(() => new Promise<void>((resolve) => { finishFirstTree = resolve; }))
			.mockResolvedValue(undefined);
		useWorkspaceStore.setState({
			previewTabs: [draft],
			activeWorkspaceId: "draft-owner",
			activePreviewPath: previewTabKey(draft),
			loadTree,
		});
		const readFile = vi.spyOn(workspaceApi, "getWorkspaceFile").mockImplementation(async (_path, owner) => ({ ...file, content: owner }));
		useAppStore.setState({ workspaceMode: "full" });
		try {
			render(<App />);
			for (const owner of ["owner-a", "owner-b"]) {
				fireEvent.keyDown(window, { key: "k", ctrlKey: true });
				fireEvent.click(await screen.findByRole("button", { name: owner }));
				await waitFor(() => expect(getActivePreviewTab(useWorkspaceStore.getState())?.file?.content).toBe(owner));
			}
			await act(async () => { finishFirstTree(); });
			expect(readFile.mock.calls).toEqual([["notes.txt", "owner-a"], ["notes.txt", "owner-b"]]);
			expect(useWorkspaceStore.getState().previewTabs.map((item) => item.workspaceId)).toEqual(["draft-owner", "owner-a", "owner-b"]);
			expect(getActivePreviewTab(useWorkspaceStore.getState())?.workspaceId ?? null).toBe("owner-b");
			act(() => useWorkspaceStore.getState().activatePreview(previewTabKey(draft)));
			expect(getActivePreviewTab(useWorkspaceStore.getState())?.editBuffer).toBe("Unsaved");
		} finally {
			useWorkspaceStore.setState(saved);
		}
	});

	it("keeps the mounted conversation and preview when the browser switches between rail and drawer", () => {
		useWorkspaceStore.getState().openStartPage();
		useAppStore.setState({ workspaceMode: "half" });
		const { container } = render(<App />);
		const layout = container.querySelector(".app-layout")!;
		const conversation = container.querySelector("#workspace-conversation-panel")!;
		const preview = screen.getByTestId("workspace-panel");
		expect(layout.classList.contains("app-layout--browser-workbench")).toBe(true);
		expect(layout.classList.contains("app-layout--workspace-half")).toBe(true);
		expect(preview.dataset.fileTree).toBe("false");
		expect(preview.dataset.merged).toBe("true");

		act(() => { vi.stubGlobal("innerWidth", 960); fireEvent.resize(window); });
		expect(useAppStore.getState().workspaceMode).toBe("full");
		expect(layout.classList.contains("app-layout--browser-workbench")).toBe(false);
		expect(layout.classList.contains("app-layout--workspace-full")).toBe(true);
		expect(preview.dataset.fileTree).toBe("true");
		expect(preview.dataset.merged).toBe("false");

		act(() => { vi.stubGlobal("innerWidth", 961); fireEvent.resize(window); });
		expect(layout.classList.contains("app-layout--browser-workbench")).toBe(true);
		expect(container.querySelector("#workspace-conversation-panel")).toBe(conversation);
		expect(screen.getByTestId("workspace-panel")).toBe(preview);
		expect(preview.dataset.fileTree).toBe("false");
		expect(mocks.ensure).not.toHaveBeenCalled();
	});
});

describe("fitting an existing preview while the desktop window shrinks", () => {
	it.each(["light", "dark"])("uses the preview minimum instead of the browser breakpoint (%s)", (theme) => {
		const previousTheme = document.documentElement.getAttribute("data-theme");
		document.documentElement.setAttribute("data-theme", theme);
		try {
			vi.stubGlobal("innoDesktop", { onSearchNavigation: () => () => {} });
			vi.stubGlobal("innerWidth", 1200);
			useWorkspaceStore.getState().openStartPage();
			useAppStore.setState({ workspaceMode: "half" });
			render(<App />);
			for (const [width, mode, previewWidth] of [
				[831, "half", 351], [803, "half", 323], [771, "quarter", 291],
				[729, "quarter", 249], [728, "quarter", 248], [720, "quarter", 240],
			] as const) {
				act(() => { vi.stubGlobal("innerWidth", width); fireEvent.resize(window); });
				expect(useAppStore.getState().workspaceMode).toBe(mode);
				expect(useAppStore.getState().workspaceWidth).toBe(previewWidth);
			}
			act(() => { vi.stubGlobal("innerWidth", 719); fireEvent.resize(window); });
			expect(useAppStore.getState().workspaceMode).toBe("collapsed");
		} finally {
			if (previousTheme === null) document.documentElement.removeAttribute("data-theme");
			else document.documentElement.setAttribute("data-theme", previousTheme);
		}
	});

	it("recovers the document width on fast reversals and commits the final narrow split once", () => {
		vi.useFakeTimers();
		try {
			vi.stubGlobal("innoDesktop", { onSearchNavigation: () => () => {} });
			vi.stubGlobal("innerWidth", 1200);
			useWorkspaceStore.getState().openStartPage();
			useAppStore.setState({ workspaceMode: "half", workspaceWidth: 520 });
			const { container } = render(<App />);
			const layout = container.querySelector<HTMLElement>(".app-layout")!;
			const panel = container.querySelector<HTMLElement>(".workspace-panel--merged")!;
			const pdf = document.createElement("div");
			pdf.className = "inno-pdf-scroll";
			panel.append(pdf);
			for (const width of [735, 1200, 780, 960, 728]) {
				act(() => {
					vi.stubGlobal("innerWidth", width);
					fireEvent.resize(window);
				});
				expect(panel.style.getPropertyValue("--inno-workspace-live-width")).toBe(`${Math.min(width - 480, 520)}px`);
				expect(useAppStore.getState()).toMatchObject({ workspaceMode: "half", workspaceWidth: 520 });
			}
			act(() => { vi.advanceTimersByTime(100); });
			expect(useAppStore.getState()).toMatchObject({ workspaceMode: "quarter", workspaceWidth: 248 });
			expect(layout.style.getPropertyValue("--inno-workspace-width")).toBe("248px");
			expect(panel.style.getPropertyValue("--inno-workspace-live-width")).toBe("");
		} finally {
			vi.useRealTimers();
		}
	});

	it("updates non-inheriting --inno-workspace-live-width during window resize and commits --inno-workspace-width on settle without re-rendering", () => {
		vi.useFakeTimers();
		vi.stubGlobal("innoDesktop", { onSearchNavigation: () => () => {} });
		vi.stubGlobal("innerWidth", 1200);
		useWorkspaceStore.getState().openStartPage();
		useAppStore.setState({ workspaceMode: "half" });
		const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
		try {
			const { container } = render(<App />);
			const layout = container.querySelector<HTMLElement>(".app-layout")!;
			const workbench = container.querySelector<HTMLElement>(".inno-desktop-workbench")!;
			const panel = container.querySelector<HTMLElement>(".workspace-panel--merged")!;
			const chat = container.querySelector<HTMLElement>(".inno-desktop-chat-content")!;
			const chrome = layout.querySelector<HTMLElement>(":scope > .inno-window-chrome")!;
			const initialRootWidth = layout.style.getPropertyValue("--inno-workspace-width");
			const initialReservedWidth = workbench.style.getPropertyValue("--inno-chat-reserved-width");
			mocks.chatRenders.mockClear();
			mocks.wsRenders.mockClear();
			setItemSpy.mockClear();

			for (const [width, expectedCssWidth] of [
				[903, "423px"],
				[863, "383px"],
				[831, "351px"],
				[803, "323px"],
			] as const) {
				act(() => {
					vi.stubGlobal("innerWidth", width);
					fireEvent.resize(window);
				});
				expect(layout.style.getPropertyValue("--inno-workspace-width")).toBe(initialRootWidth);
				expect(workbench.style.getPropertyValue("--inno-chat-reserved-width")).toBe(initialReservedWidth);
				expect(panel.style.getPropertyValue("--inno-workspace-live-width")).toBe(expectedCssWidth);
				expect(chat.style.getPropertyValue("--inno-workspace-live-width")).toBe(expectedCssWidth);
				expect(chrome.style.getPropertyValue("--inno-workspace-live-width")).toBe(expectedCssWidth);
			}

			expect(mocks.chatRenders).not.toHaveBeenCalled();
			expect(mocks.wsRenders).not.toHaveBeenCalled();
			expect(setItemSpy).not.toHaveBeenCalled();

			// Crossing from half -> quarter updates mode once; subsequent quarter shrinks keep 0 re-renders.
			act(() => {
				vi.stubGlobal("innerWidth", 783);
				fireEvent.resize(window);
			});
			expect(useAppStore.getState().workspaceMode).toBe("quarter");
			const quarterStartWsRenders = mocks.wsRenders.mock.calls.length;
			for (const [width, expectedCssWidth] of [
				[763, "283px"],
				[728, "248px"],
			] as const) {
				act(() => {
					vi.stubGlobal("innerWidth", width);
					fireEvent.resize(window);
				});
				expect(panel.style.getPropertyValue("--inno-workspace-live-width")).toBe(expectedCssWidth);
				expect(chat.style.getPropertyValue("--inno-workspace-live-width")).toBe(expectedCssWidth);
				expect(chrome.style.getPropertyValue("--inno-workspace-live-width")).toBe(expectedCssWidth);
			}
			expect(mocks.chatRenders).not.toHaveBeenCalled();
			expect(mocks.wsRenders).toHaveBeenCalledTimes(quarterStartWsRenders);
			expect(setItemSpy).not.toHaveBeenCalled();

			// Once window resize settles (100ms), root/workbench vars commit and live overrides clear.
			act(() => {
				vi.advanceTimersByTime(100);
			});
			expect(layout.style.getPropertyValue("--inno-workspace-width")).toBe("248px");
			expect(workbench.style.getPropertyValue("--inno-chat-reserved-width")).toBe("248px");
			expect(panel.style.getPropertyValue("--inno-workspace-live-width")).toBe("");
			expect(chat.style.getPropertyValue("--inno-workspace-live-width")).toBe("");
			expect(chrome.style.getPropertyValue("--inno-workspace-live-width")).toBe("");

			act(() => {
				vi.advanceTimersByTime(120);
			});
			expect(setItemSpy).toHaveBeenCalledTimes(1);
			expect(setItemSpy).toHaveBeenCalledWith(WORKSPACE_WIDTH_STORAGE_KEY, "248");
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("narrow-window direct panel mode on desktop", () => {
	it("opens the left sidebar as a dismissible overlay and the right workspace full-width without expanding the window", () => {
		const previousSettings = useSettingsStore.getState().settings;
		useSettingsStore.setState({
			settings: {
				ui: { theme: "light", closeBehavior: "ask", mathSingleDollar: false, narrowWindowPanelMode: "direct" },
			} as typeof previousSettings,
		});
		vi.stubGlobal("innoDesktop", { onSearchNavigation: () => () => {} });
		vi.stubGlobal("innerWidth", 612);
		try {
			const { container } = render(<App />);
			const sidebarButton = screen.getByRole("button", { name: "Toggle sidebar" });
			const workspaceButton = screen.getByRole("button", { name: "Toggle workspace" });

			// Narrow window -> sidebar opens as floating overlay with scrim, no window expansion.
			fireEvent.click(sidebarButton);
			expect(mocks.ensure).not.toHaveBeenCalled();
			expect(useAppStore.getState().sidebarCollapsed).toBe(true);
			expect(screen.getByTestId("sidebar-overlay-open").textContent).toBe("true");
			expect(sidebarButton.getAttribute("aria-expanded")).toBe("true");
			const scrim = container.querySelector(".app-layout-desktop-sidebar-scrim");
			expect(scrim).not.toBeNull();

			// Clicking the scrim dismisses the overlay.
			fireEvent.click(scrim!);
			expect(screen.getByTestId("sidebar-overlay-open").textContent).toBe("false");
			expect(container.querySelector(".app-layout-desktop-sidebar-scrim")).toBeNull();

			// Narrow window -> right workspace opens directly in full-width mode without expanding.
			fireEvent.click(workspaceButton);
			expect(mocks.ensure).not.toHaveBeenCalled();
			expect(useAppStore.getState().workspaceMode).toBe("full");

			// Clicking workspace again collapses it cleanly.
			fireEvent.click(workspaceButton);
			expect(useAppStore.getState().workspaceMode).toBe("collapsed");
		} finally {
			useSettingsStore.setState({ settings: previousSettings });
		}
	});
});

it("preserves a user-narrowed workspace width instead of snapping back to the default when reopened", async () => {
	vi.stubGlobal("innerWidth", 1200);
	mocks.ensure.mockResolvedValue("ready");
	useAppStore.setState({ workspaceMode: "collapsed", workspaceWidth: 360 });
	render(<App />);
	fireEvent.click(screen.getByRole("button", { name: "Toggle workspace" }));
	await waitFor(() => {
		expect(useAppStore.getState().workspaceMode).toBe("half");
	});
	expect(mocks.ensure).toHaveBeenCalledWith("right", 360, "half", expect.anything());
	expect(useAppStore.getState().workspaceWidth).toBe(360);
});

it("shows the chrome new-chat button as soon as the expanded sidebar switches to the files view", () => {
	vi.stubGlobal("innerWidth", 1200);
	useAppStore.setState({ page: "chat", sidebarCollapsed: false });
	useSessionsStore.setState({ currentSessionId: "session-1.jsonl" });

	render(<App />);
	// Expanded messages sidebar already displays its own new-chat row.
	expect(screen.queryByRole("button", { name: "New chat" })).toBeNull();

	// Switching to the files view surfaces the toolbar new-chat button before collapse.
	fireEvent.click(screen.getByRole("button", { name: "Show sidebar files" }));
	expect(screen.getByRole("button", { name: "New chat" })).toBeTruthy();

	// Returning to messages hides it again while expanded.
	fireEvent.click(screen.getByRole("button", { name: "Show sidebar messages" }));
	expect(screen.queryByRole("button", { name: "New chat" })).toBeNull();

	// On the welcome screen (no active session), the files view still omits it.
	act(() => {
		useSessionsStore.setState({ currentSessionId: null });
	});
	fireEvent.click(screen.getByRole("button", { name: "Show sidebar files" }));
	expect(screen.queryByRole("button", { name: "New chat" })).toBeNull();
});
