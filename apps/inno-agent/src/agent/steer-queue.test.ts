import { describe, expect, it, vi } from "vitest";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { TurnSteerTracker } from "./steer-queue.js";

function createFakeSteerSession() {
	const steeringMessages: string[] = [];
	const queueMessages: Array<{ role: "user"; content: Array<{ type: "text"; text: string }>; timestamp: number }> = [];
	const emitQueueUpdate = vi.fn();

	const session = {
		agent: {
			steeringQueue: {
				messages: queueMessages,
			},
		},
		_steeringMessages: steeringMessages,
		_emitQueueUpdate: emitQueueUpdate,
		getSteeringMessages: () => steeringMessages,
		steer: vi.fn(async (text: string) => {
			steeringMessages.push(text);
			queueMessages.push({
				role: "user",
				content: [{ type: "text", text }],
				timestamp: Date.now(),
			});
		}),
	};

	return {
		session: session as unknown as AgentSession,
		steeringMessages,
		queueMessages,
		emitQueueUpdate,
		drainFirst: () => {
			const msg = queueMessages.shift();
			if (msg) steeringMessages.shift();
			return msg;
		},
	};
}

describe("TurnSteerTracker", () => {
	it("cancels an unconsumed steer cleanly without disturbing sibling steers or identical text", async () => {
		const fake = createFakeSteerSession();
		const tracker = new TurnSteerTracker();

		await tracker.enqueue(fake.session, "你好", undefined, "ctx-1", "steer-1");
		await tracker.enqueue(fake.session, "你好", undefined, "ctx-2", "steer-2");

		expect(fake.queueMessages).toHaveLength(2);
		expect(fake.steeringMessages).toEqual(["你好", "你好"]);
		expect(tracker.contexts).toEqual([
			{ prompt: "你好", context: "ctx-1" },
			{ prompt: "你好", context: "ctx-2" },
		]);

		// Cancel the second identical steer while both remain unconsumed.
		expect(await tracker.cancel(fake.session, "steer-2")).toBe(true);
		expect(fake.queueMessages).toHaveLength(1);
		expect(fake.steeringMessages).toEqual(["你好"]);
		expect(tracker.contexts).toEqual([{ prompt: "你好", context: "ctx-1" }]);
		expect(fake.emitQueueUpdate).toHaveBeenCalledOnce();

		// Cancelling an already-cancelled steer fails closed.
		expect(await tracker.cancel(fake.session, "steer-2")).toBe(false);
	});

	it("refuses cancellation once the agent loop drains the steering message", async () => {
		const fake = createFakeSteerSession();
		const tracker = new TurnSteerTracker();

		await tracker.enqueue(fake.session, "改用英文", undefined, "ctx-en", "steer-1");
		fake.drainFirst();

		expect(await tracker.cancel(fake.session, "steer-1")).toBe(false);
		expect(fake.emitQueueUpdate).not.toHaveBeenCalled();

		tracker.reset();
		expect(tracker.contexts).toEqual([]);
	});
});
