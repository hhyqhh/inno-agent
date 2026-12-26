import { getRequestListener } from "@hono/node-server";
import { once } from "node:events";
import { createServer } from "node:http";
import { routeTestApp, requestJson } from "../http-test-helpers.js";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
				resolveWorkspaceDir: (id: string) => (id === "owner" ? wsDir : null),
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
});
