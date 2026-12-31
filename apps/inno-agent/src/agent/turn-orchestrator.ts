import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { piEventToSseEvent } from "../chat/pi-sse-mapper.js";
import {
	streamRegistry as defaultStreamRegistry,
	type CreateTurnInput,
	type SessionStreamState,
	type StreamPersistence,
	type StreamRegistry,
} from "../chat/stream-registry.js";
import { logger } from "../logger.js";
import type { ChatAttachments } from "../shared/attachments.js";
import { getAgentExecutor, type AgentExecutor } from "./executor.js";
import { permissionBridge as defaultPermissionBridge, type PermissionBridge } from "./permission-bridge.js";
import type { PromptRunLifecycle, PromptRunOutcome } from "./prompt-queue.js";
import { questionBridge as defaultQuestionBridge, type QuestionBridge } from "./question-bridge.js";
import type { StreamEventCallback } from "./pi-session-runtime.js";

type TurnSource = "web" | "channel" | "scheduler";

export class TurnConflictError extends Error {
	readonly sessionId: string;

	constructor(sessionId: string, message = "Session already has an active chat turn") {
		super(message);
		this.name = "TurnConflictError";
		this.sessionId = sessionId;
	}
}

interface TurnPersistenceConfirmation<TMeta = undefined> {
	persistence: StreamPersistence;
	metadata?: TMeta;
}

interface TrackedTurnHooks<TMeta = undefined> {
	/** Called on every raw PI SDK event before it is mapped to SSE. */
	onPiEvent?: StreamEventCallback;
	/** Called inside onStart before publishing `stream_state: running` (e.g. refresh baseline). */
	onBeforeRunning?: (state: SessionStreamState) => void | Promise<void>;
	/** Called inside onStart right after `stream_state: running` and interactive bridges are bound. */
	onRunningStarted?: (state: SessionStreamState) => void | Promise<void>;
	/**
	 * Optional hook to verify disk persistence after execution finishes.
	 * When omitted, completion is treated as persisted (`{ persisted: outcome.type === "completed" }`).
	 */
	confirmPersistence?: (
		state: SessionStreamState,
		outcome: PromptRunOutcome,
	) => TurnPersistenceConfirmation<TMeta> | Promise<TurnPersistenceConfirmation<TMeta>>;
	/** Called after interactive bridges unbind and right before publishing the terminal event. */
	onBeforeTerminalEvent?: (
		state: SessionStreamState,
		outcome: PromptRunOutcome,
		persistence: StreamPersistence,
		metadata: TMeta | undefined,
	) => void | Promise<void>;
	/** Called right after the unique terminal event is published (e.g. trace sidecar + topic generation). */
	onAfterTerminalEvent?: (
		state: SessionStreamState,
		outcome: PromptRunOutcome,
		persistence: StreamPersistence,
		metadata: TMeta | undefined,
	) => void | Promise<void>;
	/** Called inside `onFinalizeFailure` so caller-owned monitors/resources are torn down before forced finish. */
	onFinalizeFailureCleanup?: (
		state: SessionStreamState,
		outcome: PromptRunOutcome,
		error: unknown,
	) => void;
	/** Guaranteed cleanup hook run in `finally` after execution settles. */
	onCleanup?: (state: SessionStreamState) => void;
}

export interface ExecuteTrackedTurnParams<TMeta = undefined> {
	source: TurnSource;
	sessionPath: string;
	prompt: string;
	images?: ImageContent[];
	cwdOverride?: string;
	imageFallbackPrompt?: string;
	attachmentContext?: string;
	manualCompaction?: boolean;
	/**
	 * When true, binds `questionBridge` and `permissionBridge` so interactive UI
	 * cards can park and wait for a human response. Must stay false for headless
	 * channels and scheduled jobs so unattended turns never stall for 30 minutes.
	 */
	interactiveUi?: boolean;
	interactiveTimeoutMs?: number;
	/** Extra fields attached to the initial `stream_state: queued` event (e.g. `{ blocking }`). */
	queuedEventExtras?: Record<string, unknown>;
	/** Whether to throw when the underlying execution fails (Web SSE swallows into stream error; Channels/Scheduler rethrow). */
	rethrowOnError?: boolean;
	/** Whether to rescue interrupted/cancelled turns via `persistPendingUserTurn`/`persistCancelledQueuedTurn`. */
	rescueInterruptedTurn?: boolean;
	hooks?: TrackedTurnHooks<TMeta>;
}

