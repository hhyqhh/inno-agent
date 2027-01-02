// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { renderWithTooltipProvider as render } from "../test-utils.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageBubble } from "./MessageBubble.js";
import type { ChatMessage } from "../../types/chat.js";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, fallback?: string, options?: Record<string, unknown>) =>
			(fallback ?? key).replace(/\{\{(\w+)\}\}/g, (match, name: string) => String(options?.[name] ?? match)),
	}),
}));

afterEach(cleanup);

function renderCommand(content: string, onOpenSkill?: (skillName: string) => void) {
	const message: ChatMessage = {
		role: "user",
		content,
		timestamp: Date.now(),
	};
	render(<MessageBubble message={message} onOpenSkill={onOpenSkill} />);
	return document.querySelector<HTMLElement>(".inno-smart-agent-ref-bubble");
}

describe("sent Agent command bubbles", () => {
	it("renders a user-side skill command bubble immediately after sending", () => {
		const chip = renderCommand("/skill:backwards-design-unit-planner");

		expect(chip?.textContent).toContain("逆向单元设计");
	});

	it("renders persisted expanded skill messages as the same compact bubble", () => {
		const chip = renderCommand('<skill name="backwards-design-unit-planner" location="/tmp/SKILL.md">\nbody\n</skill>\n\n请帮我规划课程');

		expect(chip?.textContent).toContain("逆向单元设计");
		expect(document.querySelector(".inno-smart-agent-ref-args")?.textContent).toBe("请帮我规划课程");
	});

	it("shows the command hint on non-skill bubbles", async () => {
		const chip = renderCommand("/recall");

		expect(chip?.textContent).toContain("回顾对话");
		fireEvent.pointerMove(chip!, { clientX: 1, clientY: 1, pointerType: "mouse" });
		await waitFor(() => expect(screen.getByRole("tooltip").textContent).toContain("查找并回顾以前的对话"));
	});

	it("keeps plain slash text and paths as verbatim text without rendering a command chip", () => {
		for (const sample of ["/2026", "/的的的的", "/tmp/test"]) {
			cleanup();
			const chip = renderCommand(sample);
			expect(chip, sample).toBeNull();
			expect(document.querySelector(".inno-user-message")?.textContent, sample).toBe(sample);
		}
	});

	it("renders /wiki and historical messages with recorded commandRefs as command bubbles", () => {
		const wikiChip = renderCommand("/wiki 量子力学");
		expect(wikiChip?.textContent).toContain("查阅知识库");
		expect(document.querySelector(".inno-smart-agent-ref-args")?.textContent).toBe("量子力学");

		cleanup();
		render(
			<MessageBubble
				message={{
					role: "user",
					content: "/review src/app.ts",
					timestamp: Date.now(),
					attachments: {
						bindings: [],
						loose: [],
						commandRefs: [{ command: "review", word: "/review", wordIndex: 0 }],
					},
				}}
			/>,
		);
		expect(document.querySelector(".inno-smart-agent-ref-bubble")?.textContent).toContain("review");
		expect(document.querySelector(".inno-smart-agent-ref-args")?.textContent).toBe("src/app.ts");
	});

	it("opens the skill detail panel from the assistant timeline row", () => {
		let openedSkill = "";
		render(
			<MessageBubble
				message={{
					role: "assistant",
					content: "",
					timestamp: Date.now(),
					trace: [{
						id: "skill:planner",
						kind: "skill",
						status: "completed",
						title: "已载入技能 · backwards-design-unit-planner",
						skillName: "backwards-design-unit-planner",
						skillState: "expanded",
					}],
				}}
				onOpenSkill={(skillName) => { openedSkill = skillName; }}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: /^展开工作过程/ }));
		fireEvent.click(screen.getByRole("button", { name: /展开.*逆向单元设计/ }));
		fireEvent.click(screen.getByRole("button", { name: "打开 Skills 面板" }));
		expect(openedSkill).toBe("backwards-design-unit-planner");
	});

	it("renders legacy thinking as a timeline row", () => {
		render(
			<MessageBubble
				message={{ role: "assistant", content: "", thinking: "Planning", timestamp: Date.now() }}
			/>,
		);

		fireEvent.click(screen.getByRole("button", { name: /^展开工作过程/ }));
		expect(screen.getByRole("button", { name: /展开思考/ }).textContent).toContain("思考");
		expect(document.querySelector("details")).toBeNull();
	});

	it("can hide actions on an intermediate assistant fragment", () => {
		render(
			<MessageBubble
				message={{ role: "assistant", content: "前一段", timestamp: Date.now() }}
				showActions={false}
			/>,
		);

		expect(document.querySelector(".inno-message-actions")).toBeNull();
	});

	it("renders clickable session reference, MCP, skill, and file bubbles together", () => {
		const onOpenSession = vi.fn();
		const onOpenSkill = vi.fn();
		const onOpenMcp = vi.fn();
		render(
			<MessageBubble
				message={{
					role: "user",
					content: "请结合 参考对话「Python print常见误区练习」 使用 MCP「github」 和这份 pdf 再用 /skill:ppt 总结",
					timestamp: Date.now(),
					attachments: {
						bindings: [{ word: "pdf", wordIndex: 0, files: [{ path: "notes.pdf", kind: "pdf", source: "workspace" }] }],
						loose: [{ path: "extra.md", kind: "file", source: "workspace" }],
						sessionRefs: [{
							sessionId: "sess-python-1.jsonl",
							name: "Python print常见误区练习",
							word: "参考对话「Python print常见误区练习」",
							wordIndex: 0,
						}],
						mcpRefs: [{
							serverName: "github",
							word: "使用 MCP「github」",
							wordIndex: 0,
						}],
					},
				}}
				onOpenSession={onOpenSession}
				onOpenSkill={onOpenSkill}
				onOpenMcp={onOpenMcp}
			/>,
		);

		const sessionBtn = document.querySelector<HTMLButtonElement>(".inno-smart-session-ref-bubble");
		expect(sessionBtn).not.toBeNull();
		expect(sessionBtn?.textContent).toContain("Python print常见误区练习");
		fireEvent.click(sessionBtn!);
		expect(onOpenSession).toHaveBeenCalledWith("sess-python-1.jsonl");

		const mcpBtn = document.querySelector<HTMLButtonElement>(".inno-smart-mcp-ref-bubble");
		expect(mcpBtn).not.toBeNull();
		expect(mcpBtn?.textContent).toContain("github");
		fireEvent.click(mcpBtn!);
		expect(onOpenMcp).toHaveBeenCalledWith("github");

		const fileBubble = document.querySelector<HTMLElement>(".inno-smart-file-ref-bubble");
		expect(fileBubble?.textContent).toContain("pdf");

		const skillBtn = document.querySelector<HTMLButtonElement>(".inno-smart-agent-ref-bubble");
		expect(skillBtn?.textContent).toContain("ppt");
		fireEvent.click(skillBtn!);
		expect(onOpenSkill).toHaveBeenCalledWith("ppt");

		expect(document.querySelector(".inno-smart-ref-chip")?.textContent).toContain("extra.md");
	});

	it("renders inline bubbles inside steered user messages in the assistant trace timeline", () => {
		const onOpenSession = vi.fn();
		render(
			<MessageBubble
				message={{
					role: "assistant",
					content: "已调整方向",
					timestamp: Date.now(),
					trace: [
						{
							id: "steer:0",
							kind: "steer",
							status: "completed",
							title: "请改参考 参考对话「架构评审」",
							text: "请改参考 参考对话「架构评审」",
							attachments: {
								bindings: [],
								loose: [{ path: "spec.md", kind: "file", source: "workspace" }],
								sessionRefs: [{
									sessionId: "sess-arch.jsonl",
									name: "架构评审",
									word: "参考对话「架构评审」",
									wordIndex: 0,
								}],
							},
						},
						{ id: "ans:1", kind: "answer", status: "completed", title: "回复", text: "已调整方向" },
					],
				}}
				renderSettledSteers
				onOpenSession={onOpenSession}
			/>,
		);

		const steerSessionBtn = document.querySelector<HTMLButtonElement>('[data-trace-kind="steer"] .inno-smart-session-ref-bubble');
		expect(steerSessionBtn).not.toBeNull();
		fireEvent.click(steerSessionBtn!);
		expect(onOpenSession).toHaveBeenCalledWith("sess-arch.jsonl");
		expect(document.querySelector('[data-trace-kind="steer"] .inno-smart-ref-chip')?.textContent).toContain("spec.md");
		expect(document.querySelector('[data-trace-kind="steer"] .inno-steer-message-actions button')).not.toBeNull();
	});

	it("forwards taskProcessDisplay and onCancelPendingSteer props to AgentTraceTimeline", () => {
		const onCancelPendingSteer = vi.fn().mockResolvedValue(true);
		render(
			<MessageBubble
				isStreaming
				taskProcessDisplay="expanded"
				onCancelPendingSteer={onCancelPendingSteer}
				message={{
					role: "assistant",
					content: "完成",
					timestamp: Date.now(),
					trace: [
						{ id: "tool:0", kind: "tool", status: "completed", title: "读取", toolName: "read" },
						{ id: "steer:1", steerId: "st-9", kind: "steer", status: "waiting", title: "补充一句", text: "补充一句", startedAt: Date.now() },
						{ id: "ans:2", kind: "answer", status: "completed", title: "回复", text: "完成" },
					],
				}}
			/>,
		);

		fireEvent.click(screen.getByLabelText("撤回未生效插话"));
		expect(onCancelPendingSteer).toHaveBeenCalledWith("st-9");

		cleanup();
		render(
			<MessageBubble
				taskProcessDisplay="expanded"
				message={{
					role: "assistant",
					content: "已结束",
					timestamp: Date.now(),
					trace: [
						{ id: "tool:0", kind: "tool", status: "completed", title: "读取", toolName: "read" },
						{ id: "ans:1", kind: "answer", status: "completed", title: "回复", text: "已结束" },
					],
				}}
			/>,
		);
		expect(screen.getByRole("button", { name: /收起工作过程/ }).getAttribute("aria-expanded")).toBe("true");
	});
});
