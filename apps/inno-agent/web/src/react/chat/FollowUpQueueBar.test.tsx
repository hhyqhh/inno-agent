// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createChatFollowUpSlice } from "../../stores/chat-followup-slice.js";
import { createChatStore, useChatStore, type FollowUpItem } from "../../stores/chat-store.js";
import type { ActiveStreamOwner, ChatState, ChatStateFields, ChatStoreRuntimeContext } from "../../stores/chat-store-types.js";
import { applyChatTraceEvent } from "../../utils/chat-trace.js";
import { TooltipProvider } from "../ui/index.js";
import { FollowUpQueueBar } from "./FollowUpQueueBar.js";
import { ComposerFollowUpQueue } from "./composer/ComposerFollowUpQueue.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (_key: string, fallback?: string | Record<string, unknown>, vars?: Record<string, unknown>) => {
			const template = typeof fallback === "string" ? fallback : _key;
			const params = typeof fallback === "object" && fallback !== null ? fallback : vars;
			if (!params) return template;
			return template.replace(/\{\{(\w+)\}\}/g, (_, k) => String(params[k] ?? ""));
		},
	}),
}));

afterEach(() => cleanup());

describe("FollowUpQueueBar", () => {
	const makeItem = (idx: number, prompt: string): FollowUpItem => ({
		id: `fu-${idx}`,
		sessionId: "s1",
		prompt,
		createdAt: idx,
	});

	it("updates the connected queue independently and does not leak its closing snapshot to another session", () => {
		const { followUpQueues, followUpPausedSessions } = useChatStore.getState();
		const props = { isSending: true, onEdit: vi.fn(), onRemove: vi.fn(), onResume: vi.fn(), onClearAll: vi.fn() };
		const queue = (sessionId: string) => (
			<TooltipProvider><ComposerFollowUpQueue key={sessionId} sessionId={sessionId} {...props} /></TooltipProvider>
		);
		const view = render(queue("test-queue"));
		try {
			act(() => { useChatStore.getState().enqueueFollowUp("test-queue", { prompt: "继续测试" }); });
			expect(screen.getByText("继续测试")).toBeTruthy();
			act(() => useChatStore.getState().clearFollowUps("test-queue"));
			view.rerender(queue("other-session"));
			expect(screen.queryByText("继续测试")).toBeNull();
		} finally {
			view.unmount();
			useChatStore.setState({ followUpQueues, followUpPausedSessions });
		}
	});

	it("renders queued follow-up capsules and fires steer/edit/remove/clear callbacks", () => {
		const onSteer = vi.fn();
		const onEdit = vi.fn();
		const onRemove = vi.fn();
		const onResume = vi.fn();
		const onClearAll = vi.fn();

		render(
			<TooltipProvider>
				<FollowUpQueueBar
					items={[makeItem(1, "顺便补一下单测"), makeItem(2, "检查 dark 主题")]}
					paused={false}
					isSending={true}
					onSteer={onSteer}
					onEdit={onEdit}
					onRemove={onRemove}
					onResume={onResume}
					onClearAll={onClearAll}
				/>
			</TooltipProvider>,
		);

		expect(screen.getByText("2")).toBeTruthy();
		expect(screen.getByText("个队列任务")).toBeTruthy();
		expect(screen.getByText("顺便补一下单测")).toBeTruthy();
		expect(screen.getByText("检查 dark 主题")).toBeTruthy();

		fireEvent.click(screen.getAllByLabelText("立即插话转向")[0]);
		expect(onSteer).toHaveBeenCalledWith("fu-1");

		fireEvent.click(screen.getAllByLabelText("编辑追问")[0]);
		expect(onEdit).toHaveBeenCalledWith("fu-1");

		fireEvent.click(screen.getAllByLabelText("移除追问")[1]);
		expect(onRemove).toHaveBeenCalledWith("fu-2");

		fireEvent.click(screen.getByText("清空"));
		expect(onClearAll).toHaveBeenCalledOnce();
	});

	it("shows resume button when paused and idle, and toggles full card collapse", () => {
		const onResume = vi.fn();
		const { container } = render(
			<TooltipProvider>
				<FollowUpQueueBar
					items={[
						makeItem(1, "第一条"),
						makeItem(2, "第二条"),
						makeItem(3, "第三条"),
						makeItem(4, "第四条"),
					]}
					paused={true}
					isSending={false}
					onEdit={() => {}}
					onRemove={() => {}}
					onResume={onResume}
					onClearAll={() => {}}
				/>
			</TooltipProvider>,
		);

		expect(screen.getByText("4")).toBeTruthy();
		expect(screen.getByText("个队列任务")).toBeTruthy();
		expect(screen.getByText(/已暂停/)).toBeTruthy();
		expect(screen.getByText("第四条")).toBeTruthy();

		const region = container.querySelector('[role="region"]')!;
		expect(region.getAttribute("data-collapsed")).toBe("false");
		fireEvent.click(screen.getByLabelText("收起队列"));
		expect(region.getAttribute("data-collapsed")).toBe("true");
		fireEvent.click(screen.getByLabelText("展开队列"));
		expect(region.getAttribute("data-collapsed")).toBe("false");

		fireEvent.click(screen.getByText("继续发送"));
		expect(onResume).toHaveBeenCalledOnce();
	});

	it("keeps last item snapshot mounted while collapsing from 1 to 0 items", () => {
		const { container, rerender } = render(
			<TooltipProvider>
				<FollowUpQueueBar
					items={[makeItem(1, "最后一条任务")]}
					paused={false}
					isSending={true}
					onEdit={() => {}}
					onRemove={() => {}}
					onResume={() => {}}
					onClearAll={() => {}}
				/>
			</TooltipProvider>,
		);

		const outerCollapsible = container.querySelector(".inno-ui-collapsible")!;
		expect(outerCollapsible.getAttribute("data-state")).toBe("open");
		expect(screen.getByText("最后一条任务")).toBeTruthy();

		rerender(
			<TooltipProvider>
				<FollowUpQueueBar
					items={[]}
					paused={false}
					isSending={true}
					onEdit={() => {}}
					onRemove={() => {}}
					onResume={() => {}}
					onClearAll={() => {}}
				/>
			</TooltipProvider>,
		);

		expect(outerCollapsible.getAttribute("data-state")).toBe("closed");
		expect(screen.getByText("最后一条任务")).toBeTruthy();
	});
});

