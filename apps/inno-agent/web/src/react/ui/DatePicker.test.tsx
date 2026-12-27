import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DatePicker } from "./DatePicker.js";
import { renderWithTooltipProvider as render } from "../test-utils.js";

afterEach(cleanup);

describe("DatePicker", () => {
	it("renders tabular yyyy-MM-dd trigger and picks a day from the DayPicker grid", () => {
		const onChange = vi.fn();
		render(<DatePicker value="2026-12-15" onChange={onChange} ariaLabel="Once date" />);

		const trigger = screen.getByRole("button", { name: "Once date" });
		expect(trigger.textContent).toContain("2026-12-15");

		fireEvent.click(trigger);
		expect(screen.getByRole("grid")).toBeTruthy();

		// Month and year dropdowns allow quick jumping without stepping month-by-month.
		const selects = screen.getAllByRole("combobox");
		expect(selects).toHaveLength(2);

		const day20 = screen.getByRole("gridcell", { name: "20" }).querySelector("button")!;
		fireEvent.click(day20);
		expect(onChange).toHaveBeenCalledWith("2026-12-20");
	});

	it("supports Today and Clear quick actions", () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date(2026, 11, 27, 12, 0, 0));
		try {
			const onChange = vi.fn();
			render(<DatePicker value="2026-12-15" onChange={onChange} ariaLabel="Once date" />);

			fireEvent.click(screen.getByRole("button", { name: "Once date" }));
			fireEvent.click(screen.getByRole("button", { name: "今天" }));
			expect(onChange).toHaveBeenCalledWith("2026-12-27");

			fireEvent.click(screen.getByRole("button", { name: "Once date" }));
			fireEvent.click(screen.getByRole("button", { name: "清除" }));
			expect(onChange).toHaveBeenCalledWith("");
		} finally {
			vi.useRealTimers();
		}
	});
});
