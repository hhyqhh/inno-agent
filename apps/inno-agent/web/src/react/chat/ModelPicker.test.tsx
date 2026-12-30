import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import i18n from "../../i18n/index.js";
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
	afterEach(async () => {
		cleanup();
		if (i18n.language !== "zh-CN") {
			await act(async () => {
				await i18n.changeLanguage("zh-CN");
			});
		}
	});

	it("resets optimistic previewLevel once saving settles even if currentLevel did not change", () => {
		const onThinkingLevelChange = vi.fn();
		const { rerender } = renderPicker({ onThinkingLevelChange });

		const slider = screen.getByRole("slider");
		fireEvent.change(slider, { target: { value: "2" } });
		fireEvent.keyUp(slider, { key: "ArrowRight" });
		expect(onThinkingLevelChange).toHaveBeenCalledWith("high");
		expect(screen.getByTestId("composer-thinking-value").textContent).toContain("高");
		expect(screen.getByTestId("composer-model-thinking").textContent).toBe("高");
		expect(screen.getByTestId("composer-model-thinking").getAttribute("data-max")).toBe("true");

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
		expect(screen.getByTestId("composer-model-thinking").textContent).toBe("低");
		expect(screen.getByTestId("composer-model-thinking").getAttribute("data-max")).toBeNull();
	});

	it("passes model.thinkingLevel verbatim when clearOnDefault is false", () => {
		const onThinkingLevelChange = vi.fn();
		renderPicker({
			currentModel: { ...MODEL, thinkingLevel: "low", chatThinkingLevel: "high" },
			clearOnDefault: false,
			onThinkingLevelChange,
		});

		const slider = screen.getByRole("slider");
		fireEvent.change(slider, { target: { value: "0" } });
		fireEvent.keyUp(slider, { key: "ArrowLeft" });
		fireEvent.change(slider, { target: { value: "1" } });
		fireEvent.keyUp(slider, { key: "ArrowRight" });
		expect(onThinkingLevelChange).toHaveBeenLastCalledWith("low");
	});
});

