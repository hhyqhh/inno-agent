import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkspacePrivateSkill } from "../../types/workspace.js";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { PrivateSkillsSection } from "./PrivateSkillsSection.js";

vi.mock("react-i18next", () => {
	const t = (key: string, opts?: string | Record<string, unknown>) => {
		if (typeof opts === "string") return opts;
		if (opts && typeof opts.defaultValue === "string") return opts.defaultValue;
		return key;
	};
	return { useTranslation: () => ({ t }) };
});

const SKILLS: WorkspacePrivateSkill[] = [
	{ key: "grade5-prep", displayName: "五年级备课助手", description: "生成教案", icon: "spark", format: "dir", path: ".skills/grade5-prep/SKILL.md", updatedAt: "2026-12-01T00:00:00Z" },
	{ key: "quiz-gen", displayName: "分层习题生成", description: "生成练习", icon: "layers", format: "dir", path: ".skills/quiz-gen/SKILL.md", updatedAt: "2026-12-01T00:00:00Z" },
	{ key: "exam-review", displayName: "班级学情分析", description: "分析试卷", icon: "orbit", format: "dir", path: ".skills/exam-review/SKILL.md", updatedAt: "2026-12-01T00:00:00Z" },
	{ key: "paper-notes", displayName: "论文精读笔记", description: "提取要点", icon: "gem", format: "file", path: ".skills/paper-notes.md", updatedAt: "2026-12-01T00:00:00Z" },
];

