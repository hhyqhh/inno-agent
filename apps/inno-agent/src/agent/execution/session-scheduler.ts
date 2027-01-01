import { AsyncLocalStorage } from "node:async_hooks";
import { createPromptQueue, type SerialPromptQueue } from "../prompt-queue.js";

/** Owns per-session serialization and draining independently of worker capacity. */
export class SessionScheduler {
	private readonly queues = new Map<string, SerialPromptQueue>();
	private readonly inFlight = new Map<string, Set<Promise<unknown>>>();
	private readonly quiesceDepth = new Map<string, number>();
	private readonly executingTurn = new AsyncLocalStorage<string>();

	enqueueTurn<T>(sessionId: string, run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
		this.assertWritable(sessionId);
		// Rescue writes in onFinish must not queue behind the turn awaiting them.
		return this.enqueue(sessionId, () => this.executingTurn.run(sessionId, run), signal);
	}

	isInsideTurn(sessionId: string): boolean {
		return this.executingTurn.getStore() === sessionId;
	}

	enqueue<T>(sessionId: string, run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
		let queue = this.queues.get(sessionId);
		if (!queue) {
			queue = createPromptQueue();
			this.queues.set(sessionId, queue);
		}
		if (!signal) return this.track(sessionId, queue.enqueue(run));

		// The caller may be rejected immediately while a worker is still mutating
		// the session. Keep the FIFO and drain barrier until the actual slot settles.
		let settle!: () => void;
		const slot = new Promise<void>((resolve) => { settle = resolve; });
		this.track(sessionId, slot);
		return queue.enqueue(run, { signal, onSlotSettled: settle });
	}

	/** Include out-of-queue work such as a nonblocking context inspection in the drain. */
	track<T>(sessionId: string, task: Promise<T>): Promise<T> {
		const tasks = this.inFlight.get(sessionId) ?? new Set<Promise<unknown>>();
		this.inFlight.set(sessionId, tasks);
		tasks.add(task);
		const cleanup = () => {
			tasks.delete(task);
			if (tasks.size === 0) {
				this.inFlight.delete(sessionId);
				this.queues.delete(sessionId);
			}
		};
		task.then(cleanup, cleanup);
		return task;
	}

	hasInFlight(sessionId: string): boolean {
		return this.inFlight.has(sessionId);
	}

	assertWritable(sessionId: string): void {
		if (this.isQuiesced(sessionId)) throw new Error(`Session is currently quiesced: ${sessionId}`);
	}

	async quiesce(sessionId: string): Promise<void> {
		this.quiesceDepth.set(sessionId, (this.quiesceDepth.get(sessionId) ?? 0) + 1);
		for (;;) {
			const tasks = this.inFlight.get(sessionId);
			if (!tasks?.size) return;
			await Promise.allSettled(tasks);
		}
	}

	resume(sessionId: string): void {
		const depth = this.quiesceDepth.get(sessionId) ?? 0;
		if (depth <= 1) this.quiesceDepth.delete(sessionId);
		else this.quiesceDepth.set(sessionId, depth - 1);
	}

	isQuiesced(sessionId: string): boolean {
		return this.quiesceDepth.has(sessionId);
	}
}
