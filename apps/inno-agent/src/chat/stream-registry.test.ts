import { describe, expect, it, vi } from "vitest";
import {
	hasCompleteTurnAfterBaseline,
	resolveTurnAssistantIndex,
	StreamRegistry,
	type TurnLedgerAdapter,
} from "./stream-registry.js";

function create(registry: StreamRegistry, sessionId = "session.jsonl") {
	return registry.createTurn({
		sessionId,
		clientRequestId: "client-1",
		workspaceId: "workspace-1",
		workspaceRoot: "/tmp/workspace-1",
		inputSnapshot: { prompt: "hello", submittedAt: new Date().toISOString(), images: [] },
		baselineMessageCount: 2,
		baselineSessionRevision: "10:1",
	});
}

describe("StreamRegistry", () => {
	it("assigns monotonic event ids and replays only events after the cursor", () => {
		const registry = new StreamRegistry();
		const state = create(registry);
		registry.publishStreamEvent(state, { type: "stream_state", status: "queued" });
		registry.publishStreamEvent(state, { type: "stream_state", status: "running" });
		registry.publishStreamEvent(state, { type: "text_delta", delta: "hello" });
		const replayed: number[] = [];
		registry.subscribe(state, 1, (event) => replayed.push(event.eventId))();
		expect(replayed).toEqual([2, 3]);
		expect(state.status).toBe("running");
	});

	it("reduces duplicate tool ids without duplicating aggregate state", () => {
		const registry = new StreamRegistry();
		const state = create(registry);
		registry.publishStreamEvent(state, { type: "stream_state", status: "running" });
		registry.publishStreamEvent(state, { type: "tool_start", toolCallId: "tool-1", toolName: "read", args: { path: "a" } });
		registry.publishStreamEvent(state, { type: "tool_start", toolCallId: "tool-1", toolName: "read", args: { path: "b" } });
		expect(state.activeTools).toHaveLength(1);
		registry.publishStreamEvent(state, { type: "tool_end", toolCallId: "tool-1", toolName: "read", result: "ok", isError: false });
		registry.publishStreamEvent(state, { type: "tool_end", toolCallId: "tool-1", toolName: "read", result: "ok", isError: false });
		expect(state.activeTools).toHaveLength(0);
		expect(state.completedTools).toHaveLength(1);
	});

	it("keeps partial tool output on the active row until the final result arrives", () => {
		const registry = new StreamRegistry();
		const state = create(registry);
		registry.publishStreamEvent(state, { type: "stream_state", status: "running" });
		registry.publishStreamEvent(state, { type: "tool_start", toolCallId: "tool-1", toolName: "bash", args: { command: "printf ok" } });
		const partialResult = { content: [{ type: "text", text: "ok" }], details: { phase: "running" } };
		registry.publishStreamEvent(state, { type: "tool_update", toolCallId: "tool-1", toolName: "bash", args: { command: "printf ok" }, partialResult });

		expect(state.activeTools[0]).toMatchObject({ toolName: "bash", partialResult });
		expect(state.history.at(-1)?.event).toMatchObject({ type: "tool_update", partialResult });

		registry.publishStreamEvent(state, { type: "tool_end", toolCallId: "tool-1", toolName: "bash", result: "ok", isError: false });
		expect(state.completedTools[0]).toMatchObject({ toolName: "bash", partialResult, result: "ok" });
	});

	it("allows only the first terminal transition", () => {
		const registry = new StreamRegistry();
		const state = create(registry);
		registry.publishStreamEvent(state, { type: "stream_state", status: "running" });
		const first = registry.finishTurn(state, "completed", { type: "done", fullText: "ok" }, { persisted: true, finalMessageCount: 4, finalSessionRevision: "20:2" });
		const duplicate = registry.finishTurn(state, "error", { type: "error", message: "late" }, { persisted: false });
		expect(first?.eventId).toBe(2);
		expect(duplicate).toBeUndefined();
		expect(state.status).toBe("completed");
		expect(state.history).toHaveLength(2);
	});

	it("lists only the latest successful turn for a conversation", () => {
		const registry = new StreamRegistry();
		const finished = create(registry, "finished.jsonl");
		registry.publishStreamEvent(finished, { type: "stream_state", status: "running" });
		registry.finishTurn(finished, "completed", { type: "done", fullText: "ok" }, { persisted: true });
		const aborted = create(registry, "aborted.jsonl");
		registry.finishTurn(aborted, "aborted", { type: "aborted" }, { persisted: false });

		expect(registry.listCompleted()).toEqual([{ sessionId: finished.sessionId, turnId: finished.turnId }]);
		create(registry, finished.sessionId);
		expect(registry.listCompleted()).toEqual([]);
	});

	it("lists unfinished error and non-user-cancelled abort turns while excluding user stops", () => {
		const registry = new StreamRegistry();
		const errored = create(registry, "errored.jsonl");
		registry.publishStreamEvent(errored, { type: "stream_state", status: "running" });
		registry.finishTurn(errored, "error", { type: "error", message: "boom" }, { persisted: false });

		const autoAborted = create(registry, "auto-aborted.jsonl");
		registry.finishTurn(autoAborted, "aborted", { type: "aborted", message: "Prompt aborted: shutdown" }, { persisted: false });

		const userStopped = create(registry, "user-stopped.jsonl");
		registry.publishStreamEvent(userStopped, { type: "stream_state", status: "running" });
		registry.requestCancel(userStopped);
		registry.finishTurn(userStopped, "aborted", { type: "aborted", message: "Stopped by user" }, { persisted: false });

		const completed = create(registry, "completed.jsonl");
		registry.publishStreamEvent(completed, { type: "stream_state", status: "running" });
		registry.finishTurn(completed, "completed", { type: "done", fullText: "ok" }, { persisted: true });

		expect(registry.listUnfinished()).toEqual([
			{ sessionId: "errored.jsonl", turnId: errored.turnId, status: "error" },
			{ sessionId: "auto-aborted.jsonl", turnId: autoAborted.turnId, status: "aborted" },
		]);

		// A newer turn supersedes the previous unfinished state.
		create(registry, "errored.jsonl");
		expect(registry.listUnfinished()).toEqual([
			{ sessionId: "auto-aborted.jsonl", turnId: autoAborted.turnId, status: "aborted" },
		]);
	});

	it("never expires active turns and keeps a newer latest mapping", () => {
		const registry = new StreamRegistry();
		const active = create(registry, "active.jsonl");
		expect(registry.cleanupExpiredTurns(Date.now() + 1_000_000, 1)).toBe(0);
		expect(registry.getLatest("active.jsonl")).toBe(active);

		const old = create(registry, "shared.jsonl");
		registry.publishStreamEvent(old, { type: "stream_state", status: "running" });
		registry.finishTurn(old, "completed", { type: "done", fullText: "" }, { persisted: true });
		old.finishedAt = new Date(0).toISOString();
		const latest = create(registry, "shared.jsonl");
		expect(registry.cleanupExpiredTurns(Date.now(), 1)).toBe(1);
		expect(registry.getLatest("shared.jsonl")).toBe(latest);
	});

	it("isolates failing subscribers and still records the terminal event", () => {
		const registry = new StreamRegistry();
		const state = create(registry);
		const received: number[] = [];
		registry.subscribe(state, 0, () => { throw new Error("closed response"); });
		registry.subscribe(state, 0, (event) => received.push(event.eventId));
		registry.publishStreamEvent(state, { type: "stream_state", status: "running" });
		registry.finishTurn(state, "completed", { type: "done", fullText: "ok" }, { persisted: true });
		expect(received).toEqual([1, 2]);
		expect(state.history.at(-1)?.event.type).toBe("done");
		expect(state.status).toBe("completed");
	});

	it("rejects illegal or duplicate transitions", () => {
		const registry = new StreamRegistry();
		const state = create(registry);
		expect(() => registry.finishTurn(state, "completed", { type: "done", fullText: "" }, { persisted: true })).toThrow(/invalid stream transition/);
		registry.publishStreamEvent(state, { type: "stream_state", status: "running" });
		expect(() => registry.publishStreamEvent(state, { type: "stream_state", status: "running" })).toThrow(/invalid stream transition/);
		expect(() => registry.publishStreamEvent(state, { type: "stream_state", status: "queued" })).toThrow(/invalid stream transition/);
		registry.finishTurn(state, "aborted", { type: "aborted" }, { persisted: false });
		expect(() => registry.publishStreamEvent(state, { type: "text_delta", delta: "late" })).toThrow(/after terminal/);
	});

	it("compacts terminal text and public image snapshots", () => {
		const registry = new StreamRegistry();
		const state = registry.createTurn({
			sessionId: "session.jsonl",
			clientRequestId: "client-1",
			workspaceId: "workspace one",
			workspaceRoot: "/private/workspace",
			inputSnapshot: {
				prompt: "hello",
				submittedAt: new Date().toISOString(),
				images: [{ mimeType: "image/png", workspacePath: ".chat-images/a.png" }],
			},
			baselineMessageCount: 0,
			baselineSessionRevision: "0:0",
		});
		registry.publishStreamEvent(state, { type: "stream_state", status: "running" });
		const terminal = registry.finishTurn(state, "completed", { type: "done", fullText: "x".repeat(300_000) }, { persisted: true });
		expect(terminal).toBeDefined();
		expect(((terminal?.event.fullText as string | undefined) ?? "").length).toBeLessThan(300_000);
		const snapshot = registry.toPublicSnapshot(state);
		expect(snapshot).not.toHaveProperty("workspaceRoot");
		expect(snapshot.inputSnapshot.images[0].previewUrl).toContain("/api/workspace/raw?");
		expect(snapshot.inputSnapshot.images[0].previewUrl).not.toContain("/private/workspace");
	});
});

