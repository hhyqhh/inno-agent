import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InnoModelInfo } from "../../types/settings.js";
import { TooltipProvider } from "../ui/index.js";
import { ModelPicker, type ModelPickerProps } from "./ModelPicker.js";

const MODEL: InnoModelInfo = {
	provider: "openai",
	id: "gpt-5.4",
	name: "GPT-5.4",
	reasoning: true,
	input: ["text"],
	contextWindow: 128_000,
	maxTokens: 8_192,
	thinkingLevels: ["off", "low", "high"],
	thinkingLevel: "low",
	chatThinkingLevel: "low",
};

function renderPicker(overrides: Partial<ModelPickerProps> = {}) {
	const props: ModelPickerProps = {
		models: [MODEL],
		currentModel: MODEL,
		open: true,
		onOpenChange: vi.fn(),
		onSelect: vi.fn(),
		onThinkingLevelChange: vi.fn(),
		isSavingModel: false,
		isSavingThinkingLevel: false,
		locked: false,
		onOpenSettings: vi.fn(),
		...overrides,
	};
	return render(
		<TooltipProvider delayDuration={0}>
			<ModelPicker {...props} />
		</TooltipProvider>,
	);
}

describe("ModelPicker thinking-level preview reset", () => {
	afterEach(() => {
		cleanup();
	});

	it("resets optimistic previewLevel once saving settles even if currentLevel did not change", () => {
		const onThinkingLevelChange = vi.fn();
		const { rerender } = renderPicker({ onThinkingLevelChange });

		const slider = screen.getByRole("slider");
		fireEvent.change(slider, { target: { value: "2" } });
		fireEvent.keyUp(slider, { key: "ArrowRight" });
		expect(onThinkingLevelChange).toHaveBeenCalledWith("high");
		expect(screen.getByTestId("composer-thinking-value").textContent).toContain("高");

		// Simulate save start and failure (saving ends with currentLevel still "low").
		rerender(
			<TooltipProvider delayDuration={0}>
				<ModelPicker
					models={[MODEL]}
					currentModel={MODEL}
					open={true}
					onOpenChange={vi.fn()}
					onSelect={vi.fn()}
					onThinkingLevelChange={onThinkingLevelChange}
					isSavingModel={false}
					isSavingThinkingLevel={true}
					locked={false}
					onOpenSettings={vi.fn()}
				/>
			</TooltipProvider>,
		);
		rerender(
			<TooltipProvider delayDuration={0}>
				<ModelPicker
					models={[MODEL]}
					currentModel={MODEL}
					open={true}
					onOpenChange={vi.fn()}
					onSelect={vi.fn()}
					onThinkingLevelChange={onThinkingLevelChange}
					isSavingModel={false}
					isSavingThinkingLevel={false}
					locked={false}
					onOpenSettings={vi.fn()}
				/>
			</TooltipProvider>,
		);

		expect(screen.getByTestId("composer-thinking-value").textContent).toContain("低");
	});
});
