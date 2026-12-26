import { randomUUID } from "node:crypto";
import type { PersistedQuestion } from "../shared/session-model.js";
import { incCounter } from "../telemetry/local-telemetry.js";

export type { PersistedQuestion };

export interface QuestionBridgeAnswer {
	questionIndex: number;
	question: string;
	kind: "option" | "custom" | "chat" | "multi";
	answer: string | null;
	selected?: string[];
	notes?: string;
	preview?: string;
}

export interface QuestionBridgeResult {
	answers: QuestionBridgeAnswer[];
	cancelled: boolean;
	error?: string;
}

export interface QuestionTurnBinding {
	sessionId: string;
	turnId: string;
	emit: (event: Record<string, unknown> & { type: string }) => void;
	timeoutMs: number;
}

export interface QuestionBridgeOptions {
	/** When true, multiple sessions can bind turns and park questions concurrently. */
	multiTurn?: boolean;
}

interface PendingQuestion {
	questionId: string;
	operationId: string;
	toolCallId?: string;
	sessionId: string;
	turnId: string;
	params: unknown;
	resolve: (result: QuestionBridgeResult) => void;
	timer: ReturnType<typeof setTimeout>;
}

/** Callbacks injected by the server to persist/restore pending questions and
 *  durable per-tool-call decisions across process restarts. */
export interface QuestionBridgePersistence {
	save: (sessionId: string, question: PersistedQuestion) => void | Promise<void>;
	remove: (sessionId: string) => void;
	/** Replay lookup for an already-settled `(sessionId, operationId)` decision. */
	getDecision?: (sessionId: string, operationId: string) => QuestionBridgeResult | null;
	/** Persist a terminal decision BEFORE releasing the waiter or emitting `question_resolved`. */
	recordDecision?: (input: {
		sessionId: string;
		turnId: string;
		questionId: string;
		operationId: string;
		toolCallId?: string;
		params: unknown;
		result: QuestionBridgeResult;
	}) => void;
}

export type QuestionResponseStatus = "accepted" | "not_found" | "scope_mismatch" | "already_resolved";

const MAX_RESOLVED_HISTORY = 128;

export class QuestionBridge {
	private readonly multiTurn: boolean;
	private bindings = new Map<string, QuestionTurnBinding>();
	private defaultTurnId: string | null = null;
	private pendings = new Map<string, PendingQuestion>();
	private resolved = new Map<string, Pick<PendingQuestion, "questionId" | "sessionId" | "turnId">>();
	private persistence: QuestionBridgePersistence | null = null;

	constructor(options: QuestionBridgeOptions = {}) {
		this.multiTurn = options.multiTurn === true;
	}

	setPersistence(p: QuestionBridgePersistence | null): void {
		this.persistence = p;
	}

	bindTurn(binding: QuestionTurnBinding, options?: { concurrent?: boolean }): void {
		const allowConcurrent = options?.concurrent ?? this.multiTurn;
		if (!allowConcurrent && this.defaultTurnId && this.defaultTurnId !== binding.turnId) {
			const prev = this.bindings.get(this.defaultTurnId);
			if (prev && (prev.sessionId !== binding.sessionId || prev.turnId !== binding.turnId)) {
				this.unbindTurn({ sessionId: prev.sessionId, turnId: prev.turnId, reason: "superseded" });
			}
		} else {
			// Even in concurrent mode, a newer turn for the same session supersedes the previous one.
			for (const prev of [...this.bindings.values()]) {
				if (prev.sessionId === binding.sessionId && prev.turnId !== binding.turnId) {
					this.unbindTurn({ sessionId: prev.sessionId, turnId: prev.turnId, reason: "superseded" });
				}
			}
		}
		this.bindings.set(binding.turnId, binding);
		this.defaultTurnId = binding.turnId;
	}

	ask(params: unknown, toolCallId?: string): Promise<QuestionBridgeResult> {
		const binding = this.defaultTurnId ? this.bindings.get(this.defaultTurnId) ?? null : null;
		if (!binding) return Promise.resolve({ answers: [], cancelled: true, error: "no_ui" });
		return this.askWithBinding(binding, params, toolCallId);
	}

	/** Park a question explicitly scoped to a bound (sessionId, turnId) slot. */
	askForTurn(
		scope: { sessionId: string; turnId: string },
		params: unknown,
		toolCallId?: string,
		explicitQuestionId?: string,
	): Promise<QuestionBridgeResult> {
		const binding = this.bindings.get(scope.turnId);
		if (!binding || binding.sessionId !== scope.sessionId) {
			return Promise.resolve({ answers: [], cancelled: true, error: "no_ui" });
		}
		return this.askWithBinding(binding, params, toolCallId, explicitQuestionId);
	}

