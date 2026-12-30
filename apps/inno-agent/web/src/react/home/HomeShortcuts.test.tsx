import { readFile } from "node:fs/promises";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { TooltipProvider, clearNotices, NoticeHost } from "../ui/index.js";
import { useHomeQuickSkillsStore } from "../../stores/home-quick-skills-store.js";
import { useHomeShortcutsStore } from "../../stores/home-shortcuts-store.js";
import { useJobsStore } from "../../stores/jobs-store.js";
import { useSessionsStore } from "../../stores/sessions-store.js";
import { useSkillsStore } from "../../stores/skills-store.js";
import {
	HOME_BRIEF_COLLAPSED_STORAGE_KEY,
	HOME_BRIEF_DISPLAY_MODE_STORAGE_KEY,
	writeHomeBriefDisplayMode,
} from "./home-brief-prefs.js";
import { HomeShortcuts } from "./HomeShortcuts.js";
import { SkillQuickBar } from "./SkillQuickBar.js";
import { useChatStore } from "../../stores/chat-store.js";
import { getWorkspacePrivateSkillLabel, rememberComposerSkillLabel, setWorkspacePrivateSkillLabels } from "../../stores/workspace-store-helpers.js";
import { resolveSkillDisplayLabel } from "../../i18n/skill-descriptions.js";
import { slotChar } from "../chat/smart-input/rules.js";
import { useSkillQuickPrompt } from "../chat/composer/useSkillQuickPrompt.js";
import type { ScheduledJob } from "../../types/jobs.js";
import type { WorkspaceMeta } from "../../api/workspaces.js";

const mockCreateJob = vi.fn();
const mockCompleteReminder = vi.fn();
const mockUndoCompleteReminder = vi.fn();
const mockUpdateSessionName = vi.fn();
const mockListWorkspacePrivateSkills = vi.fn(async (..._args: unknown[]) => []);
const mockSaveHomeQuickSkills = vi.fn(async (..._args: unknown[]) => ({}));

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));
vi.mock("../terminal/TerminalDrawer.js", () => ({ TerminalDrawer: () => null }));
vi.mock("../../api/jobs.js", () => ({
	listJobs: vi.fn(async () => []),
	createJob: (...args: unknown[]) => mockCreateJob(...args),
	updateJob: vi.fn(),
	deleteJob: vi.fn(),
	streamJobRun: vi.fn(),
	completeReminder: (...args: unknown[]) => mockCompleteReminder(...args),
	undoCompleteReminder: (...args: unknown[]) => mockUndoCompleteReminder(...args),
}));
vi.mock("../../api/sessions.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../api/sessions.js")>();
	return {
		...actual,
		updateSessionName: (...args: unknown[]) => mockUpdateSessionName(...args),
	};
});
vi.mock("../../api/workspace.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../api/workspace.js")>();
	return {
		...actual,
		listWorkspacePrivateSkills: (...args: unknown[]) => mockListWorkspacePrivateSkills(...args),
	};
});
vi.mock("../../api/settings.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../api/settings.js")>();
	return {
		...actual,
		saveHomeQuickSkills: (...args: unknown[]) => mockSaveHomeQuickSkills(...args),
		syncHomeQuickSkillsMap: vi.fn(async () => ({})),
	};
});

beforeAll(() => {
	if (!HTMLDialogElement.prototype.showModal) {
		HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
		HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
	}
});

afterEach(() => {
	cleanup();
	clearNotices();
	vi.clearAllMocks();
	window.localStorage.clear();
	delete document.documentElement.dataset.theme;
	useHomeShortcutsStore.getState().update([]);
	useHomeQuickSkillsStore.setState({ byWorkspace: {} });
	useSessionsStore.setState(useSessionsStore.getInitialState(), true);
	useJobsStore.setState(useJobsStore.getInitialState(), true);
	useSkillsStore.setState(useSkillsStore.getInitialState(), true);
});

const SAMPLE_WORKSPACES: WorkspaceMeta[] = [
	{
		id: "ws-1",
		name: "五年级数学备课",
		purpose: "分数的意义与课堂活动设计",
		relPath: "ws-1",
		createdAt: "2026-10-01T00:00:00Z",
		updatedAt: "2026-10-02T00:00:00Z",
		isTemp: false,
		sessionIds: ["sess-1"],
		skillNames: ["k12-lesson-planning", "pptx"],
		skillScope: "selected",
	},
	{
		id: "ws-2",
		name: "教研论文写作",
		purpose: "文献检索与定量分析",
		relPath: "ws-2",
		createdAt: "2026-10-01T00:00:00Z",
		updatedAt: "2026-10-02T00:00:00Z",
		isTemp: false,
		sessionIds: ["sess-2"],
	},
];

function makeReminderJob(overrides: Partial<ScheduledJob> = {}): ScheduledJob {
	const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
	return {
		id: "job-1",
		name: "提交月度教研计划",
		cron: "0 9 * * *",
		timezone: "Asia/Shanghai",
		enabled: true,
		taskType: "push_reminder",
		prompt: "提交月度教研计划并同步摘要",
		nextRunAt: tomorrow,
		createdAt: "2026-10-01T00:00:00Z",
		updatedAt: "2026-10-01T00:00:00Z",
		...overrides,
	};
}

