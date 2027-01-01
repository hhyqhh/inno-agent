import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { nativeTheme } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	homeDir: "",
	systemDark: true,
	cursor: { x: 100, y: 100 },
	openPath: vi.fn(async () => ""),
	listApps: vi.fn(),
	fileIcon: vi.fn(),
	createThumbnail: vi.fn(),
	openWith: vi.fn(),
	reveal: vi.fn(),
	windows: [] as any[],
	views: [] as any[],
	appHandlers: new Map<string, (...args: any[]) => void>(),
	nativeUpdater: { on: vi.fn() },
	handlers: new Map<string, (...args: any[]) => unknown>(),
	listeners: new Map<string, (...args: any[]) => void>(),
}));
vi.mock("node:os", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:os")>();
	return { ...actual, homedir: () => mocks.homeDir || actual.homedir() };
});
vi.mock("./open-with.js", () => ({ listFileApplications: mocks.listApps, openFileInApplication: mocks.openWith }));
vi.mock("electron", async () => {
	const { EventEmitter } = await import("node:events");
	class View {
		webContents = Object.assign(new EventEmitter(), {
			loadFile: vi.fn(async () => {}),
			executeJavaScript: vi.fn(async () => undefined),
			close: vi.fn(),
		});
		bounds = { x: 0, y: 0, width: 0, height: 0 };
		constructor(public options: any = {}) { mocks.views.push(this); }
		setBackgroundColor = vi.fn();
		setBounds = vi.fn((bounds) => { this.bounds = bounds; });
	}
	class Window extends EventEmitter {
		loading = false;
		webContents = Object.assign(new EventEmitter(), {
			mainFrame: { url: "http://localhost:3000/" },
			send: vi.fn(), isLoading: () => this.loading, setZoomFactor: vi.fn(),
			loadFile: vi.fn(async () => {}),
			setWindowOpenHandler: vi.fn(), executeJavaScript: vi.fn(async () => "dark"),
		});
		visible = true;
		destroyed = false;
		contentView = {
			children: [] as any[],
			addChildView: vi.fn((view: any) => { this.contentView.children.push(view); }),
			removeChildView: vi.fn((view: any) => {
				this.contentView.children = this.contentView.children.filter((item) => item !== view);
			}),
		};
		constructor(public options: any) {
			super();
			this.visible = options?.show !== false;
			mocks.windows.push(this);
		}
		loadURL = vi.fn(); loadFile = vi.fn();
		show = vi.fn(() => { this.visible = true; this.emit("show"); });
		hide = vi.fn(() => { this.visible = false; });
		focus = vi.fn(); restore = vi.fn();
		isDestroyed = () => this.destroyed; isMinimized = () => false; isVisible = () => this.visible;
		destroy = vi.fn(() => { this.destroyed = true; this.emit("closed"); });
		isFullScreen = vi.fn(() => false); isMaximized = vi.fn(() => false); isResizable = vi.fn(() => true);
		bounds = { x: 100, y: 80, width: 1200, height: 800 };
		getBounds = () => this.bounds;
		getNormalBounds = () => this.bounds;
		getContentBounds = () => ({ x: 0, y: 0, width: this.bounds.width, height: this.bounds.height });
		setBounds = vi.fn((bounds) => { this.bounds = bounds; });
		maximize = vi.fn(() => { this.isMaximized.mockReturnValue(true); this.emit("maximize"); });
		getMinimumSize = () => [612, 600]; getMaximumSize = () => [0, 0];
		setBackgroundColor = vi.fn(); close = vi.fn(() => { this.emit("closed"); });
	}
	return {
		autoUpdater: mocks.nativeUpdater,
		app: { getFileIcon: mocks.fileIcon, isPackaged: false, commandLine: { appendSwitch: vi.fn() }, isReady: () => true,
			whenReady: () => new Promise(() => {}), on: (name: string, fn: (...args: any[]) => void) => mocks.appHandlers.set(name, fn) },
		nativeTheme: Object.defineProperty(Object.assign(new EventEmitter(), { themeSource: "system" }), "shouldUseDarkColors", { get() { return this.themeSource === "dark" || (this.themeSource === "system" && mocks.systemDark); } }),
		BrowserWindow: Window, WebContentsView: View, Tray: vi.fn(), Menu: {}, shell: { openPath: mocks.openPath, showItemInFolder: mocks.reveal }, dialog: {}, nativeImage: { createThumbnailFromPath: mocks.createThumbnail }, screen: { getCursorScreenPoint: () => ({ ...mocks.cursor }), getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }), getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }] },
		ipcMain: {
			handle: (name: string, fn: (...args: any[]) => unknown) => mocks.handlers.set(name, fn),
			on: (name: string, fn: (...args: any[]) => void) => mocks.listeners.set(name, fn),
		},
	};
});

