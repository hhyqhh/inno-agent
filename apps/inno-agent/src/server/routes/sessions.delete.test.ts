import { routeTestApp, requestJson } from "../http-test-helpers.js";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createIdleAgentExecutor, getAgentExecutor, setAgentExecutor, type AgentExecutor } from "../../agent/executor.js";
import { closeStateDb, openStateDb } from "../../storage/state-db.js";
import { btwSessionStatePath, btwStatePath, resetBtwStoreForTests, writeBtwState } from "../btw-store.js";
import { recordSessionTrace, resetTraceStoreForTests, traceMetadataPath, traceSessionPath } from "../trace-store.js";
import { flushAllJsonWrites } from "../../storage/file-store.js";
import { registerSessionsRoutes, type SessionsRouteContext } from "./sessions.js";

let dir: string;
let ctx: SessionsRouteContext;
let previousExecutor: AgentExecutor;

beforeEach(() => {
	vi.clearAllMocks();
	previousExecutor = getAgentExecutor();
	setAgentExecutor(createIdleAgentExecutor());
	resetTraceStoreForTests();
	resetBtwStoreForTests();
	dir = mkdtempSync(join(tmpdir(), "delete-session-route-"));
	mkdirSync(join(dir, "sessions"));
	writeFileSync(join(dir, "sessions", "s1.jsonl"), "");
	ctx = {
		dataDir: dir,
		sessionFileFromId: (_sessionDir: string, id: string) => join(dir, "sessions", id),
		deleteSessionTopic: vi.fn(),
		deleteSessionChannel: vi.fn(),
		deleteSessionArchiveAsync: vi.fn(async () => {}),
		updateSessionQuestionMetadata: vi.fn(async () => {}),
		deleteSessionOperations: vi.fn(),
		deleteSessionContextUsage: vi.fn(),
		workspaceRegistry: {
			getSessionWorkspaceIdAsync: vi.fn(async () => "w-1"),
			isOnlyTempSessionOwner: vi.fn(() => false),
			unbindSessionAsync: vi.fn(async () => {}),
			deleteWorkspaceAsync: vi.fn(async () => true),
		},
	} as unknown as SessionsRouteContext;
});

afterEach(async () => {
	await flushAllJsonWrites();
	resetTraceStoreForTests();
	resetBtwStoreForTests();
	setAgentExecutor(previousExecutor);
	closeStateDb(dir);
	rmSync(dir, { recursive: true, force: true });
});

async function deleteSessionRequest(id: string) {
	const app = routeTestApp((router) => registerSessionsRoutes(router, ctx));
	return requestJson(app, "DELETE", `/api/sessions/${id}`);
}

