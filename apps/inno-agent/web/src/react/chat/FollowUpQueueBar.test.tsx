// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createChatStore, type FollowUpItem } from "../../stores/chat-store.js";
import { applyChatTraceEvent } from "../../utils/chat-trace.js";
import { TooltipProvider } from "../ui/index.js";
import { FollowUpQueueBar } from "./FollowUpQueueBar.js";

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

		expect(screen.getByText("本轮结束后自动发送（2 条）")).toBeTruthy();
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

	it("shows resume button when paused and idle, and collapses beyond 3 items", () => {
		const onResume = vi.fn();
		render(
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

		expect(screen.getByText("追问已暂停（4 条）")).toBeTruthy();
		expect(screen.queryByText("第四条")).toBeNull();

		fireEvent.click(screen.getByText("展开其余 1 条"));
		expect(screen.getByText("第四条")).toBeTruthy();

		fireEvent.click(screen.getByText("继续发送"));
		expect(onResume).toHaveBeenCalledOnce();
	});
});

describe("createChatStore follow-up queue", () => {
	it("enqueues up to 5 items per session, supports popForEdit, remove, and resume", () => {
		const store = createChatStore();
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

	it("records turn_steered with attachments in the trace timeline and marks it applied on the next step", () => {
		const steerAttachments = {
			bindings: [],
			loose: [{ path: "notes.md", kind: "file" as const, source: "workspace" as const }],
			sessionRefs: [{ sessionId: "s-ref", name: "参考记录", word: "参考对话「参考记录」", wordIndex: 0 }],
		};
		let steps = applyChatTraceEvent(
			[],
			{ type: "turn_steered", prompt: "改成英文版 参考对话「参考记录」", attachments: steerAttachments },
			"2026-12-11T14:00:00.000Z",
		);
		expect(steps).toHaveLength(1);
		expect(steps[0]).toMatchObject({ kind: "steer", status: "waiting", text: "改成英文版 参考对话「参考记录」", attachments: steerAttachments });

		steps = applyChatTraceEvent(steps, { type: "thinking_start", contentIndex: 0 }, "2026-12-11T14:00:01.000Z");
		expect(steps[0]).toMatchObject({ kind: "steer", status: "completed", text: "改成英文版 参考对话「参考记录」", attachments: steerAttachments });
	});

	it("counts bound files and sessionRefs in FollowUpQueueBar attachment badge", () => {
		const item: FollowUpItem = {
			id: "fu-bound",
			sessionId: "s1",
			prompt: "请看这份 pdf 和 参考对话「架构评审」",
			attachments: {
				bindings: [{ word: "pdf", wordIndex: 0, files: [{ path: "a.pdf", kind: "pdf", source: "workspace" }] }],
				loose: [{ path: "b.txt", kind: "file", source: "workspace" }],
				sessionRefs: [{ sessionId: "s-arch", name: "架构评审", word: "参考对话「架构评审」", wordIndex: 0 }],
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
		// 1 bound file + 1 loose file + 1 sessionRef = 3
		expect(screen.getByText("3")).toBeTruthy();
	});
});
