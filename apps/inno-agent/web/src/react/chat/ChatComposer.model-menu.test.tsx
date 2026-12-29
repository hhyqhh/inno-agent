// @vitest-environment jsdom
import { createRef, useState } from "react";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatComposer, type ChatComposerProps } from "./ChatComposer.js";
import type { InnoModelInfo } from "../../types/settings.js";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
afterEach(cleanup);

const model: InnoModelInfo = {
	id: "test-model", name: "Test model", provider: "test", reasoning: false,
	input: ["text"], contextWindow: 4096, maxTokens: 1024,
};
const thinkingModel: InnoModelInfo = {
	...model, id: "deepseek-flash", name: "DeepSeek Flash", reasoning: true,
	thinkingLevels: ["off", "low", "high", "xhigh"], thinkingLabels: { xhigh: "max" },
};
function props(): ChatComposerProps {
	return {
		inputRef: createRef(), fileInputRef: createRef(), imageInputRef: createRef(),
		mirrorRef: createRef(), hitRef: createRef(), placeholder: "Message", defaultValue: "",
		inlineImages: [], pasteBlocks: [], uploadChips: null,
		modelState: { models: [model], defaultProvider: model.provider, defaultModel: model.id,
			currentModelSupportsNativeImages: false, isSavingModel: false },
		modelOptions: [model], currentModel: model, modelPickerOpen: true, attachMenuOpen: false,
		workspaceFiles: [], smartInputEnabled: false, chatIsSending: false, canReconnect: false,
		isUploading: false, hasSendableContent: false, hasPendingQuestion: false,
		onInput: vi.fn(), onCompositionStart: vi.fn(), onCompositionEnd: vi.fn(), onKeyDown: vi.fn(),
		onPaste: vi.fn(), onFiles: vi.fn(), onImageFiles: vi.fn(), onRemoveInlineImage: vi.fn(),
		onShowPasteInTextField: vi.fn(), onRemovePasteBlock: vi.fn(), onToggleModelPicker: vi.fn(),
		onCloseModelPicker: vi.fn(), onModelSelect: vi.fn(), onOpenModelSettings: vi.fn(),
		onToggleAttachMenu: vi.fn(), onCloseAttachMenu: vi.fn(), onPickWorkspaceFiles: vi.fn(),
		onDropFiles: vi.fn(), onSend: vi.fn(), onStop: vi.fn(), onReconnect: vi.fn(),
	};
}

describe("ChatComposer portaled model panel", () => {
	it("inserts a newline without asking the browser to scroll the page on focus", () => {
		const p = props();
		render(<ChatComposer {...p} modelPickerOpen={false} />);
		const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
		const focus = vi.spyOn(textarea, "focus");
		fireEvent.click(screen.getByRole("button", { name: "chat.insertNewline" }));
		expect(textarea.value).toBe("\n");
		expect(focus).toHaveBeenCalledWith({ preventScroll: true });
		focus.mockRestore();
	});

	it("escapes the composer's overflow clipping parent", () => {
		const { container } = render(<div style={{ overflow: "auto", height: 40 }}><ChatComposer {...props()} /></div>);
		const list = screen.getByRole("listbox", { name: "chat.selectModel" });
		expect(document.body.contains(list)).toBe(true);
		expect(list.closest("[data-radix-popper-content-wrapper]")).not.toBeNull();
		expect(container.contains(list)).toBe(false);
	});

	it("keeps the panel open after a pick so the thinking level can follow", () => {
		const p = props();
		render(<ChatComposer {...p} />);
		const option = screen.getByRole("option", { name: "Test model" });
		fireEvent.pointerDown(option);
		expect(p.onCloseModelPicker).not.toHaveBeenCalled();
		fireEvent.click(option);
		expect(p.onModelSelect).toHaveBeenCalledWith(model);
		expect(p.onCloseModelPicker).not.toHaveBeenCalled();
		expect(screen.getByRole("listbox", { name: "chat.selectModel" })).toBeTruthy();
		expect(screen.getByRole("heading", { name: "chat.selectModel" })).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "chat.manageModels" }));
		expect(p.onOpenModelSettings).toHaveBeenCalledTimes(1);
	});

	it("preserves trigger toggling and dismisses on outside pointer / Escape", async () => {
		const p = props();
		function ControlledComposer() {
			const [open, setOpen] = useState(false);
			return <ChatComposer
				{...p}
				modelPickerOpen={open}
				onToggleModelPicker={() => { p.onToggleModelPicker(); setOpen((value) => !value); }}
				onCloseModelPicker={() => { p.onCloseModelPicker(); setOpen(false); }}
			/>;
		}
		const { container } = render(<ControlledComposer />);
		const trigger = () => container.querySelector<HTMLButtonElement>(".inno-composer-model-trigger")!;
		fireEvent.click(trigger());
		expect(p.onToggleModelPicker).toHaveBeenCalledTimes(1);
		await new Promise((resolve) => window.setTimeout(resolve, 0));
		// A popover defers an outside press to the click, so the same click still reaches its target.
		const outside = container.querySelector(".inno-composer-textarea")!;
		fireEvent.pointerDown(outside, { button: 0, pointerType: "mouse" });
		fireEvent.click(outside);
		await new Promise((resolve) => window.setTimeout(resolve, 0));
		expect(p.onCloseModelPicker).toHaveBeenCalledTimes(1);
		fireEvent.click(trigger());
		await new Promise((resolve) => window.setTimeout(resolve, 0));
		fireEvent.keyDown(document, { key: "Escape" });
		expect(p.onCloseModelPicker).toHaveBeenCalledTimes(2);
	});

	it("removes the portal and dismissal listeners when closed", () => {
		const p = props();
		const { rerender, container } = render(<ChatComposer {...p} />);
		rerender(<ChatComposer {...p} modelPickerOpen={false} />);
		expect(screen.queryByRole("listbox")).toBeNull();
		fireEvent.pointerDown(document.body, { button: 0, pointerType: "mouse" });
		fireEvent.click(document.body);
		fireEvent.keyDown(document, { key: "Escape" });
		expect(p.onCloseModelPicker).not.toHaveBeenCalled();
		expect(container).toBeTruthy();
	});

	it("does not open an empty panel or allow model changes while sending", () => {
		const p = props();
		const { rerender } = render(<ChatComposer {...p} modelOptions={[]} />);
		expect(screen.queryByRole("listbox")).toBeNull();
		rerender(<ChatComposer {...p} chatIsSending />);
		fireEvent.click(screen.getByRole("option", { name: "Test model" }));
		expect(p.onModelSelect).not.toHaveBeenCalled();
	});
});