describe("DELETE /api/sessions/:id", () => {
	it("holds quiesce until all async cleanup steps finish, then resumes in finally", async () => {
		const executor = getAgentExecutor();
		const events: string[] = [];
		const quiesceSpy = vi.spyOn(executor, "quiesceSession").mockImplementation(async () => {
			events.push("quiesce");
			await createIdleAgentExecutor().quiesceSession("s1.jsonl");
		});
		const resumeSpy = vi.spyOn(executor, "resumeSession").mockImplementation((sid) => {
			events.push(`resume:${sid}`);
		});
		let quiescedDuringL3: boolean | undefined;
		let quiescedDuringUnbind: boolean | undefined;
		let quiescedDuringTempWorkspace: boolean | undefined;

		ctx.workspaceRegistry.isOnlyTempSessionOwner = vi.fn(() => true);
		ctx.workspaceRegistry.unbindSessionAsync = vi.fn(async () => {
			quiescedDuringUnbind = quiesceSpy.mock.calls.length === 1 && resumeSpy.mock.calls.length === 0;
			events.push("unbind");
		});
		ctx.workspaceRegistry.deleteWorkspaceAsync = vi.fn(async () => {
			quiescedDuringTempWorkspace = quiesceSpy.mock.calls.length === 1 && resumeSpy.mock.calls.length === 0;
			events.push("deleteTempWs");
			return true;
		});
		ctx.deleteSessionL3Index = vi.fn(async () => {
			await new Promise((r) => setTimeout(r, 15));
			quiescedDuringL3 = quiesceSpy.mock.calls.length === 1 && resumeSpy.mock.calls.length === 0;
			events.push("deleteL3");
		});

		const res = await deleteSessionRequest("s1.jsonl");

		expect(res.status).toBe(200);
		expect(res.body).toEqual({ id: "s1.jsonl", deleted: true, newActiveId: null });
		expect(quiesceSpy).toHaveBeenCalledWith("s1.jsonl");
		expect(resumeSpy).toHaveBeenCalledWith("s1.jsonl");
		expect(quiescedDuringUnbind).toBe(true);
		expect(quiescedDuringL3).toBe(true);
		expect(quiescedDuringTempWorkspace).toBe(true);
		expect(events.at(-1)).toBe("resume:s1.jsonl");
		expect(executor.isSessionQuiesced("s1.jsonl")).toBe(false);
		expect(existsSync(join(dir, "sessions", "s1.jsonl"))).toBe(false);
		expect(readdirSync(join(dir, "sessions")).filter((f) => f.endsWith(".jsonl"))).toEqual([]);
	});

	it("isolates individual cleanup failures without skipping subsequent steps or resumeSession", async () => {
		const executor = getAgentExecutor();
		const resumeSpy = vi.spyOn(executor, "resumeSession");

		ctx.updateSessionQuestionMetadata = vi.fn(async () => {
			throw new Error("question disk lock failure");
		});
		ctx.deleteSessionL3Index = vi.fn(async () => {
			throw new Error("l3 memory db busy");
		});
		ctx.workspaceRegistry.isOnlyTempSessionOwner = vi.fn(() => true);

		const res = await deleteSessionRequest("s1.jsonl");

		expect(res.status).toBe(200);
		expect(res.body).toEqual({ id: "s1.jsonl", deleted: true, newActiveId: null });
		expect(ctx.deleteSessionTopic).toHaveBeenCalledWith("s1.jsonl");
		expect(ctx.deleteSessionChannel).toHaveBeenCalledWith("s1.jsonl");
		expect(ctx.deleteSessionArchiveAsync).toHaveBeenCalledWith("s1.jsonl");
		expect(ctx.deleteSessionOperations).toHaveBeenCalledWith("s1.jsonl");
		expect(ctx.deleteSessionContextUsage).toHaveBeenCalledWith("s1.jsonl");
		expect(ctx.workspaceRegistry.unbindSessionAsync).toHaveBeenCalledWith("s1.jsonl");
		expect(ctx.workspaceRegistry.deleteWorkspaceAsync).toHaveBeenCalledWith("w-1", { removeFiles: true });
		expect(resumeSpy).toHaveBeenCalledWith("s1.jsonl");
		expect(executor.isSessionQuiesced("s1.jsonl")).toBe(false);
	});

	it("clears all StateDb session tables atomically plus trace/btw shards & legacy entries without touching sibling sessions", async () => {
		writeFileSync(join(dir, "sessions", "s2.jsonl"), "");
		recordSessionTrace(dir, "s1.jsonl", { assistantIndex: 0, events: [] });
		recordSessionTrace(dir, "s2.jsonl", { assistantIndex: 0, events: [] });
		writeBtwState(dir, "s1.jsonl", {
			session: { nextTabNumber: 2, activeTabId: "t1", tabs: [{ id: "t1", number: 1, draft: "", scrollTop: 0, exchanges: [] }] },
			window: { x: 0, y: 0, width: 520, height: 420 },
			windowInitialized: false,
			minimized: false,
		});
		writeBtwState(dir, "s2.jsonl", {
			session: { nextTabNumber: 2, activeTabId: "t2", tabs: [{ id: "t2", number: 1, draft: "", scrollTop: 0, exchanges: [] }] },
			window: { x: 0, y: 0, width: 520, height: 420 },
			windowInitialized: false,
			minimized: false,
		});
		await flushAllJsonWrites();
		writeFileSync(traceMetadataPath(dir), JSON.stringify({
			"s1.jsonl": [{ assistantIndex: 0, events: [] }],
			"s2.jsonl": [{ assistantIndex: 0, events: [] }],
		}));
		writeFileSync(btwStatePath(dir), JSON.stringify({
			version: 1,
			window: { x: 0, y: 0, width: 520, height: 420 },
			windowInitialized: false,
			minimized: false,
			docked: false,
			sessions: {
				"s1.jsonl": { nextTabNumber: 2, activeTabId: "t1", tabs: [{ id: "t1", number: 1, draft: "", scrollTop: 0, exchanges: [] }] },
				"s2.jsonl": { nextTabNumber: 2, activeTabId: "t2", tabs: [{ id: "t2", number: 1, draft: "", scrollTop: 0, exchanges: [] }] },
			},
		}));

		const db = await openStateDb(dir);
		expect(db).not.toBeNull();
		if (!db) return;

		for (const sid of ["s1.jsonl", "s2.jsonl"]) {
			db.upsertSessionTopic(sid, { topic: `Topic ${sid}`, generated: false, updatedAt: "2026-01-01T00:00:00Z" });
			db.sessionExtras.appendAgentCommand(sid, { commandContent: "/recall", expandedContent: "exp" });
			db.sessionExtras.appendAttachment(sid, { promptContent: "p", attachmentsJson: "{}", timestamp: 1 });
			db.sessionExtras.setChatSession(`feishu:${sid}`, sid);
			db.upsertTurnCreated({
				turnId: `t-${sid}`,
				sessionId: sid,
				clientRequestId: `c-${sid}`,
				workspaceId: "w-1",
				createdAt: "2026-01-01T00:00:00Z",
				promptPreview: "hi",
			});
		}
		ctx.deleteSessionStateAtomic = (sessionId) => {
			db.deleteSessionStateAtomic(sessionId);
			return true;
		};

		const res = await deleteSessionRequest("s1.jsonl");
		expect(res.status).toBe(200);

		expect(existsSync(join(dir, "sessions", "s1.jsonl"))).toBe(false);
		expect(existsSync(traceSessionPath(dir, "s1.jsonl"))).toBe(false);
		expect(existsSync(btwSessionStatePath(dir, "s1.jsonl"))).toBe(false);
		expect(db.getAllSessionTopics()["s1.jsonl"]).toBeUndefined();
		expect(db.sessionExtras.listAgentCommands("s1.jsonl")).toEqual([]);
		expect(db.sessionExtras.listAttachments("s1.jsonl")).toEqual([]);
		expect(db.sessionExtras.getChatSession("feishu:s1.jsonl")).toBeNull();
		expect(db.getTurn("t-s1.jsonl")).toBeNull();

		// Legacy JSON shims also had s1 removed while preserving s2.
		expect(JSON.parse(readFileSync(traceMetadataPath(dir), "utf-8"))).toHaveProperty("s2.jsonl");
		expect(JSON.parse(readFileSync(traceMetadataPath(dir), "utf-8"))).not.toHaveProperty("s1.jsonl");
		expect(JSON.parse(readFileSync(btwStatePath(dir), "utf-8")).sessions).toHaveProperty("s2.jsonl");
		expect(JSON.parse(readFileSync(btwStatePath(dir), "utf-8")).sessions).not.toHaveProperty("s1.jsonl");

		// Sibling session state stays intact across SQLite & shard files.
		expect(existsSync(join(dir, "sessions", "s2.jsonl"))).toBe(true);
		expect(existsSync(traceSessionPath(dir, "s2.jsonl"))).toBe(true);
		expect(existsSync(btwSessionStatePath(dir, "s2.jsonl"))).toBe(true);
		expect(db.getAllSessionTopics()["s2.jsonl"]?.topic).toBe("Topic s2.jsonl");
		expect(db.sessionExtras.listAgentCommands("s2.jsonl")).toHaveLength(1);
		expect(db.sessionExtras.getChatSession("feishu:s2.jsonl")).toBe("s2.jsonl");
		expect(db.getTurn("t-s2.jsonl")?.sessionId).toBe("s2.jsonl");
	});

	it("returns 404 when the session file does not exist", async () => {
		const res = await deleteSessionRequest("missing.jsonl");
		expect(res.status).toBe(404);
	});
});
