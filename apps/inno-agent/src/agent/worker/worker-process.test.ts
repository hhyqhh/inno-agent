import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { normalizeConfig } from "../../config.js";
import type { RuntimePaths } from "../../runtime.js";
import { PermissionBridge } from "../permission-bridge.js";
import { QuestionBridge } from "../question-bridge.js";

const mockState = vi.hoisted(() => ({
	child: null as (EventEmitter & {
		pid: number;
		connected: boolean;
		send: ReturnType<typeof vi.fn>;
		kill: ReturnType<typeof vi.fn>;
	}) | null,
}));

vi.mock("node:child_process", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:child_process")>();
	return {
		...actual,
		fork: () => mockState.child,
	};
});

import { WorkerProcess } from "./worker-process.js";

describe("WorkerProcess.terminate", () => {
	afterEach(() => {
		vi.useRealTimers();
		mockState.child = null;
	});

	it("kills a disconnected worker immediately instead of waiting full shutdownGraceMs", async () => {
		vi.useFakeTimers();
		const child = Object.assign(new EventEmitter(), {
			pid: 0,
			connected: false,
			send: vi.fn(() => true),
			kill: vi.fn(() => true),
		});
		mockState.child = child;

		const proc = new WorkerProcess({
			id: "w-disconnected",
			workerEntryPath: "/virtual/worker.js",
			maxOldSpaceMb: 256,
			readyTimeoutMs: 5_000,
			shutdownGraceMs: 2_000,
			config: normalizeConfig({}),
			paths: { dataDir: "/tmp", configPath: "/tmp/config.json" } as RuntimePaths,
			sandbox: false,
			disableLocalMcp: true,
			messageHost: {
				cacheSessionContextUsage: vi.fn(),
				qBridge: new QuestionBridge(),
				pBridge: new PermissionBridge(),
				hostRpc: vi.fn(async () => ({})),
			},
			exitHost: {
				isShuttingDown: () => false,
				removeWorker: vi.fn(),
				recordUnexpectedExit: vi.fn(),
				onAfterUnexpectedExit: vi.fn(),
			},
		});

		let resolved = false;
		const stopPromise = proc.terminate("stale_recycle").then(() => {
			resolved = true;
		});

		expect(child.send).not.toHaveBeenCalled();
		expect(child.kill).toHaveBeenCalledWith("SIGKILL");

		await vi.advanceTimersByTimeAsync(249);
		expect(resolved).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		await stopPromise;
		expect(resolved).toBe(true);
	});
});
