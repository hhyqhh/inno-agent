import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import * as learnerApi from "../../api/learner.js";
import { useAppStore } from "../../stores/app-store.js";
import { useChatStore } from "../../stores/chat-store.js";
import { type LearnerProfilePatchInput, useLearnerStore } from "../../stores/learner-store.js";
import type { LearningGoal } from "../../types/learner.js";
import { useSessionsStore } from "../../stores/sessions-store.js";
import { useWorkspacesStore } from "../../stores/workspaces-store.js";
import { TooltipProvider } from "../ui/index.js";
import { LearnerProfilePanel } from "../LearnerProfilePanel.js";
import { computeSmartExcerpt, HeroBanner } from "./HeroBanner.js";
import { matchThemeId, pickRandomHeroTheme } from "./learner-themes.js";
import { MasteryDonut } from "./MasteryDonut.js";
import {
	BIO_MAX_LENGTH,
	deriveEffectiveDirections,
	formatDomainLabel,
	formatPreferenceLabel,
	joinProfileSummary,
	masteryBarColor,
} from "./profile-utils.js";
import { RecentRecordsDialog } from "./RecentRecordsDialog.js";
import { NewGoalDialog } from "./GoalsCard.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, options?: Record<string, unknown>) => {
			if (options && typeof options.name === "string") return `${key}: ${options.name}`;
			if (options && typeof options.count === "number") return `${key}: ${options.count}`;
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
	Element.prototype.scrollTo ??= vi.fn();
});

afterEach(() => {
	cleanup();
	useLearnerStore.setState(useLearnerStore.getInitialState(), true);
	useSessionsStore.setState(useSessionsStore.getInitialState(), true);
	useWorkspacesStore.setState(useWorkspacesStore.getInitialState(), true);
	vi.restoreAllMocks();
});

it("keeps written criteria when selecting AI suggestions and saves only the accepted rows", async () => {
	seedProfile();
	const goal = useLearnerStore.getState().profile!.goals[0];
	const onSubmit = vi.fn().mockResolvedValue(undefined);
	const suggest = vi.spyOn(learnerApi, "suggestGoalCriteria").mockResolvedValue([
		goal.success_criteria[0], "编写排序函数", "处理空列表",
	]);
	render(
		<TooltipProvider>
			<NewGoalDialog initialGoal={goal} onSubmit={onSubmit} onClose={vi.fn()} />
		</TooltipProvider>,
	);

	fireEvent.click(screen.getByRole("button", { name: "profile.goals.aiAssist" }));
	fireEvent.click(await screen.findByRole("button", { name: "编写排序函数" }));
	expect(suggest).toHaveBeenCalledWith(goal.title, goal.type);
	expect(screen.getByDisplayValue(goal.success_criteria[0])).toBeTruthy();
	expect(screen.queryByRole("button", { name: goal.success_criteria[0] })).toBeNull();
	fireEvent.click(screen.getByRole("button", { name: "common.save" }));
	expect(onSubmit).toHaveBeenCalledWith({
		title: goal.title,
		type: goal.type,
		priority: goal.priority,
		status: goal.status,
		success_criteria: [goal.success_criteria[0], "编写排序函数"],
	});
});

it("splits pasted lines into removable criteria and keeps new goals active", () => {
	const onSubmit = vi.fn().mockResolvedValue(undefined);
	render(
		<TooltipProvider>
			<NewGoalDialog onSubmit={onSubmit} onClose={vi.fn()} />
		</TooltipProvider>,
	);
	fireEvent.change(screen.getByLabelText("profile.goals.nameLabel"), { target: { value: "掌握分数" } });
	fireEvent.change(screen.getByLabelText("profile.goals.criterion"), { target: { value: "通分\n约分\n加减法" } });
	fireEvent.click(screen.getAllByRole("button", { name: "profile.goals.removeCriterion" })[1]);
	fireEvent.click(screen.getByRole("button", { name: "profile.goals.createAction" }));
	expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({
		status: "active",
		success_criteria: ["通分", "加减法"],
	}));
});

