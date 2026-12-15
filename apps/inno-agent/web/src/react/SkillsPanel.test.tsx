// @vitest-environment jsdom
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SkillsPanel } from "./SkillsPanel.js";
import { renderWithTooltipProvider as render } from "./test-utils.js";
import { skillsStore } from "../stores/skills-store.js";
import { sessionsStore } from "../stores/sessions-store.js";
import { chatStore } from "../stores/chat-store.js";
import { appStore } from "../stores/app-store.js";
import * as skillsApi from "../api/skills.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, fallback?: string | { count?: number; defaultValue?: string }) => {
			if (typeof fallback === "object" && fallback !== null) {
				if (key === "skills.viewAllInCategory" && typeof fallback.count === "number") {
					return `查看全部 ${fallback.count} 项`;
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
				"skills.searchPlaceholder": "搜索技能",
				"skills.uncategorized": "未分类",
				"skills.filterAll": "全部",
				"skills.hideInstalled": "隐藏已安装",
				"skills.featuredTitle": "精选推荐",
				"skills.featuredSubtitle": "高频实用，一键导入即可上手",
				"skills.shuffleFeatured": "换一批",
				"skills.import": "导入",
				"skills.importing": "导入中…",
				"skills.installed": "已安装",
				"skills.justInstalled": "安装成功",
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
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("SkillsPanel generator entry", () => {
	it("starts the guided skill-generator command in the current chat", async () => {
		vi.spyOn(skillsStore, "load").mockResolvedValue();
		vi.spyOn(skillsStore, "loadLibrary").mockResolvedValue();
		const send = vi.spyOn(chatStore, "send").mockResolvedValue();
		const previousSession = sessionsStore.currentSessionId;
		const previousPage = appStore.page;
		sessionsStore.currentSessionId = "current.jsonl";
		chatStore.isSending = false;
		skillsStore.skills = [];
		skillsStore.selectedSkill = null;
		skillsStore.isLoading = false;

		try {
			const { getByRole, findByText } = render(<SkillsPanel />);
			fireEvent.pointerDown(getByRole("button", { name: /添加/ }));
			const createItem = await findByText("通过对话创建");
			fireEvent.click(createItem);
			await waitFor(() => expect(send).toHaveBeenCalledWith("/skill-create"));
			expect(appStore.page).toBe("chat");
		} finally {
			sessionsStore.currentSessionId = previousSession;
			appStore.setPage(previousPage, "none");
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
		vi.spyOn(skillsStore, "load").mockResolvedValue();
		vi.spyOn(skillsStore, "loadLibrary").mockResolvedValue();
		const previousSkills = skillsStore.skills;
		const previousSelected = skillsStore.selectedSkill;
		const previousLoading = skillsStore.isLoading;
		skillsStore.skills = [docxSkill];
		skillsStore.selectedSkill = null;
		skillsStore.isLoading = false;

		try {
			const { getByRole, getByText, queryByText } = render(<SkillsPanel />);
			expect(getByRole("tab", { name: /技能库/ }).getAttribute("aria-selected")).toBe("true");
			fireEvent.click(getByRole("tab", { name: /我的技能/ }));
			expect(getByText("Word 文档")).toBeTruthy();
			expect(getByText(friendlyDescription)).toBeTruthy();
			expect(queryByText(docxSkill.name)).toBeNull();
			expect(queryByText(docxSkill.description)).toBeNull();

			const selectSkill = vi.spyOn(skillsStore, "selectSkill").mockResolvedValue();
			fireEvent.click(getByText("Word 文档"));
			expect(selectSkill).toHaveBeenCalledWith("docx");
		} finally {
			skillsStore.skills = previousSkills;
			skillsStore.selectedSkill = previousSelected;
			skillsStore.isLoading = previousLoading;
		}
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
		const selectSkill = vi.spyOn(skillsStore, "selectSkill").mockResolvedValue();
		vi.spyOn(skillsStore, "load").mockResolvedValue();
		vi.spyOn(skillsStore, "loadLibrary").mockResolvedValue();
		const previousSkills = skillsStore.skills;
		const previousSelected = skillsStore.selectedSkill;
		const previousTree = skillsStore.skillTree;
		const previousLoadingTree = skillsStore.isLoadingTree;
		skillsStore.skills = [docxSkill];
		skillsStore.selectedSkill = "docx";
		skillsStore.skillTree = [];
		skillsStore.isLoading = false;
		skillsStore.isLoadingTree = false;

		try {
			const { getByText, queryByText } = render(<SkillsPanel />);
			expect(getByText("Word 文档")).toBeTruthy();
			expect(getByText(friendlyDescription)).toBeTruthy();
			expect(queryByText(docxSkill.name)).toBeNull();
			expect(queryByText(docxSkill.description)).toBeNull();
			await waitFor(() => expect(selectSkill).toHaveBeenCalledWith("docx"));
		} finally {
			skillsStore.skills = previousSkills;
			skillsStore.selectedSkill = previousSelected;
			skillsStore.skillTree = previousTree;
			skillsStore.isLoading = false;
			skillsStore.isLoadingTree = previousLoadingTree;
		}
	});
});

describe("SkillsPanel library enhancements", () => {
	it("shows category counts and supports hiding installed library items", () => {
		vi.spyOn(skillsStore, "load").mockResolvedValue();
		vi.spyOn(skillsStore, "loadLibrary").mockResolvedValue();
		const previousSkills = skillsStore.skills;
		const previousLibrary = skillsStore.library;
		const previousSelected = skillsStore.selectedSkill;
		const previousLoading = skillsStore.isLoading;
		const previousLoadingLibrary = skillsStore.isLoadingLibrary;

		skillsStore.skills = [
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
		];
		skillsStore.library = [
			{ name: "docx", description: "docx", installed: true, category: "文档处理" },
			{ name: "edu-solid-geometry", description: "3d", installed: false, category: "教学辅导" },
		];
		skillsStore.selectedSkill = null;
		skillsStore.isLoading = false;
		skillsStore.isLoadingLibrary = false;

		try {
			const { getByRole, getByText, queryByText } = render(<SkillsPanel />);
			expect(getByRole("tab", { name: /技能库/ }).getAttribute("aria-selected")).toBe("true");

			expect(getByText("Word 文档")).toBeTruthy();
			expect(getByText("立体几何互动课堂")).toBeTruthy();

			const hideToggle = getByRole("button", { name: /隐藏已安装/ });
			expect(hideToggle.getAttribute("aria-pressed")).toBe("false");
			fireEvent.click(hideToggle);
			expect(hideToggle.getAttribute("aria-pressed")).toBe("true");

			expect(queryByText("Word 文档")).toBeNull();
			expect(getByText("立体几何互动课堂")).toBeTruthy();
		} finally {
			skillsStore.skills = previousSkills;
			skillsStore.library = previousLibrary;
			skillsStore.selectedSkill = previousSelected;
			skillsStore.isLoading = previousLoading;
			skillsStore.isLoadingLibrary = previousLoadingLibrary;
		}
	});

	it("renders featured picks and collapses large categories in All view", () => {
		vi.spyOn(skillsStore, "load").mockResolvedValue();
		vi.spyOn(skillsStore, "loadLibrary").mockResolvedValue();
		const previousSkills = skillsStore.skills;
		const previousLibrary = skillsStore.library;
		const previousSelected = skillsStore.selectedSkill;
		const previousLoading = skillsStore.isLoading;
		const previousLoadingLibrary = skillsStore.isLoadingLibrary;

		skillsStore.skills = [];
		skillsStore.library = [
			{ name: "edu-solid-geometry", description: "s1", installed: false, category: "教学辅导" },
			{ name: "class-exam-review", description: "s2", installed: false, category: "教学辅导" },
			{ name: "comment-on-docx", description: "s3", installed: false, category: "教学辅导" },
			{ name: "skill-4", description: "s4", installed: false, category: "教学辅导" },
			{ name: "skill-5", description: "s5", installed: false, category: "教学辅导" },
			{ name: "skill-6", description: "s6", installed: false, category: "教学辅导" },
			{ name: "skill-7", description: "s7", installed: false, category: "教学辅导" },
			{ name: "docx", description: "d1", installed: false, category: "文档处理" },
		];
		skillsStore.selectedSkill = null;
		skillsStore.isLoading = false;
		skillsStore.isLoadingLibrary = false;

		try {
			const { getByRole, getByText, queryByText } = render(<SkillsPanel />);

			expect(getByText("精选推荐")).toBeTruthy();
			expect(queryByText("skill-7")).toBeNull();

			// Shuffling replaces the current featured batch with new items from the library.
			const showcase = getByRole("region", { name: "精选推荐" });
			const beforeText = showcase.textContent;
			fireEvent.click(getByRole("button", { name: /换一批/ }));
			expect(showcase.textContent).not.toBe(beforeText);

			fireEvent.click(getByRole("button", { name: /查看全部 7 项/ }));
			expect(queryByText("精选推荐")).toBeNull();
			expect(getByText("skill-7")).toBeTruthy();
		} finally {
			skillsStore.skills = previousSkills;
			skillsStore.library = previousLibrary;
			skillsStore.selectedSkill = previousSelected;
			skillsStore.isLoading = previousLoading;
			skillsStore.isLoadingLibrary = previousLoadingLibrary;
		}
	});

	it("shows a progress bar while importing and keeps installed badge separate from use button", () => {
		vi.spyOn(skillsStore, "load").mockResolvedValue();
		vi.spyOn(skillsStore, "loadLibrary").mockResolvedValue();
		const previousSkills = skillsStore.skills;
		const previousLibrary = skillsStore.library;
		const previousImporting = new Set(skillsStore.importing);
		const previousSelected = skillsStore.selectedSkill;
		const previousLoading = skillsStore.isLoading;
		const previousLoadingLibrary = skillsStore.isLoadingLibrary;

		skillsStore.skills = [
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
		];
		skillsStore.library = [
			{ name: "docx", description: "docx", installed: true, category: "文档处理" },
			{ name: "edu-solid-geometry", description: "3d", installed: false, category: "教学辅导" },
		];
		skillsStore.importing = new Set(["edu-solid-geometry"]);
		skillsStore.selectedSkill = null;
		skillsStore.isLoading = false;
		skillsStore.isLoadingLibrary = false;

		try {
			const { getByRole, getByText } = render(<SkillsPanel />);

			expect(getByRole("progressbar")).toBeTruthy();
			expect(getByText("已安装")).toBeTruthy();
			expect(getByRole("button", { name: "使用" })).toBeTruthy();
		} finally {
			skillsStore.skills = previousSkills;
			skillsStore.library = previousLibrary;
			skillsStore.importing = previousImporting;
			skillsStore.selectedSkill = previousSelected;
			skillsStore.isLoading = previousLoading;
			skillsStore.isLoadingLibrary = previousLoadingLibrary;
		}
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
		vi.spyOn(skillsStore, "load").mockResolvedValue();
		vi.spyOn(skillsStore, "loadLibrary").mockResolvedValue();
		vi.spyOn(skillsStore, "selectSkill").mockResolvedValue();
		const selectFile = vi.spyOn(skillsStore, "selectFile").mockResolvedValue();

		const previousSkills = skillsStore.skills;
		const previousSelected = skillsStore.selectedSkill;
		const previousTree = skillsStore.skillTree;
		const previousFile = skillsStore.currentFile;
		const previousLoading = skillsStore.isLoading;
		const previousLoadingTree = skillsStore.isLoadingTree;
		const previousLoadingFile = skillsStore.isLoadingFile;

		skillsStore.skills = [examSkill];
		skillsStore.selectedSkill = "class-exam-review";
		skillsStore.skillTree = [
			{
				name: "references",
				path: "references",
				type: "directory",
				children: [
					{ name: "input-schema.md", path: "references/input-schema.md", type: "file", size: 2560 },
				],
			},
			{ name: "SKILL.md", path: "SKILL.md", type: "file", size: 5837 },
		];
		skillsStore.currentFile = {
			path: "SKILL.md",
			name: "SKILL.md",
			kind: "markdown",
			mimeType: "text/markdown",
			size: 5837,
			updatedAt: "2026-01-01T00:00:00.000Z",
			content: "# 班级试卷讲评\n\n格式见 [输入格式](references/input-schema.md)。",
		};
		skillsStore.isLoading = false;
		skillsStore.isLoadingTree = false;
		skillsStore.isLoadingFile = false;

		try {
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
		} finally {
			skillsStore.skills = previousSkills;
			skillsStore.selectedSkill = previousSelected;
			skillsStore.skillTree = previousTree;
			skillsStore.currentFile = previousFile;
			skillsStore.isLoading = previousLoading;
			skillsStore.isLoadingTree = previousLoadingTree;
			skillsStore.isLoadingFile = previousLoadingFile;
		}
	});

	it("centers single-file skills cleanly without a sidebar and toggles enabled status from the top switch", () => {
		vi.spyOn(skillsStore, "load").mockResolvedValue();
		vi.spyOn(skillsStore, "loadLibrary").mockResolvedValue();
		vi.spyOn(skillsStore, "selectSkill").mockResolvedValue();
		const setEnabled = vi.spyOn(skillsStore, "setEnabled").mockResolvedValue();

		const previousSkills = skillsStore.skills;
		const previousSelected = skillsStore.selectedSkill;
		const previousTree = skillsStore.skillTree;
		const previousFile = skillsStore.currentFile;
		const previousLoading = skillsStore.isLoading;
		const previousLoadingTree = skillsStore.isLoadingTree;
		const previousLoadingFile = skillsStore.isLoadingFile;

		skillsStore.skills = [examSkill];
		skillsStore.selectedSkill = "class-exam-review";
		skillsStore.skillTree = [
			{ name: "SKILL.md", path: "SKILL.md", type: "file", size: 1024 },
		];
		skillsStore.currentFile = {
			path: "SKILL.md",
			name: "SKILL.md",
			kind: "markdown",
			mimeType: "text/markdown",
			size: 1024,
			updatedAt: "2026-01-01T00:00:00.000Z",
			content: "# 单文件技能\n\n干净的居中正文。",
		};
		skillsStore.isLoading = false;
		skillsStore.isLoadingTree = false;
		skillsStore.isLoadingFile = false;

		try {
			const { container, getByRole } = render(<SkillsPanel />);
			// Single-file skill omits the empty sidebar completely while sharing the unified 1080px shell
			expect(container.querySelector("aside.sd-nav")).toBeNull();
			expect(container.querySelector(".sd-container")).not.toBeNull();

			const statusSwitch = getByRole("switch", { name: "启用或停用技能" });
			fireEvent.click(statusSwitch);
			expect(setEnabled).toHaveBeenCalledWith("class-exam-review", false);
		} finally {
			skillsStore.skills = previousSkills;
			skillsStore.selectedSkill = previousSelected;
			skillsStore.skillTree = previousTree;
			skillsStore.currentFile = previousFile;
			skillsStore.isLoading = previousLoading;
			skillsStore.isLoadingTree = previousLoadingTree;
			skillsStore.isLoadingFile = previousLoadingFile;
		}
	});

	it("opens the lightweight detail modal when previewSkill is requested and clears sticky state on leaving the skills page", async () => {
		vi.spyOn(skillsStore, "load").mockResolvedValue();
		vi.spyOn(skillsStore, "loadLibrary").mockResolvedValue();
		vi.spyOn(skillsApi, "getSkillContent").mockResolvedValue({ name: "class-exam-review", content: "# 班级试卷讲评\n正文内容" });
		const selectSkill = vi.spyOn(skillsStore, "selectSkill").mockResolvedValue();

		const previousSkills = skillsStore.skills;
		const previousSelected = skillsStore.selectedSkill;
		const previousPreview = skillsStore.previewSkill;
		const previousLoading = skillsStore.isLoading;
		const previousPage = appStore.page;

		appStore.setPage("skills", "none");
		skillsStore.skills = [examSkill];
		skillsStore.selectedSkill = null;
		skillsStore.previewSkill = "class-exam-review";
		skillsStore.isLoading = false;

		try {
			const { getByRole, unmount } = render(<SkillsPanel />);
			const openFilesBtn = await waitFor(() => getByRole("button", { name: /文件与源码/ }));
			expect(openFilesBtn).toBeTruthy();

			fireEvent.click(openFilesBtn);
			expect(selectSkill).toHaveBeenCalledWith("class-exam-review");
			expect(skillsStore.previewSkill).toBeNull();

			// Simulate navigating away from the skills page before unmount
			skillsStore.selectedSkill = "class-exam-review";
			appStore.setPage("chat", "none");
			unmount();
			expect(skillsStore.selectedSkill).toBeNull();
		} finally {
			skillsStore.skills = previousSkills;
			skillsStore.selectedSkill = previousSelected;
			skillsStore.previewSkill = previousPreview;
			skillsStore.isLoading = previousLoading;
			appStore.setPage(previousPage, "none");
		}
	});
});
