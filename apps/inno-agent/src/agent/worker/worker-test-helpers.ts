import type { WorkerRecord } from "../worker-pool-types.js";

function unexpected(): never {
	throw new Error("Unexpected worker operation");
}

/** Pool tests supply only the operations they expect to reach. */
export function fakeWorker(id: string, overrides: Partial<WorkerRecord> = {}): WorkerRecord {
	return {
		id,
		connected: true,
		ready: true,
		busy: false,
		activeLane: null,
		stale: false,
		lastSessionId: null,
		lastUsedAt: 0,
		idleTimer: null,
		activeTurn: null,
		exited: false,
		waitForReady: async () => {},
		runTurn: unexpected,
		abort: unexpected,
		steer: unexpected,
		cancelSteer: unexpected,
		sessionOp: unexpected,
		syncConfig: unexpected,
		subagentRpc: unexpected,
		terminate: unexpected,
		...overrides,
	};
}