describe("createChatStore follow-up queue", () => {
	it("enqueues up to 5 items per session, supports popForEdit, remove, and resume", () => {
		const store = createChatStore();
		store.getState().bindSessionsBridge({ currentSessionId: "s1" });
		store.getState().loadHistory([], "s1");
		const sendSpy = vi.fn().mockResolvedValue(undefined);
		store.setState({ send: sendSpy });

		for (let i = 1; i <= 5; i++) {
			expect(store.getState().enqueueFollowUp("s1", { prompt: `msg-${i}` })).not.toBeNull();
		}
		// 6th item rejected by per-session cap
		expect(store.getState().enqueueFollowUp("s1", { prompt: "msg-6" })).toBeNull();
		expect(store.getState().getFollowUps("s1")).toHaveLength(5);

		const popped = store.getState().popFollowUpForEdit("s1", store.getState().getFollowUps("s1")[0].id);
		expect(popped?.prompt).toBe("msg-1");
		expect(store.getState().getFollowUps("s1")).toHaveLength(4);

		// Resuming while idle dispatches the head item via send()
		store.getState().resumeFollowUps("s1");
		expect(sendSpy).toHaveBeenCalledWith("msg-2", undefined, "s1", undefined);
		expect(store.getState().getFollowUps("s1")).toHaveLength(3);
	});

	it("supports reorderFollowUps while preserving concurrently added items", () => {
		const store = createChatStore();
		const a = store.getState().enqueueFollowUp("s1", { prompt: "first" })!;
		const b = store.getState().enqueueFollowUp("s1", { prompt: "second" })!;
		const c = store.getState().enqueueFollowUp("s1", { prompt: "third" })!;

		store.getState().reorderFollowUps("s1", [b.id, a.id]);
		expect(store.getState().getFollowUps("s1").map((item) => item.id)).toEqual([b.id, a.id, c.id]);
	});

	it("records turn_steered with steerId, cancels via turn_steer_cancelled, and marks remaining applied on next step", () => {
		const steerAttachments = {
			bindings: [],
			loose: [{ path: "notes.md", kind: "file" as const, source: "workspace" as const }],
			sessionRefs: [{ sessionId: "s-ref", name: "参考记录", word: "参考对话「参考记录」", wordIndex: 0 }],
		};
		let steps = applyChatTraceEvent(
			[],
			{ type: "turn_steered", steerId: "st-1", prompt: "改成英文版 参考对话「参考记录」", attachments: steerAttachments },
			"2026-12-11T14:00:00.000Z",
		);
		steps = applyChatTraceEvent(
			steps,
			{ type: "turn_steered", steerId: "st-2", prompt: "先撤回这条" },
			"2026-12-11T14:00:00.500Z",
		);
		expect(steps).toHaveLength(2);
		expect(steps[0]).toMatchObject({ kind: "steer", status: "waiting", steerId: "st-1", text: "改成英文版 参考对话「参考记录」", attachments: steerAttachments });

		steps = applyChatTraceEvent(steps, { type: "turn_steer_cancelled", steerId: "st-2" });
		expect(steps).toHaveLength(1);
		expect(steps[0]?.steerId).toBe("st-1");

		steps = applyChatTraceEvent(steps, { type: "thinking_start", contentIndex: 0 }, "2026-12-11T14:00:01.000Z");
		expect(steps[0]).toMatchObject({ kind: "steer", status: "completed", text: "改成英文版 参考对话「参考记录」", attachments: steerAttachments });
	});

	it("counts bound files, sessionRefs, and mcpRefs in FollowUpQueueBar attachment badge", () => {
		const item: FollowUpItem = {
			id: "fu-bound",
			sessionId: "s1",
			prompt: "请看这份 pdf 和 参考对话「架构评审」 使用 MCP「github」",
			attachments: {
				bindings: [{ word: "pdf", wordIndex: 0, files: [{ path: "a.pdf", kind: "pdf", source: "workspace" }] }],
				loose: [{ path: "b.txt", kind: "file", source: "workspace" }],
				sessionRefs: [{ sessionId: "s-arch", name: "架构评审", word: "参考对话「架构评审」", wordIndex: 0 }],
				mcpRefs: [{ serverName: "github", word: "使用 MCP「github」", wordIndex: 0 }],
			},
			createdAt: Date.now(),
		};
		render(
			<TooltipProvider>
				<FollowUpQueueBar
					items={[item]}
					paused={false}
					isSending={true}
					onEdit={() => {}}
					onRemove={() => {}}
					onResume={() => {}}
					onClearAll={() => {}}
				/>
			</TooltipProvider>,
		);
		// 1 bound file + 1 loose file + 1 sessionRef + 1 mcpRef = 4
		expect(screen.getByText("4")).toBeTruthy();
	});

	it("withdraws a pending steer via DELETE and keeps trace intact when already consumed (409)", async () => {
		let state: ChatState = {
			...createChatStore().getState(),
			isSending: true,
			streamingTrace: [
				{ id: "steer:0", steerId: "st-1", kind: "steer" as const, status: "waiting" as const, title: "第一条", text: "第一条", startedAt: 1 },
				{ id: "steer:1", steerId: "st-2", kind: "steer" as const, status: "waiting" as const, title: "第二条", text: "第二条", startedAt: 2 },
			],
		};
		let pendingPatch: Partial<ChatStateFields> = {};
		const owner: ActiveStreamOwner = {
			sessionId: "s1",
			clientRequestId: "req-1",
			turnId: "turn-1",
			generation: 1,
			controller: new AbortController(),
			lastAppliedEventId: 0,
			cancellationRequested: false,
			phase: "streaming",
		};
		const commit = (extra?: Partial<ChatStateFields>): void => {
			const merged = { ...pendingPatch, ...extra };
			pendingPatch = {};
			if (Object.keys(merged).length > 0) {
				state = { ...state, ...merged };
			}
		};
		const runtime: ChatStoreRuntimeContext = {
			get: () => state,
			set: (partial) => {
				state = { ...state, ...partial };
			},
			read: <K extends keyof ChatStateFields>(key: K): ChatStateFields[K] =>
				(key in pendingPatch ? pendingPatch[key] as ChatStateFields[K] : state[key]),
			stage: (patch) => {
				Object.assign(pendingPatch, patch);
			},
			commit,
			flushStreamChange: () => commit(),
			getActiveOwner: () => owner,
			owns: (candidate) => candidate === owner && candidate.generation === owner.generation,
			getOwnerGeneration: () => owner.generation,
			getCurrentSessionContext: () => "s1",
			getSessionsBridge: () => null,
			pendingSendBySession: new Map(),
			seenCompletedTurns: new Map(),
			seenUnfinishedTurns: new Map(),
			answeredQuestionIds: new Set(),
			answeredPermissionIds: new Set(),
			optimisticQuestionToolIds: new Set(),
		};
		const slice = createChatFollowUpSlice(runtime);

		const fetchSpy = vi.spyOn(globalThis, "fetch")
			.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, cancelled: true }), { status: 200 }))
			.mockResolvedValueOnce(new Response(JSON.stringify({ error: "steer_already_consumed" }), { status: 409 }));
		try {
			await expect(slice.actions.cancelPendingSteer("st-1")).resolves.toBe(true);
			expect(fetchSpy).toHaveBeenNthCalledWith(
				1,
				"/api/chat/s1/turn-1/steer/st-1",
				expect.objectContaining({ method: "DELETE" }),
			);
			expect(state.streamingTrace.map((s) => s.steerId)).toEqual(["st-2"]);

			await expect(slice.actions.cancelPendingSteer("st-2")).resolves.toBe(false);
			expect(state.streamingTrace.map((s) => s.steerId)).toEqual(["st-2"]);
		} finally {
			fetchSpy.mockRestore();
		}
	});

	it("optimistically clears a live pendingQuestion when steerCurrentTurn succeeds and keeps it when rejected", async () => {
		const liveQuestion = {
			questionId: "q-steer-1",
			sessionId: "s1",
			turnId: "turn-1",
			params: { questions: [{ question: "Pick one", header: "Pick", options: [{ label: "A", description: "A" }] }] },
		};
		let state: ChatState = {
			...createChatStore().getState(),
			isSending: true,
			pendingQuestion: liveQuestion,
		};
		let pendingPatch: Partial<ChatStateFields> = {};
		const clearPendingQuestionFlag = vi.fn();
		const owner: ActiveStreamOwner = {
			sessionId: "s1",
			clientRequestId: "req-1",
			turnId: "turn-1",
			generation: 1,
			controller: new AbortController(),
			lastAppliedEventId: 0,
			cancellationRequested: false,
			phase: "streaming",
		};
		const commit = (extra?: Partial<ChatStateFields>): void => {
			const merged = { ...pendingPatch, ...extra };
			pendingPatch = {};
			if (Object.keys(merged).length > 0) {
				state = { ...state, ...merged };
			}
		};
		const runtime: ChatStoreRuntimeContext = {
			get: () => state,
			set: (partial) => {
				state = { ...state, ...partial };
			},
			read: <K extends keyof ChatStateFields>(key: K): ChatStateFields[K] =>
				(key in pendingPatch ? pendingPatch[key] as ChatStateFields[K] : state[key]),
			stage: (patch) => {
				Object.assign(pendingPatch, patch);
			},
			commit,
			flushStreamChange: () => commit(),
			getActiveOwner: () => owner,
			owns: (candidate) => candidate === owner && candidate.generation === owner.generation,
			getOwnerGeneration: () => owner.generation,
			getCurrentSessionContext: () => "s1",
			getSessionsBridge: () => ({ currentSessionId: "s1", clearPendingQuestionFlag }),
			pendingSendBySession: new Map(),
			seenCompletedTurns: new Map(),
			seenUnfinishedTurns: new Map(),
			answeredQuestionIds: new Set(),
			answeredPermissionIds: new Set(),
			optimisticQuestionToolIds: new Set(),
		};
		const slice = createChatFollowUpSlice(runtime);

		const fetchSpy = vi.spyOn(globalThis, "fetch")
			.mockResolvedValueOnce(new Response(JSON.stringify({ error: "not_running" }), { status: 409 }))
			.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, steered: true, steerId: "st-q" }), { status: 200 }));
		try {
			await expect(slice.actions.steerCurrentTurn("stale", undefined, undefined, "s2")).resolves.toBe(false);
			expect(fetchSpy).not.toHaveBeenCalled();
			await expect(slice.actions.steerCurrentTurn("try steer")).resolves.toBe(false);
			expect(state.pendingQuestion?.questionId).toBe("q-steer-1");
			expect(clearPendingQuestionFlag).not.toHaveBeenCalled();

			await expect(slice.actions.steerCurrentTurn("skip questionnaire and just write code")).resolves.toBe(true);
			expect(state.pendingQuestion).toBeNull();
			expect(runtime.answeredQuestionIds.has("q-steer-1")).toBe(true);
			expect(clearPendingQuestionFlag).toHaveBeenCalledWith("s1");
		} finally {
			fetchSpy.mockRestore();
		}
	});
});
