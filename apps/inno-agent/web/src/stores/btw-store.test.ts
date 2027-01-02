import { beforeEach, describe, expect, it, vi } from "vitest";

import type { BtwStreamEvent } from "../api/btw.js";

const mocks = vi.hoisted(() => ({
	askBtwStream: vi.fn(),
	bringBackBtw: vi.fn(),
	getBtwState: vi.fn(),
	saveBtwState: vi.fn(),
}));

vi.mock("../api/btw.js", () => ({
	askBtwStream: mocks.askBtwStream,
	bringBackBtw: mocks.bringBackBtw,
	getBtwState: mocks.getBtwState,
	saveBtwState: mocks.saveBtwState,
}));

import { createBtwStore, GLOBAL_BTW_SESSION_ID, MAX_CACHED_BTW_SESSIONS, useBtwStore } from "./btw-store.js";
import { useSettingsStore } from "./settings-store.js";
import { notifySessionDeleted } from "../utils/session-lifecycle.js";

describe("BtwStore", () => {
	let store: ReturnType<typeof createBtwStore>;

	beforeEach(() => {
		mocks.askBtwStream.mockReset();
		mocks.bringBackBtw.mockReset();
		mocks.getBtwState.mockReset().mockResolvedValue({
			session: { nextTabNumber: 1, activeTabId: null, tabs: [] },
			window: { x: 0, y: 0, width: 520, height: 420 },
			windowInitialized: false,
			minimized: false,
		});
		mocks.saveBtwState.mockReset().mockResolvedValue(undefined);
		store = createBtwStore();
	});

	it("asks a question and records the answer", async () => {
		mocks.askBtwStream.mockResolvedValue({ answer: "闭包是能记住外层作用域的函数。" });
		await store.getState().ask("s1", "什么是闭包？");
		const thread = store.getState().threadFor("s1");
		expect(thread).toHaveLength(1);
		expect(thread[0].status).toBe("done");
		expect(thread[0].answer).toBe("闭包是能记住外层作用域的函数。");
		expect(mocks.askBtwStream).toHaveBeenCalledWith("s1", "什么是闭包？", [], expect.any(Function), expect.any(AbortSignal));
		expect(store.getState().panelOpen).toBe(true);
		expect(store.getState().draft).toBe("");
	});

	it("streams trace steps, thinking, and answer deltas incrementally before completion", async () => {
		let resolveStream!: (value: { answer: string; thinking: string }) => void;
		let emitEvent!: (event: BtwStreamEvent) => void;
		mocks.askBtwStream.mockImplementation((_sessionId: string, _question: string, _thread: unknown[], onEvent: (event: BtwStreamEvent) => void) => {
			emitEvent = onEvent;
			return new Promise((resolve) => {
				resolveStream = resolve;
			});
		});

		const request = store.getState().ask("s1", "流式测试");
		await Promise.resolve();

		emitEvent({ type: "thinking_delta", delta: "先思考" });
		emitEvent({ type: "text_delta", delta: "第一段" });
		expect(store.getState().threadFor("s1")[0]).toMatchObject({
			status: "pending",
			thinking: "先思考",
			answer: "第一段",
		});

		emitEvent({ type: "text_delta", delta: "第二段" });
		expect(store.getState().threadFor("s1")[0].answer).toBe("第一段第二段");

		resolveStream({ answer: "第一段第二段", thinking: "先思考" });
		await request;
		expect(store.getState().threadFor("s1")[0]).toMatchObject({
			status: "done",
			thinking: "先思考",
			answer: "第一段第二段",
		});
	});

	it("stops generation on demand and preserves streamed partial answer", async () => {
		let emitEvent!: (event: BtwStreamEvent) => void;
		mocks.askBtwStream.mockImplementation((_sessionId: string, _question: string, _thread: unknown[], onEvent: (event: BtwStreamEvent) => void, signal: AbortSignal) => {
			emitEvent = onEvent;
			return new Promise((resolve) => {
				signal.addEventListener("abort", () => resolve({ answer: "已生成一半" }), { once: true });
			});
		});

		const tabId = store.getState().createTab("s1")!;
		const request = store.getState().ask("s1", tabId, "长回答");
		await Promise.resolve();
		emitEvent({ type: "text_delta", delta: "已生成一半" });
		store.getState().stopGeneration("s1", tabId);
		await request;

		expect(store.getState().tabFor("s1", tabId)?.exchanges[0]).toMatchObject({
			status: "done",
			answer: "已生成一半",
		});
	});

	it("marks stopped generation as retryable error when no answer text has arrived", async () => {
		mocks.askBtwStream.mockImplementation((_sessionId: string, _question: string, _thread: unknown[], _onEvent: unknown, signal: AbortSignal) => {
			return new Promise((resolve) => {
				signal.addEventListener("abort", () => resolve({ answer: "" }), { once: true });
			});
		});

		const tabId = store.getState().createTab("s1")!;
		const request = store.getState().ask("s1", tabId, "还没输出就停");
		await Promise.resolve();
		store.getState().stopGeneration("s1", tabId);
		await request;

		expect(store.getState().tabFor("s1", tabId)?.exchanges[0]).toMatchObject({
			status: "error",
			error: "已停止生成",
		});
	});

	it("sends prior completed exchanges as the follow-up history", async () => {
		mocks.askBtwStream.mockResolvedValueOnce({ answer: "第一答" }).mockResolvedValueOnce({ answer: "第二答" });
		await store.getState().ask("s1", "问题一");
		await store.getState().ask("s1", "追问");
		expect(mocks.askBtwStream).toHaveBeenLastCalledWith("s1", "追问", [
			{ question: "问题一", answer: "第一答" },
		], expect.any(Function), expect.any(AbortSignal));
		expect(store.getState().threadFor("s1").map((e) => e.answer)).toEqual(["第一答", "第二答"]);
	});

	it("marks failures as error and supports retry", async () => {
		mocks.askBtwStream.mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce({ answer: "好了" });
		await store.getState().ask("s1", "问题");
		expect(store.getState().threadFor("s1")[0].status).toBe("error");
		expect(store.getState().threadFor("s1")[0].error).toBe("boom");

		await store.getState().retry("s1", store.getState().threadFor("s1")[0].id);
		expect(store.getState().threadFor("s1")[0].status).toBe("done");
		expect(store.getState().threadFor("s1")[0].answer).toBe("好了");
	});

	it("keeps threads bucketed per session", async () => {
		mocks.askBtwStream.mockResolvedValue({ answer: "答" });
		await store.getState().ask("s1", "问题一");
		await store.getState().ask("s2", "问题二");
		expect(store.getState().threadFor("s1")).toHaveLength(1);
		expect(store.getState().threadFor("s2")).toHaveLength(1);
		expect(store.getState().threadFor("s3")).toEqual([]);
		// History for s2 must not leak s1's exchange.
		expect(mocks.askBtwStream).toHaveBeenLastCalledWith("s2", "问题二", [], expect.any(Function), expect.any(AbortSignal));
	});

	it("compacts surviving tab numbers sequentially when earlier tabs are closed", () => {
		const first = store.getState().createTab("s1")!;
		const second = store.getState().createTab("s1")!;
		expect(store.getState().tabsFor("s1").map((tab) => tab.number)).toEqual([1, 2]);

		store.getState().closeTab("s1", first);
		expect(store.getState().tabsFor("s1").map((tab) => ({ id: tab.id, number: tab.number }))).toEqual([{ id: second, number: 1 }]);
		expect(store.getState().sessionFor("s1").nextTabNumber).toBe(2);

		const third = store.getState().createTab("s1")!;
		expect(third).not.toBe(first);
		expect(store.getState().tabsFor("s1").map((tab) => ({ id: tab.id, number: tab.number }))).toEqual([
			{ id: second, number: 1 },
			{ id: third, number: 2 },
		]);

		store.getState().closeTab("s1", second);
		store.getState().closeTab("s1", third);
		expect(store.getState().sessionFor("s1").nextTabNumber).toBe(1);
		const fresh = store.getState().createTab("s1")!;
		expect(store.getState().tabFor("s1", fresh)?.number).toBe(1);
	});

	it("compacts legacy inflated tab numbers when hydrating persisted state", async () => {
		mocks.getBtwState.mockResolvedValueOnce({
			session: {
				nextTabNumber: 7,
				activeTabId: "tab-5",
				tabs: [
					{ id: "tab-5", number: 5, draft: "", scrollTop: 0, exchanges: [] },
					{ id: "tab-6", number: 6, draft: "", scrollTop: 0, exchanges: [] },
				],
			},
			window: { x: 0, y: 0, width: 520, height: 420 },
			windowInitialized: false,
			minimized: false,
		});
		await store.getState().hydrateSession("s-legacy");
		expect(store.getState().tabsFor("s-legacy").map((tab) => ({ id: tab.id, number: tab.number }))).toEqual([
			{ id: "tab-5", number: 1 },
			{ id: "tab-6", number: 2 },
		]);
		expect(store.getState().sessionFor("s-legacy").nextTabNumber).toBe(3);
	});

	it("keeps drafts and exchanges isolated per tab", async () => {
		mocks.askBtwStream.mockResolvedValue({ answer: "答" });
		const first = store.getState().createTab("s1")!;
		const second = store.getState().createTab("s1")!;
		store.getState().setDraft("s1", first, "草稿一");
		store.getState().setDraft("s1", second, "草稿二");
		await store.getState().ask("s1", first, "问题一");

		expect(store.getState().tabFor("s1", first)?.draft).toBe("");
		expect(store.getState().tabFor("s1", second)?.draft).toBe("草稿二");
		expect(store.getState().tabFor("s1", first)?.exchanges).toHaveLength(1);
		expect(store.getState().tabFor("s1", second)?.exchanges).toHaveLength(0);
	});

	it("allows requests in different tabs to run in parallel", async () => {
		const resolvers = new Map<string, (res: { answer: string }) => void>();
		mocks.askBtwStream.mockImplementation((_sessionId: string, question: string) => new Promise<{ answer: string }>((resolve) => {
			resolvers.set(question, resolve);
		}));
		const first = store.getState().createTab("s1")!;
		const second = store.getState().createTab("s1")!;
		const firstRequest = store.getState().ask("s1", first, "问题一");
		const secondRequest = store.getState().ask("s1", second, "问题二");
		await Promise.resolve();
		expect(store.getState().tabFor("s1", first)?.exchanges[0].status).toBe("pending");
		expect(store.getState().tabFor("s1", second)?.exchanges[0].status).toBe("pending");
		resolvers.get("问题二")?.({ answer: "答二" });
		resolvers.get("问题一")?.({ answer: "答一" });
		await Promise.all([firstRequest, secondRequest]);
		expect(store.getState().tabFor("s1", first)?.exchanges[0].answer).toBe("答一");
		expect(store.getState().tabFor("s1", second)?.exchanges[0].answer).toBe("答二");
	});

	it("minimizes and restores the whole window without deleting tabs", async () => {
		await store.getState().openOrRestore("s1");
		expect(store.getState().isVisible).toBe(true);
		store.getState().minimizePanel();
		expect(store.getState().isVisible).toBe(false);
		expect(store.getState().tabsFor("s1")).toHaveLength(1);
		await store.getState().openOrRestore("s1");
		expect(store.getState().isVisible).toBe(true);
	});

	it("keeps the session unloaded and retryable when the first fetch fails", async () => {
		mocks.getBtwState.mockRejectedValueOnce(new Error("network down"));
		await store.getState().hydrateSession("s1");
		expect(store.getState().hydrationErrorFor("s1")).toBe("network down");
		// No fabricated empty session, and the failure does not count as loaded.
		expect(store.getState().tabsFor("s1")).toEqual([]);

		mocks.getBtwState.mockResolvedValueOnce({
			session: {
				nextTabNumber: 2,
				activeTabId: "tab-1",
				tabs: [{ id: "tab-1", number: 1, draft: "旧草稿", scrollTop: 0, exchanges: [] }],
			},
			window: { x: 0, y: 0, width: 520, height: 420 },
			windowInitialized: false,
			minimized: false,
		});
		await store.getState().hydrateSession("s1");
		expect(store.getState().hydrationErrorFor("s1")).toBeNull();
		expect(store.getState().tabFor("s1", "tab-1")?.draft).toBe("旧草稿");
	});

	it("opens a recovery card instead of a fresh tab when hydration failed, and never persists", async () => {
		vi.useFakeTimers();
		try {
			mocks.getBtwState.mockRejectedValue(new Error("network down"));
			await store.getState().openOrRestore("s1");
			// The panel opens to show the recovery state, but no tab is created.
			expect(store.getState().panelOpen).toBe(true);
			expect(store.getState().minimized).toBe(false);
			expect(store.getState().hydrationErrorFor("s1")).toBe("network down");
			expect(store.getState().tabsFor("s1")).toEqual([]);

			// Any stray local mutation must not reach the server: persistence is
			// blocked until a retry successfully loads the real history.
			store.getState().createTab("s1");
			store.getState().flushPersistence("s1");
			await vi.advanceTimersByTimeAsync(500);
			expect(mocks.saveBtwState).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	it("turns persisted pending exchanges into retryable errors on hydration", async () => {
		mocks.getBtwState.mockResolvedValueOnce({
			session: {
				nextTabNumber: 2,
				activeTabId: "tab-1",
				tabs: [{
					id: "tab-1",
					number: 1,
					draft: "",
					scrollTop: 12,
					exchanges: [{ id: "exchange-1", question: "问题", answer: "", status: "pending" }],
				}],
			},
			window: { x: 10, y: 20, width: 500, height: 400 },
			windowInitialized: true,
			minimized: false,
		});
		await store.getState().hydrateSession("s1");
		expect(store.getState().tabFor("s1", "tab-1")?.exchanges[0]).toMatchObject({
			status: "error",
			error: "回答在应用关闭时中断，请重试",
		});
		expect(store.getState().windowGeometry).toEqual({ x: 10, y: 20, width: 500, height: 400 });
	});

	it("aborts and removes a pending tab without allowing a stale answer back", async () => {
		let requestSignal: AbortSignal | undefined;
		mocks.askBtwStream.mockImplementation((_sessionId: string, _question: string, _thread: unknown[], _onEvent: unknown, signal: AbortSignal) => {
			requestSignal = signal;
			return new Promise<{ answer: string }>((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
		});
		const tabId = store.getState().createTab("s1")!;
		const request = store.getState().ask("s1", tabId, "问题");
		await Promise.resolve();
		store.getState().closeTab("s1", tabId);
		await request;
		expect(requestSignal?.aborted).toBe(true);
		expect(store.getState().tabsFor("s1")).toEqual([]);
		expect(store.getState().panelOpen).toBe(false);
	});

	it("brings a completed exchange back exactly once", async () => {
		mocks.askBtwStream.mockResolvedValue({ answer: "答" });
		mocks.bringBackBtw.mockResolvedValue(undefined);
		await store.getState().ask("s1", "问题");
		const id = store.getState().threadFor("s1")[0].id;
		await Promise.all([store.getState().bringBack("s1", id), store.getState().bringBack("s1", id)]);
		expect(mocks.bringBackBtw).toHaveBeenCalledWith("s1", "问题", "答");
		expect(store.getState().threadFor("s1")[0].broughtBack).toBe(true);
		// A later click is a no-op too.
		await store.getState().bringBack("s1", id);
		expect(mocks.bringBackBtw).toHaveBeenCalledTimes(1);
	});

	it("allows bringing the answer back again after a failed request", async () => {
		mocks.askBtwStream.mockResolvedValue({ answer: "答" });
		mocks.bringBackBtw.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(undefined);
		await store.getState().ask("s1", "问题");
		const id = store.getState().threadFor("s1")[0].id;
		await expect(store.getState().bringBack("s1", id)).rejects.toThrow("offline");
		await store.getState().bringBack("s1", id);
		expect(mocks.bringBackBtw).toHaveBeenCalledTimes(2);
		expect(store.getState().threadFor("s1")[0].broughtBack).toBe(true);
	});

	it("refuses to bring back a pending or failed exchange", async () => {
		mocks.askBtwStream.mockRejectedValue(new Error("boom"));
		await store.getState().ask("s1", "问题");
		await store.getState().bringBack("s1", store.getState().threadFor("s1")[0].id);
		expect(mocks.bringBackBtw).not.toHaveBeenCalled();
	});

	it("ignores empty questions and missing sessions", async () => {
		await store.getState().ask("", "问题");
		await store.getState().ask("s1", "   ");
		expect(mocks.askBtwStream).not.toHaveBeenCalled();
	});

	it("throttles rapid streaming deltas and preserves historical exchange references", async () => {
		vi.useFakeTimers();
		try {
			mocks.askBtwStream.mockResolvedValueOnce({ answer: "历史回答" });
			await store.getState().ask("s1", "历史问题");
			const historical = store.getState().threadFor("s1")[0];
			const tabId = store.getState().tabsFor("s1")[0].id;

			let emitEvent!: (event: BtwStreamEvent) => void;
			let resolveStream!: (value: { answer: string }) => void;
			mocks.askBtwStream.mockImplementationOnce((_s: string, _q: string, _t: unknown[], onEvent: (event: BtwStreamEvent) => void) => {
				emitEvent = onEvent;
				return new Promise((resolve) => {
					resolveStream = resolve;
				});
			});

			const req = store.getState().ask("s1", tabId, "新问题");
			await Promise.resolve();

			let changeCount = 0;
			const off = store.subscribe(() => { changeCount += 1; });
			mocks.saveBtwState.mockClear();

			emitEvent({ type: "text_delta", delta: "A" });
			emitEvent({ type: "text_delta", delta: "B" });
			emitEvent({ type: "text_delta", delta: "C" });
			expect(store.getState().threadFor("s1")[0]).toBe(historical);
			expect(store.getState().threadFor("s1")[1].answer).toBe("ABC");
			// Leading emit fires immediately; subsequent deltas within 40ms coalesce.
			expect(changeCount).toBe(1);

			// Auto-scroll during streaming updates in place without scheduling persistence.
			store.getState().setScrollTop("s1", tabId, 240);
			expect(store.getState().tabFor("s1", tabId)?.scrollTop).toBe(240);
			vi.advanceTimersByTime(50);
			expect(changeCount).toBe(2);
			expect(mocks.saveBtwState).not.toHaveBeenCalled();

			off();
			resolveStream({ answer: "ABC" });
			await req;
		} finally {
			vi.useRealTimers();
		}
	});

	it("records modelSwitch on follow-up questions when local model or thinking level changed", async () => {
		const previousSettings = useSettingsStore.getState().settings;
		useSettingsStore.setState({
			settings: {
				defaultProvider: "deepseek",
				defaultModel: "deepseek-flash",
				activeThinkingLevel: "medium",
				availableModels: [
					{ provider: "deepseek", id: "deepseek-flash", name: "DeepSeek Flash", reasoning: true, thinkingLevels: ["off", "medium", "high"], thinkingLevel: "medium" },
					{ provider: "anthropic", id: "claude-sonnet", name: "Claude Sonnet 4", reasoning: true, thinkingLevels: ["off", "medium", "high"], thinkingLevel: "high" },
				],
			} as typeof previousSettings,
		});
		try {
			mocks.askBtwStream.mockResolvedValue({ answer: "答" });
			const tabId = store.getState().createTab("s1")!;
			await store.getState().ask("s1", tabId, "第一问");
			expect(store.getState().tabFor("s1", tabId)?.exchanges[0]).toMatchObject({
				modelConfig: { provider: "deepseek", modelId: "deepseek-flash", thinkingLevel: "medium" },
			});
			expect(store.getState().tabFor("s1", tabId)?.exchanges[0].modelSwitch).toBeUndefined();

			// Switch model to Claude Sonnet (default high) and ask -> records modelSwitch
			store.getState().setTabModelOverride("s1", tabId, { provider: "anthropic", id: "claude-sonnet" });
			await store.getState().ask("s1", tabId, "第二问");
			expect(store.getState().tabFor("s1", tabId)?.exchanges[1].modelSwitch).toEqual({
				fromProvider: "deepseek",
				fromModelId: "deepseek-flash",
				fromThinkingLevel: "medium",
				toProvider: "anthropic",
				toModelId: "claude-sonnet",
				toThinkingLevel: "high",
			});

			// Switch thinking level back to medium on same model -> records thinking-only switch
			store.getState().setTabThinkingLevelOverride("s1", tabId, "medium");
			await store.getState().ask("s1", tabId, "第三问");
			expect(store.getState().tabFor("s1", tabId)?.exchanges[2].modelSwitch).toEqual({
				fromProvider: "anthropic",
				fromModelId: "claude-sonnet",
				fromThinkingLevel: "high",
				toProvider: "anthropic",
				toModelId: "claude-sonnet",
				toThinkingLevel: "medium",
			});

			// Switching models back and forth preserves each model's own thinking level override.
			store.getState().setTabModelOverride("s1", tabId, { provider: "deepseek", id: "deepseek-flash" });
			expect(store.getState().tabFor("s1", tabId)?.thinkingLevelOverride).toBeNull();
			store.getState().setTabThinkingLevelOverride("s1", tabId, "off");
			store.getState().setTabModelOverride("s1", tabId, { provider: "anthropic", id: "claude-sonnet" });
			expect(store.getState().tabFor("s1", tabId)?.thinkingLevelOverride).toBe("medium");
			store.getState().setTabModelOverride("s1", tabId, { provider: "deepseek", id: "deepseek-flash" });
			expect(store.getState().tabFor("s1", tabId)?.thinkingLevelOverride).toBe("off");
		} finally {
			useSettingsStore.setState({ settings: previousSettings });
		}
	});

	it("evicts oldest inactive cached sessions beyond MAX_CACHED_BTW_SESSIONS while keeping global, active, and in-flight entries", async () => {
		await store.getState().hydrateSession(GLOBAL_BTW_SESSION_ID);
		await store.getState().setMainSession("s-keep-active");
		for (let i = 0; i < MAX_CACHED_BTW_SESSIONS + 3; i++) {
			await store.getState().hydrateSession(`s-${i}`);
		}
		const callsAfterFill = mocks.getBtwState.mock.calls.length;
		// Global and active sessions remain cached (no extra GET).
		await store.getState().hydrateSession(GLOBAL_BTW_SESSION_ID);
		await store.getState().hydrateSession("s-keep-active");
		expect(mocks.getBtwState).toHaveBeenCalledTimes(callsAfterFill);
		// Oldest inactive session (s-0) was evicted and re-hydrates on revisit.
		await store.getState().hydrateSession("s-0");
		expect(mocks.getBtwState).toHaveBeenCalledTimes(callsAfterFill + 1);
		expect(mocks.getBtwState).toHaveBeenLastCalledWith("s-0");
	});

	it("forgets deleted sessions and ignores stale in-flight hydration responses", async () => {
		let resolveHydrate!: (value: unknown) => void;
		mocks.getBtwState.mockImplementationOnce(() => new Promise((resolve) => { resolveHydrate = resolve; }));
		const pending = store.getState().hydrateSession("s-del");
		store.getState().forgetSession("s-del");
		resolveHydrate({
			session: { nextTabNumber: 2, activeTabId: "t1", tabs: [{ id: "t1", number: 1, draft: "stale", scrollTop: 0, exchanges: [] }] },
			window: { x: 0, y: 0, width: 520, height: 420 },
			windowInitialized: false,
			minimized: false,
		});
		await pending;
		expect(store.getState().tabsFor("s-del")).toEqual([]);
	});

	it("subscribes only the singleton store to session deletion events", () => {
		const isolated = createBtwStore();
		const isolatedSessionId = "event-isolated";
		const singletonSessionId = "event-singleton";
		isolated.getState().createTab(isolatedSessionId);
		useBtwStore.getState().createTab(singletonSessionId);

		try {
			notifySessionDeleted(isolatedSessionId);
			expect(isolated.getState().tabsFor(isolatedSessionId)).toHaveLength(1);

			notifySessionDeleted(singletonSessionId);
			expect(useBtwStore.getState().tabsFor(singletonSessionId)).toEqual([]);
		} finally {
			isolated.getState().forgetSession(isolatedSessionId);
			useBtwStore.getState().forgetSession(singletonSessionId);
		}
	});

	it("cancels queued persistence when a session is forgotten before the write executes", async () => {
		let releaseFirstSave!: () => void;
		const savedTargetSessions: string[] = [];
		mocks.saveBtwState.mockImplementation((sessionId: string) => {
			if (sessionId === "s-blocker") {
				savedTargetSessions.push(sessionId);
				return new Promise<void>((resolve) => { releaseFirstSave = resolve; });
			}
			if (sessionId === "s-delete-me") {
				savedTargetSessions.push(sessionId);
			}
			return Promise.resolve(undefined);
		});

		await store.getState().hydrateSession("s-blocker");
		await store.getState().hydrateSession("s-delete-me");
		store.getState().createTab("s-blocker");
		store.getState().flushPersistence("s-blocker");
		await vi.waitFor(() => expect(savedTargetSessions).toEqual(["s-blocker"]));

		store.getState().createTab("s-delete-me");
		store.getState().flushPersistence("s-delete-me");
		// Forget while s-delete-me's saveBtwState is still queued behind s-blocker.
		store.getState().forgetSession("s-delete-me");

		releaseFirstSave();
		await new Promise((r) => setTimeout(r, 10));
		expect(savedTargetSessions).toEqual(["s-blocker"]);
	});

	it("does not let hydrating a second session override the user's current docked preference", async () => {
		mocks.getBtwState
			.mockResolvedValueOnce({
				session: { nextTabNumber: 1, activeTabId: null, tabs: [] },
				window: { x: 0, y: 0, width: 520, height: 420 },
				windowInitialized: false,
				minimized: false,
				docked: false,
			})
			.mockResolvedValueOnce({
				session: { nextTabNumber: 1, activeTabId: null, tabs: [] },
				window: { x: 0, y: 0, width: 520, height: 420 },
				windowInitialized: false,
				minimized: false,
				docked: false,
			});

		await store.getState().hydrateSession("s1");
		store.getState().setDocked(true, "s1");
		expect(store.getState().docked).toBe(true);

		await store.getState().hydrateSession("s2");
		expect(store.getState().docked).toBe(true);
	});

	it("preserves activeWorkspaceId context when retrying a failed exchange", async () => {
		mocks.askBtwStream
			.mockRejectedValueOnce(new Error("transient network error"))
			.mockResolvedValueOnce({ answer: "recovered" });

		const tabId = store.getState().createTab("s1", { scope: "global", investigate: true })!;
		await store.getState().ask("s1", tabId, "帮我看看工作区", "ws-42");
		const failedId = store.getState().tabFor("s1", tabId)!.exchanges[0].id;
		expect(store.getState().tabFor("s1", tabId)!.exchanges[0].status).toBe("error");

		await store.getState().retry("s1", tabId, failedId);
		expect(mocks.askBtwStream).toHaveBeenLastCalledWith(
			"s1",
			"帮我看看工作区",
			[],
			expect.any(Function),
			expect.any(AbortSignal),
			expect.objectContaining({ activeWorkspaceId: "ws-42", investigate: true }),
		);
	});

	it.each(["failure", "stop"])("keeps the previous answer during regeneration and after %s", async (outcome) => {
		mocks.askBtwStream.mockResolvedValueOnce({ answer: "原回答", thinking: "原思考" });
		await store.getState().ask("s1", "原问题");
		const original = store.getState().threadFor("s1")[0];
		let rejectStream!: (err: Error) => void;
		mocks.askBtwStream.mockImplementationOnce((_s, _q, _history, emit, signal) => {
			emit({ type: "text_delta", delta: "未完成" });
			emit({ type: "refs", refs: [{ type: "file", label: "临时引用" }] });
			return new Promise((_resolve, reject) => {
				rejectStream = reject;
				signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
			});
		});
		const retry = store.getState().retry("s1", original.id);
		expect(store.getState().threadFor("s1")[0]).toMatchObject({ status: "pending", answer: "未完成" });
		store.getState().flushPersistence("s1");
		const persisted = () => mocks.saveBtwState.mock.calls.find(([id, state]) =>
			id === "s1" && state.session.tabs[0]?.exchanges[0]?.id === original.id,
		)?.[1].session.tabs[0].exchanges;
		await vi.waitFor(() => expect(persisted()).toBeDefined());
		expect(persisted()).toEqual([original]);
		if (outcome === "stop") store.getState().stopGeneration("s1");
		else rejectStream(new Error("offline"));
		await retry;
		const restored = store.getState().threadFor("s1")[0];
		expect(restored).toMatchObject(original);
		expect(restored.refs).toBeUndefined();
		expect(restored.error).toBe(outcome === "stop" ? undefined : "offline");
		expect(mocks.bringBackBtw).not.toHaveBeenCalled();
	});

	it.each(["done", "error"])("serializes retries of a %s exchange and only sends earlier completed turns", async (status) => {
		let resolveRetry!: (res: { answer: string }) => void;
		mocks.askBtwStream.mockResolvedValueOnce({ answer: "第一答" });
		if (status === "error") mocks.askBtwStream.mockRejectedValueOnce(new Error("second failed"));
		else mocks.askBtwStream.mockResolvedValueOnce({ answer: "第二答", thinking: "旧思考", refs: [{ type: "file", label: "旧引用" }] });
		mocks.askBtwStream
			.mockResolvedValueOnce({ answer: "第三答" })
			.mockImplementationOnce(() => new Promise((resolve) => { resolveRetry = resolve; }));

		const tabId = store.getState().createTab("s1")!;
		await store.getState().ask("s1", tabId, "问题一");
		await store.getState().ask("s1", tabId, "问题二");
		await store.getState().ask("s1", tabId, "问题三");

		const exchanges = store.getState().tabFor("s1", tabId)!.exchanges;
		expect(exchanges.map((e) => e.status)).toEqual(["done", status, "done"]);
		if (status === "done") await store.getState().bringBack("s1", tabId, exchanges[1].id);

		// Overlapping retry clicks on the same tab must be ignored while pending.
		const firstRetry = store.getState().retry("s1", tabId, exchanges[1].id);
		const duplicateRetry = store.getState().retry("s1", tabId, exchanges[1].id);
		await Promise.resolve();
		await store.getState().retry("s1", tabId, exchanges[0].id);
		expect(mocks.askBtwStream).toHaveBeenCalledTimes(4);
		const pending = store.getState().threadFor("s1")[1];
		expect(pending).toMatchObject({ status: "pending", answer: "" });
		expect(pending.error).toBeUndefined();
		expect(pending.refs).toBeUndefined();
		expect(pending.thinking).toBeUndefined();
		// History for retrying exchange #2 must contain only exchange #1, not #3.
		expect(mocks.askBtwStream).toHaveBeenLastCalledWith(
			"s1",
			"问题二",
			[{ question: "问题一", answer: "第一答" }],
			expect.any(Function),
			expect.any(AbortSignal),
		);
		resolveRetry({ answer: "第二答重试成功" });
		await Promise.all([firstRetry, duplicateRetry]);
		expect(store.getState().tabFor("s1", tabId)!.exchanges[1]).toMatchObject({
			status: "done",
			answer: "第二答重试成功",
		});
		expect(store.getState().threadFor("s1").map(item => item.answer)).toEqual(["第一答", "第二答重试成功", "第三答"]);
		if (status === "done") await store.getState().bringBack("s1", tabId, exchanges[1].id);
		expect(mocks.bringBackBtw).toHaveBeenCalledTimes(status === "done" ? 1 : 0);
	});
});
