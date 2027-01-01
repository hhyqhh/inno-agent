// @vitest-environment jsdom
import { act, cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "../stores/app-store.js";
import { CHAT_ONLY_BP } from "../stores/app-layout.js";
import { useAppShellResize } from "./use-app-shell-resize.js";

const NARROW = CHAT_ONLY_BP - 300;
const WIDE = CHAT_ONLY_BP + 400;

function setViewportWidth(width: number) {
	Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
}

describe("useAppShellResize", () => {
	let frames: Array<FrameRequestCallback | null>;
	let setWorkbenchLayout: ReturnType<typeof vi.fn<(hasRail: boolean) => void>>;

	beforeEach(() => {
		frames = [];
		// Frame ids are 1-based slots; cancelling clears the slot like the browser does.
		vi.stubGlobal("requestAnimationFrame", vi.fn((callback: FrameRequestCallback) => {
			frames.push(callback);
			return frames.length;
		}));
		vi.stubGlobal("cancelAnimationFrame", vi.fn((id: number) => {
			frames[id - 1] = null;
		}));
		setWorkbenchLayout = vi.fn();
		setViewportWidth(NARROW);
		// Collapsed workspace keeps the imperative fit a no-op so only the rail update is observed.
		useAppStore.setState({
			page: "chat",
			workspaceMode: "collapsed",
			sidebarCollapsed: true,
			sidebarWidth: 240,
			workspaceWidth: 480,
			setSidebarCollapsed: vi.fn(),
			setWorkspaceMode: vi.fn(),
			setWorkspaceWidth: vi.fn(),
		});
	});

	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
		document.body.innerHTML = "";
	});

	const mount = () => {
		const view = renderHook(() => useAppShellResize({ page: "chat", isDesktopWindow: false, setWorkbenchLayout }));
		setWorkbenchLayout.mockClear();
		return view;
	};
	const resizeTo = (width: number) => {
		setViewportWidth(width);
		fireEvent(window, new Event("resize"));
	};
	const flushFrame = () => {
		const callback = frames.shift();
		if (callback) act(() => callback(0));
	};
	const pendingFrames = () => frames.filter(Boolean).length;

	it("refits synchronously while only lightweight layouts are mounted", () => {
		mount();
		resizeTo(WIDE);
		expect(setWorkbenchLayout).toHaveBeenCalledExactlyOnceWith(true);
		expect(pendingFrames()).toBe(0);
	});

	it("defers the refit by one frame while an office surface is active", () => {
		const pdf = document.createElement("div");
		pdf.className = "inno-pdf-scroll";
		document.body.append(pdf);
		const { unmount } = mount();
		resizeTo(WIDE);
		expect(setWorkbenchLayout).not.toHaveBeenCalled();

		// A burst coalesces into that single pending frame.
		resizeTo(WIDE + 40);
		expect(pendingFrames()).toBe(1);
		flushFrame();
		expect(setWorkbenchLayout).toHaveBeenCalledExactlyOnceWith(true);

		unmount();
		expect(window.cancelAnimationFrame).not.toHaveBeenCalled();
	});

	it("drops a pending refit and stops listening when the effect cleans up first", () => {
		document.body.innerHTML = '<div data-pptx-viewport></div>';
		const { unmount } = mount();
		resizeTo(WIDE);
		expect(pendingFrames()).toBe(1);
		unmount();
		expect(window.cancelAnimationFrame).toHaveBeenCalledWith(1);
		flushFrame();
		expect(setWorkbenchLayout).not.toHaveBeenCalled();
		resizeTo(WIDE + 80);
		expect(pendingFrames()).toBe(0);
	});

	it("treats an office surface inside an inert subtree as lightweight", () => {
		document.body.innerHTML = '<div inert><div class="inno-word-editor"></div></div>';
		mount();
		resizeTo(WIDE);
		expect(setWorkbenchLayout).toHaveBeenCalledExactlyOnceWith(true);
		expect(pendingFrames()).toBe(0);
	});
});