describe("ModelPicker trigger thinking summary", () => {
	afterEach(async () => {
		cleanup();
		if (i18n.language !== "zh-CN") {
			await act(async () => {
				await i18n.changeLanguage("zh-CN");
			});
		}
	});

	it("shows muted text for off and non-max stops and gradient styling at the highest stop", () => {
		const deepseekModel: InnoModelInfo = {
			...MODEL,
			id: "deepseek-v4-1-flash",
			name: "DeepSeek V4.1 Flash",
			thinkingLevels: ["off", "low", "high", "xhigh"],
			thinkingLabels: { xhigh: "max" },
			thinkingLevel: "off",
			chatThinkingLevel: "off",
		};
		const { rerender } = renderPicker({ models: [deepseekModel], currentModel: deepseekModel, open: false });

		const tag = () => screen.getByTestId("composer-model-thinking");
		expect(tag().textContent).toBe("关闭");
		expect(tag().getAttribute("data-max")).toBeNull();
		expect(tag().className).toContain("text-inno-text-faint");

		const highModel: InnoModelInfo = { ...deepseekModel, chatThinkingLevel: "high" };
		rerender(
			<TooltipProvider delayDuration={0}>
				<ModelPicker
					models={[highModel]}
					currentModel={highModel}
					open={false}
					onOpenChange={vi.fn()}
					onSelect={vi.fn()}
					onThinkingLevelChange={vi.fn()}
					isSavingModel={false}
					isSavingThinkingLevel={false}
					locked={false}
					onOpenSettings={vi.fn()}
				/>
			</TooltipProvider>,
		);
		expect(tag().textContent).toBe("高");
		expect(tag().getAttribute("data-max")).toBeNull();
		expect(tag().className).toContain("text-inno-text-faint");

		const maxModel: InnoModelInfo = { ...deepseekModel, chatThinkingLevel: "xhigh" };
		rerender(
			<TooltipProvider delayDuration={0}>
				<ModelPicker
					models={[maxModel]}
					currentModel={maxModel}
					open={false}
					onOpenChange={vi.fn()}
					onSelect={vi.fn()}
					onThinkingLevelChange={vi.fn()}
					isSavingModel={false}
					isSavingThinkingLevel={false}
					locked={false}
					onOpenSettings={vi.fn()}
				/>
			</TooltipProvider>,
		);
		expect(tag().textContent).toBe("最高");
		expect(tag().getAttribute("data-max")).toBe("true");
		expect(tag().className).toContain("--inno-thinking-max-gradient");
		expect(tag().className).toContain("bg-clip-text");
		// Never animate color across transparent when stepping down from max.
		expect(tag().className).not.toContain("transition-colors");
		expect(tag().className).not.toContain("text-transparent");
	});

	it("renders compact English labels (Max / XHigh / Off) when switched to en", async () => {
		await act(async () => {
			await i18n.changeLanguage("en");
		});
		const gradedModel: InnoModelInfo = {
			...MODEL,
			thinkingLevels: ["off", "low", "high", "xhigh", "max"],
			thinkingLevel: "xhigh",
			chatThinkingLevel: "xhigh",
		};
		const { rerender } = renderPicker({ models: [gradedModel], currentModel: gradedModel, open: false });

		expect(screen.getByTestId("composer-model-thinking").textContent).toBe("XHigh");
		expect(screen.getByTestId("composer-model-thinking").getAttribute("data-max")).toBeNull();

		const maxModel: InnoModelInfo = { ...gradedModel, chatThinkingLevel: "max" };
		rerender(
			<TooltipProvider delayDuration={0}>
				<ModelPicker
					models={[maxModel]}
					currentModel={maxModel}
					open={false}
					onOpenChange={vi.fn()}
					onSelect={vi.fn()}
					onThinkingLevelChange={vi.fn()}
					isSavingModel={false}
					isSavingThinkingLevel={false}
					locked={false}
					onOpenSettings={vi.fn()}
				/>
			</TooltipProvider>,
		);
		expect(screen.getByTestId("composer-model-thinking").textContent).toBe("Max");
		expect(screen.getByTestId("composer-model-thinking").getAttribute("data-max")).toBe("true");

		const offModel: InnoModelInfo = { ...gradedModel, chatThinkingLevel: "off" };
		rerender(
			<TooltipProvider delayDuration={0}>
				<ModelPicker
					models={[offModel]}
					currentModel={offModel}
					open={false}
					onOpenChange={vi.fn()}
					onSelect={vi.fn()}
					onThinkingLevelChange={vi.fn()}
					isSavingModel={false}
					isSavingThinkingLevel={false}
					locked={false}
					onOpenSettings={vi.fn()}
				/>
			</TooltipProvider>,
		);
		expect(screen.getByTestId("composer-model-thinking").textContent).toBe("Off");
		expect(screen.getByTestId("composer-model-thinking").getAttribute("data-max")).toBeNull();
	});

	it("treats the enabled stop of a binary toggle model as max gradient and hides fixed single-stop / non-reasoning models", () => {
		const toggleOnModel: InnoModelInfo = {
			...MODEL,
			thinkingLevels: ["off", "high"],
			thinkingLabels: { high: "on" },
			thinkingLevel: "high",
			chatThinkingLevel: "high",
		};
		const { rerender } = renderPicker({ models: [toggleOnModel], currentModel: toggleOnModel, open: false });
		expect(screen.getByTestId("composer-model-thinking").textContent).toBe("开启");
		expect(screen.getByTestId("composer-model-thinking").getAttribute("data-max")).toBe("true");

		const toggleOffModel: InnoModelInfo = { ...toggleOnModel, chatThinkingLevel: "off" };
		rerender(
			<TooltipProvider delayDuration={0}>
				<ModelPicker
					models={[toggleOffModel]}
					currentModel={toggleOffModel}
					open={false}
					onOpenChange={vi.fn()}
					onSelect={vi.fn()}
					onThinkingLevelChange={vi.fn()}
					isSavingModel={false}
					isSavingThinkingLevel={false}
					locked={false}
					onOpenSettings={vi.fn()}
				/>
			</TooltipProvider>,
		);
		expect(screen.getByTestId("composer-model-thinking").textContent).toBe("关闭");
		expect(screen.getByTestId("composer-model-thinking").getAttribute("data-max")).toBeNull();

		const singleStopModel: InnoModelInfo = {
			...MODEL,
			thinkingLevels: ["high"],
			thinkingLabels: { high: "on" },
			thinkingLevel: "high",
			chatThinkingLevel: "high",
		};
		rerender(
			<TooltipProvider delayDuration={0}>
				<ModelPicker
					models={[singleStopModel]}
					currentModel={singleStopModel}
					open={false}
					onOpenChange={vi.fn()}
					onSelect={vi.fn()}
					onThinkingLevelChange={vi.fn()}
					isSavingModel={false}
					isSavingThinkingLevel={false}
					locked={false}
					onOpenSettings={vi.fn()}
				/>
			</TooltipProvider>,
		);
		expect(screen.queryByTestId("composer-model-thinking")).toBeNull();

		const nonReasoningModel: InnoModelInfo = {
			...MODEL,
			reasoning: false,
			thinkingLevels: undefined,
		};
		rerender(
			<TooltipProvider delayDuration={0}>
				<ModelPicker
					models={[nonReasoningModel]}
					currentModel={nonReasoningModel}
					open={false}
					onOpenChange={vi.fn()}
					onSelect={vi.fn()}
					onThinkingLevelChange={vi.fn()}
					isSavingModel={false}
					isSavingThinkingLevel={false}
					locked={false}
					onOpenSettings={vi.fn()}
				/>
			</TooltipProvider>,
		);
		expect(screen.queryByTestId("composer-model-thinking")).toBeNull();
	});

	it("updates trigger live during drag, clears uncommitted preview on close, and preserves committed preview while saving", () => {
		const onThinkingLevelChange = vi.fn();
		const { rerender } = renderPicker({ onThinkingLevelChange, open: true });

		const slider = screen.getByRole("slider");
		fireEvent.change(slider, { target: { value: "2" } });
		expect(screen.getByTestId("composer-model-thinking").textContent).toBe("高");
		expect(screen.getByTestId("composer-model-thinking").getAttribute("data-max")).toBe("true");

		// Close without committing -> uncommitted preview reverts immediately.
		rerender(
			<TooltipProvider delayDuration={0}>
				<ModelPicker
					models={[MODEL]}
					currentModel={MODEL}
					open={false}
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
		expect(screen.getByTestId("composer-model-thinking").textContent).toBe("低");
		expect(screen.getByTestId("composer-model-thinking").getAttribute("data-max")).toBeNull();

		// Reopen, commit, then close while still saving -> trigger keeps optimistic level without flicker.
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
		const sliderReopened = screen.getByRole("slider");
		fireEvent.change(sliderReopened, { target: { value: "2" } });
		fireEvent.keyUp(sliderReopened, { key: "ArrowRight" });
		rerender(
			<TooltipProvider delayDuration={0}>
				<ModelPicker
					models={[MODEL]}
					currentModel={MODEL}
					open={false}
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
		expect(screen.getByTestId("composer-model-thinking").textContent).toBe("高");
		expect(screen.getByTestId("composer-model-thinking").getAttribute("data-max")).toBe("true");
	});
});
