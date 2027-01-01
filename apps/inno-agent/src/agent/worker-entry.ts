/**
 * Standalone Agent Worker subprocess entrypoint.
 *
 * Forked by `WorkerPoolExecutor` in the Master process. Each worker owns one
 * isolated `pi-coding-agent` runtime (`pi-runner.ts`), forwards interactive
 * question/permission prompts and heavy HostRpc calls (Office UNO, channels)
 * back to Master over Node IPC, and self-terminates if the parent disconnects.
 */
import "source-map-support/register.js";
import { randomUUID } from "node:crypto";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { sanitizeDisplayPiEvent } from "../utils/display-sanitize.js";
import { setConfiguredLibreOfficePath, setManagedLibreOfficeDir } from "../office/engine-locator.js";
import { getManagedLibreOfficeRoot } from "../office/libreoffice-installer.js";
import { closeAllL2Memory } from "../memory/l2/l2-memory.js";
import { closeAllL3Memory } from "../memory/l3/l3-memory.js";
import { closeStateDb } from "../storage/state-db.js";
import { logger, runWithLogContext } from "../logger.js";
import { installFetchLogger } from "../utils/fetch-logger.js";
import { applyProviderProxyBypass } from "../utils/proxy-bypass.js";
import {
	abortPromptForTurnToken,
	appendAssistantNotificationInSession,
	branchSessionBeforeUserMessage,
	cancelSteerForTurnToken,
	getAvailableModels,
	getSessionIfInitialized,
	initSession,
	persistCancelledQueuedTurn,
	persistPendingUserTurn,
	refreshConfiguredProviders,
	reloadResources,
	runManualCompactionInSession,
	runPromptStreamingInSession,
	steerPromptForTurnToken,
	switchSessionFile,
	syncConfig,
} from "./pi-runner.js";
import { buildContextUsage, createLiveContextUsageSampler } from "./context-usage.js";
import { SubagentHostBridge } from "./subagent-bridge.js";
import {
	PermissionBridge,
	type AuthorizerVerdict,
	type PermissionAskDetails,
} from "./permission-bridge.js";
import { QuestionBridge, type QuestionBridgeResult } from "./question-bridge.js";
import { SessionEditError } from "./session-file-ops.js";
import {
	createRemoteHostTools,
	createRemoteL2IndexWriter,
	createRemoteUnoCaller,
	createWorkerHostRpcClient,
} from "./worker-host-rpc.js";
import type {
	MasterToWorkerMessage,
	TurnTargetModel,
	TurnWorkspaceSnapshot,
	WorkerToMasterMessage,
} from "./worker-protocol.js";

installFetchLogger();

function sendToMaster(msg: WorkerToMasterMessage): boolean {
	if (typeof process.send === "function" && process.connected) {
		try {
			// Pass a callback so async IPC errors (e.g. channel closed under backpressure)
			// do not surface as unhandled errors; ignore boolean return (backpressure).
			process.send(msg, (err) => {
				if (err && process.connected) {
					logger.warn({ err, msgType: msg.type }, "worker->master IPC send callback failed");
				}
			});
			return true;
		} catch {
			return false;
		}
	}
	return false;
}

let workerId = "worker-unknown";
let workerDataDir: string | null = null;
let workerSessionDir: string | null = null;
let workerShuttingDown = false;
let currentLoadedSessionId: string | null = null;
let activeTurn: {
	turnId: string;
	sessionId: string;
	workspaceSnapshot: TurnWorkspaceSnapshot | null;
	cancelled: boolean;
} | null = null;

const subagentBridge = new SubagentHostBridge({
	getSessionId: () => activeTurn?.sessionId ?? currentLoadedSessionId ?? "",
	getAllowedSessionRoots: () => (workerSessionDir ? [workerSessionDir] : []),
	onEvent: (sessionId, eventType, hint) => {
		sendToMaster({ type: "subagent:event", sessionId, eventType, hint });
	},
});

const pendingQuestions = new Map<string, (result: QuestionBridgeResult) => void>();
const pendingPermissions = new Map<string, (verdict: AuthorizerVerdict) => void>();

