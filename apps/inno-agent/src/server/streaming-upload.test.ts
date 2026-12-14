import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import type { IncomingMessage as HttpReq, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Type } from "typebox";
import { WorkspaceRegistry } from "../workspace/workspace-registry.js";
import { HttpError, parseValidatedBody } from "./http-helpers.js";
import { handleSkillsRoutes, type SkillsRouteContext } from "./routes/skills.js";
import { handleWikiRoutes } from "./routes/wiki.js";
import { handleWorkspacesRoutes, type WorkspacesRouteContext } from "./routes/workspaces.js";

class MockResponse extends EventEmitter {
	statusCode = 0;
	headers: Record<string, unknown> = {};
	body = "";
	setHeader(name: string, value: unknown) {
		this.headers[name.toLowerCase()] = value;
	}
	writeHead(status: number, headers?: Record<string, unknown>) {
		this.statusCode = status;
		if (headers) Object.assign(this.headers, headers);
	}
	end(chunk = "") {
		this.body += chunk;
	}
}

function makeBinaryRequest(payload: Buffer, extraHeaders: Record<string, string> = {}): HttpReq {
	const stream = new PassThrough();
	stream.end(payload);
	return Object.assign(stream, {
		headers: {
			"content-type": "application/octet-stream",
			"content-length": String(payload.length),
			...extraHeaders,
		},
	}) as unknown as HttpReq;
}

function makeJsonRequest(payload: unknown): HttpReq {
	const raw = Buffer.from(JSON.stringify(payload), "utf-8");
	const stream = new PassThrough();
	stream.end(raw);
	return Object.assign(stream, {
		headers: {
			"content-type": "application/json",
			"content-length": String(raw.length),
		},
	}) as unknown as HttpReq;
}

