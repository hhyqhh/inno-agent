import { fork } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import type { InnoConfig } from "../config.js";
import { getLogContext, logger } from "../logger.js";
import type { RuntimePaths } from "../runtime.js";
import type { SessionContextUsage } from "../shared/context-usage.js";
import type { PermissionBridge } from "./permission-bridge.js";
import type { StreamEventCallback } from "./pi-runner.js";
import type { QuestionBridge } from "./question-bridge.js";
import { SessionEditError, type SessionEditErrorCode } from "./session-file-ops.js";
import type { HostRpcDispatchFn } from "./worker-host-rpc.js";
import {
	finalizePromptRun,
	isQueueTaskCancelled,
	type PromptRunLifecycle,
	type PromptRunOutcome,
} from "./prompt-queue.js";
import {
	killWorkerProcessTree,
	modelKeyFromTarget,
	sanitizeConfigForWorker,
	type ActiveTurnHandle,
	type WorkerRecord,
} from "./worker-pool-types.js";
import type { SubagentEventHint, SubagentEventKind } from "../shared/subagent-protocol.js";
import { handleWorkerSubagentMessage } from "./worker-pool-subagent.js";
import type { MasterToWorkerMessage, RemoteToolDescriptor, SessionOpKind, TurnTargetModel, TurnWorkspaceSnapshot, WorkerToMasterMessage } from "./worker-protocol.js";

interface WorkerMessageHost {
	onPromptEvent?: (event: AgentSessionEvent, sessionPath: string) => void;
	onSubagentEvent?: (sessionId: string, eventType: SubagentEventKind, hint: SubagentEventHint) => void;
	onTurnFinished?: (sessionId: string, sessionPath: string) => void | Promise<void>;
	onActiveTurnCompleted: (turnId: string) => void;
	onHealthyTurnCompleted?: () => void;
	cacheSessionContextUsage: (sessionId: string, usage: SessionContextUsage, modelKey?: string) => void;
	qBridge: QuestionBridge;
	pBridge: PermissionBridge;
	hostRpc: HostRpcDispatchFn;
}

interface WorkerExitHost {
	isShuttingDown: () => boolean;
	removeWorker: (workerId: string) => void;
	removeActiveTurn: (turnId: string) => void;
	recordUnexpectedExit: () => void;
	onAfterUnexpectedExit: (ready: boolean, uptimeMs: number, isUnexpected: boolean, wasStale: boolean) => void;
}

class WorkerOpTimeoutError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "WorkerOpTimeoutError";
	}
}

export interface SpawnWorkerParams {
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
	registerWorker: (record: WorkerRecord) => void;
	messageHost: WorkerMessageHost;
	exitHost: WorkerExitHost;
}

function clearWorkerReadyTimer(worker: WorkerRecord): void {
	if (worker.readyTimer) {
		clearTimeout(worker.readyTimer);
		worker.readyTimer = null;
	}
}

export function sendWorkerMessage(worker: WorkerRecord, msg: MasterToWorkerMessage): boolean {
	if (worker.exited || !worker.child.connected) return false;
	try {
		return worker.child.send(msg);
	} catch (err) {
		logger.warn({ err, workerId: worker.id, msgType: msg.type }, "worker IPC send failed");
		return false;
	}
}

function sendTrackedWorkerOp<T>(
	worker: WorkerRecord,
	reqId: string,
	msg: MasterToWorkerMessage,
	label: string,
	timeoutMs: number,
): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = setTimeout(() => {
			if (worker.pendingOps.delete(reqId)) {
				// Worker may still be running the timed-out op; force recycle on release.
				worker.stale = true;
				reject(new WorkerOpTimeoutError(`Worker ${label} timed out after ${timeoutMs}ms`));
			}
		}, timeoutMs);
		timer.unref?.();
		worker.pendingOps.set(reqId, {
			resolve: (data) => {
				clearTimeout(timer);
				resolve(data as T);
			},
			reject: (err) => {
				clearTimeout(timer);
				reject(err);
			},
		});
		const sent = sendWorkerMessage(worker, msg);
		if (!sent) {
			clearTimeout(timer);
			worker.pendingOps.delete(reqId);
			if (!worker.exited) worker.stale = true;
			reject(new Error(`Worker disconnected before ${label} dispatch`));
		}
	});
}

