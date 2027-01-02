// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { LinkedWorkspacesSummary, SkillChoice, WorkspaceLinks } from "./WorkspaceChoices.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, params?: { name?: string; label?: string; count?: number }) =>
			params?.name
				? `${key}:${params.name}`
				: params?.label
					? `${key}:${params.label}`
					: params?.count !== undefined
						? `${key}:${params.count}`
						: key,
	}),
}));

afterEach(cleanup);

describe("WorkspaceChoices SkillChoice", () => {
	it("renders a Lock slot without SkillBadge for private skills and leaves them unselectable", () => {
		const onDetails = vi.fn();
		const { container } = render(
			<SkillChoice
				name="workspace-secret-skill"
				label="Private Skill"
				description="Workspace only"
				status="private"
				checked={false}
				busy={false}
				importing={false}
				onDetails={onDetails}
				onToggle={vi.fn()}
			/>,
		);

		expect(container.querySelector("img")).toBeNull();
		expect(screen.queryByRole("checkbox")).toBeNull();
		expect(screen.getByText("home.privateSkill")).toBeTruthy();

		const lockIcon = container.querySelector("svg.lucide-lock");
		expect(lockIcon).not.toBeNull();
		expect(lockIcon?.parentElement?.className).toContain("h-7");
		expect(lockIcon?.parentElement?.className).toContain("w-7");

		fireEvent.click(screen.getByRole("button", { name: "workspace.skillDetail Private Skill" }));
		expect(onDetails).toHaveBeenCalledTimes(1);
	});

	it("renders SkillBadge sm for curated skills with fallback on error and supports toggling", () => {
		const onToggle = vi.fn();
		const { container } = render(
			<SkillChoice
				name="docx"
				label="Word 文档"
				description="Edit docx"
				category="文档处理"
				status="ready"
				recommendation="recommended"
				checked
				busy={false}
				importing={false}
				onDetails={vi.fn()}
				onToggle={onToggle}
			/>,
		);

		const img = container.querySelector("img");
		expect(img).not.toBeNull();
		expect(img?.getAttribute("src")).toBe("/skill-icons/docx.svg");
		expect(img?.getAttribute("width")).toBe("28");
		expect(img?.parentElement?.className).toContain("h-7");
		expect(img?.parentElement?.className).toContain("w-7");
		expect(screen.getByText("home.recommended")).toBeTruthy();

		fireEvent.click(screen.getByRole("checkbox", { name: "docx" }));
		expect(onToggle).toHaveBeenCalledTimes(1);

		fireEvent.error(img!);
		expect(container.querySelector("img")).toBeNull();
		expect(container.querySelector('svg[width="22"]')).not.toBeNull();
	});
});

describe("WorkspaceChoices WorkspaceLinks", () => {
	const sampleWorkspaces = [
		{
			id: "ws-math",
			name: "AI4Math",
			relPath: "ws-math",
			isTemp: false,
			sessionIds: ["s1", "s2", "s3"],
			privateSkillNames: ["lean-helper"],
			createdAt: "",
			updatedAt: "",
		},
		{
			id: "ws-plan",
			name: "备课与教案编写",
			relPath: "ws-plan",
			isTemp: false,
			purpose: "生成教案与分层练习",
			createdAt: "",
			updatedAt: "",
		},
		{
			id: "ws-empty",
			name: "空白工作区",
			relPath: "ws-empty",
			isTemp: false,
			createdAt: "",
			updatedAt: "",
		},
	];

	it("renders layered folder artwork, fallback metadata, and toggles selection", () => {
		const onToggle = vi.fn();
		const { container } = render(
			<WorkspaceLinks workspaces={sampleWorkspaces} selected={["ws-math"]} onToggle={onToggle} />,
		);

		expect(container.querySelectorAll(".inno-home-folder-art")).toHaveLength(3);
		expect(container.querySelector(".inno-home-folder-svg")).toBeNull();
		expect(screen.getByText("home.sessionCount:3 · home.privateSkillCount:1")).toBeTruthy();
		expect(screen.getByText("生成教案与分层练习")).toBeTruthy();
		expect(screen.getByText("home.noPurpose")).toBeTruthy();

		const mathCard = screen.getByText("AI4Math").closest("label");
		expect(mathCard?.getAttribute("data-checked")).toBe("true");
		const planCheckbox = screen.getByRole<HTMLInputElement>("checkbox", { name: "备课与教案编写" });
		expect(planCheckbox.checked).toBe(false);

		fireEvent.click(screen.getByText("备课与教案编写"));
		expect(onToggle).toHaveBeenCalledWith("ws-plan");
	});

	it("filters by search and linked tab and resets from the empty state", () => {
		render(<WorkspaceLinks workspaces={sampleWorkspaces} selected={[]} onToggle={vi.fn()} />);

		fireEvent.click(screen.getByRole("radio", { name: "home.linkedCount:0" }));
		expect(screen.getByText("home.noLinked")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "home.showWorkspaces" }));
		expect(screen.getByText("AI4Math")).toBeTruthy();

		fireEvent.change(screen.getByRole("textbox", { name: "workspace.searchPlaceholder" }), {
			target: { value: "不存在" },
		});
		expect(screen.getByText("workspace.noResults")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "home.clearSearch" }));
		expect(screen.getByText("备课与教案编写")).toBeTruthy();
	});

	it("renders linked workspace summary chips in footer and supports single unlink and clear", () => {
		const onToggle = vi.fn();
		const onClear = vi.fn();
		const { container, rerender } = render(
			<LinkedWorkspacesSummary
				workspaces={sampleWorkspaces}
				selected={[]}
				onToggle={onToggle}
				onClear={onClear}
			/>,
		);
		expect(container.firstChild).toBeNull();

		rerender(
			<LinkedWorkspacesSummary
				workspaces={sampleWorkspaces}
				selected={["ws-math", "ws-plan"]}
				onToggle={onToggle}
				onClear={onClear}
			/>,
		);
		expect(container.querySelectorAll(".inno-home-folder-art")).toHaveLength(2);
		expect(screen.getByText("home.linkCount:2")).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "home.deselectCard:AI4Math" }));
		expect(onToggle).toHaveBeenCalledWith("ws-math");

		fireEvent.click(screen.getByRole("button", { name: "home.clearSelected" }));
		expect(onClear).toHaveBeenCalledTimes(1);
	});
});
