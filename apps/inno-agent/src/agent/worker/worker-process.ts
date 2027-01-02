import { fork, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { InnoConfig } from "../../config.js";
import { getLogContext, logger } from "../../logger.js";
import type { RuntimePaths } from "../../runtime.js";
import type { SessionContextUsage } from "../../shared/context-usage.js";
import type { SubagentEventHint, SubagentEventKind, SubagentRpcMethod, SubagentRpcResult } from "../../shared/subagent-protocol.js";
import type { PermissionBridge } from "../permission-bridge.js";
import type { StreamEventCallback } from "../pi-runner.js";
import { QueueTaskCancelledError } from "../prompt-queue.js";
import type { QuestionBridge } from "../question-bridge.js";
import { SessionEditError } from "../session-file-ops.js";
import type { HostRpcDispatchFn } from "../worker-host-rpc.js";
import { modelKeyFromTarget, sanitizeConfigForWorker, type WorkerRecord, type WorkerTurnRequest, type WorkerTurnResult } from "./worker-types.js";
import type { MasterToWorkerMessage, RemoteToolDescriptor, SessionOpKind, WorkerToMasterMessage } from "../worker-protocol.js";

interface WorkerMessageHost {
	onPromptEvent?: (event: AgentSessionEvent, sessionPath: string) => void;
	onSubagentEvent?: (sessionId: string, eventType: SubagentEventKind, hint: SubagentEventHint) => void;
	onTurnFinished?: (sessionId: string, sessionPath: string) => void | Promise<void>;
	onHealthyTurnCompleted?: () => void;
	cacheSessionContextUsage: (sessionId: string, usage: SessionContextUsage, modelKey?: string, persist?: boolean) => void;
	qBridge: QuestionBridge;
	pBridge: PermissionBridge;
	hostRpc: HostRpcDispatchFn;
}

export interface WorkerExitHost {
	isShuttingDown: () => boolean;
	removeWorker: (workerId: string) => void;
	recordUnexpectedExit: () => void;
	onAfterUnexpectedExit: (ready: boolean, uptimeMs: number, isUnexpected: boolean, wasStale: boolean) => void;
}

class WorkerDispatchError extends Error {}

class WorkerOpTimeoutError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "WorkerOpTimeoutError";
	}
}

interface SpawnWorkerParams {
	id: string;
	workerEntryPath: string;
	maxOldSpaceMb: number;
	readyTimeoutMs: number;
	shutdownGraceMs: number;
	config: InnoConfig;
	paths: RuntimePaths;
	sandbox: boolean;
	disableLocalMcp: boolean;
	remoteTools?: RemoteToolDescriptor[];
	mcpTools?: RemoteToolDescriptor[];
	messageHost: WorkerMessageHost;
	exitHost: WorkerExitHost;
}

interface ActiveTurnHandle {
	turnId: string;
	sessionId: string;
	modelKey?: string;
	onEvent: StreamEventCallback;
	abortController: AbortController;
	resolve: (result: WorkerTurnResult) => void;
}

type TrackedOperation = Extract<MasterToWorkerMessage, {
	type: "session:op" | "config:sync" | "subagent:rpc";
}> & { reqId: string };

interface PendingOpHandle {
	resolve: (data: unknown) => void;
	reject: (err: Error) => void;
}

interface PendingSteerHandle {
	resolve: (ok: boolean) => void;
	timer: ReturnType<typeof setTimeout>;
}

/**
 * Force-kill a Worker along with any descendant processes (`bash`, `pi-sandbox`,
 * `pi-subagents`). On Unix, workers are forked in their own process group
 * (`detached: true`) so `process.kill(-pid, "SIGKILL")` reaps the entire tree.
 */
function killWorkerProcessTree(child: ChildProcess): void {
	const pid = child.pid;
	if (!pid) {
		try { child.kill("SIGKILL"); } catch { /* already gone */ }
		return;
	}
	if (process.platform === "win32") {
		try {
			const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], {
				stdio: "ignore",
				windowsHide: true,
			});
			killer.unref();
		} catch {
			// Fall back to direct kill below.
		}
		try { child.kill("SIGKILL"); } catch { /* already gone */ }
		return;
	}
	try {
		process.kill(-pid, "SIGKILL");
	} catch {
		try { child.kill("SIGKILL"); } catch { /* already gone */ }
	}
}

