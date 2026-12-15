/**
 * Adapters bridging runtime state stores (`StreamRegistry`, `QuestionBridge`,
 * `PermissionBridge`) to the server's unified `state.db` instance.
 */

import type {
	AuthorizerVerdict,
	PermissionBridgePersistence,
	PermissionDecision,
} from "../agent/permission-bridge.js";
import type {
	QuestionBridgePersistence,
	QuestionBridgeResult,
} from "../agent/question-bridge.js";
import type {
	PendingQuestionSnapshot,
	TurnLedgerAdapter,
	TurnLedgerRecord,
} from "../chat/stream-registry.js";
import { logger } from "../logger.js";
import {
	withoutPendingSessionQuestion,
	type SessionQuestionMetadata,
} from "../shared/session-model.js";
import type { StateDb } from "../storage/state-db.js";

export function createTurnLedgerAdapter(db: StateDb): TurnLedgerAdapter {
	return {
		recordCreated: (state) => {
			db.upsertTurnCreated({
				turnId: state.turnId,
				sessionId: state.sessionId,
				clientRequestId: state.clientRequestId,
				workspaceId: state.workspaceId,
				createdAt: state.createdAt,
				promptPreview: state.inputSnapshot.prompt.trim().slice(0, 200),
			});
		},
		recordRunning: (state) => {
			db.markTurnRunning(state.turnId, state.startedAt ?? new Date().toISOString());
		},
		recordPendingQuestion: (state) => {
			if (state.pendingQuestion) {
				db.updateTurnPendingQuestion(
					state.turnId,
					state.pendingQuestion.questionId,
					JSON.stringify(state.pendingQuestion),
				);
			} else {
				db.updateTurnPendingQuestion(state.turnId, null, null);
			}
		},
		recordFinished: (state) => {
			if (state.status === "queued" || state.status === "running") return;
			db.markTurnFinished({
				turnId: state.turnId,
				status: state.status,
				finishedAt: state.finishedAt ?? new Date().toISOString(),
				terminalReason: state.terminalReason,
				persisted: state.persisted,
				finalMessageCount: state.finalMessageCount,
				finalSessionRevision: state.finalSessionRevision,
			});
		},
		getLatestInterruptedForSession: (sessionId): TurnLedgerRecord | null => {
			const row = db.getLatestInterruptedTurn(sessionId);
			if (!row) return null;
			let pendingQuestion: PendingQuestionSnapshot | undefined;
			if (row.pendingQuestionJson) {
				try {
					pendingQuestion = JSON.parse(row.pendingQuestionJson) as PendingQuestionSnapshot;
				} catch {
					// Ignore malformed snapshot JSON.
				}
			}
			return {
				turnId: row.turnId,
				sessionId: row.sessionId,
				clientRequestId: row.clientRequestId,
				workspaceId: row.workspaceId,
				status: row.status,
				createdAt: row.createdAt,
				...(row.startedAt ? { startedAt: row.startedAt } : {}),
				...(row.finishedAt ? { finishedAt: row.finishedAt } : {}),
				promptPreview: row.promptPreview,
				...(row.pendingQuestionId ? { pendingQuestionId: row.pendingQuestionId } : {}),
				...(pendingQuestion ? { pendingQuestion } : {}),
				...(row.terminalReason ? { terminalReason: row.terminalReason } : {}),
				persisted: row.persisted,
				...(row.finalMessageCount !== undefined ? { finalMessageCount: row.finalMessageCount } : {}),
				...(row.finalSessionRevision ? { finalSessionRevision: row.finalSessionRevision } : {}),
			};
		},
	};
}

export function createQuestionBridgePersistence(opts: {
	getStateDb: () => StateDb | null;
	updateSessionQuestionMetadata: (
		updater: (meta: SessionQuestionMetadata) => SessionQuestionMetadata,
	) => Promise<void>;
}): QuestionBridgePersistence {
	return {
		save: (sessionId, question) => opts.updateSessionQuestionMetadata((meta) => ({
			...meta, [sessionId]: { ...meta[sessionId], pending: question },
		})).catch(() => logger.warn("Failed to persist pending question")),
		remove: (sessionId) => {
			void opts.updateSessionQuestionMetadata((meta) => meta[sessionId]?.pending
				? withoutPendingSessionQuestion(meta, sessionId)
				: meta).catch(() => logger.warn("Failed to clear pending question"));
		},
		getDecision: (sessionId, operationId) => {
			const db = opts.getStateDb();
			if (!db || db.isClosed()) return null;
			const row = db.getOperation("question", sessionId, operationId);
			if (!row || row.status === "pending" || !row.resultJson) return null;
			try {
				return JSON.parse(row.resultJson) as QuestionBridgeResult;
			} catch {
				return null;
			}
		},
		recordDecision: (entry) => {
			const db = opts.getStateDb();
			if (!db || db.isClosed()) return;
			db.completeOperation({
				kind: "question",
				sessionId: entry.sessionId,
				operationId: entry.operationId,
				status: entry.result.cancelled ? "cancelled" : "completed",
				payloadJson: JSON.stringify({
					turnId: entry.turnId,
					questionId: entry.questionId,
					...(entry.toolCallId ? { toolCallId: entry.toolCallId } : {}),
				}),
				resultJson: JSON.stringify(entry.result),
			});
		},
	};
}

export function createPermissionBridgePersistence(
	getStateDb: () => StateDb | null,
): PermissionBridgePersistence {
	return {
		getDecision: (sessionId, operationId) => {
			const db = getStateDb();
			if (!db || db.isClosed()) return null;
			const row = db.getOperation("permission", sessionId, operationId);
			if (!row || row.status === "pending" || !row.resultJson) return null;
			try {
				const parsed = JSON.parse(row.resultJson) as { decision?: PermissionDecision; verdict?: AuthorizerVerdict };
				return parsed.verdict ? { decision: parsed.decision, verdict: parsed.verdict } : null;
			} catch {
				return null;
			}
		},
		recordPending: (entry) => {
			const db = getStateDb();
			if (!db || db.isClosed()) return;
			db.upsertOperationPending({
				kind: "permission",
				sessionId: entry.sessionId,
				operationId: entry.operationId,
				payloadJson: JSON.stringify({
					turnId: entry.turnId,
					requestId: entry.requestId,
					toolName: entry.details.toolName ?? null,
					surface: entry.details.surface ?? null,
				}),
			});
		},
		recordDecision: (entry) => {
			const db = getStateDb();
			if (!db || db.isClosed()) return;
			db.completeOperation({
				kind: "permission",
				sessionId: entry.sessionId,
				operationId: entry.operationId,
				status: entry.verdict.kind === "allow" ? "completed" : "cancelled",
				payloadJson: JSON.stringify({
					turnId: entry.turnId,
					requestId: entry.requestId,
				}),
				resultJson: JSON.stringify({
					...(entry.decision ? { decision: entry.decision } : {}),
					verdict: entry.verdict,
				}),
			});
		},
	};
}
