import { readFileSync } from "node:fs";
import path from "node:path";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as chatApi from "../api/chat.js";
import { useAppStore, type AppPage } from "../stores/app-store.js";
import { useChatStore } from "../stores/chat-store.js";
import { useSessionsStore } from "../stores/sessions-store.js";
import { useWorkspaceStore } from "../stores/workspace-store.js";
import { useWorkspacesStore } from "../stores/workspaces-store.js";
function setTestWorkspaces(workspaces: unknown[]) { useWorkspacesStore.setState({ workspaces: workspaces as ReturnType<typeof useWorkspacesStore.getState>["workspaces"] }); }
import { SessionSidebar } from "./SessionSidebar.js";
import {
	WELCOME_COMPOSER_SCOPE,
	clearAllComposerRuntimes,
	useComposerDraftStore,
	composerScopeKey,
	getComposerRuntime,
	syncComposerDraftState,
} from "./chat/composer/composer-runtime.js";
import { renderWithTooltipProvider as render } from "./test-utils.js";
import { NoticeHost, PromptHost, clearNotices } from "./ui/index.js";
import { SIDEBAR_PREVIEW_CLOSE_DELAY, SIDEBAR_PREVIEW_OPEN_DELAY } from "./use-sidebar-preview.js";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }) }));
vi.mock("../i18n/index.js", () => ({ setLocale: vi.fn() }));
vi.mock("./WorkspaceBrowser.js", () => ({
	WorkspaceBrowser: ({ onPreviewFile, variant }: { onPreviewFile: (width: number) => void; variant: string }) => (
		<article aria-label="Sidebar files" data-variant={variant}>
			<button onClick={() => onPreviewFile(560)}>Open file</button>
		</article>
	),
}));
vi.mock("./notebook/NotebookSidebar.js", () => ({
	NotebookSidebar: ({ onSelectPage }: { onSelectPage?: (path: string) => void }) => (
		<article aria-label="Sidebar notebook">
			<button onClick={() => onSelectPage?.("concepts/demo.md")}>Open note</button>
		</article>
	),
}));

function Layout({ onPreviewFile = vi.fn(), onResizingChange, onSidebarViewChange, previewOpenDelay = 0 }: { onPreviewFile?: (width: number) => void; onResizingChange?: (resizing: boolean) => void; onSidebarViewChange?: (view: "messages" | "files") => void; previewOpenDelay?: number }) {
	const collapsed = useAppStore((s) => s.sidebarCollapsed);
	return (
		
			<SessionSidebar onResizingChange={onResizingChange} onSidebarViewChange={onSidebarViewChange} collapsed={collapsed} isDesktopWindow onOpenSearch={vi.fn()} onPreviewFile={onPreviewFile} previewOpenDelay={previewOpenDelay} chatContent={<div>Chat</div>} />
		
	);
}

function setPage(page: AppPage) {
	act(() => useAppStore.getState().setPage(page, "none"));
}

function mockPreviewFade(panel: HTMLElement) {
	const fade = Promise.withResolvers<void>();
	class PreviewTransition {
		transitionProperty = "opacity";
		finished = fade.promise;
	}
	vi.stubGlobal("CSSTransition", PreviewTransition);
	Object.defineProperty(panel, "getAnimations", { value: () => [new PreviewTransition()] });
	return fade;
}

function pointer(target: HTMLElement | Window, type: string, clientX: number) {
	const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY: 100 });
	Object.defineProperty(event, "pointerId", { value: 1 });
	fireEvent(target, event);
}