describe("turn persistence confirmation", () => {
	it("accepts a normal user-assistant turn after the baseline", () => {
		expect(hasCompleteTurnAfterBaseline([
			{ role: "user" },
			{ role: "assistant" },
			{ role: "user" },
			{ role: "assistant" },
		], 2)).toBe(true);
	});

	it("accepts the successful retry after an orphaned failed image attempt", () => {
		expect(hasCompleteTurnAfterBaseline([
			{ role: "user" },
			{ role: "assistant" },
			{ role: "user" },
			{ role: "user" },
			{ role: "assistant" },
		], 2)).toBe(true);
	});

	it("rejects a retry whose latest user message has no assistant", () => {
		expect(hasCompleteTurnAfterBaseline([
			{ role: "user" },
			{ role: "assistant" },
			{ role: "user" },
			{ role: "assistant" },
			{ role: "user" },
		], 2)).toBe(false);
	});

	it("rejects unchanged history", () => {
		expect(hasCompleteTurnAfterBaseline([
			{ role: "user" },
			{ role: "assistant" },
		], 2)).toBe(false);
	});

	it("targets the final assistant after auto-retry instead of hardcoded baseline + 1", () => {
		expect(resolveTurnAssistantIndex([
			{ role: "user" },
			{ role: "assistant" },
			{ role: "user" },
			{ role: "assistant" }, // errored first attempt
			{ role: "assistant" }, // successful retry
		], 2)).toBe(4);
	});
});

