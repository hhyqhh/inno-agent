import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import * as learnerApi from "../../api/learner.js";
import { useAppStore } from "../../stores/app-store.js";
import { useChatStore } from "../../stores/chat-store.js";
import { useLearnerStore } from "../../stores/learner-store.js";
import { useSessionsStore } from "../../stores/sessions-store.js";
import { TooltipProvider } from "../ui/index.js";
import { LearnerProfilePanel } from "../LearnerProfilePanel.js";
import { formatDomainLabel, formatPreferenceLabel, masteryBarColor } from "./profile-utils.js";
import { RecentRecordsDialog } from "./RecentRecordsDialog.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, options?: Record<string, unknown>) => {
			if (options && typeof options.name === "string") return `${key}: ${options.name}`;
			return key;
		},
		i18n: { language: "zh-CN" },
	}),
}));

beforeAll(() => {
	HTMLDialogElement.prototype.showModal ??= function () {
		this.setAttribute("open", "");
	};
	HTMLDialogElement.prototype.close ??= function () {
		this.removeAttribute("open");
	};
	Element.prototype.scrollIntoView ??= vi.fn();
});

afterEach(() => {
	cleanup();
	useLearnerStore.setState(useLearnerStore.getInitialState(), true);
	useSessionsStore.setState(useSessionsStore.getInitialState(), true);
	vi.restoreAllMocks();
});

function seedProfile() {
	useLearnerStore.setState({
		load: vi.fn(async () => undefined),
		profile: {
		learner_id: "test",
		version: 12,
		updated_at: "2026-12-01T14:42:00.000Z",
		goals: [
			{
				goal_id: "goal_1",
				title: "掌握 Python 基础语法",
				type: "skill",
				priority: 0.9,
				status: "active",
				success_criteria: ["独立写出常见数据结构脚本"],
				source: "user_declared",
				updated_at: "2026-12-01T10:00:00.000Z",
			},
		],
		knowledge_states: [
			{
				concept_id: "cet4",
				concept_name: "cet4",
				domain: "english.vocabulary",
				mastery: 0.25,
				confidence: 0.5,
				stability: 0.3,
				review_due_at: "2020-01-01T00:00:00.000Z",
				evidence_ids: [],
				diagnosis: "高频词记忆仍不牢固",
				next_actions: ["做一组语境例句复习"],
			},
			{
				concept_id: "python_basics",
				concept_name: "Python 基础语法",
				domain: "programming.python",
				mastery: 0.85,
				confidence: 0.8,
				stability: 0.7,
				evidence_ids: [],
				diagnosis: "已能熟练使用基础语法",
				next_actions: [],
			},
		],
		misconceptions: [
			{
				misconception_id: "misc_1",
				concept_id: "python.basics",
				description: "认为 print(1) 会报错",
				status: "active",
				severity: 0.8,
				confidence: 0.8,
				first_seen_at: "2026-12-01T00:00:00.000Z",
				last_seen_at: "2026-12-01T00:00:00.000Z",
				evidence_ids: [],
				repair_strategy: "对比 Python 2 与 Python 3 的 print 语法",
			},
		],
		preferences: {
			explanation_style: ["theory_first"],
			practice_style: ["bite_sized_units"],
			feedback_tone: ["socratic"],
			avoid: ["dry_syntax_drills"],
		},
		profile_summary: "",
	},
	});
}

function renderPanel() {
	return render(
		<TooltipProvider>
			<LearnerProfilePanel />
		</TooltipProvider>,
	);
}

it("formats raw preference enums, domain namespaces, and semantic bar colors", () => {
	expect(formatPreferenceLabel("theory_first", "zh-CN")).toBe("理论优先");
	expect(formatPreferenceLabel("bite_sized_units", "zh-CN")).toBe("碎片化练习");
	expect(formatPreferenceLabel("socratic", "zh-CN")).toBe("苏格拉底式提问");
	expect(formatPreferenceLabel("dry_syntax_drills", "zh-CN")).toBe("枯燥语法刷题");
	expect(formatDomainLabel("english.vocabulary", "zh-CN")).toBe("英语 · 词汇");
	expect(formatDomainLabel("programming.python", "zh-CN")).toBe("编程 · Python");
	expect(masteryBarColor(0.2)).toBe("color-mix(in srgb, var(--inno-danger) 58%, var(--inno-warning))");
	expect(masteryBarColor(0.6)).toBe("var(--inno-accent)");
	expect(masteryBarColor(0.85)).toBe("var(--inno-success)");
});

