// @vitest-environment jsdom
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithTooltipProvider as render } from "../../test-utils.js";
import { useSkillsStore } from "../../../stores/skills-store.js";
import { SmartInputOverlay } from "./SmartInputOverlay.js";
import type { SmartInputEngine } from "./engine.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, fallback?: string) => fallback ?? key,
		i18n: { language: "zh-CN" },
	}),
}));

afterEach(() => {
	cleanup();
	useSkillsStore.setState({ displayCopies: {}, hasLoaded: false });
});

describe("SmartInputOverlay agent skill picker localization", () => {
	it("shows localized Chinese names and descriptions from displayCopies and loads skills when missing", () => {
		const loadSpy = vi.spyOn(useSkillsStore.getState(), "load").mockResolvedValue();
		useSkillsStore.setState({
			hasLoaded: false,
			displayCopies: {
				"aetherviz-master": {
					displayName: { zh: "AetherViz 教学可视化", en: "AetherViz Teaching Visualizer" },
					description: { zh: "交互式教学网页", en: "Interactive teaching page" },
				},
			},
		});

		const mockEngine = { slots: [], hideTooltip: vi.fn() } as unknown as SmartInputEngine;
		render(
			<SmartInputOverlay
				engine={mockEngine}
				panel={{ kind: "agent", anchor: { left: 10, bottom: 20 } }}
				onClose={vi.fn()}
				onOpenPanel={vi.fn()}
				workspaceFiles={[]}
				workspaceFilesLoading={false}
				attachments={[]}
				takeAttachment={() => undefined}
				onWorkspaceHighlight={vi.fn()}
				refreshKey={0}
				onOpenFilePreview={vi.fn()}
				agentCommands={[
					{ name: "skill:aetherviz-master", description: "raw desc", source: "skill" },
					{ name: "skill:docx", description: "Word docs", source: "skill" },
				]}
				onSelectAgentCommand={vi.fn()}
				onOpenSkillPanel={vi.fn()}
			/>,
		);

		expect(loadSpy).toHaveBeenCalledTimes(1);
		expect(screen.getAllByText("AetherViz 教学可视化").length).toBeGreaterThan(0);
		expect(screen.getAllByText("Word 文档").length).toBeGreaterThan(0);
		expect(screen.getByText("交互式教学网页")).not.toBeNull();
		expect(screen.queryByText("aetherviz-master")).toBeNull();
		loadSpy.mockRestore();
	});
});
