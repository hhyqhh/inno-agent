import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceRegistry } from "../workspace/workspace-registry.js";
import type { RunRecordStore } from "./run-record-store.js";

const mockCreate = vi.hoisted(() => vi.fn());
vi.mock("./local-pty-backend.js", () => ({
	localPtyBackend: { create: mockCreate },
}));

import { TerminalSessionManager } from "./terminal-session-manager.js";

function makeFakePty(id: string) {
	const exitHandlers = new Set<(e: { exitCode: number; signal?: number }) => void>();
	return {
		id,
		pty: {} as never,
		write: vi.fn(),
		resize: vi.fn(),
		onData: vi.fn(() => () => {}),
		onExit: vi.fn((cb: (e: { exitCode: number; signal?: number }) => void) => {
			exitHandlers.add(cb);
			return () => exitHandlers.delete(cb);
		}),
		kill: vi.fn(() => {
			for (const cb of exitHandlers) cb({ exitCode: 0 });
		}),
	};
}

describe("TerminalSessionManager caps and idle reaping", () => {
	let seq = 0;
	let manager: TerminalSessionManager;
	const registry = { resolveWorkspaceDirByIdAsync: vi.fn(async () => "/tmp") } as unknown as WorkspaceRegistry;
	const runs = {
		start: vi.fn((input) => ({ id: `run_${++seq}`, ...input, startedAt: new Date().toISOString(), logPath: `/tmp/run_${seq}.log`, outputBytes: 0 })),
		appendOutput: vi.fn(),
		finish: vi.fn((run) => run),
	} as unknown as RunRecordStore;

	beforeEach(() => {
		vi.useFakeTimers();
		seq = 0;
		mockCreate.mockImplementation(() => makeFakePty(`pty_${++seq}`));
		manager = new TerminalSessionManager(registry, runs, {
			maxPerSession: 2,
			maxGlobal: 3,
			detachedIdleTtlMs: 500,
		});
	});

	afterEach(() => {
		manager.closeAll();
		vi.clearAllTimers();
		vi.useRealTimers();
		vi.clearAllMocks();
	});

	it("enforces global PTY cap across sessions", async () => {
		await manager.createAsync({ sessionId: "s1", workspaceId: "w1", clientTabId: "t1" });
		await manager.createAsync({ sessionId: "s1", workspaceId: "w1", clientTabId: "t2" });
		await manager.createAsync({ sessionId: "s2", workspaceId: "w1", clientTabId: "t1" });
		await expect(manager.createAsync({ sessionId: "s2", workspaceId: "w1", clientTabId: "t2" }))
			.rejects.toThrow(/Too many open terminals globally/);
	});

	it("reaps detached idle PTYs after TTL while keeping attached PTYs alive", async () => {
		const ts = await manager.createAsync({ sessionId: "s1", workspaceId: "w1", clientTabId: "t1" });
		manager.attachClient(ts);
		await vi.advanceTimersByTimeAsync(1_500);
		expect(manager.get(ts.id)).toBeDefined();

		manager.detachClient(ts);
		await vi.advanceTimersByTimeAsync(300);
		manager.touch(ts);
		await vi.advanceTimersByTimeAsync(300);
		expect(manager.get(ts.id)).toBeDefined();

		await vi.advanceTimersByTimeAsync(200);
		expect(manager.get(ts.id)).toBeUndefined();
		expect(ts.pty.kill).toHaveBeenCalledOnce();
	});

	it("defers reaping detached PTY while an active run is in flight", async () => {
		const ts = await manager.createAsync({ sessionId: "s1", workspaceId: "w1", clientTabId: "t1" });
		manager.startRun(ts, "sleep 1");
		await vi.advanceTimersByTimeAsync(600);
		expect(manager.get(ts.id)).toBeDefined();

		manager.finishActiveRun(ts, 0);
		await vi.advanceTimersByTimeAsync(1_000);
		expect(manager.get(ts.id)).toBeUndefined();
	});
});