describe("ChatComposer thinking-level slider", () => {
	function setup(overrides: Partial<ChatComposerProps> = {}) {
		const p = props();
		const ui = (
			<ChatComposer
				{...p}
				modelOptions={[thinkingModel]}
				currentModel={thinkingModel}
				modelState={{ ...p.modelState, models: [thinkingModel], defaultModel: thinkingModel.id, activeThinkingLevel: "high" }}
				{...overrides}
			/>
		);
		return ui;
	}

	it("shows no thinking section for a model that does not reason", () => {
		render(<ChatComposer {...props()} />);
		expect(screen.queryByTestId("composer-thinking")).toBeNull();
	});

	it("names the slider after the session level until the model has one of its own", () => {
		render(setup());
		const slider = screen.getByRole("slider", { name: "chat.thinkingLevel" });
		expect(slider.getAttribute("aria-valuetext")).toBe("settings.thinking.levels.high");
		// One dot per supported stop, and the top stop is named after the depth DeepSeek applies.
		expect(document.querySelectorAll(".inno-ui-slider__stop")).toHaveLength(4);
		expect(screen.getByText("chat.thinkingLevel")).toBeTruthy();
	});

	it("updates the thinking label live while dragging and marks max stop before commit", () => {
		const onThinkingLevelChange = vi.fn();
		render(setup({ onThinkingLevelChange }));
		const slider = screen.getByRole("slider", { name: "chat.thinkingLevel" });
		const valueEl = screen.getByTestId("composer-thinking-value");
		const rollingTitle = () => valueEl.querySelector(".inno-ui-rolling-label")?.getAttribute("title");
		expect(rollingTitle()).toBe("settings.thinking.levels.high");
		expect(valueEl.getAttribute("data-max")).toBeNull();

		fireEvent.change(slider, { target: { value: "3" } });
		expect(rollingTitle()).toBe("settings.thinking.levels.max");
		expect(valueEl.getAttribute("data-max")).toBe("true");
		expect(valueEl.getAttribute("data-tier")).toBe("max");
		expect(valueEl.querySelector(".inno-ui-rolling-label")?.getAttribute("data-direction")).toBe("up");
		expect(onThinkingLevelChange).not.toHaveBeenCalled();

		fireEvent.change(slider, { target: { value: "0" } });
		expect(rollingTitle()).toBe("settings.thinking.levels.off");
		expect(valueEl.getAttribute("data-max")).toBeNull();
		expect(valueEl.getAttribute("data-tier")).toBe("off");
		expect(valueEl.querySelector(".inno-ui-rolling-label")?.getAttribute("data-direction")).toBe("down");
		expect(onThinkingLevelChange).not.toHaveBeenCalled();

		fireEvent.pointerUp(slider);
		expect(onThinkingLevelChange).toHaveBeenCalledExactlyOnceWith("off");
	});

	it("commits a dragged stop as the chat level", () => {
		const onThinkingLevelChange = vi.fn();
		render(setup({ onThinkingLevelChange }));
		const slider = screen.getByRole("slider", { name: "chat.thinkingLevel" });
		fireEvent.change(slider, { target: { value: "1" } });
		fireEvent.pointerUp(slider);
		expect(onThinkingLevelChange).toHaveBeenCalledExactlyOnceWith("low");
	});

	it("clears the chat level when the thumb lands back on the model's default level", () => {
		const onThinkingLevelChange = vi.fn();
		render(setup({ onThinkingLevelChange, currentModel: { ...thinkingModel, chatThinkingLevel: "low", thinkingLevel: "high" } }));
		const slider = screen.getByRole("slider", { name: "chat.thinkingLevel" });
		expect(slider.getAttribute("aria-valuetext")).toBe("settings.thinking.levels.low");
		fireEvent.change(slider, { target: { value: "2" } });
		fireEvent.pointerUp(slider);
		expect(onThinkingLevelChange).toHaveBeenCalledExactlyOnceWith(null);
	});

	it("disables the slider while a level is being saved without dimming its visual state", () => {
		render(setup({ modelState: { ...props().modelState, models: [thinkingModel], defaultModel: thinkingModel.id, activeThinkingLevel: "xhigh", isSavingThinkingLevel: true } }));
		expect(screen.getByRole("slider", { name: "chat.thinkingLevel" }).getAttribute("aria-disabled")).toBe("true");
		expect(document.querySelector(".inno-ui-slider")?.getAttribute("data-disabled")).toBeNull();
		expect(document.querySelector(".inno-ui-slider")?.getAttribute("data-max")).toBe("true");
		expect(screen.getByTestId("composer-thinking-value").getAttribute("data-max")).toBe("true");
	});

	it("guards duplicate model clicks while saving without dimming options or the slider", () => {
		const onModelSelect = vi.fn();
		render(setup({
			onModelSelect,
			modelState: { ...props().modelState, models: [thinkingModel], defaultModel: thinkingModel.id, activeThinkingLevel: "xhigh", isSavingModel: true },
		}));
		const option = screen.getByRole("option", { name: "DeepSeek Flash" });
		expect(option.getAttribute("aria-disabled")).toBeNull();
		fireEvent.click(option);
		expect(onModelSelect).not.toHaveBeenCalled();
		expect(document.querySelector(".inno-ui-slider")?.getAttribute("data-disabled")).toBeNull();
		expect(document.querySelector(".inno-ui-slider")?.getAttribute("data-max")).toBe("true");
	});

	it("labels the mid-turn submit button according to interactionBehavior", () => {
		const p = props();
		const { rerender } = render(
			<ChatComposer
				{...p}
				modelPickerOpen={false}
				chatIsSending={true}
				hasSendableContent={true}
				interactionBehavior="queue"
			/>,
		);
		expect(screen.getByRole("button", { name: "chat.followUp.enqueue" })).toBeTruthy();

		rerender(
			<ChatComposer
				{...p}
				modelPickerOpen={false}
				chatIsSending={true}
				hasSendableContent={true}
				interactionBehavior="steer"
			/>,
		);
		expect(screen.getByRole("button", { name: "chat.followUp.steerNowNoShortcut" })).toBeTruthy();

		rerender(
			<ChatComposer
				{...p}
				modelPickerOpen={false}
				chatIsSending={true}
				hasSendableContent={true}
				hasPendingQuestion={true}
				interactionBehavior="steer"
			/>,
		);
		expect(screen.getByRole("button", { name: "chat.followUp.steerQuestion" })).toBeTruthy();
		expect((screen.getByRole("textbox") as HTMLTextAreaElement).disabled).toBe(false);

		rerender(
			<ChatComposer
				{...p}
				modelPickerOpen={false}
				chatIsSending={true}
				hasSendableContent={true}
				hasPendingQuestion={true}
				interactionBehavior="queue"
			/>,
		);
		expect(screen.getByRole("button", { name: "chat.followUp.enqueue" })).toBeTruthy();
		expect((screen.getByRole("textbox") as HTMLTextAreaElement).disabled).toBe(false);
	});
});
