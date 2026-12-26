import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithTooltipProvider as render } from "./test-utils.js";
import { appStore } from "../stores/app-store.js";
import { useSessionsStore } from "../stores/sessions-store.js";
import { useWorkspacesStore } from "../stores/workspaces-store.js";
import { previewTabKey, workspaceStore } from "../stores/workspace-store.js";
import * as workspaceApi from "../api/workspace.js";
import { useSettingsStore } from "../stores/settings-store.js";
import type { SearchResult } from "../../../src/shared/search.js";
import type { ChatCenter } from "./ChatCenter.js";
import { DesktopWorkbench } from "./DesktopWorkbench.js";
import { useStoreSnapshot } from "./hooks.js";

const mocks = vi.hoisted(() => ({ ensure: vi.fn(), chatRenders: vi.fn(), wsRenders: vi.fn() }));
vi.mock("../stores/window-expansion.js", () => ({
	ensureWindowForPanel: mocks.ensure,
	isProgrammaticWindowExpanding: () => false,
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("./ChatCenter.js", async () => {
	const { memo } = await import("react");
	return {
		ChatCenter: memo(({ searchTarget }: import("react").ComponentProps<typeof ChatCenter>) => {
			mocks.chatRenders();
			return <output data-testid="chat-search-target">{searchTarget?.entryId}</output>;
		}),
	};
});
vi.mock("./FeaturePage.js", () => ({ FeaturePage: () => null }));
vi.mock("./WorkspacePanel.js", async () => {
	const { memo } = await import("react");
	return {
		WorkspacePanel: memo(({ showFileTree, merged }: { showFileTree?: boolean; merged?: boolean }) => {
			mocks.wsRenders();
			return <div data-testid="workspace-panel" data-file-tree={showFileTree} data-merged={merged} />;
		}),
	};
});
vi.mock("./WorkspacePreviewTabs.js", async (importOriginal) => ({
	...await importOriginal<typeof import("./WorkspacePreviewTabs.js")>(),
	WorkspacePreviewTabs: ({ resizing }: { resizing: boolean }) => <output data-testid="tabs-resizing">{String(resizing)}</output>,
}));
vi.mock("./DesktopWindowChrome.js", () => ({
	DesktopWindowChrome: ({ onToggleSidebar, onToggleWorkspace, sidebarCollapsed, workspaceTabs }: { onToggleSidebar: () => void; onToggleWorkspace: () => void; sidebarCollapsed: boolean; workspaceTabs: import("react").ReactNode }) =>
		<><button onClick={onToggleSidebar} aria-expanded={!sidebarCollapsed}>Toggle sidebar</button><button onClick={onToggleWorkspace}>Toggle workspace</button>{workspaceTabs}</>,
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
	SessionSidebar: ({ chatContent, workspaceContent, overlayOpen, onDismissOverlay, onPreviewFile, onResizingChange }: import("react").ComponentProps<typeof import("./SessionSidebar.js").SessionSidebar>) => {
		const mode = useStoreSnapshot(appStore, () => appStore.workspaceMode);
		const surface = useStoreSnapshot(workspaceStore, () => workspaceStore.activeSurface);
		return <>
			<output data-testid="sidebar-overlay-open">{String(Boolean(overlayOpen))}</output>
			<button onClick={() => onDismissOverlay?.()}>Dismiss sidebar overlay</button>
			<button onClick={() => void onPreviewFile(560)}>Open file</button>
			<button onClick={() => onResizingChange?.(true)}>Start sidebar drag</button>
			<button onClick={() => onResizingChange?.(false)}>End sidebar drag</button>
			<DesktopWorkbench mode={mode} conversationActive={surface === "conversation"} chatContent={chatContent} workspaceContent={workspaceContent} />
		</>;
	},
}));
import { App } from "./App.js";

const previous = { sidebarWidth: appStore.sidebarWidth, sidebarCollapsed: appStore.sidebarCollapsed, workspaceMode: appStore.workspaceMode, workspaceWidth: appStore.workspaceWidth, page: appStore.page };
const previousWorkspace = { previewTabs: workspaceStore.previewTabs, activePreviewPath: workspaceStore.activePreviewPath, activeSurface: workspaceStore.activeSurface };

beforeEach(() => {
	useSessionsStore.setState(useSessionsStore.getInitialState(), true);
	useSessionsStore.setState({ load: vi.fn(async () => undefined) });
	useWorkspacesStore.setState({ load: vi.fn(async () => undefined) });
	useSettingsStore.setState(useSettingsStore.getInitialState(), true);
	useSettingsStore.setState({ load: vi.fn(async () => undefined) });
	vi.stubGlobal("innerWidth", 612);
	vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
	appStore.sidebarCollapsed = true;
	appStore.workspaceMode = "collapsed";
	appStore.workspaceWidth = 520;
	appStore.page = "chat";
	workspaceStore.previewTabs = [];
	workspaceStore.activePreviewPath = null;
	workspaceStore.activeSurface = "preview";
	mocks.ensure.mockReset();
});
afterEach(() => {
	cleanup();
	useSessionsStore.setState(useSessionsStore.getInitialState(), true);
	useSettingsStore.setState(useSettingsStore.getInitialState(), true);
	Object.assign(appStore, previous);
	Object.assign(workspaceStore, previousWorkspace);
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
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
		await waitFor(() => expect(appStore.sidebarCollapsed).toBe(false));
		expect(container.querySelector(".app-layout-scrim")).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Toggle sidebar" }));
		expect(appStore.sidebarCollapsed).toBe(true);
	});

	it("keeps tap-to-dismiss on the narrow browser drawer", async () => {
		vi.stubGlobal("innoDesktop", undefined);
		mocks.ensure.mockResolvedValue("ready");
		const { container } = render(<App />);
		expect(container.querySelector(".app-layout-scrim")).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "Toggle sidebar" }));
		await waitFor(() => expect(appStore.sidebarCollapsed).toBe(false));
		const scrim = container.querySelector(".app-layout-scrim");
		expect(scrim).not.toBeNull();
		fireEvent.click(scrim!);
		expect(appStore.sidebarCollapsed).toBe(true);
		expect(container.querySelector(".app-layout-scrim")).toBeNull();
	});
});

