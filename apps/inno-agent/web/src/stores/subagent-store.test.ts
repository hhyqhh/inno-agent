import { applyLiveOverviewToGroup, buildSubagentRunGroupFromTool, compactSubagentToolPayload, deriveSubagentPillSummary } from "../utils/subagent-projection.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchSubagentRunDetail, stopSubagentRun, subscribeSubagentStream } from "../api/subagents.js";
import { createSubagentStore, subagentTabSnapshot } from "./subagent-store.js";

vi.mock("../api/subagents.js", () => ({
	fetchSubagentRunDetail: vi.fn(),
	fetchSubagentOverview: vi.fn(),
	stopSubagentRun: vi.fn(),
	subscribeSubagentStream: vi.fn(),
}));

const fetchDetail = vi.mocked(fetchSubagentRunDetail);
const target = { runId: "run-1", agent: "scout", index: 0 };
beforeEach(() => {
	vi.resetAllMocks();
	fetchDetail.mockResolvedValue({ runId: target.runId, data: { state: "running" } });
});

const stale = {
	enabled: true, ready: true, fleet: { entries: [], totalActive: 0, omitted: 0 },
	asyncSnapshot: { runs: [{ id: "run-1", state: "complete", children: [
		{ kind: "step", id: "step:0", state: "running", agent: "scout" },
	] }] },
};

