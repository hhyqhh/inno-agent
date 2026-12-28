import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildDiagnosticsBundle } from "./diagnostics-bundle.js";
import type { DiagnosticsSnapshot } from "./diagnostics.js";

function makeSnapshot(): DiagnosticsSnapshot {
	return {
		timestamp: "2026-06-09T10:00:00.000Z",
		pid: 1234,
		nodeVersion: "v22.19.0",
		uptimeSec: 42,
		readiness: { ready: true, bootstrapped: true, agentReady: true, eagerBoot: true, executionMode: "worker-pool" },
		memory: { rssBytes: 1, heapUsedBytes: 1, heapTotalBytes: 1, externalBytes: 0 },
		eventLoopDelayMs: { min: 0, mean: 0, p50: 0, p95: 0, p99: 0, max: 0 },
		streams: { activeCount: 0, completedCount: 0, activeSessions: [] },
		bridges: { pendingQuestions: 0, pendingPermissions: 0 },
		workerPool: null,
		mcpHub: null,
		unoSidecar: {
			initialized: false,
			running: false,
			ready: false,
			inFlight: false,
			circuitOpen: false,
			circuitRemainingMs: 0,
			consecutiveStartFailures: 0,
		},
		stateDb: { enabled: true, schemaVersion: 1 },
		turnLedger: { interruptedOnBootCount: 0, countsByStatus: {}, recentInterrupted: [] },
		metrics: { counters: {}, gauges: {}, summaries: {} },
	};
}

describe("diagnostics-bundle", () => {
	const tempDirs: string[] = [];

	function makeDir(): string {
		const dir = mkdtempSync(join(tmpdir(), "inno-diag-bundle-"));
		tempDirs.push(dir);
		return dir;
	}

	afterEach(() => {
		for (const dir of tempDirs.splice(0)) {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("bundles recent server/channels/electron logs, strips config keys, and scrubs secrets", async () => {
		const logDir = makeDir();
		writeFileSync(join(logDir, "server-2026-06-09.log"), "info ok sk-ant-api03-supersecretvalue123456\n");
		writeFileSync(join(logDir, "channels-2026-06-08.log"), "feishu reconnect /Users/alice/tmp\n");
		writeFileSync(join(logDir, "electron-2026-06-07.log"), "window ready Bearer tok_abc123456789\n");
		writeFileSync(join(logDir, "server-2026-06-01.log"), "too old\n");
		writeFileSync(join(logDir, "random.txt"), "ignored\n");

		const { fileName, jsonText, bundle } = await buildDiagnosticsBundle({
			logDir,
			diagnostics: makeSnapshot(),
			config: {
				defaultProvider: "anthropic",
				defaultModel: "claude-sonnet-4-6",
				providers: {
					anthropic: {
						baseUrl: "https://api.anthropic.com",
						api: "anthropic-messages",
						apiKey: "sk-ant-raw-config-secret-do-not-export",
						models: [{ id: "claude-sonnet-4-6", name: "Claude", reasoning: true, input: ["text"], contextWindow: 200000, maxTokens: 8192 }],
					},
				},
			},
			clientLogs: [
				{ time: "2026-06-09T09:59:00.000Z", level: "error", scope: "markdown", message: "boom with Bearer client_tok_987654321" },
			],
			days: 3,
			now: () => new Date("2026-06-09T10:00:00.000Z"),
			homeDir: "/Users/alice",
		});

		expect(fileName).toBe("inno-agent-diagnostics-2026-06-09.json");
		expect(bundle.logs.map((l) => l.fileName).sort()).toEqual([
			"channels-2026-06-08.log",
			"electron-2026-06-07.log",
			"server-2026-06-09.log",
		]);
		expect(jsonText).not.toContain("sk-ant-api03-supersecretvalue123456");
		expect(jsonText).not.toContain("sk-ant-raw-config-secret-do-not-export");
		expect(jsonText).not.toContain("tok_abc123456789");
		expect(jsonText).not.toContain("client_tok_987654321");
		expect(jsonText).not.toContain("/Users/alice");
		expect(bundle.configSummary.providers).toEqual([{ id: "anthropic", api: "anthropic-messages", modelCount: 1 }]);
		expect(bundle.clientLogs).toHaveLength(1);
		expect(bundle.clientLogs[0].message).toContain("Bearer [REDACTED]");
	});
});
