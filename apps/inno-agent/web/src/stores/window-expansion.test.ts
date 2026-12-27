import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	appStore: {
		sidebarCollapsed: false,
		sidebarWidth: 246,
		workspaceMode: "collapsed" as "collapsed" | "quarter" | "half" | "full",
		workspaceWidth: 520,
	},
}));

vi.mock("./app-store.js", () => ({ useAppStore: { getState: () => mocks.appStore } }));

import { useSettingsStore } from "./settings-store.js";
import { ensureWindowForPanel } from "./window-expansion.js";

	describe("ensureWindowForPanel", () => {
	beforeEach(() => {
		vi.unstubAllGlobals();
		mocks.appStore.sidebarCollapsed = false;
		mocks.appStore.sidebarWidth = 246;
		mocks.appStore.workspaceMode = "collapsed";
		mocks.appStore.workspaceWidth = 520;
	});

	it("falls back cleanly for a browser without the Electron bridge", async () => {
		vi.stubGlobal("window", { innerWidth: 960 });

		await expect(ensureWindowForPanel("right", 640, "half")).resolves.toBe("unavailable");
	});

	it("uses the shared resized width and expands rightward first when making room to reopen the sidebar", async () => {
		mocks.appStore.sidebarCollapsed = true;
		mocks.appStore.sidebarWidth = 400;
		const windowMock = { innerWidth: 828, innoDesktop: { expandWindowWidth: vi.fn(async (_side: string, width: number) => {
			windowMock.innerWidth += width;
			return true;
		}) } };
		vi.stubGlobal("window", windowMock);
		await expect(ensureWindowForPanel("left")).resolves.toBe("ready");
		expect(windowMock.innoDesktop.expandWindowWidth).toHaveBeenCalledWith("right", 52);
	});

	it("subtracts the 3px merged workspace inset when expanding the sidebar beside an open workspace", async () => {
		mocks.appStore.sidebarCollapsed = true;
		mocks.appStore.sidebarWidth = 256;
		mocks.appStore.workspaceMode = "half";
		mocks.appStore.workspaceWidth = 520;
		// Matches opening the right panel from the 480px minimum desktop window (480 + 517 = 997).
		const windowMock = {
			innerWidth: 997,
			innoDesktop: {
				expandWindowWidth: vi.fn(async (_side: string, width: number) => {
					windowMock.innerWidth += width;
					return true;
				}),
			},
		};
		vi.stubGlobal("window", windowMock);
		await expect(ensureWindowForPanel("left")).resolves.toBe("ready");
		expect(windowMock.innoDesktop.expandWindowWidth).toHaveBeenCalledWith("right", 256);
		expect(windowMock.innerWidth).toBe(1253);
	});

	it("grows the minimum desktop window by the requested file-preview width", async () => {
		mocks.appStore.sidebarCollapsed = true;
		const windowMock = { innerWidth: 480, innoDesktop: { expandWindowWidth: vi.fn(async (_side: string, width: number) => {
			windowMock.innerWidth += width;
			return true;
		}) } };
		vi.stubGlobal("window", windowMock);
		await expect(ensureWindowForPanel("right", 560, "half")).resolves.toBe("ready");
		// Desktop merged workspace panel is inset by 3px inside the chat shell.
		expect(windowMock.innoDesktop.expandWindowWidth).toHaveBeenCalledWith("right", 557);
		expect(windowMock.innerWidth).toBe(1037);
	});

	it("moves the window left when the right edge has no room", async () => {
		const windowMock = {
			innerWidth: 960,
			innoDesktop: {} as NonNullable<Window["innoDesktop"]>,
		};
		const expandWindowWidth = vi.fn(async (side: "left" | "right", additionalWidth: number) => {
			if (side !== "left") return false;
			windowMock.innerWidth += additionalWidth;
			return true;
		});
		const getWindowWidthCapacity = vi.fn(async (side: "left" | "right") => side === "left" ? 400 : 0);
		windowMock.innoDesktop = {
			setCloseDialogCopy: vi.fn(),
			expandWindowWidth,
			getWindowWidthCapacity,
			openLocalFile: vi.fn(async () => false),
			openSearchWindow: vi.fn(async () => true),
			closeSearchWindow: vi.fn(),
			openSearchResult: vi.fn(),
			onSearchNavigation: vi.fn(() => () => {}),
		};
		vi.stubGlobal("window", windowMock);

		await expect(ensureWindowForPanel("right", 500, "half")).resolves.toBe("ready");
		expect(getWindowWidthCapacity).toHaveBeenCalledWith("right");
		expect(getWindowWidthCapacity).toHaveBeenCalledWith("left");
		// 52px rail + 246px sidebar + (500 - 3)px merged workspace + 428px chat - 960px window.
		expect(expandWindowWidth).toHaveBeenCalledWith("left", 263);
	});

	it("reserves the 52px rail when expanding a workspace from collapsed desktop state", async () => {
		mocks.appStore.sidebarCollapsed = true;
		const windowMock = {
			innerWidth: 860,
			innoDesktop: {} as NonNullable<Window["innoDesktop"]>,
		};
		const expandWindowWidth = vi.fn(async (_side: "left" | "right", additionalWidth: number) => {
			windowMock.innerWidth += additionalWidth;
			return true;
		});
		windowMock.innoDesktop = {
			setCloseDialogCopy: vi.fn(),
			expandWindowWidth,
			getWindowWidthCapacity: vi.fn(async (side: "left" | "right") => side === "right" ? 252 : 0),
			openLocalFile: vi.fn(async () => false),
			openSearchWindow: vi.fn(async () => true),
			closeSearchWindow: vi.fn(),
			openSearchResult: vi.fn(),
			onSearchNavigation: vi.fn(() => () => {}),
		};
		vi.stubGlobal("window", windowMock);

		await expect(ensureWindowForPanel("right", 500, "half")).resolves.toBe("ready");
		expect(expandWindowWidth).toHaveBeenCalledWith("right", 117);
	});

	it("lands a released splitter at the preview's screen position even with space on both sides", async () => {
		mocks.appStore.sidebarCollapsed = true;
		let windowLeft = 400;
		const viewport = {
			innerWidth: 1200,
			innoDesktop: {
				getWindowWidthCapacity: vi.fn(async () => 400),
				expandWindowWidth: vi.fn(async (side: "left" | "right", width: number) => {
					viewport.innerWidth += width;
					if (side === "left") windowLeft -= width;
					return true;
				}),
			},
		};
		vi.stubGlobal("window", viewport);
		const requestedWidth = 768;
		const releaseScreenX = windowLeft + viewport.innerWidth - requestedWidth;
		await expect(ensureWindowForPanel("right", requestedWidth, "half", { preserveRightEdge: true })).resolves.toBe("ready");
		expect(viewport.innoDesktop.expandWindowWidth).toHaveBeenCalledExactlyOnceWith("left", 45);
		expect(windowLeft + viewport.innerWidth - requestedWidth).toBe(releaseScreenX);
	});

	it("does not spend right-side space on a splitter position that needs left-side room", async () => {
		mocks.appStore.sidebarCollapsed = true;
		const viewport = {
			innerWidth: 1200,
			innoDesktop: {
				getWindowWidthCapacity: vi.fn(async (side: "left" | "right") => side === "left" ? 0 : 400),
				expandWindowWidth: vi.fn(),
			},
		};
		vi.stubGlobal("window", viewport);
		await expect(ensureWindowForPanel("right", 768, "half", { preserveRightEdge: true })).resolves.toBe("unavailable");
		expect(viewport.innoDesktop.expandWindowWidth).not.toHaveBeenCalled();
	});

	it("prefers rightward expansion when right room suffices, otherwise expands toward the roomier side", async () => {
		mocks.appStore.sidebarCollapsed = true;
		const viewport = {
			innerWidth: 480,
			innoDesktop: {
				// Right room (300) is smaller than left room (500) but suffices for 246px -> expand right.
				getWindowWidthCapacity: vi.fn<(side: "left" | "right") => Promise<number>>(async (side) => side === "left" ? 500 : 300),
				expandWindowWidth: vi.fn(async (_side: "left" | "right", width: number) => {
					viewport.innerWidth += width;
					return true;
				}),
			},
		};
		vi.stubGlobal("window", viewport);
		await expect(ensureWindowForPanel("left")).resolves.toBe("ready");
		expect(viewport.innoDesktop.expandWindowWidth).toHaveBeenCalledExactlyOnceWith("right", 246);

		// Right room (120) cannot fit 246px and left room (400) is larger -> expand left.
		viewport.innerWidth = 480;
		viewport.innoDesktop.expandWindowWidth.mockClear();
		viewport.innoDesktop.getWindowWidthCapacity.mockImplementation(async (side: "left" | "right") => side === "left" ? 400 : 120);
		await expect(ensureWindowForPanel("left")).resolves.toBe("ready");
		expect(viewport.innoDesktop.expandWindowWidth).toHaveBeenCalledExactlyOnceWith("left", 246);
	});

	it("invokes onExpansionStart right before native expansion with the planned target viewport width", async () => {
		mocks.appStore.sidebarCollapsed = true;
		const events: string[] = [];
		const viewport = {
			innerWidth: 480,
			innoDesktop: {
				getWindowWidthCapacity: vi.fn<(side: "left" | "right") => Promise<number>>(async () => 600),
				expandWindowWidth: vi.fn(async (_side: "left" | "right", width: number) => {
					events.push(`expand:${width}`);
					viewport.innerWidth += width;
					return true;
				}),
			},
		};
		vi.stubGlobal("window", viewport);
		const onExpansionStart = vi.fn((plan) => events.push(`start:${plan.side}:${plan.additionalWidth}:${plan.targetViewportWidth}`));
		await expect(ensureWindowForPanel("right", 520, "half", { onExpansionStart })).resolves.toBe("ready");
		expect(events).toEqual(["start:right:517:997", "expand:517"]);
	});

	it("skips native expansion when narrowWindowPanelMode is direct", async () => {
		const previousSettings = useSettingsStore.getState().settings;
		useSettingsStore.setState({
			settings: { ui: { theme: "light", closeBehavior: "ask", mathSingleDollar: false, narrowWindowPanelMode: "direct" } } as typeof previousSettings,
		});
		try {
			mocks.appStore.sidebarCollapsed = true;
			const viewport = {
				innerWidth: 520,
				innoDesktop: {
					getWindowWidthCapacity: vi.fn(async () => 600),
					expandWindowWidth: vi.fn(),
				},
			};
			vi.stubGlobal("window", viewport);
			const onExpansionStart = vi.fn();
			await expect(ensureWindowForPanel("right", 520, "half", { onExpansionStart })).resolves.toBe("unavailable");
			expect(viewport.innoDesktop.expandWindowWidth).not.toHaveBeenCalled();
			expect(onExpansionStart).not.toHaveBeenCalled();

			// When the window already fits, direct mode still reports ready without expanding.
			viewport.innerWidth = 1200;
			await expect(ensureWindowForPanel("right", 520, "half")).resolves.toBe("ready");
			expect(viewport.innoDesktop.expandWindowWidth).not.toHaveBeenCalled();
		} finally {
			useSettingsStore.setState({ settings: previousSettings });
		}
	});
});