export function sendDirectWorkerSessionOp<T>(
	worker: WorkerRecord,
	op: SessionOpKind,
	payload?: Record<string, unknown>,
	timeoutMs = 30_000,
	sessionPath?: string,
): Promise<T> {
	const reqId = randomUUID();
	return sendTrackedWorkerOp<T>(
		worker,
		reqId,
		{ type: "session:op", reqId, op, sessionPath, payload },
		`session op "${op}"`,
		timeoutMs,
	);
}

export function sendWorkerConfigSync(
	worker: WorkerRecord,
	config: InnoConfig,
	refreshProviders: boolean,
	timeoutMs = 15_000,
	options?: { disableLocalMcp?: boolean },
): Promise<void> {
	const reqId = randomUUID();
	const safeConfig = sanitizeConfigForWorker(config, options);
	return sendTrackedWorkerOp<void>(
		worker,
		reqId,
		{ type: "config:sync", reqId, config: safeConfig, refreshProviders },
		"config:sync",
		timeoutMs,
	);
}

function dispatchWorkerMessage(
	worker: WorkerRecord,
	msg: WorkerToMasterMessage,
	resolveReady: () => void,
	rejectReady: (err: Error) => void,
	host: WorkerMessageHost,
): void {
	switch (msg.type) {
		case "worker:ready": {
			worker.ready = true;
			clearWorkerReadyTimer(worker);
			logger.info({ workerId: worker.id, workerPid: msg.pid, startupMs: msg.startupMs }, "agent worker ready");
			resolveReady();
			return;
		}
		case "worker:fatal": {
			clearWorkerReadyTimer(worker);
			worker.stale = true;
			worker.startupFailed = true;
			logger.error({ workerId: worker.id, message: msg.message }, "agent worker fatal error");
			rejectReady(new Error(msg.message));
			return;
		}
		case "turn:event": {
			const handle = worker.activeTurn;
			if (!handle || handle.turnId !== msg.turnId) return;
			try {
				host.onPromptEvent?.(msg.event as AgentSessionEvent, msg.sessionPath);
			} catch (err) {
				logger.warn({ err, workerId: worker.id }, "prompt event observer failed");
			}
			handle.onEvent(msg.event as AgentSessionEvent);
			return;
		}
		case "turn:done": {
			const handle = worker.activeTurn;
			if (!handle || handle.turnId !== msg.turnId) return;
			worker.activeTurn = null;
			host.onActiveTurnCompleted(msg.turnId);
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
			const pending = worker.pendingSteers.get(msg.reqId);
			if (!pending) return;
			clearTimeout(pending.timer);
			worker.pendingSteers.delete(msg.reqId);
			pending.resolve(msg.ok === true);
			return;
		}
		case "session:op_result": {
			const op = worker.pendingOps.get(msg.reqId);
			if (!op) return;
			worker.pendingOps.delete(msg.reqId);
			if (msg.ok) {
				op.resolve(msg.data);
			} else if (
				msg.errorCode === "entry_not_found"
				|| msg.errorCode === "not_user_message"
				|| msg.errorCode === "not_active_branch"
			) {
				op.reject(new SessionEditError(msg.errorCode as SessionEditErrorCode, msg.error || "Session edit failed"));
			} else {
				op.reject(new Error(msg.error || "Worker session op failed"));
			}
			return;
		}
		case "subagent:rpc_result":
		case "subagent:event":
			handleWorkerSubagentMessage(worker, msg, host.onSubagentEvent);
			return;
		case "config:sync_result": {
			const op = worker.pendingOps.get(msg.reqId);
			if (!op) return;
			worker.pendingOps.delete(msg.reqId);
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
						sendWorkerMessage(worker, { type: "bridge:question_response", questionId: msg.questionId, result });
					},
					(err) => {
						logger.warn({ err, workerId: worker.id, questionId: msg.questionId }, "bridge:question_ask failed; replying cancelled");
						sendWorkerMessage(worker, {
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
						sendWorkerMessage(worker, { type: "bridge:permission_response", requestId: msg.requestId, verdict });
					},
					(err) => {
						logger.warn({ err, workerId: worker.id, requestId: msg.requestId }, "bridge:permission_ask failed; replying deny");
						sendWorkerMessage(worker, {
							type: "bridge:permission_response",
							requestId: msg.requestId,
							verdict: { kind: "deny", reason: err instanceof Error ? err.message : "Permission bridge error" },
						});
					},
				);
			return;
		}
		case "host_rpc:call": {
			const turnSignal = worker.activeTurn && (!msg.turnId || worker.activeTurn.turnId === msg.turnId)
				? worker.activeTurn.abortController.signal
				: undefined;
			void host.hostRpc(msg.service, msg.method, msg.params, {
				sessionId: msg.sessionId,
				turnId: msg.turnId,
				...(turnSignal ? { signal: turnSignal } : {}),
			}).then(
				(data) => sendWorkerMessage(worker, { type: "host_rpc:result", rpcId: msg.rpcId, ok: true, data }),
				(err) =>
					sendWorkerMessage(worker, {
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

function cleanupExitedWorker(
	worker: WorkerRecord,
	code: number | null,
	signal: NodeJS.Signals | null,
	rejectReady: (err: Error) => void,
	host: WorkerExitHost,
): void {
	if (worker.exited) return;
	worker.exited = true;
	clearWorkerReadyTimer(worker);
	if (worker.idleTimer) {
		clearTimeout(worker.idleTimer);
		worker.idleTimer = null;
	}
	// Reap any detached descendant grandchildren even when the worker exited cleanly with code 0.
	if (worker.detachedGroup && worker.child.pid && worker.child.pid > 1 && worker.child.pid !== process.pid) {
		try { process.kill(-worker.child.pid, "SIGKILL"); } catch { /* process group already exited */ }
	}
	host.removeWorker(worker.id);

	const exitErr = new Error(`Agent worker ${worker.id} exited unexpectedly (code=${code}, signal=${signal})`);
	if (!worker.ready) rejectReady(exitErr);

	if (worker.activeTurn) {
		const turn = worker.activeTurn;
		worker.activeTurn = null;
		host.removeActiveTurn(turn.turnId);
		if (!turn.abortController.signal.aborted) {
			turn.abortController.abort("worker_exited");
		}
		turn.resolve({
			status: "error",
			fullText: "",
			errorMessage: exitErr.message,
		});
	}

	for (const [reqId, op] of worker.pendingOps) {
		worker.pendingOps.delete(reqId);
		op.reject(exitErr);
	}
	for (const [reqId, steer] of worker.pendingSteers) {
		clearTimeout(steer.timer);
		worker.pendingSteers.delete(reqId);
		steer.resolve(false);
	}

	if (!host.isShuttingDown()) {
		const intentionalStale = worker.stale && !worker.startupFailed;
		const isUnexpected = !intentionalStale && (code !== 0 || signal !== null);
		if (isUnexpected) {
			host.recordUnexpectedExit();
		}
		const uptimeMs = worker.spawnedAt ? Math.max(0, Date.now() - worker.spawnedAt) : Number.POSITIVE_INFINITY;
		logger.warn({ workerId: worker.id, code, signal, ready: worker.ready, uptimeMs }, "agent worker exited; draining waiters");
		host.onAfterUnexpectedExit(worker.ready, uptimeMs, isUnexpected, intentionalStale);
	}
}

export function spawnWorkerProcess(params: SpawnWorkerParams): WorkerRecord {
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
	const child = fork(params.workerEntryPath, [], {
		env,
		execArgv,
		stdio: ["ignore", "pipe", "pipe", "ipc"],
		// Place each Unix worker in its own process group so force-reaping via
		// `-pid` terminates descendant bash/sandbox/subagent trees too.
		detached,
	});

	let resolveReady!: () => void;
	let rejectReady!: (err: Error) => void;
	const readyPromise = new Promise<void>((resolve, reject) => {
		resolveReady = resolve;
		rejectReady = reject;
	});
	// Prevent unhandled rejection if a warm worker fails before anyone awaits it.
	readyPromise.catch(() => {});

	const record: WorkerRecord = {
		id: params.id,
		child,
		ready: false,
		readyPromise,
		readyTimer: null,
		busy: false,
		stale: false,
		lastSessionId: null,
		lastUsedAt: Date.now(),
		spawnedAt: Date.now(),
		idleTimer: null,
		activeTurn: null,
		pendingOps: new Map(),
		pendingSteers: new Map(),
		detachedGroup: process.platform !== "win32",
		exited: false,
	};
	params.registerWorker(record);

	record.readyTimer = setTimeout(() => {
		record.readyTimer = null;
		if (record.ready || record.exited) return;
		record.stale = true;
		record.startupFailed = true;
		const err = new Error(`Agent worker ${record.id} failed to become ready within ${params.readyTimeoutMs}ms`);
		logger.error({ workerId: record.id, timeoutMs: params.readyTimeoutMs }, "agent worker startup timed out; terminating");
		rejectReady(err);
		terminateWorkerProcess(record, "ready_timeout", params.shutdownGraceMs);
	}, params.readyTimeoutMs);
	record.readyTimer.unref?.();

	child.stdout?.on("data", (chunk: Buffer) => {
		logger.debug({ workerId: params.id, output: chunk.toString("utf-8").slice(0, 500) }, "worker stdout");
	});
	child.stderr?.on("data", (chunk: Buffer) => {
		logger.debug({ workerId: params.id, output: chunk.toString("utf-8").slice(0, 500) }, "worker stderr");
	});

	child.on("message", (raw: unknown) => {
		if (!raw || typeof raw !== "object" || typeof (raw as { type?: unknown }).type !== "string") return;
		dispatchWorkerMessage(record, raw as WorkerToMasterMessage, resolveReady, rejectReady, params.messageHost);
	});

	child.on("exit", (code, signal) => {
		cleanupExitedWorker(record, code, signal, rejectReady, params.exitHost);
	});

	child.on("error", (err) => {
		logger.warn({ err, workerId: params.id }, "worker process error");
		// Route spawn/IPC errors through cleanupExitedWorker so a worker that
		// emits `error` without `exit` never leaks a busy pool slot.
		cleanupExitedWorker(record, null, null, rejectReady, params.exitHost);
	});

	sendWorkerMessage(record, {
		type: "worker:init",
		workerId: params.id,
		config: sanitizeConfigForWorker(params.config, { disableLocalMcp: params.disableLocalMcp }),
		paths: params.paths,
		sandbox: params.sandbox,
		...(params.disableLocalMcp ? { disableLocalMcp: true } : {}),
		...(params.remoteTools && params.remoteTools.length > 0 ? { remoteTools: params.remoteTools } : {}),
		...(params.mcpTools && params.mcpTools.length > 0 ? { mcpTools: params.mcpTools } : {}),
	});

	return record;
}

interface DispatchWorkerTurnParams {
	worker: WorkerRecord;
	turnId: string;
	sessionId: string;
	sessionPath: string;
	cwd?: string;
	prompt: string;
	images?: ImageContent[];
	imageFallbackPrompt?: string;
	attachmentContext?: string;
	mode: "prompt" | "compact";
	workspaceSnapshot?: TurnWorkspaceSnapshot | null;
	targetModel?: TurnTargetModel;
	modelKey?: string;
	onEvent: StreamEventCallback;
	registerActiveTurn: (turnId: string, worker: WorkerRecord) => void;
	unregisterActiveTurn: (turnId: string) => void;
}

function dispatchWorkerTurn(params: DispatchWorkerTurnParams): Promise<{
	status: "completed" | "aborted" | "error";
	fullText: string;
	errorMessage?: string;
	reason?: string;
}> {
	const {
		worker,
		turnId,
		sessionId,
		sessionPath,
		cwd,
		prompt,
		images,
		imageFallbackPrompt,
		attachmentContext,
		mode,
		workspaceSnapshot,
		targetModel,
		modelKey,
		onEvent,
		registerActiveTurn,
		unregisterActiveTurn,
	} = params;

	return new Promise((resolve) => {
		const handle: ActiveTurnHandle = {
			turnId,
			sessionId,
			sessionPath,
			modelKey,
			onEvent,
			abortController: new AbortController(),
			resolve,
		};
		worker.activeTurn = handle;
		registerActiveTurn(turnId, worker);
		const logContext = getLogContext();
		const sent = sendWorkerMessage(worker, {
			type: "turn:run",
			turnId,
			sessionId,
			sessionPath,
			cwd,
			prompt,
			images,
			imageFallbackPrompt,
			attachmentContext,
			mode,
			...(workspaceSnapshot ? { workspaceSnapshot } : {}),
			...(targetModel ? { targetModel } : {}),
			...(logContext ? { logContext } : {}),
		});
		if (!sent) {
			if (worker.activeTurn === handle) worker.activeTurn = null;
			unregisterActiveTurn(turnId);
			resolve({
				status: "error",
				fullText: "",
				errorMessage: "Worker disconnected before turn dispatch",
			});
		}
	});
}

function dispatchTurnSteerAck(
	worker: WorkerRecord,
	token: string,
	steerTimeoutMs: number,
	timeoutLabel: string,
	buildMessage: (reqId: string, sessionId: string) => MasterToWorkerMessage,
): Promise<boolean> {
	if (worker.exited || !worker.activeTurn || worker.activeTurn.turnId !== token) {
		return Promise.resolve(false);
	}
	const reqId = randomUUID();
	const sessionId = worker.activeTurn.sessionId;
	return new Promise<boolean>((resolve) => {
		const timer = setTimeout(() => {
			if (worker.pendingSteers.delete(reqId)) {
				logger.warn({ workerId: worker.id, turnId: token, reqId }, timeoutLabel);
				resolve(false);
			}
		}, steerTimeoutMs);
		timer.unref?.();
		worker.pendingSteers.set(reqId, { resolve, timer });
		if (!sendWorkerMessage(worker, buildMessage(reqId, sessionId))) {
			clearTimeout(timer);
			worker.pendingSteers.delete(reqId);
			resolve(false);
		}
	});
}

export function steerWorkerTurn(
	worker: WorkerRecord,
	token: string,
	prompt: string,
	steerTimeoutMs: number,
	images?: ImageContent[],
	attachmentContext?: string,
	steerId?: string,
): Promise<boolean> {
	return dispatchTurnSteerAck(worker, token, steerTimeoutMs, "turn:steer timed out awaiting worker ACK", (reqId, sessionId) => ({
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

export function cancelWorkerSteer(
	worker: WorkerRecord,
	token: string,
	steerId: string,
	steerTimeoutMs: number,
): Promise<boolean> {
	return dispatchTurnSteerAck(worker, token, steerTimeoutMs, "turn:cancel_steer timed out awaiting worker ACK", (reqId) => ({
		type: "turn:cancel_steer",
		reqId,
		turnId: token,
		steerId,
	}));
}

export interface ExecutePoolTurnParams {
	mode: "prompt" | "compact";
	sessionId: string;
	sessionPath: string;
	prompt: string;
	onEvent: StreamEventCallback;
	images?: ImageContent[];
	lifecycle?: PromptRunLifecycle;
	cwdOverride?: string;
	imageFallbackPrompt?: string;
	attachmentContext?: string;
	acquireWorker: (
		sessionId: string,
		turnId: string,
		signal?: AbortSignal,
		lane?: import("./prompt-queue.js").ExecutionLane,
	) => Promise<WorkerRecord>;
	releaseWorker: (worker: WorkerRecord) => void;
	registerPendingTurnAbort?: (turnId: string, controller: AbortController) => void;
	unregisterPendingTurnAbort?: (turnId: string) => void;
	resolveWorkspaceSnapshot?: (
		sessionId: string,
		sessionPath: string,
		cwdOverride?: string,
	) => Promise<TurnWorkspaceSnapshot | null> | TurnWorkspaceSnapshot | null;
	resolveCwd?: (sessionPath: string) => string | null;
	resolveTargetModel: (sessionId: string) => TurnTargetModel | undefined;
	providerBreaker?: import("./provider-circuit-breaker.js").ProviderCircuitBreaker;
	registerActiveTurn: (turnId: string, worker: WorkerRecord) => void;
	unregisterActiveTurn: (turnId: string) => void;
}

export async function executePoolTurn(params: ExecutePoolTurnParams): Promise<string> {
	const {
		mode,
		sessionId,
		sessionPath,
		prompt,
		onEvent,
		images,
		lifecycle,
		cwdOverride,
		imageFallbackPrompt,
		attachmentContext,
	} = params;

	const turnId = lifecycle?.token || randomUUID();
	const startupAbort = new AbortController();
	params.registerPendingTurnAbort?.(turnId, startupAbort);
	let outcome: PromptRunOutcome = { type: "error", error: new Error("Turn did not start") };

	try {
		if (startupAbort.signal.aborted || (lifecycle?.shouldStart && !(await lifecycle.shouldStart()))) {
			outcome = { type: "aborted", reason: "cancelled_before_start", fullText: "" };
		} else {
			let worker: WorkerRecord | null = null;
			try {
				worker = await params.acquireWorker(sessionId, turnId, startupAbort.signal, lifecycle?.lane);
			} catch (error) {
				if (isQueueTaskCancelled(error) || startupAbort.signal.aborted || lifecycle?.isCancellationRequested?.()) {
					outcome = { type: "aborted", reason: "cancelled_before_start", fullText: "" };
				} else {
					outcome = { type: "error", error, fullText: "" };
				}
			}
			if (worker) {
				try {
					if (startupAbort.signal.aborted || (lifecycle?.shouldStart && !(await lifecycle.shouldStart()))) {
						outcome = { type: "aborted", reason: "cancelled_before_start", fullText: "" };
					} else {
						await lifecycle?.onStart?.();
						const workspaceSnapshot = params.resolveWorkspaceSnapshot
							? await params.resolveWorkspaceSnapshot(sessionId, sessionPath, cwdOverride)
							: null;
						if (startupAbort.signal.aborted || lifecycle?.isCancellationRequested?.()) {
							outcome = { type: "aborted", reason: "cancelled_before_start", fullText: "" };
						} else {
							const resolvedCwd = cwdOverride ?? workspaceSnapshot?.workspaceDir ?? params.resolveCwd?.(sessionPath) ?? undefined;
							const targetModel = params.resolveTargetModel(sessionId);
							const modelKey = modelKeyFromTarget(targetModel);
							const provider = targetModel?.provider;
							const probe = params.providerBreaker?.acquire(provider) ?? { isProbe: false };
							let settledBreaker = false;
							try {
								const result = await dispatchWorkerTurn({
									worker,
									turnId,
									sessionId,
									sessionPath,
									cwd: resolvedCwd,
									prompt,
									images,
									imageFallbackPrompt,
									attachmentContext,
									mode,
									workspaceSnapshot,
									targetModel,
									modelKey,
									onEvent,
									registerActiveTurn: params.registerActiveTurn,
									unregisterActiveTurn: params.unregisterActiveTurn,
								});
								// Check cancellation/abort BEFORE `completed` so a turn that was
								// cancelled during execution is never misclassified as completed.
								if (result.status === "aborted" || lifecycle?.isCancellationRequested?.()) {
									outcome = { type: "aborted", reason: result.reason || "cancelled", fullText: result.fullText };
								} else if (result.status === "completed") {
									params.providerBreaker?.recordSuccess(provider);
									settledBreaker = true;
									outcome = { type: "completed", fullText: result.fullText };
								} else {
									params.providerBreaker?.recordFailure(provider, result.errorMessage, probe.isProbe);
									settledBreaker = true;
									outcome = {
										type: "error",
										error: new Error(result.errorMessage || "Worker turn failed"),
										fullText: result.fullText,
									};
								}
							} finally {
								if (!settledBreaker) params.providerBreaker?.releaseProbe(provider, probe.isProbe);
							}
						}
					}
				} catch (error) {
					outcome = startupAbort.signal.aborted || lifecycle?.isCancellationRequested?.()
						? { type: "aborted", reason: "cancelled", error, fullText: "" }
						: { type: "error", error, fullText: "" };
				} finally {
					params.releaseWorker(worker);
				}
			}
		}
	} finally {
		params.unregisterPendingTurnAbort?.(turnId);
	}

	await finalizePromptRun(outcome, lifecycle, sessionPath);
	if (outcome.type === "error") {
		throw outcome.error instanceof Error ? outcome.error : new Error(String(outcome.error));
	}
	return outcome.fullText ?? "";
}

export function terminateWorkerProcess(worker: WorkerRecord, reason: string, shutdownGraceMs: number): void {
	if (worker.exited) return;
	sendWorkerMessage(worker, { type: "worker:shutdown", reason });
	const killTimer = setTimeout(() => {
		if (!worker.exited) {
			killWorkerProcessTree(worker.child);
		}
	}, shutdownGraceMs);
	killTimer.unref?.();
}
