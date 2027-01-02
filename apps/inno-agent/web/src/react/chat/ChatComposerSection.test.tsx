// @vitest-environment jsdom
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { createRef, type RefObject } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../i18n/index.js";
import { useChatStore } from "../../stores/chat-store.js";
import { useSessionsStore } from "../../stores/sessions-store.js";
import { useSettingsStore } from "../../stores/settings-store.js";
import { useWorkspaceStore } from "../../stores/workspace-store.js";
import type { InnoSettings } from "../../types/settings.js";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { ChatComposerSection, type ChatComposerSectionHandle } from "./ChatComposerSection.js";
import { clearAllComposerRuntimes, getComposerRuntime } from "./composer/composer-runtime.js";

const mocks = vi.hoisted(() => ({
	predictNextInput: vi.fn(),
	optimizePrompt: vi.fn(),
	fetchSlashCommands: vi.fn(),
}));

vi.mock("../../api/prompt-assist.js", () => ({
	predictNextInput: (...args: unknown[]) => mocks.predictNextInput(...args),
	optimizePrompt: (...args: unknown[]) => mocks.optimizePrompt(...args),
}));

vi.mock("../../api/commands.js", () => ({
	fetchSlashCommands: (...args: unknown[]) => mocks.fetchSlashCommands(...args),
}));

vi.mock("./ContextUsage.js", () => ({ ContextUsage: () => null }));
vi.mock("./PermissionModeControl.js", () => ({ PermissionModeControl: () => null }));

function makeSettings(overrides?: { smartInputEnabled?: boolean; predictEnabled?: boolean; optimizeEnabled?: boolean }): InnoSettings {
	return {
		defaultProvider: "deepseek",
		defaultModel: "deepseek-flash",
		configuredModels: [{
			provider: "deepseek",
			id: "deepseek-flash",
			name: "DeepSeek Flash",
			reasoning: false,
			input: ["text"],
			contextWindow: 128_000,
			maxTokens: 8_192,
		}],
		smartInput: {
			enabled: overrides?.smartInputEnabled ?? true,
			allowDrag: true,
			allowRightClick: true,
			allowAgentCommands: true,
			allowMcpKeywords: true,
			rules: [],
		},
		promptAssist: {
			predictEnabled: overrides?.predictEnabled ?? true,
			optimizeEnabled: overrides?.optimizeEnabled ?? true,
		},
	} as unknown as InnoSettings;
}

