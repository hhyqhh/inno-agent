// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useChatStore } from "../../stores/chat-store.js";
import { ComposerStatusPillRow } from "../chat/LiveSubagentStatusPill.js";
import { useSessionsStore } from "../../stores/sessions-store.js";
import { useSettingsStore } from "../../stores/settings-store.js";
import { useSubagentStore } from "../../stores/subagent-store.js";
import type { InnoSettings } from "../../types/settings.js";
import { SubagentDockedPanel } from "./SubagentDockedPanel.js";

afterEach(() => {
	cleanup();
	useChatStore.setState({ activeTools: [], completedTools: [] });
	useSessionsStore.setState(useSessionsStore.getInitialState(), true);
	useSettingsStore.setState(useSettingsStore.getInitialState(), true);
	useSubagentStore.setState(useSubagentStore.getInitialState(), true);
});

it("settles the open directory and detail when wait returns before the next overview", () => {
	useSessionsStore.setState({ currentSessionId: "sid", pendingNewSession: false });
	useSettingsStore.setState({ settings: { subagents: { enabled: true } } as InnoSettings });
	useSubagentStore.setState({
		overviewsBySession: { sid: { enabled: true, ready: true, fleet: null, asyncSnapshot: { runs: [{
			id: "run-1", state: "running", children: [{ id: "step:0", state: "running", agent: "scout" }],
		}] } } },
		connectSession: vi.fn(), loadDetail: vi.fn(async () => {}),
	});
	const store = useSubagentStore.getState();
	const key = store.openTab("sid", { runId: "run-1", index: 0, agent: "scout", childId: "step:0" });
	useSubagentStore.setState({ detailsByTabKey: { [key]: {
		...store.detailFor(key), detail: { runId: "run-1", status: "running", text: "Running" },
	} } });
	render(<><ComposerStatusPillRow messages={[]} /><SubagentDockedPanel /></>);
	expect(screen.getByRole("textbox")).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { expanded: false, name: /子代理/ }));
	act(() => useChatStore.setState({ completedTools: [{
		toolCallId: "wait", toolName: "subagent_wait", args: {},
		result: { details: { completions: [{ runId: "run-1", state: "complete", results: [{ success: true }] }] } },
	}] }));
	expect(screen.queryByRole("textbox")).toBeNull();
	expect(screen.queryByRole("button", { name: /停止|暂停/ })).toBeNull();
	expect(screen.queryByText(/运行中/)).toBeNull();
	expect(screen.getAllByText(/已完成/).length).toBeGreaterThanOrEqual(2);
});

it("routes guidance and stop only to the selected child and confirms a run-wide pause", async () => {
	const stopRun = vi.fn(async () => true);
	const steerRun = vi.fn(async () => true);
	const children = [0, 1].map((index) => ({ id: "step:" + index, agent: "worker", index, state: "running", label: "Task " + index }));
	useSessionsStore.setState({ currentSessionId: "sid", pendingNewSession: false });
	useSettingsStore.setState({ settings: { subagents: { enabled: true } } as InnoSettings });
	useSubagentStore.setState({
		overviewsBySession: { sid: { enabled: true, ready: true, fleet: null, asyncSnapshot: { runs: [{ id: "parallel", children }] } } },
		stopRun, steerRun, loadDetail: vi.fn(async () => {}),
	});
	const store = useSubagentStore.getState();
	const keys = children.map(({ id, index, agent, label }) => store.openTab("sid", { runId: "parallel", childId: id, index, agent, label }));
	useSubagentStore.setState({
		detailsByTabKey: Object.fromEntries(keys.map((key) => [key, {
			...store.detailFor(key), detail: { runId: "parallel", status: "running" as const, text: "Reading" },
		}])),
	});
	render(<SubagentDockedPanel />);
	fireEvent.change(screen.getByRole("textbox"), { target: { value: "Keep this draft" } });
	act(() => store.selectTab("sid", keys[0]));
	expect(screen.getByDisplayValue("")).toBeTruthy();
	fireEvent.change(screen.getByRole("textbox"), { target: { value: "Only task zero" } });
	fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
	await waitFor(() => expect(steerRun).toHaveBeenCalledWith("sid", "parallel", "Only task zero", { index: 0, tabKey: keys[0], mode: "follow_up" }));
	fireEvent.click(screen.getByRole("button", { name: "停止运行" }));
	fireEvent.click(screen.getByRole("button", { name: "停止" }));
	expect(stopRun).toHaveBeenCalledWith("sid", "parallel", { childId: "step:0" });
	act(() => store.selectTab("sid", keys[1]));
	expect(screen.getByDisplayValue("Keep this draft")).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: "暂停整组任务" }));
	expect(stopRun).toHaveBeenCalledTimes(1);
	fireEvent.click(screen.getByRole("button", { name: "暂停" }));
	expect(stopRun).toHaveBeenLastCalledWith("sid", "parallel", { interrupt: true });
});