function forkWorker(params: SpawnWorkerParams): ChildProcess {
	const env: NodeJS.ProcessEnv = { ...process.env };
	// Strip Master-only control-plane tokens even in programmatic/test harnesses.
	delete env.INNO_API_TOKEN;
	delete env.INNO_DESKTOP_GRANT_SECRET;
	delete env.INNO_BRIDGE_TOKEN;
	delete env.INNO_CONTENT_HUB_TOKEN;
	// Critical for packaged Electron builds: process.execPath is the Electron binary,
	// so children MUST inherit ELECTRON_RUN_AS_NODE=1 or macOS/Windows will launch a GUI window.
	if (process.env.ELECTRON_RUN_AS_NODE || process.versions.electron) {
		env.ELECTRON_RUN_AS_NODE = "1";
	}
	const execArgv = process.execArgv.filter((arg) => !arg.startsWith("--max-old-space-size="));
	execArgv.push(`--max-old-space-size=${params.maxOldSpaceMb}`);

	const detached = process.platform !== "win32";
	if (detached) {
		env.INNO_WORKER_DETACHED_PGID = "1";
	} else {
		delete env.INNO_WORKER_DETACHED_PGID;
	}
	return fork(params.workerEntryPath, [], {
		env,
		execArgv,
		stdio: ["ignore", "pipe", "pipe", "ipc"],
		// Place each Unix worker in its own process group so force-reaping via
		// `-pid` terminates descendant bash/sandbox/subagent trees too.
		detached,
	});
}

/**
 * Stop reasons initiated intentionally by Master (idle eviction, shrink,
 * config/tool recycle, shutdown). Even if a worker fails to exit within the
 * grace window and is SIGKILLed, these must not count as unexpected crashes or
 * trigger restart backoff.
 */
const INTENTIONAL_STOP_REASONS = new Set([
	"idle_ttl",
	"max_workers_reduced",
	"stale_config",
	"stale_tools",
	"master_shutdown",
]);

/** One forked PI runtime. All process handles, deadlines and IPC replies stay here. */
export class WorkerProcess implements WorkerRecord {
	readonly id: string;
	stale = false;

	private readonly child: ChildProcess;
	private readonly messageHost: WorkerMessageHost;
	private readonly exitHost: WorkerExitHost;
	private readonly shutdownGraceMs: number;
	private readonly disableLocalMcp: boolean;
	private readonly spawnedAt = Date.now();
	private readonly readyPromise: Promise<void>;
	private resolveReady!: () => void;
	private rejectReady!: (err: Error) => void;
	private readyTimer: ReturnType<typeof setTimeout> | null = null;
	private startupFailed = false;
	private stopReason: string | null = null;
	private readonly pendingOps = new Map<string, PendingOpHandle>();
	private readonly pendingSteers = new Map<string, PendingSteerHandle>();
	private currentTurn: ActiveTurnHandle | null = null;
	private stopping?: Promise<void>;
	private finishStop?: () => void;
	ready = false;
	exited = false;

