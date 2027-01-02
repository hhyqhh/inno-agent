// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { observeConversationLayout } from "./conversation-layout.js";

describe("observeConversationLayout", () => {
	const originalResizeObserver = globalThis.ResizeObserver;
	const originalRequestAnimationFrame = globalThis.requestAnimationFrame;
	const originalDevicePixelRatio = window.devicePixelRatio;

	afterEach(() => {
		globalThis.ResizeObserver = originalResizeObserver;
		globalThis.requestAnimationFrame = originalRequestAnimationFrame;
		Object.defineProperty(window, "devicePixelRatio", { value: originalDevicePixelRatio, configurable: true });
		document.body.classList.remove("workspace-resizing");
		document.body.innerHTML = "";
	});

	function createMockResizeObserver() {
		const callbacks: ResizeObserverCallback[] = [];
		globalThis.ResizeObserver = class MockResizeObserver {
			constructor(cb: ResizeObserverCallback) {
				callbacks.push(cb);
			}
			observe() {}
			unobserve() {}
			disconnect() {}
		} as unknown as typeof ResizeObserver;
		return callbacks;
	}

	it("follows the bottom synchronously before paint when pinned and only content height changes", () => {
		const callbacks = createMockResizeObserver();

		const scroll = document.createElement("div");
		const content = document.createElement("div");
		scroll.appendChild(content);
		Object.defineProperty(scroll, "clientWidth", { value: 600, configurable: true });
		Object.defineProperty(scroll, "clientHeight", { value: 400, configurable: true });

		const followBottom = vi.fn();
		const stop = observeConversationLayout(scroll, content, () => true, followBottom);

		expect(callbacks).toHaveLength(1);
		callbacks[0]!([], {} as ResizeObserver);
		expect(followBottom).toHaveBeenCalledTimes(1);

		stop();
	});

	it("skips captureAnchor layout reads on scroll events while following the bottom", () => {
		createMockResizeObserver();

		const scroll = document.createElement("div");
		const content = document.createElement("div");
		scroll.appendChild(content);
		Object.defineProperty(scroll, "clientWidth", { value: 600, configurable: true });
		Object.defineProperty(scroll, "clientHeight", { value: 400, configurable: true });

		const scrollRectSpy = vi.spyOn(scroll, "getBoundingClientRect");
		const contentRectSpy = vi.spyOn(content, "getBoundingClientRect");
		const stop = observeConversationLayout(scroll, content, () => true, vi.fn());

		scroll.dispatchEvent(new Event("scroll"));
		expect(scrollRectSpy).not.toHaveBeenCalled();
		expect(contentRectSpy).not.toHaveBeenCalled();

		stop();
	});

	it("compensates an unpinned anchor synchronously on content-height-only changes and avoids subpixel drift accumulation", () => {
		const callbacks = createMockResizeObserver();
		const rafSpy = vi.fn(() => 1);
		globalThis.requestAnimationFrame = rafSpy;
		Object.defineProperty(window, "devicePixelRatio", { value: 2, configurable: true });

		const scroll = document.createElement("div");
		const content = document.createElement("div");
		const message = document.createElement("div");
		content.appendChild(message);
		scroll.appendChild(content);
		document.body.appendChild(scroll);
		Object.defineProperty(scroll, "clientWidth", { value: 600, configurable: true });
		Object.defineProperty(scroll, "clientHeight", { value: 400, configurable: true });

		let scrollTop = 100;
		Object.defineProperty(scroll, "scrollTop", {
			get: () => scrollTop,
			set: (value: number) => {
				// Simulate Blink DPR=2 half-pixel rounding without clamping.
				scrollTop = Math.round(value * 2) / 2;
			},
			configurable: true,
		});

		let messageLayoutTop = 200;
		vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 400));
		vi.spyOn(content, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 1200));
		vi.spyOn(message, "getBoundingClientRect").mockImplementation(
			() => new DOMRect(0, messageLayoutTop - scrollTop, 600, 200),
		);

		const stop = observeConversationLayout(scroll, content, () => false, vi.fn());
		// Initial anchor captured at top offset 100 (200 - 100).
		// Frame 1: +0.2px (<= 0.25 deadzone at DPR 2) -> skipped, anchor.top stays 100.
		messageLayoutTop = 200.2;
		callbacks[0]!([], {} as ResizeObserver);
		expect(rafSpy).not.toHaveBeenCalled();
		expect(scrollTop).toBe(100);

		// Frame 2: another +0.2px (total +0.4px > 0.25) -> compensated synchronously to 100.5.
		messageLayoutTop = 200.4;
		callbacks[0]!([], {} as ResizeObserver);
		expect(rafSpy).not.toHaveBeenCalled();
		expect(scrollTop).toBe(100.5);

		// Async scroll event from compensateAnchor's own write must NOT re-capture
		// the shifted anchor mid-expand.
		messageLayoutTop = 212;
		scroll.dispatchEvent(new Event("scroll"));
		callbacks[0]!([], {} as ResizeObserver);
		expect(scrollTop).toBe(112);

		// A user scroll to a different scrollTop DOES clear the guard and re-captures
		// (new anchor.top becomes 220 - 140 = 80, not the old 100).
		scrollTop = 140;
		messageLayoutTop = 220;
		scroll.dispatchEvent(new Event("scroll"));
		messageLayoutTop = 230;
		callbacks[0]!([], {} as ResizeObserver);
		expect(scrollTop).toBe(150);

		// During live layout resizing and width changes, still compensate
		// synchronously before paint so the chat never flashes a stale scrollTop.
		document.body.classList.add("workspace-resizing");
		Object.defineProperty(scroll, "clientWidth", { value: 520, configurable: true });
		messageLayoutTop = 278;
		callbacks[0]!([], {} as ResizeObserver);
		expect(rafSpy).not.toHaveBeenCalled();
		expect(scrollTop).toBe(198);

		stop();
	});

	it("follows the bottom synchronously before paint when viewport width changes", () => {
		const callbacks = createMockResizeObserver();
		const rafSpy = vi.fn(() => 1);
		globalThis.requestAnimationFrame = rafSpy;

		const scroll = document.createElement("div");
		const content = document.createElement("div");
		scroll.appendChild(content);
		Object.defineProperty(scroll, "clientWidth", { value: 900, configurable: true });
		Object.defineProperty(scroll, "clientHeight", { value: 500, configurable: true });

		const followBottom = vi.fn();
		const stop = observeConversationLayout(scroll, content, () => true, followBottom);

		// Simulate restoring from fullscreen or dragging sidebar/workspace splitter.
		document.body.classList.add("workspace-resizing");
		Object.defineProperty(scroll, "clientWidth", { value: 540, configurable: true });
		callbacks[0]!([], {} as ResizeObserver);
		expect(followBottom).toHaveBeenCalledTimes(1);
		expect(rafSpy).not.toHaveBeenCalled();

		stop();
	});

	it("does not undo a wheel gesture when streamed content grows during the anchor throttle", () => {
		vi.useFakeTimers();
		try {
			const callbacks = createMockResizeObserver();
			const scroll = document.createElement("div");
			const content = document.createElement("div");
			const row = document.createElement("div");
			document.body.append(scroll);
			scroll.append(content);
			content.append(row);
			let rowTop = 200;
			vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 400));
			const laneRead = vi.spyOn(content, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 3000));
			vi.spyOn(row, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, rowTop - scroll.scrollTop, 600, 800));
			const stop = observeConversationLayout(scroll, content, () => false, vi.fn());
			laneRead.mockClear();
			for (let frame = 1; frame <= 4; frame++) {
				scroll.scrollTop = frame * 50;
				scroll.dispatchEvent(new Event("scroll"));
				if (frame > 1) callbacks[0]!([], {} as ResizeObserver);
				expect(scroll.scrollTop).toBe(frame * 50);
				vi.advanceTimersByTime(16);
			}
			expect(laneRead).toHaveBeenCalledTimes(1);
			vi.advanceTimersByTime(30);
			expect(laneRead).toHaveBeenCalledTimes(2);
			rowTop += 40;
			callbacks[0]!([], {} as ResizeObserver);
			expect(scroll.scrollTop).toBe(240);
			stop();
		} finally {
			vi.useRealTimers();
		}
	});

	it("compensates late content above a gesture without counting its own corrections as wheel movement", () => {
		vi.useFakeTimers();
		try {
			const callbacks = createMockResizeObserver();
			const scroll = document.createElement("div");
			const content = document.createElement("div");
			const row = document.createElement("div");
			document.body.append(scroll);
			scroll.append(content);
			content.append(row);
			let rowTop = 200;
			vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 400));
			const laneRead = vi.spyOn(content, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 3000));
			vi.spyOn(row, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, rowTop - scroll.scrollTop, 600, 800));
			const stop = observeConversationLayout(scroll, content, () => false, vi.fn());
			laneRead.mockClear();
			const move = (top: number) => {
				scroll.scrollTop = top;
				scroll.dispatchEvent(new Event("scroll"));
			};
			move(50);
			move(100);
			rowTop += 160;
			callbacks[0]!([], {} as ResizeObserver);
			expect(scroll.scrollTop).toBe(260);
			expect(row.getBoundingClientRect().top).toBe(100);
			// A native scroll event can be coalesced with further user input.
			move(280);
			rowTop -= 30;
			callbacks[0]!([], {} as ResizeObserver);
			expect(scroll.scrollTop).toBe(250);
			expect(row.getBoundingClientRect().top).toBe(80);
			move(250);
			move(230);
			rowTop += 5;
			callbacks[0]!([], {} as ResizeObserver);
			expect(scroll.scrollTop).toBe(235);
			expect(row.getBoundingClientRect().top).toBe(100);
			expect(laneRead).toHaveBeenCalledTimes(1);
			stop();
		} finally {
			vi.useRealTimers();
		}
	});

	it("skips unpinned anchor compensation and capture while a disclosure animation is active", () => {
		const callbacks = createMockResizeObserver();
		const rafSpy = vi.fn((_cb: FrameRequestCallback) => 1);
		globalThis.requestAnimationFrame = rafSpy;

		const scroll = document.createElement("div");
		const content = document.createElement("div");
		const message = document.createElement("div");
		content.appendChild(message);
		scroll.appendChild(content);
		document.body.appendChild(scroll);
		Object.defineProperty(scroll, "clientWidth", { value: 600, configurable: true });
		Object.defineProperty(scroll, "clientHeight", { value: 400, configurable: true });

		let scrollTop = 0;
		Object.defineProperty(scroll, "scrollTop", {
			get: () => scrollTop,
			set: (value: number) => {
				scrollTop = value;
			},
			configurable: true,
		});

		let messageLayoutTop = 100;
		vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 400));
		vi.spyOn(content, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 800));
		vi.spyOn(message, "getBoundingClientRect").mockImplementation(
			() => new DOMRect(0, messageLayoutTop - scrollTop, 600, 200),
		);

		let following = true;
		const stop = observeConversationLayout(scroll, content, () => following, () => {
			// Simulate ceiling clamp releasing bottom-pinning on frame 1 while the
			// clicked disclosure keeps animating downward.
			following = false;
			scroll.dataset.disclosureAnimating = "true";
			scrollTop = 0;
		});

		callbacks[0]!([], {} as ResizeObserver);
		expect(following).toBe(false);
		expect(scrollTop).toBe(0);

		// Subsequent frames expand the trace above the 100px probe line: neither
		// scroll nor ResizeObserver may latch onto prose below or push scrollTop up.
		messageLayoutTop = 158;
		scroll.dispatchEvent(new Event("scroll"));
		callbacks[0]!([], {} as ResizeObserver);
		expect(scrollTop).toBe(0);
		expect(rafSpy).not.toHaveBeenCalled();

		// Viewport resize still reconciles anchoring synchronously even while a disclosure animates.
		Object.defineProperty(scroll, "clientWidth", { value: 700, configurable: true });
		callbacks[0]!([], {} as ResizeObserver);
		expect(rafSpy).not.toHaveBeenCalled();

		// Once the disclosure animation ends, normal unpinned anchor compensation resumes.
		delete scroll.dataset.disclosureAnimating;
		messageLayoutTop = 178;
		callbacks[0]!([], {} as ResizeObserver);
		expect(scrollTop).toBe(20);

		stop();
	});

	it("lets onRevealDisclosure handle expand-down overflow even while data-disclosure-animating is set", () => {
		const callbacks = createMockResizeObserver();
		const scroll = document.createElement("div");
		const content = document.createElement("div");
		scroll.appendChild(content);
		Object.defineProperty(scroll, "clientWidth", { value: 600, configurable: true });
		Object.defineProperty(scroll, "clientHeight", { value: 400, configurable: true });
		scroll.dataset.disclosureAnimating = "true";

		const onReveal = vi.fn(() => true);
		const stop = observeConversationLayout(scroll, content, () => false, vi.fn(), onReveal);

		callbacks[0]!([], {} as ResizeObserver);
		expect(onReveal).toHaveBeenCalledTimes(1);

		stop();
	});

	it("notifies onLayoutSettled on unpinned ResizeObserver updates including disclosure animations", () => {
		const callbacks = createMockResizeObserver();
		const scroll = document.createElement("div");
		const content = document.createElement("div");
		scroll.appendChild(content);
		Object.defineProperty(scroll, "clientWidth", { value: 600, configurable: true });
		Object.defineProperty(scroll, "clientHeight", { value: 400, configurable: true });

		const onLayoutSettled = vi.fn();
		const stop = observeConversationLayout(scroll, content, () => false, vi.fn(), undefined, onLayoutSettled);

		callbacks[0]!([], {} as ResizeObserver);
		expect(onLayoutSettled).toHaveBeenCalledTimes(1);

		scroll.dataset.disclosureAnimating = "true";
		callbacks[0]!([], {} as ResizeObserver);
		expect(onLayoutSettled).toHaveBeenCalledTimes(2);

		stop();
	});

	it("throttles rapid burst scroll captures and binary-searches large child lists (P7)", async () => {
		vi.useFakeTimers();
		try {
			createMockResizeObserver();
			const scroll = document.createElement("div");
			const content = document.createElement("div");
			const childSpies: Array<ReturnType<typeof vi.spyOn>> = [];
			for (let i = 0; i < 64; i += 1) {
				const row = document.createElement("div");
				childSpies.push(
					vi.spyOn(row, "getBoundingClientRect").mockReturnValue(new DOMRect(0, i * 100 - 2000, 600, 100)),
				);
				content.appendChild(row);
			}
			scroll.appendChild(content);
			document.body.appendChild(scroll);
			Object.defineProperty(scroll, "clientWidth", { value: 600, configurable: true });
			Object.defineProperty(scroll, "clientHeight", { value: 400, configurable: true });
			vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 400));
			const contentRectSpy = vi.spyOn(content, "getBoundingClientRect").mockReturnValue(new DOMRect(0, -2000, 600, 6400));

			const stop = observeConversationLayout(scroll, content, () => false, vi.fn());
			// Initial capture uses O(log N) binary search (far fewer than 64 child rect reads).
			const initialChildReads = childSpies.reduce((sum, spy) => sum + spy.mock.calls.length, 0);
			expect(initialChildReads).toBeLessThan(15);

			contentRectSpy.mockClear();
			// Burst of 10 scroll events inside 80ms -> leading edge runs once; trailing fires after 80ms.
			for (let i = 0; i < 10; i += 1) {
				scroll.dispatchEvent(new Event("scroll"));
			}
			expect(contentRectSpy).toHaveBeenCalledTimes(1);
			await vi.advanceTimersByTimeAsync(100);
			expect(contentRectSpy).toHaveBeenCalledTimes(2);
			stop();
		} finally {
			vi.useRealTimers();
		}
	});
});