it("splits today workspace and knowledge/profile into two tabs without pinned chrome", () => {
	seedProfile();
	renderPanel();

	const todayTab = screen.getByRole("tab", { name: /profile\.tabs\.today/ });
	const profileTab = screen.getByRole("tab", { name: /profile\.tabs\.profile/ });
	expect(todayTab.getAttribute("aria-selected")).toBe("true");
	expect(profileTab.getAttribute("aria-selected")).toBe("false");

	// Pinned badge and drag reset controls are removed in the redesigned dual-tab IA.
	expect(screen.queryByText("已固定")).toBeNull();
	expect(screen.queryByRole("button", { name: "profile.resetPanelOrder" })).toBeNull();

	// Today tab shows action queue, misconceptions, and goals; not preferences.
	expect(screen.getByText("认为 print(1) 会报错")).toBeTruthy();
	expect(screen.getByText("掌握 Python 基础语法")).toBeTruthy();
	expect(screen.queryByText("理论优先")).toBeNull();

	// Switching to profile tab shows unified domain filter + concepts + localized preferences.
	fireEvent.click(profileTab);
	expect(profileTab.getAttribute("aria-selected")).toBe("true");
	expect(screen.getByText("理论优先")).toBeTruthy();
	expect(screen.getByText("碎片化练习")).toBeTruthy();
	expect(screen.getByText("苏格拉底式提问")).toBeTruthy();
	expect(screen.getByText("枯燥语法刷题")).toBeTruthy();
	expect(screen.queryByText("theory_first")).toBeNull();

	// Clicking a domain pill filters the coupled Master-Detail concept list.
	const domainButton = screen.getByRole("button", { name: /英语 · 词汇/, pressed: false });
	fireEvent.click(domainButton);
	expect(screen.getAllByText("cet4").length).toBeGreaterThanOrEqual(1);
	expect(screen.queryByText("Python 基础语法")).toBeNull();

	// Right detail canvas shows a 4-step Mastery Stepper (radiogroup) and a single review CTA.
	expect(screen.getByRole("radiogroup", { name: "profile.knowledge.selfAssess" })).toBeTruthy();
	expect(screen.getAllByRole("button", { name: /profile\.actions\.startReview/ })).toHaveLength(1);
});

it("launches a 1-click AI review chat session from today's action queue", async () => {
	seedProfile();
	useSessionsStore.setState({
		createSessionWith: vi.fn(async () => {
			useSessionsStore.setState({ currentSessionId: "sess_review_1" });
			return "sess_review_1";
		}),
	});
	const originalSetPage = useAppStore.getState().setPage;
	const setPageSpy = vi.fn();
	useAppStore.setState({ setPage: setPageSpy });
	const originalSend = useChatStore.getState().send;
	const sendSpy = vi.fn().mockResolvedValue(undefined);
	useChatStore.setState({ send: sendSpy });

	try {
		renderPanel();
		const reviewButtons = screen.getAllByRole("button", { name: /profile\.actions\.startReview/ });
		fireEvent.click(reviewButtons[0]);

		await waitFor(() => {
			expect(setPageSpy).toHaveBeenCalledWith("chat");
			expect(sendSpy).toHaveBeenCalledTimes(1);
		});
		const prompt = sendSpy.mock.calls[0][0];
		expect(prompt).toContain("cet4");
		expect(prompt).toContain("英语 · 词汇");
	} finally {
		useChatStore.setState({ send: originalSend });
		useAppStore.setState({ setPage: originalSetPage });
	}
});

it("generates learner bio with AI from the compact empty state", async () => {
	seedProfile();
	const genSpy = vi.spyOn(learnerApi, "generateLearnerSummary").mockResolvedValue("我正在系统夯实 Python 基础并同步积累四级词汇。");
	const patchSpy = vi.fn(async () => undefined);
	useLearnerStore.setState({ patchSummary: patchSpy });

	renderPanel();
	fireEvent.click(screen.getByRole("tab", { name: /profile\.tabs\.profile/ }));
	fireEvent.click(screen.getByRole("button", { name: /profile\.summary\.generateAction/ }));

	await waitFor(() => {
		expect(genSpy).toHaveBeenCalledTimes(1);
		expect(patchSpy).toHaveBeenCalledWith("我正在系统夯实 Python 基础并同步积累四级词汇。");
	});
});