const rpcClient = createWorkerHostRpcClient(
	sendToMaster,
	() => (activeTurn ? { sessionId: activeTurn.sessionId, turnId: activeTurn.turnId } : undefined),
);

/**
 * Worker-local QuestionBridge subclass: forwards `ask()` to Master over IPC
 * and awaits `bridge:question_response`.
 */
class WorkerQuestionBridgeProxy extends QuestionBridge {
	override ask(params: unknown, toolCallId?: string): Promise<QuestionBridgeResult> {
		const turn = activeTurn;
		if (!turn) return Promise.resolve({ answers: [], cancelled: true, error: "no_ui" });
		const questionId = randomUUID();
		return new Promise<QuestionBridgeResult>((resolve) => {
			pendingQuestions.set(questionId, resolve);
			const sent = sendToMaster({
				type: "bridge:question_ask",
				turnId: turn.turnId,
				sessionId: turn.sessionId,
				questionId,
				params,
				toolCallId,
			});
			if (!sent) {
				pendingQuestions.delete(questionId);
				resolve({ answers: [], cancelled: true, error: "ipc_disconnected" });
			}
		});
	}
}

/**
 * Worker-local PermissionBridge subclass: forwards `authorize()` to Master over
 * IPC (so Master's shared `allow_session` cache & multi-turn UI router apply).
 */
class WorkerPermissionBridgeProxy extends PermissionBridge {
	override authorize(details: PermissionAskDetails): Promise<AuthorizerVerdict> {
		const turn = activeTurn;
		if (!turn) {
			return Promise.resolve({
				kind: "deny",
				reason: "Permission prompt unavailable (no active turn in worker).",
			});
		}
		const requestId = typeof details.requestId === "string" && details.requestId ? details.requestId : randomUUID();
		return new Promise<AuthorizerVerdict>((resolve) => {
			pendingPermissions.set(requestId, resolve);
			const sent = sendToMaster({
				type: "bridge:permission_ask",
				turnId: turn.turnId,
				sessionId: turn.sessionId,
				requestId,
				details: { ...details, requestId },
			});
			if (!sent) {
				pendingPermissions.delete(requestId);
				resolve({ kind: "deny", reason: "Worker IPC channel disconnected." });
			}
		});
	}
}

const workerQuestionBridge = new WorkerQuestionBridgeProxy();
const workerPermissionBridge = new WorkerPermissionBridgeProxy();

function rejectAllPendingBridges(reason: string): void {
	for (const [id, resolve] of pendingQuestions) {
		pendingQuestions.delete(id);
		resolve({ answers: [], cancelled: true, error: reason });
	}
	for (const [id, resolve] of pendingPermissions) {
		pendingPermissions.delete(id);
		resolve({ kind: "deny", reason });
	}
}

function resolveTargetModelContextWindow(target?: TurnTargetModel): number | undefined {
	if (!target?.provider || !target?.modelId) return undefined;
	const match = getAvailableModels().find(
		(model) => model.provider === target.provider && model.id === target.modelId,
	);
	return typeof match?.contextWindow === "number" && Number.isFinite(match.contextWindow) && match.contextWindow > 0
		? match.contextWindow
		: undefined;
}

/** Build the live snapshot for one already-selected event; callers gate sampling via `createLiveContextUsageSampler`. */
function liveContextUsageForEvent(
	sessionId: string,
	targetModel: TurnTargetModel | undefined,
	event: AgentSessionEvent,
): ReturnType<typeof buildContextUsage> | undefined {
	const session = getSessionIfInitialized();
	if (!session) return undefined;
	const current = session.getContextUsage();
	const contextWindow = resolveTargetModelContextWindow(targetModel) ?? current?.contextWindow;
	if (!contextWindow) return undefined;

	let contextUsageOverride: Parameters<typeof buildContextUsage>[4];
	if (event.type === "message_update" && event.message.role === "assistant") {
		const usage = event.message.usage;
		const totalTokens = usage.totalTokens > 0
			? usage.totalTokens
			: usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
		if (Number.isFinite(totalTokens) && totalTokens > 0) {
			contextUsageOverride = {
				tokens: totalTokens,
				contextWindow,
				percent: totalTokens / contextWindow * 100,
			};
		}
	}

	const result = buildContextUsage(sessionId, session, undefined, contextWindow, contextUsageOverride);
	return result.status === "ready" ? result : undefined;
}