describe("Desktop sidebar message/file navigation", () => {
	beforeEach(() => {
		vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
		localStorage.clear();
		useAppStore.setState({ page: "chat" });
		useAppStore.setState({ sidebarCollapsed: false });
		useAppStore.setState({ sidebarWidth: 246 });
		useAppStore.setState({ workspaceMode: "collapsed" });
		useAppStore.setState({ workspaceWidth: 520 });
		vi.stubGlobal("innerWidth", 1600);
		useSessionsStore.setState(useSessionsStore.getInitialState(), true);
		setTestWorkspaces([]);
	});

	afterEach(() => {
		cleanup();
		useSessionsStore.setState(useSessionsStore.getInitialState(), true);
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it("switches content inside the same pinned panel and collapses the segment on other pages", async () => {
		const onSidebarViewChange = vi.fn();
		const { container } = render(<Layout onSidebarViewChange={onSidebarViewChange} />);
		const panel = container.querySelector("#session-sidebar-panel")!;
		const scrollEl = panel.querySelector<HTMLElement>(".sidebar-scroll.inno-scroll-edge-fade")!;
		expect(scrollEl).toBeTruthy();
		expect(scrollEl.className).toContain("[--inno-scroll-fade-top-size:16px]");
		const messages = screen.getByRole("radio", { name: "nav.chat" });
		fireEvent.click(screen.getByRole("radio", { name: "nav.files" }));
		expect(onSidebarViewChange).toHaveBeenLastCalledWith("files");
		expect((await screen.findByRole("article", { name: "Sidebar files" })).getAttribute("data-variant")).toBe("sidebar");
		expect(panel.getAttribute("aria-label")).toBe("nav.files");
		expect(panel.classList.contains("is-pinned")).toBe(true);
		fireEvent.pointerEnter(messages);
		expect(panel.getAttribute("aria-label")).toBe("nav.files");
		fireEvent.click(messages);
		expect(onSidebarViewChange).toHaveBeenLastCalledWith("messages");
		expect(panel.getAttribute("aria-label")).toBe("nav.chat");
		expect(container.querySelector("#session-sidebar-panel")).toBe(panel);
		expect(screen.queryByRole("article", { name: "Sidebar files" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "nav.notebook" }));
		expect(useAppStore.getState().page).toBe("notebook");
		// Keep the chat/files segment expanded while the pointer stays on the rail
		// so the clicked notebook button does not jump upward under the cursor.
		expect(screen.getByRole("radio", { name: "nav.files" })).toBeTruthy();
		expect(panel.getAttribute("aria-hidden")).toBe("true");
		const notebookPanel = container.querySelector("#notebook-sidebar-panel")!;
		expect(notebookPanel.getAttribute("aria-label")).toBe("nav.notebook");
		expect(notebookPanel.getAttribute("aria-hidden")).toBe("false");
		expect(notebookPanel.classList.contains("is-pinned")).toBe(true);
		fireEvent.pointerLeave(container.querySelector(".inno-desktop-sidebar-rail")!);
		expect(screen.queryByRole("radio", { name: "nav.files" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "nav.skills" }));
		expect(useAppStore.getState().page).toBe("skills");
		expect(notebookPanel.getAttribute("aria-hidden")).toBe("true");
	});

	it("reveals the current conversation from a fullscreen start tab without reloading the session", () => {
		const previous = useWorkspaceStore.getState();
		const openSession = vi.fn(async () => undefined);
		useAppStore.setState({ workspaceMode: "full" });
		useSessionsStore.setState({
			currentSessionId: "current",
			sessions: [makeSession("current", "Current chat", "2026-01-01T00:00:00Z")],
			openSession,
		});
		try {
			useWorkspaceStore.getState().openStartPage();
			const start = useWorkspaceStore.getState().activePreviewPath;
			const { container } = render(<Layout />);
			fireEvent.click(screen.getByText("Current chat"));
			expect(useWorkspaceStore.getState().activeSurface).toBe("conversation");
			expect(container.querySelector(".inno-desktop-workbench.is-conversation-active")).toBeTruthy();
			expect(useWorkspaceStore.getState().activePreviewPath).toBe(start);
			expect(openSession).not.toHaveBeenCalled();
		} finally {
			cleanup();
			useWorkspaceStore.setState(previous, true);
		}
	});

	it("reveals home when a fullscreen start page is covering an empty chat", () => {
		useAppStore.setState({ workspaceMode: "full" });
		useSessionsStore.setState({ currentSessionId: null });
		const { container } = render(<Layout />);
		fireEvent.click(screen.getByRole("radio", { name: "nav.chat" }));
		expect(useAppStore.getState().workspaceMode).toBe("collapsed");
		expect(container.querySelector(".inno-desktop-workbench")).toBeTruthy();
	});

	it("keeps the chat/files segment expanded when moving from chat preview to another rail icon until leaving the rail", async () => {
		vi.useFakeTimers();
		try {
			useAppStore.setState({ page: "learner" });
			const { container } = render(<Layout previewOpenDelay={0} />);
			const rail = container.querySelector(".inno-desktop-sidebar-rail")!;
			const segment = container.querySelector(".inno-desktop-sidebar-segment")!;
			const skillsButton = screen.getByRole("button", { name: "nav.skills" });

			expect(screen.queryByRole("radio", { name: "nav.files" })).toBeNull();

			// Hover the chat/files segment to open preview and expand the segment
			fireEvent.pointerEnter(segment);
			expect(screen.getByRole("radio", { name: "nav.files" })).toBeTruthy();

			// Move pointer from the segment to another icon inside the same rail
			fireEvent.pointerLeave(segment, { relatedTarget: skillsButton });
			fireEvent.pointerEnter(skillsButton);
			act(() => {
				vi.advanceTimersByTime(300);
			});

			// Preview panel closes, but the chat/files segment stays expanded while pointer is still on the rail
			expect(screen.getByRole("radio", { name: "nav.files" })).toBeTruthy();

			// Leaving the rail collapses the segment
			fireEvent.pointerLeave(rail);
			expect(screen.queryByRole("radio", { name: "nav.files" })).toBeNull();
		} finally {
			vi.useRealTimers();
		}
	});

	it("hides the inactive workbench and restores the same chat DOM after navigation", () => {
		const { container } = render(<Layout />);
		const chat = screen.getByText("Chat");
		const workbenchSlot = container.querySelector<HTMLElement>(".inno-desktop-workbench")?.parentElement;
		expect(workbenchSlot?.style.display).toBe("flex");
		expect(workbenchSlot?.style.height).toBe("100%");
		expect(workbenchSlot?.style.minHeight).toBe("0px");
		for (const page of ["notebook", "skills", "jobs"] as const) {
			setPage(page);
			expect(chat.isConnected).toBe(true);
			expect(container.querySelector<HTMLElement>(".inno-desktop-workbench")?.parentElement?.hidden).toBe(true);
			setPage("chat");
			expect(screen.getByText("Chat")).toBe(chat);
			expect(container.querySelector<HTMLElement>(".inno-desktop-workbench")?.parentElement?.hidden).toBe(false);
		}
	});

	it("keeps the hovered files painted and inert until the preview fades, without committing the view", async () => {
		useAppStore.setState({ page: "skills" });
		const { container } = render(<Layout />);
		const panel = container.querySelector<HTMLElement>("#session-sidebar-panel")!;
		const fade = mockPreviewFade(panel);
		const messages = screen.getByRole("radio", { name: "nav.chat" });
		fireEvent.pointerEnter(messages);
		fireEvent.pointerEnter(screen.getByRole("radio", { name: "nav.files" }));
		const files = (await screen.findByRole("article", { name: "Sidebar files" })).closest<HTMLElement>(".inno-sidebar-view")!;
		fireEvent.keyDown(panel, { key: "Escape" });
		expect(panel.hasAttribute("inert")).toBe(true);
		expect(panel.classList.contains("is-exiting")).toBe(true);
		expect(files.hidden).toBe(false);
		await act(async () => fade.resolve());
		expect(panel.classList.contains("is-exiting")).toBe(false);
		expect(files.hidden).toBe(true);
	});

	it.each(["chat", "notebook"])("reverses a fading %s preview without another hover delay", async (source) => {
		useAppStore.setState({ page: "skills" });
		const { container } = render(<Layout previewOpenDelay={SIDEBAR_PREVIEW_OPEN_DELAY} />);
		const trigger = source === "chat"
			? screen.getByRole("radio", { name: "nav.chat" })
			: screen.getByRole("button", { name: "nav.notebook" });
		vi.useFakeTimers();
		fireEvent.pointerEnter(trigger);
		act(() => vi.advanceTimersByTime(SIDEBAR_PREVIEW_OPEN_DELAY));
		const panel = container.querySelector<HTMLElement>(source === "chat" ? "#session-sidebar-panel" : "#notebook-sidebar-panel")!;
		const fade = mockPreviewFade(panel);
		fireEvent.pointerLeave(trigger);
		act(() => vi.advanceTimersByTime(SIDEBAR_PREVIEW_CLOSE_DELAY));
		expect(panel.classList.contains("is-exiting")).toBe(true);
		fireEvent.pointerEnter(trigger);
		expect(panel.getAttribute("aria-hidden")).toBe("false");
		await act(async () => fade.reject(new Error("Transition reversed")));
		expect(panel.classList.contains("is-visible")).toBe(true);
		expect(panel.classList.contains("is-exiting")).toBe(false);
		expect(useAppStore.getState().page).toBe("skills");
	});

	it("pins the notebook sidebar and overlays chat preview without unmounting the pinned panel", async () => {
		useAppStore.setState({ page: "skills" });
		const { container } = render(<Layout />);
		const chatPanel = container.querySelector("#session-sidebar-panel")!;
		expect(chatPanel.getAttribute("aria-hidden")).toBe("true");

		const notebookButton = screen.getByRole("button", { name: "nav.notebook" });
		fireEvent.pointerEnter(notebookButton);
		await screen.findByRole("article", { name: "Sidebar notebook" });
		const notebookPanel = container.querySelector("#notebook-sidebar-panel")!;
		expect(notebookPanel.getAttribute("aria-label")).toBe("nav.notebook");
		expect(notebookPanel.classList.contains("is-preview")).toBe(true);
		expect(notebookPanel.getAttribute("aria-hidden")).toBe("false");

		fireEvent.click(screen.getByRole("button", { name: "Open note" }));
		expect(useAppStore.getState().page).toBe("notebook");
		expect(notebookPanel.classList.contains("is-pinned")).toBe(true);
		expect(notebookPanel.getAttribute("aria-hidden")).toBe("false");

		// Hovering chat while notebook sidebar is pinned overlays chat preview without hiding notebook panel.
		fireEvent.pointerEnter(screen.getByRole("radio", { name: "nav.chat" }));
		expect(chatPanel.classList.contains("is-preview")).toBe(true);
		expect(chatPanel.getAttribute("aria-hidden")).toBe("false");
		expect(notebookPanel.classList.contains("is-pinned")).toBe(true);
		expect(notebookPanel.getAttribute("aria-hidden")).toBe("false");

		act(() => useAppStore.getState().setSidebarCollapsed(true));
		fireEvent.pointerEnter(notebookButton);
		expect(notebookPanel.classList.contains("is-preview")).toBe(true);
		expect(notebookPanel.getAttribute("aria-label")).toBe("nav.notebook");
		expect(notebookPanel.getAttribute("aria-hidden")).toBe("false");

		vi.useFakeTimers();
		fireEvent.pointerLeave(notebookButton);
		act(() => vi.advanceTimersByTime(SIDEBAR_PREVIEW_CLOSE_DELAY));
		expect(notebookPanel.getAttribute("aria-hidden")).toBe("true");

		// Double-clicking a collapsed sidebar rail icon expands the sidebar directly.
		fireEvent.doubleClick(notebookButton);
		expect(useAppStore.getState().sidebarCollapsed).toBe(false);
	});

	it("previews both views on another page and keeps the existing delayed close across the segment and panel", async () => {
		useAppStore.setState({ page: "skills" });
		const { container } = render(<Layout />);
		const panel = container.querySelector("#session-sidebar-panel")!;
		fireEvent.pointerEnter(screen.getByRole("radio", { name: "nav.chat" }));
		expect(panel.getAttribute("aria-label")).toBe("nav.chat");
		expect(panel.classList.contains("is-preview")).toBe(true);
		fireEvent.pointerEnter(screen.getByRole("radio", { name: "nav.files" }));
		await screen.findByRole("article", { name: "Sidebar files" });
		expect(panel.getAttribute("aria-label")).toBe("nav.files");
		expect(useAppStore.getState().page).toBe("skills");

		vi.useFakeTimers();
		fireEvent.pointerLeave(container.querySelector(".inno-desktop-sidebar-segment")!);
		act(() => vi.advanceTimersByTime(SIDEBAR_PREVIEW_CLOSE_DELAY - 1));
		expect(panel.getAttribute("aria-hidden")).toBe("false");
		fireEvent.pointerEnter(panel);
		act(() => vi.advanceTimersByTime(SIDEBAR_PREVIEW_CLOSE_DELAY));
		expect(panel.getAttribute("aria-hidden")).toBe("false");
		fireEvent.pointerLeave(panel);
		act(() => vi.advanceTimersByTime(SIDEBAR_PREVIEW_CLOSE_DELAY));
		expect(panel.getAttribute("aria-hidden")).toBe("true");
		expect(screen.queryByRole("radio", { name: "nav.files" })).toBeNull();
		expect(useAppStore.getState().page).toBe("skills");
	});

	it("does not commit a hovered view and retains Escape dismissal", async () => {
		const { container } = render(<Layout />);
		fireEvent.click(screen.getByRole("radio", { name: "nav.files" }));
		await screen.findByRole("article", { name: "Sidebar files" });
		setPage("jobs");
		const messages = screen.getByRole("radio", { name: "nav.chat" });
		fireEvent.pointerEnter(messages);
		const panel = container.querySelector("#session-sidebar-panel")!;
		expect(panel.getAttribute("aria-label")).toBe("nav.chat");
		fireEvent.keyDown(messages, { key: "Escape" });
		expect(panel.getAttribute("aria-hidden")).toBe("true");
		setPage("chat");
		expect(panel.getAttribute("aria-label")).toBe("nav.files");
	});

	it("keeps the closing file icon mounted for its exit animation and reuses it on re-entry", async () => {
		useAppStore.setState({ page: "notebook" });
		const { container } = render(<Layout />);
		const messages = screen.getByRole("radio", { name: "nav.chat" });
		fireEvent.pointerEnter(messages);
		const files = screen.getByRole("radio", { name: "nav.files" }) as HTMLButtonElement;
		fireEvent.pointerEnter(files);
		await screen.findByRole("article", { name: "Sidebar files" });
		vi.useFakeTimers();
		fireEvent.pointerLeave(container.querySelector(".inno-desktop-sidebar-segment")!);
		act(() => vi.advanceTimersByTime(SIDEBAR_PREVIEW_CLOSE_DELAY));
		expect(screen.queryByRole("radio", { name: "nav.files" })).toBeNull();
		expect(files.isConnected).toBe(true);
		expect(files.getAttribute("aria-hidden")).toBe("true");
		expect(files.disabled).toBe(true);
		fireEvent.click(files);
		expect(useAppStore.getState().page).toBe("notebook");
		fireEvent.pointerEnter(messages);
		expect(screen.getByRole("radio", { name: "nav.files" })).toBe(files);
		expect(files.disabled).toBe(false);
	});

	it.each(["messages", "files"] as const)("previews both panels after collapsing chat and restores the committed %s view", async (committedView) => {
		const { container } = render(<Layout />);
		const panel = container.querySelector("#session-sidebar-panel")!;
		const messages = screen.getByRole("radio", { name: "nav.chat" });
		const files = screen.getByRole("radio", { name: "nav.files" });
		if (committedView === "files") {
			fireEvent.click(files);
			await screen.findByRole("article", { name: "Sidebar files" });
		}
		act(() => useAppStore.getState().setSidebarCollapsed(true));

		fireEvent.pointerEnter(messages);
		expect(panel.getAttribute("aria-label")).toBe("nav.chat");
		fireEvent.pointerEnter(files);
		await screen.findByRole("article", { name: "Sidebar files" });
		expect(panel.getAttribute("aria-label")).toBe("nav.files");
		expect(panel.classList.contains("is-preview")).toBe(true);
		fireEvent.pointerEnter(messages);
		expect(panel.getAttribute("aria-label")).toBe("nav.chat");
		fireEvent.keyDown(messages, { key: "Escape" });
		expect(panel.getAttribute("aria-hidden")).toBe("true");

		fireEvent.pointerEnter(files);
		expect(panel.getAttribute("aria-label")).toBe("nav.files");
		vi.useFakeTimers();
		fireEvent.pointerLeave(container.querySelector(".inno-desktop-sidebar-segment")!);
		act(() => vi.advanceTimersByTime(SIDEBAR_PREVIEW_CLOSE_DELAY - 1));
		expect(panel.getAttribute("aria-hidden")).toBe("false");
		fireEvent.pointerEnter(panel);
		act(() => vi.advanceTimersByTime(SIDEBAR_PREVIEW_CLOSE_DELAY));
		expect(panel.getAttribute("aria-hidden")).toBe("false");
		fireEvent.pointerLeave(panel);
		act(() => vi.advanceTimersByTime(SIDEBAR_PREVIEW_CLOSE_DELAY));
		expect(panel.getAttribute("aria-hidden")).toBe("true");
		expect(useAppStore.getState().page).toBe("chat");
		expect(useAppStore.getState().sidebarCollapsed).toBe(true);

		act(() => useAppStore.getState().setSidebarCollapsed(false));
		expect(panel.getAttribute("aria-label")).toBe(committedView === "files" ? "nav.files" : "nav.chat");
		expect(panel.classList.contains("is-pinned")).toBe(true);
		expect(container.querySelector("#session-sidebar-panel")).toBe(panel);
	});

	it.each(["pointerup", "pointercancel", "blur", "Escape"])("releases the toolbar drag state on %s", (end) => {
		useAppStore.setState({ workspaceMode: "full" });
		const onResizingChange = vi.fn();
		render(<Layout onResizingChange={onResizingChange} />);
		pointer(screen.getByRole("separator", { name: "sidebar.resize" }), "pointerdown", 300);
		expect(onResizingChange.mock.calls).toEqual([[true]]);
		pointer(window, "pointermove", 380);
		if (end === "Escape") fireEvent.keyDown(window, { key: "Escape" });
		else if (end === "blur") fireEvent.blur(window);
		else pointer(window, end, 380);
		expect(onResizingChange.mock.calls).toEqual([[true], [false]]);
		expect(useAppStore.getState().sidebarWidth).toBe(end === "pointerup" || end === "blur" ? 326 : 246);
		expect(document.body.classList.contains("inno-ui-resizing-columns")).toBe(false);
	});

	it("shares the resized width between messages, files and both hover preview entry points", async () => {
		const { container } = render(<Layout />);
		let handle = screen.getByRole("separator", { name: "sidebar.resize" });
		pointer(handle, "pointerdown", 300);
		pointer(window, "pointermove", 380);
		pointer(window, "pointerup", 380);
		expect(useAppStore.getState().sidebarWidth).toBe(326);
		fireEvent.click(screen.getByRole("radio", { name: "nav.files" }));
		await screen.findByRole("article", { name: "Sidebar files" });
		expect(screen.getByRole("separator", { name: "sidebar.resize" }).getAttribute("aria-valuenow")).toBe("326");
		act(() => useAppStore.getState().setSidebarCollapsed(true));
		fireEvent.pointerEnter(screen.getByRole("radio", { name: "nav.chat" }));
		handle = screen.getByRole("separator", { name: "sidebar.resize" });
		expect(handle.getAttribute("aria-valuenow")).toBe("326");
		pointer(handle, "pointerdown", 380);
		pointer(window, "pointermove", 420);
		pointer(window, "pointerup", 420);
		expect(useAppStore.getState().sidebarWidth).toBe(366);
		expect(useAppStore.getState().sidebarCollapsed).toBe(true);
		expect(useAppStore.getState().page).toBe("chat");
		setPage("notebook");
		fireEvent.pointerEnter(screen.getByRole("radio", { name: "nav.chat" }));
		fireEvent.pointerEnter(screen.getByRole("radio", { name: "nav.files" }));
		expect(screen.getByRole("separator", { name: "sidebar.resize" }).getAttribute("aria-valuenow")).toBe("366");
		setPage("chat");
		act(() => useAppStore.getState().setSidebarCollapsed(false));
		expect(screen.getByRole("separator", { name: "sidebar.resize" }).getAttribute("aria-valuenow")).toBe("366");
		expect(container.querySelector("#session-sidebar-panel")?.classList.contains("is-pinned")).toBe(true);
	});

	it("keeps a preview open throughout resizing and resumes delayed closing after release", () => {
		useAppStore.setState({ page: "skills" });
		const { container } = render(<Layout />);
		fireEvent.pointerEnter(screen.getByRole("radio", { name: "nav.chat" }));
		const panel = container.querySelector("#session-sidebar-panel") as HTMLElement;
		const handle = screen.getByRole("separator", { name: "sidebar.resize" });
		pointer(handle, "pointerdown", 300);
		vi.useFakeTimers();
		fireEvent.pointerLeave(panel);
		act(() => vi.advanceTimersByTime(SIDEBAR_PREVIEW_CLOSE_DELAY * 2));
		expect(panel.getAttribute("aria-hidden")).toBe("false");
		pointer(window, "pointermove", 380);
		pointer(window, "pointerup", 380);
		act(() => vi.advanceTimersByTime(SIDEBAR_PREVIEW_CLOSE_DELAY));
		expect(panel.getAttribute("aria-hidden")).toBe("true");
		expect(useAppStore.getState().page).toBe("skills");
		expect(useAppStore.getState().sidebarCollapsed).toBe(false);
	});

	it("previews collapse when dragged 100px past minimum width, commits on release without flashing pre-drag width, and lets the user drag back before release", () => {
		vi.useFakeTimers();
		useAppStore.setState({ sidebarWidth: 300, sidebarCollapsed: false });
		const onResizingChange = vi.fn();
		const { container } = render(<div className="app-layout"><Layout onResizingChange={onResizingChange} /></div>);
		const layoutEl = container.querySelector(".app-layout") as HTMLElement;
		const panel = container.querySelector("#session-sidebar-panel") as HTMLElement;
		const chatTrack = container.querySelector(".inno-desktop-chat-shell") as HTMLElement;
		const handle = screen.getByRole("separator", { name: "sidebar.resize" });
		pointer(handle, "pointerdown", 352);
		// 300 - (352 - 173) = 121px (> 220 - 100 = 120): clamped to 220, not collapsed.
		pointer(window, "pointermove", 173);
		act(() => vi.advanceTimersByTime(32));
		expect(useAppStore.getState().sidebarCollapsed).toBe(false);
		expect(layoutEl.hasAttribute("data-sidebar-drag-collapsed")).toBe(false);
		expect(layoutEl.style.getPropertyValue("--sidebar-content-w")).toContain("220px");

		// 300 - (352 - 172) = 120px (<= 220 - 100): visually collapses while drag stays alive.
		pointer(window, "pointermove", 172);
		act(() => vi.advanceTimersByTime(32));
		expect(useAppStore.getState().sidebarCollapsed).toBe(false);
		expect(layoutEl.hasAttribute("data-sidebar-drag-collapsed")).toBe(true);
		expect(chatTrack.classList.contains("is-drag-collapsed")).toBe(true);
		expect(panel.getAttribute("data-drag-collapsed")).toBe("true");
		expect(document.body.classList.contains("inno-ui-resizing-columns")).toBe(true);

		// Releasing mid-slide commits collapse while keeping 220px until exit settles.
		pointer(window, "pointerup", 172);
		expect(useAppStore.getState().sidebarCollapsed).toBe(true);
		expect(useAppStore.getState().sidebarWidth).toBe(300);
		expect(layoutEl.hasAttribute("data-sidebar-drag-collapsed")).toBe(false);
		expect(layoutEl.style.getPropertyValue("--sidebar-content-w")).toContain("220px");
		expect(document.body.classList.contains("inno-ui-resizing-columns")).toBe(false);
		expect(onResizingChange.mock.calls).toEqual([[true], [false]]);

		// Once exit transitions finish, --sidebar-content-w silently restores to 300px while hidden.
		fireEvent.transitionEnd(panel, { propertyName: "clip-path" });
		fireEvent.transitionEnd(chatTrack, { propertyName: "grid-template-columns" });
		expect(panel.hasAttribute("data-drag-collapsed")).toBe(false);
		expect(layoutEl.style.getPropertyValue("--sidebar-content-w")).toContain("300px");
	});

	it("does not toggle the whole session list inert and back at the start of a collapse", () => {
		const { container } = render(<Layout />);
		const panel = container.querySelector("#session-sidebar-panel")!;
		const observer = new MutationObserver(() => {});
		observer.observe(panel, { attributes: true, attributeFilter: ["inert"] });
		act(() => useAppStore.getState().setSidebarCollapsed(true));
		expect(panel.classList.contains("is-collapsing")).toBe(true);
		expect(observer.takeRecords()).toHaveLength(0);
		observer.disconnect();
	});

	it("restores a drag-collapsed pinned sidebar when dragged back outward before release", () => {
		vi.useFakeTimers();
		useAppStore.setState({ sidebarWidth: 300, sidebarCollapsed: false });
		const { container } = render(<div className="app-layout"><Layout /></div>);
		const layoutEl = container.querySelector(".app-layout") as HTMLElement;
		const panel = container.querySelector("#session-sidebar-panel") as HTMLElement;
		const chatTrack = container.querySelector(".inno-desktop-chat-shell") as HTMLElement;
		const handle = screen.getByRole("separator", { name: "sidebar.resize" });
		pointer(handle, "pointerdown", 352);
		pointer(window, "pointermove", 172);
		act(() => vi.advanceTimersByTime(32));
		expect(layoutEl.hasAttribute("data-sidebar-drag-collapsed")).toBe(true);
		expect(panel.getAttribute("data-drag-collapsed")).toBe("true");

		// Micro-jitter within 20px hysteresis (rawValue = 139) keeps the sidebar hidden.
		pointer(window, "pointermove", 191);
		act(() => vi.advanceTimersByTime(32));
		expect(layoutEl.hasAttribute("data-sidebar-drag-collapsed")).toBe(true);

		// Dragging back past hysteresis (rawValue = 140) brings the sidebar back before release.
		pointer(window, "pointermove", 192);
		act(() => vi.advanceTimersByTime(32));
		expect(layoutEl.hasAttribute("data-sidebar-drag-collapsed")).toBe(false);
		expect(chatTrack.classList.contains("is-drag-collapsed")).toBe(false);
		expect(panel.hasAttribute("data-drag-collapsed")).toBe(false);
		expect(layoutEl.hasAttribute("data-sidebar-drag-restoring")).toBe(true);
		act(() => vi.advanceTimersByTime(240));
		expect(layoutEl.hasAttribute("data-sidebar-drag-restoring")).toBe(false);

		// Continuing outward resizes normally and commits on release without collapsing.
		pointer(window, "pointermove", 332);
		act(() => vi.advanceTimersByTime(32));
		pointer(window, "pointerup", 332);
		expect(useAppStore.getState().sidebarCollapsed).toBe(false);
		expect(useAppStore.getState().sidebarWidth).toBe(280);
	});

	it("advances the reveal on a fast reversal and hands the edge back to the pointer at minimum width", () => {
		vi.useFakeTimers();
		useAppStore.setState({ sidebarWidth: 300, sidebarCollapsed: false });
		const { container } = render(<div className="app-layout"><Layout /></div>);
		const layout = container.querySelector<HTMLElement>(".app-layout")!;
		const track = container.querySelector(".inno-desktop-chat-shell")!;
		const handle = screen.getByRole("separator", { name: "sidebar.resize" });
		class Transition {
			currentTime = 10;
			effect = { getTiming: () => ({ duration: 220 }) };
			constructor(public transitionProperty: string) {}
		}
		vi.stubGlobal("CSSTransition", Transition);
		const grid = new Transition("grid-template-columns");
		const color = new Transition("background-color");
		const animations = vi.fn(() => [grid, color]);
		Object.defineProperty(track, "getAnimations", { value: animations });
		const move = (x: number) => {
			pointer(window, "pointermove", x);
			act(() => vi.advanceTimersByTime(20));
		};
		pointer(handle, "pointerdown", 352);
		move(160);
		move(192);
		move(232);
		expect(grid.currentTime).toBe(110);
		expect(color.currentTime).toBe(10);
		move(210);
		expect(grid.currentTime).toBe(110);
		expect(animations).toHaveBeenCalledOnce();
		move(272);
		expect(layout.hasAttribute("data-sidebar-drag-restoring")).toBe(false);
		move(350);
		expect(layout.style.getPropertyValue("--sidebar-content-w")).toContain("298px");
		expect(useAppStore.getState().sidebarWidth).toBe(300);
		move(155);
		move(336);
		expect(layout.hasAttribute("data-sidebar-drag-restoring")).toBe(false);
		pointer(window, "pointerup", 336);
		expect(useAppStore.getState().sidebarWidth).toBe(284);
		expect(useAppStore.getState().sidebarCollapsed).toBe(false);
	});

	it("settles immediately without replaying collapse animation when released after drag-collapse already finished", () => {
		vi.useFakeTimers();
		useAppStore.setState({ sidebarWidth: 300, sidebarCollapsed: false });
		const { container } = render(<div className="app-layout"><Layout /></div>);
		const layoutEl = container.querySelector(".app-layout") as HTMLElement;
		const panel = container.querySelector("#session-sidebar-panel") as HTMLElement;
		pointer(screen.getByRole("separator", { name: "sidebar.resize" }), "pointerdown", 352);
		pointer(window, "pointermove", 172);
		act(() => vi.advanceTimersByTime(260));
		expect(layoutEl.hasAttribute("data-sidebar-drag-collapsed")).toBe(true);
		pointer(window, "pointerup", 172);
		expect(useAppStore.getState().sidebarCollapsed).toBe(true);
		expect(panel.classList.contains("is-collapsing")).toBe(false);
		expect(panel.classList.contains("is-collapse-settled")).toBe(true);
		expect(panel.getAttribute("aria-hidden")).toBe("true");
		expect(layoutEl.style.getPropertyValue("--sidebar-content-w")).toContain("300px");
	});

	it("cancels a drag-collapsed pinned sidebar on Escape before release", () => {
		vi.useFakeTimers();
		useAppStore.setState({ sidebarWidth: 300, sidebarCollapsed: false });
		const { container } = render(<div className="app-layout"><Layout /></div>);
		const layoutEl = container.querySelector(".app-layout") as HTMLElement;
		const panel = container.querySelector("#session-sidebar-panel") as HTMLElement;
		pointer(screen.getByRole("separator", { name: "sidebar.resize" }), "pointerdown", 352);
		pointer(window, "pointermove", 172);
		act(() => vi.advanceTimersByTime(32));
		expect(layoutEl.hasAttribute("data-sidebar-drag-collapsed")).toBe(true);
		fireEvent.keyDown(window, { key: "Escape" });
		expect(useAppStore.getState().sidebarCollapsed).toBe(false);
		expect(useAppStore.getState().sidebarWidth).toBe(300);
		expect(layoutEl.hasAttribute("data-sidebar-drag-collapsed")).toBe(false);
		expect(panel.hasAttribute("data-drag-collapsed")).toBe(false);
		expect(layoutEl.style.getPropertyValue("--sidebar-content-w")).toContain("300px");
	});

	it.each(["panel", "chatTrack", "both"])("settles a drag collapse when %s end events are missing", (missing) => {
		vi.useFakeTimers();
		useAppStore.setState({ sidebarWidth: 300 });
		const { container } = render(<div className="app-layout"><Layout /></div>);
		const layout = container.querySelector<HTMLElement>(".app-layout")!;
		const panel = container.querySelector<HTMLElement>("#session-sidebar-panel")!;
		const track = container.querySelector<HTMLElement>(".inno-desktop-chat-shell")!;
		pointer(screen.getByRole("separator", { name: "sidebar.resize" }), "pointerdown", 352);
		pointer(window, "pointermove", 173);
		act(() => vi.advanceTimersByTime(32));
		pointer(window, "pointermove", 172);
		act(() => vi.advanceTimersByTime(32));
		pointer(window, "pointerup", 172);
		if (missing === "panel") fireEvent.transitionEnd(track, { propertyName: "grid-template-columns" });
		if (missing === "chatTrack") fireEvent.transitionEnd(panel, { propertyName: "clip-path" });
		act(() => vi.advanceTimersByTime(160));
		expect(panel.classList.contains("is-collapsing")).toBe(true);
		expect(layout.style.getPropertyValue("--sidebar-content-w")).toContain("220px");
		act(() => vi.advanceTimersByTime(200));
		expect(panel.classList.contains("is-collapse-settled")).toBe(true);
		expect(panel.getAttribute("aria-hidden")).toBe("true");
		expect(layout.style.getPropertyValue("--sidebar-content-w")).toContain("300px");
	});

	it("settles a reduced-motion collapse without waiting for a disabled CSS animation", () => {
		vi.stubGlobal("matchMedia", vi.fn((query: string) => ({
			matches: query === "(prefers-reduced-motion: reduce)", addEventListener: vi.fn(), removeEventListener: vi.fn(),
		})));
		const { container } = render(<Layout />);
		act(() => useAppStore.getState().setSidebarCollapsed(true));
		const panel = container.querySelector<HTMLElement>("#session-sidebar-panel")!;
		expect(panel.getAttribute("aria-hidden")).toBe("true");
		expect(panel.classList.contains("is-collapse-settled")).toBe(true);
	});

	it("plays the full first reveal and ignores a cancelled collapse's timeout", () => {
		vi.useFakeTimers();
		const { container } = render(<Layout />);
		const panel = container.querySelector<HTMLElement>("#session-sidebar-panel")!;
		act(() => useAppStore.getState().setSidebarCollapsed(true));
		act(() => vi.advanceTimersByTime(100));
		act(() => useAppStore.getState().setSidebarCollapsed(false));
		expect(panel.classList.contains("is-expanding")).toBe(true);
		act(() => vi.advanceTimersByTime(180));
		expect(panel.classList.contains("is-expanding")).toBe(true);
		act(() => vi.advanceTimersByTime(200));
		expect(panel.getAttribute("aria-hidden")).toBe("false");
		expect(panel.classList.contains("is-expanding")).toBe(false);
	});

	it("hides a hover preview sidebar when dragged 100px past minimum, restores on drag-back, and closes on release", () => {
		vi.useFakeTimers();
		useAppStore.setState({ page: "skills", sidebarWidth: 300, sidebarCollapsed: false });
		const { container } = render(<Layout />);
		fireEvent.pointerEnter(screen.getByRole("radio", { name: "nav.chat" }));
		const panel = container.querySelector("#session-sidebar-panel") as HTMLElement;
		expect(panel.getAttribute("aria-hidden")).toBe("false");
		const handle = screen.getByRole("separator", { name: "sidebar.resize" });
		pointer(handle, "pointerdown", 352);
		pointer(window, "pointermove", 172);
		act(() => vi.advanceTimersByTime(32));
		expect(panel.getAttribute("data-drag-collapsed")).toBe("true");
		expect(panel.getAttribute("aria-hidden")).toBe("false");
		// Dragging back out restores the floating preview before release.
		pointer(window, "pointermove", 192);
		act(() => vi.advanceTimersByTime(32));
		expect(panel.hasAttribute("data-drag-collapsed")).toBe(false);
		// Dragging inward again and releasing commits the close without overwriting width.
		pointer(window, "pointermove", 172);
		act(() => vi.advanceTimersByTime(32));
		pointer(window, "pointerup", 172);
		expect(panel.hasAttribute("data-drag-collapsed")).toBe(false);
		expect(panel.getAttribute("aria-hidden")).toBe("true");
		expect(useAppStore.getState().sidebarWidth).toBe(300);
		expect(useAppStore.getState().sidebarCollapsed).toBe(false);
	});

	it("supports vertical keyboard selection", async () => {
		render(<Layout />);
		const messages = screen.getByRole("radio", { name: "nav.chat" });
		fireEvent.keyDown(messages, { key: "ArrowDown" });
		await screen.findByRole("article", { name: "Sidebar files" });
		const files = screen.getByRole("radio", { name: "nav.files" });
		expect(document.activeElement).toBe(files);
		expect(files.getAttribute("aria-checked")).toBe("true");
		fireEvent.keyDown(files, { key: "Home" });
		await waitFor(() => expect(document.activeElement).toBe(messages));
		expect(messages.getAttribute("aria-checked")).toBe("true");
	});

	it("commits an explicit panel selection while the chat sidebar remains collapsed", async () => {
		useAppStore.setState({ sidebarCollapsed: true });
		const { container } = render(<Layout />);
		const panel = container.querySelector("#session-sidebar-panel")!;
		fireEvent.pointerEnter(screen.getByRole("radio", { name: "nav.files" }));
		await screen.findByRole("article", { name: "Sidebar files" });
		fireEvent.click(screen.getByRole("radio", { name: "nav.chat" }));
		expect(panel.getAttribute("aria-label")).toBe("nav.chat");
		expect(useAppStore.getState().sidebarCollapsed).toBe(true);
		act(() => useAppStore.getState().setSidebarCollapsed(false));
		expect(panel.getAttribute("aria-label")).toBe("nav.chat");
	});

	it("opens a hovered file through the existing preview action without forcing the sidebar open", async () => {
		useAppStore.setState({ page: "learner" });
		useAppStore.setState({ sidebarCollapsed: true });
		const onPreviewFile = vi.fn();
		render(<Layout onPreviewFile={onPreviewFile} />);
		fireEvent.pointerEnter(screen.getByRole("radio", { name: "nav.chat" }));
		fireEvent.pointerEnter(screen.getByRole("radio", { name: "nav.files" }));
		fireEvent.click(await screen.findByRole("button", { name: "Open file" }));
		expect(useAppStore.getState().page).toBe("chat");
		expect(useAppStore.getState().sidebarCollapsed).toBe(true);
		expect(onPreviewFile).toHaveBeenCalledWith(560);
	});

	it("keeps the left session sidebar open and right file sidebar collapsed when opening a workspace conversation in a narrow desktop window", () => {
		vi.stubGlobal("innerWidth", 900);
		vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
		const openSessionSpy = vi.fn(async () => undefined);
		setTestWorkspaces([{
			id: "ws-1",
			name: "Demo Workspace",
			path: "/tmp/demo",
			kind: "directory",
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
		} as any]);
		useSessionsStore.setState({
			openSession: openSessionSpy,
			sessions: [{
				id: "sess-1",
				name: "Workspace Chat",
				workspaceId: "ws-1",
				channels: [],
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			} as any],
		});

		render(<Layout />);
		fireEvent.click(screen.getAllByText("Workspace Chat")[0]);

		expect(openSessionSpy).toHaveBeenCalledWith("sess-1");
		expect(useAppStore.getState().sidebarCollapsed).toBe(false);
		expect(useAppStore.getState().workspaceMode).toBe("collapsed");
	});

	it("does not auto-open the right file sidebar when opening a workspace conversation in a wide desktop window", () => {
		vi.stubGlobal("innerWidth", 1600);
		const openSessionSpy = vi.fn(async () => undefined);
		setTestWorkspaces([{
			id: "ws-1",
			name: "Demo Workspace",
			path: "/tmp/demo",
			kind: "directory",
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
		} as any]);
		useSessionsStore.setState({
			openSession: openSessionSpy,
			sessions: [{
				id: "sess-1",
				name: "Workspace Chat",
				workspaceId: "ws-1",
				channels: [],
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			} as any],
		});

		render(<Layout />);
		fireEvent.click(screen.getAllByText("Workspace Chat")[0]);

		expect(openSessionSpy).toHaveBeenCalledWith("sess-1");
		expect(useAppStore.getState().sidebarCollapsed).toBe(false);
		expect(useAppStore.getState().workspaceMode).toBe("collapsed");
	});

	it("keeps the left session sidebar open and right file sidebar collapsed when starting a new chat in a workspace", () => {
		vi.stubGlobal("innerWidth", 900);
		vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
		const beginNewSessionSpy = vi.fn();
		setTestWorkspaces([{
			id: "ws-1",
			name: "Demo Workspace",
			path: "/tmp/demo",
			kind: "directory",
			createdAt: "2026-01-01T00:00:00.000Z",
			updatedAt: "2026-01-01T00:00:00.000Z",
		} as any]);
		useSessionsStore.setState({ beginNewSessionIn: beginNewSessionSpy, sessions: [] });

		render(<Layout />);
		fireEvent.click(screen.getByRole("button", { name: "sidebar.newChatInWorkspace" }));

		expect(beginNewSessionSpy).toHaveBeenCalledWith("ws-1");
		expect(useAppStore.getState().sidebarCollapsed).toBe(false);
		expect(useAppStore.getState().workspaceMode).toBe("collapsed");
	});
});

function makeSession(id: string, name: string, updatedAt: string, extra: Record<string, unknown> = {}) {
	return {
		id,
		name,
		hasTopic: true,
		preview: `Preview for ${name}`,
		channels: ["web"],
		origin: "web",
		createdAt: updatedAt,
		updatedAt,
		...extra,
	} as any;
}

describe("Session sidebar view classifier, temporary chats pagination, and auto-reveal", () => {
	beforeEach(() => {
		vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
		localStorage.clear();
		useAppStore.setState({ page: "chat" });
		useAppStore.setState({ sidebarCollapsed: false });
		useAppStore.setState({ sidebarWidth: 246 });
		useAppStore.setState({ workspaceMode: "collapsed" });
		useAppStore.setState({ workspaceWidth: 520 });
		vi.stubGlobal("innerWidth", 1600);
		useSessionsStore.setState(useSessionsStore.getInitialState(), true);
		setTestWorkspaces([]);
		useWorkspaceStore.setState({ activeWorkspaceId: null });
	});

	afterEach(() => {
		cleanup();
		useSessionsStore.setState(useSessionsStore.getInitialState(), true);
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	it.each([
		{ view: "welcome page", hasSessions: false, currentSessionId: null, expectedWorkspaceId: "ws-target" },
		{ view: "welcome page", hasSessions: true, currentSessionId: null, expectedWorkspaceId: "ws-target" },
		{ view: "open temporary conversation", hasSessions: false, currentSessionId: "other", expectedWorkspaceId: undefined },
		{ view: "open temporary conversation", hasSessions: true, currentSessionId: "other", expectedWorkspaceId: undefined },
	])("toggles a workspace (has sessions: $hasSessions) from the $view", ({ hasSessions, currentSessionId, expectedWorkspaceId }) => {
		const timestamp = "2026-01-01T00:00:00.000Z";
		const activeWorkspaceId = currentSessionId ? "ws-temp" : null;
		useWorkspaceStore.setState({ activeWorkspaceId });
		useSessionsStore.setState({
			currentSessionId,
			sessions: hasSessions ? [makeSession("chat", "Workspace Chat", timestamp)] : [],
		});
		setTestWorkspaces([{
			id: "ws-target",
			name: "Target Workspace",
			relPath: "target",
			isTemp: false,
			sessionIds: hasSessions ? ["chat"] : [],
			createdAt: timestamp,
			updatedAt: timestamp,
		}]);
		render(<Layout />);
		const title = screen.getByText("Target Workspace", { ignore: '[aria-hidden="true"]' });
		const button = title.closest("button")!;
		const collapsedTitle = "inno-sidebar-workspace-title--collapsed";

		expect(title.classList.contains(collapsedTitle)).toBe(true);
		fireEvent.click(button);
		expect(useSessionsStore.getState().preselectedWorkspaceId).toBe(expectedWorkspaceId);
		expect(useWorkspaceStore.getState().activeWorkspaceId).toBe(activeWorkspaceId);
		expect(title.classList.contains(collapsedTitle)).toBe(false);

		fireEvent.click(button);
		expect(title.classList.contains(collapsedTitle)).toBe(true);
		expect(useSessionsStore.getState().preselectedWorkspaceId).toBe(expectedWorkspaceId);
		expect(useWorkspaceStore.getState().activeWorkspaceId).toBe(activeWorkspaceId);
		expect(useSessionsStore.getState().currentSessionId).toBe(currentSessionId);

		fireEvent.click(button);
		expect(title.classList.contains(collapsedTitle)).toBe(false);
	});

	it("toggles all pinned, regular, and temporary conversation lists without closing the active chat", async () => {
		const timestamp = "2026-01-01T00:00:00.000Z";
		setTestWorkspaces([
			{ id: "pinned", name: "Pinned Workspace" },
			{ id: "regular", name: "Regular Workspace" },
		].map(({ id, name }) => ({
			id, name, relPath: id, isTemp: false, sessionIds: [`${id}-chat`], createdAt: timestamp, updatedAt: timestamp,
		})));
		localStorage.setItem("inno.sidebarPinnedWorkspaces", JSON.stringify(["pinned"]));
		useSessionsStore.setState({
			sessions: [
				makeSession("pinned-chat", "Pinned Chat", timestamp),
				makeSession("regular-chat", "Regular Chat", timestamp),
				makeSession("temp-chat", "Temporary Chat", timestamp),
			],
			currentSessionId: "pinned-chat",
		});
		useWorkspaceStore.setState({ activeWorkspaceId: "pinned" });

		render(<Layout />);
		const pinned = screen.getByText("Pinned Workspace", { ignore: '[aria-hidden="true"]' }).closest("button")!;
		const regular = screen.getByText("Regular Workspace", { ignore: '[aria-hidden="true"]' }).closest("button")!;
		const temporary = screen.getByRole("button", { name: "sidebar.recent" });
		fireEvent.click(regular);
		for (const group of [pinned, regular, temporary]) expect(group.getAttribute("aria-expanded")).toBe("true");

		fireEvent.keyDown(screen.getByRole("button", { name: "sidebar.actions" }), { key: "Enter" });
		fireEvent.click(await screen.findByRole("menuitem", { name: "sidebar.collapseAllConversations" }));
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

		for (const group of [pinned, regular, temporary]) expect(group.getAttribute("aria-expanded")).toBe("false");

		const pinnedSection = screen.getByRole("button", { name: "sidebar.pinnedProjects" });
		fireEvent.click(pinnedSection);
		fireEvent.keyDown(screen.getByRole("button", { name: "sidebar.actions" }), { key: "Enter" });
		fireEvent.click(await screen.findByRole("menuitem", { name: "sidebar.expandAllConversations" }));
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

		expect(screen.getByRole("button", { name: "sidebar.pinnedProjects" }).getAttribute("aria-expanded")).toBe("true");
		const reopenedPinned = screen.getByText("Pinned Workspace", { ignore: '[aria-hidden="true"]' }).closest("button")!;
		for (const group of [reopenedPinned, regular, temporary]) expect(group.getAttribute("aria-expanded")).toBe("true");
		expect(useSessionsStore.getState().currentSessionId).toBe("pinned-chat");
		fireEvent.keyDown(screen.getByRole("button", { name: "sidebar.actions" }), { key: "Enter" });
		expect(await screen.findByRole("menuitem", { name: "sidebar.collapseAllConversations" })).toBeTruthy();
	});

	it("refreshes the session list from the sidebar actions menu", async () => {
		const load = vi.fn(async () => undefined);
		useSessionsStore.setState({ load });
		render(<Layout />);
		fireEvent.keyDown(screen.getByRole("button", { name: "sidebar.actions" }), { key: "Enter" });
		fireEvent.click(await screen.findByRole("menuitem", { name: "common.refresh" }));
		expect(load).toHaveBeenCalledOnce();
	});

	it("shows the queue position and distinguishes streaming from live and restored questions", () => {
		const timestamp = "2026-01-20T00:00:00.000Z";
		const previousQueue = useChatStore.getState().chatQueue;
		useSessionsStore.setState({
			sessions: [
				makeSession("running", "Running", timestamp),
				makeSession("live-question", "Live question", timestamp),
				makeSession("queued", "Queued", timestamp),
				{ ...makeSession("restored", "Restored question", timestamp), hasPendingQuestion: true },
			],
		});
		useChatStore.setState({
			chatQueue: [
				{ sessionId: "running", turnId: "run", status: "running", questionPending: false, promptPreview: "", createdAt: timestamp },
				{ sessionId: "live-question", turnId: "ask", status: "running", questionPending: true, promptPreview: "", createdAt: timestamp },
				{ sessionId: "queued", turnId: "wait", status: "queued", questionPending: false, promptPreview: "", createdAt: timestamp },
			],
		});
		try {
			const { container } = render(<Layout />);
			expect(container.querySelector('[data-session-id="running"] [data-sidebar-icon="running"]')).toBeTruthy();
			for (const id of ["live-question", "restored"]) {
				const row = container.querySelector(`[data-session-id="${id}"]`)!;
				const indicator = row.querySelector('[data-live="waiting_answer"]');
				expect(indicator?.querySelector('[data-sidebar-icon="waiting_answer"]')).toBeTruthy();
				expect(indicator?.getAttribute("data-live-restored")).toBe(id === "restored" ? "true" : null);
				expect(row.textContent).toContain(
					id === "restored" ? "sidebar.statusWaitingAnswerInterrupted" : "sidebar.statusWaitingAnswer",
				);
			}
			expect(container.querySelector('[data-session-id="queued"] [data-sidebar-icon="queued"] text')?.textContent).toBe("1");
		} finally {
			useChatStore.setState({ chatQueue: previousQueue });
		}
	});

	it("dims the active session waiting icon when its pending question was restored after restart", () => {
		const timestamp = "2026-01-20T00:00:00.000Z";
		const previousPending = useChatStore.getState().pendingQuestion;
		const previousQueue = useChatStore.getState().chatQueue;
		const previousOpening = useSessionsStore.getState().openingSessionId;
		useSessionsStore.setState({
			sessions: [{ ...makeSession("cur", "Current", timestamp), hasPendingQuestion: true }],
			currentSessionId: "cur",
		});
		useChatStore.setState({ chatQueue: [] });
		try {
			// While openSession() awaits history after detach() cleared pendingQuestion,
			// keep showing the restored badge instead of flashing it away.
			useSessionsStore.setState({ openingSessionId: "cur" });
			useChatStore.setState({ pendingQuestion: null });
			const opening = render(<Layout />);
			const openingIndicator = opening.container.querySelector('[data-session-id="cur"] [data-live="waiting_answer"]');
			expect(openingIndicator?.getAttribute("data-live-restored")).toBe("true");
			expect(openingIndicator?.textContent).toContain("sidebar.statusWaitingAnswerInterrupted");
			expect(opening.container.querySelector('[data-session-id="cur"] .inno-sidebar-session-actions .animate-spin')).toBeNull();
			opening.unmount();

			useSessionsStore.setState({ openingSessionId: null });
			useChatStore.setState({
				pendingQuestion: {
					questionId: "q-restored",
					sessionId: "cur",
					turnId: "old-turn",
					restored: true,
					params: { questions: [] } as any,
				},
			});
			const first = render(<Layout />);
			expect(first.container.querySelector('[data-session-id="cur"] [data-live="waiting_answer"]')?.getAttribute("data-live-restored")).toBe("true");
			first.unmount();
			useChatStore.setState({
				pendingQuestion: {
					questionId: "q-live",
					sessionId: "cur",
					turnId: "live-turn",
					params: { questions: [] } as any,
				},
			});
			const second = render(<Layout />);
			expect(second.container.querySelector('[data-session-id="cur"] [data-live="waiting_answer"]')?.getAttribute("data-live-restored")).toBeNull();
		} finally {
			useSessionsStore.setState({ openingSessionId: previousOpening });
			useChatStore.setState({ pendingQuestion: previousPending, chatQueue: previousQueue });
		}
	});

	it("shows a static completion badge for a background chat until it is opened", async () => {
		const date = "2026-01-20T00:00:00.000Z";
		useSessionsStore.setState({
			sessions: [
				{ ...makeSession("finished", "Finished", date), hasPendingQuestion: true },
				makeSession("current", "Current", date),
				makeSession("aborted", "Aborted", date),
			],
			currentSessionId: "current",
		});
		const queue = vi.spyOn(chatApi, "getChatQueue").mockResolvedValue({
			active: [],
			completed: [{ sessionId: "finished", turnId: "finished-turn" }, { sessionId: "current", turnId: "current-turn" }],
		});
		try {
			render(<Layout />);
			await act(() => useChatStore.getState().refreshQueue());
			const badge = screen.getByText("sidebar.statusCompleted");
			expect(badge.closest("[data-session-id]")?.getAttribute("data-session-id")).toBe("finished");
			expect(badge.parentElement?.querySelector('[data-sidebar-icon="completed"]')).toBeTruthy();

			act(() => useSessionsStore.getState().selectSession("finished"));
			expect(screen.queryByText("sidebar.statusCompleted")).toBeNull();

			act(() => useSessionsStore.getState().selectSession("current"));
			await act(() => useChatStore.getState().refreshQueue());
			expect(screen.queryByText("sidebar.statusCompleted")).toBeNull();
			expect(JSON.parse(localStorage.getItem("inno.seenCompletedTurns") ?? "{}")).toMatchObject({
				finished: "finished-turn",
				current: "current-turn",
			});
		} finally {
			queue.mockResolvedValue({ active: [] });
			await act(() => useChatStore.getState().refreshQueue());
			queue.mockRestore();
		}
	});

	it("shows a one-time incomplete badge for background unfinished and crashed sessions and persists dismissal", async () => {
		const date = "2026-01-20T00:00:00.000Z";
		useSessionsStore.setState({
			sessions: [
				{
					...makeSession("crashed", "Crashed", date),
					lastUnfinishedTurn: { turnId: "crash-turn-1", status: "interrupted" },
				},
				{
					...makeSession("crashed-question", "Crashed Question", date),
					hasPendingQuestion: true,
					lastUnfinishedTurn: { turnId: "crash-q-turn", status: "interrupted" },
				},
				makeSession("bg-error", "Bg Error", date),
				makeSession("current", "Current", date),
			],
			currentSessionId: "current",
		});
		const queue = vi.spyOn(chatApi, "getChatQueue").mockResolvedValue({
			active: [],
			unfinished: [
				{ sessionId: "bg-error", turnId: "err-turn-1", status: "error" },
				{ sessionId: "current", turnId: "current-err-turn", status: "error" },
			],
		});
		try {
			render(<Layout />);
			await act(() => useChatStore.getState().refreshQueue());
			const badges = screen.getAllByText("sidebar.statusIncomplete");
			const sessionIds = badges.map((el) => el.closest("[data-session-id]")?.getAttribute("data-session-id")).sort();
			expect(sessionIds).toEqual(["bg-error", "crashed"]);
			for (const badge of badges) {
				expect(badge.parentElement?.querySelector('[data-sidebar-icon="incomplete"]')).toBeTruthy();
			}
			// Restored pending question keeps higher priority than incomplete.
			const questionCard = document.querySelector('[data-session-id="crashed-question"]');
			expect(questionCard?.querySelector('[data-live="waiting_answer"][data-live-restored="true"]')).toBeTruthy();

			// Opening each session once clears its marker and persists turnId in localStorage.
			act(() => useSessionsStore.getState().selectSession("crashed"));
			act(() => useSessionsStore.getState().selectSession("bg-error"));
			expect(screen.queryByText("sidebar.statusIncomplete")).toBeNull();
			expect(JSON.parse(localStorage.getItem("inno.seenUnfinishedTurns") ?? "{}")).toMatchObject({
				crashed: "crash-turn-1",
				"bg-error": "err-turn-1",
				current: "current-err-turn",
			});

			// A newer unfinished turnId on the same session lights up once again.
			act(() => {
				useSessionsStore.setState({
					sessions: [
						{
							...makeSession("crashed", "Crashed", date),
							lastUnfinishedTurn: { turnId: "crash-turn-2", status: "interrupted" },
						},
						makeSession("current", "Current", date),
					],
					currentSessionId: "current",
				});
			});
			const renewed = screen.getByText("sidebar.statusIncomplete");
			expect(renewed.closest("[data-session-id]")?.getAttribute("data-session-id")).toBe("crashed");
		} finally {
			queue.mockResolvedValue({ active: [] });
			await act(() => useChatStore.getState().refreshQueue());
			queue.mockRestore();
			useChatStore.setState({
				backgroundUnfinishedSessionIds: new Set<string>(),
				seenUnfinishedTurns: new Map<string, string>(),
			});
			localStorage.clear();
		}
	});

	it("omits the Web channel badge on sidebar session cards while keeping non-web badges", () => {
		const date = "2026-01-20T00:00:00.000Z";
		useSessionsStore.setState({
			sessions: [
				{ ...makeSession("web-chat", "Web Chat", date), workspaceId: "ws-1", origin: "web", channels: ["web"] },
				{ ...makeSession("sched-chat", "Check-in Chat", date), workspaceId: "ws-1", origin: "scheduler", channels: ["scheduler"] },
				{ ...makeSession("feishu-chat", "Feishu Chat", date), workspaceId: "ws-1", origin: "feishu", channels: ["feishu"] },
			],
			currentSessionId: "web-chat",
		});
		useWorkspaceStore.setState({ activeWorkspaceId: "ws-1" });
		setTestWorkspaces([
			{
				id: "ws-1",
				name: "Alpha",
				relPath: "alpha",
				isTemp: false,
				sessionIds: ["web-chat", "sched-chat", "feishu-chat"],
				createdAt: date,
				updatedAt: date,
			},
		]);

		render(<Layout />);

		const webCard = document.querySelector("[data-session-id='web-chat']");
		const schedCard = document.querySelector("[data-session-id='sched-chat']");
		const feishuCard = document.querySelector("[data-session-id='feishu-chat']");
		expect(webCard).not.toBeNull();
		expect(webCard?.querySelector(".inno-sidebar-channel-badge")).toBeNull();
		expect(schedCard?.querySelector(".inno-sidebar-channel-badge")?.textContent).toBe("sidebar.channelScheduler");
		expect(feishuCard?.querySelector(".inno-sidebar-channel-badge")?.textContent).toBe("Feishu");
	});

	it.each([false, true])("starts a temporary chat from its section (has existing chats: %s)", (hasChats) => {
		const timestamp = "2026-01-20T00:00:00.000Z";
		useSessionsStore.setState({
			sessions: hasChats ? [makeSession("temp-chat", "Temporary Chat", timestamp)] : [],
			currentSessionId: "current",
			preselectedWorkspaceId: "named-workspace",
		});
		const originalLoadTree = useWorkspaceStore.getState().loadTree;
		const loadTree = vi.fn(async () => undefined);
		useWorkspaceStore.setState({ activeWorkspaceId: "named-workspace", loadTree });

		try {
			render(<Layout />);
			const section = within(screen.getByRole("region", { name: "sidebar.recent" }));
			if (hasChats) fireEvent.click(section.getByRole("button", { name: "sidebar.recent" }));
			fireEvent.click(section.getByRole("button", { name: "sidebar.newTemporaryChat" }));

			expect(useSessionsStore.getState().isWelcomeView()).toBe(true);
			expect(useSessionsStore.getState().currentSessionId).toBeNull();
			expect(useSessionsStore.getState().preselectedWorkspaceId).toBeNull();
			expect(useWorkspaceStore.getState().activeWorkspaceId).toBeNull();
			if (hasChats) expect(section.getByRole("button", { name: "sidebar.recent" }).getAttribute("aria-expanded")).toBe("false");
		} finally {
			useWorkspaceStore.setState({ loadTree: originalLoadTree });
		}
	});

	it("shows 5 temporary chats by default and expands 5 more per click", () => {
		const tempSessions = Array.from({ length: 12 }, (_, index) =>
			makeSession(`temp-${index + 1}`, `Temp Chat ${index + 1}`, new Date(Date.UTC(2026, 0, 20 - index)).toISOString()),
		);
		useSessionsStore.setState({ sessions: tempSessions });

		const { container } = render(<Layout />);
		expect(container.querySelectorAll("[data-session-id]").length).toBe(5);
		expect(screen.getByRole("button", { name: "sidebar.showMore" })).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "sidebar.showMore" }));
		expect(container.querySelectorAll("[data-session-id]").length).toBe(10);

		fireEvent.click(screen.getByRole("button", { name: "sidebar.showMore" }));
		expect(container.querySelectorAll("[data-session-id]").length).toBe(12);
		expect(screen.queryByRole("button", { name: "sidebar.showMore" })).toBeNull();
	});

	it("mounts only the initial open workspace and keeps rows alive until their collapse finishes", () => {
		vi.useFakeTimers();
		const timestamp = "2026-12-01T10:00:00.000Z";
		const groups = Array.from({ length: 20 }, (_, i) => ({
			id: `ws-${i}`, name: `Workspace ${i}`, relPath: `ws-${i}`, isTemp: false,
			sessionIds: Array.from({ length: 5 }, (_, j) => `s-${i}-${j}`),
			createdAt: timestamp, updatedAt: timestamp,
		}));
		setTestWorkspaces(groups);
		useWorkspaceStore.setState({ activeWorkspaceId: "ws-0" });
		useSessionsStore.setState({ sessions: groups.flatMap((group) => group.sessionIds.map((id) => makeSession(id, `Chat ${id}`, timestamp))) });
		const { container } = render(<Layout />);
		const rows = () => container.querySelectorAll("[data-session-id]");
		expect(rows()).toHaveLength(5);
		const group = screen.getByRole("button", { name: "Workspace 1" });
		fireEvent.click(group);
		act(() => vi.advanceTimersByTime(300));
		expect(rows()).toHaveLength(10);
		fireEvent.click(group);
		expect(rows()).toHaveLength(10);
		act(() => vi.advanceTimersByTime(300));
		expect(rows()).toHaveLength(5);
	});

	it("switches between workspace grouping and flat conversation list with workspace badges and bottom archived group", () => {
		setTestWorkspaces([
			{
				id: "ws-alpha",
				name: "Alpha Space",
				path: "/tmp/alpha",
				kind: "directory",
				isTemp: false,
				sessionIds: ["s-1", "s-arch"],
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			} as any,
		]);
		useSessionsStore.setState({
			sessions: [
				makeSession("s-1", "Alpha Discussion", "2026-01-10T10:00:00.000Z"),
				makeSession("s-2", "Quick Question", "2026-01-11T10:00:00.000Z"),
				makeSession("s-arch", "Old Archived Chat", "2026-01-05T10:00:00.000Z", { archived: true }),
			],
		});

		const { container } = render(<Layout />);
		const toggleButton = screen.getByRole("button", { name: "sidebar.switchToSessions" });
		fireEvent.click(toggleButton);
		expect(screen.getByRole("button", { name: "sidebar.switchToWorkspaces" })).toBeTruthy();
		expect(localStorage.getItem("inno.sidebarListMode")).toBe("sessions");

		// Both non-archived sessions appear flat with their workspace badges
		const workspacesView = container.querySelector<HTMLElement>('[data-sidebar-list-view="workspaces"]')!;
		const sessionsView = container.querySelector<HTMLElement>('[data-sidebar-list-view="sessions"]')!;
		expect(workspacesView.hidden).toBe(true);
		expect(sessionsView.hidden).toBe(false);
		expect(workspacesView.querySelector("[data-session-id]")).toBeNull();

		const cards = Array.from(sessionsView.querySelectorAll<HTMLElement>("[data-session-id]"));
		expect(cards.map((el) => el.getAttribute("data-session-id"))).toEqual(["s-2", "s-1"]);
		expect(cards[0].querySelector(".inno-sidebar-session-workspace-badge")).toBeNull();
		expect(cards[0].textContent).toContain("Preview for Quick Question");
		expect(cards[1].querySelector(".inno-sidebar-session-workspace-badge")?.textContent).toContain("Alpha Space");
		expect(cards[1].textContent).not.toContain("Preview for Alpha Discussion");

		// Archived group remains collapsible at the bottom
		const archivedHeader = sessionsView.querySelector('[data-workspace-id="archived"]');
		expect(archivedHeader).toBeTruthy();
		expect(sessionsView.querySelector('[data-session-id="s-arch"]')).toBeNull();

		// Clicking again toggles right back to workspaces view
		fireEvent.click(screen.getByRole("button", { name: "sidebar.switchToWorkspaces" }));
		expect(workspacesView.hidden).toBe(false);
		expect(sessionsView.hidden).toBe(true);
		expect(sessionsView.querySelector("[data-session-id]")).toBeNull();
		expect(localStorage.getItem("inno.sidebarListMode")).toBe("workspaces");
	});

	it("auto-expands a collapsed workspace and pagination and scrolls the active session into view", () => {
		vi.useFakeTimers();
		const scrollIntoViewMock = vi.fn();
		Element.prototype.scrollIntoView = scrollIntoViewMock;

		const wsBSessions = Array.from({ length: 7 }, (_, index) =>
			makeSession(`wsb-${index + 1}`, `WSB Chat ${index + 1}`, new Date(Date.UTC(2026, 0, 15 - index)).toISOString()),
		);
		setTestWorkspaces([
			{
				id: "ws-a",
				name: "Workspace A",
				path: "/tmp/a",
				kind: "directory",
				isTemp: false,
				sessionIds: ["wsa-1"],
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			} as any,
			{
				id: "ws-b",
				name: "Workspace B",
				path: "/tmp/b",
				kind: "directory",
				isTemp: false,
				sessionIds: wsBSessions.map((s) => s.id),
				createdAt: "2026-01-01T00:00:00.000Z",
				updatedAt: "2026-01-01T00:00:00.000Z",
			} as any,
		]);
		useSessionsStore.setState({
			sessions: [
				makeSession("wsa-1", "WSA Chat 1", "2026-01-20T00:00:00.000Z"),
				...wsBSessions,
			],
			currentSessionId: "wsa-1",
		});
		useWorkspaceStore.setState({ activeWorkspaceId: "ws-a" });

		const { container } = render(<Layout />);
		// Initially ws-b is collapsed so wsb-7 is not rendered
		expect(container.querySelector('[data-session-id="wsb-7"]')).toBeNull();

		// Switch to the 7th session in ws-b
		act(() => {
			useWorkspaceStore.setState({ activeWorkspaceId: "ws-b" });
			useSessionsStore.setState({ currentSessionId: "wsb-7" });
		});
		act(() => {
			vi.advanceTimersByTime(300);
		});

		expect(container.querySelector('[data-session-id="wsb-7"]')).toBeTruthy();
		expect(scrollIntoViewMock).toHaveBeenCalledWith({ block: "center", behavior: "smooth" });
	});

	it("auto-expands collapsed temporary chats section and pagination when activating a hidden temporary chat", () => {
		vi.useFakeTimers();
		const scrollIntoViewMock = vi.fn();
		Element.prototype.scrollIntoView = scrollIntoViewMock;

		const tempSessions = Array.from({ length: 8 }, (_, index) =>
			makeSession(`temp-${index + 1}`, `Temp ${index + 1}`, new Date(Date.UTC(2026, 0, 20 - index)).toISOString()),
		);
		useSessionsStore.setState({ sessions: tempSessions });

		const { container } = render(<Layout />);
		// Collapse the temporary chats section manually
		fireEvent.click(screen.getByRole("button", { name: "sidebar.recent" }));
		act(() => {
			vi.advanceTimersByTime(300);
		});
		expect(container.querySelector('[data-session-id="temp-8"]')).toBeNull();

		// Activate temp-8 (beyond the initial 5 items and inside collapsed section)
		act(() => {
			useSessionsStore.setState({ currentSessionId: "temp-8" });
		});
		act(() => {
			vi.advanceTimersByTime(300);
		});

		expect(container.querySelector('[data-session-id="temp-8"]')).toBeTruthy();
		expect(scrollIntoViewMock).toHaveBeenCalledWith({ block: "center", behavior: "smooth" });
	});

	it("indents workspace group sessions while keeping temporary chats and flat sessions view unindented", () => {
		const timestamp = "2026-12-01T10:00:00.000Z";
		setTestWorkspaces([
			{ id: "ws-1", name: "Math", relPath: "ws-1", isTemp: false, sessionIds: ["s-ws"], createdAt: timestamp, updatedAt: timestamp },
		]);
		useWorkspaceStore.setState({ activeWorkspaceId: "ws-1" });
		useSessionsStore.setState({
			sessions: [
				makeSession("s-ws", "Workspace chat", timestamp, { workspaceId: "ws-1" }),
				makeSession("s-temp", "Temporary chat", timestamp),
			],
		});

		const { container } = render(<Layout />);
		const wsCard = container.querySelector('[data-sidebar-list-view="workspaces"] [data-session-id="s-ws"]');
		const tempCard = container.querySelector('[data-sidebar-list-view="workspaces"] [data-session-id="s-temp"]');
		expect(wsCard?.closest(".inno-sidebar-group-sessions")).toBeTruthy();
		expect(tempCard?.closest(".inno-sidebar-group-sessions")).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: "sidebar.switchToSessions" }));
		const flatCard = container.querySelector('[data-sidebar-list-view="sessions"] [data-session-id="s-ws"]');
		expect(flatCard).toBeTruthy();
		expect(flatCard?.closest(".inno-sidebar-group-sessions")).toBeNull();
	});

	it("restores previous workspace and section collapse state on remount instead of collapsing all workspaces", () => {
		const timestamp = "2026-12-01T10:00:00.000Z";
		setTestWorkspaces([
			{ id: "ws-a", name: "Alpha", relPath: "ws-a", isTemp: false, sessionIds: ["s-a"], createdAt: timestamp, updatedAt: timestamp },
			{ id: "ws-b", name: "Beta", relPath: "ws-b", isTemp: false, sessionIds: ["s-b"], createdAt: timestamp, updatedAt: timestamp },
		]);
		useWorkspaceStore.setState({ activeWorkspaceId: "ws-a" });
		useSessionsStore.setState({
			currentSessionId: "s-a",
			sessions: [
				makeSession("s-a", "Alpha chat", timestamp, { workspaceId: "ws-a" }),
				makeSession("s-b", "Beta chat", timestamp, { workspaceId: "ws-b" }),
				makeSession("s-temp", "Temp chat", timestamp),
			],
		});

		// First launch with no saved prefs: active workspace is expanded, others start collapsed
		const first = render(<Layout />);
		const alphaFirst = screen.getByText("Alpha", { ignore: '[aria-hidden="true"]' }).closest("button")!;
		const betaFirst = screen.getByText("Beta", { ignore: '[aria-hidden="true"]' }).closest("button")!;
		expect(alphaFirst.getAttribute("aria-expanded")).toBe("true");
		expect(betaFirst.getAttribute("aria-expanded")).toBe("false");

		// User expands Beta and collapses Temporary chats section
		fireEvent.click(betaFirst);
		fireEvent.click(screen.getByRole("button", { name: "sidebar.recent" }));
		expect(betaFirst.getAttribute("aria-expanded")).toBe("true");
		expect(screen.getByRole("button", { name: "sidebar.recent" }).getAttribute("aria-expanded")).toBe("false");
		first.unmount();

		// Next launch (even when starting in temp workspace) restores the exact previous state
		useWorkspaceStore.setState({ activeWorkspaceId: "temp" });
		useSessionsStore.setState({ currentSessionId: null });
		render(<Layout />);
		const alphaSecond = screen.getByText("Alpha", { ignore: '[aria-hidden="true"]' }).closest("button")!;
		const betaSecond = screen.getByText("Beta", { ignore: '[aria-hidden="true"]' }).closest("button")!;
		expect(alphaSecond.getAttribute("aria-expanded")).toBe("true");
		expect(betaSecond.getAttribute("aria-expanded")).toBe("true");
		expect(screen.getByRole("button", { name: "sidebar.recent" }).getAttribute("aria-expanded")).toBe("false");
	});

	it("keeps pinned workspace drag handles inside hover actions rather than permanently visible at rest", () => {
		const timestamp = "2026-12-01T10:00:00.000Z";
		setTestWorkspaces([
			{ id: "pin-1", name: "Pinned One", relPath: "pin-1", isTemp: false, sessionIds: ["s-1"], createdAt: timestamp, updatedAt: timestamp },
			{ id: "pin-2", name: "Pinned Two", relPath: "pin-2", isTemp: false, sessionIds: ["s-2"], createdAt: timestamp, updatedAt: timestamp },
		]);
		localStorage.setItem("inno.sidebarPinnedWorkspaces", JSON.stringify(["pin-1", "pin-2"]));
		useSessionsStore.setState({
			sessions: [
				makeSession("s-1", "Chat 1", timestamp, { workspaceId: "pin-1" }),
				makeSession("s-2", "Chat 2", timestamp, { workspaceId: "pin-2" }),
			],
		});

		const { container } = render(<Layout />);
		const handles = screen.getAllByRole("button", { name: "common.movePanel" });
		expect(handles).toHaveLength(2);
		for (const handle of handles) {
			const actions = handle.closest(".inno-sidebar-workspace-actions");
			expect(actions).toBeTruthy();
			expect(actions?.classList.contains("opacity-0")).toBe(true);
			expect(actions?.classList.contains("inno-sidebar-workspace-actions--compact-flow")).toBe(false);
		}

		const firstHeader = container.querySelector('[data-workspace-id="pin-1"]')!;
		fireEvent.mouseEnter(firstHeader);
		const firstActions = handles[0].closest(".inno-sidebar-workspace-actions")!;
		expect(firstActions.classList.contains("inno-sidebar-workspace-actions--compact-flow")).toBe(true);
	});

	it("renders session card titles at steady regular weight (400) and distinguishes active rows via data-active color without idle fade", () => {
		const timestamp = "2026-12-01T10:00:00.000Z";
		useSessionsStore.setState({
			sessions: [
				makeSession("s-active", "Active chat", timestamp),
				makeSession("s-idle", "Idle chat", timestamp),
			],
			currentSessionId: "s-active",
		});

		const { container } = render(<Layout />);
		const activeCard = container.querySelector('[data-session-id="s-active"]')!;
		const idleCard = container.querySelector('[data-session-id="s-idle"]')!;
		const activeTitle = activeCard.querySelector(".inno-sidebar-title")!;
		const idleTitle = idleCard.querySelector(".inno-sidebar-title")!;

		expect(activeCard.querySelectorAll(".inno-sidebar-title")).toHaveLength(1);
		expect(activeCard.querySelector(".inno-session-overflow-fade")).toBeNull();
		expect(activeCard.querySelector('[data-session-title-copy="duplicate"]')).toBeNull();
		expect(activeCard.getAttribute("data-active")).toBe("true");
		expect(idleCard.getAttribute("data-active")).toBeNull();
		expect(activeTitle.classList.contains("font-normal")).toBe(true);
		expect(activeTitle.classList.contains("font-medium")).toBe(false);
		expect(idleCard.querySelectorAll(".inno-sidebar-title")).toHaveLength(1);
		expect(idleCard.querySelector(".inno-session-overflow-fade")).toBeNull();
		expect(idleTitle.classList.contains("font-normal")).toBe(true);
		expect(idleTitle.classList.contains("font-medium")).toBe(false);
	});

	it("applies ZCode-style fade on overflowing titles and subtitles and starts seamless marquee after 1s hover", () => {
		const timestamp = "2026-12-01T10:00:00.000Z";
		useSessionsStore.setState({
			sessions: [
				makeSession("s-long", "A very long session title that overflows the sidebar width", timestamp, {
					preview: "A very long session subtitle preview that also overflows the sidebar width",
				}),
			],
		});
		vi.useFakeTimers();
		const originalGetBoundingClientRect = Element.prototype.getBoundingClientRect;
		const originalScrollWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollWidth");
		const originalClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
		const originalAnimate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "animate");
		const animateCalls: Array<{ target: Element; keyframes: Keyframe[]; options: KeyframeAnimationOptions }> = [];
		const cancelSpies: Array<ReturnType<typeof vi.fn>> = [];

		Object.defineProperty(HTMLElement.prototype, "animate", {
			configurable: true,
			value(this: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
				const cancel = vi.fn();
				animateCalls.push({ target: this, keyframes, options });
				cancelSpies.push(cancel);
				return { cancel } as unknown as Animation;
			},
		});
		Object.defineProperty(HTMLElement.prototype, "scrollWidth", {
			configurable: true,
			get(this: Element) {
				if (this.closest(".inno-sidebar-session-subrow") && this.tagName === "SPAN") return 220;
				return 0;
			},
		});
		Object.defineProperty(HTMLElement.prototype, "clientWidth", {
			configurable: true,
			get(this: Element) {
				if (this.closest(".inno-sidebar-session-subrow") && this.tagName === "SPAN") return 100;
				return 0;
			},
		});
		const rectSpy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
			if (this.getAttribute("data-session-title-copy") === "original") {
				return { width: 260, height: 18, top: 0, left: 0, right: 260, bottom: 18, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
			}
			if (this.classList.contains("inno-sidebar-title")) {
				return { width: 120, height: 18, top: 0, left: 0, right: 120, bottom: 18, x: 0, y: 0, toJSON: () => ({}) } as DOMRect;
			}
			return originalGetBoundingClientRect.call(this);
		});
		try {
			const { container } = render(<Layout />);
			const card = container.querySelector('[data-session-id="s-long"]')!;
			const title = card.querySelector<HTMLElement>(".inno-sidebar-title")!;
			const subtitle = card.querySelector<HTMLElement>(".inno-sidebar-session-subrow > span")!;
			expect(title.classList.contains("inno-session-overflow-fade")).toBe(true);
			// Duplicate copy stays unmounted while idle so widening the sidebar never exposes repeated text.
			expect(card.querySelector('[data-session-title-copy="duplicate"]')).toBeNull();
			expect(subtitle.classList.contains("inno-session-overflow-fade")).toBe(true);
			expect(subtitle.classList.contains("truncate")).toBe(false);

			// Brief hover under 1s must not start marquee animations or mount the duplicate copy.
			fireEvent.mouseEnter(card);
			act(() => {
				vi.advanceTimersByTime(999);
			});
			expect(animateCalls).toHaveLength(0);
			expect(card.querySelector('[data-session-title-copy="duplicate"]')).toBeNull();
			fireEvent.mouseLeave(card);
			act(() => {
				vi.advanceTimersByTime(100);
			});
			expect(animateCalls).toHaveLength(0);
			expect(card.querySelector('[data-session-title-copy="duplicate"]')).toBeNull();

			// Sustained 1s hover mounts the duplicate copy and starts synced track + dynamic mask Web Animations.
			fireEvent.mouseEnter(card);
			act(() => {
				vi.advanceTimersByTime(1000);
			});
			expect(card.querySelector('[data-session-title-copy="duplicate"]')).toBeTruthy();
			expect(animateCalls).toHaveLength(2);
			const [trackCall, maskCall] = animateCalls;
			expect(trackCall.target.getAttribute("data-session-title-marquee-track")).toBe("true");
			expect(trackCall.keyframes[1].transform).toBe("translate3d(-284px, 0, 0)");
			expect(trackCall.options.duration).toBe(9100);
			expect(trackCall.options.iterations).toBe(Infinity);
			expect(maskCall.target).toBe(title);
			expect(maskCall.keyframes).toHaveLength(5);
			expect(maskCall.keyframes[0].maskImage).toContain("calc(100% - 24px)");
			expect(maskCall.keyframes[1].maskImage).toContain("transparent 0, #000 24px");
			expect(maskCall.keyframes[3].maskImage).toBe(maskCall.keyframes[0].maskImage);

			fireEvent.mouseLeave(card);
			expect(cancelSpies[0]).toHaveBeenCalledTimes(1);
			expect(cancelSpies[1]).toHaveBeenCalledTimes(1);
			expect(card.querySelector('[data-session-title-copy="duplicate"]')).toBeNull();
		} finally {
			rectSpy.mockRestore();
			if (originalScrollWidth) Object.defineProperty(HTMLElement.prototype, "scrollWidth", originalScrollWidth);
			if (originalClientWidth) Object.defineProperty(HTMLElement.prototype, "clientWidth", originalClientWidth);
			if (originalAnimate) Object.defineProperty(HTMLElement.prototype, "animate", originalAnimate);
			else Reflect.deleteProperty(HTMLElement.prototype, "animate");
			vi.useRealTimers();
		}
	});

	it("remembers line count and puts temporary chat icons on the title row while moving time to the double-line subtitle", async () => {
		useSessionsStore.setState({ sessions: [makeSession("temp", "Question", "2026-12-01T10:00:00.000Z", { origin: "wechat" })] });
		const { container, unmount } = render(<Layout />);
		const card = container.querySelector('[data-session-id="temp"]')!;
		expect(card.querySelector('.inno-session-head [data-sidebar-icon="wechat"]')).toBeTruthy();
		expect(card.querySelector(".inno-session-head .inno-session-time")).toBeNull();
		expect(card.querySelector(".inno-sidebar-session-subrow .inno-session-time")).toBeTruthy();
		expect(card.querySelector('.inno-sidebar-session-subrow [data-sidebar-icon="wechat"]')).toBeNull();
		fireEvent.keyDown(screen.getByRole("button", { name: "sidebar.actions" }), { key: "Enter" });
		fireEvent.click(await screen.findByText("sidebar.singleLine"));
		expect(card.querySelector(".inno-sidebar-session-subrow")).toBeNull();
		expect(card.querySelector(".inno-sidebar-channel-badge + .inno-session-time")).toBeTruthy();
		expect(localStorage.getItem("inno.sidebarRowMode")).toBe("single");
		unmount();
		const next = render(<Layout />);
		fireEvent.click(screen.getByRole("button", { name: "sidebar.switchToSessions" }));
		const flat = next.container.querySelector('[data-sidebar-list-view="sessions"]')!;
		expect(flat.querySelector(".inno-sidebar-channel-badge + .inno-session-time")).toBeTruthy();
		fireEvent.keyDown(screen.getByRole("button", { name: "sidebar.actions" }), { key: "Enter" });
		fireEvent.click(await screen.findByText("sidebar.doubleLine"));
		expect(flat.querySelector(".inno-sidebar-session-subrow")?.textContent).toContain("Preview for Question");
		expect(flat.querySelector('.inno-session-head [data-sidebar-icon="wechat"]')).toBeTruthy();
		expect(flat.querySelector(".inno-sidebar-session-subrow .inno-session-time")).toBeTruthy();
		expect(flat.querySelector('.inno-sidebar-session-subrow [data-sidebar-icon="wechat"]')).toBeNull();
	});

	it("shows pin and more quick actions only on double-line rows without opening the session", async () => {
		const timestamp = "2026-12-01T10:00:00.000Z";
		const openSpy = vi.fn(async () => undefined);
		useSessionsStore.setState({
			sessions: [makeSession("s-quick", "Quick actions chat", timestamp)],
			openSession: openSpy,
		});
		const { container } = render(<Layout />);
		const card = container.querySelector('[data-session-id="s-quick"]')!;
		const actions = card.querySelector(".inno-sidebar-session-subrow .inno-sidebar-session-actions")!;
		const pinButton = actions.querySelector<HTMLButtonElement>('button[aria-label="sidebar.pin"]')!;
		expect(pinButton).toBeTruthy();
		expect(actions.querySelector('button[aria-label="sidebar.archive"]')).toBeNull();
		expect(actions.querySelector('button[aria-label="sidebar.sessionActions"]')).toBeTruthy();
		expect(pinButton.getAttribute("aria-pressed")).toBe("false");

		fireEvent.click(pinButton);
		const unpinButton = actions.querySelector<HTMLButtonElement>('button[aria-label="sidebar.unpin"]')!;
		expect(unpinButton).toBeTruthy();
		expect(unpinButton.getAttribute("aria-pressed")).toBe("true");
		expect(openSpy).not.toHaveBeenCalled();

		fireEvent.keyDown(screen.getByRole("button", { name: "sidebar.actions" }), { key: "Enter" });
		fireEvent.click(await screen.findByText("sidebar.singleLine"));
		expect(card.querySelector(".inno-sidebar-session-quick-action")).toBeNull();
		expect(card.querySelector('button[aria-label="sidebar.sessionActions"]')).toBeTruthy();
	});

	it("sorts and folds recent chats independently of workspace order and keeps pinned chats first", async () => {
		localStorage.setItem("inno.sidebarPinnedSessions", JSON.stringify(["pinned"]));
		localStorage.setItem("inno.sidebarListMode", "sessions");
		useSessionsStore.setState({
			sessions: [
				makeSession("z", "Zebra", "2026-12-03T10:00:00.000Z"),
				makeSession("a", "Alpha", "2026-12-02T10:00:00.000Z"),
				makeSession("pinned", "Notes", "2026-12-01T10:00:00.000Z"),
			],
		});
		const { container } = render(<Layout />);
		const list = container.querySelector('[data-sidebar-list-view="sessions"]')!;
		const ids = () => Array.from(list.querySelectorAll("[data-session-id]"), (row) => row.getAttribute("data-session-id"));
		expect(ids()).toEqual(["pinned", "z", "a"]);
		fireEvent.keyDown(screen.getByRole("button", { name: "sidebar.sortSessions" }), { key: "Enter" });
		fireEvent.click(await screen.findByText("sidebar.sortNameAsc"));
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
		expect(ids()).toEqual(["pinned", "a", "z"]);
		expect(localStorage.getItem("inno.sidebarWorkspaceSort")).toBeNull();
		const toggle = screen.getByRole("button", { name: "sidebar.recentSessions" });
		fireEvent.click(toggle);
		await waitFor(() => expect(ids()).toEqual([]));
		fireEvent.click(toggle);
		expect(ids()).toEqual(["pinned", "a", "z"]);
	});

	it("hides zero workspace counts and swaps non-zero trailing counts out on hover", () => {
		const timestamp = "2026-12-01T10:00:00.000Z";
		useSessionsStore.setState({ sessions: [makeSession("s-1", "Topic", timestamp)] });
		setTestWorkspaces([
			{ id: "filled", name: "Filled", relPath: "filled", isTemp: false, sessionIds: ["s-1"], createdAt: timestamp, updatedAt: timestamp },
			{ id: "empty", name: "Empty", relPath: "empty", isTemp: false, sessionIds: [], createdAt: timestamp, updatedAt: timestamp },
		]);
		const { container } = render(<Layout />);
		const filledHeader = container.querySelector('[data-workspace-id="filled"]')!;
		const emptyHeader = container.querySelector('[data-workspace-id="empty"]')!;
		expect(emptyHeader.querySelector(".inno-sidebar-count")).toBeNull();
		const count = filledHeader.querySelector(".inno-sidebar-workspace-trailing .inno-sidebar-count");
		expect(count?.textContent).toBe("1");
		expect(count?.classList.contains("inno-sidebar-count--hidden")).toBe(false);
		expect(filledHeader.querySelector(".inno-sidebar-workspace-actions")?.className).not.toContain("group-focus-within/wsh:opacity-100");
		fireEvent.mouseEnter(filledHeader);
		expect(count?.classList.contains("inno-sidebar-count--hidden")).toBe(true);
		fireEvent.mouseLeave(filledHeader);
		expect(count?.classList.contains("inno-sidebar-count--hidden")).toBe(false);
		fireEvent.click(filledHeader.querySelector('button[aria-label="sidebar.workspaceActions"]')!);
		expect(filledHeader.getAttribute("data-menu-open")).toBe("true");
	});

	it("expands all remaining chats in a workspace and restores its first five", () => {
		localStorage.setItem("inno.sidebarCollapsedGroups", "[]");
		const timestamp = "2026-12-01T10:00:00.000Z";
		const groupSessions = Array.from({ length: 12 }, (_, i) => makeSession(String(i), "Topic " + i, timestamp));
		useSessionsStore.setState({ sessions: groupSessions });
		setTestWorkspaces([{
			id: "group", name: "Group", isTemp: false, sessionIds: groupSessions.map((item) => item.id),
			path: "/tmp/group", kind: "directory", createdAt: timestamp, updatedAt: timestamp,
		} as any]);
		const { container } = render(<Layout />);
		const rows = () => container.querySelectorAll(".inno-sidebar-group-sessions [data-session-id]");
		expect(rows()).toHaveLength(5);
		expect(container.querySelector(".inno-sidebar-count")?.textContent).toBe("12");
		fireEvent.click(screen.getByRole("button", { name: "sidebar.expandRemaining" }));
		expect(rows()).toHaveLength(12);
		fireEvent.click(screen.getByRole("button", { name: "sidebar.showLess" }));
		expect(rows()).toHaveLength(5);
	});

	it("shows a single status icon and keeps the source and missing workspace in the focus preview", async () => {
		useSessionsStore.setState({
			sessions: [makeSession("temp", "Question", "2026-12-01T10:00:00.000Z", { origin: "scheduler", hasPendingQuestion: true })],
		});
		const { container } = render(<Layout />);
		const card = container.querySelector<HTMLElement>('[data-session-id="temp"]')!;
		expect(card.querySelector('[data-sidebar-icon="waiting_answer"]')).toBeTruthy();
		expect(card.querySelector('[data-sidebar-icon="scheduler"]')).toBeNull();
		fireEvent.focus(window);
		fireEvent.keyDown(document, { key: "Tab" });
		fireEvent.focus(card);
		const preview = await screen.findByRole("tooltip");
		expect(preview.textContent).toContain("sidebar.noWorkspace");
		expect(preview.textContent).toContain("sidebar.statusWaitingAnswerInterrupted");
		expect(preview.textContent).toContain("sidebar.channelScheduler");
		fireEvent.keyDown(card, { key: "Escape" });
		await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
	});

	it("summarizes restored questionnaire JSON previews instead of dumping raw payload in sidebar and tooltip", async () => {
		const rawPayload = `Continue the conversation using this submitted questionnaire: ${JSON.stringify({
			questionId: "q-1",
			params: {
				questions: [{ question: "Q1?", header: "H1", options: [{ label: "A", description: "desc" }] }],
			},
			result: {
				answers: [{ questionIndex: 0, question: "Q1?", kind: "option", answer: "加讨论引导问题" }],
				cancelled: false,
			},
		})}`;
		useSessionsStore.setState({
			sessions: [makeSession("q-session", "试卷讲解", "2026-12-01T10:00:00.000Z", { preview: rawPayload })],
		});
		const { container } = render(<Layout />);
		const card = container.querySelector('[data-session-id="q-session"]') as HTMLElement;
		expect(card.textContent).toContain("sidebar.submittedQuestionnaireSummary");
		expect(card.textContent).not.toContain("questionId");
		fireEvent.keyDown(document, { key: "Tab" });
		fireEvent.focus(card);
		const preview = await screen.findByRole("tooltip");
		expect(preview.textContent).toContain("sidebar.submittedQuestionnaireSummary");
		expect(preview.textContent).not.toContain("questionId");
	});

	it("toggles workspace and session More menus closed when clicking the same trigger twice", async () => {
		const timestamp = "2026-12-01T10:00:00.000Z";
		setTestWorkspaces([{ id: "ws-1", name: "Teaching Webpage", relPath: "ws-1", isTemp: false, sessionIds: ["s-1"], createdAt: timestamp, updatedAt: timestamp }]);
		useSessionsStore.setState({ sessions: [makeSession("s-1", "制作课堂互动网页", timestamp)] });
		render(<Layout />);

		const wsMore = screen.getByRole("button", { name: "sidebar.workspaceActions" });
		fireEvent.pointerDown(wsMore);
		fireEvent.click(wsMore);
		expect(await screen.findByRole("menu")).toBeTruthy();
		expect(wsMore.getAttribute("aria-expanded")).toBe("true");
		fireEvent.pointerDown(wsMore);
		fireEvent.click(wsMore);
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
		expect(wsMore.getAttribute("aria-expanded")).toBe("false");

		// With no active workspace, open this group before using its session menu.
		const group = screen.getByRole("button", { name: "Teaching Webpage" });
		expect(group.getAttribute("aria-expanded")).toBe("false");
		fireEvent.click(group);
		const sessionMore = screen.getByRole("button", { name: "sidebar.sessionActions" });
		fireEvent.pointerDown(sessionMore);
		fireEvent.click(sessionMore);
		expect(await screen.findByRole("menu")).toBeTruthy();
		expect(sessionMore.getAttribute("aria-expanded")).toBe("true");
		fireEvent.pointerDown(sessionMore);
		fireEvent.click(sessionMore);
		await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
		expect(sessionMore.getAttribute("aria-expanded")).toBe("false");
	});
});

