import { describe, expect, it, vi } from "vitest";
import { getInitialWorkspaceWidth, pageFromSearch, useAppStore, WORKSPACE_WIDTH_STORAGE_KEY } from "./app-store.js";
import { fitPanelLayout, WORKSPACE_DEFAULT_WIDTH, WORKSPACE_RESTORE_MAX_WIDTH } from "./app-layout.js";

describe("desktop window shrinking", () => {
	it.each([1, 7, 48])("never maximizes the preview during repeated %ipx native resize steps", (step) => {
		const prev = useAppStore.getState();
		const previous = { workspaceMode: prev.workspaceMode, workspaceWidth: prev.workspaceWidth, sidebarCollapsed: prev.sidebarCollapsed };
		const viewport = { innerWidth: 1200, innoDesktop: {}, localStorage: { setItem: vi.fn() } };
		vi.stubGlobal("window", viewport);
		try {
			useAppStore.setState({ workspaceMode: "half", workspaceWidth: 520, sidebarCollapsed: true });
			// Follow App's resize fitting path, including the half -> quarter
			// mode update which previously re-entered the browser-only fallback.
			for (let width = 1200; width >= 612; width -= step) {
				viewport.innerWidth = width;
				const current = useAppStore.getState();
				const fitted = fitPanelLayout(width, current.sidebarCollapsed, current.workspaceMode, current.workspaceWidth, true);
				if (!fitted) useAppStore.getState().setWorkspaceMode("collapsed");
				else {
					if (fitted.workspaceMode !== useAppStore.getState().workspaceMode) useAppStore.getState().setWorkspaceMode(fitted.workspaceMode);
					if (fitted.workspaceWidth !== useAppStore.getState().workspaceWidth) useAppStore.getState().setWorkspaceWidth(fitted.workspaceWidth);
				}
				expect(useAppStore.getState().workspaceMode, `viewport ${width}`).not.toBe("full");
			}
			expect(useAppStore.getState().workspaceMode).toBe("collapsed");
			useAppStore.getState().setWorkspaceMode("full");
			expect(useAppStore.getState().workspaceMode).toBe("full");
		} finally {
			useAppStore.setState(previous);
			vi.unstubAllGlobals();
		}
	});
});

it("reserves the Web sidebar rail and pinned width when fitting a preview", () => {
	const prev = useAppStore.getState();
	const previous = {
		workspaceMode: prev.workspaceMode,
		workspaceWidth: prev.workspaceWidth,
		sidebarCollapsed: prev.sidebarCollapsed,
		sidebarWidth: prev.sidebarWidth,
	};
	const viewport = { innerWidth: 1200, localStorage: { setItem: vi.fn() } };
	vi.stubGlobal("window", viewport);
	try {
		useAppStore.setState({ sidebarWidth: 246, sidebarCollapsed: false, workspaceMode: "half" });
		useAppStore.getState().setWorkspaceWidth(600);
		expect(useAppStore.getState().workspaceWidth).toBe(474);
		expect(useAppStore.getState().sidebarCollapsed).toBe(false);

		viewport.innerWidth = 961;
		useAppStore.getState().setWorkspaceWidth(600);
		expect(useAppStore.getState().workspaceWidth).toBe(481);
		expect(useAppStore.getState().sidebarCollapsed).toBe(true);
	} finally {
		useAppStore.setState(previous);
		vi.unstubAllGlobals();
	}
});

describe("pageFromSearch", () => {
	it("defaults to chat when no params are present", () => {
		expect(pageFromSearch("")).toBe("chat");
		expect(pageFromSearch("?session=abc")).toBe("chat");
	});

	it("reads the ?page= param for valid pages", () => {
		expect(pageFromSearch("?page=notebook")).toBe("notebook");
		expect(pageFromSearch("?page=skills")).toBe("skills");
		expect(pageFromSearch("?page=learner")).toBe("learner");
		expect(pageFromSearch("?page=jobs")).toBe("jobs");
		expect(pageFromSearch("?page=chat")).toBe("chat");
	});

	it("rejects unknown ?page= values", () => {
		expect(pageFromSearch("?page=dashboard")).toBe("chat");
		expect(pageFromSearch("?page=preview")).toBe("chat");
	});

	it("maps legacy ?tab= deep links to pages", () => {
		expect(pageFromSearch("?tab=notebook")).toBe("notebook");
		expect(pageFromSearch("?tab=wiki")).toBe("notebook");
		expect(pageFromSearch("?tab=graph")).toBe("notebook");
		expect(pageFromSearch("?tab=skills")).toBe("skills");
		expect(pageFromSearch("?tab=profile")).toBe("learner");
		expect(pageFromSearch("?tab=jobs")).toBe("jobs");
	});

	it("keeps panel-only tabs on the chat page", () => {
		expect(pageFromSearch("?tab=preview")).toBe("chat");
		expect(pageFromSearch("?tab=settings")).toBe("chat");
	});

	it("?page= wins over ?tab=", () => {
		expect(pageFromSearch("?page=skills&tab=notebook")).toBe("skills");
	});
});

