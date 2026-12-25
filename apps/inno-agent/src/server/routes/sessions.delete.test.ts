import { routeTestApp, requestJson } from "../http-test-helpers.js";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerSessionsRoutes, type SessionsRouteContext } from "./sessions.js";
import { detachActiveSession, getCurrentSessionId } from "../../agent/pi-runner.js";

vi.mock("../../agent/pi-runner.js", () => ({
	getSession: vi.fn(),
	getCurrentSessionId: vi.fn(),
	getActivePromptToken: vi.fn(() => null),
	createEmptySessionFile: vi.fn(),
	detachActiveSession: vi.fn(async () => {}),
	branchSessionBeforeUserMessage: vi.fn(),
	SessionEditError: class extends Error {},
	switchSessionFile: vi.fn(),
}));

let dir: string;
let ctx: SessionsRouteContext;

beforeEach(() => {
	vi.clearAllMocks();
	dir = mkdtempSync(join(tmpdir(), "delete-session-route-"));
	mkdirSync(join(dir, "sessions"));
	writeFileSync(join(dir, "sessions", "s1.jsonl"), "");
	ctx = {
		dataDir: dir,
		sessionFileFromId: (_sessionDir: string, id: string) => join(dir, "sessions", id),
		releaseQueueFromQuestionBlockedTurn: vi.fn(),
		runQueueOpWithTimeout: vi.fn(async (signal, op) => op(signal)),
		deleteSessionTopic: vi.fn(),
		deleteSessionChannel: vi.fn(),
		updateSessionQuestionMetadata: vi.fn(async () => {}),
		workspaceRegistry: {
			getSessionWorkspaceId: vi.fn(() => null),
			isOnlyTempSessionOwner: vi.fn(() => false),
			unbindSession: vi.fn(),
			deleteWorkspaceAsync: vi.fn(),
		},
	} as unknown as SessionsRouteContext;
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function deleteSessionRequest(id: string) {
	const app = routeTestApp((router) => registerSessionsRoutes(router, ctx));
	return requestJson(app, "DELETE", `/api/sessions/${id}`);
}

describe("DELETE /api/sessions/:id", () => {
	it("preserves the active session file when the queue times out", async () => {
		vi.mocked(getCurrentSessionId).mockReturnValue("s1.jsonl");
		ctx.runQueueOpWithTimeout = async () => null;
		expect(await deleteSessionRequest("s1.jsonl")).toEqual({ status: 409, body: { error: "session_busy" } });
		expect(existsSync(join(dir, "sessions", "s1.jsonl"))).toBe(true);
		expect(ctx.workspaceRegistry.unbindSession).not.toHaveBeenCalled();
	});

	it("detaches the active runtime without creating a replacement session file and returns newActiveId: null", async () => {
		vi.mocked(getCurrentSessionId).mockReturnValue("s1.jsonl");

		const res = await deleteSessionRequest("s1.jsonl");

		expect(res.status).toBe(200);
		expect(res.body).toEqual({ id: "s1.jsonl", deleted: true, newActiveId: null });
		expect(detachActiveSession).toHaveBeenCalledTimes(1);
		expect(existsSync(join(dir, "sessions", "s1.jsonl"))).toBe(false);
		expect(readdirSync(join(dir, "sessions")).filter((f) => f.endsWith(".jsonl"))).toEqual([]);
	});

	it("does not detach the runtime when deleting a non-active session", async () => {
		vi.mocked(getCurrentSessionId).mockReturnValue("other.jsonl");

		const res = await deleteSessionRequest("s1.jsonl");

		expect(res.status).toBe(200);
		expect(res.body).toEqual({ id: "s1.jsonl", deleted: true, newActiveId: null });
		expect(detachActiveSession).not.toHaveBeenCalled();
		expect(existsSync(join(dir, "sessions", "s1.jsonl"))).toBe(false);
	});
});
