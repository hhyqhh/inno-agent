import { readFile } from "node:fs/promises";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { useHomeShortcutsStore } from "../../stores/home-shortcuts-store.js";
import { useSessionsStore } from "../../stores/sessions-store.js";
import { TooltipProvider } from "../ui/index.js";
import { HomeShortcuts } from "./HomeShortcuts.js";
import { ChatWelcome } from "../chat/ChatWelcome.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));
vi.mock("../terminal/TerminalDrawer.js", () => ({ TerminalDrawer: () => null }));
vi.mock("../../api/jobs.js", () => ({ listJobs: vi.fn(async () => []) }));

beforeAll(() => {
	if (!HTMLDialogElement.prototype.showModal) {
		HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
		HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
	}
});

afterEach(() => {
	cleanup();
	useHomeShortcutsStore.getState().update([]);
	useSessionsStore.setState(useSessionsStore.getInitialState(), true);
});

describe("chat welcome shortcuts", () => {
	it.each(["light", "dark"])("shows the empty board and opens the workspace entry in %s theme", (theme) => {
		const onCreate = vi.fn();
		render(<div data-theme={theme}><ChatWelcome questionHint={null} busyBlocker={null}
			composer={<div>composer</div>} wsError="" shortcuts={<HomeShortcuts
				workspaces={[]} selectedId={null} onSelect={vi.fn()} onEdit={vi.fn()} onCreate={onCreate} />} /></div>);
		expect(screen.getByRole("region", { name: "home.shortcuts" })).toBeTruthy();
		expect(screen.getByText("home.empty")).toBeTruthy();
		expect(screen.getByText("home.emptyAction")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "workspace.newWorkspace" }));
		expect(onCreate).toHaveBeenCalledOnce();
		fireEvent.click(screen.getByText("home.empty"));
		const pickerDialog = screen.getByRole("dialog", { name: "home.addCard" });
		expect(within(pickerDialog).queryByRole("button", { name: "workspace.newWorkspace" })).toBeNull();
	});

	it("renders skeleton cards instead of flashing empty state while workspaces are loading on cold start", () => {
		useHomeShortcutsStore.getState().update([
			{ key: "workspace:ws-1", size: "standard" },
			{ key: "workspace:ws-2", size: "wide" },
		]);

		const { container, rerender } = render(
			<HomeShortcuts workspaces={[]} workspacesLoading selectedId={null} onSelect={vi.fn()} onEdit={vi.fn()} onCreate={vi.fn()} />,
		);

		expect(screen.queryByText("home.empty")).toBeNull();
		const skeletons = container.querySelectorAll("[data-skeleton='true']");
		expect(skeletons).toHaveLength(2);
		expect(skeletons[1]?.getAttribute("data-size")).toBe("wide");

		// Once workspaces load, skeletons resolve into actual cards.
		rerender(
			<HomeShortcuts
				workspaces={[
					{ id: "ws-1", name: "AI4Math", relPath: "ai4math", createdAt: "2026-11-20T00:00:00.000Z", updatedAt: "2026-11-28T00:00:00.000Z", isTemp: false },
				]}
				workspacesLoading={false}
				selectedId={null}
				onSelect={vi.fn()}
				onEdit={vi.fn()}
				onCreate={vi.fn()}
			/>,
		);
		expect(container.querySelectorAll("[data-skeleton='true']")).toHaveLength(0);
		expect(screen.getByText("AI4Math")).toBeTruthy();

		// If none of the pinned workspaces exist after loading finishes, fall back to empty state.
		rerender(
			<HomeShortcuts workspaces={[]} workspacesLoading={false} selectedId={null} onSelect={vi.fn()} onEdit={vi.fn()} onCreate={vi.fn()} />,
		);
		expect(screen.getByText("home.empty")).toBeTruthy();
	});

	it("shows the latest conversation on unconfigured workspace cards and filters grouped picker items", () => {
		useSessionsStore.setState({
			sessions: [
				{
					id: "s-old",
					name: "Earlier chat",
					createdAt: "2026-11-25T10:00:00.000Z",
					updatedAt: "2026-11-25T10:00:00.000Z",
					messageCount: 2,
					preview: "old",
					channels: ["web"],
				},
				{
					id: "s-new",
					name: "Latest math optimization",
					createdAt: "2026-11-28T07:00:00.000Z",
					updatedAt: "2026-11-28T07:27:00.000Z",
					messageCount: 4,
					preview: "latest",
					channels: ["web"],
				},
			],
		});
		useHomeShortcutsStore.getState().update([
			{ key: "workspace:ws-1", size: "standard" },
			{ key: "workspace:ws-2", size: "standard" },
		]);
		const workspaces = [
			{ id: "ws-1", name: "AI4Math", relPath: "ai4math", createdAt: "2026-11-20T00:00:00.000Z", updatedAt: "2026-11-28T00:00:00.000Z", isTemp: false, sessionIds: ["s-old", "s-new"] },
			{ id: "ws-2", name: "Empty Space", relPath: "empty", createdAt: "2026-11-20T00:00:00.000Z", updatedAt: "2026-11-28T00:00:00.000Z", isTemp: false, sessionIds: [] },
		];

		const onSelect = vi.fn();
		const onOpenSession = vi.fn();
		render(<HomeShortcuts workspaces={workspaces} selectedId="ws-1" onSelect={onSelect} onOpenSession={onOpenSession} onEdit={vi.fn()} onCreate={vi.fn()} />);
		expect(screen.getByText("Latest math optimization")).toBeTruthy();
		expect(screen.getByText("home.noSessions")).toBeTruthy();

		fireEvent.click(screen.getByText("Latest math optimization"));
		expect(onOpenSession).toHaveBeenCalledWith("s-new");
		expect(onSelect).not.toHaveBeenCalled();

		fireEvent.click(screen.getByRole("button", { name: "home.addCard" }));
		expect(screen.getByText("home.groupOverview")).toBeTruthy();
		expect(screen.getByText("home.groupWorkspaces")).toBeTruthy();

		fireEvent.change(screen.getByPlaceholderText("home.searchCards"), { target: { value: "non-existent-xyz" } });
		expect(screen.getByText("home.noMatches")).toBeTruthy();
	});

	it("closes the card options popover after performing an action", () => {
		const onEdit = vi.fn();
		useHomeShortcutsStore.getState().update([{ key: "workspace:ws-1", size: "standard" }]);
		const workspaces = [
			{ id: "ws-1", name: "AI4Math", relPath: "ai4math", createdAt: "2026-11-20T00:00:00.000Z", updatedAt: "2026-11-28T00:00:00.000Z", isTemp: false },
		];

		render(<HomeShortcuts workspaces={workspaces} selectedId={null} onSelect={vi.fn()} onEdit={onEdit} onCreate={vi.fn()} />);
		fireEvent.click(screen.getByRole("button", { name: "home.cardOptions" }));
		expect(screen.getByRole("button", { name: "home.editWorkspace" })).toBeTruthy();

		fireEvent.click(screen.getByRole("radio", { name: "home.wide" }));
		expect(screen.queryByRole("button", { name: "home.editWorkspace" })).toBeNull();
		expect(useHomeShortcutsStore.getState().cards[0]?.size).toBe("wide");

		fireEvent.click(screen.getByRole("button", { name: "home.cardOptions" }));
		fireEvent.click(screen.getByRole("button", { name: "home.editWorkspace" }));
		expect(onEdit).toHaveBeenCalledOnce();
		expect(screen.queryByRole("button", { name: "home.editWorkspace" })).toBeNull();
	});

	it("shows a tooltip with the workspace purpose when present", () => {
		useHomeShortcutsStore.getState().update([
			{ key: "workspace:ws-with-purpose", size: "standard" },
			{ key: "workspace:ws-plain", size: "standard" },
		]);
		const workspaces = [
			{
				id: "ws-with-purpose",
				name: "Math Prep",
				purpose: "Prepare grade-5 math lesson plans and quizzes",
				relPath: "math-prep",
				createdAt: "2026-11-20T00:00:00.000Z",
				updatedAt: "2026-11-28T00:00:00.000Z",
				isTemp: false,
			},
			{
				id: "ws-plain",
				name: "Plain Space",
				relPath: "plain",
				createdAt: "2026-11-20T00:00:00.000Z",
				updatedAt: "2026-11-28T00:00:00.000Z",
				isTemp: false,
			},
		];

		render(
			<TooltipProvider delayDuration={0}>
				<HomeShortcuts workspaces={workspaces} selectedId={null} onSelect={vi.fn()} onEdit={vi.fn()} onCreate={vi.fn()} />
			</TooltipProvider>,
		);

		fireEvent.focus(screen.getByRole("button", { name: /Math Prep/ }));
		expect(screen.getByRole("tooltip").textContent).toContain("Prepare grade-5 math lesson plans and quizzes");

		fireEvent.blur(screen.getByRole("button", { name: /Math Prep/ }));
		fireEvent.focus(screen.getByRole("button", { name: /Plain Space/ }));
		expect(screen.queryByRole("tooltip")).toBeNull();
	});

	it("merges privateSkillNames onto wide workspace cards", () => {
		useHomeShortcutsStore.getState().update([{ key: "workspace:ws-priv", size: "wide" }]);
		const workspaces = [
			{
				id: "ws-priv",
				name: "Teaching Webpage",
				relPath: "teaching-webpage",
				createdAt: "2026-11-20T00:00:00.000Z",
				updatedAt: "2026-11-28T00:00:00.000Z",
				isTemp: false,
				privateSkillNames: ["interactive-webpage"],
			},
		];

		render(<HomeShortcuts workspaces={workspaces} selectedId={null} onSelect={vi.fn()} onEdit={vi.fn()} onCreate={vi.fn()} />);
		expect(screen.getByRole("button", { name: "interactive-webpage" })).toBeTruthy();
	});

	it("renders the crafted folder icon, spans the session footer across wide cards, and balances partial rows with an add-card slot", () => {
		useSessionsStore.setState({
			sessions: [
				{
					id: "s-wide",
					name: "Grade 5 fraction lesson",
					createdAt: "2026-11-28T07:00:00.000Z",
					updatedAt: "2026-11-28T07:27:00.000Z",
					messageCount: 3,
					preview: "lesson",
					channels: ["web"],
				},
			],
		});
		useHomeShortcutsStore.getState().update([
			{ key: "workspace:ws-wide", size: "wide" },
		]);
		const workspaces = [
			{
				id: "ws-wide",
				name: "Math Prep",
				purpose: "Prepare grade-5 math lesson plans",
				relPath: "math-prep",
				createdAt: "2026-11-20T00:00:00.000Z",
				updatedAt: "2026-11-28T00:00:00.000Z",
				isTemp: false,
				skillNames: ["k12-lesson-planning"],
				sessionIds: ["s-wide"],
			},
		];

		const { container } = render(
			<TooltipProvider delayDuration={0}>
				<HomeShortcuts workspaces={workspaces} selectedId="ws-wide" onSelect={vi.fn()} onOpenSession={vi.fn()} onEdit={vi.fn()} onCreate={vi.fn()} />
			</TooltipProvider>,
		);

		const card = container.querySelector(".inno-home-card");
		expect(card?.getAttribute("aria-current")).toBe("true");
		expect(card?.querySelector(".inno-home-folder-svg")).toBeTruthy();
		expect(card?.querySelector(".inno-home-card-selected-badge")).toBeNull();
		// Session footer should be a direct child of the card so it spans across both wide columns.
		const sessionBtn = card?.querySelector(":scope > .inno-home-card-session-btn");
		expect(sessionBtn).toBeTruthy();

		// 1 wide card occupies 2 of 3 columns -> trailing add-card slot appears and opens the picker.
		const addSlot = container.querySelector<HTMLButtonElement>(".inno-home-add-slot");
		expect(addSlot).toBeTruthy();
		fireEvent.click(addSlot!);
		const dialog = screen.getByRole("dialog", { name: "home.addCard" });
		expect(dialog).toBeTruthy();
		// Search input uses data-autofocus so native showModal() focuses it directly without scrolling the list.
		expect(within(dialog).getByPlaceholderText("home.searchCards").hasAttribute("data-autofocus")).toBe(true);
		expect(within(dialog).getByText("Prepare grade-5 math lesson plans")).toBeTruthy();
	});

	it("defines folder icon gradient tokens directly on .inno-home-folder-svg for portaled dialogs", async () => {
		const homeCss = await readFile("apps/inno-agent/web/src/styles/home.css", "utf8");
		const folderSvg = homeCss.match(/\.inno-home-folder-svg\s*\{([^}]*)\}/)?.[1] ?? "";
		expect(folderSvg).toContain("--inno-home-folder-top:");
		expect(folderSvg).toContain("--inno-home-folder-bot:");
		expect(folderSvg).toContain("--inno-home-folder-back:");
	});

	it("lets wrapped workspace content and the recent session contribute to the card height", async () => {
		const homeCss = await readFile("apps/inno-agent/web/src/styles/home.css", "utf8");
		const board = homeCss.match(/\.inno-home-board\s*\{([^}]*)\}/)?.[1];
		const mainAction = homeCss.match(/\.inno-home-card \.inno-home-card-hit\s*\{([^}]*)\}/)?.[1];
		const recentSession = homeCss.match(/\.inno-home-card-session-btn\s*\{([^}]*)\}/)?.[1];

		expect(board).toContain("grid-auto-rows: max-content;");
		expect(mainAction).toContain("height: auto;");
		expect(recentSession).toContain("flex: none;");
	});

	it("anchors shortcut controls inside the card top-right and gives titles the full row", async () => {
		const homeCss = await readFile("apps/inno-agent/web/src/styles/home.css", "utf8");
		const controls = homeCss.match(/\.inno-home-card-menu\s*\{([^}]*)\}/)?.[1];
		const title = homeCss.match(/\.inno-home-card-title\s*\{([^}]*)\}/)?.[1];

		expect(controls).toContain("position: absolute;");
		expect(controls).toMatch(/inset-block-start: \d+px;/);
		expect(controls).toContain("pointer-events: none;");
		expect(title).toBeDefined();
		expect(title).not.toContain("padding-inline-end");
	});

	it("keeps outer welcome viewport non-scrollable and confines overflow scrolling to the card board", async () => {
		const { container } = render(
			<ChatWelcome
				questionHint={null}
				busyBlocker={null}
				composer={<div>composer</div>}
				wsError=""
				shortcuts={<HomeShortcuts workspaces={[]} selectedId={null} onSelect={vi.fn()} onEdit={vi.fn()} onCreate={vi.fn()} />}
			/>,
		);

		const viewport = container.querySelector(".inno-chat-welcome-viewport");
		expect(viewport).toBeTruthy();
		expect(viewport?.className).toContain("overflow-hidden");
		expect(viewport?.className).not.toContain("overflow-y-auto");
		expect(viewport?.querySelector(".inno-home-board.inno-scroll-edge-fade")).toBeTruthy();

		const { readAppCss } = await import("../../read-app-css.test-helper.js");
		const appCss = await readAppCss();
		const homeCss = await readFile("apps/inno-agent/web/src/styles/home.css", "utf8");
		const welcomeLayout = appCss.match(/\.inno-chat-welcome-layout\s*\{([^}]*)\}/)?.[1] ?? "";
		const welcomeLayoutWithShortcuts = homeCss.match(/\.inno-chat-welcome-layout:has\(\.inno-home-shortcuts\)\s*\{([^}]*)\}/)?.[1] ?? "";
		const board = homeCss.match(/\.inno-home-board\s*\{([^}]*)\}/)?.[1] ?? "";

		expect(welcomeLayout).toContain("min-height: 0");
		expect(welcomeLayout).not.toContain("480px");
		expect(welcomeLayoutWithShortcuts).toContain("padding-top:");
		expect(welcomeLayoutWithShortcuts).toContain("padding-bottom: 0;");
		expect(welcomeLayoutWithShortcuts).toContain("min-height: 0");
		expect(board).toContain("min-height: 0");
		expect(board).toContain("overflow-y: auto");
		expect(board).toContain("padding: 2px 4px var(--inno-scroll-bottom-fade-size);");
	});

	it("defers column state re-renders while window layout resize is active", () => {
		const observers: Array<{ callback: ResizeObserverCallback; target: HTMLElement }> = [];
		const OriginalResizeObserver = globalThis.ResizeObserver;
		class MockResizeObserver {
			callback: ResizeObserverCallback;
			constructor(callback: ResizeObserverCallback) { this.callback = callback; }
			observe(target: Element) { observers.push({ callback: this.callback, target: target as HTMLElement }); }
			unobserve() {}
			disconnect() {}
		}
		vi.stubGlobal("ResizeObserver", MockResizeObserver);
		vi.useFakeTimers();
		try {
			const { container } = render(
				<TooltipProvider>
					<HomeShortcuts workspaces={[]} selectedId={null} onSelect={vi.fn()} onEdit={vi.fn()} onCreate={vi.fn()} />
				</TooltipProvider>,
			);
			const board = container.querySelector<HTMLElement>(".inno-home-board")!;
			expect(board.getAttribute("data-columns")).toBe("3");
			Object.defineProperty(board, "clientWidth", { configurable: true, get: () => 400 });

			document.body.setAttribute("data-window-layout-resizing", "");
			act(() => {
				for (const entry of observers) {
					if (entry.target === board) {
						entry.callback([{ contentRect: { width: 400 } } as ResizeObserverEntry], {} as ResizeObserver);
					}
				}
			});
			expect(board.getAttribute("data-columns")).toBe("3");

			document.body.removeAttribute("data-window-layout-resizing");
			act(() => {
				vi.advanceTimersByTime(140);
			});
			expect(board.getAttribute("data-columns")).toBe("2");
		} finally {
			document.body.removeAttribute("data-window-layout-resizing");
			vi.useRealTimers();
			vi.stubGlobal("ResizeObserver", OriginalResizeObserver);
		}
	});

	it("runs a single FLIP transform animation for moved cards on column change and respects reduced motion", () => {
		const observers: Array<{ callback: ResizeObserverCallback; target: HTMLElement }> = [];
		const OriginalResizeObserver = globalThis.ResizeObserver;
		const originalMatchMedia = window.matchMedia;
		class MockResizeObserver {
			callback: ResizeObserverCallback;
			constructor(callback: ResizeObserverCallback) { this.callback = callback; }
			observe(target: Element) { observers.push({ callback: this.callback, target: target as HTMLElement }); }
			unobserve() {}
			disconnect() {}
		}
		vi.stubGlobal("ResizeObserver", MockResizeObserver);
		let reducedMotion = false;
		window.matchMedia = vi.fn().mockImplementation((query: string) => ({
			matches: query === "(prefers-reduced-motion: reduce)" ? reducedMotion : false,
			media: query,
			onchange: null,
			addListener: vi.fn(),
			removeListener: vi.fn(),
			addEventListener: vi.fn(),
			removeEventListener: vi.fn(),
			dispatchEvent: vi.fn(),
		}));

		try {
			useHomeShortcutsStore.getState().update([
				{ key: "workspace:ws-1", size: "standard" },
				{ key: "workspace:ws-2", size: "standard" },
			]);
			const workspaces = [
				{ id: "ws-1", name: "Alpha", relPath: "alpha", createdAt: "2026-11-20T00:00:00.000Z", updatedAt: "2026-11-28T00:00:00.000Z", isTemp: false },
				{ id: "ws-2", name: "Beta", relPath: "beta", createdAt: "2026-11-20T00:00:00.000Z", updatedAt: "2026-11-28T00:00:00.000Z", isTemp: false },
			];
			const { container } = render(
				<TooltipProvider>
					<HomeShortcuts workspaces={workspaces} selectedId={null} onSelect={vi.fn()} onEdit={vi.fn()} onCreate={vi.fn()} />
				</TooltipProvider>,
			);
			const board = container.querySelector<HTMLElement>(".inno-home-board")!;
			const card1 = container.querySelector<HTMLElement>("[data-shortcut='workspace:ws-1']")!;
			const card2 = container.querySelector<HTMLElement>("[data-shortcut='workspace:ws-2']")!;

			const animate1 = vi.fn(() => ({ cancel: vi.fn(), onfinish: null, oncancel: null }) as unknown as Animation);
			const animate2 = vi.fn(() => ({ cancel: vi.fn(), onfinish: null, oncancel: null }) as unknown as Animation);
			card1.animate = animate1;
			card2.animate = animate2;

			// Card 1 stays at (0, 0); Card 2 moves from row 1 col 2 (200, 0) to row 2 col 1 (0, 120) when collapsing to 1 column.
			card1.getBoundingClientRect = () => ({ left: 0, top: 0, width: 180, height: 108, right: 180, bottom: 108, x: 0, y: 0, toJSON: () => ({}) });
			card2.getBoundingClientRect = () => (
				board.getAttribute("data-columns") === "1"
					? { left: 0, top: 120, width: 180, height: 108, right: 180, bottom: 228, x: 0, y: 120, toJSON: () => ({}) }
					: { left: 200, top: 0, width: 180, height: 108, right: 380, bottom: 108, x: 200, y: 0, toJSON: () => ({}) }
			);

			act(() => {
				for (const entry of observers) {
					if (entry.target === board) {
						entry.callback([{ contentRect: { width: 320 } } as ResizeObserverEntry], {} as ResizeObserver);
					}
				}
			});

			expect(board.getAttribute("data-columns")).toBe("1");
			expect(animate1).not.toHaveBeenCalled();
			expect(animate2).toHaveBeenCalledOnce();
			expect(animate2).toHaveBeenCalledWith(
				[
					{ transform: "translate3d(200px, -120px, 0)" },
					{ transform: "translate3d(0, 0, 0)" },
				],
				{
					duration: 220,
					easing: "cubic-bezier(0.23, 1, 0.32, 1)",
				},
			);

			// Respect prefers-reduced-motion when expanding back to 3 columns.
			animate2.mockClear();
			reducedMotion = true;
			act(() => {
				for (const entry of observers) {
					if (entry.target === board) {
						entry.callback([{ contentRect: { width: 640 } } as ResizeObserverEntry], {} as ResizeObserver);
					}
				}
			});
			expect(board.getAttribute("data-columns")).toBe("3");
			expect(animate2).not.toHaveBeenCalled();
		} finally {
			window.matchMedia = originalMatchMedia;
			vi.stubGlobal("ResizeObserver", OriginalResizeObserver);
		}
	});
});