describe("PrivateSkillsSection", () => {
	afterEach(cleanup);

	it("shows first 3 skills by default, expands to all, and dispatches icon/info/use actions", () => {
		const onOpenDialog = vi.fn();
		const onUseSkill = vi.fn();
		render(
			<PrivateSkillsSection
				skills={SKILLS}
				query=""
				isLoading={false}
				busy={false}
				collapsed={false}
				onToggleCollapsed={vi.fn()}
				onOpenDialog={onOpenDialog}
				onTriggerImport={vi.fn()}
				onDropSkillFile={vi.fn()}
				onUseSkill={onUseSkill}
			/>,
		);

		expect(screen.getByText("五年级备课助手")).toBeTruthy();
		expect(screen.queryByText("论文精读笔记")).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: "查看全部 4 项" }));
		expect(screen.getByText("论文精读笔记")).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "更换图标 · 五年级备课助手" }));
		expect(onOpenDialog).toHaveBeenCalledWith({ mode: "icons", skill: SKILLS[0] });

		fireEvent.click(screen.getByText("五年级备课助手"));
		expect(onOpenDialog).toHaveBeenCalledWith({ mode: "info", skill: SKILLS[0] });

		fireEvent.click(screen.getByRole("button", { name: "使用 · 五年级备课助手" }));
		expect(onUseSkill).toHaveBeenCalledWith(SKILLS[0]);
	});

	it("filters by query across name/key/desc and reveals matching hidden items", () => {
		const { container } = render(
			<PrivateSkillsSection
				skills={SKILLS}
				query="paper-notes"
				isLoading={false}
				busy={false}
				collapsed
				onToggleCollapsed={vi.fn()}
				onOpenDialog={vi.fn()}
				onTriggerImport={vi.fn()}
				onDropSkillFile={vi.fn()}
				onUseSkill={vi.fn()}
			/>,
		);
		expect(screen.getByText("论文精读笔记")).toBeTruthy();
		expect(screen.queryByText("五年级备课助手")).toBeNull();
		// Collapsible container drives smooth grid-template-rows animation.
		expect(container.querySelector(".inno-ui-collapsible")?.getAttribute("data-state")).toBe("open");
		// User can still collapse private skills while searching.
		fireEvent.click(screen.getByRole("button", { name: /^私有技能/ }));
		expect(container.querySelector(".inno-ui-collapsible")?.getAttribute("data-state")).toBe("closed");
	});

	it("auto-collapses private skills during search with zero matches and allows manual toggle", () => {
		render(
			<PrivateSkillsSection
				skills={SKILLS}
				query="新建文件夹"
				isLoading={false}
				busy={false}
				collapsed={false}
				onToggleCollapsed={vi.fn()}
				onOpenDialog={vi.fn()}
				onTriggerImport={vi.fn()}
				onDropSkillFile={vi.fn()}
				onUseSkill={vi.fn()}
			/>,
		);
		const toggleBtn = screen.getByRole("button", { name: /^私有技能/ });
		expect(toggleBtn.getAttribute("aria-expanded")).toBe("false");
		expect(screen.queryByText("没有匹配的私有技能")).toBeNull();

		fireEvent.click(toggleBtn);
		expect(toggleBtn.getAttribute("aria-expanded")).toBe("true");
		expect(screen.getByText("没有匹配的私有技能")).toBeTruthy();
	});

	it("renders pill-shaped action buttons and animates collapse", () => {
		const { container, rerender } = render(
			<PrivateSkillsSection
				skills={SKILLS}
				query=""
				isLoading={false}
				busy={false}
				collapsed={false}
				onToggleCollapsed={vi.fn()}
				onOpenDialog={vi.fn()}
				onTriggerImport={vi.fn()}
				onDropSkillFile={vi.fn()}
				onUseSkill={vi.fn()}
			/>,
		);
		const useBtn = screen.getByRole("button", { name: "使用 · 五年级备课助手" });
		const viewAllBtn = screen.getByRole("button", { name: "查看全部 4 项" });
		expect(useBtn.className).toContain("rounded-full");
		expect(viewAllBtn.className).toContain("rounded-full");
		expect(container.querySelector(".inno-ui-collapsible")?.getAttribute("data-state")).toBe("open");

		rerender(
			<PrivateSkillsSection
				skills={SKILLS}
				query=""
				isLoading={false}
				busy={false}
				collapsed
				onToggleCollapsed={vi.fn()}
				onOpenDialog={vi.fn()}
				onTriggerImport={vi.fn()}
				onDropSkillFile={vi.fn()}
				onUseSkill={vi.fn()}
			/>,
		);
		expect(container.querySelector(".inno-ui-collapsible")?.getAttribute("data-state")).toBe("closed");
	});

	it("renders dashed import button when workspace has no private skills", () => {
		const onTriggerImport = vi.fn();
		render(
			<PrivateSkillsSection
				skills={[]}
				query=""
				isLoading={false}
				busy={false}
				collapsed={false}
				onToggleCollapsed={vi.fn()}
				onOpenDialog={vi.fn()}
				onTriggerImport={onTriggerImport}
				onDropSkillFile={vi.fn()}
				onUseSkill={vi.fn()}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "导入 .md 或 .zip 技能包" }));
		expect(onTriggerImport).toHaveBeenCalledOnce();
	});

	it("keeps the private skill name/key instead of falling back to built-in localized skill names", () => {
		const skill = {
			key: "class-exam-review",
			displayName: "class-exam-review",
			description: "分析试卷",
			icon: "layers" as const,
			format: "dir" as const,
			path: ".skills/class-exam-review/SKILL.md",
			updatedAt: "2026-12-01T00:00:00Z",
		};
		const { rerender } = render(
			<PrivateSkillsSection
				skills={[skill]}
				query="class-exam"
				isLoading={false}
				busy={false}
				collapsed={false}
				onToggleCollapsed={vi.fn()}
				onOpenDialog={vi.fn()}
				onTriggerImport={vi.fn()}
				onDropSkillFile={vi.fn()}
				onUseSkill={vi.fn()}
			/>,
		);
		expect(screen.getByText("class-exam-review")).toBeTruthy();
		expect(screen.queryByText("班级试卷讲评")).toBeNull();

		rerender(
			<PrivateSkillsSection
				skills={[skill]}
				query="讲评"
				isLoading={false}
				busy={false}
				collapsed={false}
				onToggleCollapsed={vi.fn()}
				onOpenDialog={vi.fn()}
				onTriggerImport={vi.fn()}
				onDropSkillFile={vi.fn()}
				onUseSkill={vi.fn()}
			/>,
		);
		expect(screen.getByText("没有匹配的私有技能")).toBeTruthy();
		expect(screen.queryByText("班级试卷讲评")).toBeNull();
	});
});
