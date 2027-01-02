import type { CancelledQuestion, ChatTraceStep } from "../../types/chat.js";
import type { AnsweredQuestionnaireView } from "../../utils/questionnaire.js";

export function shallowEqualRecord(a: object, b: object): boolean {
	if (a === b) return true;
	const left = a as Record<string, unknown>;
	const right = b as Record<string, unknown>;
	const keys = Object.keys(left);
	if (keys.length !== Object.keys(right).length) return false;
	for (const key of keys) {
		if (!Object.is(left[key], right[key])) return false;
	}
	return true;
}

export function sameAnsweredQuestionnaire(
	a: AnsweredQuestionnaireView,
	b: AnsweredQuestionnaireView,
): boolean {
	return (
		a.restored === b.restored
		&& a.createdAt === b.createdAt
		&& a.questionnaire === b.questionnaire
		&& a.tool.toolCallId === b.tool.toolCallId
		&& a.tool.toolName === b.tool.toolName
		&& a.tool.isError === b.tool.isError
	);
}

/**
 * Reuse previous per-turn array references whenever a historical turn's
 * derived items are unchanged so `React.memo(SettledMessageRow)` and
 * `React.memo(MessageBubble)` stay intact when new turns start or finish.
 */
export function stabilizeOwnerArrayMap<T>(
	prev: ReadonlyMap<number, T[]>,
	next: Map<number, T[]>,
	itemEqual: (a: T, b: T) => boolean,
): Map<number, T[]> {
	for (const [owner, items] of next) {
		const prevItems = prev.get(owner);
		if (
			prevItems
			&& prevItems.length === items.length
			&& prevItems.every((entry, idx) => itemEqual(entry, items[idx]!))
		) {
			next.set(owner, prevItems);
		}
	}
	return next;
}

export interface TraceTurnArrayCache {
	cancelled: Map<number, CancelledQuestion[]>;
	questionnaires: Map<number, AnsweredQuestionnaireView[]>;
	prepended: Map<number, ChatTraceStep[]>;
}

export function createTraceTurnArrayCache(): TraceTurnArrayCache {
	return { cancelled: new Map(), questionnaires: new Map(), prepended: new Map() };
}

export function stabilizeTraceTurnArrays(
	prev: TraceTurnArrayCache,
	next: TraceTurnArrayCache,
): TraceTurnArrayCache {
	stabilizeOwnerArrayMap(prev.cancelled, next.cancelled, shallowEqualRecord);
	stabilizeOwnerArrayMap(prev.questionnaires, next.questionnaires, sameAnsweredQuestionnaire);
	stabilizeOwnerArrayMap(prev.prepended, next.prepended, shallowEqualRecord);
	return next;
}
