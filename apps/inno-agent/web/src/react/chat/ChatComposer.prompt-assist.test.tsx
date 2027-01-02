import { cleanup, fireEvent, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { ChatComposer, type ChatComposerProps } from "./ChatComposer.js";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (_key: string, fallback?: string) => fallback ?? _key }) }));

afterEach(() => {
	cleanup();
});

const MODEL = {
	id: "deepseek-flash",
	name: "DeepSeek V4.1 Flash",
	provider: "deepseek",
	reasoning: true,
	input: ["text" as const],
	contextWindow: 128000,
	maxTokens: 8192,
};

function makeProps(overrides?: Partial<ChatComposerProps>): ChatComposerProps {
	return {
		inputRef: createRef<HTMLTextAreaElement>(),
		fileInputRef: createRef<HTMLInputElement>(),
		imageInputRef: createRef<HTMLInputElement>(),
		placeholder: "发送消息开始...",
		defaultValue: "",
		inlineImages: [],
		pasteBlocks: [],
		uploadChips: null,
		modelState: {
			models: [MODEL],
			defaultProvider: MODEL.provider,
			defaultModel: MODEL.id,
			currentModelSupportsNativeImages: false,
			isSavingModel: false,
		},
		modelOptions: [MODEL],
		currentModel: MODEL,
		modelPickerOpen: false,
		attachMenuOpen: false,
		workspaceFiles: [],
		smartInputEnabled: false,
		mirrorRef: createRef<HTMLDivElement>(),
		hitRef: createRef<HTMLDivElement>(),
		chatIsSending: false,
		canReconnect: false,
		isUploading: false,
		hasSendableContent: false,
		hasPendingQuestion: false,
		onInput: vi.fn(),
		onCompositionStart: vi.fn(),
		onCompositionEnd: vi.fn(),
		onKeyDown: vi.fn(),
		onPaste: vi.fn(),
		onFiles: vi.fn(),
		onImageFiles: vi.fn(),
		onRemoveInlineImage: vi.fn(),
		onShowPasteInTextField: vi.fn(),
		onRemovePasteBlock: vi.fn(),
		onToggleModelPicker: vi.fn(),
		onCloseModelPicker: vi.fn(),
		onModelSelect: vi.fn(),
		onOpenModelSettings: vi.fn(),
		onToggleAttachMenu: vi.fn(),
		onCloseAttachMenu: vi.fn(),
		onPickWorkspaceFiles: vi.fn(),
		onDropFiles: vi.fn(),
		onSend: vi.fn(),
		onStop: vi.fn(),
		onReconnect: vi.fn(),
		showOptimizePrompt: true,
		canOptimizePrompt: false,
		isOptimizingPrompt: false,
		canUndoOptimizePrompt: false,
		onOptimizePrompt: vi.fn(),
		onUndoOptimizePrompt: vi.fn(),
		...overrides,
	};
}

describe("ChatComposer prompt-assist button", () => {
	it("stays hidden when the input box has no text", () => {
		render(<ChatComposer {...makeProps({ canOptimizePrompt: false })} />);
		expect(screen.queryByRole("button", { name: "优化提示词" })).toBeNull();
	});

	it("renders framelessly to the left of the model picker when text is present (welcome & conversation)", () => {
		for (const conversationMode of [false, true]) {
			cleanup();
			const onOptimizePrompt = vi.fn();
			const onUndoOptimizePrompt = vi.fn();
			render(
				<ChatComposer
					{...makeProps({
						conversationMode,
						contextUsageControl: conversationMode ? <span data-testid="context-usage">12%</span> : undefined,
						canOptimizePrompt: true,
						canUndoOptimizePrompt: true,
						onOptimizePrompt,
						onUndoOptimizePrompt,
					})}
				/>,
			);

			const optimizeBtn = screen.getByRole("button", { name: "优化提示词" });
			const undoBtn = screen.getByRole("button", { name: "撤回提示词优化" });
			const modelTrigger = screen.getByText("DeepSeek V4.1 Flash").closest("button")!;

			expect(optimizeBtn.className).toContain("border-0");
			expect(optimizeBtn.className).not.toContain("border-inno-border");
			// Optimize button sits before (to the left of) the context meter and model picker in DOM order.
			if (conversationMode) {
				const contextMeter = screen.getByTestId("context-usage");
				expect(optimizeBtn.compareDocumentPosition(contextMeter) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
			}
			expect(optimizeBtn.compareDocumentPosition(modelTrigger) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

			fireEvent.click(optimizeBtn);
			expect(onOptimizePrompt).toHaveBeenCalledTimes(1);
			fireEvent.click(undoBtn);
			expect(onUndoOptimizePrompt).toHaveBeenCalledTimes(1);
		}
	});
});
