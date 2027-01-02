import { createRef } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAppStore } from "../../../stores/app-store.js";
import { useChatStore } from "../../../stores/chat-store.js";
import { useSessionsStore } from "../../../stores/sessions-store.js";
import { useWorkspaceStore } from "../../../stores/workspace-store.js";
import { localPendingUpload, workspacePendingUpload, type PendingUpload } from "../composer-utils.js";
import { createComposerRuntime } from "./composer-runtime.js";
import { useComposerSubmission } from "./useComposerSubmission.js";

const mocks = vi.hoisted(() => ({
	uploadWorkspaceFileWithProgress: vi.fn(),
	branchSessionBeforeMessage: vi.fn(),
}));

vi.mock("../../../api/workspace.js", () => ({
	uploadWorkspaceFileWithProgress: mocks.uploadWorkspaceFileWithProgress,
}));

vi.mock("../../../api/sessions.js", () => ({
	branchSessionBeforeMessage: mocks.branchSessionBeforeMessage,
}));

function setupSubmission(options: {
	uploads: PendingUpload[];
	chatIsSending?: boolean;
	uploadWorkspaceId?: string | null;
	slashCommands?: Array<{ name: string; source: "extension" | "prompt" | "skill"; webSafe?: boolean }>;
}) {
	const runtime = createComposerRuntime("session:s1");
	runtime.uploads = options.uploads;
	const setUploads = vi.fn();
	const setIsUploading = vi.fn();
	const showSmartToast = vi.fn();
	const onWsError = vi.fn();

	const { result } = renderHook(() =>
		useComposerSubmission({
			runtime,
			inputRef: createRef(),
			engineRef: { current: null },
			isUploadingRef: { current: false },
			currentSessionId: "s1",
			isWelcome: false,
			chatIsSending: options.chatIsSending ?? false,
			isUploading: false,
			uploadWorkspaceId: options.uploadWorkspaceId ?? "ws-teaching",
			wsMode: "existing",
			wsExistingId: "ws-teaching",
			uploads: options.uploads,
			inlineImages: [],
			pasteBlocks: [],
			smartInputEnabled: false,
			allowAgentCommands: false,
			slashCommands: options.slashCommands,
			buildSessionInput: () => ({ workspaceId: "ws-teaching" }),
			onWsError,
			onPinBottomForSend: vi.fn(),
			setUploads,
			setInlineImages: vi.fn(),
			setPasteBlocks: vi.fn(),
			setIsUploading,
			setDraftValue: vi.fn(),
			resizeInput: vi.fn(),
			showSmartToast,
		}),
	);

	return { result, runtime, setUploads, setIsUploading, showSmartToast, onWsError };
}

