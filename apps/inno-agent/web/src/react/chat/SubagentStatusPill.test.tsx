// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SubagentStatusPill } from "./SubagentStatusPill.js";
import type { SubagentPillSummary } from "../../utils/subagent-projection.js";

afterEach(cleanup);

describe("SubagentStatusPill", () => {
	it("reports stopped runs without implying success", () => {
		render(<SubagentStatusPill summary={{
			running: 0, waiting: 0, completed: 0, failed: 0, paused: 0, stopped: 1, total: 1, totalDurationMs: 0,
			groups: [{ id: "aa", mode: "single", status: "stopped", children: [{ key: "a", agent: "worker", status: "stopped" }] }],
		}} />);
		expect(screen.getByText(/已停止/)).toBeTruthy();
		expect(screen.queryByText(/已完成/)).toBeNull();
	});

	it("shows Running/Ended directory on click, closes on Escape, and opens details on selection", () => {
		const onInspect = vi.fn();
		const summary: SubagentPillSummary = {
			running: 1,
			waiting: 0,
			completed: 1,
			failed: 0,
			paused: 0,
			stopped: 0,
			total: 2,
			totalDurationMs: 12_000,
			groups: [
				{
					id: "r1",
					runId: "r1",
					mode: "single",
					status: "running",
					children: [{ key: "c1", agent: "scout", label: "Trace auth", status: "running", isAsync: true }],
				},
				{
					id: "r2",
					runId: "r2",
					mode: "single",
					status: "completed",
					children: [{ key: "c2", agent: "reviewer", label: "Check tests", status: "completed", durationMs: 5_000, isAsync: true }],
				},
			],
		};

		render(<SubagentStatusPill summary={summary} onInspect={onInspect} />);
		fireEvent.click(screen.getByRole("button", { expanded: false }));
		expect(screen.getByText("Trace auth")).toBeTruthy();
		expect(screen.getByText("Check tests")).toBeTruthy();

		fireEvent.click(screen.getByText("Trace auth"));
		expect(onInspect).toHaveBeenCalledWith(expect.objectContaining({ runId: "r1", agent: "scout" }));

		// Re-open and close with Escape
		fireEvent.click(screen.getByRole("button", { expanded: false }));
		fireEvent.keyDown(document, { key: "Escape" });
		expect(screen.getByRole("button", { expanded: false })).toBeTruthy();
	});

	it("keeps completed pill dismissible only when idle", () => {
		const onDismiss = vi.fn();
		const completed: SubagentPillSummary = {
			running: 0,
			waiting: 0,
			completed: 2,
			failed: 0,
			paused: 0,
			stopped: 0,
			total: 2,
			totalDurationMs: 8_000,
			groups: [
				{
					id: "r1",
					runId: "r1",
					mode: "single",
					status: "completed",
					children: [{ key: "c1", agent: "scout", label: "Done task", status: "completed", isAsync: true }],
				},
			],
		};

		render(<SubagentStatusPill summary={completed} onDismissCompleted={onDismiss} />);
		fireEvent.click(screen.getByRole("button", { name: "收起子代理状态" }));
		expect(onDismiss).toHaveBeenCalledTimes(1);
	});

	it("hides raw task prompt spam, supports stop-all for multiple async runs, and ignores placeholder run IDs", () => {
		const onInspect = vi.fn();
		const onStopRun = vi.fn();
		const summary: SubagentPillSummary = {
			running: 2,
			waiting: 0,
			completed: 1,
			failed: 0,
			paused: 0,
			stopped: 0,
			total: 3,
			totalDurationMs: 15_000,
			groups: [
				{
					id: "r1",
					runId: "111ab760-eec0-4134-8b35-347c900d8a6d",
					mode: "single",
					status: "running",
					children: [{ key: "c1", agent: "scout", label: "HTML 页面侦察", taskPreview: "只读侦察任务，不要修改任何文件", status: "running", isAsync: true }],
				},
				{
					id: "r2",
					runId: "222ab760-eec0-4134-8b35-347c900d8a6d",
					mode: "single",
					status: "running",
					children: [{ key: "c2", agent: "scout", label: "Python 脚本侦察", taskPreview: "只读侦察任务，不要修改任何文件", status: "running", isAsync: true }],
				},
				{
					id: "call_00_bad",
					mode: "single",
					status: "completed",
					children: [{ key: "c3", agent: "scout", label: "Old stub", status: "completed", runId: "call_00_bad", isAsync: false }],
				},
			],
		};

		render(<SubagentStatusPill summary={summary} onInspect={onInspect} onStopRun={onStopRun} />);
		fireEvent.click(screen.getByRole("button", { expanded: false }));
		expect(screen.queryByText("只读侦察任务，不要修改任何文件")).toBeNull();
		expect(screen.getByText("点击查看执行记录")).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: "全部停止" }));
		expect(onStopRun).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "取消" }));
		fireEvent.click(screen.getByRole("button", { name: "全部停止" }));
		fireEvent.click(screen.getByRole("button", { name: "停止" }));
		expect(onStopRun).toHaveBeenCalledTimes(2);

		fireEvent.click(screen.getByText("Old stub"));
		expect(onInspect).not.toHaveBeenCalled();
	});
});