	constructor(params: SpawnWorkerParams) {
		this.id = params.id;
		this.messageHost = params.messageHost;
		this.exitHost = params.exitHost;
		this.shutdownGraceMs = params.shutdownGraceMs;
		this.disableLocalMcp = params.disableLocalMcp;
		this.child = forkWorker(params);
		this.readyPromise = new Promise<void>((resolve, reject) => {
			this.resolveReady = resolve;
			this.rejectReady = reject;
		});
		// A warm worker may exit before the first acquisition.
		this.readyPromise.catch(() => {});
		const { readyTimeoutMs } = params;
		this.readyTimer = setTimeout(() => {
			this.readyTimer = null;
			if (this.ready || this.exited) return;
			this.stale = true;
			this.startupFailed = true;
			logger.error({ workerId: this.id, timeoutMs: readyTimeoutMs }, "agent worker startup timed out; terminating");
			this.rejectReady(new Error(`Agent worker ${this.id} failed to become ready within ${readyTimeoutMs}ms`));
			void this.terminate("ready_timeout");
		}, readyTimeoutMs);
		this.readyTimer.unref?.();

		this.child.stdout?.on("data", (chunk: Buffer) => {
			logger.debug({ workerId: this.id, output: chunk.toString("utf-8").slice(0, 500) }, "worker stdout");
		});
		this.child.stderr?.on("data", (chunk: Buffer) => {
			logger.debug({ workerId: this.id, output: chunk.toString("utf-8").slice(0, 500) }, "worker stderr");
		});
		this.child.on("message", (raw: unknown) => {
			if (this.exited || !raw || typeof raw !== "object" || typeof (raw as { type?: unknown }).type !== "string") return;
			this.dispatch(raw as WorkerToMasterMessage);
		});
		this.child.on("exit", (code, signal) => this.cleanupExit(code, signal));
		this.child.on("error", (err) => {
			logger.warn({ err, workerId: this.id }, "worker process error");
			// Spawn failures can emit error without exit.
			this.cleanupExit(null, null);
		});

		const failInit = (err?: Error) => {
			if (this.ready || this.exited) return;
			this.clearReadyTimer();
			this.stale = true;
			this.startupFailed = true;
			this.rejectReady(err ?? new Error(`Agent worker ${this.id} IPC disconnected before init`));
			void this.terminate("ipc_send_failed");
		};
		if (!this.send({
			type: "worker:init",
			workerId: params.id,
			config: sanitizeConfigForWorker(params.config, { disableLocalMcp: params.disableLocalMcp }),
			paths: params.paths,
			sandbox: params.sandbox,
			...(params.disableLocalMcp ? { disableLocalMcp: true } : {}),
			...(params.remoteTools && params.remoteTools.length > 0 ? { remoteTools: params.remoteTools } : {}),
			...(params.mcpTools && params.mcpTools.length > 0 ? { mcpTools: params.mcpTools } : {}),
		}, failInit)) {
			failInit();
		}
	}

	get activeTurn(): WorkerRecord["activeTurn"] {
		return this.currentTurn;
	}

	get connected(): boolean {
		return this.child.connected;
	}

	private clearReadyTimer(): void {
		if (this.readyTimer) clearTimeout(this.readyTimer);
		this.readyTimer = null;
	}

	/** Await a worker's ready handshake while honoring an optional AbortSignal. */
	waitForReady(signal?: AbortSignal): Promise<void> {
		if (signal?.aborted) {
			return Promise.reject(new QueueTaskCancelledError("Worker startup wait cancelled"));
		}
		if (this.ready) return Promise.resolve();
		if (!signal) return this.readyPromise;
		return new Promise<void>((resolve, reject) => {
			const onAbort = () => {
				reject(new QueueTaskCancelledError("Worker startup wait cancelled"));
			};
			signal.addEventListener("abort", onAbort, { once: true });
			this.readyPromise.then(
				() => {
					signal.removeEventListener("abort", onAbort);
					if (signal.aborted) {
						reject(new QueueTaskCancelledError("Worker startup wait cancelled"));
					} else {
						resolve();
					}
				},
				(err) => {
					signal.removeEventListener("abort", onAbort);
					reject(err);
				},
			);
		});
	}

	private markBrokenIpc(reason: "ipc_disconnected" | "ipc_send_failed", msgType: MasterToWorkerMessage["type"]): void {
		if (this.exited) return;
		this.stale = true;
		// Avoid recursing into terminate() if sending worker:shutdown itself failed.
		if (msgType !== "worker:shutdown") {
			void this.terminate(reason);
		}
	}

	/**
	 * Submit an IPC message to the worker.
	 *
	 * Node.js `child.send()` returns `false` for IPC buffer backpressure even
	 * when the message is queued and delivered intact (e.g. large image payloads).
	 * Only a closed channel, synchronous throw, or non-null send callback error
	 * indicates an actual transmission failure.
	 */
	private send(msg: MasterToWorkerMessage, onError?: (err: Error) => void): boolean {
		if (this.exited || !this.child.connected) {
			this.markBrokenIpc("ipc_disconnected", msg.type);
			return false;
		}
		try {
			const underHighWater = this.child.send(msg, (err) => {
				if (!err) return;
				logger.warn({ err, workerId: this.id, msgType: msg.type }, "worker IPC send callback failed");
				this.markBrokenIpc("ipc_send_failed", msg.type);
				onError?.(err);
			});
			if (!underHighWater) {
				logger.debug({ workerId: this.id, msgType: msg.type }, "worker IPC send backpressure");
			}
			return true;
		} catch (err) {
			logger.warn({ err, workerId: this.id, msgType: msg.type }, "worker IPC send failed");
			this.markBrokenIpc("ipc_send_failed", msg.type);
			return false;
		}
	}