it.each(["light", "dark"])("puts each record's date beside its label in %s mode", (theme) => {
	render(
		<div data-theme={theme}>
			<RecentRecordsDialog
				records={[
					{ raw: "goal", content: "Review Python basics", eventType: "goal_declared", date: "2026-11-29" },
					{ raw: "older", content: "Legacy record" },
				]}
				onClose={() => {}}
			/>
		</div>,
	);

	const tag = screen.getByText("设定目标");
	const date = screen.getByText("2026-11-29");
	expect(tag.parentElement).toBe(date.parentElement);
	expect(date.tagName).toBe("TIME");
	expect(screen.getByText("Review Python basics").parentElement).toBe(tag.parentElement?.parentElement);
	expect(screen.getByText("Legacy record").parentElement?.children).toHaveLength(1);
});

it("displays v2 state labels, review queue reasons, recall readiness, and evidence timeline", async () => {
	vi.spyOn(learnerApi, "getConceptEvidence").mockResolvedValue({
		concept_id: "cet4",
		concept_name: "cet4",
		state: null,
		items: [
			{
				evidence_id: "evd_1",
				event_id: "evt_1",
				occurred_at: "2026-12-01T12:00:00.000Z",
				kind: "free_recall",
				result: "correct",
				hint_level: 0,
				evaluator: "teacher",
				evaluator_confidence: 1,
				weight: 0.75,
				legacy: false,
			},
		],
	});
	vi.spyOn(learnerApi, "getConceptPrerequisites").mockResolvedValue({
		target_concept_id: "cet4",
		scope: null,
		edges: [],
		decision: { action: "direct", reason: "No prerequisites" },
	});
	seedProfile();
	useLearnerStore.setState({
		reviewQueue: [
			{
				concept_id: "cet4",
				concept_name: "cet4",
				domain: "english.vocabulary",
				state_label: "review_due",
				action: "retrieve",
				reason: "预计当前可提取概率 62%",
				priority_score: 0.9,
				mastery: 0.25,
				retrievability: 0.62,
				estimate_confidence: 0.6,
				stability_days: 4,
				active_misconception_ids: [],
				diagnosis: "高频词记忆仍不牢固",
				next_actions: ["做一组语境例句复习"],
			},
		],
		dynamicStates: {
			cet4: {
				concept_id: "cet4",
				concept_name: "cet4",
				domain: "english.vocabulary",
				mastery: 0.25,
				estimate_confidence: 0.6,
				stability_days: 4,
				retrievability: 0.62,
				exposure_count: 1,
				retrieval_count: 1,
				lapse_count: 0,
				successful_transfer_count: 0,
				active_misconception_ids: [],
				evidence_ids: ["evd_1"],
				state_label: "review_due",
				diagnosis: "高频词记忆仍不牢固",
				next_actions: ["做一组语境例句复习"],
			},
		},
	});

	renderPanel();
	expect(screen.getByText(/预计当前可提取概率 62%/)).toBeTruthy();
	expect(screen.getByText("profile.reviewActions.retrieve")).toBeTruthy();

	fireEvent.click(screen.getByRole("tab", { name: /profile\.tabs\.profile/ }));
	expect(screen.getAllByText("profile.stateLabels.review_due").length).toBeGreaterThanOrEqual(1);
	await waitFor(() => {
		expect(screen.getByText("62%")).toBeTruthy();
		expect(screen.getByText("profile.knowledge.evidenceKinds.free_recall")).toBeTruthy();
	});
});

it("triggers state projection rebuild from the panel toolbar", async () => {
	const rebuildSpy = vi.fn(async () => undefined);
	seedProfile();
	useLearnerStore.setState({ rebuild: rebuildSpy });
	renderPanel();

	fireEvent.click(screen.getByRole("button", { name: "profile.actions.rebuild" }));
	await waitFor(() => {
		expect(rebuildSpy).toHaveBeenCalledTimes(1);
	});
});