describe("StreamRegistry history bounds", () => {
	it("coalesces older delta runs while keeping a raw tail so recent reconnect cursors never duplicate text", () => {
		const registry = new StreamRegistry();
		const state = registry.createTurn({
			sessionId: "s-long.jsonl",
			clientRequestId: "req-long",
			workspaceId: "tmp",
			workspaceRoot: "/tmp",
			inputSnapshot: { prompt: "long", submittedAt: new Date().toISOString(), images: [] },
			baselineMessageCount: 0,
			baselineSessionRevision: "rev-0",
		});
		registry.publishStreamEvent(state, { type: "stream_state", status: "queued" });
		registry.publishStreamEvent(state, { type: "stream_state", status: "running" });
		for (let i = 0; i < 8_050; i++) {
			registry.publishStreamEvent(state, { type: "text_delta", delta: "a", contentIndex: i < 4_000 ? 0 : 1 });
		}
		expect(state.history.length).toBeLessThan(1_200);
		const replayedText = state.history
			.filter((item) => item.event.type === "text_delta")
			.map((item) => String(item.event.delta ?? ""))
			.join("");
		expect(replayedText.length).toBe(8_050);

		// Deltas with different contentIndex values must not merge across blocks.
		const mergedBlocks = state.history.filter((item) => item.event.type === "text_delta" && String(item.event.delta).length > 1);
		expect(new Set(mergedBlocks.map((item) => item.event.contentIndex))).toEqual(new Set([0, 1]));

		// Reconnecting from a recent cursor inside the raw tail must replay only unseen deltas.
		const tailReplay: string[] = [];
		const cursor = state.lastEventId - 150;
		registry.subscribe(state, cursor, (env) => {
			if (env.event.type === "text_delta") tailReplay.push(String(env.event.delta ?? ""));
		})();
		expect(tailReplay.join("").length).toBe(150);
	});

	it("coalesces tool argument deltas without evicting earlier structural events like the question step", () => {
		const registry = new StreamRegistry();
		const state = registry.createTurn({
			sessionId: "s-tool-args.jsonl",
			clientRequestId: "req-tool-args",
			workspaceId: "tmp",
			workspaceRoot: "/tmp",
			inputSnapshot: { prompt: "long tool args", submittedAt: new Date().toISOString(), images: [] },
			baselineMessageCount: 0,
			baselineSessionRevision: "rev-0",
		});
		registry.publishStreamEvent(state, { type: "stream_state", status: "queued" });
		registry.publishStreamEvent(state, { type: "stream_state", status: "running" });
		registry.publishStreamEvent(state, { type: "question", questionId: "q1", toolCallId: "tool-q", params: { questions: [] } });
		registry.publishStreamEvent(state, { type: "question_resolved", questionId: "q1" });
		for (let i = 0; i < 10_000; i++) {
			registry.publishStreamEvent(state, {
				type: "tool_call_delta",
				toolCallId: "call-1",
				toolName: "office_create_document",
				argsDelta: "a",
			});
		}
		// 10 000 deltas collapse into one merged prefix block plus the raw tail.
		expect(state.history.length).toBeLessThan(4_000);
		expect(state.history.some((item) => item.event.type === "question" && item.event.questionId === "q1")).toBe(true);
		const deltas = state.history.filter((item) => item.event.type === "tool_call_delta");
		expect(deltas.map((item) => String(item.event.argsDelta ?? "")).join("").length).toBe(10_000);
	});
});

