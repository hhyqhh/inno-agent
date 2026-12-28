// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { SkillChoice } from "./WorkspaceChoices.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, params?: { name?: string }) => (params?.name ? `${key}:${params.name}` : key),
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
