// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatTraceStep } from "../../types/chat.js";
import { applyChatTraceEvent } from "../../utils/chat-trace.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, fallback?: string | Record<string, unknown>, options?: Record<string, unknown>) => {
			const template = typeof fallback === "string" ? fallback : key;
			const params = typeof fallback === "object" && fallback !== null ? fallback : options;
			return template.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(params?.[name] ?? `{{${name}}}`));
		},
	}),
}));

import { AgentTraceTimeline } from "./AgentTraceTimeline.js";
import * as subagentCards from "./SubagentCard.js";
import { clearNotices, NoticeHost } from "../ui/NoticeHost.js";

beforeEach(() => {
	vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});
afterEach(() => {
	cleanup();
	clearNotices();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

const thinking: ChatTraceStep = {
	id: "thinking:0",
	kind: "thinking",
	status: "completed",
	title: "思考",
	text: "先检查输入，再给出结论。",
};

describe("AgentTraceTimeline", () => {
	it.each(["light", "dark"])("localizes a connection retry while keeping the SDK report available in %s theme", (theme) => {
		document.documentElement.setAttribute("data-theme", theme);
		try {
			const steps = applyChatTraceEvent([], {
				type: "system_event", eventType: "auto_retry_start", phase: "start", attempt: 1,
				summary: "Connection error.", detail: { errorMessage: "Connection error." },
			});
			const view = render(<AgentTraceTimeline steps={steps} />);
			expect(screen.queryByText("Connection error.")).toBeNull();
			fireEvent.click(screen.getByRole("button", { name: /展开连接失败，正在自动重试/ }));
			expect(screen.getByText(/"errorMessage": "Connection error\."/)).toBeTruthy();

			const ended = applyChatTraceEvent(steps, {
				type: "system_event", eventType: "auto_retry_end", phase: "end", attempt: 1, success: true,
			});
			view.rerender(<AgentTraceTimeline steps={ended} />);
			expect(screen.getByRole("button", { name: /自动重试结束/ })).toBeTruthy();
			expect(screen.queryByText("连接失败，正在自动重试…")).toBeNull();

			const cancelled = applyChatTraceEvent(steps, {
				type: "system_event", eventType: "auto_retry_end", phase: "end", attempt: 1,
				success: false, detail: { finalError: "Retry cancelled" },
			});
			view.rerender(<AgentTraceTimeline steps={cancelled} />);
			expect(screen.getByRole("button", { name: /已停止/ })).toBeTruthy();
		} finally {
			document.documentElement.removeAttribute("data-theme");
		}
	});

	it("localizes a terminal SDK timeout and keeps the original diagnostic in its details", () => {
		const steps = applyChatTraceEvent([], { type: "error", message: "Request timed out.", persisted: true });
		render(<AgentTraceTimeline steps={steps} />);
		fireEvent.click(screen.getByRole("button", { name: "展开工作过程（1 个步骤）" }));
		fireEvent.click(screen.getByRole("button", { name: /展开请求超时/ }));
		expect(screen.getByText("Request timed out.")).toBeTruthy();
	});

	const officeTool: ChatTraceStep = {
		id: "office:create", kind: "tool", status: "completed", title: "office_create_document",
		toolName: "office_create_document", args: { path: "我的妈妈.pptx", slides: [{ title: "我的妈妈" }] },
		partialResult: { content: [{ type: "text", text: "正在创建" }] },
		result: { content: [{ type: "text", text: "已生成 slide 文档：我的妈妈.pptx。" }], details: { created: "我的妈妈.pptx" } },
	};

	it.each(["light", "dark"])("shows readable results before optional raw data in %s theme", async (theme) => {
		document.documentElement.setAttribute("data-theme", theme);
		try {
			render(<AgentTraceTimeline steps={[officeTool]} />);
			fireEvent.click(screen.getByRole("button", { name: "展开工作过程（1 个步骤）" }));
			fireEvent.click(screen.getByRole("button", { name: /展开创建文档/ }));
			expect(screen.getByText("已生成 slide 文档：我的妈妈.pptx。")).toBeTruthy();
			expect(screen.queryByText("正在创建")).toBeNull();
			expect(document.querySelector(".inno-trace-payload")).toBeNull();
			fireEvent.click(screen.getByRole("button", { name: "原始数据" }));
			expect(screen.getByRole("tabpanel").textContent).toContain('"slides"');
			const argsTab = screen.getByRole("tab", { name: "参数" });
			fireEvent.keyDown(argsTab, { key: "End" });
			await waitFor(() => expect(screen.getByRole("tab", { name: "结果" }).getAttribute("aria-selected")).toBe("true"));
			expect(screen.getByRole("tabpanel").textContent).toContain('"details"');
			expect(document.querySelectorAll(".inno-trace-payload")).toHaveLength(1);
			fireEvent.click(screen.getByRole("button", { name: "原始数据" }));
			await waitFor(() => expect(screen.queryByRole("tabpanel")).toBeNull());
		} finally {
			document.documentElement.removeAttribute("data-theme");
		}
	});

	it("copies the selected payload and reports clipboard failures", async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
		render(<AgentTraceTimeline steps={[officeTool]} />);
		fireEvent.click(screen.getByRole("button", { name: "展开工作过程（1 个步骤）" }));
		fireEvent.click(screen.getByRole("button", { name: /展开创建文档/ }));
		fireEvent.click(screen.getByRole("button", { name: "原始数据" }));
		fireEvent.click(screen.getByRole("tab", { name: "结果" }));
		fireEvent.click(screen.getByRole("button", { name: "复制原始数据" }));
		await waitFor(() => expect(screen.getByRole("status").textContent).toBe("已复制"));
		expect(writeText).toHaveBeenCalledWith(JSON.stringify(officeTool.result, null, 2));
		writeText.mockRejectedValueOnce(new Error("permission denied"));
		fireEvent.click(screen.getByRole("button", { name: "复制原始数据" }));
		await waitFor(() => expect(screen.getByRole("status").textContent).toContain("复制失败"));
	});

	it("shows 未完成 instead of 已完成 when a restored question or interrupted tool turn is incomplete", () => {
		const { rerender } = render(
			<AgentTraceTimeline
				steps={[officeTool]}
				terminalState={{ status: "completed" }}
				interruptedAt="2026-12-15T12:23:00+08:00"
				pendingQuestion={{ questionId: "q-restored", card: <div>questionnaire</div> }}
			/>,
		);
		expect(screen.getByText("未完成")).toBeTruthy();
		expect(screen.queryByText("已完成")).toBeNull();
		expect(screen.getByText(/曾中断/)).toBeTruthy();

		rerender(
			<AgentTraceTimeline
				steps={[officeTool]}
				terminalState={{ status: "unknown" }}
				interruptedAt="2026-12-15T12:25:00+08:00"
			/>,
		);
		expect(screen.getByText("未完成")).toBeTruthy();
		expect(screen.queryByText("已完成")).toBeNull();
		expect(screen.getByText(/曾中断/)).toBeTruthy();
	});

	it("shows 已取消提问 instead of 已完成 when a cancelled cold questionnaire ended on toolUse with no reply", () => {
		render(
			<AgentTraceTimeline
				steps={[officeTool]}
				terminalState={{ status: "unknown" }}
				questionCancelled
			/>,
		);
		expect(screen.getByText("已取消提问")).toBeTruthy();
		expect(screen.queryByText("已完成")).toBeNull();
	});

	it("shows 已取消提问 when a completed cancelled-question turn has no reply text, and 已完成 when it does", () => {
		const view = render(
			<AgentTraceTimeline
				steps={[officeTool]}
				terminalState={{ status: "completed" }}
				questionCancelled
			/>,
		);
		expect(screen.getByText("已取消提问")).toBeTruthy();
		expect(screen.queryByText("已完成")).toBeNull();

		view.rerender(
			<AgentTraceTimeline
				steps={[officeTool]}
				terminalState={{ status: "completed" }}
				questionCancelled
				showText
				fallbackText="好的，我们直接聊。"
			/>,
		);
		expect(screen.getByText("已完成")).toBeTruthy();
		expect(screen.queryByText("已取消提问")).toBeNull();
	});

	it("keeps structured results and question data accessible for unknown tools", () => {
		render(<AgentTraceTimeline steps={[{ ...officeTool, toolName: "custom_tool", result: { records: [1, 2] }, questionParams: { questions: [{ header: "方向", question: "选择方向", options: [] }] } }]} />);
		fireEvent.click(screen.getByRole("button", { name: "展开工作过程（1 个步骤）" }));
		fireEvent.click(screen.getByRole("button", { name: /展开custom_tool/ }));
		expect(screen.getByText("返回了结构化数据，可查看原始数据")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "原始数据" }));
		fireEvent.click(screen.getByRole("tab", { name: "结果" }));
		expect(screen.getByRole("tabpanel").textContent).toContain('"records"');
		fireEvent.click(screen.getByRole("tab", { name: "提问" }));
		expect(screen.getByRole("tabpanel").textContent).toContain("选择方向");
	});

	it("shows error text immediately and replaces partial output when the final result arrives", () => {
		const view = render(<AgentTraceTimeline steps={[{ ...officeTool, status: "running", result: undefined }]} />);
		fireEvent.click(screen.getByRole("button", { name: /展开正在创建文档/ }));
		expect(document.querySelector(".inno-trace-readable")?.textContent).toBe("正在创建");
		view.rerender(<AgentTraceTimeline steps={[{ ...officeTool, status: "error", result: "文档保存失败" }]} />);
		expect(screen.getByText("文档保存失败")).toBeTruthy();
		expect(screen.getByText("错误")).toBeTruthy();
		expect(screen.queryByText("正在创建")).toBeNull();
		expect(document.querySelector(".inno-trace-tool-details.has-error")).not.toBeNull();
		expect(document.querySelector(".inno-trace-row.is-error")).not.toBeNull();
		expect(document.querySelector(".inno-trace-payload")).toBeNull();
	});

	it("offers full text only when content overflows and keeps short durations readable", () => {
		vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(600);
		vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(190);
		render(<AgentTraceTimeline isSending steps={[{ ...officeTool, result: "长结果\n".repeat(20) }, { ...thinking, durationMs: 100 }]} />);
		// Live consecutive steps fold into a rolling group; expand it to inspect individual rows.
		fireEvent.click(screen.getByRole("button", { name: /展开修改 1 文件/ }));
		expect(screen.getByRole("button", { name: /展开思考/ }).textContent).toContain("持续了 1 秒");
		fireEvent.click(screen.getByRole("button", { name: /展开创建文档/ }));
		fireEvent.click(screen.getByRole("button", { name: "展开全文" }));
		expect(document.querySelector(".inno-trace-readable.is-expanded")).not.toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "收起全文" }));
		expect(document.querySelector(".inno-trace-readable.is-clipped")).not.toBeNull();
	});

	it("mounts only a bounded tool preview until the full result is requested", () => {
		const result = `${"工具输出\n".repeat(1000)}末尾结果`;
		render(<AgentTraceTimeline isSending steps={[{ ...officeTool, result }]} />);
		fireEvent.click(screen.getByRole("button", { name: /展开创建文档/ }));

		const preview = document.querySelector(".inno-trace-readable");
		expect(preview?.textContent).not.toContain("末尾结果");
		fireEvent.click(screen.getByRole("button", { name: "展开全文" }));
		expect(preview?.textContent).toBe(result);
		fireEvent.click(screen.getByRole("button", { name: "收起全文" }));
		expect(preview?.textContent).not.toContain("末尾结果");
	});

	it("does not hide structured error diagnostics behind raw data", () => {
		render(<AgentTraceTimeline steps={[{ ...officeTool, status: "error", result: { error: "permission denied" } }]} />);
		fireEvent.click(screen.getByRole("button", { name: "展开工作过程（1 个步骤）" }));
		fireEvent.click(screen.getByRole("button", { name: /展开创建文档失败/ }));
		expect(screen.getByText(/permission denied/)).toBeTruthy();
		expect(screen.queryByRole("tabpanel")).toBeNull();
	});

	it.each(["light", "dark"])("keeps a failed tool visible between live steps in %s theme", (theme) => {
		const before = document.documentElement.dataset.theme;
		document.documentElement.dataset.theme = theme;
		try {
			render(<AgentTraceTimeline isSending steps={[
				thinking,
				{ ...officeTool, status: "error", result: "文档保存失败" },
				{ ...officeTool, id: "next-tool", status: "running" },
			]} />);
			const failure = screen.getByRole("button", { name: /展开创建文档失败/ });
			expect(failure.closest(".inno-trace-run")).toBeNull();
			expect(failure.closest(".inno-trace-row.is-error")).not.toBeNull();
			fireEvent.click(failure);
			expect(screen.getByText("文档保存失败")).toBeTruthy();
		} finally {
			if (before === undefined) delete document.documentElement.dataset.theme;
			else document.documentElement.dataset.theme = before;
		}
	});

	it.each(["light", "dark"])("hides the settled card in %s theme without hiding the answer or real errors", (theme) => {
		const previousTheme = document.documentElement.getAttribute("data-theme");
		document.documentElement.setAttribute("data-theme", theme);
		try {
			render(<AgentTraceTimeline showText steps={[
				{ id: "answer", kind: "answer", status: "completed", title: "回复", text: "文档已完成" },
				{ id: "settled", kind: "system", status: "completed", title: "settled", eventType: "agent_settled", eventDetail: { aborted: false } },
				{ id: "failure", kind: "error", status: "error", title: "请求失败", text: "provider timeout" },
			]} />);
			expect(screen.queryByText("settled")).toBeNull();
			expect(screen.queryByRole("button", { name: /settled/ })).toBeNull();
			expect(screen.getByText("文档已完成")).toBeTruthy();
			fireEvent.click(screen.getByRole("button", { name: "展开工作过程（1 个步骤）" }));
			expect(screen.getByRole("button", { name: /请求失败/ })).toBeTruthy();
		} finally {
			if (previousTheme === null) document.documentElement.removeAttribute("data-theme");
			else document.documentElement.setAttribute("data-theme", previousTheme);
		}
	});

	it("renders a collapsed one-line row and expands the full payload inline", () => {
		render(<AgentTraceTimeline steps={[thinking]} />);
		fireEvent.click(screen.getByRole("button", { name: "展开工作过程（1 个步骤）" }));

		const row = screen.getByRole("button", { name: /展开思考/ });
		expect(row).toBeTruthy();
		expect(row.textContent).toContain("思考");
		expect(document.querySelector(".inno-trace-row-details")).toBeNull();

		fireEvent.click(row);
		expect(document.querySelector(".inno-trace-row-details")?.textContent).toContain("先检查输入，再给出结论。");
		expect(row.getAttribute("aria-expanded")).toBe("true");
	});

	it("retains Markdown paragraphs and code fences in expanded completed thinking", () => {
		const step = { ...thinking, text: "先看 **输入**。\n\n```js\nconst count = 1;\n```" };
		render(<AgentTraceTimeline isSending steps={[step]} />);
		fireEvent.click(screen.getByRole("button", { name: /展开思考/ }));

		const details = document.querySelector(".inno-trace-thinking");
		expect(details?.querySelector('p [data-streamdown="strong"]')?.textContent).toBe("输入");
		expect(details?.querySelector("pre code")?.textContent).toBe("const count = 1;\n");
		expect(details?.querySelector('[data-streamdown="code-block"]')).toBeNull();
	});

	it("labels pauses and failures instead of claiming the turn completed", () => {
		const interrupted: ChatTraceStep = {
			id: "aborted:1",
			kind: "error",
			status: "error",
			title: "已停止",
			text: "Stopped by user",
		};
		const view = render(
			<AgentTraceTimeline
				steps={[interrupted]}
				terminalState={{ status: "aborted", reason: "Stopped by user" }}
			/>,
		);
		expect(document.querySelector(".inno-trace-work-status")?.textContent).toContain("用户主动暂停");
		expect(document.querySelector(".inno-trace-work-status")?.textContent).not.toContain("已完成");

		view.rerender(
			<AgentTraceTimeline
				steps={[{ ...interrupted, title: "请求失败", text: "provider timeout" }]}
				terminalState={{ status: "error", reason: "provider timeout" }}
			/>,
		);
		expect(document.querySelector(".inno-trace-work-status")?.textContent).toContain("因其他原因中断");
	});

	it("shows user-paused header even when aborted before any thinking or text step", () => {
		render(
			<AgentTraceTimeline
				steps={[]}
				terminalState={{ status: "aborted", reason: "Stopped by user" }}
			/>,
		);
		expect(document.querySelector(".inno-trace-work-status")?.textContent).toContain("用户主动暂停");
	});

	it("marks a trace without a terminal event as incomplete", () => {
		render(
			<AgentTraceTimeline
				steps={[{ ...thinking, status: "completed" }]}
				terminalState={{ status: "unknown" }}
			/>,
		);
		expect(document.querySelector(".inno-trace-work-status")?.textContent).toContain("未完成 · 原因未知");
	});

	it("marks a turn with recovered auto_retry_end carrying error text as completed", () => {
		const recoveredRetry: ChatTraceStep = {
			id: "system:auto_retry:1",
			kind: "system",
			status: "completed",
			title: "自动重试结束",
			eventType: "auto_retry_end",
			eventPhase: "end",
			attempt: 1,
			summary: "第 1 次自动重试成功（上次网络错误: fetch failed）",
		};
		const view = render(
			<AgentTraceTimeline
				steps={[recoveredRetry, { ...thinking, status: "completed" }]}
			/>,
		);
		expect(document.querySelector(".inno-trace-work-status")?.textContent).toContain("已完成");
		expect(document.querySelector(".inno-trace-work-status")?.textContent).not.toContain("因其他原因中断");

		view.rerender(
			<AgentTraceTimeline
				steps={[{ ...recoveredRetry, status: "error", summary: "自动重试失败: provider timeout" }]}
			/>,
		);
		expect(document.querySelector(".inno-trace-work-status")?.textContent).toContain("因其他原因中断");
	});

	it("expands only the clicked thinking row when trace ids are duplicated", () => {
		render(
			<AgentTraceTimeline
				isSending
				steps={[
					{ ...thinking, text: "第一段思考" },
					{ ...thinking, text: "第二段思考" },
				]}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: /展开思考过程/ }));
		const rows = Array.from(document.querySelectorAll<HTMLButtonElement>(".inno-trace-run-members .inno-trace-row-toggle"));
		expect(rows).toHaveLength(2);

		fireEvent.click(rows[0]!);

		expect(document.querySelectorAll(".inno-trace-row-details")).toHaveLength(1);
		expect(rows[0]!.getAttribute("aria-expanded")).toBe("true");
		expect(rows[1]!.getAttribute("aria-expanded")).toBe("false");
	});

	it("anchors a pending question card after its waiting trace row", () => {
		render(
			<AgentTraceTimeline
				showText
				steps={[
					{ ...thinking, text: "先准备问题" },
					{
						id: "question:q1",
						kind: "tool",
						status: "waiting",
						title: "等待你的回答",
						toolName: "ask_user_question",
						questionId: "q1",
					},
				]}
				pendingQuestion={{
					questionId: "q1",
					card: <div data-testid="pending-question-card">问题卡片</div>,
				}}
			/>,
		);

		const flow = document.querySelector(".inno-trace-flow");
		expect(flow).not.toBeNull();
		expect(flow!.querySelectorAll(".inno-trace-row")).toHaveLength(2);
		expect(Array.from(flow!.children).map((child) => {
			if (child.classList.contains("inno-trace-body")) return "body";
			if (child.classList.contains("inno-trace-questionnaire")) return "question";
			return "trace";
		})).toEqual(["trace", "question"]);
		expect(screen.getByTestId("pending-question-card").textContent).toBe("问题卡片");
	});

	it("keeps a pending question below an ask row while the trace is still being prepared", () => {
		render(
			<AgentTraceTimeline
				showText
				steps={[{ ...thinking, text: "正在生成问题" }]}
				pendingQuestion={{
					questionId: "q2",
					card: <div data-testid="pending-question-card">问题卡片</div>,
				}}
			/>,
		);

		const flow = document.querySelector(".inno-trace-flow");
		expect(flow).not.toBeNull();
		expect(flow!.querySelectorAll(".inno-trace-row")).toHaveLength(2);
		expect(flow!.querySelectorAll(".inno-trace-row").item(1).textContent).toContain("等待你的回答");
		expect(Array.from(flow!.children).map((child) => child.classList.contains("inno-trace-questionnaire") ? "question" : "trace"))
			.toEqual(["trace", "trace", "question"]);
	});

	it("shimmers only the active thinking title and keeps completed text stable", () => {
		render(
			<AgentTraceTimeline
				isSending
				steps={[{ ...thinking, status: "active", text: "正在分析" }]}
			/>,
		);

		const title = document.querySelector(".inno-trace-row-title.is-shimmering");
		const shimmer = title?.querySelector(".inno-trace-title-shimmer");
		expect(title?.textContent).toContain("正在思考");
		expect(shimmer?.textContent).toBe("正在思考");
		expect(shimmer?.getAttribute("aria-hidden")).toBe("true");
		expect(shimmer?.querySelector(".inno-trace-title-shimmer-mask")).not.toBeNull();
		expect(shimmer?.querySelector(".inno-trace-title-shimmer-text")?.textContent).toBe("正在思考");
		const verbClasses = title?.querySelector(".inno-trace-row-verb")?.className.split(/\s+/) ?? [];
		expect(verbClasses).toContain("text-inno-text-muted");
		expect(verbClasses).not.toContain("text-inno-text");
		expect(document.querySelector(".inno-trace-row-details")).toBeNull();
	});

	it("keeps a long live thinking summary on one line and follows its tail via horizontal scroll", () => {
		vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(800);
		vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(240);
		const longThinking = `第一行\n开头 ${"中间内容 ".repeat(30)}最新一个字`;
		render(
			<AgentTraceTimeline
				isSending
				steps={[{ ...thinking, status: "active", text: longThinking }]}
			/>,
		);

		const line = document.querySelector<HTMLSpanElement>(".inno-trace-streaming-line");
		expect(line).not.toBeNull();
		expect(line?.textContent).toContain("最新一个字");
		expect(line?.textContent).not.toContain("第一行");
		expect(line?.getAttribute("data-streaming-mask")).toBe("both");
		expect(line?.scrollLeft).toBe(800);
		// Thinking row stays quiet without a spinning loader icon.
		expect(document.querySelector(".inno-trace-spinner")).toBeNull();
	});

	it("shimmers only the last active thinking row", () => {
		render(
			<AgentTraceTimeline
				isSending
				steps={[
					{ ...thinking, id: "thinking:1", status: "active", text: "旧阶段" },
					{ ...thinking, id: "thinking:2", status: "active", text: "当前阶段" },
				]}
			/>,
		);

		expect(document.querySelectorAll(".inno-trace-row-title.is-shimmering")).toHaveLength(1);
		expect(document.querySelector(".inno-trace-row-title.is-shimmering")?.textContent).toContain("思考");
		expect(document.querySelector(".inno-trace-streaming-line")?.textContent).toContain("当前阶段");
	});

	it("shimmers the current running tool title instead of completed stages", () => {
		render(
			<AgentTraceTimeline
				isSending
				steps={[
					{
						id: "tool:read",
						kind: "tool",
						status: "completed",
						title: "read",
						toolName: "read",
						toolCallId: "read",
						args: { path: "notes.md" },
					},
					{
						id: "tool:bash",
						kind: "tool",
						status: "running",
						title: "bash",
						toolName: "bash",
						toolCallId: "bash",
						args: { command: "printf hello" },
					},
				]}
			/> ,
		);

		const shimmering = document.querySelector(".inno-trace-row-title.is-shimmering");
		expect(document.querySelectorAll(".inno-trace-row-title.is-shimmering")).toHaveLength(1);
		expect(shimmering?.textContent).toContain("正在执行");
		expect(shimmering?.textContent).toContain("printf hello");
		expect(shimmering?.querySelector(".inno-trace-title-shimmer")?.textContent).toBe("正在执行");
		expect(document.querySelectorAll(".inno-trace-row-title .inno-trace-title-shimmer")).toHaveLength(1);
		// Run header live preview shimmers the running bash step in muted tone; expanding reveals completed read in subtle tone.
		expect(shimmering?.querySelector(".inno-trace-row-verb")?.className.split(/\s+/)).toContain("text-inno-text-muted");
		const toggle = document.querySelector<HTMLButtonElement>(".inno-trace-run .inno-trace-row-toggle");
		if (toggle) {
			fireEvent.click(toggle);
			const memberVerbs = [...document.querySelectorAll(".inno-trace-run-members .inno-trace-row-verb")].map((el) => el.className.split(/\s+/));
			expect(memberVerbs[0]).toContain("text-inno-text-subtle");
			expect(memberVerbs[1]).toContain("text-inno-text-muted");
		}
	});

	it("shimmers an open tool row even when the sending flag is unavailable", () => {
		render(
			<AgentTraceTimeline
				steps={[{
					id: "tool:question",
					kind: "tool",
					status: "waiting",
					title: "等待你的回答",
					toolName: "ask_user_question",
					toolCallId: "question",
					args: { questions: [{ header: "问题方向" }] },
				}]}
			/>,
		);

		const shimmering = document.querySelector(".inno-trace-row-title.is-shimmering");
		expect(shimmering).not.toBeNull();
		expect(shimmering?.querySelector(".inno-trace-title-shimmer")?.textContent).toContain("等待你的回答");
	});

	it("shows the concrete tool name and the latest one-line partial output", () => {
		render(
			<AgentTraceTimeline
				steps={[
					{
						id: "tool:bash",
						kind: "tool",
						status: "running",
						title: "bash",
						toolName: "bash",
						toolCallId: "bash",
						args: { command: "printf hello" },
						partialResult: { content: [{ type: "text", text: "hello" }] },
					},
					{
						id: "tool:read",
						kind: "tool",
						status: "running",
						title: "read",
						toolName: "read",
						toolCallId: "read",
						args: { path: "notes.md" },
					},
				]}
			/>,
		);

		// Two live tools fold into a run; keep ongoing tense while members are still running.
		fireEvent.click(screen.getByRole("button", { name: /展开查阅 1 项, 执行 1 命令/ }));
		const rows = document.querySelectorAll(".inno-trace-run-members .inno-trace-row");
		expect(rows[0]?.textContent).toContain("正在执行");
		expect(rows[0]?.textContent).toContain("printf hello");
		expect(rows[0]?.textContent).toContain("hello");
		expect(rows[1]?.textContent).toContain("正在读取");
		expect(rows[1]?.textContent).toContain("notes.md");

		fireEvent.click(rows[0]!.querySelector<HTMLButtonElement>(".inno-trace-row-toggle")!);
		expect(document.querySelector(".inno-trace-row-details")?.textContent).toContain("实时结果");
	});

	it("leaves assistant progress text to the normal body renderer", () => {
		render(
			<AgentTraceTimeline
				steps={[
					{
						id: "progress:0",
						kind: "progress",
						status: "completed",
						title: "正在组织回复",
						text: "这是正文，不是工具调用。",
					},
					{
						id: "tool:t1",
						kind: "tool",
						status: "completed",
						title: "已完成 · 查询资料",
						toolName: "search",
						toolCallId: "t1",
					},
				]}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: "展开工作过程（1 个步骤）" }));
		expect(document.querySelectorAll(".inno-trace-row")).toHaveLength(1);
		expect(document.querySelector(".inno-trace-row")?.textContent).not.toContain("这是正文");
	});

	it("keeps ordinary body blocks in their original position in the process flow", () => {
		render(
			<AgentTraceTimeline
				showText
				steps={[
					{ ...thinking, id: "thinking:before", text: "先思考" },
					{
						id: "progress:0",
						kind: "progress",
						status: "completed",
						title: "正在组织回复",
						text: "第一段正文",
					},
					{
						id: "tool:t1",
						kind: "tool",
						status: "completed",
						title: "查询资料",
						toolName: "search",
						toolCallId: "t1",
					},
					{
						id: "answer:1",
						kind: "answer",
						status: "completed",
						title: "回复",
						text: "第二段正文",
					},
				]}
			/>,
		);

		// Settled work folds under the header; open it to see the ordered flow.
		fireEvent.click(screen.getByRole("button", { name: "展开工作过程（2 个步骤）" }));
		const flow = document.querySelector(".inno-trace-flow");
		expect(flow).not.toBeNull();
		expect(Array.from(flow!.children).map((child) => child.classList.contains("inno-trace-body"))).toEqual([
			false,
			true,
			false,
			true,
		]);
		expect(flow?.querySelectorAll(".inno-trace-body")).toHaveLength(2);
	});

	it("releases a finished prose block's height while the turn waits for a questionnaire", async () => {
		const observers = new Map<Element, (height: number) => void>();
		vi.stubGlobal("ResizeObserver", class {
			private target?: Element;

			constructor(private readonly notify: (entries: { contentRect: { height: number } }[]) => void) {}

			observe(target: Element) {
				this.target = target;
				observers.set(target, (height) => this.notify([{ contentRect: { height } }]));
			}

			disconnect() {
				if (this.target) observers.delete(this.target);
			}
		});

		const steps = applyChatTraceEvent([], { type: "text_delta", contentIndex: 0, delta: "正文先于问卷。" });
		const view = render(<AgentTraceTimeline steps={steps} showText isSending />);
		const body = view.container.querySelector<HTMLElement>(".inno-trace-body")!;
		const resizeBody = observers.get(body)!;
		resizeBody(138);
		await waitFor(() => expect(body.style.minHeight).toBe("138px"));
		resizeBody(91);
		expect(body.style.minHeight).toBe("138px");

		// A queued measurement must also be discarded when the text block ends.
		resizeBody(150);
		const finished = applyChatTraceEvent(steps, { type: "text_end", contentIndex: 0 });
		const question = applyChatTraceEvent(finished, {
			type: "question", questionId: "q", params: { questions: [] },
		});
		view.rerender(<AgentTraceTimeline steps={question} showText isSending pendingQuestion={{ questionId: "q", card: <div>问卷</div> }} />);
		expect(screen.getByText("问卷")).toBeTruthy();
		expect(view.container.querySelector(".inno-trace-body")).toBe(body);
		expect(body.style.minHeight).toBe("");
		expect(observers.has(body)).toBe(false);

		const resumed = applyChatTraceEvent(question, { type: "question_resolved", questionId: "q", cancelled: true });
		view.rerender(<AgentTraceTimeline steps={resumed} showText isSending />);
		await act(async () => { await new Promise(requestAnimationFrame); });
		expect(body.style.minHeight).toBe("");
	});

	it("keeps skill and tool details in independent rows", () => {
		const onOpenSkill = vi.fn();
		render(
			<AgentTraceTimeline
				steps={[
					{
						id: "tool:t1",
						kind: "tool",
						status: "error",
						title: "读取 notes.md",
						toolName: "read_file",
						toolCallId: "t1",
						args: { path: "notes.md" },
						result: "not found",
						isError: true,
					},
					{
						id: "skill:docs",
						kind: "skill",
						status: "completed",
						title: "已载入技能 · docs",
						skillName: "docs",
						skillState: "expanded",
					},
				]}
				onOpenSkill={onOpenSkill}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: "展开工作过程（2 个步骤）" }));
		expect(document.querySelectorAll(".inno-trace-run")).toHaveLength(0);
		fireEvent.click(screen.getByRole("button", { name: /展开.*docs/ }));
		fireEvent.click(screen.getByRole("button", { name: "打开 Skills 面板" }));
		expect(onOpenSkill).toHaveBeenCalledWith("docs");
	});

	it("folds settled work under a completed header and rolls live consecutive runs above a bottom footer", async () => {
		const steps: ChatTraceStep[] = Array.from({ length: 5 }, (_, index) => ({
			...officeTool,
			id: `tool:${index}`,
			toolCallId: `tool:${index}`,
			toolName: "bash",
			args: { command: `step ${index}` },
		}));
		const answer: ChatTraceStep = {
			id: "answer",
			kind: "answer",
			status: "completed",
			title: "回复",
			text: "最终答案保持可见",
		};
		const view = render(<AgentTraceTimeline showText steps={[...steps, answer]} startedAt="2026-11-18T15:00:00Z" finishedAt="2026-11-18T15:05:44Z" />);

		const header = screen.getByRole("button", { name: "展开工作过程（5 个步骤）" });
		expect(header.getAttribute("aria-expanded")).toBe("false");
		expect(header.textContent).toBe("已完成5m44s");
		expect(document.querySelectorAll(".inno-trace-row")).toHaveLength(0);
		expect(document.querySelectorAll(".inno-trace-run")).toHaveLength(0);
		expect(document.querySelector(".inno-trace-live-footer")).toBeNull();
		expect(screen.getByText("最终答案保持可见")).toBeTruthy();

		// Opening the header reveals ONE merged line; expanding it reveals all 5 members.
		fireEvent.click(header);
		expect(document.querySelectorAll(".inno-trace-run")).toHaveLength(1);
		expect(document.querySelectorAll(".inno-trace-row")).toHaveLength(0);
		fireEvent.click(screen.getByRole("button", { name: "展开已执行 5 命令" }));
		expect(document.querySelectorAll(".inno-trace-run-members .inno-trace-row")).toHaveLength(5);

		fireEvent.click(screen.getByRole("button", { name: "收起工作过程（5 个步骤）" }));
		await waitFor(() => expect(document.querySelectorAll(".inno-trace-row")).toHaveLength(0));

		// While the turn is live, the top header is hidden, the live footer sits at
		// the bottom, and the trailing consecutive steps roll in a single live run.
		view.unmount();
		const liveSteps = steps.map((step, index) => index === steps.length - 1 ? { ...step, status: "running" as const } : step);
		render(<AgentTraceTimeline isSending steps={liveSteps} startedAt={new Date(Date.now() - 3_000).toISOString()} />);
		expect(document.querySelectorAll(".inno-trace-run[data-run-live='true']")).toHaveLength(1);
		expect(document.querySelector(".inno-trace-work-status")).toBeNull();
		expect(screen.queryByRole("button", { name: /工作过程/ })).toBeNull();
		const liveFooter = document.querySelector(".inno-trace-live-footer");
		expect(liveFooter).not.toBeNull();
		expect(liveFooter?.querySelector(".inno-trace-title-shimmer")?.textContent).toBe("处理中");
		expect(liveFooter?.querySelector(".inno-trace-work-duration")?.textContent).toMatch(/^\d+s$/);
		expect(liveFooter?.firstElementChild?.classList.contains("inno-trace-working-logo")).toBe(true);
	});

	it("closes earlier runs once prose follows while keeping the trailing run rolling live", () => {
		const tool = (id: string, toolName: string, args: Record<string, unknown>): ChatTraceStep => ({
			id, kind: "tool", status: "completed", title: toolName, toolName, toolCallId: id, args,
		});
		const steps: ChatTraceStep[] = [
			tool("a", "bash", { command: "npm test" }),
			tool("b", "read", { path: "docs/2026-11.md" }),
			{ id: "p", kind: "progress", status: "completed", title: "进度", text: "先看一眼结果" },
			tool("c", "bash", { command: "ls" }),
			tool("d", "bash", { command: "pwd" }),
		];
		render(<AgentTraceTimeline isSending showText steps={steps} />);
		expect(screen.getByRole("button", { name: "展开已查阅 1 项, 已执行 1 命令" })).toBeTruthy();
		expect(screen.getByRole("button", { name: "展开执行 2 命令" })).toBeTruthy();
		expect(document.querySelectorAll(".inno-trace-run[data-run-live='false']")).toHaveLength(1);
		expect(document.querySelectorAll(".inno-trace-run[data-run-live='true']")).toHaveLength(1);
	});

	it("defers hidden run members until expansion and keeps them for the full close transition", () => {
		const renderCard = vi.spyOn(subagentCards, "renderSubagentStepCard");
		const tools: ChatTraceStep[] = Array.from({ length: 80 }, (_, index) => ({
			id: `bash:${index}`, kind: "tool", status: "completed", title: "bash", toolName: "bash",
		}));
		const timeline = (text: string) => <AgentTraceTimeline isSending showText steps={[
			...tools, { id: "reply", kind: "answer", status: "running", title: "回复", text },
		]} />;
		const view = render(timeline("A"));
		view.rerender(timeline("AB"));
		expect(renderCard.mock.calls.length).toBe(0);
		const button = screen.getByRole("button", { name: "展开已执行 80 命令" });
		fireEvent.click(button);
		expect(view.container.querySelectorAll(".inno-trace-run-members .inno-trace-row")).toHaveLength(80);
		fireEvent.click(button);
		expect(view.container.querySelectorAll(".inno-trace-run-members .inno-trace-row")).toHaveLength(80);
	});

	it("shows a static summary before the trailing permission card", () => {
		const tool: ChatTraceStep = { ...officeTool, toolName: "bash", status: "running" };
		const view = render(<AgentTraceTimeline isSending steps={[thinking, tool]} />);
		expect(document.querySelector(".inno-trace-run")?.getAttribute("data-run-live")).toBe("true");

		view.rerender(<AgentTraceTimeline isSending steps={[thinking, tool]} trailingCard={<div>需要授权</div>} />);
		expect(document.querySelector(".inno-trace-run")?.getAttribute("data-run-live")).toBe("false");
		const toggle = screen.getByRole("button", { name: "展开执行 1 命令" });
		expect(toggle.textContent).toContain("执行 1 命令");
		expect(toggle.querySelector(".inno-trace-row-title.is-shimmering")).toBeNull();
		expect(screen.getByText("需要授权")).toBeTruthy();
	});

	it("keeps ongoing tense and live shimmer when a running bash precedes an approved permission row and pending steer", () => {
		const stepsAfterApprove = [
			{ type: "thinking_start" as const, contentIndex: 0 },
			{ type: "thinking_delta" as const, contentIndex: 0, delta: "检查技能目录" },
			{ type: "thinking_end" as const, contentIndex: 0 },
			{ type: "tool_start" as const, toolCallId: "bash-1", toolName: "bash", args: { command: "grep -rl foo ~", description: "搜索技能目录" } },
			{ type: "permission_request" as const, requestId: "perm-1", toolName: "bash", command: "grep -rl foo ~" },
			{ type: "permission_resolved" as const, requestId: "perm-1", allowed: true },
			{ type: "turn_steered" as const, steerId: "s-1", prompt: "请你继续" },
		].reduce<ChatTraceStep[]>((acc, ev, idx) => applyChatTraceEvent(acc, ev, `2026-12-29T10:11:${String(10 + idx).padStart(2, "0")}.000Z`), []);

		const view = render(<AgentTraceTimeline isSending showText steps={stepsAfterApprove} />);
		const runToggle = screen.getByRole("button", { name: "展开执行 1 命令" });
		expect(runToggle.textContent).toContain("执行 1 命令");
		expect(runToggle.textContent).not.toContain("已执行");
		expect(runToggle.querySelector(".inno-trace-row-title.is-shimmering")).not.toBeNull();

		// Expanding hands shimmer to the running bash child row instead of duplicating on the group header.
		fireEvent.click(runToggle);
		const expandedToggle = screen.getByRole("button", { name: "收起执行 1 命令" });
		expect(expandedToggle.querySelector(".inno-trace-row-title.is-shimmering")).toBeNull();
		const memberRows = document.querySelectorAll(".inno-trace-run-members .inno-trace-row");
		expect(memberRows[1]?.textContent).toContain("正在执行");
		expect(memberRows[1]?.querySelector(".inno-trace-row-title.is-shimmering")).not.toBeNull();

		// Once bash finishes, the run settles to past tense without shimmer.
		const stepsAfterEnd = applyChatTraceEvent(
			stepsAfterApprove,
			{ type: "tool_end", toolCallId: "bash-1", toolName: "bash", result: "done", isError: false },
			"2026-12-29T10:12:31.000Z",
		);
		view.rerender(<AgentTraceTimeline isSending showText steps={stepsAfterEnd} />);
		const settledToggle = screen.getByRole("button", { name: "收起已执行 1 命令" });
		expect(settledToggle.textContent).toContain("已执行 1 命令");
		expect(settledToggle.querySelector(".inno-trace-row-title.is-shimmering")).toBeNull();
	});

	it("hides the bottom live footer when a pending question or permission card owns feedback", () => {
		const view = render(
			<AgentTraceTimeline
				isSending
				showText
				steps={[{ ...thinking, status: "active", text: "准备提问" }]}
				pendingQuestion={{
					questionId: "q-block",
					card: <div data-testid="blocking-question">请确认</div>,
				}}
			/>,
		);
		expect(document.querySelector(".inno-trace-live-footer")).toBeNull();

		view.rerender(
			<AgentTraceTimeline
				isSending
				showText
				steps={[{ ...thinking, status: "active", text: "等待授权" }]}
				trailingCard={<div data-testid="blocking-permission">权限确认</div>}
			/>,
		);
		expect(document.querySelector(".inno-trace-live-footer")).toBeNull();
	});

	it("preserves user expansion of a live run when new steps stream into the tail", () => {
		const tool = (id: string, command: string): ChatTraceStep => ({
			id, kind: "tool", status: "completed", title: "bash", toolName: "bash", toolCallId: id, args: { command },
		});
		const view = render(
			<AgentTraceTimeline
				isSending
				steps={[tool("t1", "ls"), tool("t2", "pwd")]}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "展开执行 2 命令" }));
		expect(document.querySelectorAll(".inno-trace-run-members .inno-trace-row")).toHaveLength(2);

		view.rerender(
			<AgentTraceTimeline
				isSending
				steps={[tool("t1", "ls"), tool("t2", "pwd"), { ...tool("t3", "git status"), status: "running" }]}
			/>,
		);
		expect(screen.getByRole("button", { name: "收起执行 3 命令" })).toBeTruthy();
		expect(document.querySelectorAll(".inno-trace-run-members .inno-trace-row")).toHaveLength(3);
	});

	it("keeps the bottom live footer visible across prose streaming, text completion, and thinking/tools", () => {
		const startedAt = new Date(Date.now() - 4_000).toISOString();
		const view = render(
			<AgentTraceTimeline
				isSending
				showText
				steps={[
					{ ...thinking, status: "completed", text: "想好了" },
					{ id: "answer:live", kind: "answer", status: "active", title: "回复", text: "正在逐字输出正文…" },
				]}
				startedAt={startedAt}
			/>,
		);
		expect(document.querySelector(".inno-trace-live-footer")).not.toBeNull();

		view.rerender(
			<AgentTraceTimeline
				isSending
				showText
				steps={[
					{ ...thinking, status: "completed", text: "想好了" },
					{ id: "answer:done", kind: "answer", status: "completed", title: "回复", text: "先校验一下语法。" },
				]}
				startedAt={startedAt}
			/>,
		);
		expect(document.querySelector(".inno-trace-live-footer")).not.toBeNull();

		view.rerender(
			<AgentTraceTimeline
				isSending
				showText
				steps={[
					{ ...thinking, status: "completed", text: "想好了" },
					{ id: "progress:1", kind: "progress", status: "completed", title: "回复", text: "先给你做一版样板。" },
					{ id: "thinking:next", kind: "thinking", status: "active", title: "思考", text: "继续思考下一步" },
				]}
				startedAt={new Date(Date.now() - 5_000).toISOString()}
			/>,
		);
		expect(document.querySelector(".inno-trace-live-footer")).not.toBeNull();
	});

	it("opens settled thinking at the top without jumping to the bottom, while auto-following live thinking", () => {
		vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(600);
		vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(200);
		const view = render(<AgentTraceTimeline steps={[{ ...thinking, status: "completed", text: "第一段\n".repeat(40) }]} />);
		fireEvent.click(screen.getByRole("button", { name: "展开工作过程（1 个步骤）" }));
		fireEvent.click(screen.getByRole("button", { name: /展开思考/ }));
		const settledScroll = document.querySelector<HTMLDivElement>(".inno-trace-thinking-scroll");
		expect(settledScroll).not.toBeNull();
		expect(settledScroll?.scrollTop).toBe(0);

		view.unmount();
		render(<AgentTraceTimeline isSending steps={[{ ...thinking, status: "active", text: "实时思考\n".repeat(40) }]} />);
		fireEvent.click(screen.getByRole("button", { name: /展开正在思考/ }));
		const liveScroll = document.querySelector<HTMLDivElement>(".inno-trace-thinking-scroll");
		expect(liveScroll).not.toBeNull();
		expect(liveScroll?.scrollTop).toBe(600);
	});

	it("keeps internal bookkeeping and child-task timing out of the surface", () => {
		render(
			<AgentTraceTimeline
				steps={[
					{
						id: "system:turn",
						kind: "system",
						status: "completed",
						title: "开始本轮任务",
						eventType: "turn_start",
						durationMs: 2_000,
					},
					{
						id: "skill:loaded",
						kind: "skill",
						status: "completed",
						title: "已预载 1 个技能",
						durationMs: 2_000,
					},
					{
						id: "tool:t2",
						kind: "tool",
						status: "completed",
						title: "读取 notes.md",
						toolName: "read_file",
						toolCallId: "t2",
						durationMs: 3_000,
					},
				]}
			/>,
		);

		const content = document.body.textContent ?? "";
		expect(content).not.toContain("开始本轮任务");
		expect(content).not.toContain("2 秒");
		expect(content).not.toContain("3 秒");
	});

	it("holds a breathing pause then simultaneously collapses process rows and reveals the settled header on live completion", () => {
		vi.useFakeTimers();
		try {
			const liveSteps: ChatTraceStep[] = [
				{ ...thinking, status: "completed" },
				{ ...officeTool, status: "completed" },
				{ id: "answer:live", kind: "answer", status: "active", title: "回复", text: "最终回复正文" },
			];
			const settledSteps: ChatTraceStep[] = [
				{ ...thinking, status: "completed" },
				{ ...officeTool, status: "completed" },
				{ id: "answer:live", kind: "answer", status: "completed", title: "回复", text: "最终回复正文" },
			];
			const startedAt = "2026-04-06T00:00:00.000Z";
			const finishedAt = "2026-04-06T00:00:08.000Z";

			const view = render(
				<AgentTraceTimeline
					isSending
					showText
					steps={liveSteps}
					startedAt={startedAt}
				/>,
			);
			expect(document.querySelector(".inno-trace-settled-header")).toBeNull();

			// Transition live -> settled: T = 0ms stays in breathing pause.
			view.rerender(
				<AgentTraceTimeline
					isSending={false}
					showText
					steps={settledSteps}
					startedAt={startedAt}
					finishedAt={finishedAt}
				/>,
			);
			const processCollapsible = document.querySelector<HTMLElement>(".inno-trace-flow > .inno-ui-collapsible");
			expect(processCollapsible?.parentElement?.hasAttribute("data-reserve-header")).toBe(true);
			const settledHeader = document.querySelector(".inno-trace-settled-header")?.closest(".inno-ui-collapsible");
			expect(processCollapsible?.getAttribute("data-state")).toBe("open");
			expect(settledHeader?.getAttribute("data-state")).toBe("closed");
			expect(settledHeader?.hasAttribute("inert")).toBe(true);
			expect(screen.queryByRole("button", { name: /展开工作过程/ })).toBeNull();

			// After breathing pause (240ms): process rows collapse and settled "已完成" header appears together.
			act(() => {
				vi.advanceTimersByTime(240);
			});
			expect(processCollapsible?.getAttribute("data-state")).toBe("closed");
			expect(settledHeader?.getAttribute("data-state")).toBe("open");
			expect(settledHeader?.hasAttribute("inert")).toBe(false);
			expect(screen.getByRole("button", { name: /展开工作过程/ })).toBeTruthy();
			expect(screen.getByText("已完成")).toBeTruthy();
			fireEvent.click(screen.getByRole("button", { name: /展开工作过程/ }));
			expect(document.querySelector(".inno-trace-flow")?.hasAttribute("data-reserve-header")).toBe(false);
		} finally {
			vi.useRealTimers();
		}
	});

	it("renders persisted settled timelines immediately without breathing delay", () => {
		render(
			<AgentTraceTimeline
				showText
				steps={[
					{ ...thinking, status: "completed" },
					{ ...officeTool, status: "completed" },
					{ id: "answer:done", kind: "answer", status: "completed", title: "回复", text: "历史回复" },
				]}
				startedAt="2026-04-06T00:00:00.000Z"
				finishedAt="2026-04-06T00:00:05.000Z"
			/>,
		);
		expect(document.querySelector(".inno-trace-settled-header")).not.toBeNull();
		expect(screen.getByText("已完成")).toBeTruthy();
		expect(screen.getByRole("button", { name: /展开工作过程/ }).getAttribute("aria-expanded")).toBe("false");
		expect(document.querySelector(".inno-trace-run")).toBeNull();
	});

	it("renders clickable settled header with divider and collapses by default for single-step timelines", () => {
		render(
			<AgentTraceTimeline
				showText
				steps={[
					{ id: "skill:loaded", kind: "skill", status: "completed", title: "已预载 7 个技能" },
					{ id: "answer:hi", kind: "answer", status: "completed", title: "回复", text: "你好～ 我在。" },
				]}
				startedAt="2026-04-06T00:00:00.000Z"
				finishedAt="2026-04-06T00:00:01.000Z"
			/>,
		);
		expect(document.querySelector(".inno-trace-settled-header")).not.toBeNull();
		const toggle = screen.getByRole("button", { name: "展开工作过程（1 个步骤）" });
		expect(toggle.getAttribute("aria-expanded")).toBe("false");
		expect(screen.queryByText("已预载 7 个技能")).toBeNull();
		expect(screen.getByText("你好～ 我在。")).toBeTruthy();

		fireEvent.click(toggle);
		expect(screen.getByRole("button", { name: "收起工作过程（1 个步骤）" }).getAttribute("aria-expanded")).toBe("true");
		expect(screen.getByText("已预载 7 个技能")).toBeTruthy();
	});

	it("keeps settled timeline expanded without auto-collapsing when taskProcessDisplay is expanded, while still allowing manual collapse", () => {
		render(
			<AgentTraceTimeline
				showText
				taskProcessDisplay="expanded"
				steps={[
					{ ...thinking, status: "completed", text: "详细思考正文" },
					{ ...officeTool, status: "completed" },
					{ id: "answer:done", kind: "answer", status: "completed", title: "回复", text: "最终答复" },
				]}
				startedAt="2026-04-06T00:00:00.000Z"
				finishedAt="2026-04-06T00:00:05.000Z"
			/>,
		);
		const toggle = screen.getByRole("button", { name: /收起工作过程/ });
		expect(toggle.getAttribute("aria-expanded")).toBe("true");
		// Process rows are visible, while individual step details stay collapsed on demand.
		expect(screen.queryByText("详细思考正文")).toBeNull();
		expect(document.querySelector(".inno-trace-run")).not.toBeNull();

		// User can still manually collapse the settled timeline.
		fireEvent.click(toggle);
		expect(screen.getByRole("button", { name: /展开工作过程/ }).getAttribute("aria-expanded")).toBe("false");
	});

	it("keeps live and settled process steps collapsed until clicked when taskProcessDisplay is collapsed, while still showing errors and interactive cards", () => {
		const { rerender } = render(
			<AgentTraceTimeline
				showText
				isSending
				taskProcessDisplay="collapsed"
				steps={[
					{ ...thinking, status: "active", text: "实时思考内容" },
					{ id: "tool:fail", kind: "tool", status: "error", isError: true, title: "执行失败", toolName: "bash", text: "exit 1" },
				]}
				trailingCard={<div data-testid="permission-card">需要确认权限</div>}
				startedAt="2026-04-06T00:00:00.000Z"
			/>,
		);
		const liveToggle = screen.getByRole("button", { name: "展开工作过程（1 个步骤）" });
		expect(liveToggle.getAttribute("aria-expanded")).toBe("false");
		// Thinking process is hidden by default while errors and permission cards remain directly visible.
		expect(screen.queryByText("实时思考内容")).toBeNull();
		expect(screen.queryByText("正在思考")).toBeNull();
		expect(screen.getByText("执行失败")).toBeTruthy();
		expect(screen.getByTestId("permission-card")).toBeTruthy();

		// Clicking the timeline header expands the hidden process steps during live execution.
		fireEvent.click(liveToggle);
		expect(screen.getByRole("button", { name: "收起工作过程（1 个步骤）" }).getAttribute("aria-expanded")).toBe("true");
		expect(screen.getAllByText("正在思考").length).toBeGreaterThan(0);

		// Once settled after manual expansion, keep the user's expanded choice intact.
		rerender(
			<AgentTraceTimeline
				showText
				isSending={false}
				taskProcessDisplay="collapsed"
				steps={[
					{ ...thinking, status: "completed", text: "实时思考内容" },
					{ id: "answer:done", kind: "answer", status: "completed", title: "回复", text: "最终答复" },
				]}
				startedAt="2026-04-06T00:00:00.000Z"
				finishedAt="2026-04-06T00:00:05.000Z"
			/>,
		);
		expect(screen.getByRole("button", { name: "收起工作过程（1 个步骤）" }).getAttribute("aria-expanded")).toBe("true");
		expect(screen.getByText("最终答复")).toBeTruthy();
	});

	it("stays collapsed after settling when taskProcessDisplay is collapsed and user never expanded it", () => {
		const { rerender } = render(
			<AgentTraceTimeline
				showText
				isSending
				taskProcessDisplay="collapsed"
				steps={[{ ...thinking, status: "active", text: "实时思考内容" }]}
				startedAt="2026-04-06T00:00:00.000Z"
			/>,
		);
		expect(screen.getByRole("button", { name: "展开工作过程（1 个步骤）" }).getAttribute("aria-expanded")).toBe("false");

		rerender(
			<AgentTraceTimeline
				showText
				isSending={false}
				taskProcessDisplay="collapsed"
				steps={[
					{ ...thinking, status: "completed", text: "实时思考内容" },
					{ id: "answer:done", kind: "answer", status: "completed", title: "回复", text: "最终答复" },
				]}
				startedAt="2026-04-06T00:00:00.000Z"
				finishedAt="2026-04-06T00:00:05.000Z"
			/>,
		);
		const settledToggle = screen.getByRole("button", { name: "展开工作过程（1 个步骤）" });
		expect(settledToggle.getAttribute("aria-expanded")).toBe("false");
		expect(screen.getByText("最终答复")).toBeTruthy();
	});

	it("keeps multiple steer bubbles spaced for hover actions and tagged with matching FLIP ids across collapse/expand", () => {
		const { container } = render(
			<AgentTraceTimeline
				showText
				renderSettledSteers
				steps={[
					{ id: "skill:0", kind: "skill", status: "completed", title: "已预载 55 个技能" },
					{ id: "steer:1", kind: "steer", status: "completed", title: "请你继续", text: "请你继续", startedAt: Date.now() },
					{ id: "tool:2", kind: "tool", status: "completed", title: "创建文档", toolName: "write" },
					{ id: "steer:3", kind: "steer", status: "completed", title: "你好", text: "你好", startedAt: Date.now() },
					{ id: "ans:4", kind: "answer", status: "completed", title: "回复", text: "已完成文档。" },
				]}
			/>,
		);

		const collapsedSlot = container.querySelector<HTMLElement>('[data-steer-slot="collapsed-top"]');
		expect(collapsedSlot).not.toBeNull();
		expect(collapsedSlot!.className).toContain("gap-7");
		expect(container.querySelectorAll('[data-flip-id^="steer:"]')).toHaveLength(2);
		expect(container.querySelector('[data-flip-id="settled-header"]')).not.toBeNull();

		fireEvent.click(screen.getByRole("button", { name: /^展开工作过程/ }));
		expect(container.querySelector('[data-steer-slot="collapsed-top"]')).toBeNull();
		expect(container.querySelectorAll('[data-flip-id^="steer:"]')).toHaveLength(2);
		expect(container.querySelector('[data-flip-stage="stage:0"]')).not.toBeNull();
		expect(container.querySelector('[data-flip-id^="body:"]')).toBeNull();
		expect(container.textContent).toContain("已完成文档。");
	});

	it("splits interleaved prose + steer timelines into per-segment stages without moving prose into stages", () => {
		const { container } = render(
			<AgentTraceTimeline
				showText
				renderSettledSteers
				steps={[
					{ id: "tool:0", kind: "tool", status: "completed", title: "第一步", toolName: "read" },
					{ id: "prog:1", kind: "progress", status: "completed", title: "中间回复", text: "先给你一份初稿。" },
					{ id: "steer:2", kind: "steer", status: "completed", title: "请你继续", text: "请你继续", startedAt: Date.now() },
					{ id: "tool:3", kind: "tool", status: "completed", title: "第二步", toolName: "write" },
					{ id: "ans:4", kind: "answer", status: "completed", title: "回复", text: "最终版本已完成。" },
				]}
			/>,
		);

		// Collapsed: two stage wrappers exist (stage:0 at top, empty 0px stage:1 between bodies)
		// while both prose bodies remain mounted directly in the flow.
		const stagesCollapsed = container.querySelectorAll('[data-flip-stage]');
		expect(stagesCollapsed).toHaveLength(2);
		expect(container.querySelector('[data-flip-stage="stage:1"]')?.children).toHaveLength(0);
		expect(container.textContent).toContain("先给你一份初稿。");
		expect(container.textContent).toContain("最终版本已完成。");
		const firstBodyBefore = container.querySelector(".inno-trace-body");

		fireEvent.click(screen.getByRole("button", { name: /^展开工作过程/ }));
		expect(container.querySelector('[data-flip-stage="stage:1"]')?.textContent).toContain("请你继续");
		expect(container.querySelector('[data-flip-stage="stage:1"]')?.textContent).toContain("已写入");
		// Prose DOM node is preserved in place (zero unmount/remount on toggle).
		expect(container.querySelector(".inno-trace-body")).toBe(firstBodyBefore);
	});

	it("preserves fractional stage heights and accounts for opening collapsibles in WAAPI height keyframes", () => {
		const animateCalls: Array<{ el: HTMLElement; keyframes: Keyframe[] }> = [];
		const originalAnimate = HTMLElement.prototype.animate;
		HTMLElement.prototype.animate = function mockAnimate(keyframes) {
			animateCalls.push({ el: this, keyframes: Array.isArray(keyframes) ? keyframes : [] });
			return { cancel: () => undefined } as unknown as Animation;
		};
		try {
			const { container } = render(
				<AgentTraceTimeline
					showText
					renderSettledSteers
					steps={[
						{ id: "tool:0", kind: "tool", status: "completed", title: "第一步", toolName: "read" },
						{ id: "steer:1", kind: "steer", status: "completed", title: "你好", text: "你好", startedAt: Date.now() },
						{ id: "ans:2", kind: "answer", status: "completed", title: "回复", text: "已完成。" },
					]}
				/>,
			);
			const stage0 = container.querySelector<HTMLElement>('[data-flip-stage="stage:0"]')!;
			const headerInner = stage0.querySelector<HTMLElement>(".inno-trace-collapsible-inner")!;
			const measureSettled = vi.spyOn(headerInner, "scrollHeight", "get");
			const rectSpy = vi.spyOn(stage0, "getBoundingClientRect");
			rectSpy
				.mockReturnValueOnce({
					top: 0, bottom: 68.25, left: 0, right: 400, width: 400, height: 68.25, x: 0, y: 0, toJSON: () => ({}),
				})
				.mockReturnValue({
					top: 0, bottom: 113.094, left: 0, right: 400, width: 400, height: 113.094, x: 0, y: 0, toJSON: () => ({}),
				});

			fireEvent.click(screen.getByRole("button", { name: /^展开工作过程/ }));
			const heightAnim = animateCalls.find((call) => call.el === stage0 && "height" in (call.keyframes[0] ?? {}));
			expect(heightAnim?.keyframes).toEqual([{ height: "68.25px" }, { height: "113.094px" }]);
			expect(measureSettled).not.toHaveBeenCalled();
			measureSettled.mockRestore();

			// Simulate an opening pre-mounted collapsible inside stage:0 whose
			// rendered height is still 0fr during useLayoutEffect while its inner
			// flow-root height is 36px.
			const headerCollapsible = stage0.querySelector<HTMLElement>('.inno-ui-collapsible[data-state="open"]')!;
			headerCollapsible.removeAttribute("data-settled");
			vi.spyOn(headerCollapsible, "getBoundingClientRect").mockReturnValue({
				top: 0, bottom: 0, left: 0, right: 400, width: 400, height: 0, x: 0, y: 0, toJSON: () => ({}),
			});
			Object.defineProperty(headerInner, "scrollHeight", { configurable: true, value: 36 });

			animateCalls.length = 0;
			rectSpy
				.mockReturnValueOnce({
					top: 0, bottom: 113.094, left: 0, right: 400, width: 400, height: 113.094, x: 0, y: 0, toJSON: () => ({}),
				})
				.mockReturnValue({
					top: 0, bottom: 32.5, left: 0, right: 400, width: 400, height: 32.5, x: 0, y: 0, toJSON: () => ({}),
				});
			fireEvent.click(screen.getByRole("button", { name: /^收起工作过程/ }));
			const collapseHeightAnim = animateCalls.find((call) => call.el === stage0 && "height" in (call.keyframes[0] ?? {}));
			expect(collapseHeightAnim?.keyframes).toEqual([{ height: "113.094px" }, { height: "68.5px" }]);
		} finally {
			HTMLElement.prototype.animate = originalAnimate;
		}
	});

	it.each([false, true])("keeps later steer bubbles mounted when withdrawing the first one (process=%s)", (withProcess) => {
		const first: ChatTraceStep = { id: "a", kind: "steer", status: "waiting", steerId: "1", title: "第一条" };
		const second: ChatTraceStep = { id: "b", kind: "steer", status: "waiting", steerId: "2", title: "第二条" };
		const prefix = withProcess ? [thinking] : [];
		const view = render(<AgentTraceTimeline showText isSending steps={[...prefix, first, second]} />);
		const bubble = view.container.querySelector('[data-flip-id="steer:1"]');
		expect(bubble).toBeTruthy();
		view.rerender(<AgentTraceTimeline showText isSending steps={[...prefix, second]} />);
		expect(view.container.querySelector('[data-flip-id="steer:0"]')).toBe(bubble);
		expect(screen.getAllByText("待当前步骤结束生效")).toHaveLength(1);
	});

	it("renders pending steer cancel buttons and moves the pending status label to the latest pending bubble only", () => {
		const onCancel = vi.fn().mockResolvedValue(true);
		const { container, rerender } = render(
			<AgentTraceTimeline
				showText
				isSending
				onCancelPendingSteer={onCancel}
				steps={[
					{ id: "steer:0", steerId: "s-1", kind: "steer", status: "waiting", title: "第一条待生效", text: "第一条待生效", startedAt: Date.now() },
					{ id: "steer:1", steerId: "s-2", kind: "steer", status: "waiting", title: "第二条待生效", text: "第二条待生效", startedAt: Date.now() },
				]}
			/>,
		);

		// Consecutive pending steers show the pending label only once under the last bubble.
		expect(screen.getAllByText("待当前步骤结束生效")).toHaveLength(1);
		const cancelButtons = screen.getAllByLabelText("撤回未生效插话");
		expect(cancelButtons).toHaveLength(2);
		expect(container.querySelectorAll('[data-steer-status="waiting"]')).toHaveLength(2);

		fireEvent.click(cancelButtons[0]!);
		expect(onCancel).toHaveBeenCalledWith("s-1");

		// Once settled, pending bars collapse and settled hover actions take over.
		rerender(
			<AgentTraceTimeline
				showText
				isSending
				onCancelPendingSteer={onCancel}
				steps={[
					{ id: "steer:0", steerId: "s-1", kind: "steer", status: "completed", title: "第一条待生效", text: "第一条待生效", startedAt: Date.now() },
					{ id: "steer:1", steerId: "s-2", kind: "steer", status: "completed", title: "第二条待生效", text: "第二条待生效", startedAt: Date.now() },
				]}
			/>,
		);
		expect(container.querySelectorAll(".inno-steer-message-actions")).toHaveLength(2);
	});

	it("omits pending steer withdraw buttons when onCancelPendingSteer is not provided and shows a notice when withdrawal returns false", async () => {
		const steps: ChatTraceStep[] = [
			{ id: "steer:0", steerId: "s-1", kind: "steer", status: "waiting", title: "待撤回", text: "待撤回", startedAt: Date.now() },
		];
		const onCancel = vi.fn().mockResolvedValue(false);
		const { rerender } = render(
			<>
				<NoticeHost />
				<AgentTraceTimeline showText isSending steps={steps} />
			</>,
		);

		expect(screen.queryByLabelText("撤回未生效插话")).toBeNull();

		rerender(
			<>
				<NoticeHost />
				<AgentTraceTimeline showText isSending steps={steps} onCancelPendingSteer={onCancel} />
			</>,
		);
		const cancelBtn = screen.getByLabelText("撤回未生效插话");
		fireEvent.click(cancelBtn);
		expect(onCancel).toHaveBeenCalledWith("s-1");
		await waitFor(() => expect(screen.getByText("该指令已进入当前步骤，无法撤回")).toBeTruthy());
	});

	it("skips answered question receipt icon animation on settled or resumed conversations and enables it on live turns", () => {
		const toolCallId = "call-q-receipt";
		const questionStep: ChatTraceStep = {
			id: "tool:q-receipt",
			kind: "tool",
			status: "completed",
			title: "ask_user_question",
			toolName: "ask_user_question",
			toolCallId,
		};
		const answeredQuestionnaires = [{
			tool: { toolCallId, toolName: "ask_user_question", args: {}, isError: false },
			questionnaire: {
				questions: [
					{
						header: "第一题",
						question: "选哪个？",
						options: [{ label: "选项 A", description: "" }, { label: "选项 B", description: "" }],
					},
					{
						header: "第二题",
						question: "再选哪个？",
						options: [{ label: "选项 C", description: "" }, { label: "选项 D", description: "" }],
					},
				],
				result: {
					cancelled: false,
					answers: [
						{ questionIndex: 0, question: "选哪个？", kind: "option" as const, answer: "选项 A" },
						{ questionIndex: 1, question: "再选哪个？", kind: "option" as const, answer: "选项 C" },
					],
				},
			},
		}];
		const getMeterStyle = (container: HTMLElement) =>
			container.querySelector(".inno-trace-questionnaire svg")?.parentElement?.getAttribute("style");

		const settled = render(
			<AgentTraceTimeline
				showText
				steps={[questionStep]}
				answeredQuestionnaires={answeredQuestionnaires}
				terminalState={{ status: "aborted", reason: "Stopped by user" }}
			/>,
		);
		expect(getMeterStyle(settled.container)).toBeNull();
		// Summary text keeps its original fade-in when switching to a settled conversation.
		expect(
			settled.container.querySelector(".inno-trace-questionnaire button > span")?.getAttribute("style"),
		).toContain("opacity: 0");
		settled.unmount();

		const resumed = render(
			<AgentTraceTimeline
				showText
				isSending
				animateStreamingText={false}
				steps={[questionStep]}
				answeredQuestionnaires={answeredQuestionnaires}
			/>,
		);
		expect(getMeterStyle(resumed.container)).toBeNull();
		resumed.unmount();

		const live = render(
			<AgentTraceTimeline
				showText
				isSending
				animateStreamingText
				steps={[questionStep]}
				answeredQuestionnaires={answeredQuestionnaires}
			/>,
		);
		expect(getMeterStyle(live.container)).toContain("opacity: 0");
	});

	it.each(["light", "dark"])("shows natural count summaries on settled/expanded runs, pill skill button, localized rows with file badges, and standalone skill invocations in %s theme", (theme) => {
		const before = document.documentElement.dataset.theme;
		document.documentElement.dataset.theme = theme;
		const onOpenSkill = vi.fn();
		try {
			const events = [
				{ type: "tool_call_start" as const, toolCallId: "sk-1", toolName: "read" },
				{ type: "tool_call_end" as const, toolCallId: "sk-1", toolName: "read", args: { path: "/runtime/skills/docx/SKILL.md" } },
				{ type: "skill_invoked" as const, skillName: "docx", source: "global", path: "/runtime/skills/docx/SKILL.md", description: "Word docs", toolCallId: "sk-1" },
				{ type: "tool_start" as const, toolCallId: "sk-1", toolName: "read", args: { path: "/runtime/skills/docx/SKILL.md" } },
				{ type: "tool_end" as const, toolCallId: "sk-1", toolName: "read", result: "# docx", isError: false },
				{ type: "tool_start" as const, toolCallId: "ask-1", toolName: "ask_user_question", args: { questions: [{ header: "选择文档", question: "选哪个文档？", options: [] }] } },
				{ type: "tool_end" as const, toolCallId: "ask-1", toolName: "ask_user_question", result: "simple.docx", isError: false },
				{ type: "tool_start" as const, toolCallId: "b-1", toolName: "bash", args: { command: "git status", description: "Show working tree status, diff summary and untracked files" } },
				{ type: "tool_end" as const, toolCallId: "b-1", toolName: "bash", result: "ok", isError: false },
				{ type: "thinking_start" as const, contentIndex: 0 },
				{ type: "thinking_delta" as const, contentIndex: 0, delta: "Checking files" },
				{ type: "thinking_end" as const, contentIndex: 0 },
				{ type: "tool_start" as const, toolCallId: "b-2", toolName: "bash", args: { command: "git log -n 5", description: "Show branch commits" } },
				{ type: "tool_end" as const, toolCallId: "b-2", toolName: "bash", result: "ok", isError: false },
				{ type: "tool_start" as const, toolCallId: "r-1", toolName: "read", args: { path: "/runtime/skills/docx/references/create.md" } },
				{ type: "tool_end" as const, toolCallId: "r-1", toolName: "read", result: "# create", isError: false },
				{ type: "tool_start" as const, toolCallId: "r-2", toolName: "read", args: { path: "/runtime/skills/docx/references/design-system.md" } },
				{ type: "tool_end" as const, toolCallId: "r-2", toolName: "read", result: "# design", isError: false },
				{ type: "tool_start" as const, toolCallId: "r-3", toolName: "read", args: { path: "/runtime/skills/docx/references/common-rules.md" } },
				{ type: "tool_end" as const, toolCallId: "r-3", toolName: "read", result: "# rules", isError: false },
			];
			const steps = events.reduce<ChatTraceStep[]>(
				(acc, ev, idx) => applyChatTraceEvent(acc, ev, `2026-12-29T00:00:${String(idx * 2).padStart(2, "0")}.000Z`),
				[],
			);

			render(<AgentTraceTimeline steps={steps} onOpenSkill={onOpenSkill} />);
			fireEvent.click(screen.getByRole("button", { name: /^展开工作过程/ }));

			// Skill invocation stays standalone outside the collapsed run group.
			const skillBtn = screen.getByRole("button", { name: /展开已调用技能 Word 文档/ });
			expect(skillBtn.closest(".inno-trace-run")).toBeNull();
			expect(screen.queryByRole("button", { name: /SKILL\.md/ })).toBeNull();

			// Completed ask_user_question row uses localized Chinese copy instead of raw tool name.
			const askBtn = screen.getByRole("button", { name: /展开已向你提问 选择文档/ });
			expect(askBtn.textContent).not.toContain("ask_user_question");

			// Settled run directly shows compact closed count summary once the top timeline is opened.
			const runToggle = screen.getByRole("button", { name: "展开已查阅 3 项, 已执行 2 命令" });
			expect(runToggle.textContent).toContain("已查阅 3 项, 已执行 2 命令");

			// Expanding keeps the same closed count summary and renders localized rows with file badges.
			fireEvent.click(runToggle);
			const expandedToggle = screen.getByRole("button", { name: "收起已查阅 3 项, 已执行 2 命令" });
			expect(expandedToggle.textContent).toContain("已查阅 3 项, 已执行 2 命令");

			const memberRows = Array.from(document.querySelectorAll(".inno-trace-run-members .inno-trace-row"));
			expect(memberRows).toHaveLength(6);
			expect(memberRows[0]?.textContent).toContain("已执行");
			expect(memberRows[0]?.textContent).toContain("Show working tree status, diff summary and untracked files");
			expect(memberRows[1]?.textContent).toContain("思考");
			expect(memberRows[1]?.getAttribute("data-trace-kind")).toBe("thinking");
			expect(memberRows[1]?.querySelector('[data-trace-leading-icon="true"]')).not.toBeNull();
			expect(memberRows[3]?.textContent).toContain("已读取");
			expect(memberRows[3]?.textContent).toContain("create.md");
			expect(memberRows[3]?.textContent).not.toContain("/runtime/skills/docx/references/");
			expect(memberRows[3]?.querySelector('img[data-file-icon-kind="md"]')).not.toBeNull();

			// Clicking the standalone skill row reveals a pill-shaped "打开 Skills 面板" button.
			fireEvent.click(skillBtn);
			const openSkillBtn = screen.getByRole("button", { name: "打开 Skills 面板" });
			expect(openSkillBtn.className).toContain("rounded-full");
			fireEvent.click(openSkillBtn);
			expect(onOpenSkill).toHaveBeenCalledWith("docx");
		} finally {
			if (before === undefined) delete document.documentElement.dataset.theme;
			else document.documentElement.dataset.theme = before;
		}
	});

	it("keeps the thinking label factual even if the model mentions an OpenUI program", () => {
		const thinking: ChatTraceStep = {
			id: "t-openui",
			kind: "thinking",
			status: "active",
			title: "思考",
			text: "I will use openui-lang to build an interactive slope diagram.",
		};
		const view = render(<AgentTraceTimeline isSending steps={[thinking]} />);
		expect(view.container.querySelector(".inno-trace-row-verb")?.textContent).toContain("正在思考");
		expect(view.container.textContent).not.toContain("构思交互界面");
	});

	it("renders localized labels for openui_guide and validate_openui tool steps", () => {
		const liveSteps: ChatTraceStep[] = [
			{ id: "g-1", kind: "tool", toolName: "openui_guide", status: "running", title: "openui_guide" },
			{ id: "v-1", kind: "tool", toolName: "validate_openui", status: "running", title: "validate_openui" },
		];
		render(<AgentTraceTimeline isSending steps={liveSteps} />);
		expect(document.body.textContent).toContain("正在查阅交互界面规范");
		expect(document.body.textContent).toContain("正在校验交互界面");

		cleanup();
		render(
			<AgentTraceTimeline
				steps={[
					{ ...liveSteps[0], status: "completed" },
					{ ...liveSteps[1], status: "completed" },
				]}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "展开工作过程（2 个步骤）" }));
		expect(document.body.textContent).toContain("查阅交互界面规范");
		expect(document.body.textContent).toContain("校验交互界面");
	});
});
