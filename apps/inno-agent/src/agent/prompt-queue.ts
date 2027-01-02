import { basename } from "node:path";
import { logger } from "../logger.js";

/** Error thrown when a queued task is cancelled before it starts executing. */
export class QueueTaskCancelledError extends Error {
	constructor(message = "Queue task was cancelled before it started") {
		super(message);
		this.name = "QueueTaskCancelledError";
	}
}

export function isQueueTaskCancelled(err: unknown): boolean {
	return err instanceof QueueTaskCancelledError;
}

export type PromptRunOutcome =
	| { type: "completed"; fullText: string }
	| { type: "error"; error: unknown; fullText?: string }
	| { type: "aborted"; reason: string; error?: unknown; fullText?: string };

export type ExecutionLane = "interactive" | "background";

export interface PromptRunLifecycle {
	token?: string;
	/** Scheduling lane for pool concurrency control (defaults to "interactive"). */
	lane?: ExecutionLane;
	shouldStart?: () => boolean | Promise<boolean>;
	isCancellationRequested?: () => boolean;
	onStart?: () => void | Promise<void>;
	onFinish: (outcome: PromptRunOutcome) => void | Promise<void>;
	onFinalizeFailure: (outcome: PromptRunOutcome, error: unknown) => void | Promise<void>;
}

interface PromptQueueEnqueueOptions {
	signal?: AbortSignal;
	/** Invoked when the underlying queued slot (skipped or executed) actually settles. */
	onSlotSettled?: () => void;
}

export interface SerialPromptQueue {
	enqueue<T>(task: () => Promise<T>, opts?: PromptQueueEnqueueOptions): Promise<T>;
}

/**
 * Create a single-slot FIFO async queue with eager AbortSignal cancellation.
 *
 * A cancelled task NEVER executes once its slot arrives (preventing ghost
 * sessions or surprise switches after a caller disconnects / times out), and
 * the returned promise rejects immediately when the signal fires so HTTP
 * handlers can answer 409 right away (issue #124).
 */
export function createPromptQueue(): SerialPromptQueue {
	let tail: Promise<void> = Promise.resolve();

	return {
		enqueue<T>(task: () => Promise<T>, opts?: PromptQueueEnqueueOptions): Promise<T> {
			return new Promise<T>((resolve, reject) => {
				const signal = opts?.signal;
				let settled = false;
				const onAbort = () => {
					if (settled) return;
					settled = true;
					reject(new QueueTaskCancelledError());
				};
				if (signal) {
					if (signal.aborted) {
						opts?.onSlotSettled?.();
						reject(new QueueTaskCancelledError());
						return;
					}
					signal.addEventListener("abort", onAbort, { once: true });
				}
				const guarded = () => {
					if (signal?.aborted) return Promise.reject(new QueueTaskCancelledError());
					return task();
				};
				const run = tail.then(guarded, guarded);
				tail = run.then(() => undefined, () => undefined);
				const cleanup = () => {
					signal?.removeEventListener("abort", onAbort);
					opts?.onSlotSettled?.();
				};
				run.then(
					(value) => { cleanup(); if (!settled) { settled = true; resolve(value); } },
					(err) => { cleanup(); if (!settled) { settled = true; reject(err); } },
				);
			});
		},
	};
}

/** Complete primary/fallback finalization before the caller releases its queue slot. */
export async function finalizePromptRun(
	outcome: PromptRunOutcome,
	lifecycle: PromptRunLifecycle | undefined,
	sessionPath = "",
): Promise<void> {
	if (!lifecycle) return;
	try {
		await lifecycle.onFinish(outcome);
	} catch (error) {
		try {
			await lifecycle.onFinalizeFailure(outcome, error);
		} catch (finalizeError) {
			try {
				logger.error({ error, finalizeError, sessionId: sessionPath ? basename(sessionPath) : "" }, "prompt finalization fallback failed");
			} catch {
				// Logging must not widen the serialized finalization boundary.
			}
		}
	}
}