	private sendTrackedWorkerOp<T>(
		msg: TrackedOperation,
		label: string,
		timeoutMs: number,
	): Promise<T> {
		const { reqId } = msg;
		const recycleOnFailure = msg.type !== "subagent:rpc";
		return new Promise<T>((resolve, reject) => {
			const timer = setTimeout(() => {
				if (!this.pendingOps.delete(reqId)) return;
				// A subagent query can ride an active turn. Never retire its worker
				// for a lost reply. Timed-out session mutations must still recycle.
				if (recycleOnFailure) this.stale = true;
				reject(new WorkerOpTimeoutError(`Worker ${label} timed out after ${timeoutMs}ms`));
			}, timeoutMs);
			timer.unref?.();
			const failDispatch = (err?: Error) => {
				if (!this.pendingOps.delete(reqId)) return;
				clearTimeout(timer);
				if (!this.exited) this.stale = true;
				const detail = err?.message ? `: ${err.message}` : "";
				reject(new WorkerDispatchError(`Worker disconnected before ${label} dispatch${detail}`));
			};
			this.pendingOps.set(reqId, {
				resolve: (data) => {
					clearTimeout(timer);
					resolve(data as T);
				},
				reject: (err) => {
					clearTimeout(timer);
					reject(err);
				},
			});
			if (!this.send(msg, failDispatch)) {
				failDispatch();
			}
		});
	}

	sessionOp<T>(
		op: SessionOpKind,
		payload?: Record<string, unknown>,
		timeoutMs = 30_000,
		sessionPath?: string,
	): Promise<T> {
		return this.sendTrackedWorkerOp<T>(
			{ type: "session:op", reqId: randomUUID(), op, sessionPath, payload },
			`session op "${op}"`,
			timeoutMs,
		);
	}

	syncConfig(
		config: InnoConfig,
		refreshProviders: boolean,
		timeoutMs = 15_000,
	): Promise<void> {
		const safeConfig = sanitizeConfigForWorker(config, { disableLocalMcp: this.disableLocalMcp });
		return this.sendTrackedWorkerOp<void>(
			{ type: "config:sync", reqId: randomUUID(), config: safeConfig, refreshProviders },
			"config:sync",
			timeoutMs,
		);
	}

	runTurn(request: WorkerTurnRequest, onEvent: StreamEventCallback): Promise<WorkerTurnResult> {
		return new Promise((resolve) => {
			const handle: ActiveTurnHandle = {
				turnId: request.turnId,
				sessionId: request.sessionId,
				modelKey: modelKeyFromTarget(request.targetModel),
				onEvent,
				abortController: new AbortController(),
				resolve,
			};
			this.currentTurn = handle;
			const failDispatch = (err?: Error) => {
				if (this.currentTurn !== handle) return;
				this.currentTurn = null;
				if (!handle.abortController.signal.aborted) {
					handle.abortController.abort("ipc_send_failed");
				}
				const detail = err?.message ? `: ${err.message}` : "";
				resolve({
					status: "error",
					fullText: "",
					errorMessage: `Worker disconnected before turn dispatch${detail}`,
				});
			};
			const logContext = getLogContext();
			if (!this.send({ type: "turn:run", ...request, ...(logContext ? { logContext } : {}) }, failDispatch)) {
				failDispatch();
			}
		});
	}

	abort(turnId: string, reason: "cancelled" | "job_aborted"): boolean {
		if (this.exited || this.currentTurn?.turnId !== turnId) return false;
		this.currentTurn.abortController.abort(reason === "cancelled" ? "turn_aborted" : reason);
		this.send({ type: "turn:abort", turnId, reason });
		return true;
	}

