import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLoadingOverlayController } from "./loading-overlay.js";

function createFakeWindow() {
	let visible = false;
	const win = Object.assign(new EventEmitter(), {
		isDestroyed: () => false,
		isVisible: () => visible,
		show: vi.fn(() => { visible = true; }),
		bounds: { width: 1200, height: 800 },
		getContentBounds() { return { x: 0, y: 0, width: this.bounds.width, height: this.bounds.height }; },
		contentView: {
			children: [] as any[],
			addChildView: vi.fn((view: any) => { win.contentView.children.push(view); }),
			removeChildView: vi.fn((view: any) => {
				win.contentView.children = win.contentView.children.filter((item) => item !== view);
			}),
		},
	});
	return win;
}

class FakeWebContentsView {
	webContents = Object.assign(new EventEmitter(), {
		loadFile: vi.fn(async () => {}),
		executeJavaScript: vi.fn(async () => undefined),
		close: vi.fn(),
	});
	setBackgroundColor = vi.fn();
	setBounds = vi.fn();
}

afterEach(() => {
	vi.useRealTimers();
});

describe("electron/loading-overlay", () => {
	it("shows deferred window on load, enforces min animation time, then exits cleanly", () => {
		vi.useFakeTimers();
		const win = createFakeWindow();
		const blockNav = vi.fn();
		const overlay = createLoadingOverlayController({
			WebContentsView: FakeWebContentsView as any,
			loadingHtmlPath: "/app/electron/loading.html",
			getMainWindow: () => win,
			getStartupTheme: () => "dark",
			isQuitting: () => false,
			blockUntrustedNavigation: blockNav,
		});

		expect(overlay.attach(win, { deferShow: true })).toBe(true);
		expect(overlay.hasView()).toBe(true);
		expect(blockNav).toHaveBeenCalledOnce();
		const view = win.contentView.children[0] as FakeWebContentsView;

		// Resize syncs bounds.
		win.bounds = { width: 900, height: 700 };
		win.emit("resize");
		expect(view.setBounds).toHaveBeenLastCalledWith({ x: 0, y: 0, width: 900, height: 700 });

		// App ready before loading.html finishes does not dismiss prematurely.
		overlay.markAppReady();
		expect(win.show).not.toHaveBeenCalled();

		view.webContents.emit("did-finish-load");
		expect(win.show).toHaveBeenCalledOnce();
		expect(view.webContents.executeJavaScript).toHaveBeenCalledWith("window.__innoPlayStartup?.()");

		vi.advanceTimersByTime(1399);
		expect(view.webContents.executeJavaScript).toHaveBeenCalledTimes(1);

		vi.advanceTimersByTime(1);
		expect(view.webContents.executeJavaScript).toHaveBeenLastCalledWith("window.__innoStartExit?.()");
		expect(overlay.hasView()).toBe(true);

		vi.advanceTimersByTime(340);
		expect(overlay.hasView()).toBe(false);
		expect(win.contentView.children).toHaveLength(0);
		expect(view.webContents.close).toHaveBeenCalledOnce();
	});

	it("dismisses via fallback timeout even when renderer never emits startup-ready", () => {
		vi.useFakeTimers();
		const win = createFakeWindow();
		const overlay = createLoadingOverlayController({
			WebContentsView: FakeWebContentsView as any,
			loadingHtmlPath: "/app/electron/loading.html",
			getMainWindow: () => win,
			getStartupTheme: () => "light",
			isQuitting: () => false,
			blockUntrustedNavigation: vi.fn(),
		});

		overlay.attach(win, { deferShow: true });
		overlay.scheduleFallback();

		// Show fallback triggers playback at 850ms even if loading.html stalls.
		vi.advanceTimersByTime(850);
		expect(win.show).toHaveBeenCalledOnce();

		// App-ready fallback fires at 4500ms, then exit finishes 340ms later.
		vi.advanceTimersByTime(4500 - 850 + 340);
		expect(overlay.hasView()).toBe(false);
	});
});
