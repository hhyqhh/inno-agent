import { act, cleanup, render, screen } from "@testing-library/react";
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
		expect(lastButton.style.top).toBe("320px");
	});
});
