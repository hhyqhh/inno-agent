/**
 * Bridges pi-permission-system `ask` verdicts to the web UI.
 *
 * Mirrors question-bridge.ts: the plugin's `inno-web` authorizer link calls
 * `authorize(details)`, which parks a promise while an approval card is
 * streamed to the bound chat turn; the web UI answers via
 * `POST /api/chat/permission-response`, which lands in `respond()`.
 *
 * Fail-closed by design (the user-approved policy): no bound turn, timeout,
 * abort, or turn end all resolve to `deny` with a teaching reason the agent
 * can read and self-correct from.
 *
 * `allow_session` answers are cached in-process by (surface, value) so a
 * repeat ask for the same command/path is approved without a second card.
 * The cache is deliberately session-of-the-process scoped (not persisted) —
 * a restart re-prompts, which matches the plugin's own session-approval
 * semantics.
 */

import { randomUUID } from "node:crypto";
import { incCounter } from "../telemetry/local-telemetry.js";

export type PermissionDecision = "allow_once" | "allow_session" | "deny";

/** The fields of the plugin's PromptPermissionDetails the bridge consumes.
 *  Structurally typed so the bridge does not import the plugin (which loads
 *  through jiti). */
export interface PermissionAskDetails {
	requestId?: string;
	source?: string;
	toolName?: string;
	skillName?: string;
	path?: string;
	command?: string;
	target?: string;
	surface?: string | null;
	value?: string | null;
	agentName?: string | null;
	toolInputPreview?: string;
	forwarding?: { requesterAgentName?: string | null } | null;
}

export type AuthorizerVerdict =
	| { kind: "allow" }
	| { kind: "deny"; reason?: string }
	| { kind: "defer" };

export interface PermissionTurnBinding {
	sessionId: string;
	turnId: string;
	emit: (event: Record<string, unknown> & { type: string }) => void;
	timeoutMs: number;
}

export interface PermissionBridgeOptions {
	/** When true, multiple sessions can bind turns and park approval cards concurrently. */
	multiTurn?: boolean;
}

interface PendingAsk {
	requestId: string;
	operationId: string;
	sessionId: string;
	turnId: string;
	sessionKey: string | null;
	resolve: (verdict: AuthorizerVerdict) => void;
	timer: ReturnType<typeof setTimeout>;
}

/** Optional durable persistence hook (backed by `state.db`'s `operation_ledger`). */
export interface PermissionBridgePersistence {
	getDecision?: (
		sessionId: string,
		operationId: string,
	) => { decision?: PermissionDecision; verdict: AuthorizerVerdict } | null;
	recordPending?: (input: {
		sessionId: string;
		turnId: string;
		requestId: string;
		operationId: string;
		details: PermissionAskDetails;
	}) => void;
	recordDecision?: (input: {
		sessionId: string;
		turnId: string;
		requestId: string;
		operationId: string;
		decision?: PermissionDecision;
		verdict: AuthorizerVerdict;
	}) => void;
}

export type PermissionResponseStatus = "accepted" | "not_found" | "scope_mismatch" | "already_resolved";

const MAX_RESOLVED_HISTORY = 128;
const MAX_SESSION_APPROVALS = 512;

const NO_UI_REASON =
	"Permission prompt unavailable (no active web session). The operation was denied; " +
	"explain to the user what you wanted to do and let them retry or adjust permissions.";

export class PermissionBridge {
	private readonly multiTurn: boolean;
	private bindings = new Map<string, PermissionTurnBinding>();
	private defaultTurnId: string | null = null;
	private pendings = new Map<string, PendingAsk>();
	private resolved = new Map<string, Pick<PendingAsk, "requestId" | "sessionId" | "turnId">>();
	/** (sessionId, surface, value) tuples the user approved via `allow_session`.
	 *  Scoped strictly per sessionId so approving a command/path in one session
	 *  never leaks across concurrent sessions, workspaces, channels, or jobs. */
	private sessionApprovals = new Set<string>();
	private persistence: PermissionBridgePersistence | null = null;

