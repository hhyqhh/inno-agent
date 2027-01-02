// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SkillsPanel } from "./SkillsPanel.js";
import { renderWithTooltipProvider as render } from "./test-utils.js";
import { useSkillsStore } from "../stores/skills-store.js";
import { useSessionsStore } from "../stores/sessions-store.js";
import { useChatStore } from "../stores/chat-store.js";
import { useAppStore } from "../stores/app-store.js";
import * as skillsApi from "../api/skills.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, fallback?: string | { count?: number; defaultValue?: string }) => {
			if (typeof fallback === "object" && fallback !== null) {
				if (key === "skills.viewAllInCategory" && typeof fallback.count === "number") {
					return `查看全部 ${fallback.count} 项`;
				}
				if (key === "skills.packCount" && typeof fallback.count === "number") {
					return `${fallback.count} 个技能`;
				}
				return fallback.defaultValue ?? key;
			}
			return ({
				"skills.generate": "生成技能",
				"skills.generateDesc": "通过引导或轨迹生成技能",
				"skills.add": "添加",
				"skills.createViaChat": "通过对话创建",
				"skills.createViaChatDesc": "创建个性化技能，将保存在本地",
				"skills.uploadSkill": "上传技能",
				"skills.uploadSkillDesc": "导入技能文件，仅本地化安装",
				"skills.useSkill": "使用",
				"skills.tabs.mine": "我的技能",
				"skills.tabs.library": "技能库",
				"skills.tabs.label": "技能来源",
				"skills.searchPlaceholder": "搜索技能…",
				"skills.uncategorized": "未分类",
				"skills.filterAll": "全部",
				"skills.filterAndSort": "筛选与排序",
				"skills.sortRecommended": "推荐排序",
				"skills.sortNameOption": "名称排序",
				"skills.switchView": "切换视图",
				"skills.viewGrid": "网格视图",
				"skills.viewList": "列表视图",
				"skills.hideInstalled": "隐藏已安装",
				"skills.packsLabel": "专题合集",
				"skills.shuffleFeatured": "换一批",
				"skills.backToAll": "返回全部",
				"skills.packs.lessonPrep.title": "备好一堂课",
				"skills.packs.lessonPrep.subtitle": "从教案到课堂练习",
				"skills.packs.researchPaper.title": "从文献到论文",
				"skills.packs.researchPaper.subtitle": "检索、精读与引用",
				"skills.packs.visualIdeas.title": "让想法可视化",
				"skills.packs.visualIdeas.subtitle": "图解、海报与漫画",
				"skills.packs.quantAnalysis.title": "数据与统计",
				"skills.packs.quantAnalysis.subtitle": "清洗、建模与检验",
				"skills.packs.qualResearch.title": "质性与问卷",
				"skills.packs.qualResearch.subtitle": "访谈、编码与量表",
				"skills.packs.officeDocs.title": "办公与文档",
				"skills.packs.officeDocs.subtitle": "撰写、批注与转换",
				"skills.packs.assessmentLoop.title": "作业与学情",
				"skills.packs.assessmentLoop.subtitle": "批改、诊断与反馈",
				"skills.packs.mathAndOpt.title": "建模与证明",
				"skills.packs.mathAndOpt.subtitle": "数学、求解与形式化",
				"skills.packs.devAndAi.title": "效率与开发",
				"skills.packs.devAndAi.subtitle": "建站、提示词与工具",
				"skills.import": "导入",
				"skills.importing": "导入中…",
				"skills.installed": "已安装",
				"skills.justInstalled": "安装成功",
				"skills.justUpdated": "已更新",
				"skills.updateAvailable": "可更新",
				"skills.updateSkill": "更新",
				"skills.updating": "更新中…",
				"skills.mineEmpty": "暂无技能",
				"skills.mineEmptyDesc": "生成或上传技能",
				"skills.upload": "上传",
				"preview.refresh": "刷新",
			} as Record<string, string>)[key] ?? fallback ?? key;
		},
		i18n: { language: "zh-CN" },
	}),
}));

