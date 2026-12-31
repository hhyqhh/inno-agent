import { describe, expect, it, vi } from "vitest";
import { QueueTaskCancelledError } from "../prompt-queue.js";
import { SessionScheduler } from "./session-scheduler.js";

function gate() {
	let open!: () => void;
	const ready = new Promise<void>((resolve) => { open = resolve; });
	return { ready, open };
}

describe("SessionScheduler", () => {
	it("keeps a cancelled operation in the FIFO and drain barrier until its worker returns", async () => {
		const sessions = new SessionScheduler();
		const started = gate();
		const finished = gate();
		const controller = new AbortController();
		const operation = sessions.enqueue("a", () => {
			started.open();
			return finished.ready;
		}, controller.signal);
		await started.ready;
		controller.abort();
		await expect(operation).rejects.toBeInstanceOf(QueueTaskCancelledError);
		expect(sessions.hasInFlight("a")).toBe(true);

		const following = vi.fn(async () => "next");
		const next = sessions.enqueueTurn("a", following);
		const drained = vi.fn();
		const drain = sessions.quiesce("a").then(drained);
		await sessions.enqueueTurn("b", async () => "independent");
		expect(following).not.toHaveBeenCalled();
		expect(drained).not.toHaveBeenCalled();
		finished.open();
		await drain;
		expect(following).toHaveBeenCalledTimes(1);
		await expect(next).resolves.toBe("next");
		expect(sessions.hasInFlight("a")).toBe(false);
	});

	it("drains inspections and requires a matching resume for each quiesce", async () => {
		const sessions = new SessionScheduler();
		const inspection = gate();
		sessions.track("a", inspection.ready);
		const drained = vi.fn();
		const both = Promise.all([sessions.quiesce("a"), sessions.quiesce("a")]).then(drained);
		await sessions.enqueueTurn("b", async () => "independent");
		expect(drained).not.toHaveBeenCalled();
		inspection.open();
		await both;

		sessions.resume("a");
		expect(sessions.isQuiesced("a")).toBe(true);
		expect(() => sessions.enqueueTurn("a", async () => "blocked")).toThrow(/quiesced/);
		sessions.resume("a");
		await expect(sessions.enqueueTurn("a", async () => "resumed")).resolves.toBe("resumed");
	});

	it("scopes reentrant rescue to the executing turn and recovers after rejection", async () => {
		const sessions = new SessionScheduler();
		const turn = sessions.enqueueTurn("a", async () => {
			await Promise.resolve();
			expect(sessions.isInsideTurn("a")).toBe(true);
			expect(sessions.isInsideTurn("b")).toBe(false);
			throw new Error("turn failed");
		});
		await expect(turn).rejects.toThrow("turn failed");
		expect(sessions.hasInFlight("a")).toBe(false);
		expect(sessions.isInsideTurn("a")).toBe(false);
		await expect(sessions.enqueue("a", async () => sessions.isInsideTurn("a"))).resolves.toBe(false);
	});
});
