import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HttpError, readBody } from "../http-helpers.js";
import { requestJson, routeTestApp } from "../http-test-helpers.js";
import { createEmptySessionFile, getCurrentSessionId } from "../../agent/pi-runner.js";
import { exportShowcaseCase } from "../../showcase/case-exporter.js";
import { registerSessionsRoutes, type SessionsRouteContext } from "./sessions.js";

vi.mock("../http-helpers.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../http-helpers.js")>();
	return {
		...actual,
		readBody: vi.fn(actual.readBody),
	};
});

vi.mock("../../agent/pi-runner.js", () => ({
	getSession: vi.fn(),
	getCurrentSessionId: vi.fn(() => "new-session.jsonl"),
	getActivePromptToken: vi.fn(() => null),
	createEmptySessionFile: vi.fn(async () => "new-session.jsonl"),
	detachActiveSession: vi.fn(async () => {}),
	branchSessionBeforeUserMessage: vi.fn(),
	SessionEditError: class extends Error {},
	switchSessionFile: vi.fn(),
}));

vi.mock("../../showcase/case-exporter.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../showcase/case-exporter.js")>();
	return {
		...actual,
		exportShowcaseCase: vi.fn(() => {
			throw new Error("reached-after-body-parse");
		}),
	};
});

let dir: string;
let ctx: SessionsRouteContext;

beforeEach(async () => {
	vi.clearAllMocks();
	vi.mocked(getCurrentSessionId).mockReturnValue("new-session.jsonl");
	vi.mocked(createEmptySessionFile).mockResolvedValue("new-session.jsonl");
	dir = await mkdtemp(join(tmpdir(), "sessions-body-errors-"));
	await mkdir(join(dir, "sessions"));
	await writeFile(join(dir, "sessions", "s1.jsonl"), "");
	ctx = {
		dataDir: dir,
		parseSessionFile: vi.fn(() => null),
		sessionFileFromId: (_sessionDir: string, id: string) => join(dir, "sessions", id),
		recordCurrentSessionChannel: vi.fn(),
		workspaceRegistry: {
			getWorkspaceAsync: vi.fn(async () => null),
			bindSessionAsync: vi.fn(async () => true),
		},
	} as unknown as SessionsRouteContext;
});

afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

describe("sessions body parse error handling", () => {
	it.each(["/api/sessions", "/api/sessions/s1.jsonl/showcase-export"])("rejects non-object JSON on %s before any writes", async (path) => {
		const app = routeTestApp((router) => registerSessionsRoutes(router, ctx));
		for (const input of [null, [], false, 42, "text"]) {
			const result = await requestJson(app, "POST", path, input);
			expect(result).toMatchObject({ status: 400, body: { error: expect.stringContaining("Invalid request body") } });
		}
		expect(createEmptySessionFile).not.toHaveBeenCalled();
		expect(ctx.workspaceRegistry.bindSessionAsync).not.toHaveBeenCalled();
		expect(exportShowcaseCase).not.toHaveBeenCalled();
	});

	it("treats malformed JSON as {} and rethrows 413/unexpected errors on POST /api/sessions", async () => {
		const app = routeTestApp((router) => registerSessionsRoutes(router, ctx));

		vi.mocked(readBody).mockRejectedValueOnce(new HttpError(400, "Request aborted"));
		expect((await app.request("/api/sessions", { method: "POST" })).status).toBe(400);
		expect(createEmptySessionFile).not.toHaveBeenCalled();
		const badJson = await app.request("/api/sessions", { method: "POST", body: "{" });
		expect(badJson.status).toBe(201);
		expect(await badJson.json()).toMatchObject({ id: "new-session.jsonl" });

		vi.mocked(readBody).mockRejectedValueOnce(new HttpError(413, "Payload too large"));
		const tooLarge = await app.request("/api/sessions", { method: "POST" });
		expect(tooLarge.status).toBe(413);
		expect(tooLarge.headers.get("connection")).toBe("close");

		vi.mocked(readBody).mockRejectedValueOnce(new Error("stream boom"));
		const unexpected = await app.request("/api/sessions", { method: "POST" });
		expect(unexpected.status).toBe(500);
		expect(createEmptySessionFile).toHaveBeenCalledOnce();
	});

	it("treats malformed JSON as {} and rethrows 413/unexpected errors on POST /api/sessions/:id/showcase-export", async () => {
		const app = routeTestApp((router) => registerSessionsRoutes(router, ctx));

		const badJson = await app.request("/api/sessions/s1.jsonl/showcase-export", { method: "POST", body: "{" });
		expect(badJson.status).toBe(500);
		expect(exportShowcaseCase).toHaveBeenCalledOnce();

		vi.mocked(exportShowcaseCase).mockClear();
		vi.mocked(readBody).mockRejectedValueOnce(new HttpError(413, "Payload too large"));
		const tooLarge = await app.request("/api/sessions/s1.jsonl/showcase-export", { method: "POST" });
		expect(tooLarge.status).toBe(413);
		expect(tooLarge.headers.get("connection")).toBe("close");
		expect(exportShowcaseCase).not.toHaveBeenCalled();

		vi.mocked(readBody).mockRejectedValueOnce(new Error("stream boom"));
		const unexpected = await app.request("/api/sessions/s1.jsonl/showcase-export", { method: "POST" });
		expect(unexpected.status).toBe(500);
		expect(exportShowcaseCase).not.toHaveBeenCalled();
	});
});
