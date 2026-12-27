/**
 * Local in-process `@earendil-works/pi-telemetry` adapter for Inno Agent.
 *
 * Implements the vendor-neutral `TelemetryContext` and `TelemetryMetrics`
 * contracts from `@earendil-works/pi-telemetry` without requiring an external
 * collector:
 * - Records counters, gauges, and duration histograms for `/api/diagnostics`
 *   (both JSON snapshot and Prometheus exposition text).
 * - Maintains a bounded ring buffer of settled `StoredSpan` snapshots.
 * - Correlates active span `traceId` / `spanId` into `logger.ts`'s
 *   AsyncLocalStorage `LogContext` so `server-YYYY-MM-DD.log` lines carry trace
 *   IDs automatically.
 */
import { randomBytes } from "node:crypto";
import {
	createTypedMetrics,
	defineTelemetrySchema,
	type HistogramOptions,
	type InstrumentOptions,
	type SpanAttributes,
	type SpanLink,
	type SpanOptions,
	type SpanStatus,
	type StoredSpan,
	type TelemetryContext,
	type TelemetryCounter,
	type TelemetryHistogram,
	type TelemetryMetrics,
	type TelemetrySpan,
	type TelemetryUpDownCounter,
} from "@earendil-works/pi-telemetry";
import { getLogContext, runWithLogContext } from "../logger.js";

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

/**
 * Typed telemetry schema for Inno Agent core runtime instruments & spans.
 */
export const INNO_TELEMETRY_SCHEMA = defineTelemetrySchema({
	version: 1,
	spans: {
		"http.request": {
			description: "Inbound HTTP API request",
			parents: { kind: "root_or_external" },
			startAttributes: {
				method: { type: "string", description: "HTTP method", required: false, cardinality: "low" },
				path: { type: "string", description: "Route path", required: false, cardinality: "low" },
			},
			endAttributes: {
				status: { type: "number", description: "HTTP status code", cardinality: "low" },
			},
			status: { default: "ok", errorWhen: "HTTP status >= 500 or uncaught exception" },
		},
		"mcp.tool.execute": {
			description: "MCP tool invocation",
			parents: { kind: "any" },
			startAttributes: {
				tool: { type: "string", description: "MCP tool name", required: false, cardinality: "low" },
			},
			endAttributes: {},
			status: { default: "ok", errorWhen: "Tool execution throws" },
		},
		"agent.turn": {
			description: "Agent session prompt turn execution",
			parents: { kind: "any" },
			startAttributes: {
				sessionId: { type: "string", description: "Session identifier", required: false, cardinality: "high" },
				turnId: { type: "string", description: "Turn identifier", required: false, cardinality: "high" },
			},
			endAttributes: {},
			status: { default: "ok", errorWhen: "Turn execution throws" },
		},
		"scheduler.job": {
			description: "Scheduled or manual job execution",
			parents: { kind: "any" },
			startAttributes: {
				jobId: { type: "string", description: "Job identifier", required: false, cardinality: "low" },
				trigger: { type: "string", description: "Trigger source", required: false, cardinality: "low" },
			},
			endAttributes: {},
			status: { default: "ok", errorWhen: "Job execution throws" },
		},
		"channel.turn": {
			description: "Inbound IM channel message turn",
			parents: { kind: "any" },
			startAttributes: {
				channel: { type: "string", description: "Channel name", required: false, cardinality: "low" },
				runId: { type: "string", description: "Channel run identifier", required: false, cardinality: "high" },
			},
			endAttributes: {},
			status: { default: "ok", errorWhen: "Channel dispatch throws" },
		},
	},
	metrics: {
		inno_http_api_requests_total: {
			kind: "counter",
			description: "Total HTTP API requests",
			attributes: {},
		},
		inno_http_api_errors_total: {
			kind: "counter",
			description: "Total HTTP API 5xx error responses",
			attributes: {},
		},
		inno_http_api_duration_ms: {
			kind: "histogram",
			unit: "ms",
			description: "HTTP API request duration in milliseconds",
			attributes: {},
		},
		inno_mcp_tool_calls_total: {
			kind: "counter",
			description: "Total MCP tool calls",
			attributes: {},
		},
		inno_mcp_tool_errors_total: {
			kind: "counter",
			description: "Total MCP tool call errors",
			attributes: {},
		},
		inno_mcp_tool_duration_ms: {
			kind: "histogram",
			unit: "ms",
			description: "MCP tool execution duration in milliseconds",
			attributes: {},
		},
	},
});

