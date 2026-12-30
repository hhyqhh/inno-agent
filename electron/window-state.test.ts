import { EventEmitter } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	createWindowStateController,
	DEFAULT_WINDOW_SIZE,
	readRememberWindowBoundsFromConfig,
	resolveInitialWindowState,
	sanitizeWindowState,
} from "./window-state.js";

class FakeWindow extends EventEmitter {
	bounds = { x: 100, y: 80, width: 1200, height: 800 };
	normalBounds = { x: 100, y: 80, width: 1200, height: 800 };
	visible = true;
	destroyed = false;
	minimized = false;
	maximized = false;
	fullScreen = false;
	maximize = vi.fn(() => {
		this.maximized = true;
		this.bounds = { x: 0, y: 24, width: 1920, height: 1056 };
		this.emit("maximize");
	});
	getBounds = () => ({ ...this.bounds });
	getNormalBounds = () => ({ ...this.normalBounds });
	isVisible = () => this.visible;
	isDestroyed = () => this.destroyed;
	isMinimized = () => this.minimized;
	isMaximized = () => this.maximized;
	isFullScreen = () => this.fullScreen;
}

describe("window-state helpers", () => {
	let dir = "";

	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "inno-window-state-"));
	});

	afterEach(async () => {
		vi.useRealTimers();
		await rm(dir, { recursive: true, force: true });
	});

	it("defaults rememberWindowBounds to true and only disables when explicitly false", async () => {
		const configPath = join(dir, "config.json");
		expect(readRememberWindowBoundsFromConfig(configPath)).toBe(true);
		await writeFile(configPath, JSON.stringify({ ui: {} }));
		expect(readRememberWindowBoundsFromConfig(configPath)).toBe(true);
		await writeFile(configPath, JSON.stringify({ ui: { rememberWindowBounds: false } }));
		expect(readRememberWindowBoundsFromConfig(configPath)).toBe(false);
		await writeFile(configPath, "{broken");
		expect(readRememberWindowBoundsFromConfig(configPath)).toBe(true);
	});

	it("sanitizes invalid dimensions and preserves valid coordinates and maximize state", () => {
		expect(sanitizeWindowState(null)).toEqual({ ...DEFAULT_WINDOW_SIZE, isMaximized: false });
		expect(sanitizeWindowState({ x: 10.4, y: 20.6, width: 100, height: 200, isMaximized: true })).toEqual({
			x: 10,
			y: 21,
			width: 1200,
			height: 800,
			isMaximized: true,
		});
		expect(sanitizeWindowState({ x: "bad", y: 20, width: 1440, height: 900, isMaximized: "yes" })).toEqual({
			width: 1440,
			height: 900,
			isMaximized: false,
		});
	});

	it("clamps visible bounds inside matched display and drops position when offscreen", () => {
		const displays = [
			{ workArea: { x: 0, y: 25, width: 1440, height: 875 } },
			{ workArea: { x: 1440, y: 0, width: 1920, height: 1080 } },
		];
		expect(resolveInitialWindowState({ x: 1500, y: 100, width: 1280, height: 820, isMaximized: false }, displays)).toEqual({
			x: 1500,
			y: 100,
			width: 1280,
			height: 820,
			isMaximized: false,
		});
		// Chooses the monitor with the largest overlap (display 2) and keeps it inside that workArea.
		expect(resolveInitialWindowState({ x: 1300, y: 10, width: 1600, height: 1000, isMaximized: false }, displays)).toEqual({
			x: 1440,
			y: 10,
			width: 1600,
			height: 1000,
			isMaximized: false,
		});
		// Clamps oversized bounds to the matched display workArea.
		expect(resolveInitialWindowState({ x: -20, y: 10, width: 1600, height: 1000, isMaximized: false }, displays)).toEqual({
			x: 0,
			y: 25,
			width: 1440,
			height: 875,
			isMaximized: false,
		});
		expect(resolveInitialWindowState({ x: 5000, y: 3000, width: 1100, height: 700, isMaximized: true }, displays)).toEqual({
			width: 1100,
			height: 700,
			isMaximized: true,
		});
	});

	it("debounces moves/resizes, preserves normal bounds when maximized, ignores fullscreen, and flushes on close", async () => {
		vi.useFakeTimers();
		const configPath = join(dir, "config.json");
		const statePath = join(dir, "window-state.json");
		const screen = { getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }] };
		const controller = createWindowStateController({ configPath, statePath, screen, debounceMs: 200 });

		expect(controller.getInitialWindowOptions()).toEqual({ width: 1200, height: 800 });
		const win = new FakeWindow();
		controller.attach(win);

		win.bounds = { x: 220, y: 140, width: 1360, height: 860 };
		win.emit("move");
		win.emit("resize");
		await vi.advanceTimersByTimeAsync(199);
		await expect(readFile(statePath, "utf-8")).rejects.toThrow();

		await vi.advanceTimersByTimeAsync(1);
		expect(JSON.parse(await readFile(statePath, "utf-8"))).toEqual({
			x: 220,
			y: 140,
			width: 1360,
			height: 860,
			isMaximized: false,
		});

		// Fullscreen does not overwrite normal bounds or set isMaximized.
		win.fullScreen = true;
		win.bounds = { x: 0, y: 0, width: 1920, height: 1080 };
		win.emit("resize");
		controller.flush();
		expect(JSON.parse(await readFile(statePath, "utf-8"))).toEqual({
			x: 220,
			y: 140,
			width: 1360,
			height: 860,
			isMaximized: false,
		});

		// Maximize updates isMaximized while keeping the normal geometry intact.
		win.fullScreen = false;
		win.normalBounds = { x: 220, y: 140, width: 1360, height: 860 };
		win.maximize();
		win.emit("close");
		expect(JSON.parse(await readFile(statePath, "utf-8"))).toEqual({
			x: 220,
			y: 140,
			width: 1360,
			height: 860,
			isMaximized: true,
		});
	});

	it("defers maximize until hidden window is shown and honors disabled setting", async () => {
		const configPath = join(dir, "config.json");
		const statePath = join(dir, "window-state.json");
		const screen = { getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }] };
		await writeFile(statePath, JSON.stringify({ x: 180, y: 90, width: 1100, height: 720, isMaximized: true }));

		const controller = createWindowStateController({ configPath, statePath, screen });
		expect(controller.getInitialWindowOptions()).toEqual({ x: 180, y: 90, width: 1100, height: 720 });
		const hiddenWin = new FakeWindow();
		hiddenWin.visible = false;
		controller.attach(hiddenWin, { deferMaximize: true });
		expect(hiddenWin.maximize).not.toHaveBeenCalled();

		// Closing before reveal must not clobber persisted isMaximized: true.
		controller.flush();
		expect(JSON.parse(await readFile(statePath, "utf-8")).isMaximized).toBe(true);

		hiddenWin.visible = true;
		hiddenWin.emit("show");
		expect(hiddenWin.maximize).toHaveBeenCalledOnce();

		// Turning the setting off restores defaults and stops writing updates.
		await writeFile(configPath, JSON.stringify({ ui: { rememberWindowBounds: false } }));
		expect(controller.getInitialWindowOptions()).toEqual({ width: 1200, height: 800 });
		const disabledWin = new FakeWindow();
		controller.attach(disabledWin);
		disabledWin.bounds = { x: 50, y: 50, width: 900, height: 650 };
		disabledWin.emit("resize");
		controller.flush();
		expect(JSON.parse(await readFile(statePath, "utf-8"))).toEqual({
			x: 180,
			y: 90,
			width: 1100,
			height: 720,
			isMaximized: true,
		});
	});

	it("checks isEnabled only on persist/flush rather than on every resize tick", async () => {
		vi.useFakeTimers();
		const configPath = join(dir, "config.json");
		const statePath = join(dir, "window-state.json");
		const screen = { getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }] };
		const isEnabled = vi.fn(() => true);
		const controller = createWindowStateController({ configPath, statePath, screen, isEnabled, debounceMs: 200 });

		expect(controller.getInitialWindowOptions()).toEqual({ width: 1200, height: 800 });
		isEnabled.mockClear();

		const win = new FakeWindow();
		controller.attach(win);
		for (const width of [1210, 1220, 1230, 1240, 1250]) {
			win.bounds = { ...win.bounds, width };
			win.emit("resize");
		}
		expect(isEnabled).not.toHaveBeenCalled();

		await vi.advanceTimersByTimeAsync(200);
		expect(isEnabled).toHaveBeenCalledOnce();
		expect(JSON.parse(await readFile(statePath, "utf-8")).width).toBe(1250);
	});
});
