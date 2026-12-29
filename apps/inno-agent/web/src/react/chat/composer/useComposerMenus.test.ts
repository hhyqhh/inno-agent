// @vitest-environment jsdom
import { createRef, type KeyboardEvent } from "react";
import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { InteractionBehavior, SendKeyBehavior } from "../../../types/settings.js";
import { useComposerMenus } from "./useComposerMenus.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string) => key, i18n: { language: "zh-CN" } }),
}));

function makeKeyEvent(init: { key: string; metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean }) {
	const preventDefault = vi.fn();
	const event = {
		key: init.key,
		metaKey: Boolean(init.metaKey),
		ctrlKey: Boolean(init.ctrlKey),
		shiftKey: Boolean(init.shiftKey),
		nativeEvent: { isComposing: false },
		preventDefault,
	} as unknown as KeyboardEvent<HTMLTextAreaElement>;
	return { event, preventDefault };
}

function setupMenus(options: { chatIsSending: boolean; isWelcome?: boolean; interactionBehavior?: InteractionBehavior; sendKeyBehavior?: SendKeyBehavior }) {
	const handleSend = vi.fn();
	const handleSteerFromComposer = vi.fn();
	const { result } = renderHook(() =>
		useComposerMenus({
			inputRef: createRef(),
			fileInputRef: createRef(),
			engineRef: { current: null },
			draftRef: { current: "hello" },
			draftValue: "hello",
			isUploading: false,
			chatIsSending: options.chatIsSending,
			isWelcome: options.isWelcome ?? false,
			currentSessionId: "s1",
			activeWorkspaceId: null,
			sessionsList: [],
			workspacesList: [],
			workspaceFiles: [],
			slashCommands: [],
			attachMenuOpen: false,
			setAttachMenuOpen: vi.fn(),
			inlineTrigger: null,
			setInlineTrigger: vi.fn(),
			setModelPickerOpen: vi.fn(),
			smartInputEnabled: false,
			allowAgentCommands: false,
			interactionBehavior: options.interactionBehavior,
			sendKeyBehavior: options.sendKeyBehavior,
			setComposerText: vi.fn(),
			pickWorkspaceFiles: vi.fn(),
			handleSend,
			handleSteerFromComposer,
		}),
	);
	return { handleKeyDown: result.current.handleKeyDown, handleSend, handleSteerFromComposer };
}

describe("useComposerMenus interactionBehavior shortcuts", () => {
	it("queues on Enter and steers on Cmd/Ctrl+Enter in default queue mode", () => {
		const { handleKeyDown, handleSend, handleSteerFromComposer } = setupMenus({
			chatIsSending: true,
			interactionBehavior: "queue",
		});

		const enter = makeKeyEvent({ key: "Enter" });
		handleKeyDown(enter.event);
		expect(enter.preventDefault).toHaveBeenCalledOnce();
		expect(handleSend).toHaveBeenCalledOnce();
		expect(handleSteerFromComposer).not.toHaveBeenCalled();

		const metaEnter = makeKeyEvent({ key: "Enter", metaKey: true });
		handleKeyDown(metaEnter.event);
		expect(handleSteerFromComposer).toHaveBeenCalledOnce();

		const ctrlEnter = makeKeyEvent({ key: "Enter", ctrlKey: true });
		handleKeyDown(ctrlEnter.event);
		expect(handleSteerFromComposer).toHaveBeenCalledTimes(2);
	});

	it("steers on Enter and reverses Cmd/Ctrl+Enter to queue in steer mode", () => {
		const { handleKeyDown, handleSend, handleSteerFromComposer } = setupMenus({
			chatIsSending: true,
			interactionBehavior: "steer",
		});

		const enter = makeKeyEvent({ key: "Enter" });
		handleKeyDown(enter.event);
		expect(enter.preventDefault).toHaveBeenCalledOnce();
		expect(handleSteerFromComposer).toHaveBeenCalledOnce();
		expect(handleSend).not.toHaveBeenCalled();

		const metaEnter = makeKeyEvent({ key: "Enter", metaKey: true });
		handleKeyDown(metaEnter.event);
		expect(handleSend).toHaveBeenCalledOnce();

		const ctrlEnter = makeKeyEvent({ key: "Enter", ctrlKey: true });
		handleKeyDown(ctrlEnter.event);
		expect(handleSend).toHaveBeenCalledTimes(2);
	});

	it("always sends normally when idle regardless of interactionBehavior", () => {
		const { handleKeyDown, handleSend, handleSteerFromComposer } = setupMenus({
			chatIsSending: false,
			interactionBehavior: "steer",
		});

		handleKeyDown(makeKeyEvent({ key: "Enter" }).event);
		handleKeyDown(makeKeyEvent({ key: "Enter", ctrlKey: true }).event);
		expect(handleSend).toHaveBeenCalledTimes(2);
		expect(handleSteerFromComposer).not.toHaveBeenCalled();
	});

	it("inserts newlines on Enter and sends on Cmd/Ctrl+Enter in mod-enter mode", () => {
		const idle = setupMenus({
			chatIsSending: false,
			sendKeyBehavior: "mod-enter",
		});
		const plainEnter = makeKeyEvent({ key: "Enter" });
		idle.handleKeyDown(plainEnter.event);
		expect(plainEnter.preventDefault).not.toHaveBeenCalled();
		expect(idle.handleSend).not.toHaveBeenCalled();

		const modEnter = makeKeyEvent({ key: "Enter", metaKey: true });
		idle.handleKeyDown(modEnter.event);
		expect(modEnter.preventDefault).toHaveBeenCalledOnce();
		expect(idle.handleSend).toHaveBeenCalledOnce();

		const streaming = setupMenus({
			chatIsSending: true,
			interactionBehavior: "steer",
			sendKeyBehavior: "mod-enter",
		});
		const streamPlainEnter = makeKeyEvent({ key: "Enter" });
		streaming.handleKeyDown(streamPlainEnter.event);
		expect(streamPlainEnter.preventDefault).not.toHaveBeenCalled();
		expect(streaming.handleSteerFromComposer).not.toHaveBeenCalled();

		const streamCtrlEnter = makeKeyEvent({ key: "Enter", ctrlKey: true });
		streaming.handleKeyDown(streamCtrlEnter.event);
		expect(streamCtrlEnter.preventDefault).toHaveBeenCalledOnce();
		expect(streaming.handleSteerFromComposer).toHaveBeenCalledOnce();
	});
});
