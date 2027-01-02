// @vitest-environment jsdom
import { createRef, type KeyboardEvent } from "react";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useMcpStore } from "../../../stores/mcp-store.js";
import { useSkillsStore } from "../../../stores/skills-store.js";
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

describe("useComposerMenus group-toggle behavior", () => {
	it("expands and collapses groups in place without closing the menu and keeps active index aligned", () => {
		const loadSkills = vi.spyOn(useSkillsStore.getState(), "load").mockResolvedValue(undefined);
		const loadMcp = vi.spyOn(useMcpStore.getState(), "load").mockResolvedValue(undefined);
		const setAttachMenuOpen = vi.fn();
		const setInlineTrigger = vi.fn();
		const skillCommands = Array.from({ length: 6 }, (_, i) => ({
			name: `skill:s${i}`,
			description: `Skill ${i}`,
			source: "skill" as const,
		}));

		try {
			const { result } = renderHook(() =>
				useComposerMenus({
					inputRef: createRef(),
					fileInputRef: createRef(),
					engineRef: { current: null },
					draftRef: { current: "" },
					draftValue: "",
					isUploading: false,
					chatIsSending: false,
					isWelcome: false,
					currentSessionId: "s1",
					activeWorkspaceId: null,
					sessionsList: [],
					workspacesList: [],
					workspaceFiles: [],
					slashCommands: skillCommands,
					attachMenuOpen: true,
					setAttachMenuOpen,
					inlineTrigger: null,
					setInlineTrigger,
					setModelPickerOpen: vi.fn(),
					smartInputEnabled: false,
					allowAgentCommands: false,
					setComposerText: vi.fn(),
					pickWorkspaceFiles: vi.fn(),
					handleSend: vi.fn(),
					handleSteerFromComposer: vi.fn(),
				}),
			);

			const collapsedToggleIndex = result.current.actionMenuEntries.findIndex((e) => e.key === "toggle:skills");
			expect(collapsedToggleIndex).toBe(5);

			act(() => {
				result.current.handleActionMenuSelect(result.current.actionMenuEntries[collapsedToggleIndex]);
			});
			expect(setAttachMenuOpen).not.toHaveBeenCalled();
			expect(setInlineTrigger).not.toHaveBeenCalled();
			expect(result.current.actionMenuEntries.filter((e) => e.group === "skills").map((e) => e.key)).toEqual([
				"skill:s0", "skill:s1", "skill:s2", "skill:s3", "skill:s4", "skill:s5", "toggle:skills",
			]);
			expect(result.current.actionMenuActiveIndex).toBe(5);

			const expandedToggleIndex = result.current.actionMenuEntries.findIndex((e) => e.key === "toggle:skills");
			act(() => {
				result.current.handleActionMenuSelect(result.current.actionMenuEntries[expandedToggleIndex]);
			});
			expect(result.current.actionMenuEntries.filter((e) => e.group === "skills").map((e) => e.key)).toEqual([
				"skill:s0", "skill:s1", "skill:s2", "toggle:skills",
			]);
			expect(result.current.actionMenuActiveIndex).toBe(5);
		} finally {
			loadSkills.mockRestore();
			loadMcp.mockRestore();
		}
	});
});

describe("useComposerMenus trigger precedence", () => {
	it("gives the + menu highest priority over active /, @, $, and # triggers", () => {
		const loadSkills = vi.spyOn(useSkillsStore.getState(), "load").mockResolvedValue(undefined);
		const loadMcp = vi.spyOn(useMcpStore.getState(), "load").mockResolvedValue(undefined);
		const setAttachMenuOpen = vi.fn();
		const setInlineTrigger = vi.fn();

		try {
			const openAttachmentDialog = vi.fn();
			const { result, rerender } = renderHook(
				(props: { attachMenuOpen: boolean; draftValue: string; inlineTrigger: { trigger: "@" | "$" | "#"; query: string; start: number; end: number } | null }) =>
					useComposerMenus({
						inputRef: createRef(),
						fileInputRef: createRef(),
						engineRef: { current: null },
						draftRef: { current: props.draftValue },
						draftValue: props.draftValue,
						isUploading: false,
						chatIsSending: false,
						isWelcome: true,
						currentSessionId: null,
						activeWorkspaceId: null,
						sessionsList: [],
						workspacesList: [],
						workspaceFiles: [],
						slashCommands: [],
						attachMenuOpen: props.attachMenuOpen,
						attachmentCount: 2,
						openAttachmentDialog,
						setAttachMenuOpen,
						inlineTrigger: props.inlineTrigger,
						setInlineTrigger,
						setModelPickerOpen: vi.fn(),
						smartInputEnabled: false,
						allowAgentCommands: false,
						setComposerText: vi.fn(),
						pickWorkspaceFiles: vi.fn(),
						handleSend: vi.fn(),
						handleSteerFromComposer: vi.fn(),
					}),
				{
					initialProps: {
						attachMenuOpen: false,
						draftValue: "/",
						inlineTrigger: null as { trigger: "@" | "$" | "#"; query: string; start: number; end: number } | null,
					},
				},
			);

			expect(result.current.slashPaletteOpen).toBe(true);
			expect(result.current.actionMenuMode).toBeNull();

			act(() => {
				result.current.handleToggleAttachMenu();
			});
			expect(setAttachMenuOpen).toHaveBeenCalledWith(true);

			rerender({ attachMenuOpen: true, draftValue: "/", inlineTrigger: null });
			expect(result.current.slashPaletteOpen).toBe(false);
			expect(result.current.actionMenuMode).toBe("plus");

			const addEntries = result.current.actionMenuEntries.filter((entry) => entry.group === "add");
			expect(addEntries.map((entry) => entry.key)).toEqual(["add:attachment", "add:paste", "add:manage-attachments"]);
			act(() => result.current.handleActionMenuSelect(addEntries[1]));
			expect(openAttachmentDialog).toHaveBeenCalledWith("paste");
			act(() => result.current.handleActionMenuSelect(addEntries[2]));
			expect(openAttachmentDialog).toHaveBeenLastCalledWith("manage-attachments");

			// Closing + should not pop the previously dismissed / palette back open.
			rerender({ attachMenuOpen: false, draftValue: "/", inlineTrigger: null });
			expect(result.current.slashPaletteOpen).toBe(false);
			expect(result.current.actionMenuMode).toBeNull();

			// Active @, $, # triggers also yield to +.
			for (const trigger of ["@", "$", "#"] as const) {
				rerender({
					attachMenuOpen: true,
					draftValue: trigger,
					inlineTrigger: { trigger, query: "", start: 0, end: 1 },
				});
				expect(result.current.slashPaletteOpen).toBe(false);
				expect(result.current.actionMenuMode).toBe("plus");
			}
		} finally {
			loadSkills.mockRestore();
			loadMcp.mockRestore();
		}
	});
});
