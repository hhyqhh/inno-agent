import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import type { IncomingMessage as HttpReq, ServerResponse } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAgentExecutor, InProcessAgentExecutor, setAgentExecutor, type AgentExecutor } from "../../agent/executor.js";
import { buildBtwContextDigest, handleBtwRoutes, type BtwRouteContext } from "./btw.js";
import { flushAllJsonWrites } from "../../storage/file-store.js";
import { resetBtwStoreForTests } from "../btw-store.js";
import { completeSideQuestion, streamSideQuestion, appendAssistantNotificationInSession } from "../../agent/pi-runner.js";

vi.mock("../../agent/pi-runner.js", async (importOriginal) => {
	const original = await importOriginal<typeof import("../../agent/pi-runner.js")>();
	return {
		...original,
		completeSideQuestion: vi.fn(),
		streamSideQuestion: vi.fn(),
		appendAssistantNotificationInSession: vi.fn(),
	};
});

const mockedComplete = vi.mocked(completeSideQuestion);
const mockedStream = vi.mocked(streamSideQuestion);
const mockedAppend = vi.mocked(appendAssistantNotificationInSession);

function fakeReq(payload: unknown): HttpReq & PassThrough {
	const stream = new PassThrough() as HttpReq & PassThrough;
	stream.headers = {};
	stream.end(JSON.stringify(payload));
	return stream;
}

function fakeRes(): ServerResponse & { statusCode: number; body: () => unknown } {
	let body = "";
	const res = {
		statusCode: 0,
		writeHead(status: number) {
			res.statusCode = status;
			return res;
		},
		end(chunk?: string) {
			body = chunk ?? "";
			return res;
		},
		body: () => (body ? JSON.parse(body) : undefined),
	} as unknown as ServerResponse & { statusCode: number; body: () => unknown };
	return res;
}

let dataDir: string;
let sessionFile: string;
let ctx: BtwRouteContext;

beforeEach(() => {
	dataDir = mkdtempSync(join(tmpdir(), "btw-routes-"));
	sessionFile = join(dataDir, "sessions", "sess-1.jsonl");
	mkdirSync(join(dataDir, "sessions"), { recursive: true });
	writeFileSync(sessionFile, "");
	ctx = {
		dataDir,
		sessionFileFromId: (_dir, id) => (id === "sess-1" ? sessionFile : null),
		parseSessionFile: () => ({
			messages: [
				{ role: "user", content: "什么是闭包？" } as never,
				{ role: "assistant", content: "闭包是能记住外层作用域的函数。" } as never,
			],
		}),
	};
	mockedComplete.mockReset();
	mockedStream.mockReset();
	mockedAppend.mockReset();
});

afterEach(async () => {
	await flushAllJsonWrites();
	resetBtwStoreForTests();
	rmSync(dataDir, { recursive: true, force: true });
});

describe("buildBtwContextDigest", () => {
	it("keeps recent user/assistant messages with role labels", () => {
		const digest = buildBtwContextDigest([
			{ role: "user", content: "问题一" },
			{ role: "assistant", content: "回答一" },
			{ role: "system", content: "系统提示" },
			{ role: "user", content: "  " },
		] as never);
		expect(digest).toContain("学生: 问题一");
		expect(digest).toContain("助教: 回答一");
		expect(digest).not.toContain("系统提示");
		expect(digest).toContain("只读参考");
	});

	it("samples only the most recent messages and truncates long ones", () => {
		const messages = Array.from({ length: 20 }, (_, i) => ({ role: "user", content: `m${i}` }));
		const digest = buildBtwContextDigest(messages as never);
		expect(digest).not.toContain("m0");
		expect(digest).not.toContain("m7");
		expect(digest).toContain("m8");
		expect(digest).toContain("m19");

		const long = buildBtwContextDigest([{ role: "assistant", content: "x".repeat(2000) }] as never);
		expect(long).toContain(`${"x".repeat(800)}…`);
		expect(long).not.toContain("x".repeat(801));
	});

	it("returns an empty digest when there is nothing to sample", () => {
		expect(buildBtwContextDigest([])).toBe("");
	});

	it("truncates digest at anchorEntryId checkpoint when found and falls back cleanly otherwise", () => {
		const messages = [
			{ role: "user", entryId: "e1", content: "第一题" },
			{ role: "assistant", entryId: "e2", content: "第一题答案" },
			{ role: "user", entryId: "e3", content: "后续无关的新话题" },
			{ role: "assistant", entryId: "e4", content: "后续回答" },
		] as never;

		const anchored = buildBtwContextDigest(messages, { anchorEntryId: "e2" });
		expect(anchored).toContain("锚点检查点");
		expect(anchored).toContain("第一题答案");
		expect(anchored).not.toContain("后续无关的新话题");

		const fallback = buildBtwContextDigest(messages, { anchorEntryId: "missing-id" });
		expect(fallback).toContain("后续回答");
	});
});

