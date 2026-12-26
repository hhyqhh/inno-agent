import { monitorEventLoopDelay } from "node:perf_hooks";
import type { AgentExecutorStats, ExecutionMode } from "../agent/executor.js";
import type { PermissionBridge } from "../agent/permission-bridge.js";
import type { QuestionBridge } from "../agent/question-bridge.js";
import type { StreamRegistry } from "../chat/stream-registry.js";
import type { McpHubDiagnostics } from "../mcp/mcp-hub.js";
import type { UnoSidecarDiagnostics } from "../office/uno-sidecar.js";
import type { StateDb } from "../storage/state-db.js";
import { metricsSnapshot, type MetricsSnapshot } from "../telemetry/local-telemetry.js";

export interface EventLoopDelaySnapshot {
	min: number;
	mean: number;
	p50: number;
	p95: number;
	p99: number;
	max: number;
}

export interface ReadinessSnapshot {
	ready: boolean;
	bootstrapped: boolean;
	agentReady: boolean;
	eagerBoot: boolean;
	executionMode: ExecutionMode;
	bootstrapError?: string;
	agentError?: string;
}

export interface DiagnosticsSnapshot {
	timestamp: string;
	pid: number;
	nodeVersion: string;
	uptimeSec: number;
	readiness: ReadinessSnapshot;
	memory: {
		rssBytes: number;
		heapUsedBytes: number;
		heapTotalBytes: number;
		externalBytes: number;
	};
	eventLoopDelayMs: EventLoopDelaySnapshot;
	streams: {
		activeCount: number;
		completedCount: number;
		activeSessions: Array<{
			sessionId: string;
			turnId: string;
			status: string;
			createdAt: string;
		}>;
	};
	bridges: {
		pendingQuestions: number;
		pendingPermissions: number;
	};
	workerPool: AgentExecutorStats | null;
	mcpHub: McpHubDiagnostics | null;
	unoSidecar: UnoSidecarDiagnostics;
	stateDb: {
		enabled: boolean;
		schemaVersion: number;
	};
	turnLedger: {
		interruptedOnBootCount: number;
		countsByStatus: Record<string, number>;
		recentInterrupted: Array<{
			turnId: string;
			sessionId: string;
			createdAt: string;
			finishedAt?: string;
			terminalReason?: string;
			pendingQuestionId?: string;
		}>;
	};
	metrics: MetricsSnapshot;
}

function nsToMs(ns: number): number {
	if (!Number.isFinite(ns) || ns < 0) return 0;
	return Math.round((ns / 1e6) * 100) / 100;
}

/**
 * Wrapper around `perf_hooks.monitorEventLoopDelay()` with clean `start()` /
 * `stop()` lifecycle so server apps and integration tests never leak timers.
 */
export class EventLoopDelayMonitor {
	private histogram: ReturnType<typeof monitorEventLoopDelay> | null = null;
	private enabled = false;

	constructor(private readonly resolutionMs = 20) {}

	start(): void {
		if (this.enabled) return;
		this.histogram = monitorEventLoopDelay({ resolution: this.resolutionMs });
		this.histogram.enable();
		this.enabled = true;
	}

	stop(): void {
		if (!this.enabled || !this.histogram) return;
		this.histogram.disable();
		this.histogram = null;
		this.enabled = false;
	}

	snapshot(): EventLoopDelaySnapshot {
		if (!this.histogram) {
			return { min: 0, mean: 0, p50: 0, p95: 0, p99: 0, max: 0 };
		}
		return {
			min: nsToMs(this.histogram.min),
			mean: nsToMs(this.histogram.mean),
			p50: nsToMs(this.histogram.percentile(50)),
			p95: nsToMs(this.histogram.percentile(95)),
			p99: nsToMs(this.histogram.percentile(99)),
			max: nsToMs(this.histogram.max),
		};
	}
}

export function buildDiagnosticsSnapshot(input: {
	readiness: ReadinessSnapshot;
	eventLoopMonitor: EventLoopDelayMonitor;
	streamRegistry: StreamRegistry;
	questionBridge: QuestionBridge;
	permissionBridge: PermissionBridge;
	workerPoolStats: AgentExecutorStats | null;
	mcpHub?: McpHubDiagnostics | null;
	unoSidecar: UnoSidecarDiagnostics;
	stateDb?: StateDb | null;
	interruptedOnBootCount?: number;
}): DiagnosticsSnapshot {
	const mem = process.memoryUsage();
	const activeStreams = input.streamRegistry.listActive();
	const db = input.stateDb && !input.stateDb.isClosed() ? input.stateDb : null;
	let countsByStatus: Record<string, number> = {};
	let recentInterrupted: DiagnosticsSnapshot["turnLedger"]["recentInterrupted"] = [];
	let schemaVersion = 0;
	if (db) {
		try {
			schemaVersion = db.getSchemaVersion();
			countsByStatus = db.getTurnStatusCounts();
			recentInterrupted = db.listRecentInterruptedTurns(10).map((row) => ({
				turnId: row.turnId,
				sessionId: row.sessionId,
				createdAt: row.createdAt,
				...(row.finishedAt ? { finishedAt: row.finishedAt } : {}),
				...(row.terminalReason ? { terminalReason: row.terminalReason } : {}),
				...(row.pendingQuestionId ? { pendingQuestionId: row.pendingQuestionId } : {}),
			}));
		} catch {
			// Diagnostics must never throw if DB is closing.
		}
	}
	return {
		timestamp: new Date().toISOString(),
		pid: process.pid,
		nodeVersion: process.version,
		uptimeSec: Math.round(process.uptime() * 10) / 10,
		readiness: input.readiness,
		memory: {
			rssBytes: mem.rss,
			heapUsedBytes: mem.heapUsed,
			heapTotalBytes: mem.heapTotal,
			externalBytes: mem.external,
		},
		eventLoopDelayMs: input.eventLoopMonitor.snapshot(),
		streams: {
			activeCount: activeStreams.length,
			completedCount: input.streamRegistry.listCompleted().length,
			activeSessions: activeStreams.map((state) => ({
				sessionId: state.sessionId,
				turnId: state.turnId,
				status: state.status,
				createdAt: state.createdAt,
			})),
		},
		bridges: {
			pendingQuestions: input.questionBridge.listPending().length,
			pendingPermissions: input.permissionBridge.listPending().length,
		},
		workerPool: input.workerPoolStats,
		mcpHub: input.mcpHub ?? null,
		unoSidecar: input.unoSidecar,
		stateDb: {
			enabled: Boolean(db),
			schemaVersion,
		},
		turnLedger: {
			interruptedOnBootCount: input.interruptedOnBootCount ?? 0,
			countsByStatus,
			recentInterrupted,
		},
		metrics: metricsSnapshot(),
	};
}
