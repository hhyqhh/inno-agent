import type { ImageContent } from "@earendil-works/pi-ai";
import { cancelWorkerSteer, sendWorkerMessage, steerWorkerTurn } from "../worker-pool-ipc.js";
import { DEFAULT_STEER_TIMEOUT_MS, type WorkerRecord } from "../worker-pool-types.js";

type TurnTarget =
	| { kind: "pending"; controller: AbortController }
	| { kind: "active"; worker: WorkerRecord };

/** Routes control requests from acquisition through dispatch, completion or worker exit. */
export class TurnController {
	private readonly targets = new Map<string, TurnTarget>();

	constructor(private readonly steerTimeoutMs = DEFAULT_STEER_TIMEOUT_MS) {}

	readonly registerPending = (turnId: string, controller: AbortController): void => {
		this.targets.set(turnId, { kind: "pending", controller });
	};

	readonly clearPending = (turnId: string): void => {
		if (this.targets.get(turnId)?.kind === "pending") this.targets.delete(turnId);
	};

	readonly activate = (turnId: string, worker: WorkerRecord): void => {
		this.targets.set(turnId, { kind: "active", worker });
	};

	readonly clearActive = (turnId: string): void => {
		if (this.targets.get(turnId)?.kind === "active") this.targets.delete(turnId);
	};

	private activeWorker(turnId: string): WorkerRecord | undefined {
		const target = this.targets.get(turnId);
		if (target?.kind !== "active") return undefined;
		const { worker } = target;
		return !worker.exited && worker.activeTurn?.turnId === turnId ? worker : undefined;
	}

	private activeTurnId(sessionId: string): string | undefined {
		for (const [turnId, target] of this.targets) {
			if (target.kind === "active" && target.worker.activeTurn?.sessionId === sessionId) return turnId;
		}
		return undefined;
	}

	hasActiveTurn(sessionId: string): boolean {
		return this.activeTurnId(sessionId) !== undefined;
	}

	abort(turnId: string): boolean {
		const target = this.targets.get(turnId);
		if (target?.kind === "pending") {
			// The pool removes its waiter synchronously via this same signal.
			target.controller.abort("cancelled");
			return true;
		}
		return this.abortActive(turnId, "cancelled");
	}

	abortJob(sessionId: string): boolean {
		const turnId = this.activeTurnId(sessionId);
		return turnId !== undefined && this.abortActive(turnId, "job_aborted");
	}

	private abortActive(turnId: string, reason: "cancelled" | "job_aborted"): boolean {
		const worker = this.activeWorker(turnId);
		if (!worker?.activeTurn) return false;
		worker.activeTurn.abortController.abort(reason === "cancelled" ? "turn_aborted" : reason);
		sendWorkerMessage(worker, { type: "turn:abort", turnId, reason });
		return true;
	}

	async steer(turnId: string, prompt: string, images?: ImageContent[], attachmentContext?: string, steerId?: string): Promise<boolean> {
		const worker = this.activeWorker(turnId);
		if (!worker) return false;
		return steerWorkerTurn(worker, turnId, prompt, this.steerTimeoutMs, images, attachmentContext, steerId);
	}

	async cancelSteer(turnId: string, steerId: string): Promise<boolean> {
		const worker = this.activeWorker(turnId);
		if (!worker) return false;
		return cancelWorkerSteer(worker, turnId, steerId, this.steerTimeoutMs);
	}
}
