// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { useScrollEdgeFade, type ScrollEdgeFadeRef } from "./useScrollEdgeFade.js";

afterEach(cleanup);

function ScrollBox() {
	const ref = useScrollEdgeFade<HTMLDivElement>();
	return (
		<div ref={ref} data-testid="scroll-box">
			<div>content</div>
		</div>
	);
}

function ToggleableScrollBox({
	mounted,
	onExposeRef,
}: {
	mounted: boolean;
	onExposeRef?: (ref: ScrollEdgeFadeRef<HTMLDivElement>) => void;
}) {
	const ref = useScrollEdgeFade<HTMLDivElement>();
	onExposeRef?.(ref);
	return mounted ? (
		<div ref={ref} data-testid="toggle-scroll-box">
			<div>content</div>
		</div>
	) : null;
}

function setMetrics(el: HTMLElement, metrics: { scrollTop: number; clientHeight: number; scrollHeight: number }) {
	Object.defineProperty(el, "scrollTop", { configurable: true, writable: true, value: metrics.scrollTop });
	Object.defineProperty(el, "clientHeight", { configurable: true, value: metrics.clientHeight });
	Object.defineProperty(el, "scrollHeight", { configurable: true, value: metrics.scrollHeight });
}

describe("useScrollEdgeFade", () => {
	it("toggles top and bottom fade attributes based on scroll position", () => {
		const { getByTestId } = render(<ScrollBox />);
		const el = getByTestId("scroll-box");

		// No overflow: neither edge fades.
		setMetrics(el, { scrollTop: 0, clientHeight: 200, scrollHeight: 200 });
		fireEvent.scroll(el);
		expect(el.getAttribute("data-scroll-fade-top")).toBeNull();
		expect(el.getAttribute("data-scroll-fade-bottom")).toBeNull();

		// At top with overflow below: only bottom edge fades.
		setMetrics(el, { scrollTop: 0, clientHeight: 200, scrollHeight: 500 });
		fireEvent.scroll(el);
		expect(el.getAttribute("data-scroll-fade-top")).toBeNull();
		expect(el.getAttribute("data-scroll-fade-bottom")).toBe("true");

		// Scrolled into middle: both edges fade.
		setMetrics(el, { scrollTop: 100, clientHeight: 200, scrollHeight: 500 });
		fireEvent.scroll(el);
		expect(el.getAttribute("data-scroll-fade-top")).toBe("true");
		expect(el.getAttribute("data-scroll-fade-bottom")).toBe("true");

		// Scrolled to bottom: only top edge fades.
		setMetrics(el, { scrollTop: 300, clientHeight: 200, scrollHeight: 500 });
		fireEvent.scroll(el);
		expect(el.getAttribute("data-scroll-fade-top")).toBe("true");
		expect(el.getAttribute("data-scroll-fade-bottom")).toBeNull();
	});

	it("observes only the container, skips redundant attribute writes, and defers during live resize", async () => {
		const observed: Element[] = [];
		const roCallbacks: ResizeObserverCallback[] = [];
		class MockResizeObserver {
			constructor(cb: ResizeObserverCallback) {
				roCallbacks.push(cb);
			}
			observe(target: Element) {
				observed.push(target);
			}
			unobserve() {}
			disconnect() {}
		}
		vi.stubGlobal("ResizeObserver", MockResizeObserver);

		try {
			const { getByTestId } = render(<ScrollBox />);
			const el = getByTestId("scroll-box");
			expect(observed).toEqual([el]);

			setMetrics(el, { scrollTop: 0, clientHeight: 200, scrollHeight: 500 });
			const setAttrSpy = vi.spyOn(el, "setAttribute");
			const removeAttrSpy = vi.spyOn(el, "removeAttribute");

			roCallbacks[0]?.([], {} as ResizeObserver);
			expect(setAttrSpy).toHaveBeenCalledTimes(1);
			expect(setAttrSpy).toHaveBeenCalledWith("data-scroll-fade-bottom", "true");
			expect(removeAttrSpy).not.toHaveBeenCalled();

			// Subsequent callback with unchanged edge state performs zero DOM attribute writes.
			setAttrSpy.mockClear();
			removeAttrSpy.mockClear();
			roCallbacks[0]?.([], {} as ResizeObserver);
			expect(setAttrSpy).not.toHaveBeenCalled();
			expect(removeAttrSpy).not.toHaveBeenCalled();

			// Live window resize defers scrollHeight measurement until drag settles.
			document.body.dataset.windowLayoutResizing = "";
			setMetrics(el, { scrollTop: 50, clientHeight: 200, scrollHeight: 500 });
			roCallbacks[0]?.([], {} as ResizeObserver);
			expect(setAttrSpy).not.toHaveBeenCalled();
			delete document.body.dataset.windowLayoutResizing;
			await act(async () => {
				await new Promise((resolve) => setTimeout(resolve, 170));
			});
			expect(setAttrSpy).toHaveBeenCalledWith("data-scroll-fade-top", "true");
		} finally {
			delete document.body.dataset.windowLayoutResizing;
			vi.unstubAllGlobals();
		}
	});

	it("rebinds listeners and keeps .current synced when a scroll container mounts later or remounts", () => {
		const holder: { ref: ScrollEdgeFadeRef<HTMLDivElement> | null } = { ref: null };
		const captureRef = (ref: ScrollEdgeFadeRef<HTMLDivElement>) => {
			holder.ref = ref;
		};
		const { queryByTestId, rerender } = render(<ToggleableScrollBox mounted={false} onExposeRef={captureRef} />);
		expect(queryByTestId("toggle-scroll-box")).toBeNull();
		expect(holder.ref?.current).toBeNull();

		// Mount for the first time after initial render (e.g. modal opening or narrow drawer expanding).
		rerender(<ToggleableScrollBox mounted onExposeRef={captureRef} />);
		const firstEl = queryByTestId("toggle-scroll-box")!;
		expect(holder.ref?.current).toBe(firstEl);
		setMetrics(firstEl, { scrollTop: 24, clientHeight: 200, scrollHeight: 500 });
		fireEvent.scroll(firstEl);
		expect(firstEl.getAttribute("data-scroll-fade-top")).toBe("true");
		expect(firstEl.getAttribute("data-scroll-fade-bottom")).toBe("true");

		// Unmount cleans up and clears .current.
		rerender(<ToggleableScrollBox mounted={false} onExposeRef={captureRef} />);
		expect(holder.ref?.current).toBeNull();
		expect(firstEl.getAttribute("data-scroll-fade-top")).toBeNull();
		expect(firstEl.getAttribute("data-scroll-fade-bottom")).toBeNull();

		// Remount binds cleanly to the new DOM node.
		rerender(<ToggleableScrollBox mounted onExposeRef={captureRef} />);
		const secondEl = queryByTestId("toggle-scroll-box")!;
		expect(secondEl).not.toBe(firstEl);
		expect(holder.ref?.current).toBe(secondEl);
		setMetrics(secondEl, { scrollTop: 300, clientHeight: 200, scrollHeight: 500 });
		fireEvent.scroll(secondEl);
		expect(secondEl.getAttribute("data-scroll-fade-top")).toBe("true");
		expect(secondEl.getAttribute("data-scroll-fade-bottom")).toBeNull();
	});
});