afterEach(async () => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	if (mocks.homeDir) {
		const dir = mocks.homeDir;
		mocks.homeDir = "";
		await rm(dir, { recursive: true, force: true });
	}
});

const result = { id: "workspace:one", category: "workspace", title: "One", subtitle: "one", snippet: "match", workspaceId: "one" };

describe("desktop search IPC", () => {
	beforeEach(async () => {
		mocks.homeDir = await mkdtemp(join(tmpdir(), "inno-main-test-"));
		vi.resetModules(); mocks.windows.length = 0; mocks.views.length = 0;
		mocks.systemDark = true; mocks.cursor = { x: 100, y: 100 }; nativeTheme.removeAllListeners();
		mocks.openPath.mockReset().mockResolvedValue("");
		mocks.listApps.mockReset().mockResolvedValue([{ id: "/Applications/Word.app", name: "Word", isDefault: true }]);
		mocks.openWith.mockReset().mockResolvedValue(undefined);
		mocks.reveal.mockReset();
		mocks.fileIcon.mockReset().mockRejectedValue(new Error("No file icon"));
		mocks.createThumbnail.mockReset();
		mocks.nativeUpdater.on.mockReset();
		mocks.appHandlers.clear(); mocks.handlers.clear(); mocks.listeners.clear();
		await import("./main.js");
		mocks.appHandlers.get("activate")!();
	});
	const trustedEvent = (win: any) => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame });
	const openSearch = () => {
		mocks.handlers.get("inno-open-search-window")!(trustedEvent(mocks.windows[0]), "dark");
		return mocks.windows[1];
	};

	it("never rewrites config.json if the server cannot persist a close preference", async () => {
		const configDir = join(mocks.homeDir, ".inno-agent", "config");
		await mkdir(configDir, { recursive: true });
		const file = join(configDir, "config.json");
		const original = JSON.stringify({ ui: { closeBehavior: "ask" }, providers: { example: {} } });
		await writeFile(file, original);
		const request = vi.fn().mockRejectedValue(new Error("timeout"));
		vi.stubGlobal("fetch", request);
		const win = mocks.windows[0];
		await mocks.handlers.get("inno-close-response")!(trustedEvent(win), { action: "hide", remember: true });
		expect(request).toHaveBeenCalledOnce();
		expect(readFileSync(file, "utf8")).toBe(original);
		expect(win.hide).toHaveBeenCalledOnce();
	});

	it.each(["normal", "update"])("keeps the backend available when a %s quit is blocked by unsaved work", async (kind) => {
		const win = mocks.windows[0];
		const dir = join(mocks.homeDir, ".inno-agent", "config");
		await mkdir(dir, { recursive: true });
		await writeFile(join(dir, "config.json"), JSON.stringify({ ui: { closeBehavior: "hide" } }));
		const before = { preventDefault: vi.fn() };
		if (kind === "normal") mocks.appHandlers.get("before-quit")!(before);
		else mocks.nativeUpdater.on.mock.calls.find(([name]) => name === "before-quit-for-update")![1]();
		expect(win.contentView.children).toHaveLength(1);
		win.emit("close", before);
		expect(before.preventDefault).not.toHaveBeenCalled();
		const veto = { preventDefault: vi.fn() };
		win.webContents.emit("will-prevent-unload", veto);
		expect(veto.preventDefault).not.toHaveBeenCalled();
		win.emit("close", before);
		expect(before.preventDefault).toHaveBeenCalledOnce();
		expect(win.hide).toHaveBeenCalledOnce();
	});

	it("does not start teardown until every renderer accepts shutdown", () => {
		const win = mocks.windows[0];
		const event = { preventDefault: vi.fn() };
		mocks.appHandlers.get("before-quit")!(event);
		expect(win.contentView.children).toHaveLength(1);
		mocks.appHandlers.get("will-quit")!(event);
		expect(win.contentView.children).toHaveLength(0);
		win.emit("closed");
		mocks.appHandlers.get("activate")!();
		expect(mocks.windows).toHaveLength(1);
	});

	it("blocks untrusted frames, executable paths, and foreign navigations", async () => {
		const main = mocks.windows[0];
		const mainFrame = { url: "http://localhost:3000/" };
		main.webContents.mainFrame = mainFrame;

		const openPath = mocks.handlers.get("inno-open-path")!;
		// Rejects executable extensions, relative paths, subframes, and foreign origins.
		expect(await openPath({ sender: main.webContents, senderFrame: mainFrame }, "/Applications/Calculator.app")).toBe("Blocked path");
		expect(await openPath({ sender: main.webContents, senderFrame: mainFrame }, "/tmp/run.command")).toBe("Blocked path");
		expect(await openPath({ sender: main.webContents, senderFrame: mainFrame }, "relative/report.pdf")).toBe("Blocked path");
		expect(await openPath({ sender: main.webContents, senderFrame: { url: "http://localhost:3000/" } }, "/tmp/report.pdf")).toBe("Blocked path");
		expect(await openPath({ sender: main.webContents, senderFrame: mainFrame }, "/tmp/report.pdf")).toBe("");
		expect(mocks.openPath).toHaveBeenCalledExactlyOnceWith("/tmp/report.pdf");

		// Unified isTrustedMainFrame guard also blocks subframes on theme and window expansion IPCs.
		const subframe = { url: "http://localhost:3000/iframe" };
		expect(await mocks.handlers.get("inno-set-theme-preference")!({ sender: main.webContents, senderFrame: subframe }, "dark")).toBeNull();
		expect(await mocks.handlers.get("inno-expand-window-width")!({ sender: main.webContents, senderFrame: subframe }, { side: "right", additionalWidth: 100 })).toBe(false);
		expect(await mocks.handlers.get("inno-window-width-capacity")!({ sender: main.webContents, senderFrame: subframe }, "right")).toBe(0);

		// Foreign navigations are prevented while local origin navigations pass.
		const foreignNav = { preventDefault: vi.fn() };
		main.webContents.emit("will-navigate", foreignNav, "https://evil.example/phish");
		expect(foreignNav.preventDefault).toHaveBeenCalledOnce();
		const localNav = { preventDefault: vi.fn() };
		main.webContents.emit("will-navigate", localNav, "http://localhost:3000/chat");
		expect(localNav.preventDefault).not.toHaveBeenCalled();
	});

	it("destroys loadingView when mainWindow fails to load or crashes", () => {
		const main = mocks.windows[0];
		expect(mocks.views.length).toBeGreaterThan(0);
		expect(main.contentView.children).toHaveLength(1);
		main.webContents.emit("did-fail-load");
		expect(main.contentView.children).toHaveLength(0);
	});

	it("opens the original file resolved in its owner workspace", async () => {
		const fetchFile = vi.fn(async () => ({ ok: true, json: async () => ({ absolutePath: "/workspace/owner/report.docx" }) }));
		vi.stubGlobal("fetch", fetchFile);
		const opened = await mocks.handlers.get("inno-open-workspace-file")!(trustedEvent(mocks.windows[0]), { path: "报告.docx", workspaceId: "owner" });
		expect(opened).toBe(true);
		const url = new URL(fetchFile.mock.calls[0][0] as string);
		expect(url.pathname).toBe("/api/workspace/file-location");
		expect(url.searchParams.get("workspaceId")).toBe("owner");
		expect(url.searchParams.get("path")).toBe("报告.docx");
		expect(mocks.openPath).toHaveBeenCalledExactlyOnceWith("/workspace/owner/report.docx");
	});
	it("rejects untrusted senders, invalid inputs, missing files and OS failures", async () => {
		const fetchFile = vi.fn(); vi.stubGlobal("fetch", fetchFile);
		const open = mocks.handlers.get("inno-open-workspace-file")!;
		const trusted = trustedEvent(mocks.windows[0]);
		expect(await open({ sender: {} }, { path: "a.txt" })).toBe(false);
		expect(await open({ sender: mocks.windows[0].webContents }, { path: "a.txt" })).toBe(false);
		for (const request of [null, {}, { path: "" }, { path: "a", workspaceId: 1 }]) expect(await open(trusted, request)).toBe(false);
		expect(fetchFile).not.toHaveBeenCalled();
		fetchFile.mockResolvedValueOnce({ ok: false });
		expect(await open(trusted, { path: "missing.txt" })).toBe(false);
		fetchFile.mockResolvedValueOnce({ ok: true, json: async () => ({ absolutePath: "relative.txt" }) });
		expect(await open(trusted, { path: "a.txt" })).toBe(false);
		fetchFile.mockResolvedValueOnce({ ok: true, json: async () => ({ absolutePath: "/workspace/evil.command" }) });
		expect(await open(trusted, { path: "evil.command" })).toBe(false);
		fetchFile.mockResolvedValueOnce({ ok: true, json: async () => ({ absolutePath: "/workspace/script.app/." }) });
		expect(await open(trusted, { path: "script.app" })).toBe(false);
		expect(mocks.openPath).not.toHaveBeenCalled();
		fetchFile.mockResolvedValue({ ok: true, json: async () => ({ absolutePath: "/workspace/a.txt" }) });
		mocks.openPath.mockResolvedValue("No application");
		expect(await open(trusted, { path: "a.txt" })).toBe(false);
		fetchFile.mockRejectedValue(new Error("offline"));
		expect(await open(trusted, { path: "a.txt" })).toBe(false);
	});

	it("lists applicable apps, opens a selected registered app, and reveals the original", async () => {
		vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ absolutePath: "/workspace/report.docx" }) })));
		const event = trustedEvent(mocks.windows[0]);
		const request = { path: "report.docx", workspaceId: "owner" };
		const result: any = await mocks.handlers.get("inno-workspace-file-applications")!(event, request);
		expect(result.applications).toEqual([{ id: "/Applications/Word.app", name: "Word", isDefault: true }]);
		expect(await mocks.handlers.get("inno-open-workspace-file")!(event, { ...request, applicationId: "/Applications/Word.app" })).toBe(true);
		expect(mocks.openWith).toHaveBeenCalledExactlyOnceWith("/workspace/report.docx", "/Applications/Word.app");
		expect(await mocks.handlers.get("inno-open-workspace-file")!(event, { ...request, applicationId: "/unregistered/Evil.app" })).toBe(false);
		expect(mocks.openWith).toHaveBeenCalledOnce();
		expect(await mocks.handlers.get("inno-reveal-workspace-file")!(event, request)).toBe(true);
		expect(mocks.reveal).toHaveBeenCalledExactlyOnceWith("/workspace/report.docx");
	});
	it("keeps native bundle icons instead of replacing them with a generic file icon", async () => {
		vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ absolutePath: "/workspace/report.docx" }) })));
		const icon = "data:image/png;base64,iVBORw0KGgo=";
		mocks.listApps.mockResolvedValue([{ id: "/Applications/Word.app", name: "Word", isDefault: true, icon }]);
		mocks.fileIcon.mockResolvedValue({ toDataURL: () => "generic-file-icon" });
		const result: any = await mocks.handlers.get("inno-workspace-file-applications")!(trustedEvent(mocks.windows[0]), { path: "report.docx" });
		expect(result.applications[0].icon).toBe(icon);
		expect(mocks.fileIcon).not.toHaveBeenCalled();
	});
	it("keeps default opening when enumeration fails and rejects foreign list/reveal requests", async () => {
		vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ absolutePath: "/workspace/report.docx" }) })));
		mocks.listApps.mockRejectedValue(new Error("native list unavailable"));
		const request = { path: "report.docx" }; const event = trustedEvent(mocks.windows[0]);
		expect(await mocks.handlers.get("inno-workspace-file-applications")!({ sender: {} }, request)).toBeNull();
		expect(await mocks.handlers.get("inno-reveal-workspace-file")!({ sender: {} }, request)).toBe(false);
		const result: any = await mocks.handlers.get("inno-workspace-file-applications")!(event, request);
		expect(result).toMatchObject({ unavailable: true, applications: [{ id: "system-default", isDefault: true }] });
		expect(await mocks.handlers.get("inno-open-workspace-file")!(event, request)).toBe(true);
	});

	it("returns cached native thumbnails, invalidates on file change, and guards invalid requests", async () => {
		const dir = await mkdtemp(join(tmpdir(), "inno-thumb-test-"));
		const filePath = join(dir, "sheet.xlsx");
		await writeFile(filePath, "v1");
		const origDescriptor = Object.getOwnPropertyDescriptor(process, "platform");
		try {
			Object.defineProperty(process, "platform", { value: "darwin", configurable: true });
			vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ absolutePath: filePath }) })));
			const fakePng = Buffer.from("png-bytes");
			mocks.createThumbnail.mockResolvedValue({
				isEmpty: () => false,
				getSize: () => ({ width: 320, height: 180 }),
				toPNG: () => fakePng,
			});
			const handler = mocks.handlers.get("inno-workspace-file-thumbnail")!;
			const event = trustedEvent(mocks.windows[0]);

			expect(await handler({ sender: {} }, { path: "sheet.xlsx" })).toBeNull();
			expect(await handler(event, { path: "" })).toBeNull();

			const first = await handler(event, { path: "sheet.xlsx", workspaceId: "owner", size: { width: 5000, height: 10 } });
			expect(first).toBe(`data:image/png;base64,${fakePng.toString("base64")}`);
			expect(mocks.createThumbnail).toHaveBeenCalledExactlyOnceWith(filePath, { width: 1024, height: 64 });

			const second = await handler(event, { path: "sheet.xlsx", workspaceId: "owner", size: { width: 5000, height: 10 } });
			expect(second).toBe(first);
			expect(mocks.createThumbnail).toHaveBeenCalledTimes(1);

			await writeFile(filePath, "v2-updated");
			await handler(event, { path: "sheet.xlsx", workspaceId: "owner", size: { width: 5000, height: 10 } });
			expect(mocks.createThumbnail).toHaveBeenCalledTimes(2);

			Object.defineProperty(process, "platform", { value: "linux", configurable: true });
			expect(await handler(event, { path: "sheet.xlsx", workspaceId: "owner" })).toBeNull();
			expect(mocks.createThumbnail).toHaveBeenCalledTimes(2);
		} finally {
			if (origDescriptor) Object.defineProperty(process, "platform", origDescriptor);
			await rm(dir, { recursive: true, force: true });
		}
	});

	it("resizes from the real screen cursor, uses the final release point, and stops afterwards", () => {
		const main = mocks.windows[0]; const event = trustedEvent(main);
		const resize = mocks.listeners.get("inno-resize-window")!;
		resize(event, { action: "start", edge: "nw" });
		mocks.cursor = { x: 120, y: 130 };
		resize(event, { action: "update", x: 99999, y: 99999 });
		expect(main.setBounds).toHaveBeenLastCalledWith({ x: 120, y: 110, width: 1180, height: 770 }, false);
		mocks.cursor = { x: 130, y: 140 };
		resize(event, { action: "end" });
		expect(main.setBounds).toHaveBeenLastCalledWith({ x: 130, y: 120, width: 1170, height: 760 }, false);
		resize(event, { action: "update" });
		expect(main.setBounds).toHaveBeenCalledTimes(2);
	});

	it.each(["blur", "maximize", "enter-full-screen", "render-process-gone", "did-start-loading"])("drops the current resize after %s", (eventName) => {
		const main = mocks.windows[0]; const event = trustedEvent(main);
		const resize = mocks.listeners.get("inno-resize-window")!;
		resize(event, { action: "start", edge: "e" });
		if (eventName === "render-process-gone" || eventName === "did-start-loading") main.webContents.emit(eventName);
		else main.emit(eventName);
		resize(event, { action: "update" });
		expect(main.setBounds).not.toHaveBeenCalled();
	});

	it("rejects foreign/invalid gestures and leaves maximized or fullscreen windows alone", () => {
		const main = mocks.windows[0]; const event = trustedEvent(main);
		const resize = mocks.listeners.get("inno-resize-window")!;
		resize({ sender: {} }, { action: "start", edge: "e" });
		resize(event, { action: "update" });
		for (const request of [null, {}, { action: "bogus" }, { action: "start", edge: "bogus" }]) resize(event, request);
		for (const flag of ["isFullScreen", "isMaximized"]) {
			main[flag].mockReturnValue(true);
			resize(event, { action: "start", edge: "e" });
			main[flag].mockReturnValue(false);
			resize(event, { action: "update" });
		}
		resize(event, { action: "start", edge: "e" });
		resize(event, { action: "cancel" });
		resize(event, { action: "update" });
		expect(main.setBounds).not.toHaveBeenCalled();
	});

	it("matches light content with a light native frame even when the OS is dark", () => {
		const main = mocks.windows[0];
		expect(nativeTheme.themeSource).toBe("light");
		expect(main.options.backgroundColor).toBe("#fafbfd");
		expect(main.options.vibrancy).toBeUndefined();
		const setTheme = mocks.handlers.get("inno-set-theme-preference")!;
		expect(setTheme(trustedEvent(main), "dark")).toBe("dark");
		expect(nativeTheme.themeSource).toBe("dark");
		expect(main.setBackgroundColor).toHaveBeenLastCalledWith("#222222");
		expect(setTheme(trustedEvent(main), "light")).toBe("light");
		expect(nativeTheme.themeSource).toBe("light");
		expect(main.setBackgroundColor).toHaveBeenLastCalledWith("#fafbfd");
	});

	it("uses native animation for both rightward and leftward window expansion", () => {
		const main = mocks.windows[0];
		const expand = mocks.handlers.get("inno-expand-window-width")!;
		main.bounds = { x: 100, y: 100, width: 612, height: 800 };
		expect(expand(trustedEvent(main), { side: "right", additionalWidth: 200 })).toBe(true);
		expect(main.setBounds).toHaveBeenLastCalledWith({ x: 100, y: 100, width: 812, height: 800 }, true);

		main.setBounds.mockClear();
		main.bounds = { x: 500, y: 100, width: 612, height: 800 };
		expect(expand(trustedEvent(main), { side: "left", additionalWidth: 246 })).toBe(true);
		expect(main.setBounds).toHaveBeenLastCalledWith({ x: 254, y: 100, width: 858, height: 800 }, true);
	});

	it("reports the native fullscreen state to the trusted main frame only", () => {
		const main = mocks.windows[0];
		const isFullScreen = mocks.handlers.get("inno-is-full-screen")!;
		expect(isFullScreen(trustedEvent(main))).toBe(false);
		main.isFullScreen.mockReturnValue(true);
		expect(isFullScreen(trustedEvent(main))).toBe(true);
		expect(isFullScreen(trustedEvent(openSearch()))).toBe(false);
		expect(isFullScreen({ sender: {} })).toBe(false);
		main.destroyed = true;
		expect(isFullScreen(trustedEvent(main))).toBe(false);
	});

	it("follows OS appearance updates for native surfaces and rejects foreign theme changes", () => {
		const main = mocks.windows[0]; const search = openSearch();
		const setTheme = mocks.handlers.get("inno-set-theme-preference")!;
		expect(setTheme(trustedEvent(main), "system")).toBe("dark");
		expect(nativeTheme.themeSource).toBe("system");
		mocks.systemDark = false;
		nativeTheme.emit("updated");
		expect(main.setBackgroundColor).toHaveBeenLastCalledWith("#fafbfd");
		expect(search.setBackgroundColor).toHaveBeenLastCalledWith("#f5f7fa");
		expect(setTheme(trustedEvent(search), "dark")).toBeNull();
		expect(setTheme({ sender: {} }, "dark")).toBeNull();
		expect(setTheme(trustedEvent(main), "invalid")).toBeNull();
		expect(nativeTheme.themeSource).toBe("system");
	});

	it("allows the native main window to shrink with the compact chat layout", () => {
		expect(mocks.windows[0].options).toMatchObject({ minWidth: 480, minHeight: 600 });
	});

	it("restores saved main window bounds and maximize state while keeping search window fixed", async () => {
		const configDir = join(mocks.homeDir, ".inno-agent", "config");
		await mkdir(configDir, { recursive: true });
		await writeFile(join(configDir, "window-state.json"), JSON.stringify({ x: 240, y: 120, width: 1380, height: 860, isMaximized: true }));
		vi.resetModules();
		mocks.windows.length = 0;
		mocks.views.length = 0;
		mocks.appHandlers.clear();
		mocks.handlers.clear();
		mocks.listeners.clear();
		await import("./main.js");
		mocks.appHandlers.get("activate")!();
		const main = mocks.windows[0];
		expect(main.options).toMatchObject({ x: 240, y: 120, width: 1380, height: 860 });
		expect(main.maximize).toHaveBeenCalledOnce();
		const search = openSearch();
		expect(search.options).toMatchObject({ width: 800, height: 640, center: true });
	});

	it("opens a single main window with a transparent loading WebContentsView overlay until animation and renderer finish", () => {
		vi.useFakeTimers();
		expect(mocks.windows).toHaveLength(1);
		expect(mocks.views).toHaveLength(1);
		const main = mocks.windows[0];
		const loadingView = mocks.views[0];
		expect(main.options).toMatchObject({ width: 1200, height: 800 });
		expect(main.contentView.addChildView).toHaveBeenCalledExactlyOnceWith(loadingView);
		expect(loadingView.setBackgroundColor).toHaveBeenCalledExactlyOnceWith("#00000000");
		expect(loadingView.setBounds).toHaveBeenLastCalledWith({ x: 0, y: 0, width: 1200, height: 800 });
		const [filePath, options] = loadingView.webContents.loadFile.mock.calls[0];
		expect(filePath).toMatch(/loading\.html$/);
		expect(options).toEqual({ query: { theme: "light", waitPlay: "1" } });

		const notifyReady = mocks.listeners.get("inno-startup-ready")!;
		// 忽略非主窗口的通知
		notifyReady({ sender: {} });
		// 即使主应用在 loadingView did-finish-load 前就 ready，也不得提前移除动画
		notifyReady(trustedEvent(main));
		expect(loadingView.webContents.executeJavaScript).not.toHaveBeenCalled();

		loadingView.webContents.emit("did-finish-load");
		expect(loadingView.webContents.executeJavaScript).toHaveBeenCalledExactlyOnceWith("window.__innoPlayStartup?.()");
		vi.advanceTimersByTime(100);
		expect(loadingView.webContents.executeJavaScript).toHaveBeenCalledTimes(1);

		vi.advanceTimersByTime(100);
		expect(loadingView.webContents.executeJavaScript).toHaveBeenLastCalledWith("window.__innoStartExit?.()");
		expect(main.contentView.removeChildView).not.toHaveBeenCalled();

		vi.advanceTimersByTime(180);
		expect(main.contentView.removeChildView).toHaveBeenCalledExactlyOnceWith(loadingView);
		expect(loadingView.webContents.close).toHaveBeenCalledOnce();
	});

	it("accepts requests only from the main window and reuses the isolated search window", () => {
		expect(mocks.handlers.get("inno-open-search-window")!({ sender: {} })).toBe(false);
		const search = openSearch();
		expect(search.options.webPreferences).toMatchObject({ contextIsolation: true, nodeIntegration: false });
		expect(new URL(search.loadURL.mock.calls[0][0]).searchParams.get("window")).toBe("search");
		openSearch();
		expect(mocks.windows).toHaveLength(2);
		expect(search.focus).toHaveBeenCalledTimes(2);
	});

	it("rejects foreign senders and malformed results before delivering a valid selection", () => {
		const search = openSearch(); const main = mocks.windows[0];
		const select = mocks.listeners.get("inno-search-open-result")!;
		select(trustedEvent(main), result);
		select(trustedEvent(search), { ...result, workspaceId: undefined });
		expect(main.webContents.send).not.toHaveBeenCalled();
		select(trustedEvent(search), result);
		expect(main.webContents.send).toHaveBeenCalledExactlyOnceWith("inno-search-navigate", result);
		expect(search.close).toHaveBeenCalledOnce();
	});

	it("delivers a selection once after the main renderer finishes loading", () => {
		const search = openSearch(); const main = mocks.windows[0];
		main.loading = true;
		mocks.listeners.get("inno-search-open-result")!(trustedEvent(search), result);
		expect(main.webContents.send).not.toHaveBeenCalled();
		main.loading = false;
		main.webContents.emit("did-finish-load");
		main.webContents.emit("did-finish-load");
		expect(main.webContents.send).toHaveBeenCalledExactlyOnceWith("inno-search-navigate", result);
	});

	it("handles Ctrl/Cmd K while leaving modified shortcuts alone", async () => {
		const event = { preventDefault: vi.fn() };
		const contents = mocks.windows[0].webContents;
		contents.emit("before-input-event", event, { type: "keyDown", key: "k", control: true, shift: true });
		expect(event.preventDefault).not.toHaveBeenCalled();
		contents.emit("before-input-event", event, { type: "keyDown", key: "K", meta: true });
		await Promise.resolve();
		expect(event.preventDefault).toHaveBeenCalledOnce();
		expect(mocks.windows).toHaveLength(2);
	});
});

