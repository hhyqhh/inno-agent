import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleSessionsRoutes, type SessionsRouteContext } from "./sessions.js";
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
		runQueueOpWithTimeout: vi.fn(async (_req, _res, op) => op(new AbortController().signal)),
		deleteSessionTopic: vi.fn(),
		deleteSessionChannel: vi.fn(),
		updateSessionQuestionMetadata: vi.fn(async () => {}),
		workspaceRegistry: {
			getSessionWorkspaceId: vi.fn(() => null),
			isOnlyTempSessionOwner: vi.fn(() => false),
			unbindSession: vi.fn(),
			deleteWorkspace: vi.fn(),
		},
	} as unknown as SessionsRouteContext;
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function deleteSessionRequest(id: string) {
	let body = "";
	const res = {
		statusCode: 0,
		setHeader: vi.fn(),
		writeHead(code: number) { this.statusCode = code; },
		end(chunk: string) { body = chunk; },
	};
	const handled = await handleSessionsRoutes(
		{} as IncomingMessage,
		res as unknown as ServerResponse,
		"DELETE",
		`/api/sessions/${id}`,
		ctx,
	);
	return { ...res, handled, data: body ? JSON.parse(body) : null };
}

describe("DELETE /api/sessions/:id", () => {
	it("detaches the active runtime without creating a replacement session file and returns newActiveId: null", async () => {
		vi.mocked(getCurrentSessionId).mockReturnValue("s1.jsonl");

		const res = await deleteSessionRequest("s1.jsonl");

		expect(res.handled).toBe(true);
		expect(res.statusCode).toBe(200);
		expect(res.data).toEqual({ id: "s1.jsonl", deleted: true, newActiveId: null });
		expect(detachActiveSession).toHaveBeenCalledTimes(1);
		expect(existsSync(join(dir, "sessions", "s1.jsonl"))).toBe(false);
		expect(readdirSync(join(dir, "sessions")).filter((f) => f.endsWith(".jsonl"))).toEqual([]);
	});

	it("does not detach the runtime when deleting a non-active session", async () => {
		vi.mocked(getCurrentSessionId).mockReturnValue("other.jsonl");

		const res = await deleteSessionRequest("s1.jsonl");

		expect(res.handled).toBe(true);
		expect(res.statusCode).toBe(200);
		expect(res.data).toEqual({ id: "s1.jsonl", deleted: true, newActiveId: null });
		expect(detachActiveSession).not.toHaveBeenCalled();
		expect(existsSync(join(dir, "sessions", "s1.jsonl"))).toBe(false);
	});
});
