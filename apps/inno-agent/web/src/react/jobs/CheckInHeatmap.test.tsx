import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { CheckInHeatmap } from "./CheckInHeatmap.js";

describe("CheckInHeatmap weekday labels", () => {
	afterEach(() => {
		cleanup();
	});

	it("renders 30d weekday headers from i18n jobs.weekdays keys", () => {
		render(
			<CheckInHeatmap
				today="2026-09-10"
				range="30d"
				mode="all"
				selectedDate="2026-09-10"
				historyByDate={new Map()}
				onSelectDate={vi.fn()}
			/>,
		);
		expect(screen.getByText("周一")).toBeTruthy();
		expect(screen.getByText("周日")).toBeTruthy();
	});

	it("renders 7d weekday cards from i18n keys", () => {
		const onSelectDate = vi.fn();
		render(
			<CheckInHeatmap
				today="2026-09-10"
				range="7d"
				mode="all"
				selectedDate="2026-09-10"
				historyByDate={new Map()}
				onSelectDate={onSelectDate}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: /周三/ }));
		expect(onSelectDate).toHaveBeenCalledWith("2026-09-09");
	});

	it("skips a leading partial December label when January begins in the next column", () => {
		render(
			<CheckInHeatmap
				today="2026-12-24"
				range="1y"
				mode="all"
				selectedDate="2026-12-24"
				historyByDate={new Map()}
				onSelectDate={vi.fn()}
			/>,
		);
		expect(screen.getAllByText("12月")).toHaveLength(1);
		expect(screen.getAllByText("1月")).toHaveLength(1);
	});
});