afterEach(() => {
	cleanup();
	useSkillsStore.setState(useSkillsStore.getInitialState(), true);
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("SkillsPanel generator entry", () => {
	it("starts the guided skill-generator command in the current chat", async () => {
		useSkillsStore.setState({
			load: vi.fn(async () => undefined),
			loadLibrary: vi.fn(async () => undefined),
			skills: [],
			selectedSkill: null,
			isLoading: false,
		});
		const originalSend = useChatStore.getState().send;
		const send = vi.fn().mockResolvedValue(undefined);
		const previousSession = useSessionsStore.getState().currentSessionId;
		const previousPage = useAppStore.getState().page;
		useSessionsStore.setState({ currentSessionId: "current.jsonl" });
		useChatStore.setState({ isSending: false, send });

		try {
			const { getByRole, findByText } = render(<SkillsPanel />);
			fireEvent.pointerDown(getByRole("button", { name: /添加/ }));
			const createItem = await findByText("通过对话创建");
			fireEvent.click(createItem);
			await waitFor(() => expect(send).toHaveBeenCalledWith("/skill-create"));
			expect(useAppStore.getState().page).toBe("chat");
		} finally {
			useChatStore.setState({ send: originalSend });
			useSessionsStore.setState({ currentSessionId: previousSession });
			useAppStore.getState().setPage(previousPage, "none");
		}
	});
});

describe("SkillsPanel friendly descriptions", () => {
	const docxSkill = {
		name: "docx",
		description: "RAW TECHNICAL DESCRIPTION THAT MUST NOT BE SHOWN",
		enabled: true,
		loaded: true,
		filePath: "/skills/docx/SKILL.md",
		size: 2048,
		updatedAt: "2026-01-01T00:00:00.000Z",
		diagnostics: [],
	};
	const friendlyDescription = "创建、读取和编辑 Word 文档，轻松处理报告与正式文稿。";

	it("shows the polished introduction on cards instead of the raw description", () => {
		const selectSkill = vi.fn(async () => undefined);
		useSkillsStore.setState({
			load: vi.fn(async () => undefined),
			loadLibrary: vi.fn(async () => undefined),
			selectSkill,
			skills: [docxSkill],
			selectedSkill: null,
			isLoading: false,
		});

		const { getByRole, getByText, queryByText } = render(<SkillsPanel />);
		expect(getByRole("tab", { name: /技能库/ }).getAttribute("aria-selected")).toBe("true");
		fireEvent.click(getByRole("tab", { name: /我的技能/ }));
		expect(getByText("Word 文档")).toBeTruthy();
		expect(getByText(friendlyDescription)).toBeTruthy();
		expect(queryByText(docxSkill.name)).toBeNull();
		expect(queryByText(docxSkill.description)).toBeNull();

		fireEvent.click(getByText("Word 文档"));
		expect(selectSkill).toHaveBeenCalledWith("docx");
	});

	it("shows the complete introduction in the skill detail view", async () => {
		vi.stubGlobal("ResizeObserver", class {
			observe() {}
			disconnect() {}
		});
		vi.stubGlobal("matchMedia", vi.fn(() => ({
			matches: false,
			addEventListener: vi.fn(),
			removeEventListener: vi.fn(),
		})));
		const selectSkill = vi.fn(async () => undefined);
		useSkillsStore.setState({
			load: vi.fn(async () => undefined),
			loadLibrary: vi.fn(async () => undefined),
			selectSkill,
			skills: [docxSkill],
			selectedSkill: "docx",
			skillTree: [],
			isLoading: false,
			isLoadingTree: false,
		});

		const { getByText, queryByText } = render(<SkillsPanel />);
		expect(getByText("Word 文档")).toBeTruthy();
		expect(getByText(friendlyDescription)).toBeTruthy();
		expect(queryByText(docxSkill.name)).toBeNull();
		expect(queryByText(docxSkill.description)).toBeNull();
		await waitFor(() => expect(selectSkill).toHaveBeenCalledWith("docx"));
	});
});

describe("SkillsPanel library enhancements", () => {
	it("shows category counts and supports hiding installed library items via the filter menu", async () => {
		useSkillsStore.setState({
			load: vi.fn(async () => undefined),
			loadLibrary: vi.fn(async () => undefined),
			skills: [
				{
					name: "docx",
					description: "docx",
					enabled: true,
					loaded: true,
					filePath: "/skills/docx/SKILL.md",
					size: 1024,
					updatedAt: "2026-01-01T00:00:00.000Z",
					diagnostics: [],
					category: "文档处理",
				},
			],
			library: [
				{ name: "docx", description: "docx", installed: true, category: "文档处理" },
				{ name: "edu-solid-geometry", description: "3d", installed: false, category: "教学辅导" },
			],
			selectedSkill: null,
			isLoading: false,
			isLoadingLibrary: false,
		});

		const { getByRole, findByRole, getByText, queryByText } = render(<SkillsPanel />);
		expect(getByRole("tab", { name: /技能库/ }).getAttribute("aria-selected")).toBe("true");

		expect(getByText("Word 文档")).toBeTruthy();
		expect(getByText("立体几何互动课堂")).toBeTruthy();

		fireEvent.pointerDown(getByRole("button", { name: "筛选与排序" }));
		const hideItem = await findByRole("menuitemcheckbox", { name: /隐藏已安装/ });
		expect(hideItem.getAttribute("aria-checked")).toBe("false");
		fireEvent.click(hideItem);

		expect(queryByText("Word 文档")).toBeNull();
		expect(getByText("立体几何互动课堂")).toBeTruthy();
	});

	it("renders curated pack banners, shuffles batches, opens focused pack sub-view without tab bar, and shows all skills without collapsing", () => {
		useSkillsStore.setState({
			load: vi.fn(async () => undefined),
			loadLibrary: vi.fn(async () => undefined),
			skills: [],
			library: [
				{ name: "k12-lesson-planning", description: "s1", installed: false, category: "教学辅导" },
				{ name: "courseware-generation", description: "s2", installed: false, category: "教学辅导" },
				{ name: "paper-lookup", description: "r1", installed: false, category: "研究检索" },
				{ name: "baoyu-infographic", description: "v1", installed: false, category: "内容创作" },
				{ name: "education-quantitative-data-cleaning", description: "q1", installed: false, category: "研究检索" },
				{ name: "education-qualitative-study-design", description: "q2", installed: false, category: "研究检索" },
				{ name: "docx", description: "d1", installed: false, category: "文档处理" },
				{ name: "homework-grader", description: "a1", installed: false, category: "教学辅导" },
				{ name: "math-tutor", description: "m1", installed: false, category: "数学与优化" },
				{ name: "prompt-engineer", description: "p1", installed: false, category: "开发工具" },
				{ name: "skill-7", description: "s7", installed: false, category: "教学辅导" },
			],
			selectedSkill: null,
			isLoading: false,
			isLoadingLibrary: false,
		});

		const { getByRole, getByText, queryByRole } = render(<SkillsPanel />);

		expect(getByRole("region", { name: "专题合集" })).toBeTruthy();
		// Flat grid shows all items without 6-item category collapse.
		expect(getByText("skill-7")).toBeTruthy();

		// Batch 1 -> Batch 2 -> Batch 3 via Shuffle ("换一批").
		// The shared banner frame is stable across hover and keyboard focus.
		const lessonPrepCard = getByRole("button", { name: /备好一堂课/ });
		expect([...lessonPrepCard.classList]).toEqual(
			expect.arrayContaining(["inno-corner-card", "border", "border-inno-border", "min-h-[144px]"]),
		);
		expect(lessonPrepCard.className).not.toMatch(/(?:hover|focus-visible):border/);
		fireEvent.click(getByRole("button", { name: /换一批/ }));
		expect(getByRole("button", { name: /数据与统计/ })).toBeTruthy();
		expect(getByRole("button", { name: /质性与问卷/ })).toBeTruthy();
		expect(getByRole("button", { name: /办公与文档/ })).toBeTruthy();
		fireEvent.click(getByRole("button", { name: /换一批/ }));
		expect(getByRole("button", { name: /作业与学情/ })).toBeTruthy();
		expect(getByRole("button", { name: /建模与证明/ })).toBeTruthy();
		expect(getByRole("button", { name: /效率与开发/ })).toBeTruthy();
		fireEvent.click(getByRole("button", { name: /换一批/ }));
		expect(getByRole("button", { name: /备好一堂课/ })).toBeTruthy();

		// Clicking a pack opens its focused sub-view, hiding the main Library/Mine tab bar.
		fireEvent.click(getByRole("button", { name: /备好一堂课/ }));
		expect(queryByRole("region", { name: "专题合集" })).toBeNull();
		expect(queryByRole("tablist")).toBeNull();
		expect(getByText("K-12 备课助手")).toBeTruthy();
		expect(getByText("courseware-generation")).toBeTruthy();
		expect(() => getByText("学术文献检索")).toThrow();

		// Returning restores the tab bar, pack showcase, and full library.
		fireEvent.click(getByRole("button", { name: "返回全部" }));
		expect(getByRole("tablist")).toBeTruthy();
		expect(getByRole("region", { name: "专题合集" })).toBeTruthy();
		expect(getByText("学术文献检索")).toBeTruthy();
	});

	it("supports toggling between grid and list views and sorting by name", async () => {
		useSkillsStore.setState({
			load: vi.fn(async () => undefined),
			loadLibrary: vi.fn(async () => undefined),
			skills: [],
			library: [
				{ name: "paper-lookup", description: "r1", installed: false, category: "研究检索" },
				{ name: "edu-solid-geometry", description: "s1", installed: false, category: "教学辅导" },
			],
			selectedSkill: null,
			isLoading: false,
			isLoadingLibrary: false,
		});

		const { container, getByRole, findByRole } = render(<SkillsPanel />);
		expect(container.querySelector(".grid-cols-1.gap-x-8")).not.toBeNull();

		fireEvent.click(getByRole("button", { name: "切换视图" }));
		expect(container.querySelector(".grid-cols-1.gap-x-8")).toBeNull();

		fireEvent.pointerDown(getByRole("button", { name: "筛选与排序" }));
		const sortNameItem = await findByRole("menuitemradio", { name: "名称排序" });
		fireEvent.click(sortNameItem);
		expect(sortNameItem.getAttribute("aria-checked")).toBe("true");
	});

	it("shows a progress bar while importing and keeps installed badge separate from use button", () => {
		useSkillsStore.setState({
			load: vi.fn(async () => undefined),
			loadLibrary: vi.fn(async () => undefined),
			skills: [
				{
					name: "docx",
					description: "docx",
					enabled: true,
					loaded: true,
					filePath: "/skills/docx/SKILL.md",
					size: 1024,
					updatedAt: "2026-01-01T00:00:00.000Z",
					diagnostics: [],
					category: "文档处理",
				},
			],
			library: [
				{ name: "docx", description: "docx", installed: true, category: "文档处理" },
				{ name: "edu-solid-geometry", description: "3d", installed: false, category: "教学辅导" },
			],
			importing: new Set(["edu-solid-geometry"]),
			selectedSkill: null,
			isLoading: false,
			isLoadingLibrary: false,
		});

		const { getByRole, getByText } = render(<SkillsPanel />);

		expect(getByRole("progressbar")).toBeTruthy();
		expect(getByText("已安装")).toBeTruthy();
		expect(getByRole("button", { name: "使用" })).toBeTruthy();
	});
});

describe("SkillsPanel detail preview, relative links, and modal entry", () => {
	const examSkill = {
		name: "class-exam-review",
		description: "exam review",
		enabled: true,
		loaded: true,
		filePath: "/skills/class-exam-review/SKILL.md",
		size: 5800,
		updatedAt: "2026-01-01T00:00:00.000Z",
		diagnostics: [],
		category: "教学辅导",
	};

	it("renders SKILL.md via inno-markdown with a single scroll container and navigates relative links", async () => {
		vi.stubGlobal("ResizeObserver", class {
			observe() {}
			disconnect() {}
		});
		vi.stubGlobal("matchMedia", vi.fn(() => ({
			matches: false,
			addEventListener: vi.fn(),
			removeEventListener: vi.fn(),
		})));
		const selectFile = vi.fn(async () => undefined);
		useSkillsStore.setState({
			load: vi.fn(async () => undefined),
			loadLibrary: vi.fn(async () => undefined),
			selectSkill: vi.fn(async () => undefined),
			selectFile,
			skills: [examSkill],
			selectedSkill: "class-exam-review",
			skillTree: [
				{
					name: "references",
					path: "references",
					type: "directory",
					children: [
						{ name: "input-schema.md", path: "references/input-schema.md", type: "file", size: 2560 },
					],
				},
				{ name: "SKILL.md", path: "SKILL.md", type: "file", size: 5837 },
			],
			currentFile: {
				path: "SKILL.md",
				name: "SKILL.md",
				kind: "markdown",
				mimeType: "text/markdown",
				size: 5837,
				updatedAt: "2026-01-01T00:00:00.000Z",
				content: "# 班级试卷讲评\n\n格式见 [输入格式](references/input-schema.md)。",
			},
			isLoading: false,
			isLoadingTree: false,
			isLoadingFile: false,
		});

		const { container, getByRole } = render(<SkillsPanel />);
		// Uses React MarkdownArtifact (.inno-markdown) instead of legacy <markdown-artifact>
		expect(container.querySelector("markdown-artifact")).toBeNull();
		expect(container.querySelector(".inno-markdown")).not.toBeNull();
		// Single outer studio canvas with editorial document sheet
		expect(container.querySelector(".sd-canvas")).not.toBeNull();
		expect(container.querySelector(".sd-sheet")).not.toBeNull();
		// Multi-file skill renders the floating file directory with active selection,
		// and toggling it keeps the outer shell width steady so the header never jumps.
		const nav = container.querySelector("aside.sd-nav");
		expect(nav).not.toBeNull();
		expect(nav?.querySelector('button[data-selected="true"]')?.textContent).toContain("SKILL.md");
		expect(container.querySelector(".sd-body")?.getAttribute("data-nav-open")).toBe("true");
		fireEvent.click(getByRole("button", { name: "折叠侧边栏" }));
		expect(container.querySelector(".sd-body")?.getAttribute("data-nav-open")).toBe("false");
		fireEvent.click(getByRole("button", { name: "展开侧边栏" }));
		expect(container.querySelector(".sd-body")?.getAttribute("data-nav-open")).toBe("true");
		// Relative link navigates inside the skill file tree without `[blocked]`
		expect(container.textContent).not.toContain("[blocked]");
		const link = getByRole("link", { name: "输入格式" });
		fireEvent.click(link);
		expect(selectFile).toHaveBeenCalledWith("references/input-schema.md");
	});

	it("centers single-file skills cleanly without a sidebar and toggles enabled status from the top switch", () => {
		const setEnabled = vi.fn(async () => undefined);
		useSkillsStore.setState({
			load: vi.fn(async () => undefined),
			loadLibrary: vi.fn(async () => undefined),
			selectSkill: vi.fn(async () => undefined),
			setEnabled,
			skills: [examSkill],
			selectedSkill: "class-exam-review",
			skillTree: [
				{ name: "SKILL.md", path: "SKILL.md", type: "file", size: 1024 },
			],
			currentFile: {
				path: "SKILL.md",
				name: "SKILL.md",
				kind: "markdown",
				mimeType: "text/markdown",
				size: 1024,
				updatedAt: "2026-01-01T00:00:00.000Z",
				content: "# 单文件技能\n\n干净的居中正文。",
			},
			isLoading: false,
			isLoadingTree: false,
			isLoadingFile: false,
		});

		const { container, getByRole } = render(<SkillsPanel />);
		// Single-file skill omits the empty sidebar completely while sharing the unified 1080px shell
		expect(container.querySelector("aside.sd-nav")).toBeNull();
		expect(container.querySelector(".sd-container")).not.toBeNull();

		const statusSwitch = getByRole("switch", { name: "启用或停用技能" });
		fireEvent.click(statusSwitch);
		expect(setEnabled).toHaveBeenCalledWith("class-exam-review", false);
	});

	it("opens the lightweight detail modal when previewSkill is requested and clears sticky state on leaving the skills page", async () => {
		vi.spyOn(skillsApi, "getSkillContent").mockResolvedValue({ name: "class-exam-review", content: "# 班级试卷讲评\n正文内容" });
		const selectSkill = vi.fn(async () => undefined);
		const previousPage = useAppStore.getState().page;

		useAppStore.getState().setPage("skills", "none");
		useSkillsStore.setState({
			load: vi.fn(async () => undefined),
			loadLibrary: vi.fn(async () => undefined),
			selectSkill,
			skills: [examSkill],
			selectedSkill: null,
			previewSkill: "class-exam-review",
			isLoading: false,
		});

		try {
			const { getByRole, unmount } = render(<SkillsPanel />);
			const openFilesBtn = await waitFor(() => getByRole("button", { name: /文件与源码/ }));
			expect(openFilesBtn).toBeTruthy();

			fireEvent.click(openFilesBtn);
			expect(selectSkill).toHaveBeenCalledWith("class-exam-review");
			expect(useSkillsStore.getState().previewSkill).toBeNull();

			// Simulate navigating away from the skills page before unmount
			useSkillsStore.setState({ selectedSkill: "class-exam-review" });
			useAppStore.getState().setPage("chat", "none");
			unmount();
			expect(useSkillsStore.getState().selectedSkill).toBeNull();
		} finally {
			useAppStore.getState().setPage(previousPage, "none");
		}
	});
});

describe("SkillsPanel updates, category fallback, and button alignment", () => {
	it("falls back to the library category in My Skills when local SKILL.md lacks a category", () => {
		useSkillsStore.setState({
			load: vi.fn(async () => undefined),
			loadLibrary: vi.fn(async () => undefined),
			skills: [
				{
					name: "canvas-design",
					description: "poster",
					enabled: true,
					loaded: true,
					filePath: "/skills/canvas-design/SKILL.md",
					size: 1024,
					updatedAt: "2026-01-01T00:00:00.000Z",
					diagnostics: [],
				},
				{
					name: "docx",
					description: "docx",
					enabled: true,
					loaded: true,
					filePath: "/skills/docx/SKILL.md",
					size: 1024,
					updatedAt: "2026-01-01T00:00:00.000Z",
					diagnostics: [],
					category: "文档处理",
				},
			],
			library: [
				{ name: "canvas-design", description: "poster", installed: true, category: "内容创作", hasUpdate: true },
				{ name: "docx", description: "docx", installed: true, category: "文档处理" },
			],
			selectedSkill: null,
			isLoading: false,
			isLoadingLibrary: false,
		});

		const { getByRole, getByText, queryByText } = render(<SkillsPanel />);
		fireEvent.click(getByRole("tab", { name: /我的技能/ }));

		expect(getByRole("button", { name: /内容创作/ })).toBeTruthy();
		expect(queryByText("未分类")).toBeNull();
		expect(getByText("可更新")).toBeTruthy();
	});

	it("shows 更新中… and progress bar on installed cards while updating and lets cards update directly", () => {
		const importFromLibrary = vi.fn(async () => undefined);
		useSkillsStore.setState({
			load: vi.fn(async () => undefined),
			loadLibrary: vi.fn(async () => undefined),
			importFromLibrary,
			skills: [
				{
					name: "canvas-design",
					description: "poster",
					enabled: true,
					loaded: true,
					filePath: "/skills/canvas-design/SKILL.md",
					size: 1024,
					updatedAt: "2026-01-01T00:00:00.000Z",
					diagnostics: [],
					category: "内容创作",
				},
				{
					name: "docx",
					description: "docx",
					enabled: true,
					loaded: true,
					filePath: "/skills/docx/SKILL.md",
					size: 1024,
					updatedAt: "2026-01-01T00:00:00.000Z",
					diagnostics: [],
					category: "文档处理",
				},
			],
			library: [
				{ name: "canvas-design", description: "poster", installed: true, category: "内容创作", hasUpdate: true, localModified: false },
				{ name: "docx", description: "docx", installed: true, category: "文档处理", hasUpdate: true, localModified: false },
			],
			importing: new Set(["canvas-design"]),
			selectedSkill: null,
			isLoading: false,
			isLoadingLibrary: false,
		});

		const { getByRole, getAllByRole } = render(<SkillsPanel />);
		expect(getByRole("progressbar")).toBeTruthy();
		const libraryUpdatingBtns = getAllByRole("button", { name: "更新中…" });
		expect(libraryUpdatingBtns).toHaveLength(2);
		expect(libraryUpdatingBtns.every((btn) => btn.hasAttribute("disabled"))).toBe(true);

		fireEvent.click(getByRole("button", { name: "更新" }));
		expect(importFromLibrary).toHaveBeenCalledWith("docx");

		fireEvent.click(getByRole("tab", { name: /我的技能/ }));
		expect(getByRole("progressbar")).toBeTruthy();
		const mineUpdatingBtns = getAllByRole("button", { name: "更新中…" });
		expect(mineUpdatingBtns).toHaveLength(2);
		expect(mineUpdatingBtns.every((btn) => btn.hasAttribute("disabled"))).toBe(true);
	});

	it("supports one-click batch update directly when unmodified and prompts when localModified exists", async () => {
		const updateSkillsBatch = vi.fn(async (names: string[]) => ({ updated: names, failed: [] }));
		useSkillsStore.setState({
			load: vi.fn(async () => undefined),
			loadLibrary: vi.fn(async () => undefined),
			updateSkillsBatch,
			skills: [],
			library: [
				{ name: "docx", description: "docx", installed: true, category: "文档处理", hasUpdate: true, localModified: false },
				{ name: "pdf", description: "pdf", installed: true, category: "文档处理", hasUpdate: true, localModified: false },
			],
			selectedSkill: null,
			isLoading: false,
			isLoadingLibrary: false,
		});

		const { getByRole, findByRole, rerender } = render(<SkillsPanel />);
		fireEvent.click(getByRole("button", { name: /一键更新 \(2\)/ }));
		await waitFor(() => expect(updateSkillsBatch).toHaveBeenCalledWith(["docx", "pdf"]));

		updateSkillsBatch.mockClear();
		useSkillsStore.setState({
			library: [
				{ name: "docx", description: "docx", installed: true, category: "文档处理", hasUpdate: true, localModified: false },
				{ name: "canvas-design", description: "poster", installed: true, category: "内容创作", hasUpdate: true, localModified: true },
			],
		});
		rerender(<SkillsPanel />);

		fireEvent.click(getByRole("button", { name: /一键更新 \(2\)/ }));
		const safeOnlyBtn = await findByRole("button", { name: /仅更新未修改 \(1\)/ });
		fireEvent.click(safeOnlyBtn);
		await waitFor(() => expect(updateSkillsBatch).toHaveBeenCalledWith(["docx"]));

		updateSkillsBatch.mockClear();
		fireEvent.click(getByRole("button", { name: /一键更新 \(2\)/ }));
		const overwriteAllBtn = await findByRole("button", { name: /全部覆盖更新 \(2\)/ });
		fireEvent.click(overwriteAllBtn);
		await waitFor(() => expect(updateSkillsBatch).toHaveBeenCalledWith(["docx", "canvas-design"]));
	});

	it("renders the SkillDetailView topbar update button with the same height class as the Use button", () => {
		vi.stubGlobal("ResizeObserver", class {
			observe() {}
			disconnect() {}
		});
		vi.stubGlobal("matchMedia", vi.fn(() => ({
			matches: false,
			addEventListener: vi.fn(),
			removeEventListener: vi.fn(),
		})));

		useSkillsStore.setState({
			load: vi.fn(async () => undefined),
			loadLibrary: vi.fn(async () => undefined),
			selectSkill: vi.fn(async () => undefined),
			skills: [
				{
					name: "canvas-design",
					description: "poster",
					enabled: true,
					loaded: true,
					filePath: "/skills/canvas-design/SKILL.md",
					size: 1024,
					updatedAt: "2026-01-01T00:00:00.000Z",
					diagnostics: [],
					category: "内容创作",
				},
			],
			library: [
				{ name: "canvas-design", description: "poster", installed: true, category: "内容创作", hasUpdate: true },
			],
			selectedSkill: "canvas-design",
			skillTree: [{ name: "SKILL.md", path: "SKILL.md", type: "file", size: 1024 }],
			currentFile: {
				path: "SKILL.md",
				name: "SKILL.md",
				kind: "markdown",
				mimeType: "text/markdown",
				size: 1024,
				updatedAt: "2026-01-01T00:00:00.000Z",
				content: "# canvas-design",
			},
			isLoading: false,
			isLoadingTree: false,
			isLoadingFile: false,
		});

		const { getByRole } = render(<SkillsPanel />);
		const updateBtn = getByRole("button", { name: "更新" });
		const useBtn = getByRole("button", { name: "使用" });

		expect(updateBtn.className).toContain("h-8");
		expect(useBtn.className).toContain("h-8");
		expect(updateBtn.className).toContain("px-[15px]");
		expect(useBtn.className).toContain("px-[15px]");
	});

	it("keeps the SkillDetailView hero icon bounded at 44px and falls back to 34px on custom or failed icons", () => {
		vi.stubGlobal("ResizeObserver", class {
			observe() {}
			disconnect() {}
		});
		vi.stubGlobal("matchMedia", vi.fn(() => ({
			matches: false,
			addEventListener: vi.fn(),
			removeEventListener: vi.fn(),
		})));

		useSkillsStore.setState({
			load: vi.fn(async () => undefined),
			loadLibrary: vi.fn(async () => undefined),
			selectSkill: vi.fn(async () => undefined),
			skills: [
				{
					name: "docx",
					description: "docx",
					enabled: true,
					loaded: true,
					filePath: "/skills/docx/SKILL.md",
					size: 1024,
					updatedAt: "2026-01-01T00:00:00.000Z",
					diagnostics: [],
					category: "文档处理",
				},
				{
					name: "my-custom-skill",
					description: "custom",
					enabled: true,
					loaded: true,
					filePath: "/skills/my-custom-skill/SKILL.md",
					size: 512,
					updatedAt: "2026-01-01T00:00:00.000Z",
					diagnostics: [],
					category: "开发工具",
				},
			],
			library: [],
			selectedSkill: "docx",
			skillTree: [],
			currentFile: null,
			isLoading: false,
			isLoadingTree: false,
			isLoadingFile: false,
		});

		const { container, rerender } = render(<SkillsPanel />);
		const heroSlot = container.querySelector<HTMLElement>(".sd-hero-icon");
		expect(heroSlot?.className).toContain("max-[821px]:h-11");
		expect(heroSlot?.className).toContain("max-[821px]:w-11");
		const heroImg = heroSlot?.querySelector("img");
		expect(heroImg?.getAttribute("src")).toBe("/skill-icons/docx.svg");
		expect(heroImg?.getAttribute("width")).toBe("44");

		fireEvent.error(heroImg!);
		const brokenFallback = heroSlot?.querySelector("svg");
		expect(heroSlot?.querySelector("img")).toBeNull();
		expect(brokenFallback?.getAttribute("width")).toBe("34");

		useSkillsStore.setState({ selectedSkill: "my-custom-skill" });
		rerender(<SkillsPanel />);
		const customHeroSlot = container.querySelector<HTMLElement>(".sd-hero-icon");
		expect(customHeroSlot?.querySelector("img")).toBeNull();
		expect(customHeroSlot?.querySelector("svg")?.getAttribute("width")).toBe("34");
	});
});
