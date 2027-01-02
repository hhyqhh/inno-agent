import { describe, expect, it, vi } from "vitest";
import { QuestionBridge } from "./question-bridge.js";

describe("QuestionBridge", () => {
	it("validates session, turn and question ids and accepts only the first response", async () => {
		const bridge = new QuestionBridge();
		const events: Array<Record<string, unknown>> = [];
		bridge.bindTurn({ sessionId: "s1", turnId: "t1", emit: (event) => events.push(event), timeoutMs: 10_000 });
		const answerPromise = bridge.ask({ questions: [] }, "tool-1");
		const questionId = events[0].questionId as string;
		expect(events[0]).toMatchObject({ type: "question", toolCallId: "tool-1" });

		expect(bridge.respond({ sessionId: "wrong", turnId: "t1", questionId, result: { answers: [], cancelled: false } })).toBe("scope_mismatch");
		expect(bridge.respond({ sessionId: "s1", turnId: "t1", questionId, result: { answers: [], cancelled: false } })).toBe("accepted");
		expect(bridge.respond({ sessionId: "s1", turnId: "t1", questionId, result: { answers: [], cancelled: false } })).toBe("already_resolved");
		await expect(answerPromise).resolves.toEqual({ answers: [], cancelled: false });
		expect(events.at(-1)).toMatchObject({ type: "question_resolved", questionId });
	});

	it("times out a pending question and releases it", async () => {
		vi.useFakeTimers();
		try {
			const bridge = new QuestionBridge();
			bridge.bindTurn({ sessionId: "s1", turnId: "t1", emit: () => {}, timeoutMs: 25 });
			const answerPromise = bridge.ask({ questions: [] });
			await vi.advanceTimersByTimeAsync(25);
			await expect(answerPromise).resolves.toMatchObject({ cancelled: true, error: "timeout" });
		} finally {
			vi.useRealTimers();
		}
	});

	it("does not carry a pending question into a different turn", async () => {
		const bridge = new QuestionBridge();
		const firstEvents: Array<Record<string, unknown>> = [];
		bridge.bindTurn({ sessionId: "s1", turnId: "t1", emit: (event) => firstEvents.push(event), timeoutMs: 10_000 });
		const firstAnswer = bridge.ask({ questions: [] });
		const oldQuestionId = firstEvents[0].questionId as string;
		bridge.bindTurn({ sessionId: "s2", turnId: "t2", emit: () => {}, timeoutMs: 10_000 });
		await expect(firstAnswer).resolves.toMatchObject({ cancelled: true, error: "superseded" });
		expect(bridge.respond({ sessionId: "s2", turnId: "t2", questionId: oldQuestionId, result: { answers: [], cancelled: false } })).toBe("not_found");
	});

	it("persists a pending question on ask and removes it on any resolution", async () => {
		const bridge = new QuestionBridge();
		const saved = new Map<string, unknown>();
		bridge.setPersistence({
			save: (sessionId, question) => { saved.set(sessionId, question); },
			remove: (sessionId) => saved.delete(sessionId),
		});
		bridge.bindTurn({ sessionId: "s1", turnId: "t1", emit: () => {}, timeoutMs: 10_000 });
		const answerPromise = bridge.ask({ questions: [{ question: "q?" }] });
		expect(saved.has("s1")).toBe(true);
		expect(saved.get("s1")).toMatchObject({ turnId: "t1", params: { questions: [{ question: "q?" }] } });

		bridge.respond({ sessionId: "s1", turnId: "t1", questionId: (saved.get("s1") as { questionId: string }).questionId, result: { answers: [], cancelled: false } });
		await answerPromise;
		expect(saved.has("s1")).toBe(false);
	});

	it("removes the persisted record when the turn is unbound (abort)", async () => {
		const bridge = new QuestionBridge();
		const saved = new Map<string, unknown>();
		bridge.setPersistence({
			save: (sessionId, question) => { saved.set(sessionId, question); },
			remove: (sessionId) => saved.delete(sessionId),
		});
		bridge.bindTurn({ sessionId: "s1", turnId: "t1", emit: () => {}, timeoutMs: 10_000 });
		const answerPromise = bridge.ask({ questions: [] });
		expect(saved.has("s1")).toBe(true);

		bridge.unbindTurn({ sessionId: "s1", turnId: "t1", reason: "cancelled" });
		await expect(answerPromise).resolves.toMatchObject({ cancelled: true, error: "cancelled" });
		expect(saved.has("s1")).toBe(false);
	});

	it("supports concurrent multi-session turns and routes responses independently", async () => {
		const bridge = new QuestionBridge({ multiTurn: true });
		const eventsA: Array<Record<string, unknown>> = [];
		const eventsB: Array<Record<string, unknown>> = [];
		bridge.bindTurn({ sessionId: "s1", turnId: "t1", emit: (e) => eventsA.push(e), timeoutMs: 10_000 });
		bridge.bindTurn({ sessionId: "s2", turnId: "t2", emit: (e) => eventsB.push(e), timeoutMs: 10_000 });

		const askA = bridge.askForTurn({ sessionId: "s1", turnId: "t1" }, { q: "A" }, "tool-a", "q-a");
		const askB = bridge.askForTurn({ sessionId: "s2", turnId: "t2" }, { q: "B" }, "tool-b", "q-b");

		expect(bridge.listPending()).toHaveLength(2);
		expect(bridge.pendingInfo("t1")).toEqual({ sessionId: "s1", turnId: "t1", questionId: "q-a" });
		expect(bridge.pendingInfo("t2")).toEqual({ sessionId: "s2", turnId: "t2", questionId: "q-b" });

		// Cross-session scope mismatch must be rejected without resolving either slot.
		expect(bridge.respond({ sessionId: "s1", turnId: "t1", questionId: "q-b", result: { answers: [], cancelled: false } })).toBe("scope_mismatch");

		// Resolve B first, then A; neither should interfere with the other.
		expect(bridge.respond({ sessionId: "s2", turnId: "t2", questionId: "q-b", result: { answers: [], cancelled: false } })).toBe("accepted");
		await expect(askB).resolves.toEqual({ answers: [], cancelled: false });
		expect(bridge.listPending()).toHaveLength(1);

		bridge.unbindTurn({ sessionId: "s1", turnId: "t1", reason: "aborted" });
		await expect(askA).resolves.toMatchObject({ cancelled: true, error: "aborted" });
		expect(bridge.respond({ sessionId: "s2", turnId: "t2", questionId: "q-b", result: { answers: [], cancelled: false } })).toBe("already_resolved");
		expect(eventsA[0]).toMatchObject({ type: "question", questionId: "q-a" });
		expect(eventsB[0]).toMatchObject({ type: "question", questionId: "q-b" });
	});

	it("persists decisions before resolving and replays settled toolCallId without a second card", async () => {
		const decisions = new Map<string, { answers: Array<{ questionIndex: number; question: string; kind: "option"; answer: string | null }>; cancelled: boolean; error?: string }>();
		const events: Array<Record<string, unknown>> = [];
		let persistedBeforeResolve = false;

		const bridge = new QuestionBridge();
		bridge.setPersistence({
			save: () => {},
			remove: () => {},
			getDecision: (sessionId, opId) => decisions.get(`${sessionId}:${opId}`) ?? null,
			recordDecision: (entry) => {
				decisions.set(`${entry.sessionId}:${entry.operationId}`, entry.result as never);
			},
		});
		bridge.bindTurn({ sessionId: "s1", turnId: "t1", emit: (e) => events.push(e), timeoutMs: 10_000 });

		const first = bridge.ask({ questions: [{ question: "Pick one" }] }, "call-42").then((res) => {
			persistedBeforeResolve = decisions.has("s1:ask_user_question:s1:call-42");
			return res;
		});
		const questionId = events[0].questionId as string;
		const answer = {
			answers: [{ questionIndex: 0, question: "Pick one", kind: "option" as const, answer: "A" }],
			cancelled: false,
		};
		expect(bridge.respond({ sessionId: "s1", turnId: "t1", questionId, result: answer })).toBe("accepted");
		await expect(first).resolves.toEqual(answer);
		expect(persistedBeforeResolve).toBe(true);

		// Re-entering with the same toolCallId replays the persisted answer and emits no second card.
		const replayed = await bridge.ask({ questions: [{ question: "Pick one" }] }, "call-42");
		expect(replayed).toEqual(answer);
		expect(events.filter((e) => e.type === "question")).toHaveLength(1);
	});
});