async function handleMasterMessage(msg: MasterToWorkerMessage): Promise<void> {
	switch (msg.type) {
		case "worker:init": {
			const startedAt = Date.now();
			workerId = msg.workerId;
			workerDataDir = msg.paths.dataDir;
			workerSessionDir = msg.paths.sessionDir;
			try {
				applyProviderProxyBypass(msg.config);
				setManagedLibreOfficeDir(getManagedLibreOfficeRoot(msg.paths.dataDir));
				setConfiguredLibreOfficePath(msg.config.plugins?.officeEngine?.path);
				const hostTools = msg.remoteTools?.length
					? createRemoteHostTools(msg.remoteTools, rpcClient, "host_tool")
					: [];
				const mcpTools = msg.mcpTools?.length
					? createRemoteHostTools(msg.mcpTools, rpcClient, "mcp")
					: [];
				const combinedExtraTools = [...hostTools, ...mcpTools];
				await initSession(msg.config, msg.paths, undefined, {
					sandbox: msg.sandbox,
					disableLocalMcp: msg.disableLocalMcp,
					extensionDeps: {
						unoCaller: createRemoteUnoCaller(rpcClient),
						questionBridge: workerQuestionBridge,
						permissionBridge: workerPermissionBridge,
						...(combinedExtraTools.length > 0 ? { extraTools: combinedExtraTools } : {}),
						getCurrentSessionId: () => activeTurn?.sessionId ?? "",
						getTurnWorkspaceSnapshot: () => activeTurn?.workspaceSnapshot ?? null,
						requireWorkspaceGuard: true,
						onSkillsChanged: () => {
							void rpcClient.call("skills", "notifyChanged").catch((err) => {
								logger.warn({ err, workerId }, "worker failed to notify Master of skills change");
							});
						},
						persistDefaultModel: async (provider, model) => {
							await rpcClient.call("config", "persistDefaultModel", { provider, model });
						},
						// Master owns serialized L3 indexing on `turn:done` and L2 index writes
						// via `host_rpc: l2` to prevent cross-process SQLITE_BUSY stalls.
						l2IndexWriter: createRemoteL2IndexWriter(rpcClient),
						disableL3TurnIndexing: true,
						onSubagentEventBus: (events) => subagentBridge.attach(events),
					},
				});
				sendToMaster({
					type: "worker:ready",
					workerId,
					pid: process.pid,
					startupMs: Date.now() - startedAt,
				});
			} catch (err) {
				sendToMaster({
					type: "worker:fatal",
					workerId,
					message: err instanceof Error ? err.message : String(err),
					stack: err instanceof Error ? err.stack : undefined,
				});
				process.exit(1);
			}
			return;
		}

		case "turn:run": {
			return runWithLogContext(
				{ ...msg.logContext, sessionId: msg.sessionId, turnId: msg.turnId },
				async () => {
					const turnState = {
						turnId: msg.turnId,
						sessionId: msg.sessionId,
						workspaceSnapshot: msg.workspaceSnapshot ?? null,
						cancelled: false,
					};
					activeTurn = turnState;
					currentLoadedSessionId = msg.sessionId;
					const shouldSampleLiveUsage = createLiveContextUsageSampler();
					try {
						const runner = msg.mode === "compact" ? runManualCompactionInSession : runPromptStreamingInSession;
						const fullText = await runner(
							msg.sessionPath,
							msg.prompt,
							(event) => {
								let liveContextUsage: ReturnType<typeof buildContextUsage> | undefined;
								if (msg.mode === "prompt" && shouldSampleLiveUsage(event.type)) {
									liveContextUsage = liveContextUsageForEvent(msg.sessionId, msg.targetModel, event);
								}
								sendToMaster({
									type: "turn:event",
									turnId: msg.turnId,
									sessionId: msg.sessionId,
									sessionPath: msg.sessionPath,
									event: sanitizeDisplayPiEvent(event),
									...(liveContextUsage ? { contextUsage: liveContextUsage } : {}),
								});
							},
							msg.images,
							{
								token: msg.turnId,
								shouldStart: () => !turnState.cancelled,
								isCancellationRequested: () => turnState.cancelled,
								onFinish: (outcome) => {
									if (outcome.type === "aborted") turnState.cancelled = true;
								},
								onFinalizeFailure: () => {},
							},
							msg.cwd,
							msg.imageFallbackPrompt,
							msg.attachmentContext,
							// Pass targetModel into the runner so alignment happens strictly
							// AFTER switching/reloading `msg.sessionPath`, never on a
							// previously loaded session file.
							msg.targetModel,
						);
						let contextUsage: ReturnType<typeof buildContextUsage> | undefined;
						try {
							const session = getSessionIfInitialized();
							if (session) contextUsage = buildContextUsage(msg.sessionId, session);
						} catch {
							// Context usage snapshot is best-effort telemetry.
						}
						if (turnState.cancelled && msg.mode !== "compact") {
							// Flush any pending user turn directly inside the worker BEFORE
							// emitting `turn:done` so Master's `confirmPersistence` sees it
							// immediately without an unacquired-worker RPC race.
							try { persistPendingUserTurn(msg.sessionId); } catch { /* best effort */ }
						}
						sendToMaster({
							type: "turn:done",
							turnId: msg.turnId,
							sessionId: msg.sessionId,
							sessionPath: msg.sessionPath,
							status: turnState.cancelled ? "aborted" : "completed",
							fullText,
							...(turnState.cancelled ? { reason: "cancelled" } : {}),
							...(contextUsage ? { contextUsage } : {}),
						});
					} catch (err) {
						if (msg.mode !== "compact") {
							try { persistPendingUserTurn(msg.sessionId); } catch { /* best effort */ }
						}
						sendToMaster({
							type: "turn:done",
							turnId: msg.turnId,
							sessionId: msg.sessionId,
							sessionPath: msg.sessionPath,
							status: turnState.cancelled ? "aborted" : "error",
							fullText: "",
							errorMessage: err instanceof Error ? err.message : String(err),
							errorCode: turnState.cancelled ? "ABORTED" : "INTERNAL",
						});
					} finally {
						if (activeTurn === turnState) activeTurn = null;
						rejectAllPendingBridges("turn_finished");
					}
				},
			);
		}

		case "turn:abort": {
			// Mark the active turn cancelled BEFORE aborting PI so clean abort
			// resolution reports `status: "aborted"` instead of `"completed"`.
			// Scope bridge & RPC rejection strictly to the matching turnId so a
			// late abort from a prior turn never kills a newly reused turn's UI prompt.
			let stopSubagentsPromise: Promise<number> | undefined;
			if (activeTurn && activeTurn.turnId === msg.turnId) {
				activeTurn.cancelled = true;
				const reason = msg.reason || "aborted";
				rejectAllPendingBridges(reason);
				rpcClient.failTurn?.(msg.turnId, reason);
				// Start stopping active async subagents on the same tick as session.abort()
				// so headless `agent_end` auto-drain does not wait for them to finish.
				if (subagentBridge.isRpcReady()) {
					stopSubagentsPromise = subagentBridge.stopActiveRuns();
				}
			}
			await abortPromptForTurnToken(msg.turnId);
			if (stopSubagentsPromise) await stopSubagentsPromise;
			return;
		}

		case "turn:steer": {
			try {
				const ok = await steerPromptForTurnToken(msg.turnId, msg.prompt, msg.images, msg.attachmentContext, msg.steerId);
				if (msg.reqId) {
					sendToMaster({ type: "turn:steer_result", reqId: msg.reqId, ok });
				}
			} catch (err) {
				logger.warn({ err, turnId: msg.turnId, workerId }, "worker turn:steer failed");
				if (msg.reqId) {
					sendToMaster({
						type: "turn:steer_result",
						reqId: msg.reqId,
						ok: false,
						error: err instanceof Error ? err.message : String(err),
					});
				}
			}
			return;
		}

		case "turn:cancel_steer": {
			try {
				const ok = await cancelSteerForTurnToken(msg.turnId, msg.steerId);
				sendToMaster({ type: "turn:cancel_steer_result", reqId: msg.reqId, ok });
			} catch (err) {
				logger.warn({ err, turnId: msg.turnId, steerId: msg.steerId, workerId }, "worker turn:cancel_steer failed");
				sendToMaster({
					type: "turn:cancel_steer_result",
					reqId: msg.reqId,
					ok: false,
					error: err instanceof Error ? err.message : String(err),
				});
			}
			return;
		}

		case "bridge:question_response": {
			const resolve = pendingQuestions.get(msg.questionId);
			if (resolve) {
				pendingQuestions.delete(msg.questionId);
				resolve(msg.result);
			}
			return;
		}

		case "bridge:permission_response": {
			const resolve = pendingPermissions.get(msg.requestId);
			if (resolve) {
				pendingPermissions.delete(msg.requestId);
				resolve(msg.verdict);
			}
			return;
		}

		case "host_rpc:result": {
			rpcClient.handleResult(msg);
			return;
		}

		case "config:sync": {
			try {
				applyProviderProxyBypass(msg.config);
				setConfiguredLibreOfficePath(msg.config.plugins?.officeEngine?.path);
				syncConfig(msg.config);
				if (msg.refreshProviders) {
					await refreshConfiguredProviders(msg.config);
				}
				// Never call `session.setModel()` here: idle workers still hold
				// whichever session file they last served (possibly with a stale
				// leaf if another worker ran newer turns). Writing `model_change`
				// on config broadcast forks that historical session tree back to
				// the stale leaf and hides newer messages. The next `turn:run`
				// aligns the model after switching/reloading its target session.
				if (msg.reqId) {
					sendToMaster({ type: "config:sync_result", reqId: msg.reqId, ok: true });
				}
			} catch (err) {
				logger.warn({ err, workerId }, "worker config:sync failed");
				if (msg.reqId) {
					sendToMaster({
						type: "config:sync_result",
						reqId: msg.reqId,
						ok: false,
						error: err instanceof Error ? err.message : String(err),
					});
				}
			}
			return;
		}

		case "session:op": {
			try {
				let data: unknown = null;
				if (msg.op === "branch") {
					const entryId = String(msg.payload?.entryId ?? "");
					data = await branchSessionBeforeUserMessage(msg.sessionPath ?? "", entryId);
				} else if (msg.op === "append_notification") {
					const text = String(msg.payload?.text ?? "");
					const model = typeof msg.payload?.model === "string" ? msg.payload.model : undefined;
					await appendAssistantNotificationInSession(msg.sessionPath ?? "", text, model);
				} else if (msg.op === "persist_pending") {
					const expectedSessionId = typeof msg.payload?.expectedSessionId === "string"
						? msg.payload.expectedSessionId
						: undefined;
					if (msg.sessionPath) {
						await switchSessionFile(msg.sessionPath);
						if (expectedSessionId) currentLoadedSessionId = expectedSessionId;
					}
					data = persistPendingUserTurn(expectedSessionId);
				} else if (msg.op === "persist_cancelled") {
					const expectedSessionId = String(msg.payload?.expectedSessionId ?? "");
					if (msg.sessionPath) {
						await switchSessionFile(msg.sessionPath);
						if (expectedSessionId) currentLoadedSessionId = expectedSessionId;
					}
					const prompt = String(msg.payload?.prompt ?? "");
					const images = msg.payload?.images as ImageContent[] | undefined;
					data = persistCancelledQueuedTurn(prompt, expectedSessionId, images);
				} else if (msg.op === "reload") {
					await reloadResources();
				} else if (msg.op === "context_usage") {
					const sessionId = typeof msg.payload?.sessionId === "string" ? msg.payload.sessionId : "";
					const targetModel = msg.payload?.targetModel as TurnTargetModel | undefined;
					if (msg.sessionPath) {
						await switchSessionFile(msg.sessionPath);
						if (sessionId) currentLoadedSessionId = sessionId;
					}
					// Keep read-only context probes strictly side-effect-free on disk:
					// resolve `targetModel.contextWindow` in memory instead of calling
					// `session.setModel()`, which would append `model_change` to the JSONL.
					const contextWindowOverride = resolveTargetModelContextWindow(targetModel);
					const session = getSessionIfInitialized();
					data = session && sessionId
						? buildContextUsage(sessionId, session, undefined, contextWindowOverride)
						: null;
				}
				sendToMaster({ type: "session:op_result", reqId: msg.reqId, ok: true, data });
			} catch (err) {
				sendToMaster({
					type: "session:op_result",
					reqId: msg.reqId,
					ok: false,
					error: err instanceof Error ? err.message : String(err),
					errorCode: err instanceof SessionEditError ? err.code : undefined,
				});
			}
			return;
		}

		case "subagent:rpc": {
			try {
				if (activeTurn && activeTurn.sessionId !== msg.sessionId) {
					sendToMaster({
						type: "subagent:rpc_result",
						reqId: msg.reqId,
						ok: false,
						error: { code: "worker_busy", message: "Worker is busy serving a different session" },
					});
					return;
				}
				if (!activeTurn && msg.sessionPath && currentLoadedSessionId !== msg.sessionId) {
					await switchSessionFile(msg.sessionPath);
					currentLoadedSessionId = msg.sessionId;
				}
				const result = await subagentBridge.callRpc(msg.method, msg.params);
				if (result.ok) {
					sendToMaster({ type: "subagent:rpc_result", reqId: msg.reqId, ok: true, data: result.data });
				} else {
					sendToMaster({ type: "subagent:rpc_result", reqId: msg.reqId, ok: false, error: result.error });
				}
			} catch (err) {
				sendToMaster({
					type: "subagent:rpc_result",
					reqId: msg.reqId,
					ok: false,
					error: { code: "rpc_exception", message: err instanceof Error ? err.message : String(err) },
				});
			}
			return;
		}

		case "worker:shutdown": {
			if (workerShuttingDown) return;
			workerShuttingDown = true;
			subagentBridge.detach();
			rejectAllPendingBridges(msg.reason || "shutdown");
			rpcClient.failAll("worker_shutdown");
			const session = getSessionIfInitialized();
			if (session && typeof session.dispose === "function") {
				await new Promise<void>((resolve) => {
					const timer = setTimeout(resolve, 600);
					timer.unref?.();
					Promise.resolve(session.dispose())
						.catch(() => {})
						.finally(() => {
							clearTimeout(timer);
							resolve();
						});
				});
			}
			if (workerDataDir) {
				try { closeStateDb(workerDataDir); } catch { /* best effort */ }
			}
			try { closeAllL2Memory(); } catch { /* best effort */ }
			try { closeAllL3Memory(); } catch { /* best effort */ }
			process.exit(0);
		}
	}
}

process.on("message", (raw: unknown) => {
	if (!raw || typeof raw !== "object" || typeof (raw as { type?: unknown }).type !== "string") return;
	void handleMasterMessage(raw as MasterToWorkerMessage).catch((err) => {
		logger.error({ err, workerId }, "unhandled error in worker message handler");
	});
});

// Self-terminate immediately if Master disconnects/crashes to prevent orphaned workers.
process.on("disconnect", () => {
	subagentBridge.detach();
	rejectAllPendingBridges("parent_disconnected");
	rpcClient.failAll("parent_disconnected");
	if (workerDataDir) {
		try { closeStateDb(workerDataDir); } catch { /* best effort */ }
	}
	try { closeAllL2Memory(); } catch { /* best effort */ }
	try { closeAllL3Memory(); } catch { /* best effort */ }
	// When forked into our own detached POSIX process group, reap descendant
	// bash/sandbox/subagent trees before exiting so no grandchildren survive Master's crash.
	if (process.platform !== "win32" && process.env.INNO_WORKER_DETACHED_PGID === "1" && process.pid > 1) {
		try { process.kill(-process.pid, "SIGKILL"); } catch { /* fall through to process.exit */ }
	}
	process.exit(0);
});
