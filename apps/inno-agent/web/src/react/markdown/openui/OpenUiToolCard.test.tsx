// @vitest-environment jsdom
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildOpenUiGuide } from "../../../../../src/agent/generative-ui-guide.js";
import { usePluginsStore } from "../../../stores/plugins-store.js";
import { applyChatTraceEvent, traceStepsFromEvents, traceStepsFromLegacy } from "../../../utils/chat-trace.js";
import { AgentTraceTimeline } from "../../chat/AgentTraceTimeline.js";
import type { ChatTraceStep } from "../../../types/chat.js";

const tool = { toolCallId: "ui-1", toolName: "render_openui" };
const draft = 'root = Col([Title("草稿"),Slider($x,0,10,1,"系数"),Text($x)])\n$x = 2';
const code = draft.replace("草稿", "最终版本");
const receipt = { ok: true, code };
const started = applyChatTraceEvent([], { type: "tool_call_start", ...tool });
const finish = (steps: ChatTraceStep[], details: unknown, isError = false) =>
	applyChatTraceEvent(steps, { type: "tool_end", ...tool, result: { details }, isError });

beforeEach(() => {
	usePluginsStore.setState({ hasLoaded: true, plugins: [], error: "" });
	vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});
afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe("render_openui timeline", () => {
	it("keeps the introduction visible and updates the guide's plotted coordinates after a slider change", async () => {
		const guide = buildOpenUiGuide({ htmlView: false, externalMedia: false, forms: false }, "drawing");
		const example = guide.split("## Example\n")[1]!;
		const intro = "拖动学习率观察轨迹。";
		const steps = traceStepsFromLegacy(intro, undefined, [{
			...tool, args: { code: example }, result: { ok: true, code: example }, contentOffset: intro.length,
		}]);
		const view = render(<AgentTraceTimeline steps={steps} showText taskProcessDisplay="collapsed" />);
		const plot = () => view.container.querySelector('svg[viewBox="0 0 300 165"]');
		await waitFor(() => expect(plot()?.querySelectorAll("circle")).toHaveLength(7), { timeout: 5000 });
		expect(view.getByText(intro).compareDocumentPosition(plot()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(plot()?.querySelector("polyline")?.getAttribute("points")?.split(" ")).toHaveLength(41);
		const nextX = () => plot()?.querySelectorAll("circle")[1]?.getAttribute("cx");
		// The SVG can mount with placeholder coordinates before the renderer
		// applies both declared slider defaults. Wait for the computed value.
		await waitFor(() => expect(nextX()).toBe("210"));
		fireEvent.change(view.container.querySelector("input")!, { target: { value: "0.3" } });
		await waitFor(() => expect(nextX()).toBe("198"));
	});

	it("streams escaped arguments until a receipt replaces the draft in place", async () => {
		const args = JSON.stringify({ code: draft });
		const partial = applyChatTraceEvent(started, { type: "tool_call_delta", ...tool, argsDelta: args.slice(0, -2) });
		const view = render(<AgentTraceTimeline steps={partial} showText isSending taskProcessDisplay="collapsed" />);
		await waitFor(() => expect(view.container.querySelector("[inert] .openui-intelligent-title")?.textContent).toBe("草稿"), { timeout: 5000 });
		const frame = view.container.querySelector("[data-inno-openui-card]");
		expect(frame?.querySelector('[role="toolbar"]')).toBeNull();
		const running = applyChatTraceEvent(partial, { type: "tool_start", ...tool, args: { code: draft } });
		view.rerender(<AgentTraceTimeline steps={running} showText isSending />);
		expect(frame?.querySelector("input")?.closest("[inert]")).toBeTruthy();
		const done = finish(running, receipt);
		view.rerender(<AgentTraceTimeline steps={done} showText isSending />);
		await waitFor(() => expect(frame?.textContent).toContain("最终版本"));
		expect(frame?.textContent).not.toContain("草稿");
		fireEvent.change(frame!.querySelector("input")!, { target: { value: "5" } });
		view.rerender(<AgentTraceTimeline steps={done} showText fallbackText="后续说明" />);
		expect(frame?.querySelector("input")?.value).toBe("5");
		expect(view.container.textContent).toContain("后续说明");
		expect(view.container.querySelectorAll("[data-inno-openui-card]")).toHaveLength(1);
	});

	it("renders approved event replay and legacy records, even with no prose", async () => {
		const replay = traceStepsFromEvents([{ occurredAt: "2026-11-01T12:00:00Z", event: { type: "tool_end", ...tool, result: { details: receipt }, isError: false } }]);
		const legacy = traceStepsFromLegacy("", undefined, [{ ...tool, args: { code: draft }, result: receipt }]);
		for (const steps of [replay, legacy]) {
			const view = render(<AgentTraceTimeline steps={steps} showText taskProcessDisplay="collapsed" />);
			await waitFor(() => expect(view.container.querySelector("[data-inno-openui-card]")?.textContent).toContain("最终版本"));
			expect(view.container.querySelector("[data-inno-openui-card]")?.closest("[inert]")).toBeNull();
			cleanup();
		}
	});

	it("keeps legacy cards between their original paragraphs and never parses card strings as Markdown", async () => {
		const before = "卡片前。";
		const text = before + "卡片后。";
		const literal = 'root = Col([Text("```html"), Text("内嵌标记")])';
		const steps = traceStepsFromLegacy(text, undefined, [{
			...tool, args: { code: draft }, contentOffset: before.length, result: { ok: true, code: literal },
		}]);
		const view = render(<AgentTraceTimeline steps={steps} showText fallbackText={text} />);
		await waitFor(() => expect(view.container.textContent).toContain("内嵌标记"));
		const body = view.container.textContent!;
		expect(body.indexOf(before)).toBeGreaterThanOrEqual(0);
		expect(body.indexOf(before)).toBeLessThan(body.indexOf("内嵌标记"));
		expect(body.indexOf("内嵌标记")).toBeLessThan(body.indexOf("卡片后。"));
		expect(view.container.querySelector("iframe")).toBeNull();
	});

	it("keeps two simultaneous tool calls independent and leaves a rejected draft out of history", async () => {
		const first = finish(started, receipt);
		const other = { ...tool, toolCallId: "ui-2" };
		const both = applyChatTraceEvent(first, { type: "tool_call_delta", ...other, argsDelta: JSON.stringify({ code: draft }) });
		const view = render(<AgentTraceTimeline steps={both} showText isSending />);
		await waitFor(() => expect(view.container.querySelectorAll(".openui-intelligent-title")).toHaveLength(2));
		const cards = view.container.querySelectorAll("[data-inno-openui-card]");
		expect(cards[0].querySelector("input")?.closest("[inert]")).toBeNull();
		expect(cards[1].querySelector("input")?.closest("[inert]")).toBeTruthy();
		const rejected = applyChatTraceEvent(both, { type: "tool_end", ...other, result: { details: { ok: false } }, isError: false });
		view.rerender(<AgentTraceTimeline steps={rejected} showText />);
		expect(view.container.querySelectorAll("[data-inno-openui-card]")).toHaveLength(1);
		expect(cards[0].isConnected).toBe(true);
	});

	it("never promotes failed, interrupted or missing receipts, and keeps retries isolated", async () => {
		const running = applyChatTraceEvent(started, { type: "tool_start", ...tool, args: { code: draft } });
		const view = render(<AgentTraceTimeline steps={running} showText />);
		for (const steps of [running, finish(running, { ok: false, code }), finish(running, receipt, true), finish(running, {}), finish(running, { ok: true })]) {
			view.rerender(<AgentTraceTimeline steps={steps} showText />);
			expect(view.container.querySelector("[data-inno-openui-card]")).toBeNull();
		}
		const retry = applyChatTraceEvent(finish(running, { ok: false }), {
			type: "tool_end", ...tool, toolCallId: "ui-2", result: { details: receipt }, isError: false,
		});
		view.rerender(<AgentTraceTimeline steps={retry} showText />);
		await waitFor(() => expect(view.container.querySelectorAll("[data-inno-openui-card]")).toHaveLength(1));
	});
});