const MAX_STORED_SPANS = 200;

function randomHex(bytes: number): string {
	return randomBytes(bytes).toString("hex");
}

function formatSpanError(err: unknown): { name: string; message: string } {
	if (err instanceof Error) {
		return { name: err.name || "Error", message: err.message };
	}
	return { name: "Error", message: String(err) };
}

class LocalTelemetryMetrics implements TelemetryMetrics {
	private readonly counters = new Map<string, number>();
	private readonly gauges = new Map<string, number>();
	private readonly summaries = new Map<string, MetricSummary>();

	counter(name: string, _options?: InstrumentOptions): TelemetryCounter {
		return {
			add: (value: number) => {
				if (!Number.isFinite(value) || value < 0) return;
				this.counters.set(name, (this.counters.get(name) ?? 0) + value);
			},
		};
	}

	upDownCounter(name: string, _options?: InstrumentOptions): TelemetryUpDownCounter {
		return {
			add: (value: number) => {
				if (!Number.isFinite(value)) return;
				this.gauges.set(name, (this.gauges.get(name) ?? 0) + value);
			},
		};
	}

	histogram(name: string, _options?: HistogramOptions): TelemetryHistogram {
		return {
			record: (value: number) => {
				if (!Number.isFinite(value) || value < 0) return;
				const current = this.summaries.get(name) ?? { count: 0, sum: 0, max: 0 };
				current.count += 1;
				current.sum += value;
				current.max = Math.max(current.max, value);
				this.summaries.set(name, current);
			},
		};
	}

	setGauge(name: string, value: number): void {
		if (!Number.isFinite(value)) return;
		this.gauges.set(name, value);
	}

	snapshot(): MetricsSnapshot {
		const summaryCopy: Record<string, MetricSummary> = {};
		for (const [name, s] of this.summaries) {
			summaryCopy[name] = {
				count: s.count,
				sum: Math.round(s.sum * 1000) / 1000,
				max: Math.round(s.max * 1000) / 1000,
			};
		}
		return {
			counters: Object.fromEntries(this.counters),
			gauges: Object.fromEntries(this.gauges),
			summaries: summaryCopy,
		};
	}

	renderPrometheus(): string {
		const lines: string[] = [];
		for (const [name, value] of this.counters) {
			lines.push(`# TYPE ${name} counter`, `${name} ${value}`);
		}
		for (const [name, value] of this.gauges) {
			lines.push(`# TYPE ${name} gauge`, `${name} ${value}`);
		}
		for (const [name, s] of this.summaries) {
			lines.push(
				`# TYPE ${name} summary`,
				`${name}_count ${s.count}`,
				`${name}_sum ${s.sum.toFixed(3)}`,
				`${name}_max ${s.max.toFixed(3)}`,
			);
		}
		return lines.length > 0 ? `${lines.join("\n")}\n` : "";
	}

	reset(): void {
		this.counters.clear();
		this.gauges.clear();
		this.summaries.clear();
	}
}

class LocalTelemetryAdapter implements TelemetryContext {
	readonly metrics = new LocalTelemetryMetrics();
	readonly typedMetrics = createTypedMetrics(this.metrics, [INNO_TELEMETRY_SCHEMA]);
	private readonly spans: StoredSpan[] = [];

	private recordSpan(span: StoredSpan): void {
		if (this.spans.length >= MAX_STORED_SPANS) {
			this.spans.shift();
		}
		this.spans.push(span);
	}

