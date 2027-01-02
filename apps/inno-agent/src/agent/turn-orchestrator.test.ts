import { describe, expect, it, vi } from "vitest";
import type { AgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { StreamRegistry } from "../chat/stream-registry.js";
import type { AgentExecutor } from "./executor.js";
import { PermissionBridge } from "./permission-bridge.js";
import type { PromptRunLifecycle, PromptRunOutcome } from "./prompt-queue.js";
import { QuestionBridge } from "./question-bridge.js";
import { TurnConflictError, TurnOrchestrator } from "./turn-orchestrator.js";

function createFakeExecutor(overrides: Partial<AgentExecutor> = {}): AgentExecutor {
	return {
		mode: "worker-pool",
		runPromptInSession: vi.fn(async () => "non-stream-ok"),
		runPromptStreamingInSession: vi.fn(async (_sessionPath, _prompt, onEvent, _images, lifecycle) => {
			if (lifecycle?.shouldStart && !(await lifecycle.shouldStart())) {
				const outcome: PromptRunOutcome = { type: "aborted", reason: "cancelled_before_start", fullText: "" };
				await lifecycle.onFinish?.(outcome);
				return "";
			}
			await lifecycle?.onStart?.();
			onEvent({
				type: "message_update",
				message: {} as never,
				assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "hello", partial: {} as never },
			} as AgentSessionEvent);
			const outcome: PromptRunOutcome = lifecycle?.isCancellationRequested?.()
				? { type: "aborted", reason: "cancelled", fullText: "hello" }
				: { type: "completed", fullText: "hello" };
			await lifecycle?.onFinish?.(outcome);
			return outcome.fullText ?? "";
		}),
		runManualCompactionInSession: vi.fn(async () => ""),
		abortPromptForTurnToken: vi.fn(async () => true),
		steerPromptForTurnToken: vi.fn(async () => true),
		cancelSteerForTurnToken: vi.fn(async () => true),
		branchSessionBeforeUserMessage: vi.fn(async () => ({ replacedEntryId: "a", branchMarkerId: "b" })),
		appendAssistantNotificationInSession: vi.fn(async () => {}),
		persistPendingUserTurn: vi.fn(() => true),
		persistCancelledQueuedTurn: vi.fn(() => true),
		syncConfig: vi.fn(),
		refreshConfiguredProviders: vi.fn(async () => {}),
		reloadResources: vi.fn(async () => {}),
		quiesceSession: vi.fn(async () => {}),
		resumeSession: vi.fn(),
		isSessionQuiesced: vi.fn(() => false),
		shutdown: vi.fn(async () => {}),
		...overrides,
	};
}

