import { describe, expect, it, vi } from "vitest";
import { PermissionBridge } from "./permission-bridge.js";

describe("PermissionBridge", () => {
	it("denies fail-closed when no turn is bound", async () => {
		const bridge = new PermissionBridge();
		await expect(bridge.authorize({ requestId: "r1", toolName: "bash", command: "rm -rf /tmp/x" }))
			.resolves.toMatchObject({ kind: "deny", reason: expect.stringContaining("no active web session") });
	});

	it("validates scope and accepts only the first response", async () => {
		const bridge = new PermissionBridge();
		const events: Array<Record<string, unknown>> = [];
		bridge.bindTurn({ sessionId: "s1", turnId: "t1", emit: (event) => events.push(event), timeoutMs: 10_000 });
		const verdictPromise = bridge.authorize({ requestId: "r1", toolName: "bash", command: "npm install" });
		expect(events[0]).toMatchObject({ type: "permission_request", requestId: "r1", command: "npm install" });

		expect(bridge.respond({ sessionId: "wrong", turnId: "t1", requestId: "r1", decision: "allow_once" })).toBe("scope_mismatch");
		expect(bridge.respond({ sessionId: "s1", turnId: "t1", requestId: "r1", decision: "allow_once" })).toBe("accepted");
		expect(bridge.respond({ sessionId: "s1", turnId: "t1", requestId: "r1", decision: "deny" })).toBe("already_resolved");
		await expect(verdictPromise).resolves.toEqual({ kind: "allow" });
		expect(events.at(-1)).toMatchObject({ type: "permission_resolved", requestId: "r1", allowed: true });
	});

	it("maps a deny decision to a teaching reason", async () => {
		const bridge = new PermissionBridge();
		bridge.bindTurn({ sessionId: "s1", turnId: "t1", emit: () => {}, timeoutMs: 10_000 });
		const verdictPromise = bridge.authorize({ requestId: "r1", toolName: "bash", command: "npm publish" });
		bridge.respond({ sessionId: "s1", turnId: "t1", requestId: "r1", decision: "deny", reason: "不要发布这个包" });
		await expect(verdictPromise).resolves.toEqual({ kind: "deny", reason: "不要发布这个包" });
	});

	it("times out a pending ask with a deny verdict", async () => {
		vi.useFakeTimers();
		try {
			const bridge = new PermissionBridge();
			bridge.bindTurn({ sessionId: "s1", turnId: "t1", emit: () => {}, timeoutMs: 25 });
			const verdictPromise = bridge.authorize({ requestId: "r1", toolName: "bash", command: "make test" });
			await vi.advanceTimersByTimeAsync(25);
			await expect(verdictPromise).resolves.toMatchObject({ kind: "deny", reason: expect.stringContaining("timed out") });
		} finally {
			vi.useRealTimers();
		}
	});

	it("denies a parked ask when the turn unbinds (abort/switch)", async () => {
		const bridge = new PermissionBridge();
		bridge.bindTurn({ sessionId: "s1", turnId: "t1", emit: () => {}, timeoutMs: 10_000 });
		const verdictPromise = bridge.authorize({ requestId: "r1", toolName: "bash", command: "make test" });
		bridge.unbindTurn({ sessionId: "s1", turnId: "t1", reason: "cancelled" });
		await expect(verdictPromise).resolves.toMatchObject({ kind: "deny", reason: expect.stringContaining("cancelled") });
	});

	it("replays session approvals only within the same session", async () => {
		const bridge = new PermissionBridge();
		const events: Array<Record<string, unknown>> = [];
		bridge.bindTurn({ sessionId: "s1", turnId: "t1", emit: (event) => events.push(event), timeoutMs: 10_000 });

		const first = bridge.authorize({ requestId: "r1", toolName: "bash", command: "npm test" });
		bridge.respond({ sessionId: "s1", turnId: "t1", requestId: "r1", decision: "allow_session" });
		await expect(first).resolves.toEqual({ kind: "allow" });

		// Unbound calls must fail closed even if a prior session approved the command.
		bridge.unbindTurn({ sessionId: "s1", turnId: "t1", reason: "completed" });
		await expect(bridge.authorize({ requestId: "r2", toolName: "bash", command: "npm test" }))
			.resolves.toMatchObject({ kind: "deny", reason: expect.stringContaining("no active web session") });

		// Next turn in the SAME session replays the approval without prompting again.
		bridge.bindTurn({ sessionId: "s1", turnId: "t2", emit: (event) => events.push(event), timeoutMs: 10_000 });
		await expect(bridge.authorize({ requestId: "r3", toolName: "bash", command: "npm test" }))
			.resolves.toEqual({ kind: "allow" });

		// A DIFFERENT session must NOT inherit s1's allow_session cache.
		const eventsS2: Array<Record<string, unknown>> = [];
		bridge.bindTurn({ sessionId: "s2", turnId: "t3", emit: (event) => eventsS2.push(event), timeoutMs: 10_000 });
		const askS2 = bridge.authorize({ requestId: "r4", toolName: "bash", command: "npm test" });
		expect(eventsS2).toHaveLength(1);
		expect(eventsS2[0]).toMatchObject({ type: "permission_request", requestId: "r4" });
		bridge.respond({ sessionId: "s2", turnId: "t3", requestId: "r4", decision: "deny", reason: "nope" });
		await expect(askS2).resolves.toEqual({ kind: "deny", reason: "nope" });

		expect(events.filter((event) => event.type === "permission_request")).toHaveLength(1);
		bridge.clearSessionApprovals("s1");
		expect(bridge.hasSessionApproval({ toolName: "bash", command: "npm test" }, "s1")).toBe(false);
	});

	it("does not carry a pending ask into a different turn", async () => {
		const bridge = new PermissionBridge();
		bridge.bindTurn({ sessionId: "s1", turnId: "t1", emit: () => {}, timeoutMs: 10_000 });
		const first = bridge.authorize({ requestId: "r1", toolName: "bash", command: "make test" });
		bridge.bindTurn({ sessionId: "s2", turnId: "t2", emit: () => {}, timeoutMs: 10_000 });
		await expect(first).resolves.toMatchObject({ kind: "deny", reason: expect.stringContaining("superseded") });
		expect(bridge.respond({ sessionId: "s2", turnId: "t2", requestId: "r1", decision: "allow_once" })).toBe("not_found");
	});

	it("supports concurrent multi-session approval cards with isolated allow_session caches", async () => {
		const bridge = new PermissionBridge({ multiTurn: true });
		const eventsA: Array<Record<string, unknown>> = [];
		const eventsB: Array<Record<string, unknown>> = [];
		bridge.bindTurn({ sessionId: "s1", turnId: "t1", emit: (e) => eventsA.push(e), timeoutMs: 10_000 });
		bridge.bindTurn({ sessionId: "s2", turnId: "t2", emit: (e) => eventsB.push(e), timeoutMs: 10_000 });

		const askA = bridge.authorizeForTurn({ sessionId: "s1", turnId: "t1" }, { requestId: "req-a", toolName: "bash", command: "npm test" });
		const askB = bridge.authorizeForTurn({ sessionId: "s2", turnId: "t2" }, { requestId: "req-b", toolName: "bash", command: "npm run lint" });

		expect(bridge.listPending()).toHaveLength(2);
		expect(bridge.pendingInfo("t1")).toEqual({ sessionId: "s1", turnId: "t1", requestId: "req-a" });
		expect(bridge.pendingInfo("t2")).toEqual({ sessionId: "s2", turnId: "t2", requestId: "req-b" });

		expect(bridge.respond({ sessionId: "s2", turnId: "t2", requestId: "req-a", decision: "allow_once" })).toBe("scope_mismatch");
		expect(bridge.respond({ sessionId: "s1", turnId: "t1", requestId: "req-a", decision: "allow_session" })).toBe("accepted");
		expect(bridge.respond({ sessionId: "s2", turnId: "t2", requestId: "req-b", decision: "deny", reason: "nope" })).toBe("accepted");

		await expect(askA).resolves.toEqual({ kind: "allow" });
		await expect(askB).resolves.toEqual({ kind: "deny", reason: "nope" });
		expect(bridge.hasSessionApproval({ toolName: "bash", command: "npm test" }, "s1")).toBe(true);
		expect(bridge.hasSessionApproval({ toolName: "bash", command: "npm test" }, "s2")).toBe(false);
		expect(bridge.respond({ sessionId: "s1", turnId: "t1", requestId: "req-a", decision: "allow_once" })).toBe("already_resolved");
		expect(eventsA[0]).toMatchObject({ type: "permission_request", requestId: "req-a" });
		expect(eventsB[0]).toMatchObject({ type: "permission_request", requestId: "req-b" });
	});

	it("persists decisions before resolving and replays settled requestId without a second card", async () => {
		const decisions = new Map<string, { decision?: "allow_once" | "allow_session" | "deny"; verdict: { kind: "allow" } | { kind: "deny"; reason?: string } }>();
		const events: Array<Record<string, unknown>> = [];
		let persistedBeforeResolve = false;

		const bridge = new PermissionBridge();
		bridge.setPersistence({
			getDecision: (sessionId, opId) => decisions.get(`${sessionId}:${opId}`) ?? null,
			recordDecision: (entry) => {
				decisions.set(`${entry.sessionId}:${entry.operationId}`, {
					decision: entry.decision,
					verdict: entry.verdict as never,
				});
			},
		});
		bridge.bindTurn({ sessionId: "s1", turnId: "t1", emit: (e) => events.push(e), timeoutMs: 10_000 });

		const first = bridge.authorize({ requestId: "req-42", toolName: "bash", command: "npm publish" }).then((verdict) => {
			persistedBeforeResolve = decisions.has("s1:permission:s1:req-42");
			return verdict;
		});
		expect(bridge.respond({ sessionId: "s1", turnId: "t1", requestId: "req-42", decision: "allow_once" })).toBe("accepted");
		await expect(first).resolves.toEqual({ kind: "allow" });
		expect(persistedBeforeResolve).toBe(true);

		// A fresh bridge backed by the same persistence replays the decision with no second prompt.
		const restarted = new PermissionBridge();
		restarted.setPersistence({
			getDecision: (sessionId, opId) => decisions.get(`${sessionId}:${opId}`) ?? null,
		});
		restarted.bindTurn({ sessionId: "s1", turnId: "t2", emit: (e) => events.push(e), timeoutMs: 10_000 });
		await expect(restarted.authorize({ requestId: "req-42", toolName: "bash", command: "npm publish" }))
			.resolves.toEqual({ kind: "allow" });
		expect(restarted.respond({ sessionId: "s1", turnId: "t2", requestId: "req-42", decision: "deny" }))
			.toBe("already_resolved");
		expect(events.filter((e) => e.type === "permission_request")).toHaveLength(1);
	});
});