describe("Welcome layer boundaries", () => {
	it("keeps ChatWelcome and ChatComposer free of direct store imports", async () => {
		const welcomeTsx = await readFile("apps/inno-agent/web/src/react/chat/ChatWelcome.tsx", "utf8");
		const composerTsx = await readFile("apps/inno-agent/web/src/react/chat/ChatComposer.tsx", "utf8");
		expect(welcomeTsx).not.toMatch(/from\s+["'][^"']*stores\//);
		expect(composerTsx).not.toMatch(/from\s+["'][^"']*stores\//);
	});
});

describe("SkillQuickBar", () => {
	it("shows up to 4 workspace-enabled skills, searches in More popover, and passes starter prompts", () => {
		useSkillsStore.setState({
			hasLoaded: true,
			skills: [
				{ name: "k12-lesson-planning", description: "Lesson plan", category: "education", enabled: true, hasSkillFile: true },
				{ name: "pptx", description: "Slides", category: "office", enabled: true, hasSkillFile: true },
				{ name: "xlsx", description: "Sheets", category: "office", enabled: true, hasSkillFile: true },
				{ name: "storm-research", description: "Research", category: "research", enabled: true, hasSkillFile: true },
				{ name: "pdf", description: "PDF", category: "office", enabled: true, hasSkillFile: true },
			] as never,
		});
		const onPickSkill = vi.fn();
		const onOpenSkillsPage = vi.fn();

		render(
			<TooltipProvider>
				<SkillQuickBar
					onPickSkill={onPickSkill}
					onOpenSkillsPage={onOpenSkillsPage}
				/>
			</TooltipProvider>,
		);

		const bar = screen.getByRole("region", { name: "home.quickSkills" });
		const pills = within(bar).getAllByRole("button");
		// 4 quick pills + split capsule (More + Manage)
		expect(pills).toHaveLength(6);

		fireEvent.click(pills[0]!);
		expect(onPickSkill).toHaveBeenCalledTimes(1);
		expect(onPickSkill.mock.calls[0]?.[1]).toBeTruthy();

		const moreBtn = screen.getByRole("button", { name: "home.moreSkills" });
		fireEvent.click(moreBtn);
		const searchInput = screen.getByRole("textbox", { name: "home.searchSkills" });
		fireEvent.change(searchInput, { target: { value: "pdf" } });
		expect(screen.queryByText(/storm/i)).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "home.browseSkills" }));
		expect(onOpenSkillsPage).toHaveBeenCalledOnce();
	});

	it("manages per-workspace quick skills: replace, swap, save empty (keeping split pill), restore, and unsaved guard", () => {
		useSkillsStore.setState({
			hasLoaded: true,
			skills: [
				{ name: "k12-lesson-planning", description: "Lesson plan", category: "教学辅导", enabled: true },
				{ name: "pptx", description: "Slides", category: "文档处理", enabled: true },
				{ name: "xlsx", description: "Sheets", category: "文档处理", enabled: true },
				{ name: "storm-research", description: "Research", category: "研究检索", enabled: true },
				{ name: "pdf", description: "PDF", category: "文档处理", enabled: true },
			] as never,
		});
		const ws: WorkspaceMeta = {
			...SAMPLE_WORKSPACES[0]!,
			skillScope: "all",
		};

		render(
			<TooltipProvider>
				<NoticeHost />
				<SkillQuickBar
					workspace={ws}
					onPickSkill={vi.fn()}
					onOpenSkillsPage={vi.fn()}
				/>
			</TooltipProvider>,
		);

		// Open manage dialog via the split pill settings button.
		fireEvent.click(screen.getByRole("button", { name: "home.manageQuickSkills" }));
		const dialog = screen.getByRole("dialog", { name: "home.manageQuickSkills" });

		// Full (4/4): pick an unpinned skill (pdf) to enter incoming-replace mode, then click slot 1.
		const pdfCatalogBtn = within(dialog).getByRole("button", { name: /pdf/i });
		fireEvent.click(pdfCatalogBtn);
		expect(pdfCatalogBtn.getAttribute("data-replace")).toBe("true");
		const slotButtons = within(dialog).getAllByRole("button", { name: "home.quickSkillSlotAria" });
		fireEvent.click(slotButtons[0]!);
		expect(within(dialog).getByRole("button", { name: /pdf/i }).getAttribute("data-picked")).toBe("true");

		// Unsaved close triggers confirmation card; continue editing keeps dialog open.
		fireEvent.click(within(dialog).getByRole("button", { name: "common.cancel" }));
		const alertDialog = within(dialog).getByRole("alertdialog");
		fireEvent.click(within(alertDialog).getByRole("button", { name: "home.continueEditing" }));
		expect(within(dialog).queryByRole("alertdialog")).toBeNull();

		// Remove all 4 slots and save empty list -> home keeps only the split More | Manage capsule.
		for (let i = 0; i < 4; i++) {
			const removeButtons = within(dialog).getAllByRole("button", { name: "home.removeQuickSkillAria" });
			fireEvent.click(removeButtons[0]!);
		}
		fireEvent.click(within(dialog).getByRole("button", { name: "common.save" }));

		expect(useHomeQuickSkillsStore.getState().byWorkspace[ws.id]).toEqual([]);
		expect(mockSaveHomeQuickSkills).toHaveBeenCalledWith(ws.id, []);

		const bar = screen.getByRole("region", { name: "home.quickSkills" });
		expect(within(bar).getAllByRole("button")).toHaveLength(2);
		expect(within(bar).getByRole("button", { name: "home.moreSkills" })).toBeTruthy();
		expect(within(bar).getByRole("button", { name: "home.manageQuickSkills" })).toBeTruthy();

		// Re-open, restore recommended, and save -> persists null and restores 4 pills.
		fireEvent.click(within(bar).getByRole("button", { name: "home.manageQuickSkills" }));
		const reopened = screen.getByRole("dialog", { name: "home.manageQuickSkills" });
		fireEvent.click(within(reopened).getByRole("button", { name: "home.restoreRecommended" }));
		fireEvent.click(within(reopened).getByRole("button", { name: "common.save" }));

		expect(useHomeQuickSkillsStore.getState().byWorkspace[ws.id]).toBeUndefined();
		expect(mockSaveHomeQuickSkills).toHaveBeenLastCalledWith(ws.id, null);
		expect(within(bar).getAllByRole("button")).toHaveLength(6);
	});

	it("merges workspace private skills into quick pills and manage catalog", async () => {
		useSkillsStore.setState({
			hasLoaded: true,
			skills: [
				{ name: "pptx", description: "Slides", category: "文档处理", enabled: true },
			] as never,
		});
		mockListWorkspacePrivateSkills.mockResolvedValueOnce([
			{
				key: "custom-math-helper",
				displayName: "数学私有助手",
				description: "针对本班分数的私有技能",
				icon: "spark",
				format: "dir",
				path: ".skills/custom-math-helper/SKILL.md",
				updatedAt: "2026-10-02T00:00:00Z",
			},
		] as never);
		const onPickSkill = vi.fn();
		const ws: WorkspaceMeta = {
			...SAMPLE_WORKSPACES[0]!,
			skillNames: ["pptx"],
			privateSkillNames: ["custom-math-helper"],
			skillScope: "selected",
		};

		render(
			<TooltipProvider>
				<SkillQuickBar
					workspace={ws}
					onPickSkill={onPickSkill}
					onOpenSkillsPage={vi.fn()}
				/>
			</TooltipProvider>,
		);

		await waitFor(() => {
			expect(screen.getByRole("button", { name: "数学私有助手" })).toBeTruthy();
		});

		fireEvent.click(screen.getByRole("button", { name: "数学私有助手" }));
		expect(onPickSkill).toHaveBeenCalledWith(
			"custom-math-helper",
			expect.stringContaining("数学私有助手"),
		);
		expect(getWorkspacePrivateSkillLabel(ws.id, "custom-math-helper")).toBe("数学私有助手");

		// Private category tab appears in the manager dialog.
		fireEvent.click(screen.getByRole("button", { name: "home.manageQuickSkills" }));
		const dialog = screen.getByRole("dialog", { name: "home.manageQuickSkills" });
		expect(within(dialog).getByRole("button", { name: "home.quickSkillsPrivateCategory" })).toBeTruthy();
	});
});

describe("HomeShortcuts v2 brief dashboard, reminders, and organizer", () => {
	it.each(["light", "dark"])("renders collapsible #brief dashboard cleanly in %s mode and persists collapse state", (theme) => {
		document.documentElement.dataset.theme = theme;
		useJobsStore.setState({ hasLoaded: true, jobs: [] });
		useSkillsStore.setState({ hasLoaded: true, skills: [] });

		render(
			<TooltipProvider>
				<NoticeHost />
				<HomeShortcuts
					workspaces={SAMPLE_WORKSPACES}
					workspacesLoading={false}
					selectedId={null}
					onSelect={vi.fn()}
					onOpenSession={vi.fn()}
					onCreate={vi.fn()}
					onEdit={vi.fn()}
				/>
			</TooltipProvider>,
		);

		const toggleBtn = screen.getByRole("button", { name: "home.expandOverview" });
		expect(toggleBtn.getAttribute("aria-expanded")).toBe("false");
		expect(document.getElementById("home-brief")?.hasAttribute("hidden")).toBe(true);

		// In default "collapsed" mode, manual toggle works for the current mount without overwriting remember state.
		fireEvent.click(toggleBtn);
		expect(document.getElementById("home-brief")?.hasAttribute("hidden")).toBe(false);
		expect(window.localStorage.getItem(HOME_BRIEF_COLLAPSED_STORAGE_KEY)).toBeNull();

		// Switching to "remember" restores persisted state (collapsed by default) and persists manual toggles.
		act(() => {
			writeHomeBriefDisplayMode("remember");
		});
		expect(document.getElementById("home-brief")?.hasAttribute("hidden")).toBe(true);
		fireEvent.click(screen.getByRole("button", { name: "home.expandOverview" }));
		expect(window.localStorage.getItem(HOME_BRIEF_COLLAPSED_STORAGE_KEY)).toBe("0");
		expect(document.getElementById("home-brief")?.hasAttribute("hidden")).toBe(false);

		// Visiting fixed "collapsed" mode and toggling manually must not overwrite saved "remember" state.
		act(() => {
			writeHomeBriefDisplayMode("collapsed");
		});
		expect(document.getElementById("home-brief")?.hasAttribute("hidden")).toBe(true);
		fireEvent.click(screen.getByRole("button", { name: "home.expandOverview" }));
		fireEvent.click(screen.getByRole("button", { name: "home.collapseOverview" }));
		act(() => {
			writeHomeBriefDisplayMode("remember");
		});
		expect(document.getElementById("home-brief")?.hasAttribute("hidden")).toBe(false);

		const collapseBtn = screen.getByRole("button", { name: "home.collapseOverview" });
		expect(collapseBtn.getAttribute("aria-expanded")).toBe("true");
		fireEvent.click(collapseBtn);
		expect(window.localStorage.getItem(HOME_BRIEF_COLLAPSED_STORAGE_KEY)).toBe("1");
		expect(document.getElementById("home-brief")?.hasAttribute("hidden")).toBe(true);
		expect(screen.getByRole("button", { name: "home.expandOverview" }).getAttribute("aria-expanded")).toBe("false");

		act(() => {
			writeHomeBriefDisplayMode("expanded");
		});
		expect(document.getElementById("home-brief")?.hasAttribute("hidden")).toBe(false);

		act(() => {
			writeHomeBriefDisplayMode("hidden");
		});
		expect(document.getElementById("home-brief")).toBeNull();
		expect(screen.queryByRole("button", { name: "home.collapseOverview" })).toBeNull();
		expect(screen.queryByRole("button", { name: "home.expandOverview" })).toBeNull();
	});

	it("renders skeleton cards instead of flashing empty state while sources load on cold start", () => {
		window.localStorage.setItem(HOME_BRIEF_DISPLAY_MODE_STORAGE_KEY, "expanded");
		useHomeShortcutsStore.getState().update([{ key: "workspace:ws-1", size: "standard" }]);
		const { container } = render(
			<TooltipProvider>
				<HomeShortcuts
					workspaces={[]}
					workspacesLoading={true}
					selectedId={null}
					onSelect={vi.fn()}
					onOpenSession={vi.fn()}
					onCreate={vi.fn()}
					onEdit={vi.fn()}
				/>
			</TooltipProvider>,
		);
		expect(container.querySelectorAll('[data-skeleton-card="true"]')).toHaveLength(1);
		expect(container.querySelectorAll('.inno-skeleton[data-skeleton="true"]')).toHaveLength(2);
	});

	it("mounts a bounded history window while keeping distant conversations searchable and reachable", async () => {
		window.localStorage.setItem(HOME_BRIEF_DISPLAY_MODE_STORAGE_KEY, "expanded");
		useJobsStore.setState({ hasLoaded: true, jobs: [] });
		useSkillsStore.setState({ hasLoaded: true, skills: [] });
		const time = "2026-10-20T10:00:00Z";
		useSessionsStore.setState({
			sessions: Array.from({ length: 1000 }, (_, i) => ({
				id: `history-${i}`, name: `历史记录 ${i}`, updatedAt: time, createdAt: time, archived: false,
				messageCount: 1, preview: "", channels: [],
			})),
		});
		const open = vi.fn();
		render(
			<TooltipProvider>
				<HomeShortcuts
					workspaces={SAMPLE_WORKSPACES} workspacesLoading={false} selectedId={null}
					onSelect={vi.fn()} onOpenSession={open} onCreate={vi.fn()} onEdit={vi.fn()}
				/>
			</TooltipProvider>,
		);
		fireEvent.click(screen.getByRole("button", { name: "home.allConversations" }));
		const first = screen.getByText("历史记录 0");
		const list = first.closest(".inno-home-card") as HTMLElement;
		expect(list.querySelectorAll("article").length).toBeLessThan(15);
		expect(screen.queryByText("历史记录 999")).toBeNull();
		fireEvent.scroll(list, { target: { scrollTop: 1000 * 71 - 280 } });
		expect(await screen.findByText("历史记录 999")).toBeTruthy();
		fireEvent.change(screen.getByRole("textbox", { name: "home.searchConversations" }), { target: { value: "记录 501" } });
		fireEvent.click(screen.getByText("历史记录 501"));
		expect(open).toHaveBeenCalledWith("history-501");
	});

	it("renders 3 recent conversations, opens directly on click, searches inline in AllConversationsView, and renames", async () => {
		window.localStorage.setItem(HOME_BRIEF_DISPLAY_MODE_STORAGE_KEY, "expanded");
		useJobsStore.setState({ hasLoaded: true, jobs: [] });
		useSkillsStore.setState({ hasLoaded: true, skills: [] });
		mockUpdateSessionName.mockResolvedValue({
			id: "sess-4",
			name: "第四条重命名",
			updatedAt: "2026-10-17T10:00:00Z",
			createdAt: "2026-10-17T09:00:00Z",
			archived: false,
		});
		useSessionsStore.setState({
			sessions: [
				{ id: "sess-1", name: "五年级分数教案润色", updatedAt: "2026-10-20T10:00:00Z", createdAt: "2026-10-20T09:00:00Z", archived: false },
				{ id: "sess-2", name: "定量分析模型讨论", updatedAt: "2026-10-19T10:00:00Z", createdAt: "2026-10-19T09:00:00Z", archived: false },
				{ id: "sess-3", name: "期末测验分析", updatedAt: "2026-10-18T10:00:00Z", createdAt: "2026-10-18T09:00:00Z", archived: false },
				{ id: "sess-4", name: "第四条历史对话", updatedAt: "2026-10-17T10:00:00Z", createdAt: "2026-10-17T09:00:00Z", archived: false },
				{ id: "sess-arch", name: "已归档会话", updatedAt: "2026-10-25T10:00:00Z", createdAt: "2026-10-25T09:00:00Z", archived: true },
			] as never,
		});
		const onOpenSession = vi.fn();

		render(
			<TooltipProvider>
				<HomeShortcuts
					workspaces={SAMPLE_WORKSPACES}
					workspacesLoading={false}
					selectedId="ws-1"
					onSelect={vi.fn()}
					onOpenSession={onOpenSession}
					onCreate={vi.fn()}
					onEdit={vi.fn()}
				/>
			</TooltipProvider>,
		);

		expect(screen.getByText("五年级分数教案润色")).toBeTruthy();
		expect(screen.queryByText("第四条历史对话")).toBeNull();
		expect(screen.queryByText("已归档会话")).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: /五年级分数教案润色/ }));
		expect(onOpenSession).toHaveBeenCalledWith("sess-1");

		fireEvent.click(screen.getByRole("button", { name: "home.allConversations" }));
		expect(screen.getByText("第四条历史对话")).toBeTruthy();
		const search = screen.getByRole("textbox", { name: "home.searchConversations" });
		fireEvent.change(search, { target: { value: "第四条" } });
		expect(screen.getByText("第四条历史对话")).toBeTruthy();
		expect(screen.queryByText("定量分析模型讨论")).toBeNull();

		const moreButton = screen.getByRole("button", { name: "home.conversationMoreActions" });
		fireEvent.pointerDown(moreButton, { button: 0, ctrlKey: false });
		fireEvent.click(await screen.findByRole("menuitem", { name: "home.renameConversation" }));
		const renameDialog = await screen.findByRole("dialog", { name: "home.renameConversation" });
		const input = within(renameDialog).getByRole("textbox", { name: "home.conversationNamePlaceholder" });
		fireEvent.change(input, { target: { value: "  第四条重命名  " } });
		fireEvent.click(within(renameDialog).getByRole("button", { name: "common.save" }));

		await waitFor(() => {
			expect(mockUpdateSessionName).toHaveBeenCalledWith("sess-4", "第四条重命名", false);
			expect(screen.queryByRole("dialog", { name: "home.renameConversation" })).toBeNull();
			expect(screen.getByText("第四条重命名")).toBeTruthy();
		});
	});

	it("supports 3-slot shortcut pagination across workspace/skill/chat/reminder types and activates skill prompt", () => {
		window.localStorage.setItem(HOME_BRIEF_DISPLAY_MODE_STORAGE_KEY, "expanded");
		useJobsStore.setState({ hasLoaded: true, jobs: [makeReminderJob()] });
		useSkillsStore.setState({
			hasLoaded: true,
			skills: [{ name: "pptx", description: "Slides", category: "office", enabled: true, hasSkillFile: true }] as never,
		});
		useSessionsStore.setState({
			sessions: [
				{ id: "sess-1", name: "课堂导入头脑风暴", updatedAt: "2026-10-20T10:00:00Z", createdAt: "2026-10-20T09:00:00Z", archived: false },
			] as never,
		});
		useHomeShortcutsStore.getState().update([
			{ key: "workspace:ws-1", size: "standard" },
			{ key: "skill:pptx", size: "standard" },
			{ key: "chat:sess-1", size: "standard" },
			{ key: "reminders", size: "wide" },
		]);

		const onSelect = vi.fn();
		const onPickSkill = vi.fn();
		const onOpenSession = vi.fn();

		render(
			<TooltipProvider>
				<HomeShortcuts
					workspaces={SAMPLE_WORKSPACES}
					workspacesLoading={false}
					selectedId={null}
					onSelect={onSelect}
					onOpenSession={onOpenSession}
					onPickSkill={onPickSkill}
					onCreate={vi.fn()}
					onEdit={vi.fn()}
				/>
			</TooltipProvider>,
		);

		fireEvent.click(screen.getByRole("button", { name: "workspace:ws-1".replace("workspace:ws-1", "五年级数学备课") }));
		expect(onSelect).toHaveBeenCalledWith("ws-1");

		fireEvent.click(screen.getByRole("button", { name: /pptx|演示文稿/i }));
		expect(onPickSkill).toHaveBeenCalled();

		fireEvent.click(screen.getByRole("button", { name: "home.nextPage" }));
		expect(screen.getByRole("button", { name: "home.reminders" })).toBeTruthy();
	});

	it("completes a recurring cron reminder (Option A), shows undo notice, and restores snapshot on undo", async () => {
		window.localStorage.setItem(HOME_BRIEF_DISPLAY_MODE_STORAGE_KEY, "expanded");
		const initialJob = makeReminderJob({ id: "job-cron", name: "每周复盘提醒", runAt: null });
		const nextDay = new Date(Date.now() + 2 * 86_400_000).toISOString();
		const snapshot = {
			previousEnabled: true,
			previousNextRunAt: initialJob.nextRunAt ?? null,
			previousLastRunAt: null,
		};
		mockCompleteReminder.mockResolvedValue({
			job: { ...initialJob, enabled: true, nextRunAt: nextDay, lastRunAt: new Date().toISOString() },
			snapshot,
		});
		mockUndoCompleteReminder.mockResolvedValue({ job: initialJob });
		useJobsStore.setState({ hasLoaded: true, jobs: [initialJob] });
		useSkillsStore.setState({ hasLoaded: true, skills: [] });

		render(
			<TooltipProvider>
				<NoticeHost />
				<HomeShortcuts
					workspaces={SAMPLE_WORKSPACES}
					workspacesLoading={false}
					selectedId={null}
					onSelect={vi.fn()}
					onOpenSession={vi.fn()}
					onCreate={vi.fn()}
					onEdit={vi.fn()}
				/>
			</TooltipProvider>,
		);

		const doneBtn = screen.getByRole("button", { name: "home.completeReminderAria" });
		fireEvent.click(doneBtn);

		await waitFor(() => {
			expect(mockCompleteReminder).toHaveBeenCalledWith("job-cron");
		});
		const undoBtn = await screen.findByRole("button", { name: "common.undo" });
		fireEvent.click(undoBtn);

		await waitFor(() => {
			expect(mockUndoCompleteReminder).toHaveBeenCalledWith("job-cron", snapshot);
		});
	});

	it("opens ReminderTimelineDialog, Organizer reordering + undo, and multi-select ShortcutLibraryDialog", async () => {
		window.localStorage.setItem(HOME_BRIEF_DISPLAY_MODE_STORAGE_KEY, "expanded");
		useJobsStore.setState({ hasLoaded: true, jobs: [makeReminderJob()] });
		useSkillsStore.setState({
			hasLoaded: true,
			skills: [{ name: "pptx", description: "Slides", category: "office", enabled: true, hasSkillFile: true }] as never,
		});
		useHomeShortcutsStore.getState().update([
			{ key: "workspace:ws-1", size: "standard" },
			{ key: "workspace:ws-2", size: "standard" },
		]);

		render(
			<TooltipProvider>
				<NoticeHost />
				<HomeShortcuts
					workspaces={SAMPLE_WORKSPACES}
					workspacesLoading={false}
					selectedId={null}
					onSelect={vi.fn()}
					onOpenSession={vi.fn()}
					onCreate={vi.fn()}
					onEdit={vi.fn()}
				/>
			</TooltipProvider>,
		);

		fireEvent.click(screen.getByRole("button", { name: "home.allReminders" }));
		expect(screen.getByRole("dialog", { name: "home.allReminders" })).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "common.close" }));

		fireEvent.click(screen.getByRole("button", { name: "home.manage" }));
		expect(screen.getByText("home.organizerTitle")).toBeTruthy();

		// Reorder ws-2 up into slot 0
		const moveUpButtons = screen.getAllByRole("button", { name: "home.moveCardUpAria" });
		fireEvent.click(moveUpButtons[1]!);
		expect(useHomeShortcutsStore.getState().cards.map((c) => c.key)).toEqual([
			"workspace:ws-2",
			"workspace:ws-1",
		]);

		// Open ShortcutLibraryDialog and multi-select skill:pptx + reminders
		fireEvent.click(screen.getAllByRole("button", { name: "home.addCard" })[0]!);
		const libDialog = screen.getByRole("dialog", { name: "home.addCardDialogTitle" });
		fireEvent.click(within(libDialog).getByRole("button", { name: /home\.reminders/ }));
		fireEvent.click(within(libDialog).getByRole("button", { name: /pptx|演示/i }));
		fireEvent.click(within(libDialog).getByRole("button", { name: "home.addSelectedCountToShelf" }));

		expect(useHomeShortcutsStore.getState().cards.map((c) => c.key)).toContain("reminders");
		expect(useHomeShortcutsStore.getState().cards.map((c) => c.key)).toContain("skill:pptx");

		// Remove card in organizer + undo via NoticeHost
		const removeButtons = screen.getAllByRole("button", { name: "home.removeCardAria" });
		fireEvent.click(removeButtons[0]!);
		expect(useHomeShortcutsStore.getState().cards.map((c) => c.key)).not.toContain("workspace:ws-2");
		fireEvent.click(await screen.findByRole("button", { name: "common.undo" }));
		expect(useHomeShortcutsStore.getState().cards.map((c) => c.key)).toContain("workspace:ws-2");
	});

	it("opens JobFormDialog inline on HomeShortcuts to create and edit reminders without navigating away", async () => {
		window.localStorage.setItem(HOME_BRIEF_DISPLAY_MODE_STORAGE_KEY, "expanded");
		const createdJob = makeReminderJob({ id: "job-created", name: "午休拉伸提醒" });
		mockCreateJob.mockResolvedValue(createdJob);
		useJobsStore.setState({ hasLoaded: true, jobs: [makeReminderJob()] });
		useSkillsStore.setState({ hasLoaded: true, skills: [] });

		render(
			<TooltipProvider>
				<NoticeHost />
				<HomeShortcuts
					workspaces={SAMPLE_WORKSPACES}
					workspacesLoading={false}
					selectedId={null}
					onSelect={vi.fn()}
					onOpenSession={vi.fn()}
					onCreate={vi.fn()}
					onEdit={vi.fn()}
				/>
			</TooltipProvider>,
		);

		// Create reminder inline via + button
		fireEvent.click(screen.getByRole("button", { name: "home.createReminder" }));
		const createDialog = screen.getByRole("dialog", { name: "jobs.form.newTitle" });
		const nameInput = within(createDialog).getByPlaceholderText("jobs.form.namePlaceholder");
		fireEvent.change(nameInput, { target: { value: "午休拉伸提醒" } });
		fireEvent.click(within(createDialog).getByRole("button", { name: "jobs.form.createTask" }));

		await waitFor(() => {
			expect(mockCreateJob).toHaveBeenCalledWith(
				expect.objectContaining({
					name: "午休拉伸提醒",
					taskType: "push_reminder",
					delivery: "in_app",
				}),
			);
		});
		expect(screen.queryByRole("dialog", { name: "jobs.form.newTitle" })).toBeNull();
		expect(screen.getByText("午休拉伸提醒")).toBeTruthy();

		// Open quick action dialog and edit reminder inline
		fireEvent.click(screen.getByRole("button", { name: /午休拉伸提醒/ }));
		fireEvent.click(screen.getByRole("button", { name: "home.editReminder" }));
		const editDialog = screen.getByRole("dialog", { name: "jobs.form.editTitle" });
		expect((within(editDialog).getByPlaceholderText("jobs.form.namePlaceholder") as HTMLInputElement).value).toBe("午休拉伸提醒");
	});

	it("does not replay reminder card animation on mount or when returning from organizer, all conversations, or collapse", () => {
		window.localStorage.setItem(HOME_BRIEF_DISPLAY_MODE_STORAGE_KEY, "expanded");
		useJobsStore.setState({
			hasLoaded: true,
			jobs: [
				makeReminderJob({ id: "job-1", name: "提醒一" }),
				makeReminderJob({ id: "job-2", name: "提醒二", nextRunAt: new Date(Date.now() + 2 * 86_400_000).toISOString() }),
			],
		});
		useSkillsStore.setState({ hasLoaded: true, skills: [] });

		render(
			<TooltipProvider>
				<HomeShortcuts
					workspaces={SAMPLE_WORKSPACES}
					workspacesLoading={false}
					selectedId={null}
					onSelect={vi.fn()}
					onOpenSession={vi.fn()}
					onCreate={vi.fn()}
					onEdit={vi.fn()}
				/>
			</TooltipProvider>,
		);

		const getReminderCard = () => document.querySelector(".inno-task-stack > div");
		const hasAnimClass = (el: Element | null) => Boolean(
			el?.classList.contains("inno-task-card--rise")
			|| el?.classList.contains("inno-task-card--prev")
			|| el?.classList.contains("inno-task-card--next"),
		);

		expect(hasAnimClass(getReminderCard())).toBe(false);

		// Turning reminders plays the transition class and clears it on animation end.
		fireEvent.click(screen.getByRole("button", { name: "home.nextReminder" }));
		expect(getReminderCard()?.classList.contains("inno-task-card--next")).toBe(true);
		// React binds onAnimationEnd to webkitAnimationEnd in jsdom because window.AnimationEvent is absent.
		const animationEndType = "AnimationEvent" in window ? "animationend" : "webkitAnimationEnd";
		const unrelatedEnd = Object.assign(new Event(animationEndType, { bubbles: true }), { animationName: "other" });
		fireEvent(getReminderCard()!, unrelatedEnd);
		expect(getReminderCard()?.classList.contains("inno-task-card--next")).toBe(true);
		const animEnd = Object.assign(new Event(animationEndType, { bubbles: true }), { animationName: "innoTaskTurn" });
		fireEvent(getReminderCard()!, animEnd);
		expect(hasAnimClass(getReminderCard())).toBe(false);

		// Leaving mid-transition and returning must clear the stale transition class.
		fireEvent.click(screen.getByRole("button", { name: "home.nextReminder" }));
		expect(getReminderCard()?.classList.contains("inno-task-card--next")).toBe(true);
		fireEvent.click(screen.getByRole("button", { name: "home.manage" }));
		fireEvent.click(screen.getByRole("button", { name: "home.backToHome" }));
		expect(hasAnimClass(getReminderCard())).toBe(false);

		fireEvent.click(screen.getByRole("button", { name: "home.nextReminder" }));
		fireEvent.click(screen.getByRole("button", { name: "home.allConversations" }));
		fireEvent.click(screen.getByRole("button", { name: "home.backToOverview" }));
		expect(hasAnimClass(getReminderCard())).toBe(false);

		fireEvent.click(screen.getByRole("button", { name: "home.nextReminder" }));
		fireEvent.click(screen.getByRole("button", { name: "home.collapseOverview" }));
		fireEvent.click(screen.getByRole("button", { name: "home.expandOverview" }));
		expect(hasAnimClass(getReminderCard())).toBe(false);
	});
});