describe("StreamRegistry external session runs", () => {
	it("reserves sessions for external runs, blocks conflicting turns, and requires matching runId to release", () => {
		const registry = new StreamRegistry();
		expect(registry.hasActiveSessionWork("job-sess.jsonl")).toBe(false);
		expect(registry.acquireSessionRun("job-sess.jsonl", "run-1")).toBe(true);
		expect(registry.hasActiveSessionWork("job-sess.jsonl")).toBe(true);
		// Second external run or chat turn on the same session must be rejected.
		expect(registry.acquireSessionRun("job-sess.jsonl", "run-2")).toBe(false);
		expect(() => create(registry, "job-sess.jsonl")).toThrow(/active_turn_exists/);

		// Mismatched runId cannot release another holder's reservation.
		registry.releaseSessionRun("job-sess.jsonl", "wrong-id");
		expect(registry.hasActiveSessionWork("job-sess.jsonl")).toBe(true);

		registry.releaseSessionRun("job-sess.jsonl", "run-1");
		expect(registry.hasActiveSessionWork("job-sess.jsonl")).toBe(false);

		// Once released, a chat turn can be created and itself blocks acquireSessionRun until terminal.
		const chatTurn = create(registry, "job-sess.jsonl");
		expect(registry.hasActiveSessionWork("job-sess.jsonl")).toBe(true);
		expect(registry.acquireSessionRun("job-sess.jsonl", "run-3")).toBe(false);
		registry.publishStreamEvent(chatTurn, { type: "stream_state", status: "running" });
		registry.finishTurn(chatTurn, "completed", { type: "done", fullText: "ok" }, { persisted: true });
		expect(registry.hasActiveSessionWork("job-sess.jsonl")).toBe(false);
		expect(registry.acquireSessionRun("job-sess.jsonl", "run-3")).toBe(true);
	});
});

describe("StreamRegistry TurnLedgerAdapter hooks", () => {
	it("notifies ledger on lifecycle transitions and isolates ledger errors from live streaming", () => {
		const registry = new StreamRegistry();
		const ledger: TurnLedgerAdapter = {
			recordCreated: vi.fn(),
			recordRunning: vi.fn(),
			recordPendingQuestion: vi.fn(),
			recordFinished: vi.fn(() => { throw new Error("disk full"); }),
			getLatestInterruptedForSession: vi.fn(() => null),
		};
		registry.setLedger(ledger);

		const state = create(registry, "ledger.jsonl");
		expect(ledger.recordCreated).toHaveBeenCalledTimes(1);

		registry.publishStreamEvent(state, { type: "stream_state", status: "running" });
		expect(ledger.recordRunning).toHaveBeenCalledTimes(1);

		registry.publishStreamEvent(state, { type: "question", questionId: "q1", params: { title: "Pick" } });
		registry.publishStreamEvent(state, { type: "question_resolved", questionId: "q1" });
		expect(ledger.recordPendingQuestion).toHaveBeenCalledTimes(2);

		// Throwing inside ledger.recordFinished must not disrupt terminal event delivery.
		const received: string[] = [];
		registry.subscribe(state, state.lastEventId, (env) => received.push(env.event.type));
		const terminal = registry.finishTurn(state, "completed", { type: "done", fullText: "ok" }, { persisted: true });
		expect(terminal?.event.type).toBe("done");
		expect(received).toEqual(["done"]);
		expect(ledger.recordFinished).toHaveBeenCalledTimes(1);
	});

	it("trims oversized non-mergeable histories with hysteresis and caps completedTools (P10)", () => {
		const registry = new StreamRegistry();
		const state = create(registry, "s-long.jsonl");
		registry.publishStreamEvent(state, { type: "stream_state", status: "running" });
		for (let i = 0; i < 8_005; i += 1) {
			registry.publishStreamEvent(state, { type: "custom_step", index: i });
		}
		// Hysteresis drops from 8,001 to 6,000, leaving ~2,000 slots of headroom.
		expect(state.history.length).toBeLessThanOrEqual(6_010);

		for (let i = 0; i < 250; i += 1) {
			registry.publishStreamEvent(state, { type: "tool_start", toolCallId: `tc-${i}`, toolName: "read" });
			registry.publishStreamEvent(state, { type: "tool_end", toolCallId: `tc-${i}`, toolName: "read", result: "ok" });
		}
		expect(state.completedTools.length).toBeLessThanOrEqual(200);
		expect(state.completedTools.at(-1)?.toolCallId).toBe("tc-249");
	});
});
