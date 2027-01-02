import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MotionConfig } from "motion/react";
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

describe("ModelPicker custom model badge", () => {
	afterEach(async () => {
		cleanup();
		if (i18n.language !== "zh-CN") {
			await act(async () => {
				await i18n.changeLanguage("zh-CN");
			});
		}
	});

	it("shows a localized custom badge only for non-preset providers", async () => {
		const presetModel: InnoModelInfo = {
			...MODEL,
			provider: "deepseek",
			id: "deepseek-chat",
			name: "DeepSeek Chat",
		};
		const customModel: InnoModelInfo = {
			...MODEL,
			provider: "my-relay",
			id: "gpt-6.3-astra",
			name: "GPT-6.3 Astra",
		};
		renderPicker({ models: [presetModel, customModel], currentModel: presetModel, open: true });

		const presetOption = screen.getByRole("option", { name: "DeepSeek Chat" });
		const customOption = screen.getByRole("option", { name: /GPT-6\.3 Astra/ });

		expect(presetOption.querySelector(".inno-composer-model-option-custom-badge")).toBeNull();
		const badge = customOption.querySelector(".inno-composer-model-option-custom-badge");
		expect(badge?.textContent).toBe("自定义");
		expect(customOption.querySelector(".inno-composer-model-option-custom-star")).toBeNull();

		await act(async () => {
			await i18n.changeLanguage("en");
		});
		expect(customOption.querySelector(".inno-composer-model-option-custom-badge")?.textContent).toBe("Custom");
	});

	it("shows the full model name tooltip on hover only when the option name is truncated", async () => {
		const longName = "Qwen3-235B-A22B-Instruct-2507-Thinking-Preview";
		const longModel: InnoModelInfo = {
			...MODEL,
			provider: "my-relay",
			id: "qwen3-235b-instruct",
			name: longName,
		};
		renderPicker({ models: [longModel], currentModel: longModel, open: true });

		const nameEl = screen.getByRole("option", { name: new RegExp(longName) }).querySelector<HTMLElement>(".inno-composer-model-option-name")!;
		Object.defineProperty(nameEl, "clientWidth", { configurable: true, value: 160 });
		Object.defineProperty(nameEl, "scrollWidth", { configurable: true, value: 160 });

		fireEvent.pointerMove(nameEl, { pointerType: "mouse" });
		expect(screen.queryByRole("tooltip")).toBeNull();

		fireEvent.pointerLeave(nameEl);
		Object.defineProperty(nameEl, "scrollWidth", { configurable: true, value: 320 });
		fireEvent.pointerMove(nameEl, { pointerType: "mouse" });
		const tooltip = await screen.findByRole("tooltip");
		expect(tooltip.textContent).toBe(longName);
	});
});

