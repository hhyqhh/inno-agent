// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { observeConversationLayout } from "./conversation-layout.js";

describe("observeConversationLayout", () => {
	const originalResizeObserver = globalThis.ResizeObserver;

	afterEach(() => {
		globalThis.ResizeObserver = originalResizeObserver;
	});

	it("follows the bottom synchronously before paint when pinned and only content height changes", () => {
		const callbacks: ResizeObserverCallback[] = [];
		globalThis.ResizeObserver = class MockResizeObserver {
			constructor(cb: ResizeObserverCallback) {
				callbacks.push(cb);
			}
			observe() {}
			unobserve() {}
			disconnect() {}
		} as unknown as typeof ResizeObserver;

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
});
