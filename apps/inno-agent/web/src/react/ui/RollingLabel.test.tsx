import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RollingLabel } from "./RollingLabel.js";

afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

describe("RollingLabel", () => {
	it("preserves the active label across rapid back-and-forth updates and cleans up leaving text", () => {
		vi.useFakeTimers();
		const { container, rerender } = render(<RollingLabel label="高" />);
		expect(container.querySelector(".inno-ui-rolling-label")?.getAttribute("title")).toBe("高");
		expect(container.querySelector(".is-leaving")).toBeNull();
		expect(container.querySelector(".is-entering")).toBeNull();

		// Rapid scrub: 高 -> 最高 -> 高 -> 最高
		rerender(<RollingLabel label="最高" />);
		rerender(<RollingLabel label="高" />);
		rerender(<RollingLabel label="最高" />);

		const entering = container.querySelector(".inno-ui-rolling-label__item.is-entering");
		const leaving = container.querySelector(".inno-ui-rolling-label__item.is-leaving");
		expect(entering?.textContent).toBe("最高");
		expect(leaving?.textContent).toBe("高");
		expect(leaving?.getAttribute("aria-hidden")).toBe("true");

		// Fallback timer cleans up the leaving item after the 220ms roll completes.
		act(() => {
			vi.advanceTimersByTime(260);
		});
		expect(container.querySelector(".is-leaving")).toBeNull();
		expect(container.querySelector(".inno-ui-rolling-label__item")?.textContent).toBe("最高");

		// Subsequent update rolls again and cleans up cleanly.
		rerender(<RollingLabel label="中" direction="down" />);
		expect(container.querySelector(".inno-ui-rolling-label")?.getAttribute("data-direction")).toBe("down");
		expect(container.querySelector(".is-leaving")?.textContent).toBe("最高");
		act(() => {
			vi.advanceTimersByTime(260);
		});
		expect(container.querySelector(".is-leaving")).toBeNull();
		expect(container.querySelector(".inno-ui-rolling-label__item")?.textContent).toBe("中");
	});

	it("keeps the outgoing label's textClassName while rolling out", () => {
		const { container, rerender } = render(<RollingLabel label="最高" textClassName="max-gradient-class" />);
		rerender(<RollingLabel label="高" direction="down" textClassName="" />);

		const leavingText = container.querySelector(".inno-ui-rolling-label__item.is-leaving .inno-ui-rolling-label__text");
		const enteringText = container.querySelector(".inno-ui-rolling-label__item.is-entering .inno-ui-rolling-label__text");
		expect(leavingText?.textContent).toBe("最高");
		expect(leavingText?.className).toContain("max-gradient-class");
		expect(enteringText?.textContent).toBe("高");
		expect(enteringText?.className).not.toContain("max-gradient-class");
	});

	it("takes the leaving label out of layout flow and clips only vertically so wider leaving text does not prop open or slice", () => {
		const { container, rerender } = render(<RollingLabel label="XHigh" className="justify-items-center" />);
		rerender(<RollingLabel label="Max" className="justify-items-center" />);

		const root = container.querySelector(".inno-ui-rolling-label");
		const leaving = container.querySelector(".inno-ui-rolling-label__item.is-leaving");
		expect(root?.className).toContain("overflow-y-clip");
		expect(root?.className).toContain("overflow-x-visible");
		expect(root?.className).not.toContain("overflow-hidden");
		expect(leaving?.className).toContain("absolute");
		expect(leaving?.className).toContain("[grid-area:1/1]");
	});
});