describe("sidebar navigation state", () => {
	it("keeps one bounded sidebar width through page changes and collapse", () => {
		const previousWidth = useAppStore.getState().sidebarWidth;
		const previousCollapsed = useAppStore.getState().sidebarCollapsed;
		const setItem = vi.fn();
		vi.stubGlobal("window", { innerWidth: 1800, localStorage: { setItem } });
		try {
			useAppStore.getState().setSidebarWidth(360);
			expect(setItem).toHaveBeenLastCalledWith("inno.sidebarWidth", "360");
			useAppStore.getState().setPage("notebook", "none");
			useAppStore.getState().setSidebarCollapsed(true);
			useAppStore.getState().setPage("chat", "none");
			useAppStore.getState().setSidebarCollapsed(false);
			expect(useAppStore.getState().sidebarWidth).toBe(360);
			useAppStore.getState().setSidebarWidth(900);
			expect(useAppStore.getState().sidebarWidth).toBe(480);
			useAppStore.getState().setSidebarWidth(100);
			expect(useAppStore.getState().sidebarWidth).toBe(220);
		} finally {
			useAppStore.setState({ sidebarWidth: previousWidth, sidebarCollapsed: previousCollapsed });
			useAppStore.getState().setPage("chat", "none");
			vi.unstubAllGlobals();
		}
	});

	it("does not change the fixed expand state when navigating between pages", () => {
		const previousCollapsed = useAppStore.getState().sidebarCollapsed;
		try {
			useAppStore.setState({ sidebarCollapsed: true });
			useAppStore.getState().setPage("notebook", "none");
			expect(useAppStore.getState().sidebarCollapsed).toBe(true);
			useAppStore.setState({ sidebarCollapsed: false });
			useAppStore.getState().setPage("chat", "none");
			expect(useAppStore.getState().sidebarCollapsed).toBe(false);
		} finally {
			useAppStore.setState({ sidebarCollapsed: previousCollapsed });
			useAppStore.getState().setPage("chat", "none");
		}
	});

	it("debounces localStorage writes on preview setSidebarWidth calls and flushes on commit", () => {
		const previousWidth = useAppStore.getState().sidebarWidth;
		const previousCollapsed = useAppStore.getState().sidebarCollapsed;
		const setItem = vi.fn();
		vi.stubGlobal("window", { innerWidth: 1800, localStorage: { setItem } });
		vi.useFakeTimers();
		try {
			useAppStore.getState().setSidebarWidth(264, true);
			setItem.mockClear();

			useAppStore.getState().setSidebarWidth(310, false);
			useAppStore.getState().setSidebarWidth(340, false);
			expect(useAppStore.getState().sidebarWidth).toBe(340);
			expect(setItem).not.toHaveBeenCalled();

			vi.advanceTimersByTime(199);
			expect(setItem).not.toHaveBeenCalled();
			vi.advanceTimersByTime(1);
			expect(setItem).toHaveBeenCalledTimes(1);
			expect(setItem).toHaveBeenLastCalledWith("inno.sidebarWidth", "340");

			setItem.mockClear();
			useAppStore.getState().setSidebarWidth(380, false);
			expect(useAppStore.getState().sidebarWidth).toBe(380);
			expect(setItem).not.toHaveBeenCalled();

			// Committing at the same width as the last debounced preview still persists immediately.
			useAppStore.getState().setSidebarWidth(380, true);
			expect(setItem).toHaveBeenCalledTimes(1);
			expect(setItem).toHaveBeenLastCalledWith("inno.sidebarWidth", "380");

			vi.advanceTimersByTime(500);
			expect(setItem).toHaveBeenCalledTimes(1);

			useAppStore.getState().setSidebarWidth(Number.NaN, true);
			expect(useAppStore.getState().sidebarWidth).toBe(380);
			expect(setItem).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
			useAppStore.setState({ sidebarWidth: previousWidth, sidebarCollapsed: previousCollapsed });
			vi.unstubAllGlobals();
		}
	});

	it('skips localStorage persistence when setWorkspaceWidth receives persist="none" while keeping manual commit persistence', () => {
		const prev = useAppStore.getState();
		const previous = {
			workspaceWidth: prev.workspaceWidth,
			workspaceMode: prev.workspaceMode,
			sidebarCollapsed: prev.sidebarCollapsed,
		};
		const setItem = vi.fn();
		vi.stubGlobal("window", { innerWidth: 1600, localStorage: { setItem } });
		vi.useFakeTimers();
		try {
			useAppStore.setState({ workspaceWidth: 420, workspaceMode: "half", sidebarCollapsed: true });
			useAppStore.getState().setWorkspaceWidth(480, undefined, "none");
			expect(useAppStore.getState().workspaceWidth).toBe(480);
			vi.advanceTimersByTime(500);
			expect(setItem).not.toHaveBeenCalled();

			useAppStore.getState().setWorkspaceWidth(540);
			expect(useAppStore.getState().workspaceWidth).toBe(540);
			expect(setItem).toHaveBeenCalledExactlyOnceWith(WORKSPACE_WIDTH_STORAGE_KEY, "540");
		} finally {
			vi.useRealTimers();
			useAppStore.setState(previous);
			vi.unstubAllGlobals();
		}
	});

	it("ignores legacy inno.workspaceWidth on cold start and caps oversized saved widths", () => {
		const storage = new Map<string, string>();
		vi.stubGlobal("window", {
			localStorage: {
				getItem: (key: string) => storage.get(key) ?? null,
			},
		});
		try {
			// Legacy polluted key must be ignored so cold starts return to the compact default.
			storage.set("inno.workspaceWidth", "916");
			expect(getInitialWorkspaceWidth()).toBe(WORKSPACE_DEFAULT_WIDTH);

			// Valid narrower manual width restores verbatim.
			storage.set(WORKSPACE_WIDTH_STORAGE_KEY, "380");
			expect(getInitialWorkspaceWidth()).toBe(380);

			// One-off wide drags are capped on cold start so the 1200x800 window never over-expands.
			storage.set(WORKSPACE_WIDTH_STORAGE_KEY, "920");
			expect(getInitialWorkspaceWidth()).toBe(WORKSPACE_RESTORE_MAX_WIDTH);
		} finally {
			vi.unstubAllGlobals();
		}
	});
});
