import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HttpError } from "../http-helpers.js";
import { routeTestApp } from "../http-test-helpers.js";
import { createEmptySessionFile, getCurrentSessionId } from "../../agent/pi-runner.js";
import { exportShowcaseCase } from "../../showcase/case-exporter.js";
import { parseHonoJsonBody } from "../hono-helpers.js";
import { registerSessionsRoutes, type SessionsRouteContext } from "./sessions.js";

vi.mock("../hono-helpers.js", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../hono-helpers.js")>();
	return {
		...actual,
		parseHonoJsonBody: vi.fn(actual.parseHonoJsonBody),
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
	it("treats only 400 as {} and rethrows 413/unexpected errors on POST /api/sessions", async () => {
		const app = routeTestApp((router) => registerSessionsRoutes(router, ctx));

		vi.mocked(parseHonoJsonBody).mockRejectedValueOnce(new HttpError(400, "Invalid JSON"));
		const badJson = await app.request("/api/sessions", { method: "POST" });
		expect(badJson.status).toBe(201);
		expect(await badJson.json()).toMatchObject({ id: "new-session.jsonl" });

		vi.mocked(parseHonoJsonBody).mockRejectedValueOnce(new HttpError(413, "Payload too large"));
		const tooLarge = await app.request("/api/sessions", { method: "POST" });
		expect(tooLarge.status).toBe(413);
		expect(tooLarge.headers.get("connection")).toBe("close");

		vi.mocked(parseHonoJsonBody).mockRejectedValueOnce(new Error("stream boom"));
		const unexpected = await app.request("/api/sessions", { method: "POST" });
		expect(unexpected.status).toBe(500);
		expect(createEmptySessionFile).toHaveBeenCalledOnce();
	});

	it("treats only 400 as {} and rethrows 413/unexpected errors on POST /api/sessions/:id/showcase-export", async () => {
		const app = routeTestApp((router) => registerSessionsRoutes(router, ctx));

		vi.mocked(parseHonoJsonBody).mockRejectedValueOnce(new HttpError(400, "Invalid JSON"));
		const badJson = await app.request("/api/sessions/s1.jsonl/showcase-export", { method: "POST" });
		expect(badJson.status).toBe(500);
		expect(exportShowcaseCase).toHaveBeenCalledOnce();

		vi.mocked(exportShowcaseCase).mockClear();
		vi.mocked(parseHonoJsonBody).mockRejectedValueOnce(new HttpError(413, "Payload too large"));
		const tooLarge = await app.request("/api/sessions/s1.jsonl/showcase-export", { method: "POST" });
		expect(tooLarge.status).toBe(413);
		expect(tooLarge.headers.get("connection")).toBe("close");
		expect(exportShowcaseCase).not.toHaveBeenCalled();

		vi.mocked(parseHonoJsonBody).mockRejectedValueOnce(new Error("stream boom"));
		const unexpected = await app.request("/api/sessions/s1.jsonl/showcase-export", { method: "POST" });
		expect(unexpected.status).toBe(500);
		expect(exportShowcaseCase).not.toHaveBeenCalled();
	});
});