describe("ChatComposerSection mirror lifecycle & prompt-assist regressions", () => {
	const originalSend = useChatStore.getState().send;
	const originalShowPendingSession = useSessionsStore.getState().showPendingSession;
	const originalSettings = useSettingsStore.getState().settings;
	let sendSpy: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		vi.clearAllMocks();
		clearAllComposerRuntimes();
		mocks.fetchSlashCommands.mockResolvedValue([]);
		mocks.predictNextInput.mockResolvedValue({ suggestion: "" });
		mocks.optimizePrompt.mockResolvedValue({ optimized: "" });
		sendSpy = vi.fn().mockResolvedValue(undefined);
		useChatStore.setState({
			pendingQuestion: null,
			isSending: false,
			send: sendSpy as typeof originalSend,
		});
		useSessionsStore.setState({
			currentSessionId: "s1",
			showPendingSession: vi.fn() as typeof originalShowPendingSession,
		});
		useWorkspaceStore.setState({
			activeWorkspaceId: "ws-1",
			tree: null,
			isLoadingTree: false,
			error: "",
		});
		useSettingsStore.setState({ settings: makeSettings() });
	});

	afterEach(async () => {
		cleanup();
		clearAllComposerRuntimes();
		if (i18n.language !== "zh-CN") {
			await act(async () => {
				await i18n.changeLanguage("zh-CN");
			});
		}
		useChatStore.setState({ send: originalSend, isSending: false, pendingQuestion: null });
		useSessionsStore.setState({ currentSessionId: null, showPendingSession: originalShowPendingSession });
		useSettingsStore.setState({ settings: originalSettings });
	});

	function renderComposer(overrides?: {
		chatIsSending?: boolean;
		chatMessageCount?: number;
		ref?: RefObject<ChatComposerSectionHandle | null>;
	}) {
		const runtime = getComposerRuntime("session:s1");
		const baseProps = {
			runtime,
			placeholder: "输入消息…",
			isWelcome: false,
			currentSessionId: "s1",
			openingSessionId: null,
			contextUsageRevision: 0,
			workspacesList: [],
			wsMode: "existing" as const,
			wsExistingId: "ws-1",
			uploadWorkspaceId: "ws-1",
			activeWorkspaceId: "ws-1",
			hasConversationStatus: false,
			chatIsSending: overrides?.chatIsSending ?? false,
			chatIsLoadingHistory: false,
			chatMessageCount: overrides?.chatMessageCount ?? 2,
			canReconnect: false,
			hasPendingQuestion: false,
			layoutShiftKey: 0,
			buildSessionInput: () => ({ workspaceId: "ws-1" }),
			onWsError: vi.fn(),
			onUploadingChange: vi.fn(),
			onPinBottomForSend: vi.fn(),
			onSyncComposerClearance: vi.fn(),
			onOpenFilePreview: vi.fn(),
			onOpenSkillPanel: vi.fn(),
		};
		const view = render(<ChatComposerSection ref={overrides?.ref} {...baseProps} />);
		return { view, runtime, baseProps };
	}

	it("clears the SmartInput mirror after sending even when the UI locale was switched mid-session", async () => {
		mocks.predictNextInput.mockResolvedValue({ suggestion: "我是五年级，数学，小数乘法。" });
		const { view, runtime, baseProps } = renderComposer({ chatIsSending: false, chatMessageCount: 2 });
		const initialEngine = runtime.engineRef.current;
		expect(initialEngine).not.toBeNull();

		await act(async () => {
			await i18n.changeLanguage("en");
		});
		const afterLocaleEngine = runtime.engineRef.current;
		expect(afterLocaleEngine).not.toBeNull();
		expect(afterLocaleEngine).not.toBe(initialEngine);

		const textarea = view.container.querySelector<HTMLTextAreaElement>("#chat-input")!;
		const mirror = view.container.querySelector<HTMLDivElement>(".inno-smart-mirror")!;

		act(() => {
			textarea.value = "你好";
			fireEvent.input(textarea);
			afterLocaleEngine!.syncNow();
		});
		expect(mirror.textContent).toBe("你好\n");

		await act(async () => {
			fireEvent.keyDown(textarea, { key: "Enter" });
		});
		await waitFor(() => expect(sendSpy).toHaveBeenCalledOnce());

		expect(textarea.value).toBe("");
		expect(mirror.textContent?.trim()).toBe("");

		// Turn completes -> ghost prediction appears over a clean mirror (no residual "你好").
		view.rerender(<ChatComposerSection {...baseProps} chatIsSending={true} />);
		view.rerender(<ChatComposerSection {...baseProps} chatIsSending={false} />);

		await waitFor(() => {
			expect(view.container.querySelector(".inno-ghost-suggestion")?.textContent).toContain("我是五年级，数学，小数乘法。");
		});
		expect(mirror.textContent?.trim()).toBe("");
	});

	it("clears ghost suggestion and enables prompt optimization when filling draft via setComposerText with SmartInput disabled", async () => {
		useSettingsStore.setState({ settings: makeSettings({ smartInputEnabled: false }) });
		mocks.predictNextInput.mockResolvedValue({ suggestion: "继续讲解下一步" });
		const composerRef = createRef<ChatComposerSectionHandle>();
		const { view, baseProps } = renderComposer({ chatIsSending: true, ref: composerRef });

		view.rerender(<ChatComposerSection ref={composerRef} {...baseProps} chatIsSending={false} />);
		await waitFor(() => {
			expect(view.container.querySelector(".inno-ghost-suggestion")).not.toBeNull();
		});
		expect(view.container.querySelector(".inno-composer-prompt-assist")).toBeNull();

		act(() => {
			composerRef.current?.fillPrompt("你好");
		});

		const textarea = view.container.querySelector<HTMLTextAreaElement>("#chat-input")!;
		expect(textarea.value).toBe("你好");
		expect(view.container.querySelector(".inno-ghost-suggestion")).toBeNull();
		expect(view.container.querySelector(".inno-composer-prompt-assist")).not.toBeNull();
	});

	it("clears visible ghost suggestion and aborts in-flight prediction on IME compositionstart", async () => {
		mocks.predictNextInput.mockResolvedValueOnce({ suggestion: "继续讲解下一步" });
		const { view, baseProps } = renderComposer({ chatIsSending: true });

		view.rerender(<ChatComposerSection {...baseProps} chatIsSending={false} />);
		await waitFor(() => {
			expect(view.container.querySelector(".inno-ghost-suggestion")).not.toBeNull();
		});

		const textarea = view.container.querySelector<HTMLTextAreaElement>("#chat-input")!;
		act(() => {
			fireEvent.compositionStart(textarea);
		});
		expect(view.container.querySelector(".inno-ghost-suggestion")).toBeNull();

		// Also verify an in-flight prediction is aborted before it can resolve during composition.
		const deferred = Promise.withResolvers<{ suggestion: string }>();
		let capturedSignal: AbortSignal | undefined;
		mocks.predictNextInput.mockImplementationOnce((_sessionId: string, signal?: AbortSignal) => {
			capturedSignal = signal;
			return deferred.promise;
		});

		view.rerender(<ChatComposerSection {...baseProps} chatIsSending={true} />);
		view.rerender(<ChatComposerSection {...baseProps} chatIsSending={false} />);
		await waitFor(() => expect(capturedSignal).toBeDefined());

		act(() => {
			fireEvent.compositionStart(textarea);
		});
		expect(capturedSignal?.aborted).toBe(true);

		await act(async () => {
			deferred.resolve({ suggestion: "迟到的预测" });
			await deferred.promise;
		});
		expect(view.container.querySelector(".inno-ghost-suggestion")).toBeNull();
	});
});