describe("ModelPicker thinking-level badge width transition", () => {
	afterEach(async () => {
		vi.restoreAllMocks();
		cleanup();
		if (i18n.language !== "zh-CN") {
			await act(async () => {
				await i18n.changeLanguage("zh-CN");
			});
		}
	});

	it("smoothly animates badge width on XHigh -> Max and retargets cleanly mid-flight", async () => {
		await act(async () => {
			await i18n.changeLanguage("en");
		});
		const model: InnoModelInfo = {
			...MODEL,
			thinkingLevels: ["low", "medium", "high", "xhigh", "max"],
			thinkingLevel: "xhigh",
			chatThinkingLevel: "xhigh",
		};
		const naturalWidths: Record<string, number> = {
			Low: 48,
			Medium: 68,
			High: 48,
			XHigh: 56,
			Max: 48,
		};
		let activeWidth: number | null = null;
		const animations: Array<{
			playState: AnimationPlayState;
			cancel: ReturnType<typeof vi.fn>;
			onfinish: (() => void) | null;
			oncancel: (() => void) | null;
		}> = [];
		const animateSpy = vi.fn(() => {
			const entry = {
				playState: "running" as AnimationPlayState,
				cancel: vi.fn(() => {
					entry.playState = "idle";
					activeWidth = null;
				}),
				onfinish: null as (() => void) | null,
				oncancel: null as (() => void) | null,
			};
			animations.push(entry);
			return entry as unknown as Animation;
		});
		const origGetComputedStyle = window.getComputedStyle.bind(window);
		vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
			const base = origGetComputedStyle(el, pseudo);
			if (el instanceof HTMLElement && el.dataset.testid === "composer-thinking-value") {
				const label = el.querySelector(".inno-ui-rolling-label")?.getAttribute("title") ?? "";
				const width = activeWidth ?? naturalWidths[label] ?? 48;
				return new Proxy(base, {
					get(target, prop) {
						if (prop === "width") return `${width}px`;
						const val = Reflect.get(target, prop);
						return typeof val === "function" ? val.bind(target) : val;
					},
				});
			}
			return base;
		});
		Object.defineProperty(HTMLElement.prototype, "animate", {
			configurable: true,
			writable: true,
			value: animateSpy,
		});

		try {
			renderPicker({ models: [model], currentModel: model, open: true });
			// Initial mount records natural width without running a transition.
			expect(animateSpy).not.toHaveBeenCalled();

			const slider = screen.getByRole("slider");
			// XHigh (56px) -> Max (48px)
			fireEvent.change(slider, { target: { value: "4" } });
			expect(animateSpy).toHaveBeenCalledTimes(1);
			expect(animateSpy).toHaveBeenLastCalledWith(
				[{ width: "56px" }, { width: "48px" }],
				{ duration: 220, easing: "cubic-bezier(0.4, 0, 0.2, 1)" },
			);

			// Mid-flight scrub back to Medium (68px) while currently interpolated at 52px.
			activeWidth = 52;
			fireEvent.change(slider, { target: { value: "1" } });
			expect(animations[0]?.cancel).toHaveBeenCalledTimes(1);
			expect(animateSpy).toHaveBeenCalledTimes(2);
			expect(animateSpy).toHaveBeenLastCalledWith(
				[{ width: "52px" }, { width: "68px" }],
				{ duration: 220, easing: "cubic-bezier(0.4, 0, 0.2, 1)" },
			);

			// Animation already finished before onfinish fired: fall back to settled Medium width (68px) -> Low (48px).
			animations[1]!.playState = "finished";
			activeWidth = null;
			fireEvent.change(slider, { target: { value: "0" } });
			expect(animateSpy).toHaveBeenCalledTimes(3);
			expect(animateSpy).toHaveBeenLastCalledWith(
				[{ width: "68px" }, { width: "48px" }],
				{ duration: 220, easing: "cubic-bezier(0.4, 0, 0.2, 1)" },
			);

			// Stepping between equal-width stops (Low 48px -> High 48px) skips animation.
			animations[2]!.playState = "finished";
			animations[2]!.onfinish?.();
			activeWidth = null;
			fireEvent.change(slider, { target: { value: "2" } });
			expect(animateSpy).toHaveBeenCalledTimes(3);
		} finally {
			delete (HTMLElement.prototype as { animate?: unknown }).animate;
		}
	});

	it("skips badge width animation when reduced motion is enabled", async () => {
		await act(async () => {
			await i18n.changeLanguage("en");
		});
		const model: InnoModelInfo = {
			...MODEL,
			thinkingLevels: ["xhigh", "max"],
			thinkingLevel: "xhigh",
			chatThinkingLevel: "xhigh",
		};
		const animateSpy = vi.fn();
		const origGetComputedStyle = window.getComputedStyle.bind(window);
		vi.spyOn(window, "getComputedStyle").mockImplementation((el, pseudo) => {
			const base = origGetComputedStyle(el, pseudo);
			if (el instanceof HTMLElement && el.dataset.testid === "composer-thinking-value") {
				const label = el.querySelector(".inno-ui-rolling-label")?.getAttribute("title") ?? "";
				return new Proxy(base, {
					get(target, prop) {
						if (prop === "width") return label === "XHigh" ? "56px" : "48px";
						const val = Reflect.get(target, prop);
						return typeof val === "function" ? val.bind(target) : val;
					},
				});
			}
			return base;
		});
		Object.defineProperty(HTMLElement.prototype, "animate", {
			configurable: true,
			writable: true,
			value: animateSpy,
		});

		try {
			render(
				<MotionConfig reducedMotion="always">
					<TooltipProvider delayDuration={0}>
						<ModelPicker
							models={[model]}
							currentModel={model}
							open={true}
							onOpenChange={vi.fn()}
							onSelect={vi.fn()}
							onThinkingLevelChange={vi.fn()}
							isSavingModel={false}
							isSavingThinkingLevel={false}
							locked={false}
							onOpenSettings={vi.fn()}
						/>
					</TooltipProvider>
				</MotionConfig>,
			);
			fireEvent.change(screen.getByRole("slider"), { target: { value: "1" } });
			expect(animateSpy).not.toHaveBeenCalled();
		} finally {
			delete (HTMLElement.prototype as { animate?: unknown }).animate;
		}
	});
});
