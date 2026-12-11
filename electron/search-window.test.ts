import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { createSearchWindowController, isSearchResult } from "./search-window.js";

describe("electron/search-window", () => {
	it("validates all four search result categories", () => {
		const base = { id: "1", title: "T", subtitle: "S", snippet: "X" };
		expect(isSearchResult({ ...base, category: "conversation", sessionId: "s1" })).toBe(true);
		expect(isSearchResult({ ...base, category: "conversation" })).toBe(false);
		expect(isSearchResult({ ...base, category: "workspace", workspaceId: "w1" })).toBe(true);
		expect(isSearchResult({ ...base, category: "file", workspaceId: "w1", path: "a.md" })).toBe(true);
		expect(isSearchResult({ ...base, category: "file", workspaceId: "w1" })).toBe(false);
		expect(isSearchResult({ ...base, category: "knowledge", path: "wiki/x.md" })).toBe(true);
		expect(isSearchResult({ ...base, category: "unknown", path: "x" })).toBe(false);
	});

	it("creates, reuses, syncs theme, and queues navigation while main window is loading", () => {
		const created: any[] = [];
		class FakeWindow extends EventEmitter {
			webContents = Object.assign(new EventEmitter(), {
				setZoomFactor: vi.fn(),
				setWindowOpenHandler: vi.fn(),
				executeJavaScript: vi.fn(async () => "dark"),
			});
			loadURL = vi.fn();
			show = vi.fn();
			focus = vi.fn();
			restore = vi.fn();
			setBackgroundColor = vi.fn();
			isDestroyed = () => false;
			isMinimized = () => false;
			close = vi.fn(() => { this.emit("closed"); });
			constructor(public options: any) {
				super();
				created.push(this);
			}
		}

		let mainLoading = true;
		const mainWindow = {
			isDestroyed: () => false,
			webContents: {
				isLoading: () => mainLoading,
				send: vi.fn(),
			},
		};
		const showMainWindow = vi.fn();
		const controller = createSearchWindowController({
			BrowserWindow: FakeWindow as any,
			shell: { openExternal: vi.fn() },
			preloadPath: "/app/electron/preload.cjs",
			getServerPort: () => 4001,
			getMainWindow: () => mainWindow,
			ensureMainWindow: vi.fn(),
			showMainWindow,
			blockUntrustedNavigation: vi.fn(),
			platform: "darwin",
		});

		controller.open("dark");
		expect(created).toHaveLength(1);
		expect(created[0].loadURL).toHaveBeenCalledWith("http://127.0.0.1:4001/?window=search&macTitlebar=1");
		const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		created[0].webContents.emit("did-fail-load", {}, -102, "ERR_CONNECTION_REFUSED", "http://127.0.0.1:4001/");
		expect(warn).toHaveBeenCalledOnce();
		warn.mockRestore();

		// Reuses existing window and updates background color.
		controller.open("light");
		expect(created).toHaveLength(1);
		expect(created[0].setBackgroundColor).toHaveBeenLastCalledWith("#f5f7fa");

		controller.syncBackgroundColor(true);
		expect(created[0].setBackgroundColor).toHaveBeenLastCalledWith("#171717");

		// Result navigation waits until mainWindow finishes loading, then delivers once.
		const item = { id: "w:1", category: "workspace", title: "W", subtitle: "w", snippet: "s", workspaceId: "w1" };
		expect(controller.handleOpenResult(item)).toBe(true);
		expect(showMainWindow).toHaveBeenCalledOnce();
		expect(controller.getWindow()).toBeNull();
		expect(mainWindow.webContents.send).not.toHaveBeenCalled();

		mainLoading = false;
		controller.sendPendingNavigation();
		controller.sendPendingNavigation();
		expect(mainWindow.webContents.send).toHaveBeenCalledExactlyOnceWith("inno-search-navigate", item);
	});
});