export interface ManagedTurnParams {
	source: Exclude<TurnSource, "web">;
	sessionPath: string;
	prompt: string;
	images?: ImageContent[];
	workspaceId?: string;
	workspaceRoot?: string;
	cwdOverride?: string;
	imageFallbackPrompt?: string;
	attachmentContext?: string;
	clientRequestId?: string;
	/**
	 * `"wait"` (default for channels/scheduler) serializes behind any active turn
	 * on the same session instead of rejecting with `TurnConflictError`.
	 */
	conflictPolicy?: "reject" | "wait";
	interactiveUi?: boolean;
	onPiEvent?: StreamEventCallback;
	/**
	 * Set when the caller already reserved the session via
	 * `streamRegistry.acquireSessionRun()` (e.g. manual job SSE runs) and manages
	 * its own stream lifecycle.
	 */
	externalSessionRun?: boolean;
	externalLifecycle?: PromptRunLifecycle;
}

export type AbortTurnResult =
	| { kind: "not_found" }
	| { kind: "already_terminal"; state: SessionStreamState }
	| { kind: "aborted"; state: SessionStreamState };

export type SteerTurnResult =
	| { kind: "not_found" }
	| { kind: "not_running"; state: SessionStreamState }
	| { kind: "executor_rejected"; state: SessionStreamState }
	| { kind: "steered"; state: SessionStreamState; steerId: string };

export type CancelSteerResult =
	| { kind: "not_found" }
	| { kind: "not_running"; state: SessionStreamState }
	| { kind: "already_applied"; state: SessionStreamState }
	| { kind: "cancelled"; state: SessionStreamState };

export interface TurnOrchestratorDeps {
	getExecutor?: () => AgentExecutor;
	streamRegistry?: StreamRegistry;
	questionBridge?: QuestionBridge;
	permissionBridge?: PermissionBridge;
}

const DEFAULT_INTERACTIVE_TIMEOUT_MS = 30 * 60_000;
const EXTERNAL_RUN_POLL_INTERVAL_MS = 50;

function logPiEvent(event: AgentSessionEvent, source: TurnSource, promptStartTime: number): void {
	switch (event.type) {
		case "message_update": {
			const ev = event.assistantMessageEvent;
			if (ev.type === "error") {
				const errorMsg = ev.error.errorMessage || `LLM API error (stopReason: ${ev.error.stopReason})`;
				logger.error(
					{ source, errorMessage: errorMsg, stopReason: ev.error.stopReason, elapsedMs: Date.now() - promptStartTime },
					"LLM API stream error event",
				);
			}
			break;
		}
		case "message_end": {
			const msg = event.message;
			if (
				msg && typeof msg === "object" && "stopReason" in msg &&
				(msg as { stopReason?: string }).stopReason === "error"
			) {
				const detail = (msg as { errorMessage?: string }).errorMessage;
				const errorMsg = detail || "The model request failed.";
				logger.error(
					{ source, stopReason: "error", errorMessage: errorMsg, message: msg, elapsedMs: Date.now() - promptStartTime },
					"Model request failed (message_end stopReason=error)",
				);
			}
			break;
		}
		case "tool_execution_start":
			logger.info(
				{ source, toolName: event.toolName, toolCallId: event.toolCallId },
				"tool call started: %s",
				event.toolName,
			);
			break;
		case "tool_execution_update":
			break;
		case "tool_execution_end":
			if (event.isError) {
				const errText = Array.isArray(event.result?.content)
					? event.result.content.map((c: { text?: string }) => c.text ?? "").join(" ").slice(0, 500)
					: String(event.result?.content ?? "").slice(0, 500);
				logger.warn(
					{ source, toolName: event.toolName, toolCallId: event.toolCallId, result: event.result },
					"tool call failed: %s — %s",
					event.toolName,
					errText || "(no error text)",
				);
			} else {
				logger.info(
					{ source, toolName: event.toolName, toolCallId: event.toolCallId },
					"tool call completed: %s",
					event.toolName,
				);
			}
			break;
		case "auto_retry_start":
			logger.warn(
				{
					source,
					attempt: event.attempt,
					maxAttempts: event.maxAttempts,
					delayMs: event.delayMs,
					errorMessage: event.errorMessage,
					elapsedMs: Date.now() - promptStartTime,
				},
				"LLM API call failed, auto-retrying...",
			);
			break;
		case "auto_retry_end":
			if (!event.success) {
				logger.error(
					{ source, finalError: event.finalError, elapsedMs: Date.now() - promptStartTime },
					"LLM API auto-retry failed",
				);
			}
			break;
		default:
			logger.debug({ source, eventType: (event as { type?: string }).type }, "unhandled SSE event type: %s", (event as { type?: string }).type);
			break;
	}
}

