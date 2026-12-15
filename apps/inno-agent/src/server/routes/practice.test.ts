import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, expect, it, vi } from "vitest";
import type { RunRecordStore } from "../../terminal/run-record-store.js";
import type { TerminalSessionManager } from "../../terminal/terminal-session-manager.js";
import type { WorkspaceRegistry } from "../../workspace/workspace-registry.js";
import { handlePracticeRoutes } from "./practice.js";

function makeReq(body: unknown): IncomingMessage {
	const req = Readable.from([Buffer.from(JSON.stringify(body))]) as IncomingMessage;
	req.headers = {};
	return req;
}

function makeRes() {
	let status = 0;
	let body = "";
	const res = {
		writeHead: vi.fn((code: number) => { status = code; }),
		end: vi.fn((chunk?: string) => { body = chunk ?? ""; }),
	} as unknown as ServerResponse;
	return { res, getStatus: () => status, getJson: () => (body ? JSON.parse(body) : null) };
}

describe("terminal & runs routes", () => {
	it("creates terminal sessions and reads run record tails", async () => {
		const record = {
			id: "run-abc",
			sessionId: "s1.jsonl",
			workspaceId: "ws-1",
			command: "python3 solve.py",
			cwd: "/tmp/ws",
			sourceFile: "solve.py",
			startedAt: "2026-10-01T00:00:00.000Z",
			endedAt: "2026-10-01T00:00:01.000Z",
			exitCode: 0,
		};
		const ctx = {
			workspaceRegistry: {
				getSessionWorkspaceId: () => "ws-1",
			} as unknown as WorkspaceRegistry,
			terminalManager: {
				create: vi.fn(() => ({ id: "term-1", sessionId: "s1.jsonl", workspaceId: "ws-1", cwd: "/tmp/ws" })),
				close: vi.fn(),
			} as unknown as TerminalSessionManager,
			runRecordStore: {
				listForSession: () => [record],
				get: (id: string) => (id === "run-abc" ? record : undefined),
				getOutputTail: () => "answer = 42",
			} as unknown as RunRecordStore,
		};

		const createRes = makeRes();
		expect(await handlePracticeRoutes(makeReq({ sessionId: "s1.jsonl" }), createRes.res, "POST", "/api/terminal/sessions", ctx)).toBe(true);
		expect(createRes.getStatus()).toBe(201);
		expect(createRes.getJson()).toMatchObject({ id: "term-1", workspaceId: "ws-1", status: "ready" });

		const detailRes = makeRes();
		expect(await handlePracticeRoutes(makeReq({}), detailRes.res, "GET", "/api/runs/run-abc", ctx)).toBe(true);
		expect(detailRes.getStatus()).toBe(200);
		expect(detailRes.getJson()).toMatchObject({ id: "run-abc", outputTail: "answer = 42" });
	});
});