describe("useComposerSubmission attachment workspace behavior", () => {
	it("does not rerender the composer submission hook on queue-only changes", () => {
		const { result } = setupSubmission({ uploads: [], chatIsSending: true });
		const before = result.current;
		const previous = useChatStore.getState().followUpQueues;
		try {
			act(() => useChatStore.setState({
				followUpQueues: new Map([["s1", [{ id: "queued", sessionId: "s1", prompt: "下一条", createdAt: 1 }]]]),
			}));
			expect(result.current === before).toBe(true);
		} finally {
			act(() => useChatStore.setState({ followUpQueues: previous }));
		}
	});

	const originalInnerWidth = window.innerWidth;
	const originalSend = useChatStore.getState().send;
	const originalDismissQuestion = useChatStore.getState().dismissQuestion;
	const originalEnqueueFollowUp = useChatStore.getState().enqueueFollowUp;
	const originalSteerCurrentTurn = useChatStore.getState().steerCurrentTurn;
	const originalShowPendingSession = useSessionsStore.getState().showPendingSession;
	const originalLoadTree = useWorkspaceStore.getState().loadTree;
	const originalSetActiveWorkspace = useWorkspaceStore.getState().setActiveWorkspace;

	let sendSpy: ReturnType<typeof vi.fn>;
	let dismissQuestionSpy: ReturnType<typeof vi.fn>;
	let enqueueFollowUpSpy: ReturnType<typeof vi.fn>;
	let steerCurrentTurnSpy: ReturnType<typeof vi.fn>;
	let showPendingSessionSpy: ReturnType<typeof vi.fn>;
	let loadTreeSpy: ReturnType<typeof vi.fn>;
	let setActiveWorkspaceSpy: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		vi.clearAllMocks();
		Object.defineProperty(window, "innerWidth", { value: 1440, configurable: true, writable: true });
		useAppStore.setState({
			sidebarCollapsed: false,
			workspaceMode: "collapsed",
			rightPanelTab: "preview",
		});

		sendSpy = vi.fn().mockResolvedValue(undefined);
		dismissQuestionSpy = vi.fn().mockResolvedValue(true);
		enqueueFollowUpSpy = vi.fn().mockReturnValue(true);
		steerCurrentTurnSpy = vi.fn().mockResolvedValue(true);
		showPendingSessionSpy = vi.fn();
		loadTreeSpy = vi.fn().mockResolvedValue(undefined);
		setActiveWorkspaceSpy = vi.fn().mockResolvedValue(undefined);

		useChatStore.setState({
			pendingQuestion: null,
			send: sendSpy as typeof originalSend,
			dismissQuestion: dismissQuestionSpy as typeof originalDismissQuestion,
			enqueueFollowUp: enqueueFollowUpSpy as typeof originalEnqueueFollowUp,
			steerCurrentTurn: steerCurrentTurnSpy as typeof originalSteerCurrentTurn,
		});
		useSessionsStore.setState({
			currentSessionId: "s1",
			showPendingSession: showPendingSessionSpy as typeof originalShowPendingSession,
		});
		useWorkspaceStore.setState({
			activeWorkspaceId: "ws-teaching",
			loadTree: loadTreeSpy as typeof originalLoadTree,
			setActiveWorkspace: setActiveWorkspaceSpy as typeof originalSetActiveWorkspace,
		});
	});

	afterEach(() => {
		Object.defineProperty(window, "innerWidth", { value: originalInnerWidth, configurable: true, writable: true });
		useChatStore.setState({
			pendingQuestion: null,
			send: originalSend,
			dismissQuestion: originalDismissQuestion,
			enqueueFollowUp: originalEnqueueFollowUp,
			steerCurrentTurn: originalSteerCurrentTurn,
		});
		useSessionsStore.setState({
			currentSessionId: null,
			showPendingSession: originalShowPendingSession,
		});
		useWorkspaceStore.setState({
			activeWorkspaceId: null,
			loadTree: originalLoadTree,
			setActiveWorkspace: originalSetActiveWorkspace,
		});
	});


	it.each(["send", "steer", "queue"])("does not redirect a late upload after switching sessions (%s)", async (mode) => {
		const pending = Promise.withResolvers<{ path: string }>();
		mocks.uploadWorkspaceFileWithProgress.mockReturnValueOnce(pending.promise);
		const { result, runtime } = setupSubmission({
			uploads: [localPendingUpload(new File(["draft"], "demo.txt"))], chatIsSending: mode !== "send",
		});
		runtime.draftRef.current = "original";
		await act(async () => {
			if (mode === "steer") result.current.handleSteerFromComposer();
			else result.current.handleSend();
			useSessionsStore.setState({ currentSessionId: "s2" });
			useWorkspaceStore.setState({ activeWorkspaceId: "ws-other" });
			pending.resolve({ path: "demo.txt" });
		});
		expect(mocks.uploadWorkspaceFileWithProgress).toHaveBeenCalledOnce();
		expect(setActiveWorkspaceSpy).not.toHaveBeenCalled();
		expect(sendSpy).not.toHaveBeenCalled();
		expect(steerCurrentTurnSpy).not.toHaveBeenCalled();
		expect(enqueueFollowUpSpy).not.toHaveBeenCalled();
		expect(showPendingSessionSpy).not.toHaveBeenCalled();
		expect(runtime.draftRef.current).toBe("original");
	});

	it("keeps the right workspace panel collapsed when sending a workspace file attachment", async () => {
		const { result } = setupSubmission({
			uploads: [workspacePendingUpload("agent.md")],
		});

		act(() => {
			result.current.handleSend();
		});

		await waitFor(() => expect(sendSpy).toHaveBeenCalledOnce());
		expect(useAppStore.getState().workspaceMode).toBe("collapsed");
		expect(loadTreeSpy).toHaveBeenCalledOnce();
		expect(sendSpy).toHaveBeenCalledWith(
			expect.any(String),
			undefined,
			"s1",
			{
				bindings: [],
				loose: [{ path: "agent.md", kind: "doc", source: "workspace" }],
			},
		);
	});

	it("uploads local attachments and refreshes the sidebar tree without opening the right workspace panel", async () => {
		useWorkspaceStore.setState({ activeWorkspaceId: null });
		mocks.uploadWorkspaceFileWithProgress.mockResolvedValue({ path: "notes.txt" });
		const file = new File(["hello"], "notes.txt", { type: "text/plain" });
		const { result } = setupSubmission({
			uploads: [localPendingUpload(file)],
			uploadWorkspaceId: "ws-teaching",
		});

		act(() => {
			result.current.handleSend();
		});

		await waitFor(() => expect(sendSpy).toHaveBeenCalledOnce());
		expect(mocks.uploadWorkspaceFileWithProgress).toHaveBeenCalledOnce();
		expect(setActiveWorkspaceSpy).toHaveBeenCalledWith("ws-teaching");
		expect(useAppStore.getState().workspaceMode).toBe("collapsed");
	});

	it.each(["handleSend", "handleSteerFromComposer"] as const)("publishes the complete draft reset once after %s", async (submit) => {
		const failed = { ...localPendingUpload(new File(["retry"], "retry.md")), status: "failed" as const };
		const { result, runtime } = setupSubmission({ uploads: [workspacePendingUpload("sent.md"), failed], chatIsSending: true });
		const snapshots: string[][] = [];
		runtime.listeners.add(() => snapshots.push(runtime.uploads.map((item) => item.path)));
		await act(async () => { result.current[submit](); });
		expect(snapshots).toEqual([[failed.path]]);
	});

	it("keeps the draft and attachments when steering and the queue fallback both fail", async () => {
		steerCurrentTurnSpy.mockResolvedValue(false);
		enqueueFollowUpSpy.mockReturnValue(null);
		const uploads = [workspacePendingUpload("retry.md")];
		const { result, runtime } = setupSubmission({ uploads, chatIsSending: true });
		runtime.draftRef.current = "保留草稿";
		await act(async () => { result.current.handleSteerFromComposer(); });
		expect(enqueueFollowUpSpy).toHaveBeenCalledOnce();
		expect(runtime.draftRef.current).toBe("保留草稿");
		expect(runtime.uploads).toBe(uploads);
		expect(runtime.draftResetEpoch).toBe(0);
	});

	it("keeps the right workspace panel collapsed when queueing an attachment follow-up during streaming", async () => {
		const { result } = setupSubmission({
			uploads: [workspacePendingUpload("agent.md")],
			chatIsSending: true,
		});

		act(() => {
			result.current.handleSend();
		});

		await waitFor(() => expect(enqueueFollowUpSpy).toHaveBeenCalledOnce());
		expect(useAppStore.getState().workspaceMode).toBe("collapsed");
		expect(loadTreeSpy).toHaveBeenCalledOnce();
	});

	it("keeps the right workspace panel collapsed when steering with an attachment during streaming", async () => {
		const { result } = setupSubmission({
			uploads: [workspacePendingUpload("agent.md")],
			chatIsSending: true,
		});

		act(() => {
			result.current.handleSteerFromComposer();
		});

		await waitFor(() => expect(steerCurrentTurnSpy).toHaveBeenCalledOnce());
		expect(useAppStore.getState().workspaceMode).toBe("collapsed");
		expect(loadTreeSpy).toHaveBeenCalledOnce();
	});

	it("queues without dismissing when sending normally during a live pending question, and shows cancel-question toast when steering", async () => {
		useChatStore.setState({
			pendingQuestion: {
				questionId: "q-live",
				sessionId: "s1",
				turnId: "turn-1",
				params: { questions: [{ question: "Pick one", header: "Choice", options: [{ label: "A", description: "Option A" }] }] },
			},
		});

		const queueRun = setupSubmission({
			uploads: [workspacePendingUpload("agent.md")],
			chatIsSending: true,
		});
		act(() => {
			queueRun.result.current.handleSend();
		});
		await waitFor(() => expect(enqueueFollowUpSpy).toHaveBeenCalledOnce());
		expect(dismissQuestionSpy).not.toHaveBeenCalled();

		const steerRun = setupSubmission({
			uploads: [workspacePendingUpload("agent.md")],
			chatIsSending: true,
		});
		act(() => {
			steerRun.result.current.handleSteerFromComposer();
		});
		await waitFor(() => expect(steerCurrentTurnSpy).toHaveBeenCalledOnce());
		expect(steerRun.showSmartToast).toHaveBeenCalledWith("已取消问卷，Agent 将按你的自由回复继续");
	});

	it.each(["failure", "navigation"])("preserves the draft when question dismissal cannot commit (%s)", async (mode) => {
		const pending = Promise.withResolvers<boolean>();
		dismissQuestionSpy.mockReturnValueOnce(pending.promise);
		useChatStore.setState({ pendingQuestion: {
			sessionId: "s1", turnId: "t1", questionId: "question", params: { questions: [] }, restored: true,
		} });
		const { runtime, result } = setupSubmission({ uploads: [] });
		runtime.draftRef.current = "retain";
		await act(async () => result.current.handleSend());
		expect(dismissQuestionSpy).toHaveBeenCalledOnce();
		await act(async () => {
			if (mode === "navigation") useSessionsStore.setState({ currentSessionId: "s2" });
			pending.resolve(mode !== "failure");
		});
		expect(runtime.draftRef.current).toBe("retain");
		expect(sendSpy).not.toHaveBeenCalled();
		expect(showPendingSessionSpy).not.toHaveBeenCalled();
	});

	it("auto-dismisses a restored offline pending question before sending a fresh message when idle", async () => {
		const callOrder: string[] = [];
		dismissQuestionSpy.mockImplementation(async () => {
			callOrder.push("dismiss");
			useChatStore.setState({ pendingQuestion: null });
			return true;
		});
		sendSpy.mockImplementation(async () => {
			callOrder.push("send");
		});
		useChatStore.setState({
			pendingQuestion: {
				questionId: "q-restored",
				sessionId: "s1",
				turnId: "old-turn",
				restored: true,
				params: { questions: [{ question: "Old question", header: "Old", options: [{ label: "A", description: "Option A" }] }] },
			},
		});

		const { result } = setupSubmission({
			uploads: [workspacePendingUpload("agent.md")],
			chatIsSending: false,
		});
		act(() => {
			result.current.handleSend();
		});

		await waitFor(() => expect(sendSpy).toHaveBeenCalledOnce());
		expect(dismissQuestionSpy).toHaveBeenCalledWith("q-restored");
		expect(callOrder).toEqual(["dismiss", "send"]);
	});

	it("updates optimizable state and notifies draft mutation in setComposerText even without a SmartInput engine", () => {
		const runtime = createComposerRuntime("session:s1");
		const setDraftHasContent = vi.fn();
		const setCanOptimizeDraft = vi.fn();
		const onDraftMutated = vi.fn();
		const ta = document.createElement("textarea");
		const { result } = renderHook(() =>
			useComposerSubmission({
				runtime,
				inputRef: { current: ta },
				engineRef: { current: null },
				isUploadingRef: { current: false },
				currentSessionId: "s1",
				isWelcome: false,
				chatIsSending: false,
				isUploading: false,
				uploadWorkspaceId: "ws-teaching",
				wsMode: "existing",
				wsExistingId: "ws-teaching",
				uploads: [],
				inlineImages: [],
				pasteBlocks: [],
				smartInputEnabled: false,
				allowAgentCommands: false,
				buildSessionInput: () => ({ workspaceId: "ws-teaching" }),
				onWsError: vi.fn(),
				onPinBottomForSend: vi.fn(),
				setUploads: vi.fn(),
				setInlineImages: vi.fn(),
				setPasteBlocks: vi.fn(),
				setIsUploading: vi.fn(),
				setDraftValue: vi.fn(),
				setDraftHasContent,
				setCanOptimizeDraft,
				onDraftMutated,
				resizeInput: vi.fn(),
				showSmartToast: vi.fn(),
			}),
		);

		act(() => {
			result.current.setComposerText("你好");
		});

		expect(ta.value).toBe("你好");
		expect(setDraftHasContent).toHaveBeenCalledWith(true);
		expect(setCanOptimizeDraft).toHaveBeenCalledWith(true);
		expect(onDraftMutated).toHaveBeenCalledOnce();
	});

	it("records commandRefs only for real slash commands and ignores plain slash text and paths", async () => {
		const slashCommands = [
			{ name: "wiki", source: "extension" as const, webSafe: true },
			{ name: "review", source: "prompt" as const },
			{ name: "todos", source: "extension" as const, webSafe: false },
		];

		for (const plain of ["/2026", "/的的的的", "/tmp/test", "/todos"]) {
			sendSpy.mockClear();
			const { result, runtime } = setupSubmission({ uploads: [], slashCommands });
			runtime.draftRef.current = plain;
			await act(async () => { result.current.handleSend(); });
			await waitFor(() => expect(sendSpy).toHaveBeenCalledOnce());
			expect(sendSpy).toHaveBeenCalledWith(plain, undefined, "s1", undefined);
		}

		for (const [text, expectedCommand, expectedWord] of [
			["/wiki 量子力学", "wiki", "/wiki"],
			["/review src/app.ts", "review", "/review"],
		] as const) {
			sendSpy.mockClear();
			const { result, runtime } = setupSubmission({ uploads: [], slashCommands });
			runtime.draftRef.current = text;
			await act(async () => { result.current.handleSend(); });
			await waitFor(() => expect(sendSpy).toHaveBeenCalledOnce());
			expect(sendSpy).toHaveBeenCalledWith(text, undefined, "s1", {
				bindings: [],
				loose: [],
				commandRefs: [{ command: expectedCommand, word: expectedWord, wordIndex: 0 }],
			});
		}
	});
});
