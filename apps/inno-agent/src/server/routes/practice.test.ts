import { routeTestApp, requestJson } from "../http-test-helpers.js";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunRecordStore } from "../../terminal/run-record-store.js";
import type { TerminalSessionManager } from "../../terminal/terminal-session-manager.js";
import type { WorkspaceRegistry } from "../../workspace/workspace-registry.js";
import { registerPracticeRoutes } from "./practice.js";

const indexPageByPath = vi.fn(async () => {});

vi.mock("../../memory/l2/l2-memory.js", () => ({
	getL2Memory: () => ({ indexPageByPath }),
}));

describe("POST /api/runs/:id/archive L2 indexing", () => {
	let l2DataDir: string;

	beforeEach(() => {
		l2DataDir = mkdtempSync(join(tmpdir(), "inno-practice-l2-"));
		indexPageByPath.mockClear();
	});

	afterEach(() => {
		rmSync(l2DataDir, { recursive: true, force: true });
	});

	it("requires a session query and decodes terminal and run IDs only once", async () => {
		const close = vi.fn();
		const get = vi.fn().mockReturnValue(null);
		const app = routeTestApp((router) => registerPracticeRoutes(router, {
			l2DataDir,
			terminalManager: { close } as unknown as TerminalSessionManager,
			runRecordStore: { get } as unknown as RunRecordStore,
			workspaceRegistry: {} as WorkspaceRegistry,
		}));
		expect(await requestJson(app, "GET", "/api/runs")).toEqual({ status: 400, body: { error: "Missing sessionId" } });
		expect((await requestJson(app, "POST", "/api/terminal/sessions/a%252Fb/close")).status).toBe(200);
		expect(close).toHaveBeenCalledExactlyOnceWith("a%2Fb");
		await requestJson(app, "GET", "/api/runs/a%252Fb?lines=5");
		await requestJson(app, "POST", "/api/runs/a%252Fb/archive");
		expect((await requestJson(app, "GET", "/api/runs/bad%")).status).toBe(400);
		expect(get.mock.calls).toEqual([["a%2Fb"], ["a%2Fb"]]);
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
			workspaceRegistry: { getWorkspaceAsync: async () => ({ id: "ws-1", name: "Physics" }) } as unknown as WorkspaceRegistry,
			l2DataDir,
			terminalManager: {} as TerminalSessionManager,
			runRecordStore: {
				get: (id: string) => (id === "run-abc" ? record : undefined),
				getOutputTail: () => "answer = 42",
			} as unknown as RunRecordStore,
		};

		const app = routeTestApp((router) => registerPracticeRoutes(router, ctx));
		const submissions = await Promise.all(Array.from({ length: 4 }, () =>
			requestJson(app, "POST", "/api/runs/run-abc/archive", { title: "Gravity Check", note: "verified" })));
		expect(submissions.map((response) => response.status).sort()).toEqual([201, 409, 409, 409]);
		const first = submissions.find((response) => response.status === 201)!;
		expect(first.status).toBe(201);
		expect(first.body).toEqual({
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
		const duplicate = await requestJson(app, "POST", "/api/runs/run-abc/archive", {});
		expect(duplicate.status).toBe(409);
		expect(indexPageByPath).toHaveBeenCalledTimes(1);
	});

	it("validates terminal session cols and rows bounds", async () => {
		const createAsync = vi.fn(async (opts: { sessionId: string; workspaceId: string }) => ({
			id: "term-1",
			sessionId: opts.sessionId,
			workspaceId: opts.workspaceId,
			cwd: "/tmp/ws",
		}));
		const app = routeTestApp((router) => registerPracticeRoutes(router, {
			l2DataDir,
			terminalManager: { createAsync } as unknown as TerminalSessionManager,
			runRecordStore: {} as RunRecordStore,
			workspaceRegistry: { getSessionWorkspaceIdAsync: async () => "ws-1" } as unknown as WorkspaceRegistry,
		}));

		for (const invalid of [
			{ sessionId: "s1", cols: 0, rows: 24 },
			{ sessionId: "s1", cols: 501, rows: 24 },
			{ sessionId: "s1", cols: 80.5, rows: 24 },
			{ sessionId: "s1", cols: 80, rows: 0 },
			{ sessionId: "s1", cols: 80, rows: 201 },
		]) {
			const res = await requestJson(app, "POST", "/api/terminal/sessions", invalid);
			expect(res.status).toBe(400);
		}
		expect(createAsync).not.toHaveBeenCalled();

		const ok = await requestJson(app, "POST", "/api/terminal/sessions", { sessionId: "s1", cols: 120, rows: 30 });
		expect(ok.status).toBe(201);
		expect(createAsync).toHaveBeenCalledWith(expect.objectContaining({ cols: 120, rows: 30 }));
	});
});
