import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import {
	StreamIdleWatchdog,
	streamIdleTimeoutMessage,
	type StreamIdleTrip,
} from "./stream-idle-watchdog.js";

function assistantStart(): AgentSessionEvent {
	return { type: "message_start", message: { role: "assistant" } } as unknown as AgentSessionEvent;
}

function assistantEnd(): AgentSessionEvent {
	return { type: "message_end", message: { role: "assistant" } } as unknown as AgentSessionEvent;
}

function thinkingDelta(delta: string): AgentSessionEvent {
	return {
		type: "message_update",
		assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta },
	} as unknown as AgentSessionEvent;
}

describe("StreamIdleWatchdog", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("trips after idleTimeoutMs when a stream stalls mid-thinking (e.g. single token 'L')", () => {
		const trips: StreamIdleTrip[] = [];
		const watchdog = new StreamIdleWatchdog({
			firstDeltaTimeoutMs: 180_000,
			idleTimeoutMs: 90_000,
			onTimeout: (trip) => trips.push(trip),
		});

		watchdog.observe(assistantStart());
		watchdog.observe(thinkingDelta("L"));

		vi.advanceTimersByTime(89_999);
		expect(trips).toHaveLength(0);

		vi.advanceTimersByTime(1);
		expect(trips).toHaveLength(1);
		expect(trips[0]).toEqual({
			timeoutMs: 90_000,
			receivedAnyDelta: true,
			deltaCount: 1,
			lastEventType: "thinking_delta",
		});
		expect(streamIdleTimeoutMessage(trips[0]!)).toContain("90 秒");

		watchdog.dispose();
	});

	it("uses the longer firstDeltaTimeoutMs before any non-empty delta arrives and ignores empty deltas", () => {
		const trips: StreamIdleTrip[] = [];
		const watchdog = new StreamIdleWatchdog({
			firstDeltaTimeoutMs: 180_000,
			idleTimeoutMs: 90_000,
			onTimeout: (trip) => trips.push(trip),
		});

		watchdog.observe(assistantStart());
		vi.advanceTimersByTime(90_000);
		// Empty keepalive delta must not shrink or reset the timer.
		watchdog.observe(thinkingDelta(""));
		expect(trips).toHaveLength(0);

		vi.advanceTimersByTime(90_000);
		expect(trips).toHaveLength(1);
		expect(trips[0]?.receivedAnyDelta).toBe(false);
		expect(trips[0]?.timeoutMs).toBe(180_000);
		expect(streamIdleTimeoutMessage(trips[0]!)).toContain("180 秒");

		watchdog.dispose();
	});

	it("resets the idle window on continuous deltas and disarms during tool execution", () => {
		const trips: StreamIdleTrip[] = [];
		const watchdog = new StreamIdleWatchdog({
			firstDeltaTimeoutMs: 180_000,
			idleTimeoutMs: 90_000,
			onTimeout: (trip) => trips.push(trip),
		});

		watchdog.observe(assistantStart());
		for (let i = 0; i < 5; i += 1) {
			watchdog.observe(thinkingDelta(`chunk-${i}`));
			vi.advanceTimersByTime(60_000);
		}
		expect(trips).toHaveLength(0);

		// Assistant finishes and a long tool runs for 10 minutes: must never trip.
		watchdog.observe(assistantEnd());
		watchdog.observe({ type: "tool_execution_start", toolCallId: "t1", toolName: "bash" } as unknown as AgentSessionEvent);
		vi.advanceTimersByTime(600_000);
		expect(trips).toHaveLength(0);

		watchdog.dispose();
	});

	it("cancels pending timers on reset and dispose", () => {
		const trips: StreamIdleTrip[] = [];
		const watchdog = new StreamIdleWatchdog({
			firstDeltaTimeoutMs: 10_000,
			idleTimeoutMs: 5_000,
			onTimeout: (trip) => trips.push(trip),
		});

		watchdog.observe(assistantStart());
		watchdog.observe(thinkingDelta("a"));
		watchdog.reset();
		vi.advanceTimersByTime(20_000);
		expect(trips).toHaveLength(0);

		watchdog.observe(assistantStart());
		watchdog.dispose();
		vi.advanceTimersByTime(20_000);
		expect(trips).toHaveLength(0);
	});

	it("arms at turn_start and stays armed across synchronous user message events to catch pre-header stalls", () => {
		const trips: StreamIdleTrip[] = [];
		const watchdog = new StreamIdleWatchdog({
			firstDeltaTimeoutMs: 180_000,
			idleTimeoutMs: 90_000,
			onTimeout: (trip) => trips.push(trip),
		});

		watchdog.observe({ type: "turn_start" } as unknown as AgentSessionEvent);
		watchdog.observe({ type: "message_start", message: { role: "user" } } as unknown as AgentSessionEvent);
		watchdog.observe({ type: "message_end", message: { role: "user" } } as unknown as AgentSessionEvent);

		vi.advanceTimersByTime(179_999);
		expect(trips).toHaveLength(0);
		vi.advanceTimersByTime(1);
		expect(trips).toHaveLength(1);
		expect(trips[0]).toMatchObject({ timeoutMs: 180_000, receivedAnyDelta: false, lastEventType: "turn_start" });

		watchdog.dispose();
	});
});