	constructor(options: PermissionBridgeOptions = {}) {
		this.multiTurn = options.multiTurn === true;
	}

	setPersistence(p: PermissionBridgePersistence | null): void {
		this.persistence = p;
	}

	bindTurn(binding: PermissionTurnBinding, options?: { concurrent?: boolean }): void {
		const allowConcurrent = options?.concurrent ?? this.multiTurn;
		if (!allowConcurrent && this.defaultTurnId && this.defaultTurnId !== binding.turnId) {
			const prev = this.bindings.get(this.defaultTurnId);
			if (prev && (prev.sessionId !== binding.sessionId || prev.turnId !== binding.turnId)) {
				this.unbindTurn({ sessionId: prev.sessionId, turnId: prev.turnId, reason: "superseded" });
			}
		} else {
			// A newer turn for the same session still supersedes the previous one.
			for (const prev of [...this.bindings.values()]) {
				if (prev.sessionId === binding.sessionId && prev.turnId !== binding.turnId) {
					this.unbindTurn({ sessionId: prev.sessionId, turnId: prev.turnId, reason: "superseded" });
				}
			}
		}
		this.bindings.set(binding.turnId, binding);
		this.defaultTurnId = binding.turnId;
	}

	hasSessionApproval(details: PermissionAskDetails, sessionId?: string): boolean {
		const effectiveSessionId = sessionId ?? (this.defaultTurnId ? this.bindings.get(this.defaultTurnId)?.sessionId : undefined);
		if (!effectiveSessionId) return false;
		const sessionKey = sessionApprovalKey(effectiveSessionId, details);
		return Boolean(sessionKey && this.sessionApprovals.has(sessionKey));
	}

	/** Remove all cached `allow_session` approvals for a closed/deleted session. */
	clearSessionApprovals(sessionId: string): void {
		if (!sessionId) return;
		const prefix = `${sessionId}\0`;
		for (const key of this.sessionApprovals) {
			if (key.startsWith(prefix)) this.sessionApprovals.delete(key);
		}
	}

	/** Called by the plugin's authorizer link. Never throws — every failure
	 *  mode resolves to a deny verdict so the agent loop always continues. */
	authorize(details: PermissionAskDetails): Promise<AuthorizerVerdict> {
		const binding = this.defaultTurnId ? this.bindings.get(this.defaultTurnId) ?? null : null;
		if (!binding) return Promise.resolve({ kind: "deny", reason: NO_UI_REASON });
		const sessionKey = sessionApprovalKey(binding.sessionId, details);
		if (sessionKey && this.sessionApprovals.has(sessionKey)) {
			return Promise.resolve({ kind: "allow" });
		}
		return this.authorizeWithBinding(binding, details, sessionKey);
	}

	/** Authorize a request explicitly scoped to a bound (sessionId, turnId) slot. */
	authorizeForTurn(
		scope: { sessionId: string; turnId: string },
		details: PermissionAskDetails,
	): Promise<AuthorizerVerdict> {
		const binding = this.bindings.get(scope.turnId);
		if (!binding || binding.sessionId !== scope.sessionId) {
			return Promise.resolve({ kind: "deny", reason: NO_UI_REASON });
		}
		const sessionKey = sessionApprovalKey(scope.sessionId, details);
		if (sessionKey && this.sessionApprovals.has(sessionKey)) {
			return Promise.resolve({ kind: "allow" });
		}
		return this.authorizeWithBinding(binding, details, sessionKey);
	}