/**
 * Unified turn orchestration service shared across Web chat, IM channels,
 * and scheduled jobs.
 *
 * Centralizes `StreamRegistry` registration, `AgentExecutor` dispatch,
 * PI-to-SSE event fan-out, interactive bridge binding (`questionBridge` /
 * `permissionBridge`), terminal state guarantees, and scoped `abort`/`steer`.
 */
export class TurnOrchestrator {
	private readonly getExecutor: () => AgentExecutor;
	readonly streamRegistry: StreamRegistry;
	private readonly questionBridge: QuestionBridge;
	private readonly permissionBridge: PermissionBridge;
	/** Per-session FIFO tails for callers with `conflictPolicy: "wait"`. */
	private readonly sessionWaitChains = new Map<string, Promise<void>>();

	constructor(deps: TurnOrchestratorDeps = {}) {
		this.getExecutor = deps.getExecutor ?? getAgentExecutor;
		this.streamRegistry = deps.streamRegistry ?? defaultStreamRegistry;
		this.questionBridge = deps.questionBridge ?? defaultQuestionBridge;
		this.permissionBridge = deps.permissionBridge ?? defaultPermissionBridge;
	}

	/**
	 * Reserve a `StreamRegistry` slot for a new turn synchronously.
	 * Throws `TurnConflictError` if the session already has active work.
	 */
	prepareTurn(input: CreateTurnInput): SessionStreamState {
		if (this.streamRegistry.hasActiveSessionWork(input.sessionId)) {
			throw new TurnConflictError(input.sessionId);
		}
		try {
			return this.streamRegistry.createTurn(input);
		} catch (err) {
			if (err instanceof Error && err.message === "active_turn_exists") {
				throw new TurnConflictError(input.sessionId);
			}
			throw err;
		}
	}

	/** Release a prepared turn before execution starts (e.g. pre-flight validation failure). */
	abortPreparedTurn(state: SessionStreamState, message: string): void {
		if (!state.terminalEventPublished) {
			this.streamRegistry.finishTurn(state, "aborted", { type: "aborted", message }, { persisted: false });
		}
	}

	/** Publish the initial `stream_state: queued` event if it has not been emitted yet. */
	announceQueued(state: SessionStreamState, extras?: Record<string, unknown>): void {
		const alreadyQueued = state.history.some(
			(item) => item.event.type === "stream_state" && item.event.status === "queued",
		);
		if (alreadyQueued || state.status !== "queued" || state.terminalEventPublished) return;
		this.streamRegistry.publishStreamEvent(state, {
			type: "stream_state",
			status: "queued",
			...(extras ?? {}),
		});
	}

