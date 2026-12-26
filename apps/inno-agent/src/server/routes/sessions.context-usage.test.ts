import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleSessionsRoutes, type SessionsRouteContext } from "./sessions.js";
import { getSession, getCurrentSessionId } from "../../agent/pi-runner.js";
import { getAgentExecutor, InProcessAgentExecutor, setAgentExecutor, type AgentExecutor } from "../../agent/executor.js";
vi.mock("../../agent/pi-runner.js", () => ({
	getSession: vi.fn(), getCurrentSessionId: vi.fn(), applyWorkspaceCwd: vi.fn(),
	branchSessionBeforeUserMessage: vi.fn(), detachActiveSession: vi.fn(), SessionEditError: class extends Error {}, switchSessionFile: vi.fn(),
}));
let dir: string;
let ctx: SessionsRouteContext;
let previousExecutor: AgentExecutor;
beforeEach(() => {
	vi.clearAllMocks();
	previousExecutor = getAgentExecutor();
	setAgentExecutor(new InProcessAgentExecutor());
	dir = mkdtempSync(join(tmpdir(), "context-usage-route-"));
	mkdirSync(join(dir, "sessions"));
	writeFileSync(join(dir, "sessions", "s1.jsonl"), "");
	ctx = { dataDir: dir, sessionFileFromId: (_dir: string, id: string) => id === "s1.jsonl" ? join(dir, "sessions", id) : null } as SessionsRouteContext;
	vi.mocked(getCurrentSessionId).mockReturnValue("s1.jsonl");
	vi.mocked(getSession).mockReturnValue({
		getContextUsage: () => ({ tokens: null, percent: null, contextWindow: 1000 }),
	} as never);
});
afterEach(() => {
	setAgentExecutor(previousExecutor);
	rmSync(dir, { recursive: true, force: true });
});
async function request(id: string) {
	let body = "";
	const res = { statusCode: 0, setHeader: vi.fn(), writeHead(code: number) { this.statusCode = code; }, end(chunk: string) { body = chunk; } };
	const handled = await handleSessionsRoutes({} as IncomingMessage, res as unknown as ServerResponse, "GET", `/api/sessions/${id}/context-usage`, ctx);
	return { ...res, handled, data: JSON.parse(body) };
}
describe("GET session context usage", () => {
	it("returns a no-store, session-scoped payload", async () => {
		const res = await request("s1.jsonl");
		expect(res.handled).toBe(true);
		expect(res.statusCode).toBe(200);
		expect(res.data).toMatchObject({ sessionId: "s1.jsonl", status: "pending", tokens: null });
		expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
	});
	it("never reads another session's live runtime", async () => {
		vi.mocked(getCurrentSessionId).mockReturnValue("other.jsonl");
		const res = await request("s1.jsonl");
		expect(res.data.status).toBe("inactive");
		expect(res.data.tokens).toBeNull();
		expect(getSession).not.toHaveBeenCalled();
	});
	it("rejects nonexistent sessions", async () => {
		expect((await request("missing.jsonl")).statusCode).toBe(404);
		expect(getSession).not.toHaveBeenCalled();
	});

	it("worker-pool mode checks memory cache -> persisted snapshot -> on-demand inspection -> inactive", async () => {
		const sample = {
			sessionId: "s1.jsonl",
			status: "ready" as const,
			source: "sdk" as const,
			tokens: 2048,
			contextWindow: 64000,
			percent: 3.2,
			breakdown: [{ id: "messages" as const, tokens: 2048, percent: 3.2 }],
		};
		const getCached = vi.fn().mockReturnValue(null);
		const seedCached = vi.fn();
		const inspect = vi.fn().mockResolvedValue(null);
		setAgentExecutor({
			mode: "worker-pool",
			getSessionContextUsage: getCached,
			seedSessionContextUsage: seedCached,
			inspectSessionContextUsage: inspect,
		} as unknown as AgentExecutor);

		const readPersisted = vi.fn().mockReturnValue(sample);
		ctx.readSessionContextUsage = readPersisted;
		ctx.getCurrentModelKey = () => "deepseek:v4";

		// 1. Persisted snapshot hits after restart (memory empty): seeds memory and skips worker inspection.
		const fromDisk = await request("s1.jsonl");
		expect(fromDisk.data).toEqual(sample);
		expect(readPersisted).toHaveBeenCalledWith("s1.jsonl", "deepseek:v4");
		expect(seedCached).toHaveBeenCalledWith("s1.jsonl", sample, "deepseek:v4");
		expect(inspect).not.toHaveBeenCalled();

		// 2. When both memory and persisted store miss, falls back to on-demand worker inspection.
		readPersisted.mockReturnValue(null);
		const inspectedPayload = { ...sample, tokens: 3072, percent: 4.8 };
		inspect.mockResolvedValueOnce(inspectedPayload);
		const fromWorker = await request("s1.jsonl");
		expect(fromWorker.data).toEqual(inspectedPayload);
		expect(inspect).toHaveBeenCalledWith("s1.jsonl", join(dir, "sessions", "s1.jsonl"), expect.any(Object));

		// 3. When all three miss (e.g. worker pool busy), falls back to inactive.
		inspect.mockResolvedValueOnce(null);
		const fallback = await request("s1.jsonl");
		expect(fallback.data.status).toBe("inactive");
	});
});
