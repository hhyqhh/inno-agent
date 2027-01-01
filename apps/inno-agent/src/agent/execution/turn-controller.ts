import type { ImageContent } from "@earendil-works/pi-ai";
import { DEFAULT_STEER_TIMEOUT_MS, type WorkerRecord } from "../worker/worker-types.js";

type TurnTarget =
	| { kind: "pending"; sessionId: string; controller: AbortController }
	| { kind: "active"; worker: WorkerRecord };

/** Routes control requests from acquisition through dispatch, completion or worker exit. */
export class TurnController {
	private readonly targets = new Map<string, TurnTarget>();

	constructor(private readonly steerTimeoutMs = DEFAULT_STEER_TIMEOUT_MS) {}

	readonly registerPending = (turnId: string, controller: AbortController, sessionId = ""): void => {
		this.targets.set(turnId, { kind: "pending", sessionId, controller });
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

	workerForSession(sessionId: string): WorkerRecord | undefined {
		const turnId = this.activeTurnId(sessionId);
		return turnId === undefined ? undefined : this.activeWorker(turnId);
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
		if (!sessionId) return false;
		let aborted = false;
		for (const target of this.targets.values()) {
			if (target.kind === "pending" && target.sessionId === sessionId && !target.controller.signal.aborted) {
				target.controller.abort("job_aborted");
				aborted = true;
			}
		}
		const turnId = this.activeTurnId(sessionId);
		if (turnId !== undefined && this.abortActive(turnId, "job_aborted")) {
			aborted = true;
		}
		return aborted;
	}

	private abortActive(turnId: string, reason: "cancelled" | "job_aborted"): boolean {
		return this.activeWorker(turnId)?.abort(turnId, reason) ?? false;
	}

	async steer(turnId: string, prompt: string, images?: ImageContent[], attachmentContext?: string, steerId?: string): Promise<boolean> {
		const worker = this.activeWorker(turnId);
		if (!worker) return false;
		return worker.steer(turnId, prompt, this.steerTimeoutMs, images, attachmentContext, steerId);
	}

	async cancelSteer(turnId: string, steerId: string): Promise<boolean> {
		const worker = this.activeWorker(turnId);
		if (!worker) return false;
		return worker.cancelSteer(turnId, steerId, this.steerTimeoutMs);
	}
}