	private authorizeWithBinding(
		binding: PermissionTurnBinding,
		details: PermissionAskDetails,
		sessionKey: string | null,
	): Promise<AuthorizerVerdict> {
		const hasExplicitId = typeof details.requestId === "string" && details.requestId.trim().length > 0;
		const requestId = hasExplicitId ? details.requestId!.trim() : randomUUID();
		const operationId = `permission:${binding.sessionId}:${requestId}`;

		// Replay-safe check: when a specific requestId already has a committed
		// decision in state.db, return it immediately without showing a second card.
		if (hasExplicitId) {
			try {
				const prior = this.persistence?.getDecision?.(binding.sessionId, operationId);
				if (prior) {
					incCounter("inno_permissions_replayed_total");
					return Promise.resolve(prior.verdict);
				}
			} catch {
				// Best-effort lookup; fall through to interactive prompt.
			}
		}

		// Replace any earlier parked ask for the same turn without disturbing other turns.
		for (const existing of [...this.pendings.values()]) {
			if (existing.turnId === binding.turnId) {
				this.resolvePending(existing.requestId, { kind: "deny", reason: "Superseded by a newer permission request." }, false);
			}
		}

		incCounter("inno_permissions_asked_total");
		try {
			this.persistence?.recordPending?.({
				sessionId: binding.sessionId,
				turnId: binding.turnId,
				requestId,
				operationId,
				details,
			});
		} catch {
			// Best effort.
		}

		return new Promise<AuthorizerVerdict>((resolve) => {
			const timer = setTimeout(() => {
				if (!this.pendings.has(requestId)) return;
				this.resolvePending(requestId, {
					kind: "deny",
					reason: "Permission prompt timed out waiting for the user. The operation was denied; do not retry it without asking the user first.",
				}, true);
			}, binding.timeoutMs);
			this.pendings.set(requestId, {
				requestId,
				operationId,
				sessionId: binding.sessionId,
				turnId: binding.turnId,
				sessionKey,
				resolve,
				timer,
			});
			binding.emit({
				type: "permission_request",
				requestId,
				source: details.source ?? "tool_call",
				surface: details.surface ?? details.toolName ?? null,
				value: details.value ?? details.command ?? details.path ?? details.target ?? details.skillName ?? null,
				toolName: details.toolName ?? null,
				command: details.command ?? null,
				path: details.path ?? null,
				agentName: details.agentName ?? null,
				forwardedFrom: details.forwarding?.requesterAgentName ?? null,
				preview: details.toolInputPreview ?? null,
			});
		});
	}

	/** Info about a parked ask (for the given turnId, or any active turn when omitted). */
	pendingInfo(turnId?: string): { sessionId: string; turnId: string; requestId: string } | null {
		if (turnId) {
			for (const pending of this.pendings.values()) {
				if (pending.turnId === turnId) {
					return { sessionId: pending.sessionId, turnId: pending.turnId, requestId: pending.requestId };
				}
			}
			return null;
		}
		const first = this.pendings.values().next().value as PendingAsk | undefined;
		return first
			? { sessionId: first.sessionId, turnId: first.turnId, requestId: first.requestId }
			: null;
	}

	/** List all currently parked approval requests across concurrent turns. */
	listPending(): Array<{ sessionId: string; turnId: string; requestId: string }> {
		return [...this.pendings.values()].map((p) => ({
			sessionId: p.sessionId,
			turnId: p.turnId,
			requestId: p.requestId,
		}));
	}