describe("subagent tabs", () => {
	it("a complete run overrides a stale running step on the timeline, in the directory and in the tab", () => {
		const tool = { toolCallId: "tc-1", toolName: "subagent", args: { agent: "scout" }, result: { details: { asyncId: "run-1" } } };
		const group = buildSubagentRunGroupFromTool(tool, false)!;
		expect(applyLiveOverviewToGroup(group, stale).children[0].status).toBe("completed");
		expect(deriveSubagentPillSummary({ messages: [], completedTools: [tool], activeTools: [], overview: stale })).toMatchObject({ running: 0, completed: 1 });
		expect(subagentTabSnapshot({ ...target, sessionId: "sid", key: "key" }, stale).status).toBe("completed");
	});

	it("keeps only verified outcomes from wait results and applies them to stale and late snapshots", () => {
		const wait = compactSubagentToolPayload({ details: { mode: "management", results: [], completions: [
			{ runId: "run-1", state: "complete", success: true, archivePath: "/private/file", results: [{ success: true, sessionFile: "/private/session" }] },
		] } });
		expect(wait).toMatchObject({ details: { completions: [{ runId: "run-1", state: "completed" }] } });
		expect(JSON.stringify(wait)).not.toContain("/private/");
		const store = createSubagentStore();
		store.getState().recordCompletions("sid", [{ runId: "run-1", state: "completed" }]);
		const key = store.getState().openTab("sid", target);
		expect(subagentTabSnapshot(store.getState().activeTabFor("sid")!, store.getState().overviewsBySession.sid).status).toBe("completed");
		expect(store.getState().detailFor(key).actionBusy).toBe(false);
	});

	it("does not let stale snapshots resurrect a completed detail, even after another snapshot", async () => {
		const store = createSubagentStore();
		const overview = { ...stale, asyncSnapshot: { runs: [{ ...stale.asyncSnapshot.runs[0], state: "running" }] } };
		store.setState({ overviewsBySession: { sid: overview } });
		fetchDetail.mockResolvedValue({ runId: "run-1", data: { state: "complete", mode: "single", finalOutput: "Done" } });
		const key = store.getState().openTab("sid", target);
		await vi.waitFor(() => expect(store.getState().detailFor(key).detail?.finalOutput).toBe("Done"));
		vi.mocked(subscribeSubagentStream).mockImplementation(async function* () { yield { type: "snapshot", overview }; });
		store.getState().connectSession("sid", true);
		await vi.waitFor(() => expect(store.getState().streamSessionId).toBeNull());
		const s = store.getState();
		expect(s.detailFor(key).detail?.status).toBe("completed");
		expect(subagentTabSnapshot(s.activeTabFor("sid")!, s.overviewsBySession.sid).status).toBe("completed");
		expect(deriveSubagentPillSummary({ messages: [], completedTools: [], activeTools: [], overview: s.overviewsBySession.sid })).toMatchObject({ running: 0, completed: 1 });
	});

	it("distinguishes failed and stopped children from completed siblings", () => {
		const store = createSubagentStore();
		store.setState({ overviewsBySession: { sid: { ...stale, asyncSnapshot: { runs: [{
			id: "run-1", state: "running", children: [0,1,2].map((index) => ({ id: "step:" + index, state: "running" })),
		}] } } } });
		store.getState().recordCompletions("sid", [{ runId: "run-1", state: "failed", results: [
			{ state: "completed" }, { state: "failed" }, { state: "stopped" },
		] }]);
		expect(deriveSubagentPillSummary({ messages: [], completedTools: [], activeTools: [], overview: store.getState().overviewsBySession.sid }))
			.toMatchObject({ total: 3, running: 0, completed: 1, failed: 1, stopped: 1 });
	});

	it("settles historical cards from wire terminalCompletions without polluting later turns' pill", async () => {
		const store = createSubagentStore();
		vi.mocked(subscribeSubagentStream).mockImplementation(async function* () {
			yield {
				type: "snapshot",
				overview: {
					enabled: true, ready: true, fleet: null, asyncSnapshot: { runs: [] },
					terminalCompletions: [
						{ runId: "turn1-run", state: "completed", results: [{ state: "completed" }] },
						{ runId: "turn2-wf", state: "completed", results: [{ state: "completed" }, { state: "failed" }, { state: "stopped" }] },
					],
				},
			};
		});
		store.getState().connectSession("sid", true);
		await vi.waitFor(() => expect(store.getState().streamSessionId).toBeNull());
		const overview = store.getState().overviewsBySession.sid;
		expect("terminalCompletions" in overview).toBe(false);

		const turn1Tool = { toolCallId: "t1", toolName: "subagent", args: { agent: "scout" }, result: { details: { asyncId: "turn1-run" } } };
		const turn2Tool = {
			toolCallId: "t2", toolName: "subagent",
			args: { tasks: [{ agent: "scout", label: "a" }, { agent: "scout", label: "b" }, { agent: "scout", label: "c" }] },
			result: { details: { asyncId: "turn2-wf", mode: "workflow" } },
		};
		expect(applyLiveOverviewToGroup(buildSubagentRunGroupFromTool(turn1Tool, false)!, overview).status).toBe("completed");
		expect(applyLiveOverviewToGroup(buildSubagentRunGroupFromTool(turn2Tool, false)!, overview).children.map((c) => c.status))
			.toEqual(["completed", "failed", "stopped"]);
		// Turn 2 pill reflects only Turn 2's 3 children (no Turn 1 pollution).
		expect(deriveSubagentPillSummary({
			messages: [{ role: "assistant", content: "", timestamp: 1, tools: [turn2Tool] }],
			completedTools: [], activeTools: [], overview,
		})).toMatchObject({ total: 3, running: 0, completed: 1, failed: 1, stopped: 1 });
		// Turn 3 with no subagent tools stays completely hidden.
		expect(deriveSubagentPillSummary({
			messages: [{ role: "user", content: "next", timestamp: 2 }],
			completedTools: [], activeTools: [], overview,
		}).total).toBe(0);
	});

	it("preserves the overview reference when an identical SSE snapshot arrives", async () => {
		const store = createSubagentStore();
		const snapshot = {
			enabled: true, ready: true, fleet: { version: 1, entries: [], totalActive: 0, omitted: 0 },
			asyncSnapshot: { runs: [{ id: "run-1", state: "completed", children: [{ id: "step:0", state: "completed", agent: "scout" }] }] },
		};
		let calls = 0;
		vi.mocked(subscribeSubagentStream).mockImplementation(async function* () {
			yield { type: "snapshot", overview: structuredClone(snapshot) };
			yield { type: "snapshot", overview: structuredClone(snapshot) };
		});
		const unsub = store.subscribe((state, prev) => {
			if (state.overviewsBySession.sid !== prev.overviewsBySession.sid) calls += 1;
		});
		store.getState().connectSession("sid", true);
		await vi.waitFor(() => expect(store.getState().streamSessionId).toBeNull());
		unsub();
		expect(calls).toBe(1);
	});

	it("ignores late responses after close, including when reopened", async () => {
		const store = createSubagentStore().getState();
		let resolve!: (value: Awaited<ReturnType<typeof fetchDetail>>) => void;
		const old = new Promise<Awaited<ReturnType<typeof fetchDetail>>>((done) => { resolve = done; });
		fetchDetail.mockReturnValueOnce(old);
		const key = store.openTab("session", target);
		store.closeTab("session", key);
		store.openTab("session", target);
		await vi.waitFor(() => expect(store.detailFor(key).detail?.status).toBe("running"));
		resolve({ runId: "run-1", data: { state: "failed" } });
		await old;
		await Promise.resolve();
		expect(store.detailFor(key).detail?.status).toBe("running");
	});

	it("reuses an indexed tab as the step ID becomes available", () => {
		const store = createSubagentStore().getState();
		const key = store.openTab("session", target);
		expect(store.openTab("session", { ...target, childId: "step:0" })).toBe(key);
		expect(store.tabsFor("session")).toHaveLength(1);
		expect(store.activeTabFor("session")?.childId).toBe("step:0");
	});

	it("isolates identical runs across conversations and does not reload a selected tab on repeated clicks", async () => {
		const store = createSubagentStore().getState();
		const key = store.openTab("one", target);
		expect(store.openTab("one", target)).toBe(key);
		const second = store.openTab("two", target);
		expect(second).not.toBe(key);
		expect(fetchDetail).toHaveBeenCalledTimes(2);
		await vi.waitFor(() => expect(store.detailFor(second).detail?.status).toBe("running"));
		store.closeTab("one", key);
		expect(store.detailFor(second).detail?.status).toBe("running");
	});

	it("locks indexed controls while stopping and reloads the selected transcript", async () => {
		const store = createSubagentStore().getState();
		const key = store.openTab("session", target);
		await vi.waitFor(() => expect(store.detailFor(key).detail?.status).toBe("running"));
		fetchDetail.mockResolvedValueOnce({ runId: target.runId, data: { state: "stopped" } });
		vi.mocked(stopSubagentRun).mockResolvedValue({ ok: true, method: "stop", data: {} });
		const stopping = store.stopRun("session", target.runId);
		expect(store.detailFor(key).actionBusy).toBe(true);
		await stopping;
		await vi.waitFor(() => expect(store.detailFor(key).detail?.status).toBe("stopped"));
		expect(store.detailFor(key).actionBusy).toBe(false);
	});
});
