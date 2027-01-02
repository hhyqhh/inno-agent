// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SubagentDetailView } from "./SubagentDetailView.js";

afterEach(cleanup);

describe("SubagentDetailView", () => {
	it("keeps the delegated task expanded after reopening its tab", () => {
		const save = vi.fn();
		const props = { runId: "test", agentFallback: "worker", loading: false, error: null, actionBusy: false,
			onStop: vi.fn(), onRefresh: vi.fn(), detail: { runId: "test", status: "completed" as const, text: "", task: "一\n二\n三\n四" } };
		const view = render(<SubagentDetailView {...props} onSaveView={save} />);
		fireEvent.click(screen.getByRole("button", { name: "展开" }));
		view.unmount();
		expect(save.mock.calls[0][0].taskExpanded).toBe(true);
		render(<SubagentDetailView {...props} initialView={save.mock.calls[0][0]} />);
		expect(screen.getByRole("button", { name: "收起" }).getAttribute("aria-expanded")).toBe("true");
	});

	it("restores an unsent draft and reading position without restoring a destructive confirmation", () => {
		const save = vi.fn();
		const props = { runId: "run-1", agentFallback: "scout", loading: false, error: null, actionBusy: false,
			onStop: vi.fn(), onRefresh: vi.fn(), onSteer: vi.fn(), detail: { runId: "run-1", status: "running" as const, text: "Read" } };
		const { unmount } = render(<SubagentDetailView {...props} onSaveView={save} />);
		fireEvent.change(screen.getByRole("textbox"), { target: { value: "Second look" } });
		const scroller = screen.getByText("Read").closest<HTMLElement>(".inno-stable-scroll")!;
		Object.defineProperty(scroller, "scrollHeight", { value: 1200 });
		fireEvent.scroll(scroller, { target: { scrollTop: 130 } });
		fireEvent.click(screen.getByRole("button", { name: "停止运行" }));
		unmount();
		const view = save.mock.calls[0][0];
		expect(view).toMatchObject({ draft: "Second look", following: false, scrollTop: 130 });
		render(<SubagentDetailView {...props} initialView={view} />);
		expect(screen.queryByRole("alertdialog")).toBeNull();
		expect(screen.getByDisplayValue("Second look")).toBeTruthy();
		expect(screen.getByText("Read").closest(".inno-stable-scroll")?.scrollTop).toBe(130);
	});

	it("keeps the last output once and allows copying it separately from the transcript", async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
		try {
			render(<SubagentDetailView runId="run-1" agentFallback="worker" loading={false} error={null} actionBusy={false}
				onStop={vi.fn()} onRefresh={vi.fn()} detail={{ runId: "run-1", status: "completed", text: "",
					finalOutput: "Summary", entries: [{ role: "assistant", text: "Summary" }] }} />);
			expect(screen.getAllByText("Summary")).toHaveLength(1);
			expect(screen.getByText("Summary").closest(".inno-trace-body")).toBeTruthy();
			expect(screen.getByText("Summary").closest(".inno-markdown--compact")).toBeNull();
			fireEvent.click(screen.getByRole("button", { name: "复制结果" }));
			expect(writeText).toHaveBeenCalledWith("Summary");
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("keeps an inline input for live runs and retains unsent guidance on failure", async () => {
		const onSteer = vi.fn().mockResolvedValue(false);
		render(<SubagentDetailView runId="run-1" agentFallback="worker" loading={false} error={null} actionBusy={false}
			onStop={vi.fn()} onRefresh={vi.fn()} onSteer={onSteer} detail={{ runId: "run-1", status: "running", text: "" }} />);
		expect(screen.getByRole("textbox").getAttribute("placeholder")).toContain("worker");
		fireEvent.change(screen.getByRole("textbox"), { target: { value: "  Check tests  " } });
		fireEvent.click(screen.getByRole("button", { name: "发送" }));
		expect(onSteer).toHaveBeenCalledWith("Check tests", "steer");
		expect(await screen.findByText("发送失败，请重试。")).toBeTruthy();
		expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toContain("Check tests");
	});

	it("respects the send shortcut, composition, and the selected delivery mode", async () => {
		const onSteer = vi.fn().mockResolvedValue(true);
		render(<SubagentDetailView runId="run-1" agentFallback="worker" loading={false} error={null} actionBusy={false}
			onStop={vi.fn()} onRefresh={vi.fn()} onSteer={onSteer} sendKeyBehavior="mod-enter" defaultMode="follow_up"
			detail={{ runId: "run-1", status: "running", text: "" }} />);
		const input = screen.getByRole("textbox");
		fireEvent.change(input, { target: { value: "Next" } });
		fireEvent.keyDown(input, { key: "Enter" });
		fireEvent.keyDown(input, { key: "Enter", metaKey: true, shiftKey: true });
		fireEvent.keyDown(input, { key: "Enter", metaKey: true, isComposing: true });
		expect(onSteer).not.toHaveBeenCalled();
		fireEvent.keyDown(input, { key: "Enter", metaKey: true });
		expect(onSteer).toHaveBeenCalledWith("Next", "follow_up");
		expect(await screen.findByDisplayValue("")).toBeTruthy();
	});

	it("shows read-only transcript and confirms stop while active without steer composer", () => {
		const onStop = vi.fn();

		render(
			<SubagentDetailView
				runId="run-12345678"
				agentFallback="worker"
				labelFallback="Auth refactor"
				detail={{
					runId: "run-12345678",
					agent: "worker",
					label: "Auth refactor",
					status: "running",
					text: "Step 1: reading auth.ts",
					task: "Refactor token refresh",
					resolvedModel: { provider: "openai", model: "gpt-5" },
					truncated: true,
					turns: 2,
					toolCount: 4,
				}}
				loading={false}
				error={null}
				actionBusy={false}
				onRefresh={vi.fn()}
				onStop={onStop}
			/>,
		);

		expect(screen.getByText("Step 1: reading auth.ts")).toBeTruthy();
		expect(screen.getByText("内容较长，仅显示最近的记录片段。")).toBeTruthy();
		expect(screen.getByText("openai/gpt-5")).toBeTruthy();
		expect(screen.queryByPlaceholderText("向该子代理发送纠偏指令…")).toBeNull();
		expect(screen.queryByText("立即纠偏")).toBeNull();

		// Stop requires confirmation card
		fireEvent.click(screen.getByRole("button", { name: "停止运行" }));
		expect(screen.getByText("确定停止该子代理吗？停止后无法恢复，仅可重新委派。")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "停止" }));
		expect(onStop).toHaveBeenCalledWith(false);
	});

	it("renders structured entries and hides stop controls once completed", () => {
		render(
			<SubagentDetailView
				runId="459ab760-eec0-4134-8b35-347c900d8a6d"
				agentFallback="scout"
				labelFallback="workspace-recon"
				detail={{
					runId: "459ab760-eec0-4134-8b35-347c900d8a6d",
					agent: "scout",
					label: "workspace-recon",
					status: "completed",
					context: "fresh",
					thinking: "low",
					tokensText: "5.5k tok",
					turns: 4,
					toolCount: 5,
					text: "",
					task: "Inspect ~/Documents/.tmp",
					entries: [
						{ role: "tool", toolName: "bash", text: "ls -la" },
						{ role: "assistant", text: "Found **122** files." },
					],
				}}
				loading={false}
				error={null}
				actionBusy={false}
				onRefresh={vi.fn()}
				onStop={vi.fn()}
			/>,
		);
		expect(screen.getByText("已完成")).toBeTruthy();
		expect(screen.getByText("5.5k tok")).toBeTruthy();
		expect(screen.queryByRole("button", { name: "停止运行" })).toBeNull();
		expect(screen.queryByRole("button", { name: "暂停（可继续）" })).toBeNull();
		expect(screen.getByText("bash")).toBeTruthy();
	});

	it("treats missing or errored runs as stopped and hides controls and placeholder IDs", () => {
		render(
			<SubagentDetailView
				runId="call_00_szGqdslKsmvs9K9i33tD5461"
				agentFallback="scout"
				labelFallback="HTML 页面侦察"
				detail={{
					runId: "call_00_szGqdslKsmvs9K9i33tD5461",
					agent: "scout",
					label: "HTML 页面侦察",
					status: "stopped",
					notFound: true,
					text: "",
				}}
				loading={false}
				error={null}
				actionBusy={false}
				onRefresh={vi.fn()}
				onStop={vi.fn()}
			/>,
		);
		expect(screen.getByText("已停止")).toBeTruthy();
		expect(screen.getByText("该子代理已停止或记录已不可用，请回到主对话查看结果或重新委派。")).toBeTruthy();
		expect(screen.queryByText("call_00_")).toBeNull();
		expect(screen.queryByText(/Transcript target/i)).toBeNull();
		expect(screen.queryByRole("button", { name: "暂停（可继续）" })).toBeNull();
		expect(screen.queryByRole("button", { name: "停止运行" })).toBeNull();
	});

	it("hides Pause/Stop while loading with null detail and offers retry without inventing a stopped state", () => {
		const { unmount } = render(
			<SubagentDetailView
				runId="459ab760-eec0-4134-8b35-347c900d8a6d"
				agentFallback="scout"
				labelFallback="workspace-recon"
				detail={null}
				loading={true}
				error={null}
				actionBusy={false}
				onRefresh={vi.fn()}
				onStop={vi.fn()}
			/>,
		);
		expect(screen.queryByRole("button", { name: "暂停（可继续）" })).toBeNull();
		expect(screen.queryByRole("button", { name: "停止运行" })).toBeNull();
		unmount();

		render(
			<SubagentDetailView
				runId="459ab760-eec0-4134-8b35-347c900d8a6d"
				agentFallback="scout"
				labelFallback="workspace-recon"
				detail={null}
				loading={false}
				error="Network error"
				actionBusy={false}
				onRefresh={vi.fn()}
				onStop={vi.fn()}
			/>,
		);
		expect(screen.queryByText("已停止")).toBeNull();
		expect(screen.getByText("Network error")).toBeTruthy();
		expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
		expect(screen.queryByRole("button", { name: "暂停（可继续）" })).toBeNull();
		expect(screen.queryByRole("button", { name: "停止运行" })).toBeNull();
	});
});