	respond(input: {
		sessionId: string;
		turnId: string;
		requestId: string;
		decision: PermissionDecision;
		reason?: string;
	}): PermissionResponseStatus {
		const pending = this.pendings.get(input.requestId);
		if (!pending) {
			const prior = this.resolved.get(input.requestId);
			if (prior && prior.sessionId === input.sessionId && prior.turnId === input.turnId) {
				return "already_resolved";
			}
			try {
				if (this.persistence?.getDecision?.(input.sessionId, `permission:${input.sessionId}:${input.requestId}`)) {
					return "already_resolved";
				}
			} catch {
				// Best effort.
			}
			return "not_found";
		}
		if (pending.sessionId !== input.sessionId || pending.turnId !== input.turnId) return "scope_mismatch";
		if (input.decision === "allow_session" && pending.sessionKey) {
			this.sessionApprovals.delete(pending.sessionKey);
			this.sessionApprovals.add(pending.sessionKey);
			if (this.sessionApprovals.size > MAX_SESSION_APPROVALS) {
				const oldest = this.sessionApprovals.values().next().value as string | undefined;
				if (oldest !== undefined) this.sessionApprovals.delete(oldest);
			}
		}
		const verdict: AuthorizerVerdict = input.decision === "deny"
			? { kind: "deny", reason: input.reason?.trim() || "Denied by the user. Do not retry this operation." }
			: { kind: "allow" };
		this.resolvePending(input.requestId, verdict, true, input.decision);
		return "accepted";
	}

	unbindTurn(input: { sessionId: string; turnId: string; reason: string }): void {
		const binding = this.bindings.get(input.turnId);
		if (!binding || binding.sessionId !== input.sessionId) return;
		for (const pending of [...this.pendings.values()]) {
			if (pending.sessionId === input.sessionId && pending.turnId === input.turnId) {
				this.resolvePending(pending.requestId, {
					kind: "deny",
					reason: `Permission prompt closed (${input.reason}). The operation was denied.`,
				}, true);
			}
		}
		this.bindings.delete(input.turnId);
		if (this.defaultTurnId === input.turnId) {
			const next = this.bindings.keys().next().value as string | undefined;
			this.defaultTurnId = next ?? null;
		}
	}

	private resolvePending(
		requestId: string,
		verdict: AuthorizerVerdict,
		emitResolved: boolean,
		decision?: PermissionDecision,
	): void {
		const pending = this.pendings.get(requestId);
		if (!pending) return;
		clearTimeout(pending.timer);
		this.pendings.delete(requestId);
		this.recordResolved({ requestId: pending.requestId, sessionId: pending.sessionId, turnId: pending.turnId });
		incCounter(verdict.kind === "allow" ? "inno_permissions_allowed_total" : "inno_permissions_denied_total");
		// Commit the durable decision BEFORE releasing the waiter or emitting
		// permission_resolved so an immediate crash never loses an approval/denial.
		try {
			this.persistence?.recordDecision?.({
				sessionId: pending.sessionId,
				turnId: pending.turnId,
				requestId: pending.requestId,
				operationId: pending.operationId,
				...(decision ? { decision } : {}),
				verdict,
			});
		} catch {
			// Best effort.
		}
		const binding = this.bindings.get(pending.turnId);
		if (emitResolved && binding && binding.sessionId === pending.sessionId) {
			binding.emit({
				type: "permission_resolved",
				requestId: pending.requestId,
				decision: decision ?? "deny",
				allowed: verdict.kind === "allow",
			});
		}
		pending.resolve(verdict);
	}

	private recordResolved(entry: Pick<PendingAsk, "requestId" | "sessionId" | "turnId">): void {
		this.resolved.set(entry.requestId, entry);
		if (this.resolved.size > MAX_RESOLVED_HISTORY) {
			const oldest = this.resolved.keys().next().value as string | undefined;
			if (oldest) this.resolved.delete(oldest);
		}
	}
}

/** Stable cache key for session approvals: sessionId + display surface + its
 *  normalized value (command for bash, path for file tools, …), separated by NUL
 *  to prevent boundary collisions. Returns null when the ask carries no usable
 *  session/surface/value — such asks never cache. */
function sessionApprovalKey(sessionId: string, details: PermissionAskDetails): string | null {
	const surface = details.surface ?? details.toolName ?? null;
	const value = details.value ?? details.command ?? details.path ?? details.target ?? details.skillName ?? null;
	if (!sessionId || !surface || !value) return null;
	return `${sessionId}\0${surface}\0${value}`;
}

export const permissionBridge = new PermissionBridge();