describe("Web sidebar message and file navigation", () => {
	beforeEach(() => {
		vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
		vi.stubGlobal("innerWidth", 1500);
		localStorage.clear();
		useAppStore.setState({ page: "chat" });
		useAppStore.setState({ sidebarCollapsed: true });
		useSessionsStore.setState(useSessionsStore.getInitialState(), true);
		setTestWorkspaces([]);
	});

	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
	});

	it("previews files from the rail and pins the selected view on click", async () => {
		const expand = vi.fn(() => useAppStore.getState().setSidebarCollapsed(false));
		const search = vi.fn();
		function BrowserSidebar() {
			const collapsed = useAppStore((s) => s.sidebarCollapsed);
			return <SessionSidebar collapsed={collapsed} isDesktopWindow={false} workbenchSidebar onExpandSidebar={expand} onOpenSearch={search} onPreviewFile={vi.fn()} previewOpenDelay={0} />;
		}
		const { container } = render(<BrowserSidebar />);
		const panel = container.querySelector("#session-sidebar-panel")!;
		const files = screen.getByRole("radio", { name: "nav.files" });
		fireEvent.pointerEnter(files);
		await screen.findByRole("article", { name: "Sidebar files" });
		expect(panel.classList.contains("is-pinned")).toBe(false);
		expect(expand).not.toHaveBeenCalled();

		fireEvent.click(files);
		expect(expand).toHaveBeenCalledOnce();
		expect(panel.classList.contains("is-pinned")).toBe(true);
		expect(panel.getAttribute("aria-label")).toBe("nav.files");
		fireEvent.click(screen.getByRole("radio", { name: "nav.chat" }));
		expect(panel.getAttribute("aria-label")).toBe("nav.chat");
		fireEvent.click(screen.getByRole("button", { name: "globalSearch.open" }));
		expect(search).toHaveBeenCalledOnce();
	});

	it("switches and opens files from the narrow drawer without hover", async () => {
		vi.stubGlobal("innerWidth", 390);
		useAppStore.setState({ sidebarCollapsed: false });
		const search = vi.fn();
		const openFile = vi.fn();
		render(<SessionSidebar collapsed={false} isDesktopWindow={false} onOpenSearch={search} onPreviewFile={openFile} />);
		expect(screen.queryByRole("article", { name: "Sidebar files" })).toBeNull();
		fireEvent.click(screen.getByRole("radio", { name: "nav.files" }));
		fireEvent.click(await screen.findByRole("button", { name: "Open file" }));
		expect(openFile).toHaveBeenCalledExactlyOnceWith(560);
		expect(useAppStore.getState().sidebarCollapsed).toBe(true);
		fireEvent.click(screen.getByRole("radio", { name: "nav.chat" }));
		expect(screen.queryByRole("article", { name: "Sidebar files" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "globalSearch.open" }));
		expect(search).toHaveBeenCalledOnce();
	});
});