	private dispatchTurnSteerAck(
		token: string,
		steerTimeoutMs: number,
		timeoutLabel: string,
		buildMessage: (reqId: string, sessionId: string) => MasterToWorkerMessage,
	): Promise<boolean> {
		if (this.exited || !this.currentTurn || this.currentTurn.turnId !== token) {
			return Promise.resolve(false);
		}
		const reqId = randomUUID();
		const sessionId = this.currentTurn.sessionId;
		return new Promise<boolean>((resolve) => {
			const timer = setTimeout(() => {
				if (this.pendingSteers.delete(reqId)) {
					logger.warn({ workerId: this.id, turnId: token, reqId }, timeoutLabel);
					resolve(false);
				}
			}, steerTimeoutMs);
			timer.unref?.();
			const failDispatch = () => {
				if (!this.pendingSteers.delete(reqId)) return;
				clearTimeout(timer);
				resolve(false);
			};
			this.pendingSteers.set(reqId, { resolve, timer });
			if (!this.send(buildMessage(reqId, sessionId), failDispatch)) {
				failDispatch();
			}
		});
	}

	steer(
		token: string,
		prompt: string,
		steerTimeoutMs: number,
		images?: ImageContent[],
		attachmentContext?: string,
		steerId?: string,
	): Promise<boolean> {
		return this.dispatchTurnSteerAck(token, steerTimeoutMs, "turn:steer timed out awaiting worker ACK", (reqId, sessionId) => ({
			type: "turn:steer",
			reqId,
			turnId: token,
			sessionId,
			prompt,
			images,
			...(attachmentContext ? { attachmentContext } : {}),
			...(steerId ? { steerId } : {}),
		}));
	}

	cancelSteer(
		token: string,
		steerId: string,
		steerTimeoutMs: number,
	): Promise<boolean> {
		return this.dispatchTurnSteerAck(token, steerTimeoutMs, "turn:cancel_steer timed out awaiting worker ACK", (reqId) => ({
			type: "turn:cancel_steer",
			reqId,
			turnId: token,
			steerId,
		}));
	}

	/** Send a tracked `subagent:rpc` IPC call to a specific worker with bounded timeout. */
	async subagentRpc(
		sessionId: string,
		sessionPath: string,
		method: SubagentRpcMethod,
		params: Record<string, unknown> | undefined,
		timeoutMs: number,
	): Promise<SubagentRpcResult> {
		try {
			return await this.sendTrackedWorkerOp<SubagentRpcResult>(
				{ type: "subagent:rpc", reqId: randomUUID(), sessionId, sessionPath: sessionPath || undefined, method, params },
				`subagent RPC '${method}'`,
				timeoutMs,
			);
		} catch (err) {
			if (err instanceof WorkerOpTimeoutError) {
				return { ok: false, error: { code: "timeout", message: `Subagent RPC '${method}' timed out` } };
			}
			if (err instanceof WorkerDispatchError) {
				return { ok: false, error: { code: "ipc_send_failed", message: "Failed to send subagent RPC to worker" } };
			}
			return { ok: false, error: { code: "worker_error", message: err instanceof Error ? err.message : String(err) } };
		}
	}

	private handleSubagentMessage(
		msg: Extract<WorkerToMasterMessage, { type: "subagent:rpc_result" | "subagent:event" }>,
	): void {
		if (msg.type === "subagent:rpc_result") {
			const op = this.pendingOps.get(msg.reqId);
			if (!op) return;
			this.pendingOps.delete(msg.reqId);
			op.resolve(
				msg.ok
					? { ok: true, data: msg.data }
					: { ok: false, error: msg.error ?? { code: "rpc_error", message: "Subagent RPC failed" } },
			);
			return;
		}
		try {
			this.messageHost.onSubagentEvent?.(msg.sessionId, msg.eventType, msg.hint);
		} catch {
			// Observer failures must not disrupt worker message processing.
		}
	}