describe("handleBtwRoutes /api/btw/ask", () => {
	it("loads and saves per-session side-question state", async () => {
		const initial = fakeRes();
		await handleBtwRoutes(fakeReq({}), initial as ServerResponse, "GET", "/api/btw/state/sess-1", ctx);
		expect(initial.statusCode).toBe(200);
		expect(initial.body()).toMatchObject({ session: { tabs: [] } });

		const state = {
			session: {
				nextTabNumber: 2,
				activeTabId: "tab-1",
				tabs: [{ id: "tab-1", number: 1, draft: "草稿", scrollTop: 3, exchanges: [] }],
			},
			window: { x: 12, y: 16, width: 520, height: 420 },
			windowInitialized: true,
			minimized: false,
		};
		const saved = fakeRes();
		await handleBtwRoutes(fakeReq(state), saved as ServerResponse, "PUT", "/api/btw/state/sess-1", ctx);
		expect(saved.statusCode).toBe(200);
		expect(saved.body()).toEqual(state);

		const loaded = fakeRes();
		await handleBtwRoutes(fakeReq({}), loaded as ServerResponse, "GET", "/api/btw/state/sess-1", ctx);
		expect(loaded.body()).toEqual(state);
	});

	it("rejects malformed state payloads", async () => {
		const res = fakeRes();
		await handleBtwRoutes(fakeReq({ session: {}, window: {} }), res as ServerResponse, "PUT", "/api/btw/state/sess-1", ctx);
		expect(res.statusCode).toBe(400);
	});

	it("answers a side question with the digest and thread", async () => {
		mockedComplete.mockResolvedValue("词法作用域决定的。");
		const res = fakeRes();
		const handled = await handleBtwRoutes(fakeReq({
			sessionId: "sess-1",
			question: "那自由变量呢？",
			thread: [{ question: "什么是闭包？", answer: "闭包是…" }],
		}), res as ServerResponse, "POST", "/api/btw/ask", ctx);
		expect(handled).toBe(true);
		expect(res.statusCode).toBe(200);
		expect(res.body()).toEqual({ answer: "词法作用域决定的。" });
		const input = mockedComplete.mock.calls[0][0];
		expect(input.question).toBe("那自由变量呢？");
		expect(input.thread).toEqual([{ question: "什么是闭包？", answer: "闭包是…" }]);
		expect(input.contextDigest).toContain("什么是闭包？");
		expect(input.signal).toBeInstanceOf(AbortSignal);
	});

	it("does not write a response after the client aborts", async () => {
		mockedComplete.mockImplementation(({ signal }) => new Promise<string>((resolve) => {
			signal?.addEventListener("abort", () => resolve(""), { once: true });
		}));
		const req = fakeReq({ sessionId: "sess-1", question: "q" });
		const res = fakeRes();
		const handled = handleBtwRoutes(req, res as ServerResponse, "POST", "/api/btw/ask", ctx);
		await vi.waitFor(() => expect(mockedComplete).toHaveBeenCalled());
		req.emit("aborted");
		await expect(handled).resolves.toBe(true);
		expect(res.statusCode).toBe(0);
	});

	it("rejects malformed bodies with 400", async () => {
		for (const payload of [
			{},
			{ sessionId: "sess-1" },
			{ sessionId: "sess-1", question: "   " },
			{ sessionId: "sess-1", question: "q", thread: "nope" },
			{ sessionId: "sess-1", question: "q", thread: [{ question: "q" }] },
			{ sessionId: "sess-1", question: "x".repeat(4001) },
		]) {
			const res = fakeRes();
			await handleBtwRoutes(fakeReq(payload), res as ServerResponse, "POST", "/api/btw/ask", ctx);
			expect(res.statusCode).toBe(400);
		}
		expect(mockedComplete).not.toHaveBeenCalled();
	});

	it("returns 404 for an unknown session", async () => {
		const res = fakeRes();
		await handleBtwRoutes(fakeReq({ sessionId: "missing", question: "q" }), res as ServerResponse, "POST", "/api/btw/ask", ctx);
		expect(res.statusCode).toBe(404);
		expect(mockedComplete).not.toHaveBeenCalled();
	});

	it("returns 502 when the side completion fails", async () => {
		mockedComplete.mockResolvedValue("");
		const res = fakeRes();
		await handleBtwRoutes(fakeReq({ sessionId: "sess-1", question: "q" }), res as ServerResponse, "POST", "/api/btw/ask", ctx);
		expect(res.statusCode).toBe(502);
	});

	it("supports __global__ side questions with local model and thinking level overrides", async () => {
		mockedComplete.mockResolvedValue({
			answer: "全局回答",
			startedAt: "2026-12-02T00:00:00Z",
			finishedAt: "2026-12-02T00:00:01Z",
		});
		const stateRes = fakeRes();
		await handleBtwRoutes(fakeReq({}), stateRes as ServerResponse, "GET", "/api/btw/state/__global__", ctx);
		expect(stateRes.statusCode).toBe(200);

		const askRes = fakeRes();
		await handleBtwRoutes(fakeReq({
			sessionId: "__global__",
			question: "你好",
			thread: [],
			investigate: true,
			modelOverride: { provider: "google", id: "gemini-2.5-pro" },
			thinkingLevelOverride: "high",
		}), askRes as ServerResponse, "POST", "/api/btw/ask", ctx);
		expect(askRes.statusCode).toBe(200);
		expect(askRes.body()).toMatchObject({ answer: "全局回答" });
		expect(mockedComplete).toHaveBeenCalledWith(expect.objectContaining({
			question: "你好",
			modelOverride: { provider: "google", id: "gemini-2.5-pro" },
			thinkingLevelOverride: "high",
		}));
	});
});

