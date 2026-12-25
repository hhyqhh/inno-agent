import { RESPONSE_ALREADY_SENT } from "@hono/node-server/utils/response";
import { getAgentExecutor } from "../agent/executor.js";
import { permissionBridge } from "../agent/permission-bridge.js";
import {
	abortPromptForTurnToken,
	getActivePromptToken,
	isQueueTaskCancelled,
} from "../agent/pi-runner.js";
import { questionBridge } from "../agent/question-bridge.js";
import { streamRegistry } from "../chat/stream-registry.js";
import { logger } from "../logger.js";
import { honoJson, type HttpContext } from "./hono-helpers.js";

/**
 * The prompt currently holding the shared serial queue, if any. Only prompts
 * hold queue slots for a meaningful duration; switch/create are instant.
 */
export function getQueueBlocker(): { sessionId: string; turnId: string; questionPending: boolean } | null {
	if (getAgentExecutor().mode === "worker-pool") return null;
	const token = getActivePromptToken();
	if (!token) return null;
	const state = streamRegistry.getByTurn(token);
	if (!state || (state.status !== "queued" && state.status !== "running")) return null;
	const pending = questionBridge.pendingInfo();
	const pendingPermission = permissionBridge.pendingInfo();
	return {
		sessionId: state.sessionId,
		turnId: state.turnId,
		// A permission card parks the agent loop exactly like a question card.
		questionPending: pending?.turnId === state.turnId || pendingPermission?.turnId === state.turnId,
	};
}

/**
 * Session-retention policy (issue #124): navigating to a DIFFERENT session
 * implicitly abandons a parked question/permission card so it cannot hold the
 * shared prompt queue for up to the 30-minute timeout.
 */
export function releaseQueueFromQuestionBlockedTurn(targetSessionId: string): void {
	if (getAgentExecutor().mode === "worker-pool") return;
	const blocker = getQueueBlocker();
	if (!blocker || !blocker.questionPending || blocker.sessionId === targetSessionId) return;
	const state = streamRegistry.getByTurn(blocker.turnId);
	if (!state) return;
	logger.info({ blockedSession: blocker.sessionId, turnId: blocker.turnId, targetSessionId }, "auto-aborting question-blocked turn to release the prompt queue");
	streamRegistry.requestCancel(state);
	questionBridge.unbindTurn({ sessionId: state.sessionId, turnId: state.turnId, reason: "switched_away" });
	permissionBridge.unbindTurn({ sessionId: state.sessionId, turnId: state.turnId, reason: "switched_away" });
	if (state.status === "running") void abortPromptForTurnToken(state.turnId);
}

/**
 * Run an enqueue-backed operation with a hard wait bound. If the queue is
 * held by a long turn the caller gets a 409 with blocker details instead of
 * hanging for minutes; a client disconnect cancels the still-queued task.
 */
export async function runQueueOpWithTimeout<T>(
	clientSignal: AbortSignal,
	op: (signal: AbortSignal) => Promise<T>,
	timeoutMs = 8_000,
): Promise<T | null> {
	if (clientSignal.aborted) return null;
	const aborter = new AbortController();
	const timer = setTimeout(() => aborter.abort(), timeoutMs);
	timer.unref();
	try {
		return await op(AbortSignal.any([clientSignal, aborter.signal]));
	} catch (err) {
		if (isQueueTaskCancelled(err)) return null;
		throw err;
	} finally {
		clearTimeout(timer);
	}
}

// Call only after the route has rolled back any provisional session changes.
export function queueBusyResponse(c: HttpContext) {
	if (c.req.raw.signal.aborted) return RESPONSE_ALREADY_SENT;
	return honoJson(c, 409, { error: "session_busy", blocking: getQueueBlocker() ?? undefined });
}