	private dispatch(msg: WorkerToMasterMessage): void {
		const host = this.messageHost;
		switch (msg.type) {
			case "worker:ready": {
				this.ready = true;
				this.clearReadyTimer();
				logger.info({ workerId: this.id, workerPid: msg.pid, startupMs: msg.startupMs }, "agent worker ready");
				this.resolveReady();
				return;
			}
			case "worker:fatal": {
				this.clearReadyTimer();
				this.stale = true;
				this.startupFailed = true;
				logger.error({ workerId: this.id, message: msg.message }, "agent worker fatal error");
				this.rejectReady(new Error(msg.message));
				return;
			}
			case "turn:event": {
				const handle = this.currentTurn;
				if (!handle || handle.turnId !== msg.turnId) return;
				if (msg.contextUsage) {
					host.cacheSessionContextUsage(msg.sessionId, msg.contextUsage, handle.modelKey, false);
				}
				try {
					host.onPromptEvent?.(msg.event as AgentSessionEvent, msg.sessionPath);
				} catch (err) {
					logger.warn({ err, workerId: this.id }, "prompt event observer failed");
				}
				handle.onEvent(msg.event as AgentSessionEvent);
				return;
			}
			case "turn:done": {
				const handle = this.currentTurn;
				if (!handle || handle.turnId !== msg.turnId) return;
				this.currentTurn = null;
				if (msg.contextUsage) {
					host.cacheSessionContextUsage(msg.sessionId, msg.contextUsage, handle.modelKey);
				}
				if (!handle.abortController.signal.aborted) {
					handle.abortController.abort("turn_finished");
				}
				handle.resolve({
					status: msg.status,
					fullText: msg.fullText,
					errorMessage: msg.errorMessage,
					reason: msg.reason,
				});
				if (msg.status === "completed") {
					host.onHealthyTurnCompleted?.();
				}
				if (host.onTurnFinished && msg.status === "completed") {
					void Promise.resolve(host.onTurnFinished(msg.sessionId, msg.sessionPath)).catch((err) => {
						logger.warn({ err, sessionId: msg.sessionId }, "onTurnFinished callback failed");
					});
				}
				return;
			}
			case "turn:steer_result":
			case "turn:cancel_steer_result": {
				const pending = this.pendingSteers.get(msg.reqId);
				if (!pending) return;
				clearTimeout(pending.timer);
				this.pendingSteers.delete(msg.reqId);
				pending.resolve(msg.ok === true);
				return;
			}
			case "session:op_result": {
				const op = this.pendingOps.get(msg.reqId);
				if (!op) return;
				this.pendingOps.delete(msg.reqId);
				if (msg.ok) {
					op.resolve(msg.data);
				} else if (
					msg.errorCode === "entry_not_found"
					|| msg.errorCode === "not_user_message"
					|| msg.errorCode === "not_active_branch"
				) {
					op.reject(new SessionEditError(msg.errorCode, msg.error || "Session edit failed"));
				} else {
					op.reject(new Error(msg.error || "Worker session op failed"));
				}
				return;
			}
			case "subagent:rpc_result":
			case "subagent:event":
				this.handleSubagentMessage(msg);
				return;
			case "config:sync_result": {
				const op = this.pendingOps.get(msg.reqId);
				if (!op) return;
				this.pendingOps.delete(msg.reqId);
				if (msg.ok) op.resolve(undefined);
				else op.reject(new Error(msg.error || "Worker config:sync failed"));
				return;
			}
			case "bridge:question_ask": {
				void Promise.resolve()
					.then(() => host.qBridge.askForTurn(
						{ sessionId: msg.sessionId, turnId: msg.turnId },
						msg.params,
						msg.toolCallId,
						msg.questionId,
					))
					.then(
						(result) => {
							this.send({ type: "bridge:question_response", questionId: msg.questionId, result });
						},
						(err) => {
							logger.warn({ err, workerId: this.id, questionId: msg.questionId }, "bridge:question_ask failed; replying cancelled");
							this.send({
								type: "bridge:question_response",
								questionId: msg.questionId,
								result: { answers: [], cancelled: true, error: err instanceof Error ? err.message : "bridge_error" },
							});
						},
					);
				return;
			}
			case "bridge:permission_ask": {
				void Promise.resolve()
					.then(() => host.pBridge.authorizeForTurn(
						{ sessionId: msg.sessionId, turnId: msg.turnId },
						msg.details,
					))
					.then(
						(verdict) => {
							this.send({ type: "bridge:permission_response", requestId: msg.requestId, verdict });
						},
						(err) => {
							logger.warn({ err, workerId: this.id, requestId: msg.requestId }, "bridge:permission_ask failed; replying deny");
							this.send({
								type: "bridge:permission_response",
								requestId: msg.requestId,
								verdict: { kind: "deny", reason: err instanceof Error ? err.message : "Permission bridge error" },
							});
						},
					);
				return;
			}
			case "host_rpc:call": {
				const turnSignal = this.currentTurn && (!msg.turnId || this.currentTurn.turnId === msg.turnId)
					? this.currentTurn.abortController.signal
					: undefined;
				void host.hostRpc(msg.service, msg.method, msg.params, {
					sessionId: msg.sessionId,
					turnId: msg.turnId,
					...(turnSignal ? { signal: turnSignal } : {}),
				}).then(
					(data) => this.send({ type: "host_rpc:result", rpcId: msg.rpcId, ok: true, data }),
					(err) =>
						this.send({
							type: "host_rpc:result",
							rpcId: msg.rpcId,
							ok: false,
							error: err instanceof Error ? err.message : String(err),
						}),
				);
				return;
			}
		}
	}

