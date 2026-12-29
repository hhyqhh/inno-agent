/**
 * Helper for attaching archive, pending-question, and unfinished-turn flags
 * to `GET /api/sessions` summaries without inflating `routes/sessions.ts`.
 */

import { streamRegistry } from "../../chat/stream-registry.js";
import type { SessionQuestionMetadata, SessionSummary, UnfinishedTurnSummary } from "../../shared/session-model.js";
import { getOpenStateDb, getOrOpenStateDbSync } from "../../storage/state-db.js";

export function readUnfinishedTurnsBySession(dataDir: string): Record<string, UnfinishedTurnSummary> {
	const stateDb = getOpenStateDb(dataDir) ?? getOrOpenStateDbSync(dataDir, { createIfMissing: false });
	return stateDb && !stateDb.isClosed() ? stateDb.getLatestUnfinishedTurnsBySession() : {};
}

export function withSessionListFlags(
	summary: SessionSummary,
	archiveMetadata: Record<string, boolean>,
	questionMetadata: SessionQuestionMetadata,
	unfinishedBySession: Record<string, UnfinishedTurnSummary>,
): SessionSummary & { archived: boolean } {
	const liveStream = streamRegistry.getLatest(summary.id);
	const lastUnfinishedTurn = liveStream
		? (liveStream.status === "error" || (liveStream.status === "aborted" && !liveStream.cancelRequested)
			? { turnId: liveStream.turnId, status: liveStream.status }
			: undefined)
		: unfinishedBySession[summary.id];
	return {
		...summary,
		archived: archiveMetadata[summary.id] === true,
		...(questionMetadata[summary.id]?.pending ? { hasPendingQuestion: true } : {}),
		...(lastUnfinishedTurn ? { lastUnfinishedTurn } : {}),
	};
}