it("suspends tab animations for the entire sidebar drag", () => {
	vi.stubGlobal("innoDesktop", { onSearchNavigation: () => () => {} });
	// App reconciles empty open workspaces to collapsed on mount, so open a tab first.
	workspaceStore.openStartPage();
	appStore.workspaceMode = "full";
	render(<App />);
	// The top track's animation suspension is CSS-owned (see app.css.test.ts);
	// the JS-side Motion projection lives in the tabs row.
	expect(screen.getByTestId("tabs-resizing").textContent).toBe("false");
	fireEvent.click(screen.getByRole("button", { name: "Start sidebar drag" }));
	expect(screen.getByTestId("tabs-resizing").textContent).toBe("true");
	act(() => appStore.setSidebarWidth(appStore.sidebarWidth + 32));
	expect(screen.getByTestId("tabs-resizing").textContent).toBe("true");
	fireEvent.click(screen.getByRole("button", { name: "End sidebar drag" }));
	expect(screen.getByTestId("tabs-resizing").textContent).toBe("false");
});

describe("opening a file from a minimum-width window", () => {
	it("expands Electron before opening a split preview", async () => {
		vi.stubGlobal("innoDesktop", { onSearchNavigation: () => () => {} });
		mocks.ensure.mockImplementation(async () => { vi.stubGlobal("innerWidth", 1172); return "ready"; });
		render(<App />);
		fireEvent.click(screen.getByRole("button", { name: "Open file" }));
		await waitFor(() => expect(appStore.workspaceMode).toBe("half"));
		expect(mocks.ensure).toHaveBeenCalledExactlyOnceWith(
			"right",
			560,
			"half",
			expect.objectContaining({ onExpansionStart: expect.any(Function) }),
		);
		expect(appStore.workspaceWidth).toBe(560);
	});

	it("locks chat width during native right expansion and keeps the collapse animation on close", async () => {
		vi.stubGlobal("innoDesktop", { onSearchNavigation: () => () => {} });
		let releaseExpansion!: (value: "ready") => void;
		const captured: { layout: HTMLElement | null } = { layout: null };
		mocks.ensure.mockImplementation((_side, _width, _mode, options?: { onExpansionStart?: (plan: { side: "right"; additionalWidth: number; targetViewportWidth: number }) => void }) => {
			options?.onExpansionStart?.({ side: "right", additionalWidth: 560, targetViewportWidth: 1172 });
			captured.layout = document.querySelector<HTMLElement>(".app-layout");
			return new Promise((resolve) => {
				releaseExpansion = (val) => {
					vi.stubGlobal("innerWidth", 1172);
					resolve(val);
				};
			});
		});
		const { container } = render(<App />);
		fireEvent.click(screen.getByRole("button", { name: "Open file" }));
		await waitFor(() => expect(captured.layout?.getAttribute("data-window-expanding")).toBe("right"));
		expect(appStore.workspaceMode).toBe("half");

		act(() => releaseExpansion("ready"));
		await waitFor(() => expect(container.querySelector(".app-layout")?.hasAttribute("data-window-expanding")).toBe(false));
	});

	it("still opens a readable overlay if Electron cannot expand", async () => {
		vi.stubGlobal("innoDesktop", { onSearchNavigation: () => () => {} });
		mocks.ensure.mockResolvedValue("unavailable");
		render(<App />);
		fireEvent.click(screen.getByRole("button", { name: "Open file" }));
		await waitFor(() => expect(appStore.workspaceMode).toBe("full"));
		expect(mocks.ensure).toHaveBeenCalledOnce();
	});

	it("keeps the narrow browser overlay without requesting native expansion", async () => {
		vi.stubGlobal("innoDesktop", undefined);
		render(<App />);
		fireEvent.click(screen.getByRole("button", { name: "Open file" }));
		await waitFor(() => expect(appStore.workspaceMode).toBe("full"));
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
		const previousSurface = workspaceStore.activeSurface;
		useSessionsStore.setState({ currentSessionId: "current.jsonl", pendingNewSession: false });
		workspaceStore.openStartPage();
		appStore.workspaceMode = "full";
		workspaceStore.setActiveSurface("preview");
		try {
			const { container } = render(<App />);
			const conversation = container.querySelector("#workspace-conversation-panel")!;
			expect(conversation.hasAttribute("inert")).toBe(true);

			act(() => workspaceStore.setActiveSurface("conversation"));
			expect(screen.getByRole("tabpanel")).toBe(conversation);
			expect(conversation.hasAttribute("inert")).toBe(false);

			act(() => workspaceStore.setActiveSurface("preview"));
			expect(conversation.hasAttribute("inert")).toBe(true);
			expect(conversation.isConnected).toBe(true);
		} finally {
			useSessionsStore.setState({ currentSessionId: previousSession });
			workspaceStore.setActiveSurface(previousSurface);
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
		const previousSurface = workspaceStore.activeSurface;
		const openSession = vi.fn(async () => undefined);
		useSessionsStore.setState({ currentSessionId: "current.jsonl", openSession });
		workspaceStore.openStartPage();
		appStore.workspaceMode = "full";
		workspaceStore.setActiveSurface("preview");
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
			workspaceStore.setActiveSurface(previousSurface);
		}
	});

	it("keeps same-named search hits in their own tabs while an earlier tree loads", async () => {
		const saved = {
			previewTabs: workspaceStore.previewTabs,
			activePreviewPath: workspaceStore.activePreviewPath,
			activeWorkspaceId: workspaceStore.activeWorkspaceId,
			activeSurface: workspaceStore.activeSurface,
		};
		const file = { name: "notes.txt", path: "notes.txt", kind: "text" as const, mimeType: "text/plain", updatedAt: "now", size: 1, content: "Original" };
		const draft = { name: file.name, path: file.path, workspaceId: "draft-owner", file, isLoading: false, isEditing: true, editBuffer: "Unsaved", isSaving: false, error: "", requestId: 0 };
		workspaceStore.previewTabs = [draft];
		workspaceStore.activeWorkspaceId = "draft-owner";
		workspaceStore.activePreviewPath = previewTabKey(draft);
		let finishFirstTree!: () => void;
		vi.spyOn(workspaceStore, "loadTree").mockImplementationOnce(() => new Promise<void>((resolve) => { finishFirstTree = resolve; })).mockResolvedValue(undefined);
		const readFile = vi.spyOn(workspaceApi, "getWorkspaceFile").mockImplementation(async (_path, owner) => ({ ...file, content: owner }));
		appStore.workspaceMode = "full";
		try {
			render(<App />);
			for (const owner of ["owner-a", "owner-b"]) {
				fireEvent.keyDown(window, { key: "k", ctrlKey: true });
				fireEvent.click(await screen.findByRole("button", { name: owner }));
				await waitFor(() => expect(workspaceStore.currentFile?.content).toBe(owner));
			}
			await act(async () => { finishFirstTree(); });
			expect(readFile.mock.calls).toEqual([["notes.txt", "owner-a"], ["notes.txt", "owner-b"]]);
			expect(workspaceStore.previewTabs.map((item) => item.workspaceId)).toEqual(["draft-owner", "owner-a", "owner-b"]);
			expect(workspaceStore.currentFileWorkspaceId).toBe("owner-b");
			act(() => workspaceStore.activatePreview(previewTabKey(draft)));
			expect(workspaceStore.editBuffer).toBe("Unsaved");
		} finally {
			Object.assign(workspaceStore, saved);
		}
	});

	it("keeps the mounted conversation and preview when the browser switches between rail and drawer", () => {
		workspaceStore.openStartPage();
		appStore.workspaceMode = "half";
		const { container } = render(<App />);
		const layout = container.querySelector(".app-layout")!;
		const conversation = container.querySelector("#workspace-conversation-panel")!;
		const preview = screen.getByTestId("workspace-panel");
		expect(layout.classList.contains("app-layout--browser-workbench")).toBe(true);
		expect(layout.classList.contains("app-layout--workspace-half")).toBe(true);
		expect(preview.dataset.fileTree).toBe("false");
		expect(preview.dataset.merged).toBe("true");

		act(() => { vi.stubGlobal("innerWidth", 960); fireEvent.resize(window); });
		expect(appStore.workspaceMode).toBe("full");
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
			workspaceStore.openStartPage();
			appStore.workspaceMode = "half";
			render(<App />);
			for (const [width, mode, previewWidth] of [
				[828, "half", 351], [800, "half", 323], [768, "quarter", 291],
				[726, "quarter", 249], [725, "quarter", 248], [717, "quarter", 240],
			] as const) {
				act(() => { vi.stubGlobal("innerWidth", width); fireEvent.resize(window); });
				expect(appStore.workspaceMode).toBe(mode);
				expect(appStore.workspaceWidth).toBe(previewWidth);
			}
			act(() => { vi.stubGlobal("innerWidth", 716); fireEvent.resize(window); });
			expect(appStore.workspaceMode).toBe("collapsed");
		} finally {
			if (previousTheme === null) document.documentElement.removeAttribute("data-theme");
			else document.documentElement.setAttribute("data-theme", previousTheme);
		}
	});

	it("updates --inno-workspace-width directly without re-rendering ChatCenter/WorkspacePanel or synchronously persisting storage", () => {
		vi.useFakeTimers();
		vi.stubGlobal("innoDesktop", { onSearchNavigation: () => () => {} });
		vi.stubGlobal("innerWidth", 1200);
		workspaceStore.openStartPage();
		appStore.workspaceMode = "half";
		const setItemSpy = vi.spyOn(Storage.prototype, "setItem");
		try {
			const { container } = render(<App />);
			const layout = container.querySelector<HTMLElement>(".app-layout")!;
			mocks.chatRenders.mockClear();
			mocks.wsRenders.mockClear();
			setItemSpy.mockClear();

			for (const [width, expectedCssWidth] of [
				[900, "423px"],
				[860, "383px"],
				[828, "351px"],
				[800, "323px"],
			] as const) {
				act(() => {
					vi.stubGlobal("innerWidth", width);
					fireEvent.resize(window);
				});
				expect(layout.style.getPropertyValue("--inno-workspace-width")).toBe(expectedCssWidth);
			}

			expect(mocks.chatRenders).not.toHaveBeenCalled();
			expect(mocks.wsRenders).not.toHaveBeenCalled();
			expect(setItemSpy).not.toHaveBeenCalled();

			// Crossing from half -> quarter updates mode once; subsequent quarter shrinks keep 0 re-renders.
			act(() => {
				vi.stubGlobal("innerWidth", 780);
				fireEvent.resize(window);
			});
			expect(appStore.workspaceMode).toBe("quarter");
			const quarterStartWsRenders = mocks.wsRenders.mock.calls.length;
			for (const [width, expectedCssWidth] of [
				[760, "283px"],
				[725, "248px"],
			] as const) {
				act(() => {
					vi.stubGlobal("innerWidth", width);
					fireEvent.resize(window);
				});
				expect(layout.style.getPropertyValue("--inno-workspace-width")).toBe(expectedCssWidth);
			}
			expect(mocks.chatRenders).not.toHaveBeenCalled();
			expect(mocks.wsRenders).toHaveBeenCalledTimes(quarterStartWsRenders);
			expect(setItemSpy).not.toHaveBeenCalled();

			act(() => {
				vi.advanceTimersByTime(220);
			});
			expect(setItemSpy).toHaveBeenCalledTimes(1);
			expect(setItemSpy).toHaveBeenCalledWith("inno.workspaceWidth", "248");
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
			expect(appStore.sidebarCollapsed).toBe(true);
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
			expect(appStore.workspaceMode).toBe("full");

			// Clicking workspace again collapses it cleanly.
			fireEvent.click(workspaceButton);
			expect(appStore.workspaceMode).toBe("collapsed");
		} finally {
			useSettingsStore.setState({ settings: previousSettings });
		}
	});
});
