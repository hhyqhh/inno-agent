// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { fireEvent, render } from "@testing-library/react";
import { useScrollEdgeFade } from "./useScrollEdgeFade.js";

function ScrollBox() {
	const ref = useScrollEdgeFade<HTMLDivElement>();
	return (
		<div ref={ref} data-testid="scroll-box">
			<div>content</div>
		</div>
	);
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
});