	private cleanupExit(code: number | null, signal: NodeJS.Signals | null): void {
		const host = this.exitHost;
		if (this.exited) return;
		this.exited = true;
		this.clearReadyTimer();
		this.finishStop?.();
		// Reap any detached descendant grandchildren even when the worker exited cleanly with code 0.
		if (process.platform !== "win32" && this.child.pid && this.child.pid > 1 && this.child.pid !== process.pid) {
			try { process.kill(-this.child.pid, "SIGKILL"); } catch { /* process group already exited */ }
		}
		host.removeWorker(this.id);

		const exitErr = new Error(`Agent worker ${this.id} exited unexpectedly (code=${code}, signal=${signal})`);
		if (!this.ready) this.rejectReady(exitErr);

		if (this.currentTurn) {
			const turn = this.currentTurn;
			this.currentTurn = null;
			if (!turn.abortController.signal.aborted) {
				turn.abortController.abort("worker_exited");
			}
			turn.resolve({
				status: "error",
				fullText: "",
				errorMessage: exitErr.message,
			});
		}

		for (const [reqId, op] of this.pendingOps) {
			this.pendingOps.delete(reqId);
			op.reject(exitErr);
		}
		for (const [reqId, steer] of this.pendingSteers) {
			clearTimeout(steer.timer);
			this.pendingSteers.delete(reqId);
			steer.resolve(false);
		}

		if (!host.isShuttingDown()) {
			const intentionalStop = !this.startupFailed
				&& (this.stopReason !== null ? INTENTIONAL_STOP_REASONS.has(this.stopReason) : this.stale);
			const isUnexpected = !intentionalStop && (this.startupFailed || code !== 0 || signal !== null);
			if (isUnexpected) {
				host.recordUnexpectedExit();
			}
			const uptimeMs = Math.max(0, Date.now() - this.spawnedAt);
			logger.warn(
				{ workerId: this.id, code, signal, ready: this.ready, uptimeMs, stopReason: this.stopReason },
				"agent worker exited; draining waiters",
			);
			host.onAfterUnexpectedExit(this.ready, uptimeMs, isUnexpected, intentionalStop);
		}
	}

	/** Timeout, pool shutdown and recycling can all race to stop the same child. */
	terminate(reason: string): Promise<void> {
		if (!this.stopReason) this.stopReason = reason;
		if (this.exited) return Promise.resolve();
		if (reason === "master_shutdown") this.currentTurn?.abortController.abort("pool_shutdown");
		if (this.stopping) return this.stopping;
		this.stopping = new Promise<void>((resolve) => {
			const ipcOpen = this.child.connected !== false;
			// When IPC is already disconnected, `worker:shutdown` is a no-op; kill
			// immediately with a brief reap cap instead of waiting full shutdownGraceMs.
			const waitMs = ipcOpen ? this.shutdownGraceMs : Math.min(this.shutdownGraceMs, 250);
			const timer = setTimeout(() => {
				if (!this.exited) killWorkerProcessTree(this.child);
				resolve();
			}, waitMs);
			timer.unref?.();
			this.finishStop = () => {
				clearTimeout(timer);
				resolve();
			};
			if (ipcOpen) this.send({ type: "worker:shutdown", reason });
			else killWorkerProcessTree(this.child);
		});
		return this.stopping;
	}
}
