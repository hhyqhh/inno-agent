import { beforeEach, describe, expect, it } from "vitest";
import { getLogContext, runWithLogContext } from "../logger.js";
import {
	incCounter,
	metricsSnapshot,
	observeMs,
	recentSpans,
	renderPrometheus,
	resetTelemetryForTests,
	setGauge,
	telemetry,
	timed,
	timedAsync,
} from "./local-telemetry.js";

describe("local @earendil-works/pi-telemetry adapter", () => {
	beforeEach(() => {
		resetTelemetryForTests();
	});

	it("tracks counters, gauges, and duration summaries via TelemetryMetrics", () => {
		incCounter("inno_test_requests_total");
		incCounter("inno_test_requests_total", 3);
		incCounter("inno_test_requests_total", -5);
		incCounter("inno_test_requests_total", Number.NaN);

		setGauge("inno_test_active_workers", 4);
		setGauge("inno_test_active_workers", 2);

		observeMs("inno_test_latency_ms", 12.5);
		observeMs("inno_test_latency_ms", 40);
		observeMs("inno_test_latency_ms", -1);

		const snap = metricsSnapshot();
		expect(snap.counters.inno_test_requests_total).toBe(4);
		expect(snap.gauges.inno_test_active_workers).toBe(2);
		expect(snap.summaries.inno_test_latency_ms).toEqual({
			count: 2,
			sum: 52.5,
			max: 40,
		});
	});

	it("supports typed schema metrics defined with defineTelemetrySchema", () => {
		telemetry.typedMetrics.counter("inno_http_api_requests_total").add(2);
		telemetry.typedMetrics.histogram("inno_http_api_duration_ms").record(18.5);
		const snap = metricsSnapshot();
		expect(snap.counters.inno_http_api_requests_total).toBe(2);
		expect(snap.summaries.inno_http_api_duration_ms).toEqual({
			count: 1,
			sum: 18.5,
			max: 18.5,
		});
	});

	it("records spans, propagates traceId/spanId to logger context, and captures errors", async () => {
		let seenTraceId: string | undefined;
		let seenSpanId: string | undefined;

		const syncVal = timed("inno_sync_op_ms", () => 42);
		expect(syncVal).toBe(42);

		const asyncVal = await timedAsync("inno_async_op_ms", async () => {
			const ctx = getLogContext();
			seenTraceId = ctx?.traceId;
			seenSpanId = ctx?.spanId;
			return "ok";
		});
		expect(asyncVal).toBe("ok");
		expect(seenTraceId).toMatch(/^[0-9a-f]{32}$/);
		expect(seenSpanId).toMatch(/^[0-9a-f]{16}$/);

		await expect(
			timedAsync("inno_failing_op_ms", async () => {
				throw new Error("boom");
			}),
		).rejects.toThrow("boom");

		const spans = recentSpans(10);
		expect(spans).toHaveLength(2);
		expect(spans[0].name).toBe("inno_async_op_ms");
		expect(spans[0].status).toEqual({ status: "ok" });
		expect(spans[1].name).toBe("inno_failing_op_ms");
		expect(spans[1].status).toEqual({ status: "error", error: { name: "Error", message: "boom" } });
		expect(metricsSnapshot().summaries.inno_sync_op_ms.count).toBe(1);
		expect(metricsSnapshot().summaries.inno_failing_op_ms.count).toBe(1);
	});

	it("renders valid Prometheus exposition text", () => {
		incCounter("inno_turns_completed_total", 7);
		setGauge("inno_workers_ready", 2);
		observeMs("inno_http_api_duration_ms", 10);

		const text = renderPrometheus();
		expect(text).toContain("# TYPE inno_turns_completed_total counter\ninno_turns_completed_total 7");
		expect(text).toContain("# TYPE inno_workers_ready gauge\ninno_workers_ready 2");
		expect(text).toContain("# TYPE inno_http_api_duration_ms summary\ninno_http_api_duration_ms_count 1");
	});

	it("inherits active traceId and parentId from AsyncLocalStorage across nested/IPC spans", async () => {
		const inheritedTraceId = "0123456789abcdef0123456789abcdef";
		const inheritedSpanId = "fedcba9876543210";
		let childTraceId: string | undefined;
		let childSpanId: string | undefined;

		await runWithLogContext({ requestId: "req-42", traceId: inheritedTraceId, spanId: inheritedSpanId }, async () => {
			await telemetry.startSpan({ name: "agent.turn", attributes: { sessionId: "sess-1" } }, async () => {
				const ctx = getLogContext();
				childTraceId = ctx?.traceId;
				childSpanId = ctx?.spanId;
				expect(ctx?.requestId).toBe("req-42");
			});
		});

		expect(childTraceId).toBe(inheritedTraceId);
		expect(childSpanId).toMatch(/^[0-9a-f]{16}$/);
		expect(childSpanId).not.toBe(inheritedSpanId);

		const [span] = recentSpans(1);
		expect(span.name).toBe("agent.turn");
		expect(span.traceId).toBe(inheritedTraceId);
		expect(span.parentId).toBe(inheritedSpanId);
	});
});