	/**
	 * Drive an already-prepared `SessionStreamState` through `AgentExecutor`
	 * until a unique terminal event (`done` | `error` | `aborted`) is published.
	 */
	async executeTrackedTurn<TMeta = undefined>(
		state: SessionStreamState,
		params: ExecuteTrackedTurnParams<TMeta>,
	): Promise<string> {
		const {
			source,
			sessionPath,
			prompt,
			images,
			cwdOverride,
			imageFallbackPrompt,
			attachmentContext,
			manualCompaction = false,
			interactiveUi = false,
			interactiveTimeoutMs = DEFAULT_INTERACTIVE_TIMEOUT_MS,
			queuedEventExtras,
			rethrowOnError = false,
			rescueInterruptedTurn = true,
			hooks,
		} = params;

		this.announceQueued(state, queuedEventExtras);

		const promptStartTime = Date.now();
		const onEvent: StreamEventCallback = (event) => {
			logPiEvent(event, source, promptStartTime);
			hooks?.onPiEvent?.(event);

			const sseEvent = piEventToSseEvent(event);
			if (sseEvent && !state.terminalEventPublished && state.status === "running") {
				const piEventType = event.type === "message_update" && event.assistantMessageEvent?.type
					? event.assistantMessageEvent.type
					: event.type;
				const normalizedEvent = sseEvent as { type: string; [key: string]: unknown };
				this.streamRegistry.publishStreamEvent(state, { ...normalizedEvent, piEventType });
			}
		};

		const executor = this.getExecutor();
		const concurrentTurn = true;
		const runTurnFn = manualCompaction
			? executor.runManualCompactionInSession.bind(executor)
			: executor.runPromptStreamingInSession.bind(executor);

		const unbindBridges = (reason: string) => {
			if (!interactiveUi) return;
			try {
				this.questionBridge.unbindTurn({ sessionId: state.sessionId, turnId: state.turnId, reason });
			} catch {
				// Continue tearing down remaining resources.
			}
			try {
				this.permissionBridge.unbindTurn({ sessionId: state.sessionId, turnId: state.turnId, reason });
			} catch {
				// Continue tearing down remaining resources.
			}
		};

		let output = "";
		try {
			output = await runTurnFn(
				sessionPath,
				prompt,
				onEvent,
				images,
				{
					token: state.turnId,
					lane: source === "scheduler" ? "background" : "interactive",
					shouldStart: () => !state.cancelRequested,
					isCancellationRequested: () => state.cancelRequested,
					onStart: async () => {
						await hooks?.onBeforeRunning?.(state);
						this.streamRegistry.publishStreamEvent(state, { type: "stream_state", status: "running" });
						if (interactiveUi) {
							this.questionBridge.bindTurn({
								sessionId: state.sessionId,
								turnId: state.turnId,
								emit: (event) => this.streamRegistry.publishStreamEvent(state, event),
								timeoutMs: interactiveTimeoutMs,
							}, { concurrent: concurrentTurn });
							this.permissionBridge.bindTurn({
								sessionId: state.sessionId,
								turnId: state.turnId,
								emit: (event) => this.streamRegistry.publishStreamEvent(state, event),
								timeoutMs: interactiveTimeoutMs,
							}, { concurrent: concurrentTurn });
						}
						await hooks?.onRunningStarted?.(state);
					},
					onFinish: async (outcome) => {
						if (rescueInterruptedTurn && !manualCompaction) {
							if (outcome.type === "aborted" && outcome.reason === "cancelled_before_start") {
								await executor.persistCancelledQueuedTurn(prompt, state.sessionId, images, sessionPath);
							} else if (outcome.type !== "completed") {
								await executor.persistPendingUserTurn(state.sessionId, sessionPath);
							}
						}

						const confirmed: TurnPersistenceConfirmation<TMeta> = hooks?.confirmPersistence
							? await hooks.confirmPersistence(state, outcome)
							: { persistence: { persisted: outcome.type === "completed" } };
						const { persistence, metadata } = confirmed;

						unbindBridges(outcome.type);
						await hooks?.onBeforeTerminalEvent?.(state, outcome, persistence, metadata);

						if (outcome.type === "completed" && persistence.persisted) {
							this.streamRegistry.finishTurn(
								state,
								"completed",
								{ type: "done", fullText: outcome.fullText },
								persistence,
							);
						} else if (outcome.type === "completed") {
							this.streamRegistry.finishTurn(
								state,
								"error",
								{
									type: "error",
									message: "Final chat history could not be confirmed.",
									code: "persistence_confirmation_failed",
								},
								persistence,
							);
						} else if (outcome.type === "aborted") {
							// Respect cancelRequested so a user-initiated stop that raced with
							// another abort reason is still excluded from unread markers.
							const message = outcome.reason === "cancelled" || state.cancelRequested
								? "Stopped by user"
								: `Prompt aborted: ${outcome.reason}`;
							this.streamRegistry.finishTurn(state, "aborted", { type: "aborted", message }, persistence);
						} else {
							const message = outcome.error instanceof Error ? outcome.error.message : "Unknown error";
							if (state.status === "queued") {
								this.streamRegistry.finishTurn(
									state,
									"aborted",
									{ type: "aborted", message: `Prompt failed before start: ${message}` },
									persistence,
								);
							} else {
								this.streamRegistry.finishTurn(state, "error", { type: "error", message }, persistence);
							}
						}

						await hooks?.onAfterTerminalEvent?.(state, outcome, persistence, metadata);
					},
					onFinalizeFailure: async (outcome, error) => {
						try {
							logger.error(
								{ error, source, outcome: outcome.type, sessionId: state.sessionId, turnId: state.turnId },
								"turn finalization failed",
							);
						} catch {
							// Observability must not block the forced terminal path.
						}
						unbindBridges("finalization_failed");
						try {
							hooks?.onFinalizeFailureCleanup?.(state, outcome, error);
						} catch {
							// Continue to the unique terminal event even if cleanup fails.
						}
						if (!state.terminalEventPublished) {
							const message = error instanceof Error ? error.message : "Finalization failed";
							if (state.status === "queued") {
								this.streamRegistry.finishTurn(
									state,
									"aborted",
									{ type: "aborted", message: `Prompt failed before start: ${message}` },
									{ persisted: false },
								);
							} else {
								this.streamRegistry.finishTurn(
									state,
									"error",
									{ type: "error", message, code: "finalization_failed" },
									{ persisted: false },
								);
							}
						}
					},
				},
				cwdOverride,
				imageFallbackPrompt,
				attachmentContext,
			);
		} catch (err) {
			logger.error({ err, source, sessionId: state.sessionId, turnId: state.turnId }, "tracked turn failed");
			// Guard against synchronous/early executor throws (e.g. quiesced session
			// or shut-down worker pool) that bypass `finalizePromptRun`, so the
			// StreamRegistry slot is never stranded in `queued`/`running`.
			if (!state.terminalEventPublished) {
				unbindBridges("execution_failed");
				try {
					hooks?.onFinalizeFailureCleanup?.(state, { type: "error", error: err, fullText: output }, err);
				} catch {
					// Continue publishing the forced terminal event even if cleanup fails.
				}
				const message = err instanceof Error ? err.message : String(err);
				if (state.status === "queued") {
					this.streamRegistry.finishTurn(
						state,
						"aborted",
						{ type: "aborted", message: `Prompt failed before start: ${message}` },
						{ persisted: false },
					);
				} else {
					this.streamRegistry.finishTurn(
						state,
						"error",
						{ type: "error", message },
						{ persisted: false },
					);
				}
			}
			if (rethrowOnError) throw err;
		} finally {
			try {
				hooks?.onCleanup?.(state);
			} finally {
				this.streamRegistry.cleanupExpiredTurns();
			}
		}

		return output;
	}

