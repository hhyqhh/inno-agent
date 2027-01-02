// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DISCLOSURE_ANIM_END_EVENT, DISCLOSURE_ANIM_START_EVENT } from "./chat-scroll.js";
import { useChatScroll } from "./useChatScroll.js";

vi.mock("../../stores/chat-store.js", () => ({
	useChatStore: {
		getState: () => ({
			isLoadingHistory: false,
			isRestoringQuestionTurn: false,
		}),
	},
}));

function TestHarness({ sessionId = "s1", messageCount = 1 }: { sessionId?: string; messageCount?: number }) {
	const { scrollRef, showLatestButton, handleChatScroll } = useChatScroll({
		currentSessionId: sessionId,
		isWelcome: false,
		isLoadingHistory: false,
		messageCount,
		pendingQuestion: null,
	});
	return (
		<div ref={scrollRef} onScroll={handleChatScroll} data-testid="scroll" data-show-latest={String(showLatestButton)}>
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
				<div className="inno-trace-collapsible inno-trace-live-footer-track" data-testid="live-footer-collapsible" />
				<div className="inno-question-card" data-testid="question-card">
					<button type="button" aria-expanded="false" data-testid="question-toggle">
						反馈方式
					</button>
					<div className="inno-question-card-header inno-question-card-header--collapsible" data-testid="question-header">
						<button type="button" aria-expanded="true" data-testid="question-collapse">
							收起问卷
						</button>
					</div>
				</div>
				<div data-inno-content-block="mermaid" data-testid="mermaid-card">
					<div className="inno-markdown-content-header">
						<button type="button" aria-expanded="true" data-testid="card-collapse">
							Mermaid 图表
						</button>
						<button type="button" aria-haspopup="menu" aria-expanded="false" data-testid="card-menu">
							更多
						</button>
					</div>
					<div className="inno-ui-collapsible" data-testid="card-collapsible" />
				</div>
				<div data-testid="below-prose">Reply body below card</div>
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

	it("tracks content card Collapsible transitions while ignoring toolbar menus", () => {
		const view = render(<TestHarness />);
		const scroll = view.getByTestId("scroll");
		const cardCollapse = view.getByTestId("card-collapse");
		const cardMenu = view.getByTestId("card-menu");
		const cardCollapsible = view.getByTestId("card-collapsible");

		fireEvent.click(cardMenu);
		expect(scroll.hasAttribute("data-disclosure-animating")).toBe(false);

		fireEvent.click(cardCollapse);
		expect(scroll.getAttribute("data-disclosure-animating")).toBe("true");
		dispatchTransitionEvent(cardCollapsible, "transitionrun", "grid-template-rows");
		expect(scroll.getAttribute("data-disclosure-animating")).toBe("true");
		dispatchTransitionEvent(cardCollapsible, "transitionend", "grid-template-rows");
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

	it("keeps header above a collapsing question card stationary (no anchor pull or premature bottom snap) and tracks overlapping animations", () => {
		let scrollHeight = 1400;
		let scrollTop = 400;
		const origScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
		const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
		const origScrollTop = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTop");
		Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
			configurable: true,
			get() { return this.dataset?.testid === "scroll" ? scrollHeight : 0; },
		});
		Object.defineProperty(HTMLElement.prototype, "clientHeight", {
			configurable: true,
			get() { return this.dataset?.testid === "scroll" ? 500 : 0; },
		});
		Object.defineProperty(HTMLElement.prototype, "scrollTop", {
			configurable: true,
			get() { return this.dataset?.testid === "scroll" ? scrollTop : 0; },
			set(value: number) {
				if (this.dataset?.testid === "scroll") scrollTop = Math.max(0, Math.min(value, scrollHeight - 500));
			},
		});
		try {
			const view = render(<TestHarness />);
			const scroll = view.getByTestId("scroll");
			const card = view.getByTestId("question-card");
			const collapsible = view.getByTestId("collapsible");
			const questionToggle = view.getByTestId("question-toggle");
			const questionCollapse = view.getByTestId("question-collapse");
			const belowProse = view.getByTestId("below-prose");

			let proseLayoutTop = 500;
			vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 500));
			vi.spyOn(scroll.firstElementChild!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, -scrollTop, 600, scrollHeight));
			// Keep card ending above the 100px anchor probe so captureAnchor locks onto belowProse.
			vi.spyOn(card, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, 10, 448, 80));
			vi.spyOn(belowProse, "getBoundingClientRect").mockImplementation(() => new DOMRect(0, proseLayoutTop - scrollTop, 600, 400));

			// A scroll event alone looks like a layout shift. Model the wheel
			// gesture that releases auto-follow before the reader collapses the card.
			vi.advanceTimersByTime(100);
			fireEvent.wheel(scroll, { deltaY: -500 });
			scrollTop = 400;
			fireEvent.scroll(scroll);

			// Expand card first (releases bottom-pinning, arms expand-down anchor).
			fireEvent.click(questionToggle);
			expect(scroll.getAttribute("data-disclosure-animating")).toBe("true");
			act(() => {
				vi.advanceTimersByTime(450);
			});
			expect(scroll.hasAttribute("data-disclosure-animating")).toBe(false);

			// Re-capture anchor on belowProse before collapsing the card above it.
			fireEvent.scroll(scroll);

			// User clicks collapse on the expanded question card while prose sits below:
			// scrollTop must stay fixed at 400 so the "已完成" header above never moves down.
			fireEvent.click(questionCollapse);
			expect(scroll.getAttribute("data-disclosure-animating")).toBe("true");
			card.dispatchEvent(new CustomEvent(DISCLOSURE_ANIM_START_EVENT, { bubbles: true, detail: { collapsing: true } }));

			scrollHeight = 1220;
			proseLayoutTop = 320; // Shifted upward by 180px as the card shrinks above it.
			act(() => {
				roCallbacks[0]!([], {} as ResizeObserver);
			});
			expect(scrollTop).toBe(400);

			// Overlapping trace collapsible finishing earlier must NOT clear the flag while QuestionCard is still animating.
			dispatchTransitionEvent(collapsible, "transitionrun", "grid-template-rows");
			dispatchTransitionEvent(collapsible, "transitionend", "grid-template-rows");
			expect(scroll.getAttribute("data-disclosure-animating")).toBe("true");

			card.dispatchEvent(new Event(DISCLOSURE_ANIM_END_EVENT, { bubbles: true }));
			expect(scroll.hasAttribute("data-disclosure-animating")).toBe(false);
		} finally {
			if (origScrollHeight) Object.defineProperty(HTMLElement.prototype, "scrollHeight", origScrollHeight);
			if (origClientHeight) Object.defineProperty(HTMLElement.prototype, "clientHeight", origClientHeight);
			if (origScrollTop) Object.defineProperty(HTMLElement.prototype, "scrollTop", origScrollTop);
		}
	});

	it("releases near-bottom pinning when a question card auto-collapses so frame 1 does not snap downward", () => {
		let scrollHeight = 1000;
		// 40px above bottom (inside 96px stick threshold) while pinned.
		let scrollTop = 460;
		const origScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
		const origClientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
		const origScrollTop = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTop");
		Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
			configurable: true,
			get() { return this.dataset?.testid === "scroll" ? scrollHeight : 0; },
		});
		Object.defineProperty(HTMLElement.prototype, "clientHeight", {
			configurable: true,
			get() { return this.dataset?.testid === "scroll" ? 500 : 0; },
		});
		Object.defineProperty(HTMLElement.prototype, "scrollTop", {
			configurable: true,
			get() { return this.dataset?.testid === "scroll" ? scrollTop : 0; },
			set(value: number) {
				if (this.dataset?.testid === "scroll") scrollTop = Math.max(0, Math.min(value, scrollHeight - 500));
			},
		});
		try {
			const view = render(<TestHarness />);
			const scroll = view.getByTestId("scroll");
			const card = view.getByTestId("question-card");

			// Position 40px above bottom (inside 96px stick threshold) while still pinned.
			scrollTop = 460;
			fireEvent.scroll(scroll);

			// Simulate auto-collapse (no click) dispatching DISCLOSURE_ANIM_START_EVENT.
			card.dispatchEvent(new CustomEvent(DISCLOSURE_ANIM_START_EVENT, { bubbles: true, detail: { collapsing: true } }));
			expect(scroll.getAttribute("data-disclosure-animating")).toBe("true");

			// Shrink by 20px: still above bottom (scrollHeight 980, maxScroll 480 > 460), must NOT snap to 480.
			scrollHeight = 980;
			act(() => {
				roCallbacks[0]!([], {} as ResizeObserver);
			});
			expect(scrollTop).toBe(460);

			card.dispatchEvent(new Event(DISCLOSURE_ANIM_END_EVENT, { bubbles: true }));
			expect(scroll.hasAttribute("data-disclosure-animating")).toBe(false);
		} finally {
			if (origScrollHeight) Object.defineProperty(HTMLElement.prototype, "scrollHeight", origScrollHeight);
			if (origClientHeight) Object.defineProperty(HTMLElement.prototype, "clientHeight", origClientHeight);
			if (origScrollTop) Object.defineProperty(HTMLElement.prototype, "scrollTop", origScrollTop);
		}
	});

	it("only bottom-aligns timelines when there is a real scroll offset at the bottom", () => {
		const view = render(<TestHarness />);
		const scroll = view.getByTestId("scroll");
		let height = 500;
		Object.defineProperties(scroll, {
			scrollHeight: { get: () => height },
			clientHeight: { value: 500 },
			scrollTop: { value: 0, writable: true },
		});
		fireEvent.scroll(scroll);
		expect(scroll.hasAttribute("data-bottom-pinned")).toBe(false);
		height = 1000;
		scroll.scrollTop = 500;
		fireEvent.scroll(scroll);
		expect(scroll.hasAttribute("data-bottom-pinned")).toBe(true);
		// Scroll events may precede ResizeObserver while a track grows.
		height += 5;
		fireEvent.scroll(scroll);
		expect(scroll.hasAttribute("data-bottom-pinned")).toBe(true);
		height -= 5;
		vi.advanceTimersByTime(100);
		fireEvent.wheel(scroll, { deltaY: -60 });
		scroll.scrollTop = 440;
		fireEvent.scroll(scroll);
		expect(scroll.hasAttribute("data-bottom-pinned")).toBe(false);
		view.rerender(<TestHarness messageCount={2} />);
		expect(scroll.scrollTop).toBe(440);
	});

	it.each(["expand", "settle"])("preserves a reader's 60px gap at the start of trace %s", (action) => {
		const view = render(<TestHarness />);
		const scroll = view.getByTestId("scroll");
		let height = 1000;
		Object.defineProperties(scroll, {
			scrollHeight: { get: () => height },
			clientHeight: { value: 500 },
			scrollTop: { value: 440, writable: true },
		});
		fireEvent.scroll(scroll);
		if (action === "expand") fireEvent.click(view.getByTestId("toggle"));
		else {
			const track = view.getByTestId("collapsible");
			track.dataset.state = "closed";
			dispatchTransitionEvent(track, "transitionrun", "grid-template-rows");
		}
		height += action === "expand" ? 20 : -20;
		act(() => roCallbacks[0]!([], {} as ResizeObserver));
		expect(scroll.scrollTop).toBe(440);
	});

	it("follows trailing content until the reader scrolls up, then resumes at the bottom", () => {
		const view = render(<TestHarness />);
		const scroll = view.getByTestId("scroll");
		let height = 1400;
		let top = 900;
		Object.defineProperties(scroll, {
			scrollHeight: { get: () => height },
			clientHeight: { value: 500 },
			scrollTop: {
				get: () => top,
				set: (value: number) => { top = Math.min(value, height - 500); },
			},
		});
		const grow = () => {
			height += 200;
			act(() => roCallbacks[0]!([], {} as ResizeObserver));
		};
		grow();
		expect(top).toBe(1100);

		vi.advanceTimersByTime(100);
		fireEvent.wheel(scroll, { deltaY: -180 });
		scroll.scrollTop -= 180;
		fireEvent.scroll(scroll);
		grow();
		expect(top).toBe(920);

		fireEvent.wheel(scroll, { deltaY: 380 });
		scroll.scrollTop = height - 500;
		fireEvent.scroll(scroll);
		grow();
		expect(top).toBe(1500);
	});

	it("keeps following the bottom when an approval/question card mounts while the live footer closes", () => {
		const view = render(<TestHarness />);
		const scroll = view.getByTestId("scroll");
		const liveFooter = view.getByTestId("live-footer-collapsible");
		let height = 1000;
		let top = 500;
		Object.defineProperties(scroll, {
			scrollHeight: { get: () => height },
			clientHeight: { value: 500 },
			scrollTop: {
				get: () => top,
				set: (value: number) => { top = Math.min(value, height - 500); },
			},
		});
		fireEvent.scroll(scroll);

		// Same commit: card grows scrollHeight and TraceLiveFooter closes.
		// Browser dispatches transitionrun before ResizeObserver runs.
		height = 1280;
		liveFooter.dataset.state = "closed";
		dispatchTransitionEvent(liveFooter, "transitionrun", "grid-template-rows");

		act(() => roCallbacks[0]!([], {} as ResizeObserver));
		expect(top).toBe(780);
		expect(scroll.dataset.showLatest).toBe("false");
	});

	it("shows the jump-to-latest button when unpinned content grows past threshold without a scroll event", () => {
		const view = render(<TestHarness />);
		const scroll = view.getByTestId("scroll");
		const liveFooter = view.getByTestId("live-footer-collapsible");
		let height = 1000;
		let top = 500;
		Object.defineProperties(scroll, {
			scrollHeight: { get: () => height },
			clientHeight: { value: 500 },
			scrollTop: {
				get: () => top,
				set: (value: number) => { top = Math.min(value, height - 500); },
			},
		});
		fireEvent.scroll(scroll);

		// Reader scrolls up slightly (40px < 96px threshold): unpinned, button still hidden.
		vi.advanceTimersByTime(100);
		fireEvent.wheel(scroll, { deltaY: -40 });
		top = 460;
		fireEvent.scroll(scroll);
		expect(scroll.dataset.showLatest).toBe("false");

		// Approval/question card mounts and closes live footer; ResizeObserver runs
		// while disclosure-animating without any new scroll event.
		height = 1280;
		liveFooter.dataset.state = "closed";
		dispatchTransitionEvent(liveFooter, "transitionrun", "grid-template-rows");
		act(() => roCallbacks[0]!([], {} as ResizeObserver));

		expect(top).toBe(460);
		expect(scroll.dataset.showLatest).toBe("true");
	});
});
