import { describe, expect, it, vi } from "vitest";
import { QueueTaskCancelledError } from "../prompt-queue.js";
import { fakeWorker } from "../worker/worker-test-helpers.js";
import { TurnController } from "./turn-controller.js";
import { TurnExecutor } from "./turn-executor.js";

describe("TurnExecutor", () => {
	it("clears active routing before release and finalizes a dispatch failure once", async () => {
		const turns = new TurnController();
		const clear = vi.spyOn(turns, "clearActive");
		const releaseWorker = vi.fn();
		const failure = new Error("dispatch failed");
		const worker = fakeWorker("disconnected", {
			runTurn: async () => { throw failure; },
		});
		const executor = new TurnExecutor({
			turns,
			acquireWorker: async () => ({ worker, release: releaseWorker }),
			resolveTargetModel: () => undefined,
		});
		const onFinish = vi.fn();
		await expect(executor.run({
			mode: "prompt",
			sessionId: "a",
			sessionPath: "/tmp/a",
			prompt: "hello",
			onEvent: () => {},
			lifecycle: { token: "lost", onFinish, onFinalizeFailure: vi.fn() },
		})).rejects.toBe(failure);
		expect(clear).toHaveBeenCalledExactlyOnceWith("lost");
		expect(clear).toHaveBeenCalledBefore(releaseWorker);
		expect(releaseWorker).toHaveBeenCalledTimes(1);
		expect(releaseWorker).toHaveBeenCalledBefore(onFinish);
		expect(onFinish).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: "error", error: failure }));
		expect(turns.abort("lost")).toBe(false);
	});

	it("honors a cancellation racing with a successful compaction response", async () => {
		let cancelled = false;
		const runTurn = vi.fn(async () => {
			cancelled = true;
			return { status: "completed" as const, fullText: "partial" };
		});
		const executor = new TurnExecutor({
			turns: new TurnController(),
			acquireWorker: async () => ({ worker: fakeWorker("compact", { runTurn }), release: vi.fn() }),
			resolveTargetModel: () => undefined,
		});
		const onFinish = vi.fn();
		await executor.run({
			mode: "compact",
			sessionId: "b",
			sessionPath: "/tmp/b",
			prompt: "summarize",
			onEvent: () => {},
			lifecycle: {
				token: "compact-b",
				isCancellationRequested: () => cancelled,
				onFinish,
				onFinalizeFailure: vi.fn(),
			},
		});
		expect(runTurn).toHaveBeenCalledWith(expect.objectContaining({ mode: "compact", turnId: "compact-b" }), expect.any(Function));
		expect(onFinish).toHaveBeenCalledExactlyOnceWith({ type: "aborted", reason: "cancelled", fullText: "partial" });
	});

	it("aborts a queued job waiting for a worker via TurnController.abortJob(sessionId)", async () => {
		const turns = new TurnController();
		let acquireSignal!: AbortSignal;
		let rejectWaiter!: (err: Error) => void;
		const executor = new TurnExecutor({
			turns,
			acquireWorker: (_sid, _turnId, signal) => {
				acquireSignal = signal;
				return new Promise((_, reject) => {
					rejectWaiter = reject;
					signal.addEventListener("abort", () => reject(new QueueTaskCancelledError()), { once: true });
				});
			},
			resolveTargetModel: () => undefined,
		});
		const onFinish = vi.fn();
		const runPromise = executor.run({
			mode: "prompt",
			sessionId: "queued-job.jsonl",
			sessionPath: "/tmp/queued-job.jsonl",
			prompt: "daily review",
			onEvent: () => {},
			lifecycle: { token: "queued-job-turn", lane: "background", onFinish, onFinalizeFailure: vi.fn() },
		});
		await vi.waitFor(() => expect(acquireSignal).toBeDefined());
		expect(rejectWaiter).toBeDefined();

		expect(turns.abortJob("queued-job.jsonl")).toBe(true);
		expect(acquireSignal.aborted).toBe(true);
		expect(await runPromise).toBe("");
		expect(onFinish).toHaveBeenCalledExactlyOnceWith({
			type: "aborted",
			reason: "cancelled_before_start",
			fullText: "",
		});
		// Subsequent abort returns false because the pending slot was cleared.
		expect(turns.abortJob("queued-job.jsonl")).toBe(false);
	});
});