	/**
	 * Wait until the given session has no active `StreamRegistry` turn or external run.
	 * Uses event subscription (zero polling) for tracked turns and falls back to a
	 * lightweight poll only for externally reserved runs.
	 */
	private async waitForSessionIdle(sessionId: string): Promise<void> {
		while (this.streamRegistry.hasActiveSessionWork(sessionId)) {
			const active = this.streamRegistry.getActiveForSession(sessionId);
			if (active && !active.terminalEventPublished) {
				await new Promise<void>((resolve) => {
					let unsub: () => void = () => {};
					unsub = this.streamRegistry.subscribe(active, active.lastEventId, (envelope) => {
						if (["done", "error", "aborted"].includes(envelope.event.type)) {
							unsub();
							resolve();
						}
					});
					if (active.terminalEventPublished) {
						unsub();
						resolve();
					}
				});
			} else {
				await new Promise<void>((resolve) => {
					const timer = setTimeout(resolve, EXTERNAL_RUN_POLL_INTERVAL_MS);
					timer.unref();
				});
			}
		}
	}

	/**
	 * High-level entry point for IM channels and scheduled jobs.
	 *
	 * Registers each session turn in `StreamRegistry` so Web clients can observe
	 * active channel/scheduler runs and abort them, while serializing per-session
	 * work cleanly when `conflictPolicy === "wait"`.
	 */
	async runManagedTurn(params: ManagedTurnParams): Promise<string> {
		const {
			source,
			sessionPath,
			prompt,
			images,
			workspaceId = "",
			workspaceRoot = "",
			cwdOverride,
			imageFallbackPrompt,
			attachmentContext,
			clientRequestId,
			conflictPolicy = "wait",
			interactiveUi = false,
			onPiEvent,
			externalSessionRun = false,
			externalLifecycle,
		} = params;

		// Manual job SSE endpoints already hold an `externalSessionRun` reservation
		// and drive their own custom SSE wire protocol (`job_state` / `job_result`).
		if (externalSessionRun) {
			const executor = this.getExecutor();
			const lane = source === "scheduler" ? "background" : "interactive";
			const lifecycleWithLane: PromptRunLifecycle = externalLifecycle
				? { ...externalLifecycle, lane: externalLifecycle.lane ?? lane }
				: { lane, onFinish: () => {}, onFinalizeFailure: () => {} };
			if (onPiEvent) {
				return executor.runPromptStreamingInSession(
					sessionPath,
					prompt,
					onPiEvent,
					images,
					lifecycleWithLane,
					cwdOverride,
					imageFallbackPrompt,
					attachmentContext,
				);
			}
			return executor.runPromptInSession(
				sessionPath,
				prompt,
				images,
				imageFallbackPrompt,
				attachmentContext,
				cwdOverride,
			);
		}

		const sessionId = basename(sessionPath);
		const execute = async (): Promise<string> => {
			if (conflictPolicy === "wait") {
				await this.waitForSessionIdle(sessionId);
			}
			const state = this.prepareTurn({
				sessionId,
				clientRequestId: clientRequestId ?? `${source}-${randomUUID()}`,
				workspaceId,
				workspaceRoot,
				inputSnapshot: {
					prompt,
					submittedAt: new Date().toISOString(),
					images: [],
				},
				baselineMessageCount: 0,
				baselineSessionRevision: "managed",
			});

			return this.executeTrackedTurn(state, {
				source,
				sessionPath,
				prompt,
				images,
				cwdOverride: cwdOverride || workspaceRoot || undefined,
				imageFallbackPrompt,
				attachmentContext,
				interactiveUi,
				rethrowOnError: true,
				rescueInterruptedTurn: true,
				hooks: onPiEvent ? { onPiEvent } : undefined,
			});
		};

		if (conflictPolicy !== "wait") {
			return execute();
		}

		// Serialize concurrent wait-mode callers on the same session so two queued
		// IM messages never race on `prepareTurn()` after the previous turn ends.
		const previous = this.sessionWaitChains.get(sessionId) ?? Promise.resolve();
		let releaseChain!: () => void;
		const current = new Promise<void>((resolve) => { releaseChain = resolve; });
		const tail = previous.then(() => current);
		this.sessionWaitChains.set(sessionId, tail);

		try {
			await previous;
			return await execute();
		} finally {
			releaseChain();
			if (this.sessionWaitChains.get(sessionId) === tail) {
				this.sessionWaitChains.delete(sessionId);
			}
		}
	}