	private createSpanContext(traceId: string, parentId?: string): TelemetryContext {
		return {
			metrics: this.metrics,
			startSpan: <T>(options: SpanOptions, callback: (span: TelemetrySpan) => T | Promise<T>) =>
				this.runSpan(options, callback, traceId, parentId),
		};
	}

	private async runSpan<T>(
		options: SpanOptions,
		callback: (span: TelemetrySpan) => T | Promise<T>,
		inheritedTraceId?: string,
		parentId?: string,
	): Promise<T> {
		const traceId = inheritedTraceId ?? randomHex(16);
		const id = randomHex(8);
		const startedMs = Date.now();
		const startedPerf = performance.now();
		const attributes: SpanAttributes = { ...(options.attributes ?? {}) };
		const events: Array<{ readonly name: string; readonly timeMs: number; readonly attributes: SpanAttributes }> = [];
		const links: Array<{ readonly traceId: string; readonly spanId: string; readonly attributes?: SpanAttributes }> = [];
		let status: SpanStatus = { status: "ok" };

		const childContext = this.createSpanContext(traceId, id);
		const span: TelemetrySpan = {
			metrics: this.metrics,
			startSpan: childContext.startSpan,
			addLink: (_link: SpanLink) => {
				// Links between local spans are accepted per contract.
			},
			addEvent: (name: string, attrs?: SpanAttributes) => {
				events.push({
					name,
					timeMs: Math.round((performance.now() - startedPerf) * 1000) / 1000,
					attributes: { ...(attrs ?? {}) },
				});
			},
			setAttributes: (attrs: SpanAttributes) => {
				Object.assign(attributes, attrs);
			},
			setStatus: (next: SpanStatus) => {
				status = next;
			},
		};

		try {
			return await runWithLogContext({ traceId, spanId: id }, () => callback(span));
		} catch (err) {
			status = { status: "error", error: formatSpanError(err) };
			throw err;
		} finally {
			const endedMs = startedMs + (performance.now() - startedPerf);
			this.recordSpan({
				id,
				traceId,
				...(parentId ? { parentId } : {}),
				name: options.name,
				startedMs,
				endedMs,
				attributes,
				events,
				links,
				status,
			});
		}
	}

	startSpan<T>(options: SpanOptions, callback: (span: TelemetrySpan) => T | Promise<T>): Promise<T> {
		// Inherit active traceId/spanId from AsyncLocalStorage so nested spans and
		// worker IPC turns stay correlated under the same trace.
		const active = getLogContext();
		return this.runSpan(options, callback, active?.traceId, active?.spanId);
	}

	recentSpans(limit = 20): StoredSpan[] {
		if (limit <= 0) return [];
		return this.spans.slice(-limit);
	}

	reset(): void {
		this.metrics.reset();
		this.spans.length = 0;
	}
}

export const telemetry = new LocalTelemetryAdapter();

export function incCounter(name: string, by = 1): void {
	telemetry.metrics.counter(name).add(by);
}

export function setGauge(name: string, value: number): void {
	telemetry.metrics.setGauge(name, value);
}

/** Record a single duration sample in milliseconds. */
export function observeMs(name: string, ms: number): void {
	telemetry.metrics.histogram(name, { unit: "ms" }).record(ms);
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

/** Measure an async operation in milliseconds and record a local telemetry span. */
export async function timedAsync<T>(name: string, operation: () => Promise<T>): Promise<T> {
	const start = performance.now();
	try {
		return await telemetry.startSpan({ name }, () => operation());
	} finally {
		observeMs(name, performance.now() - start);
	}
}

export function metricsSnapshot(): MetricsSnapshot {
	return telemetry.metrics.snapshot();
}

export function recentSpans(limit = 20): StoredSpan[] {
	return telemetry.recentSpans(limit);
}

export function renderPrometheus(): string {
	return telemetry.metrics.renderPrometheus();
}

export function resetTelemetryForTests(): void {
	telemetry.reset();
}
