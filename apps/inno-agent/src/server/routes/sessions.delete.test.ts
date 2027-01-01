import { routeTestApp, requestJson } from "../http-test-helpers.js";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createIdleAgentExecutor, getAgentExecutor, setAgentExecutor, type AgentExecutor } from "../../agent/executor.js";
import { registerSessionsRoutes, type SessionsRouteContext } from "./sessions.js";

let dir: string;
let ctx: SessionsRouteContext;
let previousExecutor: AgentExecutor;

beforeEach(() => {
	vi.clearAllMocks();
	previousExecutor = getAgentExecutor();
	setAgentExecutor(createIdleAgentExecutor());
	dir = mkdtempSync(join(tmpdir(), "delete-session-route-"));
	mkdirSync(join(dir, "sessions"));
	writeFileSync(join(dir, "sessions", "s1.jsonl"), "");
	ctx = {
		dataDir: dir,
		sessionFileFromId: (_sessionDir: string, id: string) => join(dir, "sessions", id),
		deleteSessionTopic: vi.fn(),
		deleteSessionChannel: vi.fn(),
		updateSessionQuestionMetadata: vi.fn(async () => {}),
		workspaceRegistry: {
			getSessionWorkspaceIdAsync: vi.fn(async () => null),
			isOnlyTempSessionOwner: vi.fn(() => false),
			unbindSessionAsync: vi.fn(async () => {}),
			deleteWorkspaceAsync: vi.fn(async () => true),
		},
	} as unknown as SessionsRouteContext;
});

afterEach(() => {
	setAgentExecutor(previousExecutor);
	rmSync(dir, { recursive: true, force: true });
});

async function deleteSessionRequest(id: string) {
	const app = routeTestApp((router) => registerSessionsRoutes(router, ctx));
	return requestJson(app, "DELETE", `/api/sessions/${id}`);
}

describe("DELETE /api/sessions/:id", () => {
	it("quiesces and resumes the session executor while deleting without creating a replacement file", async () => {
		const executor = getAgentExecutor();
		const quiesceSpy = vi.spyOn(executor, "quiesceSession");
		const resumeSpy = vi.spyOn(executor, "resumeSession");
		const deleteL3Spy = vi.fn(async () => {});
		ctx.deleteSessionL3Index = deleteL3Spy;

		const res = await deleteSessionRequest("s1.jsonl");

		expect(res.status).toBe(200);
		expect(res.body).toEqual({ id: "s1.jsonl", deleted: true, newActiveId: null });
		expect(quiesceSpy).toHaveBeenCalledWith("s1.jsonl");
		expect(resumeSpy).toHaveBeenCalledWith("s1.jsonl");
		expect(deleteL3Spy).toHaveBeenCalledWith("s1.jsonl");
		expect(executor.isSessionQuiesced("s1.jsonl")).toBe(false);
		expect(existsSync(join(dir, "sessions", "s1.jsonl"))).toBe(false);
		expect(readdirSync(join(dir, "sessions")).filter((f) => f.endsWith(".jsonl"))).toEqual([]);
	});

	it("returns 404 when the session file does not exist", async () => {
		const res = await deleteSessionRequest("missing.jsonl");
		expect(res.status).toBe(404);
	});
});
