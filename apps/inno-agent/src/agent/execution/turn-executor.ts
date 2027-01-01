import { randomUUID } from "node:crypto";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { StreamEventCallback } from "../pi-runner.js";
import {
	finalizePromptRun,
	isQueueTaskCancelled,
	type ExecutionLane,
	type PromptRunLifecycle,
	type PromptRunOutcome,
} from "../prompt-queue.js";
import { ProviderCircuitBreaker } from "../provider-circuit-breaker.js";
import type { WorkerLease, WorkerPoolOptions, WorkerRecord, WorkerTurnRequest } from "../worker/worker-types.js";
import type { TurnTargetModel } from "../worker-protocol.js";
import type { TurnController } from "./turn-controller.js";

interface TurnInput {
	mode: "prompt" | "compact";
	turnId?: string;
	startup?: AbortController;
	sessionId: string;
	sessionPath: string;
	prompt: string;
	onEvent: StreamEventCallback;
	images?: ImageContent[];
	lifecycle?: PromptRunLifecycle;
	cwdOverride?: string;
	imageFallbackPrompt?: string;
	attachmentContext?: string;
}

interface TurnExecutorHost {
	acquireWorker(sessionId: string, turnId: string, signal: AbortSignal, lane?: ExecutionLane): Promise<WorkerLease>;
	turns: Pick<TurnController, "registerPending" | "clearPending" | "activate" | "clearActive">;
	resolveWorkspaceSnapshot?: WorkerPoolOptions["resolveWorkspaceSnapshot"];
	resolveCwd?: WorkerPoolOptions["resolveCwd"];
	resolveTargetModel(sessionId: string): TurnTargetModel | undefined;
}

function cancelledBeforeStart(): PromptRunOutcome {
	return { type: "aborted", reason: "cancelled_before_start", fullText: "" };
}

/** Executes a single prompt or compaction inside the scheduler's session slot. */
export class TurnExecutor {
	constructor(
		private readonly host: TurnExecutorHost,
		private readonly breaker = new ProviderCircuitBreaker(),
	) {}

	resetProviders(): void {
		this.breaker.reset();
	}

	async run(input: TurnInput): Promise<string> {
		const turnId = input.turnId || input.lifecycle?.token || randomUUID();
		const startup = input.startup ?? new AbortController();
		this.host.turns.registerPending(turnId, startup, input.sessionId);
		let outcome: PromptRunOutcome;
		try {
			outcome = await this.acquireAndRun(input, turnId, startup.signal);
		} finally {
			this.host.turns.clearPending(turnId);
		}

		// onFinish may need to acquire the only worker again to persist an interrupted turn.
		await finalizePromptRun(outcome, input.lifecycle, input.sessionPath);
		if (outcome.type === "error") {
			throw outcome.error instanceof Error ? outcome.error : new Error(String(outcome.error));
		}
		return outcome.fullText ?? "";
	}

	private async acquireAndRun(input: TurnInput, turnId: string, signal: AbortSignal): Promise<PromptRunOutcome> {
		const { lifecycle, sessionId, sessionPath, cwdOverride } = input;
		if (signal.aborted || (lifecycle?.shouldStart && !(await lifecycle.shouldStart()))) return cancelledBeforeStart();

		let lease: WorkerLease;
		try {
			lease = await this.host.acquireWorker(sessionId, turnId, signal, lifecycle?.lane);
		} catch (error) {
			if (isQueueTaskCancelled(error) || signal.aborted || lifecycle?.isCancellationRequested?.()) {
				return cancelledBeforeStart();
			}
			return { type: "error", error, fullText: "" };
		}

		try {
			if (signal.aborted || (lifecycle?.shouldStart && !(await lifecycle.shouldStart()))) return cancelledBeforeStart();
			await lifecycle?.onStart?.();
			const snapshot = this.host.resolveWorkspaceSnapshot
				? await this.host.resolveWorkspaceSnapshot(sessionId, sessionPath, cwdOverride)
				: null;
			if (signal.aborted || lifecycle?.isCancellationRequested?.()) return cancelledBeforeStart();

			const cwd = cwdOverride ?? snapshot?.workspaceDir ?? this.host.resolveCwd?.(sessionPath) ?? undefined;
			const targetModel = this.host.resolveTargetModel(sessionId);
			return await this.dispatch(lease.worker, input, {
				mode: input.mode,
				turnId,
				sessionId,
				sessionPath,
				cwd,
				prompt: input.prompt,
				images: input.images,
				imageFallbackPrompt: input.imageFallbackPrompt,
				attachmentContext: input.attachmentContext,
				...(snapshot ? { workspaceSnapshot: snapshot } : {}),
				...(targetModel ? { targetModel } : {}),
			});
		} catch (error) {
			return signal.aborted || lifecycle?.isCancellationRequested?.()
				? { type: "aborted", reason: "cancelled", error, fullText: "" }
				: { type: "error", error, fullText: "" };
		} finally {
			lease.release();
		}
	}

	private async dispatch(worker: WorkerRecord, input: TurnInput, request: WorkerTurnRequest): Promise<PromptRunOutcome> {
		const { turnId } = request;
		const provider = request.targetModel?.provider;
		const { isProbe } = this.breaker.acquire(provider);
		let settled = false;
		try {
			this.host.turns.activate(turnId, worker);
			const result = await worker.runTurn(request, input.onEvent);

			// A late success must not override a cancellation accepted during the run.
			if (result.status === "aborted" || input.lifecycle?.isCancellationRequested?.()) {
				return { type: "aborted", reason: result.reason || "cancelled", fullText: result.fullText };
			}
			if (result.status === "completed") {
				this.breaker.recordSuccess(provider);
				settled = true;
				return { type: "completed", fullText: result.fullText };
			}
			this.breaker.recordFailure(provider, result.errorMessage, isProbe);
			settled = true;
			return { type: "error", error: new Error(result.errorMessage || "Worker turn failed"), fullText: result.fullText };
		} finally {
			this.host.turns.clearActive(turnId);
			if (!settled) this.breaker.releaseProbe(provider, isProbe);
		}
	}
}
