import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { slotChar } from "../smart-input/rules.js";
import {
	extractProtectedPlaceholders,
	hasOptimizableText,
	restoreProtectedPlaceholders,
	usePromptAssist,
} from "./usePromptAssist.js";

const mockPredictNextInput = vi.fn();
const mockOptimizePrompt = vi.fn();

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (_k: string, fallback?: string) => fallback ?? _k }) }));
vi.mock("../../../api/prompt-assist.js", () => ({
	predictNextInput: (...args: unknown[]) => mockPredictNextInput(...args),
	optimizePrompt: (...args: unknown[]) => mockOptimizePrompt(...args),
}));

afterEach(() => {
	vi.clearAllMocks();
});

describe("SmartInput placeholder protection helpers", () => {
	it("extracts and restores PUA slot tokens verbatim", () => {
		const token0 = `{${slotChar(0)}}\u00A0\u00A0`;
		const token1 = `\u200B{${slotChar(1)}}\u00A0\u200B`;
		const raw = `对比 ${token0} 和 ${token1} 的区别`;

		const { text, placeholders, tokenMap } = extractProtectedPlaceholders(raw);
		expect(text).toBe("对比 [[INNO_SLOT_0]] 和 [[INNO_SLOT_1]] 的区别");
		expect(placeholders).toEqual(["[[INNO_SLOT_0]]", "[[INNO_SLOT_1]]"]);

		const restored = restoreProtectedPlaceholders("请详细对比 [[INNO_SLOT_0]] 与 [[INNO_SLOT_1]] 的核心差异", tokenMap);
		expect(restored).toBe(`请详细对比 ${token0} 与 ${token1} 的核心差异`);
	});

	it("appends any omitted placeholder token so attachments are never dropped", () => {
		const token0 = `{${slotChar(0)}}`;
		const { tokenMap } = extractProtectedPlaceholders(`总结 ${token0}`);
		expect(restoreProtectedPlaceholders("请总结重点", tokenMap)).toBe(`请总结重点 ${token0}`);
	});

	it("detects whether real text exists beyond SmartInput tokens", () => {
		const token0 = `{${slotChar(0)}}\u00A0`;
		expect(hasOptimizableText("")).toBe(false);
		expect(hasOptimizableText(`  ${token0}  `)).toBe(false);
		expect(hasOptimizableText(`总结 ${token0}`)).toBe(true);
	});
});

describe("usePromptAssist", () => {
	function createTextarea(initial = "") {
		const ta = document.createElement("textarea");
		ta.value = initial;
		ta.selectionStart = initial.length;
		ta.selectionEnd = initial.length;
		return ta;
	}

	it("predicts next input after a turn finishes on an empty box and accepts via Tab", async () => {
		mockPredictNextInput.mockResolvedValue({ suggestion: "继续讲解下一步推导" });
		const ta = createTextarea("");
		const draftRef = { current: "" };
		const onApplyText = vi.fn((next: string) => {
			ta.value = next;
			draftRef.current = next;
		});

		const { result, rerender } = renderHook(
			({ chatIsSending }) => usePromptAssist({
				inputRef: { current: ta },
				draftRef,
				currentSessionId: "s1",
				isWelcome: false,
				chatIsSending,
				chatMessageCount: 2,
				hasPendingQuestion: false,
				pasteBlocksCount: 0,
				predictEnabled: true,
				optimizeEnabled: true,
				onApplyText,
				showToast: vi.fn(),
			}),
			{ initialProps: { chatIsSending: true } },
		);

		rerender({ chatIsSending: false });

		await waitFor(() => {
			expect(result.current.ghostSuggestion).toBe("继续讲解下一步推导");
		});

		const preventDefault = vi.fn();
		act(() => {
			const handled = result.current.handleGhostKeyDown({
				key: "Tab",
				keyCode: 9,
				nativeEvent: { isComposing: false },
				preventDefault,
			} as never, false);
			expect(handled).toBe(true);
		});

		expect(preventDefault).toHaveBeenCalled();
		expect(onApplyText).toHaveBeenCalledWith("继续讲解下一步推导", { start: 9, end: 9 });
		expect(result.current.ghostSuggestion).toBe("");
	});

	it("optimizes draft in place with placeholder preservation and restores original text on undo", async () => {
		const token0 = `{${slotChar(0)}}\u00A0`;
		const initial = `总结 ${token0}`;
		mockOptimizePrompt.mockResolvedValue({ optimized: "请分点总结 [[INNO_SLOT_0]] 的核心结论。" });

		const ta = createTextarea(initial);
		const draftRef = { current: initial };
		const onApplyText = vi.fn((next: string) => {
			ta.value = next;
			draftRef.current = next;
		});

		const { result } = renderHook(() => usePromptAssist({
			inputRef: { current: ta },
			draftRef,
			currentSessionId: "s1",
			isWelcome: false,
			chatIsSending: false,
			chatMessageCount: 2,
			hasPendingQuestion: false,
			pasteBlocksCount: 0,
			predictEnabled: false,
			optimizeEnabled: true,
			onApplyText,
			showToast: vi.fn(),
		}));

		act(() => {
			result.current.handleOptimizePrompt();
		});

		await waitFor(() => {
			expect(result.current.canUndoOptimize).toBe(true);
		});
		expect(ta.value).toBe(`请分点总结 ${token0} 的核心结论。`);

		act(() => {
			result.current.handleUndoOptimize();
		});
		expect(result.current.canUndoOptimize).toBe(false);
		expect(ta.value).toBe(initial);
	});
});
