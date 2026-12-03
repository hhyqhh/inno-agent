import { describe, expect, it, vi } from "vitest";
import { createPromptQueue, isQueueTaskCancelled, QueueTaskCancelledError } from "./prompt-queue.js";

describe("PromptQueue", () => {
	it("executes queued tasks strictly in FIFO order and survives task rejections", async () => {
		const queue = createPromptQueue();
		const order: string[] = [];

		let releaseFirst!: () => void;
		const first = queue.enqueue(async () => {
			order.push("start-1");
			await new Promise<void>((resolve) => { releaseFirst = resolve; });
			order.push("end-1");
			return "r1";
		});

		const failing = queue.enqueue(async () => {
			order.push("fail-2");
			throw new Error("boom");
		});

		const third = queue.enqueue(async () => {
			order.push("run-3");
			return "r3";
		});

		await Promise.resolve();
		expect(order).toEqual(["start-1"]);

		releaseFirst();
		await expect(first).resolves.toBe("r1");
		await expect(failing).rejects.toThrow("boom");
		await expect(third).resolves.toBe("r3");
		expect(order).toEqual(["start-1", "end-1", "fail-2", "run-3"]);
	});

	it("rejects eagerly on AbortSignal and never runs a cancelled task when its slot arrives", async () => {
		const queue = createPromptQueue();
		let releaseBlocker!: () => void;
		const blocker = queue.enqueue(() => new Promise<void>((resolve) => { releaseBlocker = resolve; }));

		const controller = new AbortController();
		const skippedTask = vi.fn(async () => "should-not-run");
		const queued = queue.enqueue(skippedTask, { signal: controller.signal });

		controller.abort();
		await expect(queued).rejects.toBeInstanceOf(QueueTaskCancelledError);

		releaseBlocker();
		await blocker;
		// Drain next turn in queue to verify skippedTask never executes.
		await queue.enqueue(async () => "ok");
		expect(skippedTask).not.toHaveBeenCalled();
	});

	it("rejects immediately when passed an already-aborted signal", async () => {
		const queue = createPromptQueue();
		const controller = new AbortController();
		controller.abort();
		const fn = vi.fn(async () => "never");
		try {
			await queue.enqueue(fn, { signal: controller.signal });
			expect.unreachable("should have rejected");
		} catch (err) {
			expect(isQueueTaskCancelled(err)).toBe(true);
		}
		expect(fn).not.toHaveBeenCalled();
	});
});