describe("TurnOrchestrator", () => {
	it("drives tracked web turns through queued -> running -> done and binds/unbinds interactive bridges", async () => {
		const registry = new StreamRegistry();
		const qBridge = new QuestionBridge();
		const pBridge = new PermissionBridge();
		let questionResultWhileRunning: unknown = null;

		const executor = createFakeExecutor({
			runPromptStreamingInSession: vi.fn(async (_path, _prompt, onEvent, _images, lifecycle) => {
				await lifecycle?.onStart?.();
				// Verify the interactive question bridge is bound while running.
				const askPromise = qBridge.ask({ questions: [{ question: "Pick one" }] });
				const active = registry.getLatest("web-1.jsonl");
				const qEvent = active?.history.find((e) => e.event.type === "question");
				expect(qEvent).toBeDefined();
				qBridge.respond({
					sessionId: "web-1.jsonl",
					turnId: active!.turnId,
					questionId: String(qEvent!.event.questionId),
					result: { answers: [], cancelled: false },
				});
				questionResultWhileRunning = await askPromise;
				onEvent({
					type: "message_update",
					message: {} as never,
					assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "world", partial: {} as never },
				} as AgentSessionEvent);
				await lifecycle?.onFinish?.({ type: "completed", fullText: "world" });
				return "world";
			}),
		});

		const orchestrator = new TurnOrchestrator({
			getExecutor: () => executor,
			streamRegistry: registry,
			questionBridge: qBridge,
			permissionBridge: pBridge,
		});

		const state = orchestrator.prepareTurn({
			sessionId: "web-1.jsonl",
			clientRequestId: "req-1",
			workspaceId: "ws-1",
			workspaceRoot: "/tmp/ws-1",
			inputSnapshot: { prompt: "hi", submittedAt: new Date().toISOString(), images: [] },
			baselineMessageCount: 0,
			baselineSessionRevision: "rev-0",
		});

		const output = await orchestrator.executeTrackedTurn(state, {
			source: "web",
			sessionPath: "/tmp/sessions/web-1.jsonl",
			prompt: "hi",
			interactiveUi: true,
		});

		expect(output).toBe("world");
		expect(questionResultWhileRunning).toEqual({ answers: [], cancelled: false });
		expect(state.status).toBe("completed");
		expect(state.history.map((e) => e.event.type)).toEqual([
			"stream_state",
			"stream_state",
			"question",
			"question_resolved",
			"text_delta",
			"done",
		]);
		// Bridges must be unbound after completion so a late ask fails closed immediately.
		expect(await qBridge.ask({ questions: [] })).toMatchObject({ cancelled: true, error: "no_ui" });
	});

	it("rejects conflicting prepareTurn calls on the same session with TurnConflictError", () => {
		const registry = new StreamRegistry();
		const orchestrator = new TurnOrchestrator({
			getExecutor: () => createFakeExecutor(),
			streamRegistry: registry,
			questionBridge: new QuestionBridge(),
			permissionBridge: new PermissionBridge(),
		});

		orchestrator.prepareTurn({
			sessionId: "dup.jsonl",
			clientRequestId: "r1",
			workspaceId: "ws",
			workspaceRoot: "/tmp",
			inputSnapshot: { prompt: "one", submittedAt: new Date().toISOString(), images: [] },
			baselineMessageCount: 0,
			baselineSessionRevision: "rev",
		});

		expect(() => orchestrator.prepareTurn({
			sessionId: "dup.jsonl",
			clientRequestId: "r2",
			workspaceId: "ws",
			workspaceRoot: "/tmp",
			inputSnapshot: { prompt: "two", submittedAt: new Date().toISOString(), images: [] },
			baselineMessageCount: 0,
			baselineSessionRevision: "rev",
		})).toThrow(TurnConflictError);
	});

	it("exposes managed channel turns to StreamRegistry, keeps headless bridges unbound, and serializes wait-mode turns", async () => {
		const registry = new StreamRegistry();
		const qBridge = new QuestionBridge();
		const pBridge = new PermissionBridge();
		const order: string[] = [];
		let releaseFirst!: () => void;
		const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });

		const executor = createFakeExecutor({
			runPromptStreamingInSession: vi.fn(async (_path, prompt, onEvent, _images, lifecycle) => {
				await lifecycle?.onStart?.();
				order.push(`start:${prompt}`);
				// Headless channel turns must NOT bind interactive UI bridges.
				const qRes = await qBridge.ask({ questions: [] });
				expect(qRes.error).toBe("no_ui");
				if (prompt === "first") await firstGate;
				onEvent({
					type: "message_update",
					message: {} as never,
					assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: `reply:${prompt}`, partial: {} as never },
				} as AgentSessionEvent);
				order.push(`end:${prompt}`);
				await lifecycle?.onFinish?.({ type: "completed", fullText: `reply:${prompt}` });
				return `reply:${prompt}`;
			}),
		});

		const orchestrator = new TurnOrchestrator({
			getExecutor: () => executor,
			streamRegistry: registry,
			questionBridge: qBridge,
			permissionBridge: pBridge,
		});

		const forwardedEvents: string[] = [];
		const firstPromise = orchestrator.runManagedTurn({
			source: "channel",
			sessionPath: "/tmp/sessions/feishu-1.jsonl",
			prompt: "first",
			workspaceId: "channel-feishu",
			workspaceRoot: "/tmp/ws",
			onPiEvent: (ev) => forwardedEvents.push(ev.type),
		});

		// Yield so the first turn starts and registers in StreamRegistry.
		await Promise.resolve();
		await Promise.resolve();
		expect(registry.listActive()).toHaveLength(1);
		expect(registry.listActive()[0]?.sessionId).toBe("feishu-1.jsonl");

		// Launch a second message on the same session while the first is still running.
		const secondPromise = orchestrator.runManagedTurn({
			source: "channel",
			sessionPath: "/tmp/sessions/feishu-1.jsonl",
			prompt: "second",
			workspaceId: "channel-feishu",
			workspaceRoot: "/tmp/ws",
		});

		releaseFirst();
		const [res1, res2] = await Promise.all([firstPromise, secondPromise]);

		expect(res1).toBe("reply:first");
		expect(res2).toBe("reply:second");
		expect(order).toEqual(["start:first", "end:first", "start:second", "end:second"]);
		expect(forwardedEvents).toEqual(["message_update"]);
		expect(registry.listActive()).toHaveLength(0);
	});

	it("supports abortTurn and steerTurn consistently across tracked turns", async () => {
		const registry = new StreamRegistry();
		let releaseRun!: () => void;
		const runGate = new Promise<void>((resolve) => { releaseRun = resolve; });
		let markStarted!: () => void;
		const started = new Promise<void>((resolve) => { markStarted = resolve; });
		let capturedLifecycle: PromptRunLifecycle | undefined;

		const executor = createFakeExecutor({
			runPromptStreamingInSession: vi.fn(async (_path, _prompt, _onEvent, _images, lifecycle) => {
				capturedLifecycle = lifecycle;
				await lifecycle?.onStart?.();
				markStarted();
				await runGate;
				await lifecycle?.onFinish?.({
					type: lifecycle?.isCancellationRequested?.() ? "aborted" : "completed",
					reason: "cancelled",
					fullText: "",
				});
				return "";
			}),
		});

		const orchestrator = new TurnOrchestrator({
			getExecutor: () => executor,
			streamRegistry: registry,
			questionBridge: new QuestionBridge(),
			permissionBridge: new PermissionBridge(),
		});

		const turnPromise = orchestrator.runManagedTurn({
			source: "channel",
			sessionPath: "/tmp/sessions/abortable.jsonl",
			prompt: "long task",
		});

		await started;
		const active = registry.getActiveForSession("abortable.jsonl")!;
		expect(active).toBeDefined();

		const steerRes = await orchestrator.steerTurn(active.sessionId, active.turnId, "change plan");
		expect(steerRes.kind).toBe("steered");
		if (steerRes.kind !== "steered") throw new Error("expected steered");
		expect(executor.steerPromptForTurnToken).toHaveBeenCalledWith(
			active.turnId,
			"change plan",
			undefined,
			undefined,
			steerRes.steerId,
		);
		expect(active.history.some((e) => e.event.type === "turn_steered" && e.event.steerId === steerRes.steerId)).toBe(true);

		const cancelRes = await orchestrator.cancelSteerTurn(active.sessionId, active.turnId, steerRes.steerId);
		expect(cancelRes.kind).toBe("cancelled");
		expect(executor.cancelSteerForTurnToken).toHaveBeenCalledWith(active.turnId, steerRes.steerId);
		expect(active.history.some((e) => e.event.type === "turn_steer_cancelled" && e.event.steerId === steerRes.steerId)).toBe(true);

		vi.mocked(executor.cancelSteerForTurnToken).mockResolvedValueOnce(false);
		const lateCancelRes = await orchestrator.cancelSteerTurn(active.sessionId, active.turnId, "steer-late");
		expect(lateCancelRes.kind).toBe("already_applied");

		const abortRes = await orchestrator.abortTurn(active.sessionId, active.turnId);
		expect(abortRes.kind).toBe("aborted");
		expect(executor.abortPromptForTurnToken).toHaveBeenCalledWith(active.turnId);
		expect(capturedLifecycle?.isCancellationRequested?.()).toBe(true);

		releaseRun();
		await turnPromise;
		expect(active.status).toBe("aborted");
	});

	it("cancels a live pending question only after steering succeeds so the model receives the free-form reply immediately", async () => {
		const registry = new StreamRegistry();
		const qBridge = new QuestionBridge();
		const pBridge = new PermissionBridge();
		const order: string[] = [];
		let markQuestionWaiting!: () => void;
		const questionWaiting = new Promise<void>((resolve) => { markQuestionWaiting = resolve; });
		let resolvedQuestion: unknown = null;

		const executor = createFakeExecutor({
			steerPromptForTurnToken: vi.fn(async (_turnId, prompt) => {
				if (prompt === "reject-me") return false;
				order.push("steer_enqueued");
				return true;
			}),
			runPromptStreamingInSession: vi.fn(async (_path, _prompt, _onEvent, _images, lifecycle) => {
				await lifecycle?.onStart?.();
				const askPromise = qBridge.ask({ questions: [{ question: "Pick one" }] });
				markQuestionWaiting();
				resolvedQuestion = await askPromise;
				order.push("question_unblocked");
				await lifecycle?.onFinish?.({ type: "completed", fullText: "steered reply" });
				return "steered reply";
			}),
		});

		const orchestrator = new TurnOrchestrator({
			getExecutor: () => executor,
			streamRegistry: registry,
			questionBridge: qBridge,
			permissionBridge: pBridge,
		});

		const state = orchestrator.prepareTurn({
			sessionId: "web-steer-q.jsonl",
			clientRequestId: "req-steer-q",
			workspaceId: "ws-1",
			workspaceRoot: "/tmp/ws-1",
			inputSnapshot: { prompt: "start", submittedAt: new Date().toISOString(), images: [] },
			baselineMessageCount: 0,
			baselineSessionRevision: "rev-0",
		});

		const turnPromise = orchestrator.executeTrackedTurn(state, {
			source: "web",
			sessionPath: "/tmp/sessions/web-steer-q.jsonl",
			prompt: "start",
			interactiveUi: true,
		});

		await questionWaiting;
		expect(state.pendingQuestion?.questionId).toBeTruthy();

		// Rejected steer must leave the pending question untouched.
		const rejected = await orchestrator.steerTurn(state.sessionId, state.turnId, "reject-me");
		expect(rejected.kind).toBe("executor_rejected");
		expect(state.pendingQuestion?.questionId).toBeTruthy();

		// Accepted steer enqueues the message first, then cancels the pending question.
		const steered = await orchestrator.steerTurn(state.sessionId, state.turnId, "Skip the form and use TypeScript");
		expect(steered.kind).toBe("steered");

		await turnPromise;
		expect(resolvedQuestion).toEqual({ answers: [], cancelled: true });
		expect(state.pendingQuestion).toBeUndefined();
		expect(order).toEqual(["steer_enqueued", "question_unblocked"]);

		const eventTypes = state.history.map((entry) => entry.event.type);
		const steerIdx = eventTypes.indexOf("turn_steered");
		const resolvedIdx = eventTypes.indexOf("question_resolved");
		expect(steerIdx).toBeGreaterThan(-1);
		expect(resolvedIdx).toBeGreaterThan(steerIdx);
		expect(state.history[resolvedIdx]?.event).toMatchObject({ type: "question_resolved", cancelled: true });
	});

	it("supports explicit interactive lane/UI for manual scheduler turns and pre-prepared StreamRegistry states", async () => {
		const registry = new StreamRegistry();
		const qBridge = new QuestionBridge();
		const executor = createFakeExecutor({
			runPromptStreamingInSession: vi.fn(async (_path, _prompt, onEvent, _images, lifecycle) => {
				await lifecycle?.onStart?.();
				const ask = qBridge.ask({ questions: [{ question: "Confirm?" }] });
				const active = registry.getLatest("job-prepared.jsonl");
				const qEvent = active?.history.find((e) => e.event.type === "question");
				expect(qEvent).toBeDefined();
				qBridge.respond({
					sessionId: "job-prepared.jsonl",
					turnId: active!.turnId,
					questionId: String(qEvent!.event.questionId),
					result: { answers: [], cancelled: false },
				});
				expect(await ask).toMatchObject({ cancelled: false });
				onEvent({
					type: "message_update",
					message: {} as never,
					assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "manual-ok", partial: {} as never },
				} as AgentSessionEvent);
				await lifecycle?.onFinish?.({ type: "completed", fullText: "manual-ok" });
				return "manual-ok";
			}),
		});
		const orchestrator = new TurnOrchestrator({
			getExecutor: () => executor,
			streamRegistry: registry,
			questionBridge: qBridge,
			permissionBridge: new PermissionBridge(),
		});

		const prepared = orchestrator.prepareTurn({
			sessionId: "job-prepared.jsonl",
			clientRequestId: "job-req-1",
			workspaceId: "ws-1",
			workspaceRoot: "/tmp/ws-1",
			inputSnapshot: { prompt: "daily digest", submittedAt: new Date().toISOString(), images: [] },
			baselineMessageCount: 0,
			baselineSessionRevision: "0:0",
		});

		const result = await orchestrator.runManagedTurnResult({
			source: "scheduler",
			lane: "interactive",
			interactiveUi: true,
			preparedState: prepared,
			sessionPath: "/tmp/sessions/job-prepared.jsonl",
			prompt: "daily digest",
		});

		expect(result).toEqual({ status: "completed", output: "manual-ok" });
		expect(vi.mocked(executor.runPromptStreamingInSession).mock.calls[0]?.[4]?.lane).toBe("interactive");
		expect(registry.getLatest("job-prepared.jsonl")?.turnId).toBe(prepared.turnId);
		expect(registry.getLatest("job-prepared.jsonl")?.status).toBe("completed");
	});

	it("returns structured aborted outcome from runManagedTurnResult for scheduled turns", async () => {
		const registry = new StreamRegistry();
		const executor = createFakeExecutor({
			runPromptStreamingInSession: vi.fn(async (_path, _prompt, _onEvent, _images, lifecycle) => {
				await lifecycle?.onStart?.();
				const outcome: PromptRunOutcome = { type: "aborted", reason: "cancelled", fullText: "partial-text" };
				await lifecycle?.onFinish?.(outcome);
				return "partial-text";
			}),
		});
		const orchestrator = new TurnOrchestrator({
			getExecutor: () => executor,
			streamRegistry: registry,
			questionBridge: new QuestionBridge(),
			permissionBridge: new PermissionBridge(),
		});

		const tracked = await orchestrator.runManagedTurnResult({
			source: "scheduler",
			sessionPath: "/tmp/sessions/job-tracked.jsonl",
			prompt: "review",
		});
		expect(tracked).toEqual({ status: "aborted", reason: "cancelled", output: "partial-text" });
		expect(vi.mocked(executor.runPromptStreamingInSession).mock.calls[0]?.[4]?.lane).toBe("background");
	});

	it("releases StreamRegistry slot when executor throws before lifecycle finalization (e.g. quiesced session)", async () => {
		const registry = new StreamRegistry();
		const executor = createFakeExecutor({
			runPromptStreamingInSession: vi.fn(() => {
				throw new Error("Session is currently quiesced: q.jsonl");
			}),
		});
		const orchestrator = new TurnOrchestrator({
			getExecutor: () => executor,
			streamRegistry: registry,
			questionBridge: new QuestionBridge(),
			permissionBridge: new PermissionBridge(),
		});

		await expect(orchestrator.runManagedTurn({
			source: "channel",
			sessionPath: "/tmp/sessions/q.jsonl",
			prompt: "blocked while quiesced",
		})).rejects.toThrow("quiesced");

		expect(registry.hasActiveSessionWork("q.jsonl")).toBe(false);
		expect(registry.getLatest("q.jsonl")?.status).toBe("aborted");
	});

	it("awaits async rescue persistence with sessionPath before confirmPersistence runs", async () => {
		const registry = new StreamRegistry();
		const callOrder: string[] = [];
		let releaseRescue!: () => void;
		const rescueGate = new Promise<void>((resolve) => { releaseRescue = resolve; });

		const executor = createFakeExecutor({
			persistCancelledQueuedTurn: vi.fn(async (_prompt, _sid, _images, sessionPath) => {
				callOrder.push(`rescue-cancel:start:${sessionPath}`);
				await rescueGate;
				callOrder.push("rescue-cancel:end");
				return true;
			}),
			persistPendingUserTurn: vi.fn(async (_sid, sessionPath) => {
				callOrder.push(`rescue-pending:${sessionPath}`);
				return true;
			}),
		});

		const orchestrator = new TurnOrchestrator({
			getExecutor: () => executor,
			streamRegistry: registry,
			questionBridge: new QuestionBridge(),
			permissionBridge: new PermissionBridge(),
		});

		const stateCancelled = orchestrator.prepareTurn({
			sessionId: "cancel-order.jsonl",
			clientRequestId: "r-cancel",
			workspaceId: "ws",
			workspaceRoot: "/tmp",
			inputSnapshot: { prompt: "queued", submittedAt: new Date().toISOString(), images: [] },
			baselineMessageCount: 0,
			baselineSessionRevision: "rev",
		});
		registry.requestCancel(stateCancelled);

		const runPromise = orchestrator.executeTrackedTurn(stateCancelled, {
			source: "web",
			sessionPath: "/tmp/sessions/cancel-order.jsonl",
			prompt: "queued",
			hooks: {
				confirmPersistence: () => {
					callOrder.push("confirm:cancel");
					return { persistence: { persisted: false } };
				},
			},
		});

		await vi.waitFor(() => {
			expect(callOrder).toContain("rescue-cancel:start:/tmp/sessions/cancel-order.jsonl");
		});
		expect(callOrder).not.toContain("confirm:cancel");
		releaseRescue();
		await runPromise;
		expect(callOrder).toEqual([
			"rescue-cancel:start:/tmp/sessions/cancel-order.jsonl",
			"rescue-cancel:end",
			"confirm:cancel",
		]);

		const statePending = orchestrator.prepareTurn({
			sessionId: "crash-order.jsonl",
			clientRequestId: "r-crash",
			workspaceId: "ws",
			workspaceRoot: "/tmp",
			inputSnapshot: { prompt: "hi", submittedAt: new Date().toISOString(), images: [] },
			baselineMessageCount: 0,
			baselineSessionRevision: "rev",
		});
		vi.mocked(executor.runPromptStreamingInSession).mockImplementationOnce(async (_path, _prompt, _onEvent, _images, lifecycle) => {
			await lifecycle?.onStart?.();
			await lifecycle?.onFinish?.({ type: "error", error: new Error("worker crashed"), fullText: "" });
			throw new Error("worker crashed");
		});
		await orchestrator.executeTrackedTurn(statePending, {
			source: "web",
			sessionPath: "/tmp/sessions/crash-order.jsonl",
			prompt: "hi",
			hooks: {
				confirmPersistence: () => {
					callOrder.push("confirm:pending");
					return { persistence: { persisted: false } };
				},
			},
		});
		expect(callOrder.slice(-2)).toEqual([
			"rescue-pending:/tmp/sessions/crash-order.jsonl",
			"confirm:pending",
		]);
	});
});
