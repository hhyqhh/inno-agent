import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunRecordStore } from "../../terminal/run-record-store.js";
import type { TerminalSessionManager } from "../../terminal/terminal-session-manager.js";
import type { WorkspaceRegistry } from "../../workspace/workspace-registry.js";
import { handlePracticeRoutes } from "./practice.js";

const indexPageByPath = vi.fn(async () => {});

vi.mock("../../memory/l2/l2-memory.js", () => ({
	getL2Memory: () => ({ indexPageByPath }),
}));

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

describe("POST /api/runs/:id/archive L2 indexing", () => {
	let l2DataDir: string;

	beforeEach(() => {
		l2DataDir = mkdtempSync(join(tmpdir(), "inno-practice-l2-"));
		indexPageByPath.mockClear();
	});

	afterEach(() => {
		rmSync(l2DataDir, { recursive: true, force: true });
	});

	it("writes the archived run markdown, indexes it in L2 memory, and rebuilds wiki/index.md", async () => {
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
			workspaceRegistry: { getWorkspace: () => ({ id: "ws-1", name: "Physics" }) } as unknown as WorkspaceRegistry,
			l2DataDir,
			terminalManager: {} as TerminalSessionManager,
			runRecordStore: {
				get: (id: string) => (id === "run-abc" ? record : undefined),
				getOutputTail: () => "answer = 42",
			} as unknown as RunRecordStore,
		};

		const first = makeRes();
		expect(await handlePracticeRoutes(
			makeReq({ title: "Gravity Check", note: "verified" }),
			first.res,
			"POST",
			"/api/runs/run-abc/archive",
			ctx,
		)).toBe(true);
		expect(first.getStatus()).toBe(201);
		expect(first.getJson()).toEqual({
			path: "wiki/analysis/run-run-abc.md",
			title: "Gravity Check",
			runId: "run-abc",
		});

		const archivedMd = readFileSync(join(l2DataDir, "wiki", "analysis", "run-run-abc.md"), "utf-8");
		expect(archivedMd).toContain("Gravity Check");
		expect(archivedMd).toContain("answer = 42");
		expect(indexPageByPath).toHaveBeenCalledExactlyOnceWith("wiki/analysis/run-run-abc.md");

		const wikiIndex = readFileSync(join(l2DataDir, "wiki", "index.md"), "utf-8");
		expect(wikiIndex).toContain("Gravity Check");
		expect(wikiIndex).toContain("[[analysis/run-run-abc]]");

		// Archiving the same run a second time returns 409 without re-indexing.
		const duplicate = makeRes();
		await handlePracticeRoutes(makeReq({}), duplicate.res, "POST", "/api/runs/run-abc/archive", ctx);
		expect(duplicate.getStatus()).toBe(409);
		expect(indexPageByPath).toHaveBeenCalledTimes(1);
	});
});