describe("handleBtwRoutes /api/btw/ask/stream", () => {
	function fakeSseRes(): ServerResponse & {
		statusCode: number;
		headers: Record<string, string>;
		chunks: string[];
		events: Array<Record<string, unknown>>;
		writableEnded: boolean;
	} {
		const chunks: string[] = [];
		const listeners = new Map<string, Array<(...args: unknown[]) => void>>();
		const res = {
			statusCode: 0,
			headers: {} as Record<string, string>,
			chunks,
			writableEnded: false,
			writeHead(status: number, headers?: Record<string, string>) {
				res.statusCode = status;
				if (headers) res.headers = headers;
				return res;
			},
			write(chunk: string) {
				chunks.push(chunk);
				return true;
			},
			end(chunk?: string) {
				if (chunk) chunks.push(chunk);
				res.writableEnded = true;
				return res;
			},
			on(event: string, fn: (...args: unknown[]) => void) {
				listeners.set(event, [...(listeners.get(event) ?? []), fn]);
				return res;
			},
			once(event: string, fn: (...args: unknown[]) => void) {
				return res.on(event, fn);
			},
			removeListener(event: string, fn: (...args: unknown[]) => void) {
				listeners.set(event, (listeners.get(event) ?? []).filter((f) => f !== fn));
				return res;
			},
			get events() {
				return chunks
					.join("")
					.split("\n")
					.filter((line) => line.startsWith("data: ") && line.slice(6).trim() !== "[DONE]")
					.map((line) => JSON.parse(line.slice(6).trim()) as Record<string, unknown>);
			},
		} as unknown as ServerResponse & {
			statusCode: number;
			headers: Record<string, string>;
			chunks: string[];
			events: Array<Record<string, unknown>>;
			writableEnded: boolean;
		};
		return res;
	}

	it("streams thinking and text deltas as SSE events and ends with done + [DONE]", async () => {
		mockedStream.mockImplementation(async (input) => {
			input.onThinkingDelta?.("先想一下");
			input.onTextDelta?.("闭包");
			input.onTextDelta?.("是函数。");
			return {
				answer: "闭包是函数。",
				thinking: "先想一下",
				startedAt: "2026-12-03T00:00:00Z",
				finishedAt: "2026-12-03T00:00:01Z",
			};
		});
		const res = fakeSseRes();
		await handleBtwRoutes(fakeReq({
			sessionId: "sess-1",
			question: "什么是闭包？",
			thread: [],
		}), res as ServerResponse, "POST", "/api/btw/ask/stream", ctx);

		expect(res.statusCode).toBe(200);
		expect(res.headers["Content-Type"]).toBe("text/event-stream");
		expect(res.writableEnded).toBe(true);
		expect(res.chunks.join("")).toContain("data: [DONE]\n\n");
		expect(res.events.map((e) => e.type)).toEqual([
			"start",
			"thinking_delta",
			"text_delta",
			"text_delta",
			"done",
		]);
		expect(res.events.at(-1)).toMatchObject({
			type: "done",
			answer: "闭包是函数。",
			thinking: "先想一下",
		});
	});

	it("returns JSON 400 before opening SSE when payload is invalid", async () => {
		const res = fakeRes();
		await handleBtwRoutes(fakeReq({ sessionId: "sess-1", question: "   " }), res as ServerResponse, "POST", "/api/btw/ask/stream", ctx);
		expect(res.statusCode).toBe(400);
		expect(mockedStream).not.toHaveBeenCalled();
	});

	it("emits an error SSE event when streaming returns empty answer", async () => {
		mockedStream.mockResolvedValue({
			answer: "",
			startedAt: "2026-12-03T00:00:00Z",
			finishedAt: "2026-12-03T00:00:01Z",
		});
		const res = fakeSseRes();
		await handleBtwRoutes(fakeReq({
			sessionId: "sess-1",
			question: "测试失败",
			thread: [],
		}), res as ServerResponse, "POST", "/api/btw/ask/stream", ctx);

		expect(res.statusCode).toBe(200);
		expect(res.events.at(-1)).toMatchObject({ type: "error" });
		expect(res.chunks.join("")).toContain("data: [DONE]\n\n");
	});
});

