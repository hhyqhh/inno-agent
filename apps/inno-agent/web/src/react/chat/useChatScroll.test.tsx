// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatScroll } from "./useChatScroll.js";

vi.mock("../../stores/chat-store.js", () => ({
	useChatStore: {
		getState: () => ({
			isLoadingHistory: false,
			isRestoringQuestionTurn: false,
		}),
	},
}));

function TestHarness({ sessionId = "s1" }: { sessionId?: string }) {
	const { scrollRef } = useChatScroll({
		currentSessionId: sessionId,
		isWelcome: false,
		isLoadingHistory: false,
		messageCount: 1,
		pendingQuestion: null,
	});
	return (
		<div ref={scrollRef} data-testid="scroll">
			<div data-conversation-content>
				<button
					type="button"
					className="inno-trace-work-status inno-trace-process-toggle"
					aria-expanded="false"
					data-testid="toggle"
				>
					已完成
				</button>
				<div className="inno-trace-collapsible" data-testid="collapsible" />
				<div className="inno-question-card" data-testid="question-card">
					<button type="button" aria-expanded="false" data-testid="question-toggle">
						反馈方式
					</button>
				</div>
			</div>
		</div>
	);
}

describe("useChatScroll disclosure animation tracking and ceiling skip", () => {
	const originalResizeObserver = globalThis.ResizeObserver;
	let roCallbacks: ResizeObserverCallback[] = [];

	beforeEach(() => {
		vi.useFakeTimers();
		roCallbacks = [];
		globalThis.ResizeObserver = class MockResizeObserver {
			constructor(cb: ResizeObserverCallback) {
				roCallbacks.push(cb);
			}
			observe() {}
			unobserve() {}
			disconnect() {}
		} as unknown as typeof ResizeObserver;
	});

	afterEach(() => {
		cleanup();
		vi.useRealTimers();
		globalThis.ResizeObserver = originalResizeObserver;
		vi.restoreAllMocks();
	});

	function dispatchTransitionEvent(target: Element, type: "transitionrun" | "transitionend" | "transitioncancel", propertyName: string) {
		const event = new Event(type, { bubbles: true, cancelable: false });
		Object.defineProperty(event, "propertyName", { value: propertyName });
		target.dispatchEvent(event);
	}

	it("sets data-disclosure-animating on trace toggle/transition and always clears it", () => {
		const view = render(<TestHarness />);
		const scroll = view.getByTestId("scroll");
		const toggle = view.getByTestId("toggle");
		const collapsible = view.getByTestId("collapsible");

		Object.defineProperty(scroll, "scrollHeight", { value: 1000, configurable: true });
		Object.defineProperty(scroll, "clientHeight", { value: 400, configurable: true });
		Object.defineProperty(scroll, "scrollTop", { value: 600, writable: true, configurable: true });

		// Click sets flag immediately; transitionend clears it once Set empties.
		fireEvent.click(toggle);
		expect(scroll.getAttribute("data-disclosure-animating")).toBe("true");
		dispatchTransitionEvent(collapsible, "transitionrun", "grid-template-rows");
		expect(scroll.getAttribute("data-disclosure-animating")).toBe("true");
		dispatchTransitionEvent(collapsible, "transitionend", "grid-template-rows");
		expect(scroll.hasAttribute("data-disclosure-animating")).toBe(false);

		// transitioncancel also clears it.
		dispatchTransitionEvent(collapsible, "transitionrun", "grid-template-rows");
		expect(scroll.getAttribute("data-disclosure-animating")).toBe("true");
		dispatchTransitionEvent(collapsible, "transitioncancel", "grid-template-rows");
		expect(scroll.hasAttribute("data-disclosure-animating")).toBe(false);

		// Safety timeout clears flag if transitionend never arrives.
		fireEvent.click(toggle);
		expect(scroll.getAttribute("data-disclosure-animating")).toBe("true");
		act(() => {
			vi.advanceTimersByTime(400);
		});
		expect(scroll.hasAttribute("data-disclosure-animating")).toBe(false);

		// Session switch clears flag immediately.
		dispatchTransitionEvent(collapsible, "transitionrun", "grid-template-rows");
		expect(scroll.getAttribute("data-disclosure-animating")).toBe("true");
		view.rerender(<TestHarness sessionId="s2" />);
		expect(scroll.hasAttribute("data-disclosure-animating")).toBe(false);

		// Unmount cleans up flag and timers.
		dispatchTransitionEvent(collapsible, "transitionrun", "grid-template-rows");
		expect(scroll.getAttribute("data-disclosure-animating")).toBe("true");
		view.unmount();
		expect(scroll.hasAttribute("data-disclosure-animating")).toBe(false);
	});

	it("skips getBoundingClientRect ceiling checks far below the gutter and resumes when approaching 16px", () => {
		let scrollHeight = 1000;
		let scrollTop = 600;
		const origScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
		const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
		const origScrollTop = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTop");
		Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
			configurable: true,
			get() { return this.dataset?.testid === "scroll" ? scrollHeight : 0; },
		});
		Object.defineProperty(HTMLElement.prototype, "clientHeight", {
			configurable: true,
			get() { return this.dataset?.testid === "scroll" ? 400 : 0; },
		});
		Object.defineProperty(HTMLElement.prototype, "scrollTop", {
			configurable: true,
			get() { return this.dataset?.testid === "scroll" ? scrollTop : 0; },
			set(value: number) {
				if (this.dataset?.testid === "scroll") scrollTop = Math.min(value, scrollHeight - 400);
			},
		});
		try {
			const view = render(<TestHarness />);
			const scroll = view.getByTestId("scroll");
			const toggle = view.getByTestId("toggle");

			let toggleTop = 200;
			vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 400));
			const toggleRectSpy = vi.spyOn(toggle, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, toggleTop, 100, 24));

			fireEvent.click(toggle);
			toggleRectSpy.mockClear();

			// Growth of 34px keeps estimated offset at 166px (> 17px), so ceiling read is skipped.
			scrollHeight = 1034;
			toggleTop = 166;
			act(() => {
				roCallbacks[0]!([], {} as ResizeObserver);
			});
			expect(scrollTop).toBe(634);
			expect(toggleRectSpy).not.toHaveBeenCalled();

			// Growth of 190px drops estimated offset to 10px (<= 17px), triggering ceiling clamp at 16px.
			scrollHeight = 1190;
			toggleTop = 10;
			act(() => {
				roCallbacks[0]!([], {} as ResizeObserver);
			});
			expect(toggleRectSpy).toHaveBeenCalledTimes(1);
			expect(scrollTop).toBe(784);
		} finally {
			if (origScrollHeight) Object.defineProperty(HTMLElement.prototype, "scrollHeight", origScrollHeight);
			if (origClientHeight) Object.defineProperty(HTMLElement.prototype, "clientHeight", origClientHeight);
			if (origScrollTop) Object.defineProperty(HTMLElement.prototype, "scrollTop", origScrollTop);
		}
	});

	it("expands historical question cards downward in place first, then scrolls only the overflow past composer clearance", () => {
		let scrollHeight = 1000;
		let scrollTop = 600;
		const origScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
		const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
		const origScrollTop = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTop");
		Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
			configurable: true,
			get() { return this.dataset?.testid === "scroll" ? scrollHeight : 0; },
		});
		Object.defineProperty(HTMLElement.prototype, "clientHeight", {
			configurable: true,
			get() { return this.dataset?.testid === "scroll" ? 400 : 0; },
		});
		Object.defineProperty(HTMLElement.prototype, "scrollTop", {
			configurable: true,
			get() { return this.dataset?.testid === "scroll" ? scrollTop : 0; },
			set(value: number) {
				if (this.dataset?.testid === "scroll") scrollTop = Math.min(value, scrollHeight - 400);
			},
		});
		try {
			const view = render(<TestHarness />);
			const scroll = view.getByTestId("scroll");
			const card = view.getByTestId("question-card");
			const questionToggle = view.getByTestId("question-toggle");
			scroll.style.paddingBottom = "100px";

			let cardBottom = 214;
			const cardTop = 160;
			vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 400));
			vi.spyOn(card, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, cardTop, 448, cardBottom - cardTop));

			fireEvent.click(questionToggle);

			// Fits above visibleBottom (400 - 100 = 300): scrollTop stays pinned at 600.
			scrollHeight = 1080;
			cardBottom = 294;
			act(() => {
				roCallbacks[0]!([], {} as ResizeObserver);
			});
			expect(scrollTop).toBe(600);

			// Overflows visibleBottom by 60px (360 - 300): scrollTop advances only 60px.
			scrollHeight = 1146;
			cardBottom = 360;
			act(() => {
				roCallbacks[0]!([], {} as ResizeObserver);
			});
			expect(scrollTop).toBe(660);
		} finally {
			if (origScrollHeight) Object.defineProperty(HTMLElement.prototype, "scrollHeight", origScrollHeight);
			if (origClientHeight) Object.defineProperty(HTMLElement.prototype, "clientHeight", origClientHeight);
			if (origScrollTop) Object.defineProperty(HTMLElement.prototype, "scrollTop", origScrollTop);
		}
	});
});
