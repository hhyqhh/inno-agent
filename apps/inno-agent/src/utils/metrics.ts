/**
 * Zero-dependency in-process runtime metrics.
 *
 * Tracks monotonic counters, point-in-time gauges, and duration summaries
 * (count / sum / max in milliseconds). Exposed as JSON inside
 * `GET /api/diagnostics` and optionally as Prometheus exposition text via
 * `GET /api/diagnostics?format=prometheus`.
 */

export interface MetricSummary {
	count: number;
	sum: number;
	max: number;
}

export interface MetricsSnapshot {
	counters: Record<string, number>;
	gauges: Record<string, number>;
	summaries: Record<string, MetricSummary>;
}

const counters = new Map<string, number>();
const gauges = new Map<string, number>();
const summaries = new Map<string, MetricSummary>();

export function incCounter(name: string, by = 1): void {
	if (!Number.isFinite(by) || by < 0) return;
	counters.set(name, (counters.get(name) ?? 0) + by);
}

export function setGauge(name: string, value: number): void {
	if (!Number.isFinite(value)) return;
	gauges.set(name, value);
}

/** Record a single duration sample in milliseconds. */
export function observeMs(name: string, ms: number): void {
	if (!Number.isFinite(ms) || ms < 0) return;
	const current = summaries.get(name) ?? { count: 0, sum: 0, max: 0 };
	current.count += 1;
	current.sum += ms;
	current.max = Math.max(current.max, ms);
	summaries.set(name, current);
}

/** Measure a synchronous operation in milliseconds. */
export function timed<T>(name: string, operation: () => T): T {
	const start = performance.now();
	try {
		return operation();
	} finally {
		observeMs(name, performance.now() - start);
	}
}

/** Measure an async operation in milliseconds. */
export async function timedAsync<T>(name: string, operation: () => Promise<T>): Promise<T> {
	const start = performance.now();
	try {
		return await operation();
	} finally {
		observeMs(name, performance.now() - start);
	}
}

export function metricsSnapshot(): MetricsSnapshot {
	const summaryCopy: Record<string, MetricSummary> = {};
	for (const [name, s] of summaries) {
		summaryCopy[name] = {
			count: s.count,
			sum: Math.round(s.sum * 1000) / 1000,
			max: Math.round(s.max * 1000) / 1000,
		};
	}
	return {
		counters: Object.fromEntries(counters),
		gauges: Object.fromEntries(gauges),
		summaries: summaryCopy,
	};
}

export function renderPrometheus(): string {
	const lines: string[] = [];
	for (const [name, value] of counters) {
		lines.push(`# TYPE ${name} counter`, `${name} ${value}`);
	}
	for (const [name, value] of gauges) {
		lines.push(`# TYPE ${name} gauge`, `${name} ${value}`);
	}
	for (const [name, s] of summaries) {
		lines.push(
			`# TYPE ${name} summary`,
			`${name}_count ${s.count}`,
			`${name}_sum ${s.sum.toFixed(3)}`,
			`${name}_max ${s.max.toFixed(3)}`,
		);
	}
	return lines.length > 0 ? `${lines.join("\n")}\n` : "";
}

export function resetMetricsForTests(): void {
	counters.clear();
	gauges.clear();
	summaries.clear();
}
