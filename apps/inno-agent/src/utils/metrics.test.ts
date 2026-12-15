import { beforeEach, describe, expect, it } from "vitest";
import {
	incCounter,
	metricsSnapshot,
	observeMs,
	renderPrometheus,
	resetMetricsForTests,
	setGauge,
	timed,
	timedAsync,
} from "./metrics.js";

describe("utils/metrics", () => {
	beforeEach(() => {
		resetMetricsForTests();
	});

	it("tracks counters, gauges, and duration summaries", () => {
		incCounter("inno_test_requests_total");
		incCounter("inno_test_requests_total", 3);
		setGauge("inno_test_active_workers", 2);
		observeMs("inno_test_duration_ms", 12.5);
		observeMs("inno_test_duration_ms", 30.25);

		const snap = metricsSnapshot();
		expect(snap.counters.inno_test_requests_total).toBe(4);
		expect(snap.gauges.inno_test_active_workers).toBe(2);
		expect(snap.summaries.inno_test_duration_ms).toEqual({
			count: 2,
			sum: 42.75,
			max: 30.25,
		});
	});

	it("measures sync and async operations even when they throw", async () => {
		expect(timed("inno_sync_ms", () => 42)).toBe(42);
		expect(() => timed("inno_sync_ms", () => { throw new Error("boom"); })).toThrow("boom");

		expect(await timedAsync("inno_async_ms", async () => "ok")).toBe("ok");
		await expect(timedAsync("inno_async_ms", async () => { throw new Error("fail"); })).rejects.toThrow("fail");

		const snap = metricsSnapshot();
		expect(snap.summaries.inno_sync_ms.count).toBe(2);
		expect(snap.summaries.inno_async_ms.count).toBe(2);
	});

	it("renders Prometheus text format cleanly", () => {
		incCounter("inno_turns_total", 5);
		setGauge("inno_workers_active", 1);
		observeMs("inno_rpc_ms", 10);

		const text = renderPrometheus();
		expect(text).toContain("# TYPE inno_turns_total counter\ninno_turns_total 5");
		expect(text).toContain("# TYPE inno_workers_active gauge\ninno_workers_active 1");
		expect(text).toContain("# TYPE inno_rpc_ms summary\ninno_rpc_ms_count 1\ninno_rpc_ms_sum 10.000\ninno_rpc_ms_max 10.000");
	});
});
