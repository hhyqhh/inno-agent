import { describe, expect, it, vi } from "vitest";
import type { ChatStreamEvent, ChatTraceEventRecord, ChatTraceStep } from "../types/chat.js";
import {
	applyChatTraceEvent,
	finalizeTraceSteps,
	hasVisibleTraceSteps,
	traceStepsFromEvents,
	traceStepsFromLegacy,
	traceTerminalState,
	visibleTraceSteps,
} from "./chat-trace.js";

const at = (seconds: number): string => `2026-09-01T00:00:${String(seconds).padStart(2, "0")}.000Z`;

function apply(events: Array<[ChatStreamEvent, number]>): ChatTraceStep[] {
	return events.reduce(
		(steps, [event, seconds]) => applyChatTraceEvent(steps, event, at(seconds)),
		[] as ChatTraceStep[],
	);
}

describe("PI chat trace reducer", () => {
	it("replays a long reply in blocks without losing timestamps, boundaries or the original events", () => {
		const records: ChatTraceEventRecord[] = [
			{ event: { type: "thinking_start", contentIndex: 0 }, occurredAt: at(0) },
			{ event: { type: "thinking_delta", contentIndex: 0, delta: "a" }, occurredAt: at(1) },
			{ event: { type: "thinking_delta", contentIndex: 0, delta: "b" }, occurredAt: at(2) },
			{ event: { type: "text_delta", delta: "" }, occurredAt: at(3) },
			{ event: { type: "text_delta", delta: "first" } },
			...Array.from({ length: 2_000 }, (_, i) => ({
				event: { type: "text_delta" as const, delta: String(i) }, occurredAt: at(4 + i % 10),
			})),
			{ event: { type: "text_delta", contentIndex: 1, delta: "second" }, occurredAt: at(15) },
			{ event: { type: "text_end", contentIndex: 1 }, occurredAt: at(16) },
			{ event: { type: "text_delta", contentIndex: 1, delta: "third" }, occurredAt: at(17) },
		];
		const expected = records.reduce<ChatTraceStep[]>((steps, record) =>
			applyChatTraceEvent(steps, record.event, record.occurredAt), []);
		const parse = vi.spyOn(Date, "parse");
		try {
			const actual = traceStepsFromEvents(records);
			expect(actual).toEqual(expected);
			expect(parse.mock.calls.length).toBeLessThan(25);
			expect(records[5].event).toEqual({ type: "text_delta", delta: "0" });
		} finally {
			parse.mockRestore();
		}
	});

	it("keeps native thinking blocks separate and measures only native boundaries", () => {
		const steps = apply([
			[{ type: "thinking_start", contentIndex: 0 }, 0],
			[{ type: "thinking_delta", contentIndex: 0, delta: "先判断" }, 1],
			[{ type: "thinking_end", contentIndex: 0 }, 2],
			[{ type: "thinking_start", contentIndex: 1 }, 3],
			[{ type: "thinking_delta", contentIndex: 1, delta: "再验证" }, 4],
			[{ type: "thinking_end", contentIndex: 1 }, 5],
		]);

		expect(steps).toHaveLength(2);
		expect(steps[0]).toMatchObject({ kind: "thinking", text: "先判断", status: "completed", durationMs: 2_000 });
		expect(steps[1]).toMatchObject({ kind: "thinking", text: "再验证", status: "completed", durationMs: 2_000 });
	});

	it("keeps a streamed tool call in one row through preparation and execution", () => {
		const preparing = apply([
			[{ type: "tool_call_start", toolCallId: "t1", toolName: "read_file" }, 0],
			[{ type: "tool_call_delta", toolCallId: "t1", toolName: "read_file", argsDelta: '{"path":"notes' }, 1],
			[{ type: "tool_call_delta", toolCallId: "t1", toolName: "read_file", argsDelta: '.md"}' }, 2],
		]);
		expect(preparing).toHaveLength(1);
		expect(preparing[0]).toMatchObject({ status: "preparing", argsText: '{"path":"notes.md"}' });

		const completed = apply([
			[{ type: "tool_call_start", toolCallId: "t1", toolName: "read_file" }, 0],
			[{ type: "tool_call_delta", toolCallId: "t1", toolName: "read_file", argsDelta: '{"path":"notes.md"}' }, 1],
			[{ type: "tool_call_end", toolCallId: "t1", toolName: "read_file", args: { path: "notes.md" } }, 2],
			[{ type: "tool_start", toolCallId: "t1", toolName: "read_file", args: { path: "notes.md" } }, 3],
			[{ type: "tool_update", toolCallId: "t1", toolName: "read_file", partialResult: { content: [{ type: "text", text: "正在读取" }] } }, 4],
			[{ type: "tool_end", toolCallId: "t1", toolName: "read_file", result: "contents", isError: false }, 6],
		]);
		expect(completed).toHaveLength(1);
		expect(completed[0]).toMatchObject({
			status: "completed",
			args: { path: "notes.md" },
			partialResult: { content: [{ type: "text", text: "正在读取" }] },
			result: "contents",
			durationMs: 3_000,
		});
	});

	it("stops a thinking timer when final text starts without thinking_end", () => {
		const steps = apply([
			[{ type: "thinking_start", contentIndex: 0 }, 0],
			[{ type: "thinking_delta", contentIndex: 0, delta: "先分析" }, 1],
			[{ type: "text_start", contentIndex: 1 }, 2],
			[{ type: "text_delta", contentIndex: 1, delta: "最终答案" }, 3],
		]);

		expect(steps[0]).toMatchObject({
			kind: "thinking",
			status: "completed",
			endedAt: Date.parse(at(2)),
			durationMs: 2_000,
		});
		expect(steps[1]).toMatchObject({ kind: "answer", text: "最终答案", status: "active" });
	});

	it("separates progress text before the last tool from the final answer", () => {
		const steps = apply([
			[{ type: "text_start", contentIndex: 0 }, 0],
			[{ type: "text_delta", contentIndex: 0, delta: "先查资料" }, 1],
			[{ type: "text_end", contentIndex: 0 }, 2],
			[{ type: "tool_call_start", toolCallId: "t1", toolName: "search" }, 3],
			[{ type: "tool_start", toolCallId: "t1", toolName: "search" }, 4],
			[{ type: "tool_end", toolCallId: "t1", toolName: "search", result: [], isError: false }, 5],
			[{ type: "text_start", contentIndex: 1 }, 6],
			[{ type: "text_delta", contentIndex: 1, delta: "最终结论" }, 7],
			[{ type: "text_end", contentIndex: 1 }, 8],
		]);
		const finalized = finalizeTraceSteps(steps);

		expect(finalized.map((step) => step.kind)).toEqual(["progress", "tool", "answer"]);
	});

	it("preserves each retry attempt instead of overwriting a failed tool row", () => {
		const steps = finalizeTraceSteps(apply([
			[{ type: "tool_call_start", toolCallId: "retry", toolName: "search" }, 0],
			[{ type: "tool_start", toolCallId: "retry", toolName: "search" }, 1],
			[{ type: "tool_end", toolCallId: "retry", toolName: "search", result: "timeout", isError: true }, 2],
			[{ type: "system_event", eventType: "auto_retry_start", phase: "start", attempt: 2 }, 3],
			[{ type: "tool_call_start", toolCallId: "retry", toolName: "search" }, 4],
			[{ type: "tool_start", toolCallId: "retry", toolName: "search" }, 5],
			[{ type: "tool_end", toolCallId: "retry", toolName: "search", result: "ok", isError: false }, 6],
		]));
		const tools = steps.filter((step) => step.kind === "tool");

		expect(tools).toHaveLength(2);
		expect(tools[0]).toMatchObject({ status: "error", result: "timeout", isError: true });
		expect(tools[1]).toMatchObject({ status: "completed", result: "ok", attempt: 2 });
		expect(steps.some((step) => step.kind === "system" && step.attempt === 2)).toBe(true);
	});

	it("attaches questions, skills, system events, and workspace changes to the timeline", () => {
		const steps = finalizeTraceSteps(apply([
			[{ type: "skill_loaded", count: 2, skills: [{ name: "docs" }] }, 0],
			[{ type: "skill_invoked", skillName: "docs", args: "read report", source: "workspace" }, 1],
			[{ type: "system_event", eventType: "compaction_start", phase: "start" }, 2],
			[{ type: "system_event", eventType: "compaction_end", phase: "end", success: true }, 3],
			[{ type: "tool_call_start", toolCallId: "ask", toolName: "ask_user_question" }, 4],
			[{ type: "tool_start", toolCallId: "ask", toolName: "ask_user_question" }, 5],
			[{ type: "question", questionId: "q1", toolCallId: "ask", params: { questions: [] } }, 6],
			[{ type: "workspace_change", toolCallId: "ask", changes: [{ path: "report.md", change: "modified" }] }, 7],
			[{ type: "question_resolved", questionId: "q1" }, 8],
			[{ type: "tool_end", toolCallId: "ask", toolName: "ask_user_question", result: "answer", isError: false }, 9],
		]));

		expect(steps.find((step) => step.id === "skill:loaded")).toMatchObject({ title: "已预载 2 个技能" });
		expect(steps.find((step) => step.kind === "skill" && step.skillState === "expanded")).toMatchObject({ skillName: "docs" });
		expect(steps.some((step) => step.kind === "system" && step.eventType === "compaction_start" && step.durationMs === 1_000)).toBe(true);
		expect(steps.find((step) => step.toolCallId === "ask")).toMatchObject({ status: "completed", workspaceChanges: [{ path: "report.md", change: "modified" }] });
	});

	it("reuses the open question tool when a question event has no tool id", () => {
		const waiting = apply([
			[{ type: "tool_start", toolCallId: "ask", toolName: "ask_user_question", args: { questions: [] } }, 0],
			[{ type: "question", questionId: "q1", params: { questions: [] } }, 1],
			[{ type: "question_resolved", questionId: "q1" }, 2],
		]);

		expect(waiting.filter((step) => step.kind === "tool")).toHaveLength(1);
		expect(waiting[0]).toMatchObject({
			toolCallId: "ask",
			questionId: "q1",
			status: "running",
		});

		const completed = applyChatTraceEvent(
			waiting,
			{ type: "tool_end", toolCallId: "ask", toolName: "ask_user_question", result: "answer", isError: false },
			at(3),
		);
		expect(completed).toHaveLength(1);
		expect(completed[0]).toMatchObject({ toolCallId: "ask", status: "completed", result: "answer" });
	});

	it("does not create a row for an empty skill inventory and hides PI bookkeeping", () => {
		const steps = apply([
			[{ type: "skill_loaded", count: 0, skills: [] }, 0],
			[{ type: "system_event", eventType: "turn_start", phase: "start" }, 1],
			[{ type: "system_event", eventType: "agent_start", phase: "start" }, 2],
			[{ type: "system_event", eventType: "message_start", phase: "start" }, 3],
			[{ type: "system_event", eventType: "message_start", summary: "Request was aborted", detail: { stopReason: "aborted" } }, 4],
		]);

		expect(steps.some((step) => step.kind === "skill")).toBe(false);
		expect(visibleTraceSteps(steps).map((step) => step.title)).toEqual(["Request was aborted"]);
	});

	it("treats successful compaction_end with aborted:false as hidden bookkeeping", () => {
		const steps = apply([
			[{ type: "system_event", eventType: "compaction_start", phase: "start" }, 0],
			[{ type: "system_event", eventType: "compaction_end", phase: "end", success: true, detail: { aborted: false, willRetry: false } }, 1],
		]);
		expect(visibleTraceSteps(steps)).toEqual([]);
	});

	it.each([false, true])("retains settlement metadata without a live or historical card (aborted=%s)", (aborted) => {
		const records = [{ event: {
			type: "system_event" as const, eventType: "agent_settled",
			summary: aborted ? "aborted" : "settled", detail: { aborted },
		} }];
		const live = traceStepsFromEvents(records);
		expect(live).toHaveLength(1);
		expect(live[0]?.eventDetail).toEqual({ aborted });
		expect(visibleTraceSteps(live)).toEqual([]);
		expect(hasVisibleTraceSteps(live)).toBe(false);
		expect(visibleTraceSteps(finalizeTraceSteps(live))).toEqual([]);
	});

	it("keeps actual cancellation visible when hiding its settlement event", () => {
		const records = [
			{ event: { type: "system_event" as const, eventType: "agent_settled", summary: "aborted", detail: { aborted: true } } },
			{ event: { type: "aborted" as const, message: "Stopped by user", persisted: false } },
		];
		const visible = visibleTraceSteps(traceStepsFromEvents(records));
		expect(visible).toHaveLength(1);
		expect(visible[0]).toMatchObject({ kind: "error", text: "Stopped by user" });
		expect(traceTerminalState(records)).toEqual({ status: "aborted", reason: "Stopped by user" });
	});

	it("hides out-of-order message_start 'Request was aborted' once an explicit terminal aborted/error step exists", () => {
		const steps = apply([
			[{ type: "tool_start", toolCallId: "t1", toolName: "l2_query", args: { query: "Python" } }, 0],
			[{ type: "tool_end", toolCallId: "t1", toolName: "l2_query", result: "none", isError: false }, 1],
			[{ type: "system_event", eventType: "message_start", phase: "start" }, 2],
			[{ type: "thinking_start", contentIndex: 0 }, 3],
			[{ type: "thinking_delta", contentIndex: 0, delta: "L" }, 4],
			[{ type: "system_event", eventType: "message_end", phase: "end", summary: "Request was aborted", detail: { stopReason: "aborted", errorMessage: "Request was aborted" } }, 5],
			[{ type: "aborted", message: "Stopped by user", persisted: false }, 6],
		]);

		const visible = visibleTraceSteps(steps);
		expect(visible.map((step) => step.kind)).toEqual(["tool", "thinking", "error"]);
		expect(visible.some((step) => step.title === "Request was aborted")).toBe(false);
		expect(visible[2]).toMatchObject({ kind: "error", title: "已停止", text: "Stopped by user" });
	});

	it("also hides internal 'Request was aborted' when a watchdog error terminates the turn, while keeping auto_retry rows", () => {
		const steps = apply([
			[{ type: "system_event", eventType: "auto_retry_start", phase: "start", attempt: 1, summary: "500 Internal Server Error" }, 0],
			[{ type: "system_event", eventType: "auto_retry_end", phase: "end", attempt: 1, success: true }, 1],
			[{ type: "system_event", eventType: "message_start", phase: "start" }, 2],
			[{ type: "thinking_delta", contentIndex: 0, delta: "L" }, 3],
			[{ type: "system_event", eventType: "message_end", phase: "end", summary: "Request was aborted", detail: { stopReason: "aborted" } }, 4],
			[{ type: "error", message: "模型响应流中断：收到部分输出后超过 90 秒无新内容，已自动停止，请重试。", persisted: false }, 5],
		]);

		const visible = visibleTraceSteps(steps);
		expect(visible.some((step) => step.eventType === "auto_retry_start")).toBe(true);
		expect(visible.some((step) => step.title === "Request was aborted")).toBe(false);
		expect(visible.at(-1)).toMatchObject({ kind: "error", title: "请求失败" });
	});

	it("keeps content when native boundaries are missing without inventing its duration", () => {
		const steps = finalizeTraceSteps(traceStepsFromEvents([
			{ eventId: 1, occurredAt: at(0), event: { type: "thinking_delta", delta: "fallback" } },
			{ eventId: 2, occurredAt: at(2), event: { type: "thinking_end" } },
			{ eventId: 3, occurredAt: at(3), event: { type: "system_event", eventType: "queue_update", phase: "update" } },
		]));

		expect(steps.find((step) => step.kind === "thinking")).toMatchObject({ text: "fallback", status: "completed" });
		expect(steps.find((step) => step.kind === "thinking")?.durationMs).toBeUndefined();
		expect(steps.find((step) => step.kind === "system")?.durationMs).toBeUndefined();
	});

	it("keeps terminal status separate from an incomplete trace", () => {
		expect(traceTerminalState([
			{ eventId: 1, event: { type: "aborted", message: "Stopped by user", persisted: false } },
		])).toEqual({ status: "aborted", reason: "Stopped by user" });
		expect(traceTerminalState([
			{ eventId: 1, event: { type: "system_event", eventType: "message_start" } },
		])).toEqual({ status: "unknown" });
		expect(traceTerminalState([])).toBeUndefined();
	});

	it("restores terminal status for legacy traces during cold start", () => {
		expect(traceTerminalState([
			{
				eventId: 1,
				event: {
					type: "system_event",
					eventType: "message_end",
					summary: "stopReason: stop",
					detail: { stopReason: "stop" },
				},
			},
		])).toEqual({ status: "completed" });
		// Mid-turn steer persists the preceding tool-call segment with stopReason: "toolUse".
		expect(traceTerminalState([
			{
				eventId: 1,
				event: { type: "system_event", eventType: "message_end", summary: "stopReason: toolUse", detail: { stopReason: "toolUse" } },
			},
		])).toEqual({ status: "completed" });
		expect(traceTerminalState([
			{
				eventId: 1,
				event: { type: "system_event", eventType: "message_end", summary: "stopReason: error", detail: { stopReason: "error" } },
			},
		])).toMatchObject({ status: "error" });
		expect(traceTerminalState(undefined, "stop")).toEqual({ status: "completed" });
		expect(traceTerminalState(undefined, "length")).toMatchObject({ status: "error" });
	});

	it("merges backend tool-linked skill_invoked with read events into one standalone skill step without duplicating read SKILL.md", () => {
		const steps = finalizeTraceSteps(apply([
			[{ type: "text_start", contentIndex: 0 }, 0],
			[{ type: "text_delta", contentIndex: 0, delta: "我先加载 docx 技能。" }, 1],
			[{ type: "text_end", contentIndex: 0 }, 2],
			[{ type: "tool_call_start", toolCallId: "read-skill", toolName: "read" }, 3],
			[{ type: "tool_call_end", toolCallId: "read-skill", toolName: "read", args: { path: "/runtime/skills/docx/SKILL.md" } }, 4],
			[{ type: "skill_invoked", skillName: "docx", source: "global", path: "/runtime/skills/docx/SKILL.md", description: "Generate docx files", toolCallId: "read-skill" }, 5],
			[{ type: "tool_start", toolCallId: "read-skill", toolName: "read", args: { path: "/runtime/skills/docx/SKILL.md" } }, 6],
			[{ type: "tool_end", toolCallId: "read-skill", toolName: "read", result: "# docx", isError: false }, 7],
			[{ type: "tool_start", toolCallId: "read-ref", toolName: "read", args: { path: "/runtime/skills/docx/references/create.md" } }, 8],
			[{ type: "tool_end", toolCallId: "read-ref", toolName: "read", result: "# create", isError: false }, 9],
			[{ type: "text_start", contentIndex: 1 }, 10],
			[{ type: "text_delta", contentIndex: 1, delta: "已完成文档。" }, 11],
		]));

		expect(steps.filter((step) => step.toolCallId === "read-skill")).toHaveLength(1);
		expect(steps.find((step) => step.toolCallId === "read-skill")).toMatchObject({
			kind: "skill",
			skillName: "docx",
			skillSource: "global",
			skillDescription: "Generate docx files",
			status: "completed",
			durationMs: 1_000,
		});
		// Reference docs under the skill stay ordinary tool rows.
		expect(steps.find((step) => step.toolCallId === "read-ref")).toMatchObject({
			kind: "tool",
			toolName: "read",
		});
		// Text before the promoted skill read stays progress, text after is final answer.
		expect(steps[0]?.kind).toBe("progress");
		expect(steps.at(-1)?.kind).toBe("answer");
	});

	it("promotes historical read .../SKILL.md records and legacy tool arrays without a backend skill_invoked event", () => {
		const historical = finalizeTraceSteps(apply([
			[{ type: "tool_start", toolCallId: "h1", toolName: "read", args: { path: "/Users/me/.inno/skills/docx/SKILL.md" } }, 0],
			[{ type: "tool_end", toolCallId: "h1", toolName: "read", result: "# docx", isError: false }, 1],
			[{ type: "tool_start", toolCallId: "h2", toolName: "read", args: { path: ".skills/private-helper/SKILL.md" } }, 2],
			[{ type: "tool_end", toolCallId: "h2", toolName: "read", result: "# helper", isError: false }, 3],
			[{ type: "tool_start", toolCallId: "h3", toolName: "read", args: { path: "/Users/me/notes/SKILL.md" } }, 4],
			[{ type: "tool_end", toolCallId: "h3", toolName: "read", result: "plain note", isError: false }, 5],
		]));
		expect(historical[0]).toMatchObject({ kind: "skill", skillName: "docx", skillSource: "global" });
		expect(historical[1]).toMatchObject({ kind: "skill", skillName: "private-helper", skillSource: "workspace" });
		// Arbitrary SKILL.md outside skills/.skills stays a normal read tool.
		expect(historical[2]).toMatchObject({ kind: "tool", toolName: "read" });

		const legacy = traceStepsFromLegacy("done", undefined, [
			{ toolCallId: "l1", toolName: "read", args: { path: "/runtime/skills/docx/SKILL.md" }, result: "ok" },
			{ toolCallId: "l2", toolName: "read", args: { path: "/runtime/skills/docx/references/create.md" }, result: "ok" },
		]);
		expect(legacy[0]).toMatchObject({ kind: "skill", skillName: "docx" });
		expect(legacy[1]).toMatchObject({ kind: "tool", toolName: "read" });
	});

	it("closes an earlier auto_retry_start in place even after intervening lifecycle and tool steps", () => {
		const steps = apply([
			[{ type: "system_event", eventType: "auto_retry_start", phase: "start", attempt: 1, summary: "Connection error." }, 0],
			[{ type: "system_event", eventType: "agent_start", phase: "start" }, 1],
			[{ type: "system_event", eventType: "turn_start", phase: "start" }, 2],
			[{ type: "thinking_start", contentIndex: 0 }, 3],
			[{ type: "thinking_delta", contentIndex: 0, delta: "Retrying" }, 4],
			[{ type: "thinking_end", contentIndex: 0 }, 5],
			[{ type: "tool_start", toolCallId: "t1", toolName: "bash", args: { command: "pwd" } }, 6],
			[{ type: "tool_end", toolCallId: "t1", toolName: "bash", result: "ok", isError: false }, 7],
			[{ type: "system_event", eventType: "auto_retry_end", phase: "end", attempt: 1, success: true }, 8],
		]);

		const retries = steps.filter((step) => step.kind === "system" && step.eventType?.startsWith("auto_retry"));
		expect(retries).toHaveLength(1);
		expect(retries[0]).toMatchObject({
			status: "completed",
			eventPhase: "end",
			attempt: 1,
			durationMs: 8_000,
		});
	});

});