	private askWithBinding(
		binding: QuestionTurnBinding,
		params: unknown,
		toolCallId?: string,
		explicitQuestionId?: string,
	): Promise<QuestionBridgeResult> {
		const questionId = explicitQuestionId && explicitQuestionId.trim() ? explicitQuestionId : randomUUID();
		const stableKey = toolCallId && toolCallId.trim() ? toolCallId.trim() : questionId;
		const operationId = `ask_user_question:${binding.sessionId}:${stableKey}`;

		// Replay-safe check: when the same toolCallId already has a persisted
		// terminal decision in state.db, return it without showing a second card.
		if (toolCallId && toolCallId.trim()) {
			try {
				const prior = this.persistence?.getDecision?.(binding.sessionId, operationId);
				if (prior) {
					incCounter("inno_questions_replayed_total");
					return Promise.resolve(prior);
				}
			} catch {
				// Best-effort lookup; fall through to interactive prompt.
			}
		}

		// Replace any earlier parked question for the same turn without disturbing other turns.
		for (const existing of [...this.pendings.values()]) {
			if (existing.turnId === binding.turnId) {
				this.resolvePending(existing.questionId, { answers: [], cancelled: true, error: "superseded" }, false);
			}
		}

		incCounter("inno_questions_asked_total");
		const saved = this.persistence?.save(binding.sessionId, {
			questionId,
			sessionId: binding.sessionId,
			turnId: binding.turnId,
			params,
			createdAt: new Date().toISOString(),
		});
		return new Promise<QuestionBridgeResult>((resolve) => {
			const timer = setTimeout(() => {
				if (!this.pendings.has(questionId)) return;
				incCounter("inno_questions_timeout_total");
				this.resolvePending(questionId, { answers: [], cancelled: true, error: "timeout" }, true);
			}, binding.timeoutMs);
			this.pendings.set(questionId, {
				questionId,
				operationId,
				...(toolCallId ? { toolCallId } : {}),
				sessionId: binding.sessionId,
				turnId: binding.turnId,
				params,
				resolve,
				timer,
			});
			const publish = () => {
				if (!this.pendings.has(questionId)) return;
				binding.emit({
					type: "question",
					questionId,
					params,
					...(toolCallId ? { toolCallId } : {}),
				});
			};
			if (saved) void saved.then(publish, publish);
			else publish();
		});
	}

	/** Info about a parked question (for the given turnId, or any active turn when omitted). */
	pendingInfo(turnId?: string): { sessionId: string; turnId: string; questionId: string } | null {
		if (turnId) {
			for (const pending of this.pendings.values()) {
				if (pending.turnId === turnId) {
					return { sessionId: pending.sessionId, turnId: pending.turnId, questionId: pending.questionId };
				}
			}
			return null;
		}
		const first = this.pendings.values().next().value as PendingQuestion | undefined;
		return first
			? { sessionId: first.sessionId, turnId: first.turnId, questionId: first.questionId }
			: null;
	}

	/** List all currently parked questions across concurrent turns. */
	listPending(): Array<{ sessionId: string; turnId: string; questionId: string }> {
		return [...this.pendings.values()].map((p) => ({
			sessionId: p.sessionId,
			turnId: p.turnId,
			questionId: p.questionId,
		}));
	}

	respond(input: { sessionId: string; turnId: string; questionId: string; result: QuestionBridgeResult }): QuestionResponseStatus {
		const pending = this.pendings.get(input.questionId);
		if (!pending) {
			const prior = this.resolved.get(input.questionId);
			if (prior && prior.sessionId === input.sessionId && prior.turnId === input.turnId) {
				return "already_resolved";
			}
			try {
				if (this.persistence?.getDecision?.(input.sessionId, `ask_user_question:${input.sessionId}:${input.questionId}`)) {
					return "already_resolved";
				}
			} catch {
				// Best effort.
			}
			return "not_found";
		}
		if (pending.sessionId !== input.sessionId || pending.turnId !== input.turnId) return "scope_mismatch";
		this.resolvePending(input.questionId, input.result, true);
		return "accepted";
	}

	unbindTurn(input: { sessionId: string; turnId: string; reason: string }): void {
		const binding = this.bindings.get(input.turnId);
		if (!binding || binding.sessionId !== input.sessionId) return;
		for (const pending of [...this.pendings.values()]) {
			if (pending.sessionId === input.sessionId && pending.turnId === input.turnId) {
				this.resolvePending(pending.questionId, { answers: [], cancelled: true, error: input.reason }, true);
			}
		}
		this.bindings.delete(input.turnId);
		if (this.defaultTurnId === input.turnId) {
			const next = this.bindings.keys().next().value as string | undefined;
			this.defaultTurnId = next ?? null;
		}
	}

	private resolvePending(questionId: string, result: QuestionBridgeResult, emitResolved: boolean): void {
		const pending = this.pendings.get(questionId);
		if (!pending) return;
		clearTimeout(pending.timer);
		this.pendings.delete(questionId);
		this.recordResolved({ questionId: pending.questionId, sessionId: pending.sessionId, turnId: pending.turnId });
		incCounter("inno_questions_resolved_total");
		// Commit the durable decision BEFORE releasing the waiter or emitting
		// question_resolved so an immediate crash never drops an accepted answer.
		try {
			this.persistence?.recordDecision?.({
				sessionId: pending.sessionId,
				turnId: pending.turnId,
				questionId: pending.questionId,
				operationId: pending.operationId,
				...(pending.toolCallId ? { toolCallId: pending.toolCallId } : {}),
				params: pending.params,
				result,
			});
		} catch {
			// Persistence failures must not wedge the in-flight turn.
		}
		// Any resolution (answer, timeout, abort, turn end) ends the card's
		// lifecycle — drop the restart-safe pending record with it.
		this.persistence?.remove(pending.sessionId);
		const binding = this.bindings.get(pending.turnId);
		if (emitResolved && binding && binding.sessionId === pending.sessionId) {
			binding.emit({ type: "question_resolved", questionId: pending.questionId, cancelled: result.cancelled, error: result.error });
		}
		pending.resolve(result);
	}

	private recordResolved(entry: Pick<PendingQuestion, "questionId" | "sessionId" | "turnId">): void {
		this.resolved.set(entry.questionId, entry);
		if (this.resolved.size > MAX_RESOLVED_HISTORY) {
			const oldest = this.resolved.keys().next().value as string | undefined;
			if (oldest) this.resolved.delete(oldest);
		}
	}
}

export const questionBridge = new QuestionBridge();