function seedProfile() {
	useWorkspacesStore.setState({
		hasLoaded: true,
		workspaces: [
			{
				id: "ws_py",
				name: "Python 练习",
				relPath: "python-practice",
				isTemp: false,
				sessionIds: [],
				createdAt: "2026-12-01T00:00:00.000Z",
				updatedAt: "2026-12-01T00:00:00.000Z",
			},
			{
				id: "ws_en",
				name: "英语精听",
				relPath: "english-listening",
				isTemp: false,
				sessionIds: [],
				createdAt: "2026-12-01T00:00:00.000Z",
				updatedAt: "2026-12-01T00:00:00.000Z",
			},
		],
	});
	useLearnerStore.setState({
		load: vi.fn(async () => undefined),
		profile: {
			learner_id: "test",
			version: 12,
			updated_at: "2026-12-01T14:42:00.000Z",
			hero_theme_id: "code",
			directions: [
				{
					direction_id: "dir_py",
					name: "Python 基础",
					theme_id: "code",
					active: true,
					domain_keys: ["programming.python"],
					updated_at: "2026-12-01T10:00:00.000Z",
				},
				{
					direction_id: "dir_en",
					name: "英语词汇",
					theme_id: "language",
					active: true,
					domain_keys: ["english.vocabulary"],
					updated_at: "2026-12-01T10:00:00.000Z",
				},
			],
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
					concept_id: "python_basics",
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
			profile_summary: "喜欢在实践中学习\n最近在练英语词汇和 Python 基础。",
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

it("formats raw preference enums, domain namespaces, bio headline splitting, and word-boundary themes", () => {
	expect(formatPreferenceLabel("theory_first", "zh-CN")).toBe("理论优先");
	expect(formatPreferenceLabel("bite_sized_units", "zh-CN")).toBe("碎片化练习");
	expect(formatPreferenceLabel("socratic", "zh-CN")).toBe("苏格拉底式提问");
	expect(formatPreferenceLabel("dry_syntax_drills", "zh-CN")).toBe("枯燥语法刷题");
	expect(formatDomainLabel("english.vocabulary", "zh-CN")).toBe("英语 · 词汇");
	expect(formatDomainLabel("programming.python", "zh-CN")).toBe("编程 · Python");
	expect(masteryBarColor(0.2)).toBe("color-mix(in srgb, var(--inno-danger) 58%, var(--inno-warning))");
	expect(masteryBarColor(0.6)).toBe("var(--inno-accent)");
	expect(masteryBarColor(0.85)).toBe("var(--inno-success)");

	// Unified summary join preserves raw record lines intact
	expect(BIO_MAX_LENGTH).toBe(160);
	expect(joinProfileSummary("  正在系统练习 Python 基础。 ", ["最近记录：完成复习"])).toBe(
		"正在系统练习 Python 基础。\n最近记录：完成复习",
	);
	expect(joinProfileSummary("", ["最近记录：完成复习"])).toBe("最近记录：完成复习");

	// Word-boundary theme matcher prevents short-token false positives and supports Spanish etc.
	expect(matchThemeId("西班牙语")).toBe("language");
	expect(matchThemeId("trigonometry")).toBe("math");
	expect(matchThemeId("oil painting")).toBe("art");
	expect(matchThemeId("Go 并发编程")).toBe("code");
});

it("renders MasteryDonut safely with zero concepts without NaN percentages", () => {
	render(<MasteryDonut knowledge={[]} onSelectTier={vi.fn()} onSelectAll={vi.fn()} />);
	expect(screen.queryByText(/NaN/)).toBeNull();
	expect(screen.getAllByText("0%")).toHaveLength(4);
});

it("renders the unified 3-tab WorkbenchPage topbar, Hero narrative, directions, and switches views", () => {
	seedProfile();
	renderPanel();

	const overviewTab = screen.getByRole("tab", { name: /profile\.tabs\.overview/ });
	const knowledgeTab = screen.getByRole("tab", { name: /profile\.tabs\.knowledge/ });
	const goalsTab = screen.getByRole("tab", { name: /profile\.tabs\.goals/ });
	expect(overviewTab.getAttribute("aria-selected")).toBe("true");
	expect(knowledgeTab.getAttribute("aria-selected")).toBe("false");
	expect(goalsTab.getAttribute("aria-selected")).toBe("false");

	// Overview renders minimalist Hero headline, bio excerpt, active directions, misconceptions, goals, and preferences
	const heroHeading = screen.getByRole("heading", { level: 1 });
	expect(heroHeading.textContent).toBe("profile.overview.heroStudyingCount: 2");
	expect(screen.getByText(/最近在练英语词汇和 Python 基础/)).toBeTruthy();
	// Fixed theme mode (`hero_theme_id: "code"`) renders single illustration without card stacking
	expect(document.querySelector("[data-hero-stack]")).toBeNull();
	expect(screen.getAllByText("Python 基础").length).toBeGreaterThanOrEqual(1);
	expect(screen.getAllByText("英语词汇").length).toBeGreaterThanOrEqual(1);
	expect(screen.getByText("认为 print(1) 会报错")).toBeTruthy();
	expect(screen.getByText("掌握 Python 基础语法")).toBeTruthy();
	expect(screen.getByText("理论优先")).toBeTruthy();
	expect(screen.queryByText("theory_first")).toBeNull();

	// Switch to Knowledge tab
	fireEvent.click(knowledgeTab);
	expect(knowledgeTab.getAttribute("aria-selected")).toBe("true");
	expect(screen.getByText("cet4")).toBeTruthy();
	expect(screen.getByText("Python 基础语法")).toBeTruthy();

	// Switch to Goals tab
	fireEvent.click(goalsTab);
	expect(goalsTab.getAttribute("aria-selected")).toBe("true");
	expect(screen.getByText("掌握 Python 基础语法")).toBeTruthy();
});

it("opens a workspace selector dialog before launching review in the user's chosen workspace", async () => {
	seedProfile();
	const createSessionSpy = vi.fn(async () => {
		useSessionsStore.setState({ currentSessionId: "sess_review_1" });
		return "sess_review_1";
	});
	useSessionsStore.setState({ createSessionWith: createSessionSpy });
	const originalSetPage = useAppStore.getState().setPage;
	const setPageSpy = vi.fn();
	useAppStore.setState({ setPage: setPageSpy });
	const originalSend = useChatStore.getState().send;
	const sendSpy = vi.fn().mockResolvedValue(undefined);
	useChatStore.setState({ send: sendSpy });

	try {
		renderPanel();
		const reviewButtons = screen.getAllByRole("button", { name: /profile\.actions\.reviewShort/ });
		fireEvent.click(reviewButtons[0]);

		// Must open workspace chooser dialog instead of silently firing chat immediately
		const dialog = await screen.findByRole("dialog", { name: "profile.launchDialog.reviewTitle" });
		expect(sendSpy).not.toHaveBeenCalled();

		// User explicitly picks the "Python 练习" workspace and confirms launch
		fireEvent.click(within(dialog).getByRole("radio", { name: /Python 练习/ }));
		fireEvent.click(within(dialog).getByRole("button", { name: /profile\.launchDialog\.confirmLaunch/ }));

		await waitFor(() => {
			expect(createSessionSpy).toHaveBeenCalledWith({ workspaceId: "ws_py" });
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

it("opens ConceptDetailDialog with simplified evidence timeline, multi-prerequisites, and hides raw weights", async () => {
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
		edges: [
			{
				target_concept_id: "cet4",
				prerequisite_concept_id: "python_basics",
				relation: "required",
				required_level: 0.7,
				importance: 0.9,
				source: "curated",
				source_confidence: 0.9,
				rationale: "示例前置",
			},
		],
		decision: { action: "direct", reason: "Ready" },
	});

	seedProfile();
	useLearnerStore.setState({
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
	fireEvent.click(screen.getByRole("tab", { name: /profile\.tabs\.knowledge/ }));
	fireEvent.click(screen.getByText("cet4"));

	const dialog = await screen.findByRole("dialog", { name: /cet4/ });
	const titleHeading = within(dialog).getByRole("heading", { level: 2, name: "cet4" });
	expect(titleHeading.className).not.toContain("leading-snug");
	const tierRadios = within(dialog).getAllByRole("radio");
	expect(tierRadios.every((radio) => radio.className.includes("leading-4"))).toBe(true);

	await waitFor(() => {
		expect(within(dialog).getByText("profile.knowledge.evidenceKinds.free_recall")).toBeTruthy();
		expect(within(dialog).getByText("Python 基础语法")).toBeTruthy();
	});
	// Minimalist detail hides raw algorithm weight & stability numbers
	expect(within(dialog).queryByText(/w=0\.75/)).toBeNull();
	expect(within(dialog).queryByText(/4\.0d/)).toBeNull();

	// 1-click mastery self-assessment directly saves without extra expand/confirm clicks
	const patchKnowledgeSpy = vi.fn(async () => undefined);
	useLearnerStore.setState({ patchKnowledge: patchKnowledgeSpy });
	fireEvent.click(within(dialog).getByRole("radio", { name: "profile.knowledge.levels.proficient" }));
	await waitFor(() => {
		expect(patchKnowledgeSpy).toHaveBeenCalledWith("cet4", { mastery: 0.75 });
	});
});

it("navigates to Knowledge tab filtered by direction when clicking Hero direction chip and merges overlapping derived domains", () => {
	seedProfile();
	const derived = deriveEffectiveDirections(
		{
			...useLearnerStore.getState().profile!,
			directions: undefined,
			knowledge_states: [
				{
					concept_id: "c1",
					concept_name: "List comprehension",
					domain: "programming.python",
					mastery: 0.5,
					confidence: 0.5,
					stability: 0.5,
					evidence_ids: [],
					diagnosis: "",
					next_actions: [],
				},
				{
					concept_id: "c2",
					concept_name: "Generators",
					domain: "python",
					mastery: 0.5,
					confidence: 0.5,
					stability: 0.5,
					evidence_ids: [],
					diagnosis: "",
					next_actions: [],
				},
			],
		},
		matchThemeId,
		"zh-CN",
	);
	expect(derived).toHaveLength(1);
	expect(derived[0]?.name).toBe("Python");
	expect(derived[0]?.domain_keys).toEqual(["programming.python", "python"]);

	renderPanel();
	// Clicking Hero direction chip jumps directly to Knowledge tab filtered to that direction
	fireEvent.click(screen.getByRole("button", { name: "Python 基础" }));
	expect(screen.getByRole("tab", { name: /profile\.tabs\.knowledge/ }).getAttribute("aria-selected")).toBe("true");
	expect(screen.getByText("Python 基础语法")).toBeTruthy();
	expect(screen.queryByText("cet4")).toBeNull();
});

it("shows direction totals before filtering and keeps search and mastery filters when switching", () => {
	seedProfile();
	renderPanel();
	fireEvent.click(screen.getByRole("tab", { name: /profile\.tabs\.knowledge/ }));
	const scopes = within(screen.getByRole("group", { name: "profile.knowledge.directions" }));
	const all = scopes.getByRole("button", { name: /profile\.bioEditor\.allDirections/, pressed: true });
	expect(all.textContent).toContain("profile.knowledge.countSummary: 2");
	const english = scopes.getByRole("button", { name: /英语词汇/ });
	const python = scopes.getByRole("button", { name: /Python 基础/ });
	fireEvent.click(english);
	expect(english.getAttribute("aria-pressed")).toBe("true");
	expect(screen.queryByText("Python 基础语法")).toBeNull();
	const search = screen.getByRole("textbox");
	fireEvent.change(search, { target: { value: "cet" } });
	fireEvent.click(screen.getByRole("button", { name: "profile.knowledge.filterWeak" }));
	fireEvent.click(python);
	expect(python.textContent).toContain("profile.knowledge.countSummary: 1");
	expect(search).toHaveProperty("value", "cet");
	expect(screen.getByRole("button", { name: "profile.knowledge.filterWeak", pressed: true })).toBeTruthy();
	expect(screen.getByText("profile.knowledge.emptyFiltered")).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: "profile.knowledge.clearFilters" }));
	expect(all.getAttribute("aria-pressed")).toBe("true");
	expect(search).toHaveProperty("value", "");
	expect(screen.getByText("cet4")).toBeTruthy();
	expect(screen.getByText("Python 基础语法")).toBeTruthy();
});

it("matches subject artwork for Physics even without an explicit learning direction", () => {
	seedProfile();
	const profile = useLearnerStore.getState().profile!;
	const physics = { ...profile.knowledge_states[0], concept_id: "force", concept_name: "牛顿定律", domain: "Physics" };
	useLearnerStore.setState({ profile: { ...profile, knowledge_states: [...profile.knowledge_states, physics] } });
	renderPanel();
	fireEvent.click(screen.getByRole("tab", { name: /profile\.tabs\.knowledge/ }));
	const scopes = within(screen.getByRole("group", { name: "profile.knowledge.directions" }));
	const card = scopes.getByRole("button", { name: /Physics/ });
	expect(card.querySelector("img")?.getAttribute("src")).toBe("/learner-themes/physics.svg");
	expect(scopes.getByRole("button", { name: /Python 基础/ }).querySelector("img")?.getAttribute("src")).toBe("/learner-themes/code.svg");
	fireEvent.click(card);
	expect(screen.getByText("牛顿定律")).toBeTruthy();
	expect(screen.queryByText("Python 基础语法")).toBeNull();
	expect(screen.queryByRole("button", { name: "profile.bioEditor.addDirection" })).toBeNull();
});

it("keeps a selected direction visible when collapsed and exposes uncovered domains separately", () => {
	seedProfile();
	const profile = useLearnerStore.getState().profile!;
	const [python, english] = profile.directions!;
	useLearnerStore.setState({ profile: {
		...profile,
		directions: [
			python,
			{ ...english, active: false },
			...["微积分", "线性代数", "深度学习"].map((name) => ({
				...python, name, direction_id: name, domain_keys: [], theme_id: "math",
			})),
		],
	} });
	renderPanel();
	fireEvent.click(screen.getByRole("tab", { name: /profile\.tabs\.knowledge/ }));
	const scopes = within(screen.getByRole("group", { name: "profile.knowledge.directions" }));
	const expand = screen.getByRole("button", { name: /profile\.knowledge\.showScopes/, expanded: false });
	fireEvent.click(expand);
	expect(scopes.queryByRole("button", { name: /英语词汇/ })).toBeNull();
	fireEvent.click(scopes.getByRole("button", { name: /英语 · 词汇/ }));
	expect(screen.getByText("cet4")).toBeTruthy();
	expect(screen.queryByRole("button", { name: "profile.bioEditor.addDirection" })).toBeNull();
	fireEvent.click(scopes.getByRole("button", { name: /深度学习/ }));
	fireEvent.click(expand);
	expect(scopes.getByRole("button", { name: /深度学习/, pressed: true }).textContent).toContain("profile.knowledge.countSummary: 0");
	expect(screen.getByText("profile.knowledge.emptyDirection: 深度学习")).toBeTruthy();
	expect(screen.getByRole("button", { name: "profile.bioEditor.addDirection" })).toBeTruthy();
});

it("edits a direction from its knowledge view and keeps its summary independent of global history", async () => {
	seedProfile();
	const profile = useLearnerStore.getState().profile!;
	const deepLearning = {
		direction_id: "dir_dl",
		name: "深度学习",
		theme_id: "ai",
		active: true,
		domain_keys: ["deep_learning"],
		preferences: { explanation_style: ["visual"] },
		updated_at: profile.updated_at,
	};
	const save = vi.fn(async (patch: LearnerProfilePatchInput) => {
		useLearnerStore.setState((s) => ({ profile: { ...s.profile!, ...patch } }));
	});
	useLearnerStore.setState({
		profile: { ...profile, directions: [deepLearning, ...profile.directions!] },
		patchProfile: save,
	});
	renderPanel();
	fireEvent.click(screen.getByRole("button", { name: deepLearning.name }));
	fireEvent.click(screen.getByRole("button", { name: "profile.bioEditor.addDirection" }));
	const dialog = within(await screen.findByRole("dialog", { name: "profile.bioEditor.dialogTitle" }));
	const text = "用矩阵推导理解反向传播。";
	fireEvent.change(dialog.getByRole("textbox"), { target: { value: text } });
	fireEvent.click(dialog.getByRole("button", { name: "profile.bioEditor.global" }));
	expect(dialog.getByLabelText("profile.bioEditor.summaryLabel")).toHaveProperty("value", profile.profile_summary);
	fireEvent.click(dialog.getByRole("button", { name: deepLearning.name }));
	expect(dialog.getByDisplayValue(text)).toBeTruthy();
	fireEvent.click(dialog.getByRole("button", { name: "profile.bioEditor.saveProfile" }));
	await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	expect(save.mock.calls[0][0]).not.toHaveProperty("profile_summary");
	expect(save.mock.calls[0][0].directions).toEqual([
		{ ...deepLearning, summary: text, updated_at: expect.any(String) },
		...profile.directions!,
	]);
	expect(screen.getByText(text)).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: "profile.bioEditor.editDirection" }));
	fireEvent.change(await screen.findByDisplayValue(text), { target: { value: "" } });
	fireEvent.click(screen.getByRole("button", { name: "profile.bioEditor.saveProfile" }));
	await waitFor(() => expect(screen.getByRole("button", { name: "profile.bioEditor.addDirection" })).toBeTruthy());
	expect(save.mock.calls[1][0].directions?.[0].summary).toBeUndefined();
});

it("previews scoped AI suggestions and restores a draft after removing and reactivating its direction", async () => {
	seedProfile();
	const generate = vi.spyOn(learnerApi, "generateLearnerSummary").mockResolvedValue("练习词汇的语境辨析。");
	const save = vi.fn(async (_patch: LearnerProfilePatchInput) => {});
	useLearnerStore.setState({ patchProfile: save });
	renderPanel();
	fireEvent.click(screen.getByRole("button", { name: "profile.title" }));
	const dialog = within(await screen.findByRole("dialog", { name: "profile.bioEditor.dialogTitle" }));
	const select = (name: string) => fireEvent.click(dialog.getByRole("button", { name }));
	select("英语词汇");
	fireEvent.change(dialog.getByRole("textbox"), { target: { value: "听写高频词。" } });
	select("profile.bioEditor.generateSummary");
	await dialog.findByText("练习词汇的语境辨析。");
	expect(generate).toHaveBeenCalledWith("英语词汇");
	expect(dialog.getByDisplayValue("听写高频词。")).toBeTruthy();
	select("profile.bioEditor.applySuggestion");
	expect(dialog.getByDisplayValue("练习词汇的语境辨析。")).toBeTruthy();
	select("profile.bioEditor.restoreOriginal");
	select("profile.directions.manage");
	select("common.remove 英语词汇");
	select("英语词汇");
	expect(dialog.getByDisplayValue("听写高频词。")).toBeTruthy();
	select("profile.bioEditor.saveProfile");
	await waitFor(() => expect(save).toHaveBeenCalledOnce());
	expect(save.mock.calls[0][0].directions?.[1]).toMatchObject({
		direction_id: "dir_en", active: true, summary: "听写高频词。",
	});
});

it("edits dimension-level per-direction preferences in single-layer PreferencesDialog without overwriting inherited dimensions", async () => {
	seedProfile();
	const patchProfileSpy = vi.fn<(patch: LearnerProfilePatchInput) => Promise<void>>(
		async () => undefined,
	);
	useLearnerStore.setState({ patchProfile: patchProfileSpy });

	renderPanel();
	// Open single-layer PreferencesDialog from the bottom preferences section
	fireEvent.click(screen.getByRole("button", { name: "profile.prefDialog.editAction" }));

	const dialog = await screen.findByRole("dialog", { name: "profile.sections.preferences" });
	// Switch top scope bar to "Python 基础"
	fireEvent.click(within(dialog).getByRole("tab", { name: /Python 基础/ }));
	expect(within(dialog).getAllByText("profile.prefDialog.inheritingShort").length).toBe(4);

	// Click "代码优先" directly on the flat sheet (no nested category sub-page)
	fireEvent.click(within(dialog).getByRole("button", { name: "代码优先" }));
	expect(within(dialog).getByText("profile.prefDialog.customizedBadge")).toBeTruthy();

	fireEvent.click(within(dialog).getByRole("button", { name: "profile.prefDialog.savePreferences" }));

	await waitFor(() => {
		expect(patchProfileSpy).toHaveBeenCalledTimes(1);
	});
	const payload = patchProfileSpy.mock.calls[0]?.[0];
	const pythonDir = payload?.directions?.find((d) => d.name === "Python 基础");
	// Only explanation_style is overridden; other dimensions remain unset to inherit Global
	expect(pythonDir?.preferences).toEqual({ explanation_style: ["code_first"] });
});

it("closes BioEditorDialog and PreferencesDialog immediately when unmodified and shows secondary confirm dialog when dirty", async () => {
	seedProfile();
	const patchProfileSpy = vi.fn<(patch: LearnerProfilePatchInput) => Promise<void>>(
		async () => undefined,
	);
	useLearnerStore.setState((s) => ({
		patchProfile: patchProfileSpy,
		profile: s.profile
			? {
				...s.profile,
				profile_summary: "正在夯实 Python 基础。\n最近记录：完成一次复习（review_completed，2026-12-01）",
			}
			: null,
	}));
	renderPanel();

	// Open single-layer BioEditorDialog via Hero heading
	fireEvent.click(screen.getByRole("button", { name: "profile.title" }));
	let dialog = await screen.findByRole("dialog", { name: "profile.bioEditor.dialogTitle" });

	// Unified single summary textarea enforces 160-char cap with live counter (no split headline field)
	const summaryInput = within(dialog).getByLabelText("profile.bioEditor.summaryLabel");
	expect(summaryInput.tagName).toBe("TEXTAREA");
	expect(summaryInput.getAttribute("maxlength")).toBe("160");
	expect(within(dialog).getByText(`${"正在夯实 Python 基础。".length} / 160`)).toBeTruthy();

	// Closing unmodified BioEditorDialog closes immediately
	fireEvent.click(within(dialog).getByRole("button", { name: "common.close" }));
	await waitFor(() => {
		expect(screen.queryByRole("dialog", { name: "profile.bioEditor.dialogTitle" })).toBeNull();
	});

	// Re-open BioEditorDialog, edit summary, verify save preserves raw record lines
	fireEvent.click(screen.getByRole("button", { name: "profile.title" }));
	dialog = await screen.findByRole("dialog", { name: "profile.bioEditor.dialogTitle" });
	const updatedBio = "主攻 Python 语法与英语高频词。";
	fireEvent.change(within(dialog).getByLabelText("profile.bioEditor.summaryLabel"), {
		target: { value: updatedBio },
	});
	expect(within(dialog).getByText(`${updatedBio.length} / 160`)).toBeTruthy();
	fireEvent.click(within(dialog).getByRole("button", { name: "profile.bioEditor.saveProfile" }));
	await waitFor(() => {
		expect(patchProfileSpy).toHaveBeenCalledTimes(1);
	});
	expect(patchProfileSpy.mock.calls[0]?.[0]?.profile_summary).toBe(
		`${updatedBio}\n最近记录：完成一次复习（review_completed，2026-12-01）`,
	);

	// Open PreferencesDialog, switch scope without editing, close immediately
	fireEvent.click(screen.getByRole("button", { name: "profile.prefDialog.editAction" }));
	dialog = await screen.findByRole("dialog", { name: "profile.sections.preferences" });
	fireEvent.click(within(dialog).getByRole("tab", { name: /Python 基础/ }));
	fireEvent.click(within(dialog).getByRole("button", { name: "common.close" }));
	await waitFor(() => {
		expect(screen.queryByRole("dialog", { name: "profile.sections.preferences" })).toBeNull();
	});

	// Re-open PreferencesDialog, make a real edit, verify secondary alertdialog appears
	fireEvent.click(screen.getByRole("button", { name: "profile.prefDialog.editAction" }));
	dialog = await screen.findByRole("dialog", { name: "profile.sections.preferences" });
	fireEvent.click(within(dialog).getByRole("tab", { name: /Python 基础/ }));
	fireEvent.click(within(dialog).getByRole("button", { name: "代码优先" }));

	fireEvent.click(within(dialog).getByRole("button", { name: "common.close" }));
	let confirmModal = await screen.findByRole("alertdialog", { name: "profile.bioEditor.discardConfirm" });
	expect(within(confirmModal).getByText("profile.bioEditor.discardDesc")).toBeTruthy();

	// "Keep editing" dismisses only the secondary dialog
	fireEvent.click(within(confirmModal).getByRole("button", { name: "profile.bioEditor.keepEditing" }));
	await waitFor(() => {
		expect(screen.queryByRole("alertdialog")).toBeNull();
	});
	expect(screen.getByRole("dialog", { name: "profile.sections.preferences" })).toBeTruthy();

	// Close again and confirm discard closes PreferencesDialog
	fireEvent.click(within(dialog).getByRole("button", { name: "common.close" }));
	confirmModal = await screen.findByRole("alertdialog", { name: "profile.bioEditor.discardConfirm" });
	fireEvent.click(within(confirmModal).getByRole("button", { name: "profile.bioEditor.discard" }));
	await waitFor(() => {
		expect(screen.queryByRole("dialog", { name: "profile.sections.preferences" })).toBeNull();
	});
});

it("randomly switches hero illustration across active learning directions on each visit and avoids repeats", async () => {
	expect(pickRandomHeroTheme([], null, () => 0.5)).toBe("general");
	expect(pickRandomHeroTheme(["general", "ai"], null, () => 0)).toBe("ai");
	expect(pickRandomHeroTheme(["ai", "code"], "ai", () => 0)).toBe("code");
	expect(pickRandomHeroTheme(["ai", "code"], "code", () => 0.99)).toBe("ai");

	seedProfile();
	useLearnerStore.setState((s) => ({
		profile: s.profile ? { ...s.profile, hero_theme_id: undefined } : null,
	}));

	const first = renderPanel();
	// Auto mode with 2 distinct subjects stacks both illustrations (primary first in DOM)
	expect(first.container.querySelector("[data-hero-stack]")?.getAttribute("data-hero-stack")).toBe("2");
	const firstSrc = first.container.querySelector('img[src*="/learner-themes/"]')?.getAttribute("src");
	expect(["/learner-themes/code.svg", "/learner-themes/language.svg"]).toContain(firstSrc);
	first.unmount();

	const second = renderPanel();
	const secondSrc = second.container.querySelector('img[src*="/learner-themes/"]')?.getAttribute("src");
	expect(["/learner-themes/code.svg", "/learner-themes/language.svg"]).toContain(secondSrc);
	expect(secondSrc).not.toBe(firstSrc);

	// ThemePickerDialog lets the user switch back to auto mode ("")
	const patchHeroThemeSpy = vi.fn(async (_themeId: string) => undefined);
	useLearnerStore.setState({ patchHeroTheme: patchHeroThemeSpy });
	fireEvent.click(screen.getByRole("button", { name: "profile.themePicker.switchAction" }));
	const picker = await screen.findByRole("dialog", { name: "profile.themePicker.title" });
	fireEvent.click(within(picker).getByRole("button", { name: /profile\.themePicker\.autoTitle/ }));
	expect(patchHeroThemeSpy).toHaveBeenCalledWith("");
});

it("animates goal completion feedback, syncs status text, centers the checkbox, and rolls back cleanly on error", async () => {
	seedProfile();
	const patchGoalSpy = vi
		.fn<(goalId: string, patch: Partial<LearningGoal>) => Promise<void>>()
		.mockRejectedValueOnce(new Error("network failed"))
		.mockImplementationOnce(async (goalId, patch) => {
			useLearnerStore.setState((s) => ({
				profile: s.profile
					? {
						...s.profile,
						goals: s.profile.goals.map((g) =>
							g.goal_id === goalId ? { ...g, status: patch.status ?? g.status } : g,
						),
					}
					: null,
			}));
		});
	useLearnerStore.setState({ patchGoal: patchGoalSpy });

	renderPanel();
	fireEvent.click(screen.getByRole("tab", { name: /profile\.tabs\.goals/ }));

	const row = document.querySelector<HTMLElement>('[data-goal-row="goal_1"]')!;
	expect(row).not.toBeNull();
	expect(row.className).toContain("items-center");
	expect(row.className).toContain("rounded-xl");

	const completeBtn = within(row).getByRole("button", { name: "profile.goals.markComplete" });
	expect(completeBtn.getAttribute("aria-pressed")).toBe("false");
	expect(within(row).getByText("profile.goals.statusOptions.active")).toBeTruthy();

	// Clicking immediately updates check + status label together (no green check + active contradiction)
	fireEvent.click(completeBtn);
	expect(completeBtn.getAttribute("aria-pressed")).toBe("true");
	expect(within(row).getByText("profile.goals.statusOptions.completed")).toBeTruthy();
	expect(within(row).queryByText("profile.goals.statusOptions.active")).toBeNull();

	// First PATCH rejects -> row rolls back cleanly instead of freezing in completing state
	await waitFor(
		() => {
			expect(patchGoalSpy).toHaveBeenCalledTimes(1);
			expect(completeBtn.getAttribute("aria-pressed")).toBe("false");
			expect(within(row).getByText("profile.goals.statusOptions.active")).toBeTruthy();
		},
		{ timeout: 1000 },
	);

	// Retrying succeeds and commits completed state
	fireEvent.click(completeBtn);
	await waitFor(
		() => {
			expect(patchGoalSpy).toHaveBeenCalledTimes(2);
			expect(patchGoalSpy).toHaveBeenLastCalledWith("goal_1", { status: "completed" });
			expect(completeBtn.getAttribute("aria-pressed")).toBe("true");
			expect(within(row).getByText("profile.goals.statusOptions.completed")).toBeTruthy();
		},
		{ timeout: 1000 },
	);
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

it("formats minimalist HeroBanner headlines, caps multi-direction stacks at 3, and truncates long bios at sentence boundaries", () => {
	const longBio =
		"我正在系统打牢 Python 基础语法并练习英语四级词汇。偏好先理解原理再通过小步练习和即时反馈来巩固核心概念。后续会把这套方法拓展到深度学习和前端工程。";
	let measuredText = "";
	const fakeMeasure = {
		get textContent() {
			return measuredText;
		},
		set textContent(v: string) {
			measuredText = v;
		},
		get offsetHeight() {
			// Simulate ~28 chars per line at 23px line-height (2 lines = 46px).
			return Math.ceil(measuredText.length / 28) * 23;
		},
		style: {},
	} as unknown as HTMLElement;
	const origGetComputedStyle = window.getComputedStyle;
	window.getComputedStyle = vi.fn(() => ({ lineHeight: "23px" }) as CSSStyleDeclaration);
	try {
		const excerpt = computeSmartExcerpt(longBio, fakeMeasure, 2);
		expect(excerpt).toBe("我正在系统打牢 Python 基础语法并练习英语四级词汇。");
	} finally {
		window.getComputedStyle = origGetComputedStyle;
	}

	const fourDirs = [
		{ direction_id: "d1", name: "Python", theme_id: "code", active: true, updated_at: "2026-12-01T00:00:00.000Z" },
		{ direction_id: "d2", name: "英语词汇", theme_id: "language", active: true, updated_at: "2026-12-01T00:00:00.000Z" },
		{ direction_id: "d3", name: "线性代数", theme_id: "math", active: true, updated_at: "2026-12-01T00:00:00.000Z" },
		{ direction_id: "d4", name: "机器学习", theme_id: "ai", active: true, updated_at: "2026-12-01T00:00:00.000Z" },
	];

	const { container, rerender } = render(
		<TooltipProvider>
			<HeroBanner
				bio="简短简介。"
				heroThemeId="code"
				isAutoHeroTheme={true}
				activeDirections={fourDirs}
				activeGoals={[]}
				dueCount={2}
				openMisconceptionsCount={1}
				onOpenBioEditor={vi.fn()}
				onOpenThemePicker={vi.fn()}
				onSelectDirection={vi.fn()}
				onNavigateDue={vi.fn()}
				onScrollMisconceptions={vi.fn()}
				onNavigateGoals={vi.fn()}
			/>
		</TooltipProvider>,
	);

	expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("profile.overview.heroStudyingCount: 4");
	expect(container.querySelector("[data-hero-stack]")?.getAttribute("data-hero-stack")).toBe("3");
	const stackImgs = Array.from(container.querySelectorAll('[data-hero-stack] img[src*="/learner-themes/"]')).map(
		(img) => img.getAttribute("src"),
	);
	expect(stackImgs).toHaveLength(3);
	expect(new Set(stackImgs).size).toBe(3);
	expect(stackImgs[0]).toBe("/learner-themes/code.svg");

	// Single short direction shows its name; long (>17 chars) falls back to count=1
	rerender(
		<TooltipProvider>
			<HeroBanner
				bio="简短简介。"
				heroThemeId="code"
				isAutoHeroTheme={true}
				activeDirections={[fourDirs[0]]}
				activeGoals={[]}
				dueCount={0}
				openMisconceptionsCount={0}
				onOpenBioEditor={vi.fn()}
				onOpenThemePicker={vi.fn()}
				onSelectDirection={vi.fn()}
				onNavigateDue={vi.fn()}
				onScrollMisconceptions={vi.fn()}
				onNavigateGoals={vi.fn()}
			/>
		</TooltipProvider>,
	);
	expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("profile.overview.heroStudyingSingle: Python");
	expect(container.querySelector("[data-hero-stack]")).toBeNull();

	rerender(
		<TooltipProvider>
			<HeroBanner
				bio="简短简介。"
				heroThemeId="code"
				isAutoHeroTheme={true}
				activeDirections={[{ ...fourDirs[0], name: "这是一个非常非常长的自定义学习方向名称超过十七字" }]}
				activeGoals={[]}
				dueCount={0}
				openMisconceptionsCount={0}
				onOpenBioEditor={vi.fn()}
				onOpenThemePicker={vi.fn()}
				onSelectDirection={vi.fn()}
				onNavigateDue={vi.fn()}
				onScrollMisconceptions={vi.fn()}
				onNavigateGoals={vi.fn()}
			/>
		</TooltipProvider>,
	);
	expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("profile.overview.heroStudyingCount: 1");

	// Two active directions sharing the same theme_id (e.g. Python + 前端 -> "code") still
	// render 2 labeled direction cards in auto mode and keep the theme-picker click target.
	const onOpenThemePicker = vi.fn();
	const twoSameThemeDirs = [
		{ direction_id: "d_py", name: "Python", theme_id: "code", active: true, updated_at: "2026-12-01T00:00:00.000Z" },
		{ direction_id: "d_fe", name: "前端", theme_id: "code", active: true, updated_at: "2026-12-01T00:00:00.000Z" },
	];
	rerender(
		<TooltipProvider>
			<HeroBanner
				bio="简短简介。"
				heroThemeId="code"
				isAutoHeroTheme={true}
				activeDirections={twoSameThemeDirs}
				activeGoals={[]}
				dueCount={15}
				openMisconceptionsCount={8}
				onOpenBioEditor={vi.fn()}
				onOpenThemePicker={onOpenThemePicker}
				onSelectDirection={vi.fn()}
				onNavigateDue={vi.fn()}
				onScrollMisconceptions={vi.fn()}
				onNavigateGoals={vi.fn()}
			/>
		</TooltipProvider>,
	);
	const sameThemeStack = container.querySelector<HTMLElement>("[data-hero-stack]");
	expect(sameThemeStack?.getAttribute("data-hero-stack")).toBe("2");
	const stackCards = Array.from(container.querySelectorAll<HTMLElement>("[data-hero-stack-card]"));
	expect(stackCards.map((el) => el.getAttribute("data-hero-stack-card"))).toEqual(["d_py", "d_fe"]);
	expect(stackCards.map((el) => el.textContent?.trim())).toEqual(["Python", "前端"]);
	fireEvent.click(screen.getByRole("button", { name: "profile.themePicker.switchAction" }));
	expect(onOpenThemePicker).toHaveBeenCalledTimes(1);

	// Fixed theme mode never stacks even with 2 active directions.
	rerender(
		<TooltipProvider>
			<HeroBanner
				bio="简短简介。"
				heroThemeId="code"
				isAutoHeroTheme={false}
				activeDirections={twoSameThemeDirs}
				activeGoals={[]}
				dueCount={15}
				openMisconceptionsCount={8}
				onOpenBioEditor={vi.fn()}
				onOpenThemePicker={onOpenThemePicker}
				onSelectDirection={vi.fn()}
				onNavigateDue={vi.fn()}
				onScrollMisconceptions={vi.fn()}
				onNavigateGoals={vi.fn()}
			/>
		</TooltipProvider>,
	);
	expect(container.querySelector("[data-hero-stack]")).toBeNull();
});