describe("Sidebar & Search typography and hover-height regression guards", () => {
	beforeEach(() => {
		vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
	});

	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
		localStorage.clear();
		useSessionsStore.setState(useSessionsStore.getInitialState(), true);
		useWorkspaceStore.setState({ activeWorkspaceId: null });
		setTestWorkspaces([]);
		useChatStore.setState({ chatQueue: [] });
	});

	it("keeps double-row hover height locked, avoids compact overflow, and preserves AA subtitle ink", () => {
		const sidebarCss = readFileSync(path.resolve(process.cwd(), "apps/inno-agent/web/src/styles/session-sidebar.css"), "utf8");
		const sidebarItemsTsx = [
			readFileSync(path.resolve(process.cwd(), "apps/inno-agent/web/src/react/sidebar/SidebarItems.tsx"), "utf8"),
			readFileSync(path.resolve(process.cwd(), "apps/inno-agent/web/src/react/sidebar/SessionTitleOverflowText.tsx"), "utf8"),
		].join("\n");
		const sidebarChromeTsx = readFileSync(path.resolve(process.cwd(), "apps/inno-agent/web/src/react/sidebar/SidebarChrome.tsx"), "utf8");
		const sessionSidebarTsx = readFileSync(path.resolve(process.cwd(), "apps/inno-agent/web/src/react/SessionSidebar.tsx"), "utf8");
		const workspaceGroupListTsx = readFileSync(path.resolve(process.cwd(), "apps/inno-agent/web/src/react/sidebar/WorkspaceGroupList.tsx"), "utf8");
		const searchPanelTsx = readFileSync(path.resolve(process.cwd(), "apps/inno-agent/web/src/react/SearchPanel.tsx"), "utf8");

		// S1: timestamp, subrow, and double-row actions share exact 18px (comfy) / 16px (compact) line boxes.
		expect(sidebarItemsTsx).toMatch(/inno-session-time[^"]*leading-\[18px\][^"]*\[html\[data-ui-scale=compact\]_&\]:leading-\[16px\]/);
		expect(sidebarItemsTsx).toMatch(/inno-sidebar-session-subrow[^"]*min-h-\[18px\][^"]*leading-\[18px\][^"]*\[html\[data-ui-scale=compact\]_&\]:min-h-4[^"]*\[html\[data-ui-scale=compact\]_&\]:leading-\[16px\]/);
		expect(sidebarItemsTsx).toMatch(/inno-sidebar-session-actions[^"]*group-data-\[row-mode=double\]\/scard:h-\[18px\][^"]*\[html\[data-ui-scale=compact\]_&\]:group-data-\[row-mode=double\]\/scard:h-4/);

		// Exact double-row budgets: comfy 5+18+2+18+5=48px, compact 4+16+2+16+4=42px.
		expect(sidebarCss).toContain("--session-double-height: 48px;");
		expect(sidebarCss).toContain("--session-double-height: 42px;");
		// S3: hover action buttons overhang exactly 2px (= gap: 2px).
		expect(sidebarItemsTsx).toContain("w-[22px] min-h-[22px] [html[data-ui-scale=compact]_&]:w-5 [html[data-ui-scale=compact]_&]:min-h-5");
		// S5: section header accommodates 28px size="xs" buttons (h-7 min-h-7).
		expect(workspaceGroupListTsx).toMatch(/inno-sidebar-section-header[^"]*h-7 min-h-7/);
		// AA contrast: 80% alpha color-mix removed from subtitle row.
		expect(sidebarCss).not.toContain("color-mix(in srgb, var(--inno-text-subtle) 80%, transparent)");
		expect(sidebarItemsTsx).not.toContain("color-mix(in srgb, var(--inno-text-subtle) 80%, transparent)");
		// Queued badge wrapper matches 18px SVG.
		expect(sidebarItemsTsx).toContain("data-[live=queued]:h-[18px] data-[live=queued]:w-[18px]");
		// Single-row inline active statuses replace the timestamp slot while drafts,
		// restored waiting_answer, channel badges, and guide-line rows keep timestamps.
		const activeLiveSelector = String.raw`\.inno-sidebar-activity:is\(\[data-live="running"\],\s*\[data-live="waiting_answer"\]:not\(\[data-live-restored="true"\]\),\s*\[data-live="queued"\],\s*\[data-live="pending_takeover"\],\s*\[data-live="completed"\],\s*\[data-live="incomplete"\]\)`;
		expect(sidebarCss).toMatch(new RegExp(String.raw`\.inno-session-view \.inno-sidebar-session-card\[data-row-mode="single"\] \.inno-session-head:has\(> ${activeLiveSelector}\) \.inno-session-time\s*\{\s*width:\s*0;\s*min-width:\s*0;\s*margin-left:\s*-0\.375rem;\s*\}`));
		expect(sidebarCss).toMatch(new RegExp(String.raw`\.inno-session-view \.inno-sidebar-session-card\[data-row-mode="single"\] \.inno-session-head:has\(> ${activeLiveSelector}\) \.inno-session-time > \.inno-session-clock\s*\{\s*display:\s*none;\s*\}`));
		expect(sidebarCss).toMatch(new RegExp(String.raw`\.inno-session-view \.inno-sidebar-session-card\[data-row-mode="single"\]:has\(\.inno-sidebar-session-actions\):is\(:hover, :focus-within, \[data-menu-open\], \[data-state\$="-open"\]\) \.inno-session-head > ${activeLiveSelector}\s*\{\s*opacity:\s*0;\s*pointer-events:\s*none;\s*\}`));
		expect(sidebarCss).toMatch(new RegExp(String.raw`\.inno-session-view \[data-sidebar-list-view="workspaces"\] \.inno-sidebar-group-sessions \.inno-sidebar-session-card\[data-row-mode="single"\] \.inno-session-head:has\(> ${activeLiveSelector}\) \.inno-session-time\s*\{\s*width:\s*auto;\s*min-width:\s*26px;\s*margin-left:\s*0;\s*\}`));
		expect(sidebarCss).toMatch(new RegExp(String.raw`\.inno-session-view \[data-sidebar-list-view="workspaces"\] \.inno-sidebar-group-sessions \.inno-sidebar-session-card\[data-row-mode="single"\] \.inno-session-head:has\(> ${activeLiveSelector}\) \.inno-session-time > \.inno-session-clock\s*\{\s*display:\s*inline;\s*\}`));
		expect(sidebarCss).toMatch(new RegExp(String.raw`\.inno-session-view \[data-sidebar-list-view="workspaces"\] \.inno-sidebar-group-sessions \.inno-sidebar-session-card\[data-row-mode="single"\]:has\(\.inno-sidebar-session-actions\):is\(:hover, :focus-within, \[data-menu-open\], \[data-state\$="-open"\]\) \.inno-session-head > ${activeLiveSelector}\s*\{\s*opacity:\s*1;\s*pointer-events:\s*auto;\s*\}`));
		const touchBlock = sidebarCss.slice(sidebarCss.indexOf("@media (hover: none), (pointer: coarse)"));
		expect(touchBlock).toMatch(new RegExp(String.raw`\.inno-session-view \.inno-sidebar-session-card\[data-row-mode="single"\]:has\(\.inno-sidebar-session-actions\):is\(:hover, :focus-within, \[data-menu-open\], \[data-state\$="-open"\]\) \.inno-session-head > ${activeLiveSelector}\s*\{\s*opacity:\s*1;\s*pointer-events:\s*auto;\s*\}`));
		// Double-row hover flows actions into the subrow. Tailwind v4 emits `-translate-y-1/2`
		// as the standalone `translate` property driven by `--tw-translate-y`, so `transform: none`
		// alone leaves hovered actions shifted up half their height onto the title line. The reset
		// must target the variable: lightningcss drops a static `translate: none` at build time.
		expect(sidebarCss).toMatch(new RegExp(String.raw`\.inno-sidebar-session-card\[data-row-mode="double"\]:is\(:hover, :focus-within, \[data-menu-open\], \[data-state\$="-open"\]\) \.inno-sidebar-session-actions\s*\{[^}]*position:\s*static;[^}]*transform:\s*none;[^}]*--tw-translate-y:\s*0;[^}]*margin-right:\s*-4px;`));
		// Coarse pointers re-center actions absolutely; the Tailwind translate variable must be
		// zeroed there so it cannot stack with `transform: translateY(-50%)`.
		expect(touchBlock).toMatch(/\.inno-sidebar-session-card \.inno-sidebar-session-actions,\s*\.inno-sidebar-session-card\[data-row-mode="double"\]:is\(:hover, :focus-within, \[data-menu-open\], \[data-state\$="-open"\]\) \.inno-sidebar-session-actions\s*\{[^}]*top:\s*50%;\s*--tw-translate-y:\s*0;\s*transform:\s*translateY\(-50%\);/);
		// Session opening no longer swaps actions/spinner in place via [aria-busy].
		expect(sidebarCss).not.toContain("[aria-busy]");
		// Preview card clamps long copy to 4 lines and wraps unbroken tokens.
		expect(sidebarItemsTsx).toMatch(/<p className="[^"]*line-clamp-4[^"]*overflow-hidden[^"]*\[overflow-wrap:anywhere\]/);
		// Expand-remaining chevron centers on --session-guide (16px) and label aligns with titles (32px).
		expect(workspaceGroupListTsx).toMatch(/inno-sidebar-more[^"]*ml-0[^"]*gap-2\.5[^"]*pl-\[calc\(var\(--session-guide\)-6px\)\][^"]*pr-2/);

		// Nav & session titles use monochrome ink tokens (--inno-sidebar-title-rest → --inno-sidebar-title-active) with steady weight 400.
		expect(sidebarChromeTsx).toContain("text-inno-caption font-normal leading-[18px] text-[var(--inno-sidebar-title-rest)]");
		expect(sidebarChromeTsx).toContain("[html[data-ui-scale=compact]_&]:leading-[16px]");
		expect(sidebarChromeTsx).toContain("enabled:hover:text-[var(--inno-sidebar-title-active)]");
		expect(sidebarChromeTsx).toContain("aria-[current=page]:bg-inno-sidebar-active aria-[current=page]:text-[var(--inno-sidebar-title-active)]");
		expect(sidebarChromeTsx).not.toContain("aria-[current=page]:font-medium");
		expect(sessionSidebarTsx).toMatch(/inno-sidebar-new-chat-button[^"]*text-\[var\(--inno-sidebar-title-active\)\]/);
		expect(sidebarCss).toMatch(/\.inno-sidebar-session-card:is\([^)]*:hover[^)]*\)\s*\{[^}]*color-mix\(in srgb,\s*var\(--inno-sidebar-active\)\s*50%,\s*var\(--inno-sidebar-panel-bg,\s*var\(--inno-sidebar-bg\)\)\);/);
		expect(sidebarCss).toMatch(/\.inno-sidebar-session-card\[data-active="true"\]\s*\{[^}]*background:\s*var\(--inno-sidebar-active\);/);
		expect(sidebarItemsTsx).toMatch(/inno-sidebar-title[^"]*text-inno-caption leading-\[18px\] text-\[var\(--inno-sidebar-title-rest\)\] \[html\[data-ui-scale=compact\]_&\]:leading-\[16px\]/);
		expect(sidebarItemsTsx).toContain("[&:is(:hover,:focus-within,[data-menu-open],[data-state$='-open'],[data-active=true])_.inno-sidebar-title]:text-[var(--inno-sidebar-title-active)]");
		expect(sidebarCss).not.toMatch(/\.inno-sidebar-(?:nav-button|title)[^}]*var\(--inno-accent\)/);

		// Nav items, workspace titles, and session titles share var(--inno-font-size-caption) (13/18 comfy, 12/16 compact).
		expect(sidebarItemsTsx).toMatch(/inno-sidebar-workspace-title[^"]*text-inno-caption font-medium leading-\[18px\][^"]*\[html\[data-ui-scale=compact\]_&\]:leading-\[16px\]/);
		// Single-row mode lifts all three together to body-sm (14/20 comfy, 13/18 compact).
		expect(sidebarCss).toMatch(/\.inno-session-view\[data-sidebar-row-mode="single"\]\s*:is\(\.inno-sidebar-nav-button,\s*\.inno-sidebar-workspace-title,\s*\.inno-sidebar-session-card\s*\.inno-sidebar-title\)\s*\{[^}]*font-size:\s*var\(--inno-font-size-body-sm\);[^}]*line-height:\s*20px;/);
		expect(sidebarCss).toMatch(/:root\[data-ui-scale="compact"\]\s*\.inno-session-view\[data-sidebar-row-mode="single"\]\s*:is\(\.inno-sidebar-nav-button,\s*\.inno-sidebar-workspace-title,\s*\.inno-sidebar-session-card\s*\.inno-sidebar-title\)\s*\{[^}]*line-height:\s*18px;/);

		// SearchPanel: explicit line-heights and exact 2-line min-heights (60px comfy / 56px compact).
		expect(searchPanelTsx).toMatch(/inno-search-group-title[^"]*leading-\[18px\][^"]*\[html\[data-ui-scale=compact\]_&\]:leading-\[16px\]/);
		expect(searchPanelTsx).toMatch(/inno-search-result\s[^"]*min-h-\[60px\][^"]*\[html\[data-ui-scale=compact\]_&\]:min-h-\[56px\]/);
		expect(searchPanelTsx).toMatch(/inno-search-result-title[^"]*leading-\[22px\][^"]*\[html\[data-ui-scale=compact\]_&\]:leading-\[20px\]/);
		expect(searchPanelTsx).toMatch(/inno-search-footer[^"]*leading-\[18px\][^"]*\[html\[data-ui-scale=compact\]_&\]:leading-\[16px\]/);
	});

	it("keeps steady font-normal on active and resting titles, standard QueueMarker weight 600, and aligned sidebar classes", () => {
		const timestamp = "2026-12-01T10:00:00.000Z";
		useSessionsStore.setState({
			currentSessionId: "s-active",
			sessions: [
				{ id: "s-active", name: "Active Chat", hasTopic: true, createdAt: timestamp, updatedAt: timestamp, messageCount: 2, preview: "Active", channels: ["web"], archived: false },
				{ id: "s-queued", name: "Queued Chat", hasTopic: true, createdAt: timestamp, updatedAt: timestamp, messageCount: 2, preview: "Queued", channels: ["web"], archived: false },
			],
		});
		useChatStore.setState({
			chatQueue: [{ id: "q-1", sessionId: "s-queued", status: "queued", enqueuedAt: timestamp } as never],
		});

		const { container } = render(
			
				<SessionSidebar collapsed={false} isDesktopWindow={false} onOpenSearch={vi.fn()} onPreviewFile={vi.fn()} />
			,
		);

		expect(container.querySelector("h1.inno-sidebar-app-title")).toBeTruthy();
		const activeCard = container.querySelector('[data-session-id="s-active"]')!;
		const activeTitle = activeCard.querySelector(".inno-sidebar-title")!;
		const queuedTitle = container.querySelector('[data-session-id="s-queued"] .inno-sidebar-title')!;
		expect(activeCard.getAttribute("data-active")).toBe("true");
		expect(activeTitle.classList.contains("font-normal")).toBe(true);
		expect(activeTitle.classList.contains("font-medium")).toBe(false);
		expect(queuedTitle.classList.contains("font-normal")).toBe(true);

		const rankText = container.querySelector('[data-session-id="s-queued"] [data-sidebar-icon="queued"] text')!;
		expect(rankText.getAttribute("font-weight")).toBe("600");
	});

	it("shows draft icon only when no higher-priority status is present, flags welcome drafts, and clears draft on delete", async () => {
		clearAllComposerRuntimes();
		const timestamp = "2026-12-01T10:00:00.000Z";
		const draftOnlyId = "s-draft";
		const runningId = "s-running";
		const waitingId = "s-waiting";
		useSessionsStore.setState({
			currentSessionId: runningId,
			pendingNewSession: false,
			sessions: [
				{ id: draftOnlyId, name: "Draft Chat", hasTopic: true, createdAt: timestamp, updatedAt: timestamp, messageCount: 2, preview: "Draft", channels: ["web"], archived: false },
				{ id: runningId, name: "Running Chat", hasTopic: true, createdAt: timestamp, updatedAt: timestamp, messageCount: 2, preview: "Running", channels: ["web"], archived: false },
				{ id: waitingId, name: "Waiting Chat", hasTopic: true, createdAt: timestamp, updatedAt: timestamp, messageCount: 2, preview: "Waiting", channels: ["web"], archived: false },
			],
		});
		useChatStore.setState({
			isSending: true,
			chatQueue: [{ id: "q-wait", sessionId: waitingId, status: "running", questionPending: true, enqueuedAt: timestamp } as never],
		});

		const welcomeRuntime = getComposerRuntime(WELCOME_COMPOSER_SCOPE);
		welcomeRuntime.draftRef.current = "home unsent";
		syncComposerDraftState(welcomeRuntime);
		for (const id of [draftOnlyId, runningId, waitingId]) {
			const runtime = getComposerRuntime(composerScopeKey(false, id));
			runtime.draftRef.current = `draft-${id}`;
			syncComposerDraftState(runtime);
		}

		const { container, rerender } = render(
			<>
				<SessionSidebar collapsed isDesktopWindow onOpenSearch={vi.fn()} onPreviewFile={vi.fn()} />
				<PromptHost />
			</>,
		);

		try {
			const draftCard = container.querySelector(`[data-session-id="${draftOnlyId}"]`);
			expect(draftCard?.querySelector('[data-live="draft"] [data-sidebar-icon="draft"]')).toBeTruthy();

			// Regression guard: mutating draftScopes after mount must re-render the sidebar.
			act(() => {
				const rt = getComposerRuntime(composerScopeKey(false, draftOnlyId));
				rt.draftRef.current = "";
				syncComposerDraftState(rt);
			});
			expect(draftCard?.querySelector('[data-live="draft"]')).toBeNull();
			act(() => {
				const rt = getComposerRuntime(composerScopeKey(false, draftOnlyId));
				rt.draftRef.current = `draft-${draftOnlyId}`;
				syncComposerDraftState(rt);
			});
			expect(draftCard?.querySelector('[data-live="draft"] [data-sidebar-icon="draft"]')).toBeTruthy();

			const runningCard = container.querySelector(`[data-session-id="${runningId}"]`);
			expect(runningCard?.querySelector('[data-live="running"]')).toBeTruthy();
			expect(runningCard?.querySelector('[data-live="draft"]')).toBeNull();

			const waitingCard = container.querySelector(`[data-session-id="${waitingId}"]`);
			expect(waitingCard?.querySelector('[data-live="waiting_answer"]')).toBeTruthy();
			expect(waitingCard?.querySelector('[data-live="draft"]')).toBeNull();

			const newChatButton = container.querySelector(".inno-sidebar-new-chat-button");
			expect(newChatButton?.className).toContain("active:enabled:scale-100");
			expect(newChatButton?.className).not.toContain("active:enabled:scale-[0.97]");
			expect(newChatButton?.querySelector('.inno-sidebar-draft-badge[data-live="draft"] [data-sidebar-icon="draft"]')).toBeTruthy();

			// Collapsed rail shows the welcome draft dot when viewing a session, and hides it on the home page.
			expect(container.querySelector(".inno-desktop-sidebar-segment")?.getAttribute("data-has-welcome-draft")).toBe("true");
			expect(container.querySelector(".inno-rail-draft-dot")).toBeTruthy();

			act(() => {
				useSessionsStore.getState().beginNewSession();
			});
			rerender(
				<>
					<SessionSidebar collapsed isDesktopWindow onOpenSearch={vi.fn()} onPreviewFile={vi.fn()} />
					<PromptHost />
				</>,
			);
			expect(container.querySelector(".inno-desktop-sidebar-segment")?.getAttribute("data-has-welcome-draft")).toBeNull();
			expect(container.querySelector(".inno-rail-draft-dot")).toBeNull();

			const themesCss = readFileSync(path.resolve(process.cwd(), "apps/inno-agent/web/src/themes.css"), "utf8");
			expect(themesCss).toMatch(/:root\s+:is\([^)]*\.inno-desktop-sidebar-rail[^)]*\)\s*\{[^}]*--inno-session-draft:/);
			expect(themesCss).toMatch(/:root\[data-theme="dark"\]\s*:is\([^)]*\.inno-desktop-sidebar-rail[^)]*\)\s*\{[^}]*--inno-session-draft:/);

			// Confirming delete removes the session's composer runtime after delete resolves.
			const deleteSpy = vi.fn(async () => undefined);
			useSessionsStore.setState({ deleteSession: deleteSpy });
			fireEvent.contextMenu(draftCard!);
			fireEvent.click(await screen.findByText("common.delete"));
			fireEvent.click(await screen.findByRole("button", { name: "common.delete" }));
			await waitFor(() => {
				expect(deleteSpy).toHaveBeenCalledWith(draftOnlyId);
				expect(useComposerDraftStore.getState().hasDraft(composerScopeKey(false, draftOnlyId))).toBe(false);
			});
		} finally {
			useChatStore.setState({ isSending: false, chatQueue: [] });
			useSessionsStore.setState(useSessionsStore.getInitialState(), true);
			clearAllComposerRuntimes();
		}
	});

	it("opens a modal dialog for renaming sessions and workspaces without inline inputs", async () => {
		// Mark ws-rename active so useSidebarGroups keeps the workspace expanded
		// instead of triggering a 180ms Collapsible unmount race on cold localStorage.
		useWorkspaceStore.setState({ activeWorkspaceId: "ws-rename" });
		setTestWorkspaces([
			{
				id: "ws-rename",
				name: "Original Workspace",
				isTemp: false,
				sessionIds: ["sess-rename"],
				createdAt: "2026-10-01T00:00:00Z",
				updatedAt: "2026-10-01T00:00:00Z",
			},
		]);
		useSessionsStore.setState({
			sessions: [
				{
					id: "sess-rename",
					name: "Original Chat",
					updatedAt: "2026-10-20T10:00:00Z",
					createdAt: "2026-10-20T09:00:00Z",
					archived: false,
					channels: ["web"],
				},
			] as never,
		});
		const renameSessionSpy = vi.fn(async (id: string, name: string) => {
			useSessionsStore.setState((state) => ({
				sessions: state.sessions.map((session) => (session.id === id ? { ...session, name } : session)),
			}));
		});
		const renameWorkspaceSpy = vi.fn(async (id: string, name: string) => {
			useWorkspacesStore.setState((state) => ({
				workspaces: state.workspaces.map((ws) => (ws.id === id ? { ...ws, name } : ws)),
			}));
		});
		useSessionsStore.setState({ renameSession: renameSessionSpy });
		useWorkspacesStore.setState({ rename: renameWorkspaceSpy });

		const { container } = render(
			<>
				<SessionSidebar collapsed={false} isDesktopWindow onOpenSearch={vi.fn()} onPreviewFile={vi.fn()} />
				<NoticeHost />
			</>,
		);

		try {
			const sessionCard = container.querySelector('[data-session-id="sess-rename"]')!;
			fireEvent.contextMenu(sessionCard);
			fireEvent.click(await screen.findByText("sidebar.rename"));

			const sessionDialog = await screen.findByRole("dialog", { name: "home.renameConversation" });
			expect(sessionCard.querySelector("input")).toBeNull();
			const sessionInput = within(sessionDialog).getByRole("textbox", { name: "home.conversationNamePlaceholder" }) as HTMLInputElement;
			expect(sessionInput.value).toBe("Original Chat");
			fireEvent.change(sessionInput, { target: { value: "  Renamed Chat  " } });
			fireEvent.click(within(sessionDialog).getByRole("button", { name: "common.save" }));

			await waitFor(() => {
				expect(renameSessionSpy).toHaveBeenCalledWith("sess-rename", "Renamed Chat");
				expect(screen.queryByRole("dialog", { name: "home.renameConversation" })).toBeNull();
			});

			// Failure keeps the dialog open and surfaces a danger notice.
			renameSessionSpy.mockRejectedValueOnce(new Error("rename boom"));
			fireEvent.contextMenu(container.querySelector('[data-session-id="sess-rename"]')!);
			fireEvent.click(await screen.findByText("sidebar.rename"));
			const failedDialog = await screen.findByRole("dialog", { name: "home.renameConversation" });
			fireEvent.click(within(failedDialog).getByRole("button", { name: "common.save" }));
			await waitFor(() => {
				expect(screen.getByText("home.renameFailed")).toBeTruthy();
				expect(screen.getByRole("dialog", { name: "home.renameConversation" })).toBeTruthy();
			});
			fireEvent.click(within(failedDialog).getByRole("button", { name: "common.cancel" }));
			await waitFor(() => {
				expect(screen.queryByRole("dialog", { name: "home.renameConversation" })).toBeNull();
			});

			// Workspace rename also opens a modal dialog rather than an inline input.
			const wsHeader = container.querySelector('[data-workspace-id="ws-rename"]')!;
			fireEvent.contextMenu(wsHeader);
			fireEvent.click(await screen.findByText("sidebar.renameWorkspace"));

			const wsDialog = await screen.findByRole("dialog", { name: "sidebar.renameWorkspace" });
			expect(wsHeader.querySelector("input")).toBeNull();
			const wsInput = within(wsDialog).getByRole("textbox", { name: "sidebar.newProjectPlaceholder" }) as HTMLInputElement;
			expect(wsInput.value).toBe("Original Workspace");
			fireEvent.change(wsInput, { target: { value: "Renamed Workspace" } });
			fireEvent.click(within(wsDialog).getByRole("button", { name: "common.save" }));

			await waitFor(() => {
				expect(renameWorkspaceSpy).toHaveBeenCalledWith("ws-rename", "Renamed Workspace");
				expect(screen.queryByRole("dialog", { name: "sidebar.renameWorkspace" })).toBeNull();
			});
		} finally {
			clearNotices();
			useWorkspaceStore.setState({ activeWorkspaceId: null });
			useSessionsStore.setState(useSessionsStore.getInitialState(), true);
			useWorkspacesStore.setState(useWorkspacesStore.getInitialState(), true);
		}
	});

	it("keeps collapsed hover preview mounted while a rename dialog is open and lets Escape close only the dialog", async () => {
		vi.useFakeTimers();
		try {
			useAppStore.setState({ sidebarCollapsed: true });
			useSessionsStore.setState({
				sessions: [
					{
						id: "sess-preview-rename",
						name: "Preview Chat",
						updatedAt: "2026-10-20T10:00:00Z",
						createdAt: "2026-10-20T09:00:00Z",
						archived: false,
						channels: ["web"],
					},
				] as never,
			});

			const { container } = render(<Layout previewOpenDelay={0} />);
			const messages = screen.getByRole("radio", { name: "nav.chat" });
			fireEvent.pointerEnter(messages);
			act(() => {
				vi.advanceTimersByTime(0);
			});

			const panel = container.querySelector("#session-sidebar-panel")!;
			const sessionCard = panel.querySelector('[data-session-id="sess-preview-rename"]')!;
			fireEvent.contextMenu(sessionCard);
			fireEvent.click(screen.getByText("sidebar.rename"));

			const dialog = screen.getByRole("dialog", { name: "home.renameConversation" });
			expect(dialog).toBeTruthy();

			// Pointer leave and window blur must not tear down the preview owner while the dialog is open.
			fireEvent.pointerLeave(panel);
			fireEvent(window, new Event("blur"));
			act(() => {
				vi.advanceTimersByTime(SIDEBAR_PREVIEW_CLOSE_DELAY * 2);
			});
			expect(panel.getAttribute("aria-hidden")).toBe("false");
			expect(screen.getByRole("dialog", { name: "home.renameConversation" })).toBeTruthy();

			// Pressing Escape closes the dialog while keeping the hover preview open.
			fireEvent.keyDown(dialog, { key: "Escape" });
			expect(screen.queryByRole("dialog", { name: "home.renameConversation" })).toBeNull();
			expect(panel.getAttribute("aria-hidden")).toBe("false");
		} finally {
			useSessionsStore.setState(useSessionsStore.getInitialState(), true);
			vi.useRealTimers();
		}
	});

	it("feathers top and bottom session list edges on scroll instead of rendering a top border divider", () => {
		const { container } = render(<Layout />);
		const panel = container.querySelector("#session-sidebar-panel")!;
		const scrollEl = panel.querySelector<HTMLElement>(".sidebar-scroll.inno-scroll-edge-fade")!;
		expect(scrollEl).toBeTruthy();
		expect(scrollEl.className).toContain("[--inno-scroll-fade-top-size:16px]");

		let scrollTop = 0;
		Object.defineProperty(scrollEl, "scrollTop", { configurable: true, get: () => scrollTop, set: (v: number) => { scrollTop = v; } });
		Object.defineProperty(scrollEl, "clientHeight", { configurable: true, value: 240 });
		Object.defineProperty(scrollEl, "scrollHeight", { configurable: true, value: 600 });

		// At top: only bottom fades, no top fade or 1px divider.
		fireEvent.scroll(scrollEl);
		expect(scrollEl.getAttribute("data-scroll-fade-top")).toBeNull();
		expect(scrollEl.getAttribute("data-scroll-fade-bottom")).toBe("true");
		expect(panel.querySelector(".h-px.bg-\\[var\\(--inno-border\\)\\]")).toBeNull();

		// Scrolled into middle: both edges fade, still no 1px top divider.
		scrollTop = 40;
		fireEvent.scroll(scrollEl);
		expect(scrollEl.getAttribute("data-scroll-fade-top")).toBe("true");
		expect(scrollEl.getAttribute("data-scroll-fade-bottom")).toBe("true");
		expect(panel.querySelector(".h-px.bg-\\[var\\(--inno-border\\)\\]")).toBeNull();

		// Scrolled to bottom: only top fades.
		scrollTop = 360;
		fireEvent.scroll(scrollEl);
		expect(scrollEl.getAttribute("data-scroll-fade-top")).toBe("true");
		expect(scrollEl.getAttribute("data-scroll-fade-bottom")).toBeNull();
	});
});