	/** Scoped abort shared by Web HTTP routes and any future channel/control surface. */
	async abortTurn(sessionId: string, turnId: string): Promise<AbortTurnResult> {
		const state = this.streamRegistry.getByTurn(turnId);
		if (!state || state.sessionId !== sessionId) {
			return { kind: "not_found" };
		}
		if (state.status !== "queued" && state.status !== "running") {
			return { kind: "already_terminal", state };
		}
		this.streamRegistry.requestCancel(state);
		// Unblock any parked interactive card before signaling executor abort so
		// the agent loop cannot hang waiting on a human answer.
		this.questionBridge.unbindTurn({ sessionId: state.sessionId, turnId: state.turnId, reason: "cancelled" });
		this.permissionBridge.unbindTurn({ sessionId: state.sessionId, turnId: state.turnId, reason: "cancelled" });
		if (state.status === "running" || state.status === "queued") {
			await this.getExecutor().abortPromptForTurnToken(state.turnId);
		}
		return { kind: "aborted", state };
	}

	/** Live mid-turn steering shared across runtime entrypoints. */
	async steerTurn(
		sessionId: string,
		turnId: string,
		prompt: string,
		images?: ImageContent[],
		options?: {
			attachments?: ChatAttachments;
			attachmentContext?: string;
		},
	): Promise<SteerTurnResult> {
		const state = this.streamRegistry.getByTurn(turnId);
		if (!state || state.sessionId !== sessionId) {
			return { kind: "not_found" };
		}
		if (state.status !== "running") {
			return { kind: "not_running", state };
		}
		const steerId = randomUUID();
		const steered = await this.getExecutor().steerPromptForTurnToken(
			state.turnId,
			prompt,
			images,
			options?.attachmentContext,
			steerId,
		);
		if (!steered) {
			return { kind: "executor_rejected", state };
		}
		this.streamRegistry.publishStreamEvent(state, {
			type: "turn_steered",
			steerId,
			prompt,
			imageCount: images?.length ?? 0,
			...(options?.attachments ? { attachments: options.attachments } : {}),
		});
		const pendingQuestionId = state.pendingQuestion?.questionId;
		if (pendingQuestionId) {
			// Unblock any live `ask_user_question` call AFTER the steer prompt is
			// queued in PI SDK so the tool returns cancelled and the model receives
			// the user's free-form reply immediately on the very next step.
			this.questionBridge.respond({
				sessionId: state.sessionId,
				turnId: state.turnId,
				questionId: pendingQuestionId,
				result: { answers: [], cancelled: true },
			});
		}
		return { kind: "steered", state, steerId };
	}

	/** Withdraw a previously queued steer before the agent loop drains it. */
	async cancelSteerTurn(sessionId: string, turnId: string, steerId: string): Promise<CancelSteerResult> {
		const state = this.streamRegistry.getByTurn(turnId);
		if (!state || state.sessionId !== sessionId) {
			return { kind: "not_found" };
		}
		if (state.status !== "running") {
			return { kind: "not_running", state };
		}
		const cancelled = await this.getExecutor().cancelSteerForTurnToken(state.turnId, steerId);
		if (!cancelled) {
			return { kind: "already_applied", state };
		}
		this.streamRegistry.publishStreamEvent(state, {
			type: "turn_steer_cancelled",
			steerId,
		});
		return { kind: "cancelled", state };
	}
}

const activeTurnOrchestrator: TurnOrchestrator = new TurnOrchestrator();

export function getTurnOrchestrator(): TurnOrchestrator {
	return activeTurnOrchestrator;
}
