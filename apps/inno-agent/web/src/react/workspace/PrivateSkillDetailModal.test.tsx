// @vitest-environment jsdom
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspacePrivateSkill } from "../../types/workspace.js";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { PrivateSkillDetailModal } from "./PrivateSkillDetailModal.js";
import { PrivateSkillDialogHost } from "./PrivateSkillDialogs.js";

const getContent = vi.hoisted(() => vi.fn());
const saveContent = vi.hoisted(() => vi.fn());

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, opts?: string | Record<string, unknown>) => {
			if (typeof opts === "string") return opts;
			if (opts && typeof opts.defaultValue === "string") return opts.defaultValue;
			return key;
		},
		i18n: { language: "zh-CN" },
	}),
}));

vi.mock("../../api/workspace.js", () => ({
	getWorkspacePrivateSkillContent: getContent,
	saveWorkspacePrivateSkillContent: saveContent,
}));

vi.mock("../MarkdownArtifact.js", () => ({
	MarkdownArtifact: ({ content }: { content: string }) => <div data-testid="md-preview">{content}</div>,
}));

vi.mock("../LazyMarkdownEditor.js", () => ({
	LazyMarkdownEditor: ({ value }: { value: string }) => <textarea aria-label="md-editor" defaultValue={value} />,
}));

const SKILL: WorkspacePrivateSkill = {
	key: "class-exam-review",
	displayName: "class-exam-review",
	description: "生成班级学情分析与讲评方案",
	icon: "layers",
	format: "dir",
	path: ".skills/class-exam-review/SKILL.md",
	updatedAt: "2026-07-13T00:00:00Z",
};

describe("PrivateSkillDetailModal and PrivateSkillIconGrid", () => {
	beforeEach(() => {
		getContent.mockResolvedValue({ ...SKILL, content: "# 讲评", files: [] });
	});

	afterEach(() => {
		cleanup();
		vi.clearAllMocks();
	});

	it("omits SegmentedControl, binds dot separators with /skill key, and uses clean 600px/780px widths", async () => {
		render(
			<PrivateSkillDetailModal
				skill={SKILL}
				workspaceId="ws-1"
				workspaceName="临时工作区"
				allSkills={[SKILL]}
				busy={false}
				onClose={vi.fn()}
				onOpenIconPicker={vi.fn()}
				onRequestDelete={vi.fn()}
				onUseInChat={vi.fn()}
				onUpdateMeta={vi.fn().mockResolvedValue(undefined)}
			/>,
		);

		const dialog = screen.getByRole("dialog", { name: "class-exam-review" });
		expect(within(dialog).queryByRole("radiogroup")).toBeNull();
		expect(dialog.className).toContain("w-[min(600px,calc(100vw-32px))]");

		// Ensure the dot separator wraps with the /skill code element instead of being orphaned.
		const codeEl = within(dialog).getByText("/skill:class-exam-review");
		expect(codeEl.parentElement?.className).toContain("whitespace-nowrap");
		expect(codeEl.parentElement?.textContent).toBe("·/skill:class-exam-review");

		// Edit meta stays at 600px without the gray-blue outer box and uses square rounded-xl icon buttons.
		fireEvent.click(within(dialog).getByRole("button", { name: "编辑" }));
		expect(within(dialog).queryByRole("radiogroup")).toBeNull();
		expect(dialog.className).toContain("w-[min(600px,calc(100vw-32px))]");
		const form = dialog.querySelector("#private-skill-meta-form");
		expect(form?.className).not.toContain("bg-[var(--inno-surface-muted)]");

		const activeIcon = within(dialog).getByRole("button", { name: "叠层", pressed: true });
		expect(activeIcon.className).toContain("rounded-xl");
		expect(activeIcon.className).toContain("h-11");
		expect(activeIcon.className).toContain("w-11");
		expect(activeIcon.querySelector("span")?.className).toContain("text-inno-bg");
		expect(activeIcon.querySelector("span")?.className).not.toContain("text-white");

		// Cancel returns to preview; edit content widens dialog to 780px.
		fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
		fireEvent.click(within(dialog).getByRole("button", { name: "编辑正文" }));
		expect(dialog.className).toContain("w-[min(780px,calc(100vw-32px))]");
		expect(within(dialog).queryByRole("radiogroup")).toBeNull();
	});

	it("shares the square rounded-xl icon grid in create and icon-picker dialogs", () => {
		const { rerender } = render(
			<PrivateSkillDialogHost
				dialog={{ mode: "create" }}
				workspaceId="ws-1"
				workspaceName="临时工作区"
				allSkills={[SKILL]}
				busy={false}
				onClose={vi.fn()}
				onChangeMode={vi.fn()}
				onUseInChat={vi.fn()}
				onCreate={vi.fn().mockResolvedValue(undefined)}
				onUpdate={vi.fn().mockResolvedValue(undefined)}
				onDelete={vi.fn().mockResolvedValue(undefined)}
			/>,
		);

		const createDialog = screen.getByRole("dialog", { name: "新建私有技能" });
		expect(createDialog.className).toContain("w-[min(460px,92vw)]");
		const createButtons = within(within(createDialog).getByRole("group", { name: "私有技能图标" })).getAllByRole("button");
		expect(createButtons).toHaveLength(8);
		expect(createButtons[0].className).toContain("rounded-xl");
		expect(createButtons[0].className).toContain("h-11");
		expect(createButtons[0].className).toContain("w-11");

		rerender(
			<PrivateSkillDialogHost
				dialog={{ mode: "icons", skill: SKILL }}
				workspaceId="ws-1"
				workspaceName="临时工作区"
				allSkills={[SKILL]}
				busy={false}
				onClose={vi.fn()}
				onChangeMode={vi.fn()}
				onUseInChat={vi.fn()}
				onCreate={vi.fn().mockResolvedValue(undefined)}
				onUpdate={vi.fn().mockResolvedValue(undefined)}
				onDelete={vi.fn().mockResolvedValue(undefined)}
			/>,
		);

		const iconDialog = screen.getByRole("dialog", { name: "更换图标" });
		const activeLarge = within(iconDialog).getByRole("button", { name: "叠层", pressed: true });
		expect(activeLarge.className).toContain("rounded-xl");
		expect(activeLarge.querySelector("span:last-child")?.className).toContain("text-inno-bg");
	});
});