describe("desktop preload bridge", () => {
	function bridge() {
		const ipc = Object.assign(new EventEmitter(), { send: vi.fn(), invoke: vi.fn() });
		let api: any;
		runInNewContext(readFileSync(new URL("./preload.cjs", import.meta.url), "utf-8"), {
			require: () => ({ ipcRenderer: ipc, webUtils: {}, contextBridge: { exposeInMainWorld: (_name: string, value: unknown) => { api = value; } } }),
		});
		return { ipc, api };
	}
	it("validates the edge resize protocol before sending native commands", () => {
		const { ipc, api } = bridge();
		api.resizeWindow("bogus"); api.resizeWindow("start", "bogus");
		expect(ipc.send).not.toHaveBeenCalled();
		for (const edge of ["n", "s", "e", "w", "ne", "nw", "se", "sw"]) {
			api.resizeWindow("start", edge);
			expect(ipc.send).toHaveBeenLastCalledWith("inno-resize-window", { action: "start", edge });
		}
		api.resizeWindow("end");
		expect(ipc.send).toHaveBeenLastCalledWith("inno-resize-window", { action: "end", edge: undefined });
	});
	it("forwards only the three supported theme preferences", async () => {
		const { ipc, api } = bridge(); ipc.invoke.mockResolvedValue("dark");
		expect(await api.setThemePreference("invalid")).toBeNull();
		expect(ipc.invoke).not.toHaveBeenCalled();
		for (const preference of ["light", "dark", "system"]) {
			expect(await api.setThemePreference(preference)).toBe("dark");
			expect(ipc.invoke).toHaveBeenLastCalledWith("inno-set-theme-preference", preference);
		}
	});
	it("validates search payloads in both directions and releases navigation subscriptions", () => {
		const { ipc, api } = bridge(); const navigate = vi.fn();
		const unsubscribe = api.onSearchNavigation(navigate);
		ipc.emit("inno-search-navigate", {}, { category: "file" });
		api.openSearchResult({ ...result, category: "unknown" });
		expect(navigate).not.toHaveBeenCalled(); expect(ipc.send).not.toHaveBeenCalled();
		ipc.emit("inno-search-navigate", {}, result);
		api.openSearchResult(result);
		expect(navigate).toHaveBeenCalledExactlyOnceWith(result);
		expect(ipc.send).toHaveBeenCalledExactlyOnceWith("inno-search-open-result", result);
		unsubscribe(); expect(ipc.listenerCount("inno-search-navigate")).toBe(0);
	});
	it("validates workspace-file requests before forwarding to the main process", async () => {
		const { ipc, api } = bridge(); ipc.invoke.mockResolvedValue(true);
		expect(await api.openWorkspaceFile("", "owner")).toBe(false);
		expect(await api.openWorkspaceFile("a.docx", 42)).toBe(false);
		expect(ipc.invoke).not.toHaveBeenCalled();
		expect(await api.openWorkspaceFile("a.docx", "owner")).toBe(true);
		expect(ipc.invoke).toHaveBeenCalledExactlyOnceWith("inno-open-workspace-file", { path: "a.docx", workspaceId: "owner", applicationId: undefined });
	});
	it("filters fullscreen notifications and removes the listener on cleanup", () => {
		const { ipc, api } = bridge(); const update = vi.fn();
		const unsubscribe = api.onFullScreenChange(update);
		ipc.emit("inno-full-screen-change", {}, "yes");
		ipc.emit("inno-full-screen-change", {}, true);
		expect(update).toHaveBeenCalledExactlyOnceWith(true);
		unsubscribe(); expect(ipc.listenerCount("inno-full-screen-change")).toBe(0);
	});
	it("forwards startup readiness notifications to the main process", () => {
		const { ipc, api } = bridge();
		api.notifyStartupReady();
		expect(ipc.send).toHaveBeenCalledExactlyOnceWith("inno-startup-ready");
	});
	it("acknowledges close requests and invokes close responses", async () => {
		const { ipc, api } = bridge();
		const onClose = vi.fn();
		ipc.invoke.mockResolvedValue(undefined);
		const unsub = api.onCloseRequest(onClose);
		ipc.emit("inno-close-request");
		expect(ipc.send).toHaveBeenCalledWith("inno-close-request-ack");
		expect(onClose).toHaveBeenCalledOnce();
		await api.respondCloseRequest("hide", true);
		expect(ipc.invoke).toHaveBeenCalledExactlyOnceWith("inno-close-response", { action: "hide", remember: true });
		unsub();
	});
});