describe("dual-protocol streaming upload routes", () => {
	const tempDirs: string[] = [];

	afterEach(async () => {
		for (const dir of tempDirs.splice(0)) {
			await rm(dir, { recursive: true, force: true });
		}
	});

	async function makeTempDir(prefix: string): Promise<string> {
		const dir = await mkdtemp(join(tmpdir(), prefix));
		tempDirs.push(dir);
		return dir;
	}

	it("streams raw binary uploads on POST /api/l2/raw/upload with zero temp leftovers", async () => {
		const l2Dir = await makeTempDir("inno-l2-stream-");
		const bytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37]);
		const res = new MockResponse();

		const handled = await handleWikiRoutes(
			makeBinaryRequest(bytes),
			res as unknown as ServerResponse,
			"POST",
			`/api/l2/raw/upload?fileName=${encodeURIComponent("讲义.pdf")}&mimeType=application%2Fpdf`,
			{ l2DataDir: l2Dir },
		);

		expect(handled).toBe(true);
		expect(res.statusCode).toBe(201);
		const jsonBody = JSON.parse(res.body);
		expect(jsonBody.size).toBe(bytes.length);
		expect(jsonBody.rawPath).toMatch(/^raw[\\/]uploads[\\/]/);
		const written = await readFile(join(l2Dir, jsonBody.rawPath));
		expect(written.equals(bytes)).toBe(true);
		const files = await readdir(join(l2Dir, "raw", "uploads"));
		expect(files.some((name) => name.startsWith(".l2-upload-"))).toBe(false);
	});

	it("streams raw binary skill uploads on POST /api/skills/upload", async () => {
		const skillBytes = Buffer.from("# My Skill\n\nBody content", "utf-8");
		const installSkillMarkdown = vi.fn(async () => ({ name: "my-skill", filePath: "/tmp/my-skill/SKILL.md" }));
		const ctx: SkillsRouteContext = {
			skillsDir: "/tmp/skills",
			scheduleSkillsReload: vi.fn(),
			listProjectSkills: vi.fn(async () => [{ name: "my-skill", enabled: true }]),
			setSkillEnabled: vi.fn(),
			installSkillZip: vi.fn(),
			installSkillMarkdown,
			listSkillLibrary: vi.fn(async () => []),
			getSkillLibraryContent: vi.fn(async () => ""),
			importSkillFromLibrary: vi.fn(),
			polishSkills: vi.fn(async () => ({})),
		};

		const res = new MockResponse();
		const handled = await handleSkillsRoutes(
			makeBinaryRequest(skillBytes),
			res as unknown as ServerResponse,
			"POST",
			"/api/skills/upload?fileName=my-skill.md",
			ctx,
		);

		expect(handled).toBe(true);
		expect(res.statusCode).toBe(201);
		expect(installSkillMarkdown).toHaveBeenCalledOnce();
		const [calledName, calledBuf] = installSkillMarkdown.mock.calls[0] as unknown as [string, Buffer];
		expect(calledName).toBe("my-skill.md");
		expect(calledBuf.equals(skillBytes)).toBe(true);
	});

	it("streams workspace uploads, saves binary files with SHA-256 checks, and imports workspace zips", async () => {
		const root = await makeTempDir("inno-ws-stream-");
		const dataDir = join(root, "data");
		const workspacesDir = join(root, "workspaces");
		await mkdir(dataDir, { recursive: true });
		await mkdir(workspacesDir, { recursive: true });
		const registry = new WorkspaceRegistry(dataDir, workspacesDir);
		const ws = registry.createWorkspace({ name: "Streaming Demo" });
		const wsDir = registry.resolveWorkspaceDir(ws.id)!;

		const importWorkspaceZip = vi.fn(async (_fileName: string, _data: Buffer, name?: string) => ({
			...ws,
			name: name ?? "Imported",
		}));

		const ctx = {
			workspaceRegistry: registry,
			dataDir,
			installSkillZip: vi.fn(),
			installSkillMarkdown: vi.fn(),
			importWorkspaceZip,
			scheduleSkillsReload: vi.fn(),
			listSkillLibrary: vi.fn(async () => []),
		} as unknown as WorkspacesRouteContext;

		// 1. POST /api/workspace/upload (binary stream)
		const uploadPayload = Buffer.from("binary-attachment-payload-123456", "utf-8");
		const uploadRes = new MockResponse();
		await handleWorkspacesRoutes(
			makeBinaryRequest(uploadPayload),
			uploadRes as unknown as ServerResponse,
			"POST",
			`/api/workspace/upload?path=${encodeURIComponent("docs/演示.bin")}&workspaceId=${encodeURIComponent(ws.id)}`,
			ctx,
		);
		expect(uploadRes.statusCode).toBe(201);
		const uploaded = JSON.parse(uploadRes.body).uploaded;
		expect(uploaded).toHaveLength(1);
		expect(uploaded[0].path).toBe("docs/演示.bin");
		expect((await readFile(join(wsDir, "docs/演示.bin"))).equals(uploadPayload)).toBe(true);

		// 2. Path traversal is rejected with 403 and closes keep-alive when body unread
		const traversalRes = new MockResponse();
		await handleWorkspacesRoutes(
			makeBinaryRequest(Buffer.from("evil")),
			traversalRes as unknown as ServerResponse,
			"POST",
			`/api/workspace/upload?path=${encodeURIComponent("../escape.txt")}&workspaceId=${encodeURIComponent(ws.id)}`,
			ctx,
		);
		expect(traversalRes.statusCode).toBe(403);
		expect(traversalRes.headers.connection).toBe("close");

		// 3. PUT /api/workspace/file (binary stream save with expectedContentHash)
		const targetFile = join(wsDir, "notes.bin");
		const originalBytes = Buffer.from("v1-bytes");
		await writeFile(targetFile, originalBytes);
		const originalHash = createHash("sha256").update(originalBytes).digest("hex");
		const updatedBytes = Buffer.from("v2-streamed-binary-content");

		const saveRes = new MockResponse();
		await handleWorkspacesRoutes(
			makeBinaryRequest(updatedBytes),
			saveRes as unknown as ServerResponse,
			"PUT",
			`/api/workspace/file?path=notes.bin&workspaceId=${encodeURIComponent(ws.id)}&expectedContentHash=${originalHash}`,
			ctx,
		);
		expect(saveRes.statusCode).toBe(200);
		const savedBody = JSON.parse(saveRes.body);
		expect(savedBody.size).toBe(updatedBytes.length);
		expect(savedBody.contentHash).toBe(createHash("sha256").update(updatedBytes).digest("hex"));
		expect((await readFile(targetFile)).equals(updatedBytes)).toBe(true);

		// Mismatched hash returns 409 without mutating the file.
		const conflictRes = new MockResponse();
		await handleWorkspacesRoutes(
			makeBinaryRequest(Buffer.from("stale-write")),
			conflictRes as unknown as ServerResponse,
			"PUT",
			`/api/workspace/file?path=notes.bin&workspaceId=${encodeURIComponent(ws.id)}&expectedContentHash=${originalHash}`,
			ctx,
		);
		expect(conflictRes.statusCode).toBe(409);
		expect((await readFile(targetFile)).equals(updatedBytes)).toBe(true);

		// 4. POST /api/workspaces/import (binary stream)
		const zipBytes = Buffer.from("PK\x03\x04fake-zip-bytes");
		const importRes = new MockResponse();
		await handleWorkspacesRoutes(
			makeBinaryRequest(zipBytes),
			importRes as unknown as ServerResponse,
			"POST",
			`/api/workspaces/import?fileName=bundle.zip&name=${encodeURIComponent("新工作区")}`,
			ctx,
		);
		expect(importRes.statusCode).toBe(201);
		expect(importWorkspaceZip).toHaveBeenCalledOnce();
		const [zipName, zipBuf, customName] = importWorkspaceZip.mock.calls[0]!;
		expect(zipName).toBe("bundle.zip");
		expect(zipBuf.equals(zipBytes)).toBe(true);
		expect(customName).toBe("新工作区");
	});

	it("returns 400 JSON from parseValidatedBody on invalid field types while rethrowing 413", async () => {
		const schema = Type.Object({ name: Type.String() });
		const res = new MockResponse();
		const parsed = await parseValidatedBody(
			makeJsonRequest({ name: 12345 }),
			res as unknown as ServerResponse,
			schema,
		);
		expect(parsed).toBeNull();
		expect(res.statusCode).toBe(400);

		const bigReq = new PassThrough();
		const reqWithHugeLength = Object.assign(bigReq, {
			headers: { "content-length": "999999999" },
		}) as unknown as HttpReq;
		await expect(
			parseValidatedBody(reqWithHugeLength, new MockResponse() as unknown as ServerResponse, schema, { maxBytes: 16 }),
		).rejects.toSatisfy((err: unknown) => err instanceof HttpError && err.statusCode === 413);
	});
});
