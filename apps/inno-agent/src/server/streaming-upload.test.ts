import { getRequestListener } from "@hono/node-server";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { obj, str } from "@earendil-works/pi-schema";
import { WorkspaceRegistry } from "../workspace/workspace-registry.js";
import { createRouter, honoJson, parseHonoValidatedBody, type HttpApp } from "./hono-helpers.js";
import { registerSkillsRoutes, type SkillsRouteContext } from "./routes/skills.js";
import { registerWikiRoutes } from "./routes/wiki.js";
import { registerWorkspacesRoutes, type WorkspacesRouteContext } from "./routes/workspaces.js";

async function listen(register: (app: HttpApp) => void) {
	const app = createRouter();
	register(app);
	const listener = getRequestListener(app.fetch, { overrideGlobalObjects: false });
	const server = createServer(listener);
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const addr = server.address();
	if (!addr || typeof addr === "string") throw new Error("no port");
	return {
		port: addr.port,
		close: async () => {
			server.closeAllConnections();
			server.close();
			await once(server, "close");
		},
	};
}

function sendBinary(port: number, method: string, path: string, payload: Buffer) {
	return new Promise<{ statusCode: number; headers: Record<string, string | string[] | undefined>; body: string }>((resolve, reject) => {
		const req = httpRequest({
			host: "127.0.0.1",
			port,
			method,
			path,
			headers: {
				"content-type": "application/octet-stream",
				"content-length": String(payload.length),
			},
		}, async (res) => {
			let body = "";
			for await (const chunk of res) body += chunk.toString("utf-8");
			resolve({ statusCode: res.statusCode ?? 0, headers: res.headers, body });
		});
		req.on("error", reject);
		req.end(payload);
	});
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
		const srv = await listen((app) => registerWikiRoutes(app, { l2DataDir: l2Dir }));
		try {
			const res = await sendBinary(
				srv.port,
				"POST",
				`/api/l2/raw/upload?fileName=${encodeURIComponent("讲义.pdf")}&mimeType=application%2Fpdf`,
				bytes,
			);
			expect(res.statusCode).toBe(201);
			const jsonBody = JSON.parse(res.body);
			expect(jsonBody.size).toBe(bytes.length);
			expect(jsonBody.rawPath).toMatch(/^raw[\\/]uploads[\\/]/);
			const written = await readFile(join(l2Dir, jsonBody.rawPath));
			expect(written.equals(bytes)).toBe(true);
			const files = await readdir(join(l2Dir, "raw", "uploads"));
			expect(files.some((name) => name.startsWith(".l2-upload-"))).toBe(false);
		} finally {
			await srv.close();
		}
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

		const srv = await listen((app) => registerSkillsRoutes(app, ctx));
		try {
			const res = await sendBinary(srv.port, "POST", "/api/skills/upload?fileName=my-skill.md", skillBytes);
			expect(res.statusCode).toBe(201);
			expect(installSkillMarkdown).toHaveBeenCalledOnce();
			const [calledName, calledBuf] = installSkillMarkdown.mock.calls[0] as unknown as [string, Buffer];
			expect(calledName).toBe("my-skill.md");
			expect(calledBuf.equals(skillBytes)).toBe(true);
		} finally {
			await srv.close();
		}
	});

	it("streams workspace uploads, saves binary files with SHA-256 checks, and imports workspace zips", async () => {
		const root = await makeTempDir("inno-ws-stream-");
		const dataDir = join(root, "data");
		const workspacesDir = join(root, "workspaces");
		await mkdir(dataDir, { recursive: true });
		await mkdir(workspacesDir, { recursive: true });
		const registry = new WorkspaceRegistry(workspacesDir, dataDir);
		const ws = await registry.createWorkspaceAsync({ name: "Streaming Demo" });
		const wsDir = (await registry.resolveWorkspaceDirAsync(ws))!;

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

		const srv = await listen((app) => registerWorkspacesRoutes(app, ctx));
		try {
			// 1. POST /api/workspace/upload (binary stream)
			const uploadPayload = Buffer.from("binary-attachment-payload-123456", "utf-8");
			const uploadRes = await sendBinary(
				srv.port,
				"POST",
				`/api/workspace/upload?path=${encodeURIComponent("docs/演示.bin")}&workspaceId=${encodeURIComponent(ws.id)}`,
				uploadPayload,
			);
			expect(uploadRes.statusCode).toBe(201);
			const uploaded = JSON.parse(uploadRes.body).uploaded;
			expect(uploaded).toHaveLength(1);
			expect(uploaded[0].path).toBe("docs/演示.bin");
			expect((await readFile(join(wsDir, "docs/演示.bin"))).equals(uploadPayload)).toBe(true);

			// 2. Path traversal is rejected with 403 and closes keep-alive when body unread
			const traversalRes = await new Promise<{ statusCode: number; headers: Record<string, string | string[] | undefined>; body: string }>((resolve, reject) => {
				const req = httpRequest({
					host: "127.0.0.1",
					port: srv.port,
					method: "POST",
					path: `/api/workspace/upload?path=${encodeURIComponent("../escape.txt")}&workspaceId=${encodeURIComponent(ws.id)}`,
					headers: {
						"content-type": "application/octet-stream",
						"content-length": "100",
					},
				}, async (res) => {
					let body = "";
					for await (const chunk of res) body += chunk.toString("utf-8");
					resolve({ statusCode: res.statusCode ?? 0, headers: res.headers, body });
				});
				req.on("error", reject);
				req.flushHeaders();
			});
			expect(traversalRes.statusCode).toBe(403);
			expect(traversalRes.headers.connection).toBe("close");

			// 3. PUT /api/workspace/file (binary stream save with expectedContentHash)
			const targetFile = join(wsDir, "notes.bin");
			const originalBytes = Buffer.from("v1-bytes");
			await writeFile(targetFile, originalBytes);
			const originalHash = createHash("sha256").update(originalBytes).digest("hex");
			const updatedBytes = Buffer.from("v2-streamed-binary-content");

			const saveRes = await sendBinary(
				srv.port,
				"PUT",
				`/api/workspace/file?path=notes.bin&workspaceId=${encodeURIComponent(ws.id)}&expectedContentHash=${originalHash}`,
				updatedBytes,
			);
			expect(saveRes.statusCode).toBe(200);
			const savedBody = JSON.parse(saveRes.body);
			expect(savedBody.size).toBe(updatedBytes.length);
			expect(savedBody.contentHash).toBe(createHash("sha256").update(updatedBytes).digest("hex"));
			expect((await readFile(targetFile)).equals(updatedBytes)).toBe(true);

			// Mismatched hash returns 409 without mutating the file.
			const conflictRes = await sendBinary(
				srv.port,
				"PUT",
				`/api/workspace/file?path=notes.bin&workspaceId=${encodeURIComponent(ws.id)}&expectedContentHash=${originalHash}`,
				Buffer.from("stale-write"),
			);
			expect(conflictRes.statusCode).toBe(409);
			expect((await readFile(targetFile)).equals(updatedBytes)).toBe(true);

			// 4. POST /api/workspaces/import (binary stream)
			const zipBytes = Buffer.from("PK\x03\x04fake-zip-bytes");
			const importRes = await sendBinary(
				srv.port,
				"POST",
				`/api/workspaces/import?fileName=bundle.zip&name=${encodeURIComponent("新工作区")}`,
				zipBytes,
			);
			expect(importRes.statusCode).toBe(201);
			expect(importWorkspaceZip).toHaveBeenCalledOnce();
			const [zipName, zipBuf, customName] = importWorkspaceZip.mock.calls[0]!;
			expect(zipName).toBe("bundle.zip");
			expect(zipBuf.equals(zipBytes)).toBe(true);
			expect(customName).toBe("新工作区");
		} finally {
			await srv.close();
		}
	});

	it("returns 400 JSON from parseHonoValidatedBody on invalid field types and 413 with Connection: close when oversized", async () => {
		const schema = obj({ name: str() });
		const app = createRouter();
		app.post("/check", async (c) => honoJson(c, 200, await parseHonoValidatedBody(c, schema, { maxBytes: 16 })));

		const invalid = await app.request("/check", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ name: 12345 }),
		});
		expect(invalid.status).toBe(400);

		const srv = await listen((router) => {
			router.post("/check", async (c) => honoJson(c, 200, await parseHonoValidatedBody(c, schema, { maxBytes: 16 })));
		});
		try {
			const tooLarge = await new Promise<{ statusCode: number; connection?: string }>((resolve, reject) => {
				const req = httpRequest({
					host: "127.0.0.1",
					port: srv.port,
					method: "POST",
					path: "/check",
					headers: { "content-type": "application/json", "content-length": "999999999" },
				}, (res) => {
					res.resume();
					resolve({ statusCode: res.statusCode ?? 0, connection: res.headers.connection });
				});
				req.on("error", reject);
				req.flushHeaders();
			});
			expect(tooLarge.statusCode).toBe(413);
			expect(tooLarge.connection).toBe("close");
		} finally {
			await srv.close();
		}
	});
});
