import { getRequestListener } from "@hono/node-server";
import { once } from "node:events";
import { createServer } from "node:http";
import { routeTestApp, requestJson } from "../http-test-helpers.js";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerWorkspacesRoutes, type WorkspacesRouteContext } from "./workspaces.js";

vi.mock("../../agent/pi-runner.js", () => ({
	applyWorkspaceCwd: vi.fn(),
	completePromptOnce: vi.fn(),
	getCurrentSessionId: vi.fn(),
	getLoadedSkills: vi.fn(),
}));

async function listen(context: WorkspacesRouteContext) {
	const app = routeTestApp((router) => registerWorkspacesRoutes(router, context));
	const listener = getRequestListener(app.fetch, { overrideGlobalObjects: false });
	const server = createServer(listener);
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const addr = server.address();
	if (!addr || typeof addr === "string") throw new Error("no port");
	return {
		baseUrl: `http://127.0.0.1:${addr.port}`,
		close: async () => {
			server.closeAllConnections();
			server.close();
			await once(server, "close");
		},
	};
}

describe("workspaces security routes", () => {
	let root: string;
	let wsDir: string;
	let context: WorkspacesRouteContext;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "inno-ws-security-"));
		wsDir = join(root, "owner");
		mkdirSync(join(wsDir, "sub"), { recursive: true });
		writeFileSync(join(wsDir, "page.html"), "<script>fetch('/api/settings')</script>", "utf-8");
		writeFileSync(join(wsDir, "diagram.svg"), "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>", "utf-8");
		writeFileSync(join(wsDir, "sub", "keep.txt"), "keep", "utf-8");

		context = {
			workspaceRegistry: {
				resolveWorkspaceDirByIdAsync: async (id: string) => (id === "owner" ? wsDir : null),
				resolveWorkspaceDirAsync: async (ws: { id: string }) => (ws.id === "owner" ? wsDir : null),
			},
			dataDir: join(root, "data"),
		} as unknown as WorkspacesRouteContext;
	});

	afterEach(() => {
		rmSync(root, { recursive: true, force: true });
	});

	it("serves /api/workspace/raw with sandbox CSP, nosniff, and attachment disposition for HTML", async () => {
		const srv = await listen(context);
		try {
			const htmlRes = await fetch(`${srv.baseUrl}/api/workspace/raw?workspaceId=owner&path=page.html`);
			expect(htmlRes.status).toBe(200);
			expect(htmlRes.headers.get("content-security-policy")).toBe("sandbox");
			expect(htmlRes.headers.get("x-content-type-options")).toBe("nosniff");
			expect(htmlRes.headers.get("content-disposition")).toMatch(/^attachment;/);
			await htmlRes.text();

			const headRes = await fetch(`${srv.baseUrl}/api/workspace/raw?workspaceId=owner&path=page.html`, { method: "HEAD" });
			expect(headRes.status).toBe(200);
			expect(headRes.headers.get("content-security-policy")).toBe("sandbox");
			expect(await headRes.text()).toBe("");

			const svgRes = await fetch(`${srv.baseUrl}/api/workspace/raw?workspaceId=owner&path=diagram.svg`);
			expect(svgRes.status).toBe(200);
			expect(svgRes.headers.get("content-security-policy")).toBe("sandbox");
			expect(svgRes.headers.get("x-content-type-options")).toBe("nosniff");
			expect(svgRes.headers.get("content-disposition")).toBeNull();
			await svgRes.text();

			const svgDlRes = await fetch(`${srv.baseUrl}/api/workspace/raw?workspaceId=owner&path=diagram.svg&download=1`);
			expect(svgDlRes.status).toBe(200);
			expect(svgDlRes.headers.get("content-disposition")).toMatch(/^attachment;/);
			await svgDlRes.text();

			const etag = htmlRes.headers.get("etag")!;
			for (const header of [`W/"other", ${etag}`, "*"]) {
				const notModified = await fetch(`${srv.baseUrl}/api/workspace/raw?workspaceId=owner&path=page.html`, {
					headers: { "If-None-Match": header },
				});
				expect(notModified.status).toBe(304);
				await notModified.text();
			}

			for (const badRange of ["bytes=999999-", "bytes=5-2", "bytes=-0"]) {
				const unsatisfiable = await fetch(`${srv.baseUrl}/api/workspace/raw?workspaceId=owner&path=page.html`, {
					headers: { Range: badRange },
				});
				expect(unsatisfiable.status).toBe(416);
				expect(unsatisfiable.headers.get("content-length")).toBe("0");
				expect(unsatisfiable.headers.get("content-range")).toMatch(/^bytes \*\/\d+$/);
				await unsatisfiable.text();
			}

			// Obsolete If-Range must fall back to 200 full representation instead of a torn 206.
			const staleIfRange = await fetch(`${srv.baseUrl}/api/workspace/raw?workspaceId=owner&path=page.html`, {
				headers: { Range: "bytes=0-4", "If-Range": 'W/"0-0"' },
			});
			expect(staleIfRange.status).toBe(200);
			await staleIfRange.text();
		} finally {
			await srv.close();
		}
	});

	it.each([".", "./", "sub/../"])("refuses renaming from or to the workspace root %s without creating directories", async (alias) => {
		const app = routeTestApp((router) => registerWorkspacesRoutes(router, context));
		for (const paths of [{ oldPath: alias, newPath: "new/target" }, { oldPath: "sub", newPath: alias }]) {
			const res = await requestJson(app, "POST", "/api/workspace/rename", { workspaceId: "owner", ...paths });
			expect(res.status).toBe(400);
			expect(existsSync(join(wsDir, "new"))).toBe(false);
			expect(readFileSync(join(wsDir, "sub", "keep.txt"), "utf8")).toBe("keep");
		}
	});

	it("refuses to delete or move the workspace root directory", async () => {
		const app = routeTestApp((router) => registerWorkspacesRoutes(router, context));
		for (const badPath of ["", ".", "./", "sub/../"]) {
			const res = await requestJson(app, "POST", "/api/workspace/delete", { workspaceId: "owner", path: badPath });
			expect(res.status).toBe(400);
			expect(existsSync(wsDir)).toBe(true);
			expect(existsSync(join(wsDir, "sub", "keep.txt"))).toBe(true);
		}

		for (const badSource of [".", "./", "sub/../"]) {
			const res = await requestJson(app, "POST", "/api/workspace/move", { workspaceId: "owner", sourcePath: badSource, targetDir: "sub" });
			expect(res.status).toBe(400);
			expect(existsSync(wsDir)).toBe(true);
		}
	});

	it("refuses renaming or moving a directory into its own descendant without creating nested folders", async () => {
		const app = routeTestApp((router) => registerWorkspacesRoutes(router, context));
		const renameSelf = await requestJson(app, "POST", "/api/workspace/rename", {
			workspaceId: "owner",
			oldPath: "sub",
			newPath: "sub/nested/moved",
		});
		expect(renameSelf.status).toBe(400);
		expect(existsSync(join(wsDir, "sub", "nested"))).toBe(false);

		const moveSelf = await requestJson(app, "POST", "/api/workspace/move", {
			workspaceId: "owner",
			sourcePath: "sub",
			targetDir: "sub/nested",
		});
		expect(moveSelf.status).toBe(400);
		expect(existsSync(join(wsDir, "sub", "nested"))).toBe(false);
		expect(readFileSync(join(wsDir, "sub", "keep.txt"), "utf8")).toBe("keep");
	});

	it("validates POST /api/workspace/upload JSON schema items, writes contained files, and blocks symlink escapes", async () => {
		const app = routeTestApp((router) => registerWorkspacesRoutes(router, context));

		// Malformed `files` array elements must return 400 rather than 500 TypeError.
		for (const files of [[null], ["not-an-object"], [{ path: 123, dataBase64: "YQ==" }]]) {
			const bad = await requestJson(app, "POST", "/api/workspace/upload", { workspaceId: "owner", files });
			expect(bad.status).toBe(400);
		}

		// Normal JSON upload writes inside the workspace via containment-checked handles.
		const okJson = await requestJson<{ uploaded: Array<{ path: string; size: number }> }>(
			app,
			"POST",
			"/api/workspace/upload",
			{
				workspaceId: "owner",
				files: [{ path: "nested/hello.txt", dataBase64: Buffer.from("hello-upload", "utf-8").toString("base64") }],
			},
		);
		expect(okJson.status).toBe(201);
		expect(okJson.body.uploaded).toHaveLength(1);
		expect(okJson.body.uploaded[0]).toMatchObject({ path: "nested/hello.txt", size: 12 });
		expect(readFileSync(join(wsDir, "nested", "hello.txt"), "utf-8")).toBe("hello-upload");

		// Normal binary upload writes inside the workspace.
		const binRes = await app.request("/api/workspace/upload?workspaceId=owner&path=nested%2Fbin.dat", {
			method: "POST",
			headers: { "content-type": "application/octet-stream" },
			body: Buffer.from([1, 2, 3, 4]),
		});
		expect(binRes.status).toBe(201);
		expect(readFileSync(join(wsDir, "nested", "bin.dat"))).toEqual(Buffer.from([1, 2, 3, 4]));

		// Symlink directory and file escapes must never create or overwrite external targets.
		const outsideDir = join(root, "outside-secret");
		mkdirSync(outsideDir, { recursive: true });
		writeFileSync(join(outsideDir, "target.txt"), "untouched", "utf-8");
		let symlinksReady = true;
		try {
			symlinkSync(outsideDir, join(wsDir, "outside"));
			symlinkSync(join(outsideDir, "target.txt"), join(wsDir, "target-link.txt"));
			symlinkSync(join(outsideDir, "dangling.txt"), join(wsDir, "dangling-link.txt"));
		} catch (err) {
			if (process.platform === "win32" && (err as NodeJS.ErrnoException).code === "EPERM") {
				symlinksReady = false;
			} else {
				throw err;
			}
		}
		if (symlinksReady) {
			const binEscapeDir = await app.request("/api/workspace/upload?workspaceId=owner&path=outside%2Fpwn.txt", {
				method: "POST",
				headers: { "content-type": "application/octet-stream" },
				body: Buffer.from("pwned"),
			});
			expect(binEscapeDir.status).toBe(403);
			expect(existsSync(join(outsideDir, "pwn.txt"))).toBe(false);

			const binEscapeFile = await app.request("/api/workspace/upload?workspaceId=owner&path=target-link.txt", {
				method: "POST",
				headers: { "content-type": "application/octet-stream" },
				body: Buffer.from("overwritten"),
			});
			expect(binEscapeFile.status).toBe(403);
			expect(readFileSync(join(outsideDir, "target.txt"), "utf-8")).toBe("untouched");

			const jsonEscape = await requestJson<{ uploaded: unknown[] }>(
				app,
				"POST",
				"/api/workspace/upload",
				{
					workspaceId: "owner",
					files: [
						{ path: "outside/pwn.txt", dataBase64: Buffer.from("pwned").toString("base64") },
						{ path: "dangling-link.txt", dataBase64: Buffer.from("pwned").toString("base64") },
					],
				},
			);
			expect(jsonEscape.status).toBe(201);
			expect(jsonEscape.body.uploaded).toEqual([]);
			expect(existsSync(join(outsideDir, "pwn.txt"))).toBe(false);
			expect(existsSync(join(outsideDir, "dangling.txt"))).toBe(false);
		}
	});
});