describe("handleBtwRoutes /api/btw/bring-back", () => {
	it("appends the confirmed Q/A as a session notification", async () => {
		mockedAppend.mockResolvedValue(undefined);
		const res = fakeRes();
		await handleBtwRoutes(fakeReq({
			sessionId: "sess-1",
			question: "什么是闭包？",
			answer: "闭包是…",
		}), res as ServerResponse, "POST", "/api/btw/bring-back", ctx);
		expect(res.statusCode).toBe(200);
		expect(res.body()).toEqual({ ok: true });
		const [path, text] = mockedAppend.mock.calls[0];
		expect(path).toBe(sessionFile);
		expect(text).toContain("📌 旁注问答");
		expect(text).toContain("Q: 什么是闭包？");
		expect(text).toContain("A: 闭包是…");
	});

	it("returns 500 when the append fails", async () => {
		mockedAppend.mockRejectedValue(new Error("queue busy"));
		const res = fakeRes();
		await handleBtwRoutes(fakeReq({ sessionId: "sess-1", question: "q", answer: "a" }), res as ServerResponse, "POST", "/api/btw/bring-back", ctx);
		expect(res.statusCode).toBe(500);
	});

	it("uses session-scoped investigation prompt and anchorEntryId on /api/btw/ask", async () => {
		mockedComplete.mockResolvedValue("锚点处的回答。");
		ctx.parseSessionFile = () => ({
			messages: [
				{ role: "user", entryId: "u1", content: "什么是先验概率？" } as never,
				{ role: "assistant", entryId: "a1", content: "先验概率是观测前的信念。" } as never,
				{ role: "user", entryId: "u2", content: "后面讨论的线性代数" } as never,
			],
		});
		const res = fakeRes();
		await handleBtwRoutes(fakeReq({
			sessionId: "sess-1",
			question: "为什么需要共轭先验？",
			thread: [],
			investigate: true,
			anchorEntryId: "a1",
		}), res as ServerResponse, "POST", "/api/btw/ask", ctx);

		expect(res.statusCode).toBe(200);
		const input = mockedComplete.mock.calls[0][0];
		expect(input.contextDigest).toContain("先验概率是观测前的信念");
		expect(input.contextDigest).not.toContain("线性代数");
		expect(input.systemPromptOverride).toContain("当前学习会话内");
		expect(input.systemPromptOverride).not.toContain("工作台起始页");
	});

	it("routes /api/btw/bring-back through active AgentExecutor (worker-pool safe)", async () => {
		const appendViaExecutor = vi.fn(async () => {});
		const prevExecutor = getAgentExecutor();
		const fakeWorkerExecutor = {
			...new InProcessAgentExecutor(),
			mode: "worker-pool" as const,
			appendAssistantNotificationInSession: appendViaExecutor,
		} as unknown as AgentExecutor;
		setAgentExecutor(fakeWorkerExecutor);
		try {
			const res = fakeRes();
			await handleBtwRoutes(fakeReq({
				sessionId: "sess-1",
				question: "Worker 模式测试",
				answer: "通过 Executor 写入",
			}), res as ServerResponse, "POST", "/api/btw/bring-back", ctx);
			expect(res.statusCode).toBe(200);
			expect(appendViaExecutor).toHaveBeenCalledWith(
				sessionFile,
				expect.stringContaining("Worker 模式测试"),
				"btw",
			);
			expect(mockedAppend).not.toHaveBeenCalled();
		} finally {
			setAgentExecutor(prevExecutor);
		}
	});

	it("ignores unrelated routes", async () => {
		const res = fakeRes();
		expect(await handleBtwRoutes(fakeReq({}), res as ServerResponse, "GET", "/api/btw/ask", ctx)).toBe(false);
		expect(await handleBtwRoutes(fakeReq({}), res as ServerResponse, "POST", "/api/other", ctx)).toBe(false);
	});
});