describe("useSkillQuickPrompt $skill bubble and starter prompt insertion", () => {
	it("inserts a $skill SmartInput bubble and starter prompt and replaces unmodified previous selection", () => {
		const textarea = document.createElement("textarea");
		const slots: Array<{ id: number; command: string }> = [];
		const insertAgentCommandAsBubble = vi.fn((commandName: string) => {
			const token = `[[${commandName}]]`;
			textarea.value = token;
			textarea.selectionStart = token.length;
			textarea.selectionEnd = token.length;
			const slot = { id: slots.length + 1, command: commandName };
			slots.push(slot);
			return slot;
		});
		const removeSlot = vi.fn((slot: { id: number }) => {
			const idx = slots.findIndex((s) => s.id === slot.id);
			if (idx >= 0) slots.splice(idx, 1);
		});
		const syncNow = vi.fn();
		const engineRef = {
			current: {
				slots,
				insertAgentCommandAsBubble,
				removeSlot,
				syncNow,
			},
		} as unknown as Parameters<typeof useSkillQuickPrompt>[0]["engineRef"];
		const inputRef = { current: textarea };
		const setComposerText = vi.fn((next: string) => {
			textarea.value = next;
		});

		const { result } = renderHook(() =>
			useSkillQuickPrompt({
				inputRef,
				engineRef,
				smartInputEnabled: true,
				allowAgentCommands: true,
				setComposerText,
				setDraftHasContent: vi.fn(),
			}),
		);

		result.current.insertSkillPrompt("pptx", "制作 10 页教学课件");
		expect(insertAgentCommandAsBubble).toHaveBeenCalledWith("skill:pptx", 0, 0);
		expect(textarea.value).toBe("[[skill:pptx]] 制作 10 页教学课件");

		result.current.insertSkillPrompt("storm-research", "深度联网调研");
		expect(removeSlot).toHaveBeenCalledWith(expect.objectContaining({ id: 1, command: "skill:pptx" }));
		expect(insertAgentCommandAsBubble).toHaveBeenCalledWith("skill:storm-research", 0, 0);
		expect(textarea.value).toBe("[[skill:storm-research]] 深度联网调研");
	});

	it("still replaces an unmodified starter draft after token NBSP padding changes on locale switch", () => {
		const textarea = document.createElement("textarea");
		const slots: Array<{ id: number; command: string }> = [];
		const insertAgentCommandAsBubble = vi.fn((commandName: string) => {
			const slot = { id: slots.length + 1, command: commandName };
			slots.push(slot);
			const token = `\u200B{${slotChar(slot.id)}}\u00A0\u00A0\u200B`;
			textarea.value = token;
			textarea.selectionStart = token.length;
			textarea.selectionEnd = token.length;
			return slot;
		});
		const removeSlot = vi.fn((slot: { id: number }) => {
			const idx = slots.findIndex((s) => s.id === slot.id);
			if (idx >= 0) slots.splice(idx, 1);
		});
		const engineRef = {
			current: { slots, insertAgentCommandAsBubble, removeSlot, syncNow: vi.fn() },
		} as unknown as Parameters<typeof useSkillQuickPrompt>[0]["engineRef"];
		const inputRef = { current: textarea };
		const setComposerText = vi.fn((next: string) => { textarea.value = next; });

		const { result } = renderHook(() =>
			useSkillQuickPrompt({
				inputRef,
				engineRef,
				smartInputEnabled: true,
				allowAgentCommands: true,
				setComposerText,
				setDraftHasContent: vi.fn(),
			}),
		);

		result.current.insertSkillPrompt("lesson-plan", "帮我设计教案");
		// Simulate token padding growing after switching Chinese -> English.
		textarea.value = `\u200B{${slotChar(1)}}\u00A0\u00A0\u00A0\u00A0\u00A0\u00A0\u200B 帮我设计教案`;

		result.current.insertSkillPrompt("pptx", "Create slides");
		expect(removeSlot).toHaveBeenCalledWith(expect.objectContaining({ id: 1, command: "skill:lesson-plan" }));
		expect(insertAgentCommandAsBubble).toHaveBeenLastCalledWith("skill:pptx", 0, 0);
		expect(textarea.value).toBe(`\u200B{${slotChar(1)}}\u00A0\u00A0\u200B Create slides`);
	});

	it("consumes pendingComposerSkill as a clean bubble without starter text and waits for engine mount", async () => {
		const textarea = document.createElement("textarea");
		const slots: Array<{ id: number; bubbleType: string; agentCommand: string; word: string }> = [];
		const insertAgentCommandAsBubble = vi.fn((commandName: string, start = 0, end = textarea.value.length) => {
			const slot = { id: slots.length + 1, bubbleType: "agent", agentCommand: commandName, word: `/${commandName}` };
			slots.push(slot);
			const token = `{${slotChar(slot.id)}}`;
			const suffixSpace = end === textarea.value.length && !textarea.value.endsWith(" ") ? " " : "";
			textarea.value = textarea.value.slice(0, start) + token + suffixSpace + textarea.value.slice(end);
			const caret = start + token.length + suffixSpace.length;
			textarea.setSelectionRange(caret, caret);
			return slot;
		});
		const replaceAgentBubbleCommand = vi.fn((slot: { id: number; agentCommand: string; word: string }, commandName: string) => {
			slot.agentCommand = commandName;
			slot.word = `/${commandName}`;
			return slot;
		});
		const engine = {
			slots,
			insertAgentCommandAsBubble,
			replaceAgentBubbleCommand,
			removeSlot: vi.fn(),
			syncNow: vi.fn(),
		};
		const engineRef = { current: null } as unknown as Parameters<typeof useSkillQuickPrompt>[0]["engineRef"];
		const inputRef = { current: textarea };
		const setComposerText = vi.fn((next: string) => { textarea.value = next; });
		const setDraftHasContent = vi.fn();

		const pending = { key: "grade5-prep", displayName: "五年级备课助手" };
		useChatStore.getState().setPendingComposerSkill(pending);

		const rafQueue: FrameRequestCallback[] = [];
		const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
			rafQueue.push(cb);
			return rafQueue.length;
		});
		try {
			renderHook(() =>
				useSkillQuickPrompt({
					inputRef,
					engineRef,
					smartInputEnabled: true,
					allowAgentCommands: true,
					setComposerText,
					setDraftHasContent,
				}),
			);

			// Engine is not yet attached on frame 0, so pending skill must remain queued.
			expect(useChatStore.getState().pendingComposerSkill).toEqual(pending);
			expect(insertAgentCommandAsBubble).not.toHaveBeenCalled();

			engineRef.current = engine as unknown as typeof engineRef.current;
			const firstCb = rafQueue.shift();
			firstCb?.(16);

			expect(useChatStore.getState().pendingComposerSkill).toBeNull();
			expect(insertAgentCommandAsBubble).toHaveBeenCalledWith("skill:grade5-prep", 0, 0);
			expect(textarea.value).toBe(`{${slotChar(1)}} `);
			expect(setDraftHasContent).toHaveBeenCalledWith(true);
			expect(getWorkspacePrivateSkillLabel("ws-other", "grade5-prep")).toBe("五年级备课助手");

			// Subsequent skill click with user-typed text replaces the leading bubble in place.
			textarea.value = `{${slotChar(1)}} 帮我整理试卷`;
			useChatStore.getState().setPendingComposerSkill({ key: "class-exam-review" });
			await vi.waitFor(() => expect(replaceAgentBubbleCommand).toHaveBeenCalledTimes(1));
			expect(replaceAgentBubbleCommand).toHaveBeenCalledWith(
				expect.objectContaining({ id: 1, agentCommand: "skill:class-exam-review" }),
				"skill:class-exam-review",
			);
			expect(textarea.value).toBe(`{${slotChar(1)}} 帮我整理试卷`);
			expect(insertAgentCommandAsBubble).toHaveBeenCalledTimes(1);

			// Explicit prompt from SkillsPanel inserts bubble + prompt text.
			textarea.value = "";
			slots.length = 0;
			useChatStore.getState().setPendingComposerSkill({ key: "pptx", prompt: "做 5 页课件" });
			await vi.waitFor(() => expect(insertAgentCommandAsBubble).toHaveBeenCalledTimes(2));
			expect(textarea.value).toBe(`{${slotChar(1)}} 做 5 页课件`);
		} finally {
			rafSpy.mockRestore();
			useChatStore.getState().setPendingComposerSkill(null);
			rememberComposerSkillLabel("grade5-prep", undefined);
		}
	});

	it("falls back to friendly skill names and prefers workspace-scoped private labels", () => {
		setWorkspacePrivateSkillLabels("ws-label-a", [{ key: "class-exam-review", displayName: "期中讲评助手" }]);
		expect(resolveSkillDisplayLabel("class-exam-review", "class-exam-review", "zh-CN")).toBe("班级试卷讲评");
		expect(resolveSkillDisplayLabel("class-exam-review", getWorkspacePrivateSkillLabel("ws-label-a", "class-exam-review"), "zh-CN")).toBe("期中讲评助手");
		expect(resolveSkillDisplayLabel("custom-slug", "自定义技能", "zh-CN")).toBe("自定义技能");
		setWorkspacePrivateSkillLabels("ws-label-a", []);
	});

	it("clears unmodified quick-skill starters and strips only unavailable bubbles from edited drafts on workspace switch", () => {
		useSkillsStore.setState({
			hasLoaded: true,
			skills: [
				{ name: "pptx", description: "Slides", category: "文档处理", enabled: true },
			] as never,
		});
		const wsClass: WorkspaceMeta = {
			...SAMPLE_WORKSPACES[0]!,
			id: "ws-classroom",
			name: "课堂互动",
			skillScope: "selected",
			skillNames: ["pptx"],
			privateSkillNames: ["classroom-web-gen"],
		};
		const wsLean: WorkspaceMeta = {
			...SAMPLE_WORKSPACES[1]!,
			id: "ws-lean",
			name: "AI4Math Lean 形式化",
			skillScope: "selected",
			skillNames: ["pptx"],
			privateSkillNames: ["lean4-interactive"],
		};
		const workspacesList = [wsClass, wsLean];
		setWorkspacePrivateSkillLabels(wsClass.id, [{ key: "classroom-web-gen", displayName: "课堂网页生成器" }]);

		const textarea = document.createElement("textarea");
		const slots: Array<{ id: number; bubbleType: string; agentCommand: string; word: string }> = [];
		let nextId = 1;
		const insertAgentCommandAsBubble = vi.fn((commandName: string, start = 0, end = textarea.value.length) => {
			const slot = { id: nextId++, bubbleType: "agent", agentCommand: commandName, word: `/${commandName}` };
			slots.push(slot);
			const token = `{${slotChar(slot.id)}}`;
			textarea.value = textarea.value.slice(0, start) + token + textarea.value.slice(end);
			textarea.setSelectionRange(start + token.length, start + token.length);
			return slot;
		});
		const removeSlot = vi.fn((slot: { id: number }) => {
			const idx = slots.findIndex((s) => s.id === slot.id);
			if (idx >= 0) slots.splice(idx, 1);
			textarea.value = textarea.value.replace(`{${slotChar(slot.id)}}`, "");
		});
		const engine = {
			slots,
			insertAgentCommandAsBubble,
			removeSlot,
			syncNow: vi.fn(),
		};
		const engineRef = { current: engine } as unknown as Parameters<typeof useSkillQuickPrompt>[0]["engineRef"];
		const inputRef = { current: textarea };
		const setComposerText = vi.fn((next: string) => { textarea.value = next; });
		const setDraftHasContent = vi.fn();

		render(<NoticeHost />);

		const { result, rerender } = renderHook(
			({ workspaceId }: { workspaceId: string | null }) =>
				useSkillQuickPrompt({
					inputRef,
					engineRef,
					smartInputEnabled: true,
					allowAgentCommands: true,
					workspaceId,
					workspacesList,
					setComposerText,
					setDraftHasContent,
				}),
			{ initialProps: { workspaceId: wsClass.id as string | null } },
		);

		// 1. Unmodified quick-skill starter for a private skill -> switching to a workspace without it clears both bubble & text.
		rememberComposerSkillLabel("classroom-web-gen", "课堂网页生成器");
		act(() => {
			result.current.insertSkillPrompt("classroom-web-gen", "请使用「课堂网页生成器」帮我完成以下任务：");
		});
		expect(slots).toHaveLength(1);
		expect(textarea.value).toContain("课堂网页生成器");

		rerender({ workspaceId: wsLean.id });
		expect(slots).toHaveLength(0);
		expect(textarea.value).toBe("");
		expect(setDraftHasContent).toHaveBeenLastCalledWith(false);
		expect(screen.queryByText("chat.unavailableSkillRemovedNotice")).toBeNull();

		// 2. Shared skill (pptx in both ws-lean & ws-classroom) -> switching preserves both bubble and text.
		act(() => {
			result.current.insertSkillPrompt("pptx", "制作 10 页教学课件");
		});
		expect(slots).toHaveLength(1);
		rerender({ workspaceId: wsClass.id });
		expect(slots).toHaveLength(1);
		expect(textarea.value).toContain("制作 10 页教学课件");

		// 3. User-edited draft with an unavailable private skill -> switching strips only the bubble, keeps user text, and notifies.
		textarea.value = "";
		slots.length = 0;
		rememberComposerSkillLabel("classroom-web-gen", "课堂网页生成器");
		act(() => {
			result.current.insertSkillPrompt("classroom-web-gen", "请使用「课堂网页生成器」帮我完成以下任务：");
		});
		const activeSlotId = slots[0]!.id;
		textarea.value = `{${slotChar(activeSlotId)}} 帮我做一个分数互动游戏`;

		rerender({ workspaceId: null }); // Temp workspace has no private skills from ws-classroom.
		expect(slots).toHaveLength(0);
		expect(textarea.value).toBe("帮我做一个分数互动游戏");
		expect(setDraftHasContent).toHaveBeenLastCalledWith(true);
		expect(screen.getByText("chat.unavailableSkillRemovedNotice")).toBeTruthy();

		setWorkspacePrivateSkillLabels(wsClass.id, []);
	});
});
