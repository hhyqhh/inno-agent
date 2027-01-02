import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MotionGlobalConfig } from "motion/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConversationMinimap, type ConversationTurn } from "./ConversationMinimap.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, opts?: Record<string, unknown>) =>
			opts?.count !== undefined ? `${key}:${String(opts.count)}` : key,
	}),
}));

function makeTurns(count: number): ConversationTurn[] {
	return Array.from({ length: count }, (_, index) => ({
		id: `1000-${index * 2}`,
		index,
		startMessageIndex: index * 2,
		endMessageIndex: index * 2 + 1,
		userMessage: {
			role: "user",
			content: `Turn ${index + 1}`,
			timestamp: 1000 + index * 2,
		},
		assistantMessages: [
			{
				role: "assistant",
				content: `Reply ${index + 1}`,
				timestamp: 1001 + index * 2,
			},
		],
	}));
}

describe("ConversationMinimap", () => {
	let originalResizeObserver: typeof ResizeObserver;
	let originalRaf: typeof requestAnimationFrame;
	let originalCancelRaf: typeof cancelAnimationFrame;
	let trackHeightValue = 600;

	beforeEach(() => {
		MotionGlobalConfig.skipAnimations = true;
		trackHeightValue = 600;
		originalResizeObserver = globalThis.ResizeObserver;
		originalRaf = globalThis.requestAnimationFrame;
		originalCancelRaf = globalThis.cancelAnimationFrame;

		globalThis.ResizeObserver = class ResizeObserver {
			observe() {}
			unobserve() {}
			disconnect() {}
		};
		globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
			cb(0);
			return 1;
		};
		globalThis.cancelAnimationFrame = () => {};

		Object.defineProperty(HTMLElement.prototype, "clientHeight", {
			configurable: true,
			get() {
				if (this.tagName === "DIV" && this.parentElement?.classList.contains("conversation-minimap")) {
					return trackHeightValue;
				}
				return 600;
			},
		});
		Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
			configurable: true,
			get: () => 2000,
		});
	});

	afterEach(() => {
		MotionGlobalConfig.skipAnimations = false;
		cleanup();
		globalThis.ResizeObserver = originalResizeObserver;
		globalThis.requestAnimationFrame = originalRaf;
		globalThis.cancelAnimationFrame = originalCancelRaf;
		vi.restoreAllMocks();
	});

	it("does not render markers while trackHeight is 0", () => {
		trackHeightValue = 0;
		const scrollEl = document.createElement("div");
		const scrollRef = { current: scrollEl };

		render(
			<ConversationMinimap
				turns={makeTurns(4)}
				firstVisibleTurn={0}
				scrollContainerRef={scrollRef}
			/>,
		);

		expect(screen.queryAllByRole("button")).toHaveLength(0);
	});

	it("attaches to the track when a conversation grows from one turn, and reattaches after switching", () => {
		const scrollRef = { current: document.createElement("div") };
		const minimap = (count: number) => <ConversationMinimap turns={makeTurns(count)} firstVisibleTurn={0} scrollContainerRef={scrollRef} />;
		const { rerender } = render(minimap(1));
		expect(screen.queryByRole("navigation")).toBeNull();
		rerender(minimap(2));
		expect(screen.getAllByRole("button")).toHaveLength(2);
		rerender(minimap(0));
		trackHeightValue = 240;
		rerender(minimap(3));
		expect(screen.getAllByRole("button")[0]?.style.transform).toContain("translateY(110px)");
	});

	it("looks up the visible turn without measuring or observing every message on a long thread", () => {
		const observe = vi.spyOn(ResizeObserver.prototype, "observe");
		const scroll = document.createElement("div");
		const content = document.createElement("div");
		content.dataset.conversationContent = "";
		scroll.append(content);
		const turns = makeTurns(512);
		const rect = vi.fn((index: number) => new DOMRect(0, index * 100 - scroll.scrollTop, 600, 100));
		for (const turn of turns) {
			const row = document.createElement("div");
			row.dataset.conversationTurn = String(turn.index);
			row.getBoundingClientRect = () => rect(turn.index);
			content.append(row);
		}
		Object.defineProperty(scroll, "scrollHeight", { value: turns.length * 100 });
		scroll.scrollTop = turns.length * 100 - 600;
		render(<ConversationMinimap turns={turns} firstVisibleTurn={0} scrollContainerRef={{ current: scroll }} />);
		expect(rect).not.toHaveBeenCalled();
		expect(observe).toHaveBeenCalledWith(content);
		expect(observe.mock.calls.length).toBeLessThanOrEqual(3);
		expect(screen.getByRole("button", { current: "location" }).getAttribute("aria-label")).toBe("chat.minimap.jumpToTurn:512");
		scroll.scrollTop = 23100;
		fireEvent.scroll(scroll);
		expect(screen.getByRole("button", { current: "location" }).getAttribute("aria-label")).toBe("chat.minimap.jumpToTurn:233");
		expect(rect.mock.calls.length).toBeLessThanOrEqual(12);
	});

	it("initializes newly added turn markers at their computed markerY instead of top 0", () => {
		const scrollEl = document.createElement("div");
		const scrollRef = { current: scrollEl };

		const { rerender } = render(
			<ConversationMinimap
				turns={makeTurns(4)}
				firstVisibleTurn={0}
				scrollContainerRef={scrollRef}
			/>,
		);

		expect(screen.getAllByRole("button")).toHaveLength(4);

		act(() => {
			rerender(
				<ConversationMinimap
					turns={makeTurns(5)}
					firstVisibleTurn={0}
					scrollContainerRef={scrollRef}
				/>,
			);
		});

		const buttons = screen.getAllByRole("button");
		expect(buttons).toHaveLength(5);
		// With trackHeight=600, 5 turns span 40px -> firstY=280, last markerY=320.
		const lastButton = buttons[4]!;
		expect(lastButton.style.transform).toContain("translateY(320px)");
	});

	it("adapts visible turn count to track height instead of capping at 11", async () => {
		const scrollEl = document.createElement("div");
		const scrollRef = { current: scrollEl };

		const { rerender } = render(
			<ConversationMinimap
				turns={makeTurns(16)}
				firstVisibleTurn={0}
				scrollContainerRef={scrollRef}
			/>,
		);

		// At trackHeight=600, all 16 turns fit without collapsing.
		expect(screen.getAllByRole("button")).toHaveLength(16);
		expect(document.querySelectorAll("[data-minimap-ellipsis]")).toHaveLength(0);

		// Shrink trackHeight to 240 -> usable=96 -> budget=10 slots (9 turn buttons + 1 ellipsis).
		trackHeightValue = 240;
		act(() => {
			rerender(
				<ConversationMinimap
					turns={makeTurns(17)}
					firstVisibleTurn={0}
					scrollContainerRef={scrollRef}
				/>,
			);
		});

		await waitFor(() => {
			expect(screen.getAllByRole("button")).toHaveLength(9);
		});
		const labels = screen.getAllByRole("button").map((btn) => btn.getAttribute("aria-label"));
		expect(labels[0]).toBe("chat.minimap.jumpToTurn:1");
		expect(labels.at(-1)).toBe("chat.minimap.jumpToTurn:17");
		expect(document.querySelectorAll("[data-minimap-ellipsis]")).toHaveLength(1);
	});

	it("keeps the window stable on hover and pans via track wheel with pinned first/last anchors", async () => {
		trackHeightValue = 240; // budget = 10 slots
		const scrollEl = document.createElement("div");
		const scrollRef = { current: scrollEl };

		render(
			<ConversationMinimap
				turns={makeTurns(30)}
				firstVisibleTurn={0}
				scrollContainerRef={scrollRef}
			/>,
		);

		const initialLabels = screen.getAllByRole("button").map((btn) => btn.getAttribute("aria-label"));
		expect(initialLabels[0]).toBe("chat.minimap.jumpToTurn:1");
		expect(initialLabels.at(-1)).toBe("chat.minimap.jumpToTurn:30");

		// Hovering the last visible edge turn must not shift the window.
		fireEvent.mouseEnter(screen.getAllByRole("button")[7]!);
		const afterHoverLabels = screen.getAllByRole("button").map((btn) => btn.getAttribute("aria-label"));
		expect(afterHoverLabels).toEqual(initialLabels);

		// Scrolling the wheel on the minimap track pans into the middle with ellipses on both sides.
		const track = document.querySelector(".conversation-minimap > div") as HTMLDivElement;
		act(() => {
			fireEvent.wheel(track, { deltaY: 168 }); // 6 steps
		});

		await waitFor(() => {
			expect(screen.getAllByRole("button")).toHaveLength(8);
		});
		const pannedLabels = screen.getAllByRole("button").map((btn) => btn.getAttribute("aria-label"));
		expect(pannedLabels).not.toEqual(initialLabels);
		expect(pannedLabels[0]).toBe("chat.minimap.jumpToTurn:1");
		expect(pannedLabels.at(-1)).toBe("chat.minimap.jumpToTurn:30");
		expect(document.querySelectorAll("[data-minimap-ellipsis]")).toHaveLength(2);

		// Scrolling the main chat container resets wheel panning back to the active scroll position.
		act(() => {
			fireEvent.scroll(scrollEl);
		});
		await waitFor(() => {
			const resetLabels = screen.getAllByRole("button").map((btn) => btn.getAttribute("aria-label"));
			expect(resetLabels).toEqual(initialLabels);
		});
	});

	it("keeps ticks short at rest and tapers them around the hovered or focused turn", () => {
		render(<ConversationMinimap turns={makeTurns(9)} firstVisibleTurn={0} scrollContainerRef={{ current: document.createElement("div") }} />);
		const buttons = screen.getAllByRole("button");
		const scales = () => buttons.map((button) => button.querySelector("span")?.style.transform);
		expect(scales()).toEqual(Array(9).fill("scaleX(6)"));
		fireEvent.mouseEnter(buttons[4]!);
		expect(scales()).toEqual([6, 10, 14, 20, 26, 20, 14, 10, 6].map((width) => `scaleX(${width})`));
		fireEvent.focus(buttons[0]!);
		expect(scales().slice(0, 5)).toEqual([26, 20, 14, 10, 6].map((width) => `scaleX(${width})`));
	});

	it("closes the non-interactive preview promptly after leaving a marker", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			const scrollEl = document.createElement("div");
			const scrollRef = { current: scrollEl };
			const { container } = render(
				<ConversationMinimap
					turns={makeTurns(4)}
					firstVisibleTurn={0}
					scrollContainerRef={scrollRef}
				/>,
			);
			const firstMarker = screen.getAllByRole("button")[0]!;
			fireEvent.mouseEnter(firstMarker);
			const preview = container.querySelector(".conversation-minimap .left-10");
			expect(preview).toBeTruthy();
			expect(preview?.classList.contains("pointer-events-none")).toBe(true);
			fireEvent.mouseLeave(firstMarker);
			act(() => {
				vi.advanceTimersByTime(40);
			});
			vi.useRealTimers();
			await waitFor(() => {
				expect(container.querySelector(".conversation-minimap .left-10")).toBeNull();
			});
		} finally {
			vi.useRealTimers();
		}
	});

	it("skips per-frame active-turn rAF reads while a disclosure animates and resyncs afterward", () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			const rafSpy = vi.spyOn(globalThis, "requestAnimationFrame");
			const scrollEl = document.createElement("div");
			let scrollTop = 0;
			Object.defineProperty(scrollEl, "scrollTop", {
				configurable: true,
				get: () => scrollTop,
				set: (value: number) => { scrollTop = value; },
			});
			const scrollRef = { current: scrollEl };
			render(
				<ConversationMinimap
					turns={makeTurns(4)}
					firstVisibleTurn={0}
					scrollContainerRef={scrollRef}
				/>,
			);
			const buttons = screen.getAllByRole("button");
			expect(buttons[0]?.getAttribute("aria-current")).toBe("location");
			rafSpy.mockClear();

			scrollEl.dataset.disclosureAnimating = "true";
			scrollTop = 1990; // Near bottom -> active turn should jump to Turn 4 once synced.
			act(() => {
				fireEvent.scroll(scrollEl);
			});
			expect(rafSpy).not.toHaveBeenCalled();
			expect(screen.getAllByRole("button")[0]?.getAttribute("aria-current")).toBe("location");

			// Debounced fallback syncs activeIndex even if no ResizeObserver tick fires.
			act(() => {
				vi.advanceTimersByTime(120);
			});
			expect(rafSpy).toHaveBeenCalledTimes(1);
			expect(screen.getAllByRole("button")[3]?.getAttribute("aria-current")).toBe("location");

			// Normal scrolling resumes immediately once data-disclosure-animating is cleared.
			rafSpy.mockClear();
			delete scrollEl.dataset.disclosureAnimating;
			scrollTop = 0;
			act(() => {
				fireEvent.scroll(scrollEl);
			});
			expect(rafSpy).toHaveBeenCalledTimes(1);
			expect(screen.getAllByRole("button")[0]?.getAttribute("aria-current")).toBe("location");
		} finally {
			vi.useRealTimers();
		}
	});

	it("marks overflow visibility and aligns the reveal breakpoint to 800px", async () => {
		const scrollEl = document.createElement("div");
		const scrollRef = { current: scrollEl };
		const { container, rerender } = render(
			<ConversationMinimap
				turns={makeTurns(3)}
				firstVisibleTurn={0}
				scrollContainerRef={scrollRef}
			/>,
		);

		const nav = container.querySelector(".conversation-minimap");
		expect(nav?.classList.contains("absolute")).toBe(true);
		expect(nav?.classList.contains("w-[var(--inno-conversation-inset)]")).toBe(true);
		expect(nav?.getAttribute("aria-hidden")).toBeNull();
		expect(nav?.className).toContain("@min-[800px]/conversation-stage:visible");
		expect(nav?.className).not.toContain("42rem");

		Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
			configurable: true,
			get: () => 600,
		});
		act(() => {
			rerender(
				<ConversationMinimap
					turns={makeTurns(4)}
					firstVisibleTurn={0}
					scrollContainerRef={scrollRef}
				/>,
			);
		});

		await waitFor(() => {
			expect(nav?.getAttribute("aria-hidden")).toBe("true");
		});
		expect(nav?.className).not.toContain("@min-[800px]/conversation-stage:visible");
	});
});
