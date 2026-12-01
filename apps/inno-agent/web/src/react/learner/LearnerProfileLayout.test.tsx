import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { learnerStore } from "../../stores/learner-store.js";
import { LearnerProfilePanel } from "../LearnerProfilePanel.js";
import {
	learnerMainPanelIds,
	learnerSidePanelIds,
	readLearnerMainOrder,
	readLearnerSideOrder,
	saveLearnerMainOrder,
	saveLearnerSideOrder,
} from "./learner-panel-layout.js";
import { RecentRecordsDialog } from "./RecentRecordsDialog.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string, options?: { name?: string }) => options?.name ? `${key}: ${options.name}` : key }),
}));

beforeAll(() => {
	HTMLDialogElement.prototype.showModal ??= function () { this.setAttribute("open", ""); };
	HTMLDialogElement.prototype.close ??= function () { this.removeAttribute("open"); };
});

afterEach(() => {
	cleanup();
	localStorage.removeItem("inno.learnerMainOrder.v2");
	localStorage.removeItem("inno.learnerSideOrder.v2");
	learnerStore.profile = null;
	vi.restoreAllMocks();
});

it("restores saved column orders and keeps newly added panels available", () => {
	localStorage.setItem("inno.learnerMainOrder.v2", JSON.stringify(["goals", "removed-panel", "goals"]));
	expect(readLearnerMainOrder()).toEqual(["goals", ...learnerMainPanelIds.filter((id) => id !== "goals")]);

	const reorderedMain = [...learnerMainPanelIds].reverse();
	saveLearnerMainOrder(reorderedMain);
	expect(readLearnerMainOrder()).toEqual(reorderedMain);

	const reorderedSide = [...learnerSidePanelIds].reverse();
	saveLearnerSideOrder(reorderedSide);
	expect(readLearnerSideOrder()).toEqual(reorderedSide);
});

it("falls back to default column orders if saved layout is invalid", () => {
	localStorage.setItem("inno.learnerMainOrder.v2", "{broken");
	localStorage.setItem("inno.learnerSideOrder.v2", "{broken");
	expect(readLearnerMainOrder()).toEqual(learnerMainPanelIds);
	expect(readLearnerSideOrder()).toEqual(learnerSidePanelIds);
});

it("restores custom column order and resets back to default", () => {
	vi.spyOn(learnerStore, "load").mockResolvedValue();
	learnerStore.profile = {
		learner_id: "test",
		version: 1,
		updated_at: "2026-11-29",
		goals: [],
		knowledge_states: [],
		misconceptions: [],
		preferences: { explanation_style: [], practice_style: [], feedback_tone: [], avoid: [] },
		profile_summary: "",
	};
	saveLearnerMainOrder([...learnerMainPanelIds].reverse());
	saveLearnerSideOrder([...learnerSidePanelIds].reverse());

	const { container } = render(<LearnerProfilePanel />);
	const reset = screen.getByRole("button", { name: "profile.resetPanelOrder" });
	fireEvent.click(reset);

	const panels = container.querySelectorAll("[data-learner-panel]");
	expect(Array.from(panels, (panel) => panel.getAttribute("data-learner-panel"))).toEqual([
		...learnerMainPanelIds,
		...learnerSidePanelIds,
	]);
	expect(readLearnerMainOrder()).toEqual(learnerMainPanelIds);
	expect(readLearnerSideOrder()).toEqual(learnerSidePanelIds);
	expect(screen.queryByRole("button", { name: "profile.resetPanelOrder" })).toBeNull();
});

it.each(["light", "dark"])("puts each record's date beside its label in %s mode", (theme) => {
	render(
		<div data-theme={theme}>
			<RecentRecordsDialog records={[
				{ raw: "goal", content: "Review Python basics", eventType: "goal_declared", date: "2026-11-29" },
				{ raw: "older", content: "Legacy record" },
			]} onClose={() => {}} />
		</div>,
	);

	const tag = screen.getByText("设定目标");
	const date = screen.getByText("2026-11-29");
	expect(tag.parentElement).toBe(date.parentElement);
	expect(date.tagName).toBe("TIME");
	expect(screen.getByText("Review Python basics").parentElement).toBe(tag.parentElement?.parentElement);
	expect(screen.getByText("Legacy record").parentElement?.children).toHaveLength(1);
});
