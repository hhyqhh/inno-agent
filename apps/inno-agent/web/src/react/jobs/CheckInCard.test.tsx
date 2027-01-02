import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CheckInHistoryDay, CheckInStatus } from "../../../../src/shared/checkin-contract.js";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { CheckInCard, resetCheckInCardCache } from "./CheckInCard.js";

const api = vi.hoisted(() => ({
	getCheckInStatus: vi.fn<() => Promise<CheckInStatus>>(),
	getCheckInHistory: vi.fn<() => Promise<CheckInHistoryDay[]>>(),
	skipOccurrence: vi.fn(),
}));

vi.mock("../../api/checkins.js", () => ({
	getCheckInStatus: api.getCheckInStatus,
	getCheckInHistory: api.getCheckInHistory,
	skipOccurrence: api.skipOccurrence,
}));

function makeStatus(overrides: Partial<CheckInStatus> = {}): CheckInStatus {
	return {
		today: "2026-12-24",
		timezone: "Asia/Shanghai",
		dayStatus: "pending",
		todayCheckedIn: false,
		requiredCount: 1,
		completedCount: 0,
		remainingCount: 1,
		failedCount: 0,
		skippedCount: 0,
		currentStreak: 3,
		longestStreak: 7,
		totalCount: 12,
		jobs: [],
		...overrides,
	};
}

describe("CheckInCard hero SWR cache, skeleton delay, and dialogs", () => {
	beforeEach(() => {
		resetCheckInCardCache();
		api.getCheckInStatus.mockReset();
		api.getCheckInHistory.mockReset();
	});

	afterEach(() => {
		cleanup();
		vi.useRealTimers();
	});

	it("delays shimmer skeletons on cold start, reuses cached hero data on remount, and exposes full stats in the calendar dialog", async () => {
		vi.useFakeTimers();
		let resolveStatus!: (value: CheckInStatus) => void;
		api.getCheckInStatus.mockImplementationOnce(() => new Promise((resolve) => {
			resolveStatus = resolve;
		}));
		api.getCheckInHistory.mockResolvedValueOnce([]);

		const { container, unmount } = render(<CheckInCard />);
		expect(container.querySelectorAll(".inno-skeleton[data-skeleton='true']")).toHaveLength(0);

		act(() => {
			vi.advanceTimersByTime(150);
		});
		expect(container.querySelectorAll(".inno-skeleton[data-skeleton='true']").length).toBeGreaterThan(0);

		await act(async () => {
			resolveStatus(makeStatus());
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(screen.getByText("连续 3 天")).toBeTruthy();

		// Remounting while a background refresh is pending must show cached values with no skeleton.
		unmount();
		api.getCheckInStatus.mockImplementationOnce(() => new Promise(() => {}));
		api.getCheckInHistory.mockImplementationOnce(() => new Promise(() => {}));
		const remounted = render(<CheckInCard />);
		expect(remounted.container.querySelector("[role='status'][aria-busy='true']")).toBeNull();
		expect(screen.getByText("连续 3 天")).toBeTruthy();

		// Opening the calendar dialog reveals full streak totals and defaults to the 1y heatmap.
		fireEvent.click(screen.getByRole("button", { name: /打卡日历/ }));
		expect(screen.getByText("3")).toBeTruthy();
		expect(screen.getByText("7")).toBeTruthy();
		expect(screen.getByText("12")).toBeTruthy();
		expect(screen.getByRole("radio", { name: "1 年" }).getAttribute("aria-checked")).toBe("true");
	});

	it("makes the hero calendar illustration an interactive trigger with motion-gated hover animation", async () => {
		api.getCheckInStatus.mockResolvedValueOnce(makeStatus());
		api.getCheckInHistory.mockResolvedValueOnce([]);

		render(<CheckInCard />);
		const artButton = await screen.findByRole("button", { name: "查看打卡记录" });
		expect(artButton.className).toContain("hidden");
		expect(artButton.className).toContain("@[760px]/jobs:flex");
		expect(artButton.className).not.toContain("inline-flex");
		expect(artButton.className).toContain("enabled:hover:bg-transparent");
		expect(artButton.className).not.toContain("enabled:hover:bg-inno-surface-muted");
		const artImg = artButton.querySelector("img");
		expect(artImg).not.toBeNull();
		expect(artImg?.getAttribute("draggable")).toBe("false");
		expect(artImg?.className).toContain("[html[data-effective-motion=full]_&]:group-hover/art:-translate-y-1");
		expect(artImg?.className).toContain("[html[data-effective-motion=full]_&]:group-hover/art:rotate-2");

		fireEvent.click(artButton);
		expect(screen.getByRole("radio", { name: "1 年" }).getAttribute("aria-checked")).toBe("true");
	});
});
