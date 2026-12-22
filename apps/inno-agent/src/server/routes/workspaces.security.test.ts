import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleWorkspacesRoutes, type WorkspacesRouteContext } from "./workspaces.js";
import { WorkspaceRegistry } from "../../workspace/workspace-registry.js";

vi.mock("../../agent/pi-runner.js", () => ({
	applyWorkspaceCwd: vi.fn(),
	completePromptOnce: vi.fn(),
	getCurrentSessionId: vi.fn(),
	getLoadedSkills: vi.fn(),
}));

interface MockResponse {
	status: number;
	headers: Record<string, string | string[] | number>;
	body: Buffer | string | undefined;
	writeHead(status: number, headers?: Record<string, string | string[] | number>): void;
	end(chunk?: Buffer | string): void;
}

function createMockRes(): MockResponse {
	return {
		status: 0,
		headers: {},
		body: undefined,
		writeHead(status: number, headers?: Record<string, string | string[] | number>) {
			this.status = status;
			if (headers) {
				for (const [k, v] of Object.entries(headers)) {
					this.headers[k.toLowerCase()] = v;
				}
			}
		},
		end(chunk?: Buffer | string) {
			this.body = chunk;
		},
	};
}

function createJsonReq(payload: unknown, headers: Record<string, string> = {}): IncomingMessage {
	const raw = Buffer.from(JSON.stringify(payload), "utf-8");
	return Object.assign(Readable.from([raw]), { headers }) as unknown as IncomingMessage;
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
		const htmlRes = createMockRes();
		await handleWorkspacesRoutes(
			{} as IncomingMessage,
			htmlRes as unknown as ServerResponse,
			"GET",
			"/api/workspace/raw?workspaceId=owner&path=page.html",
			context,
		);
		expect(htmlRes.status).toBe(200);
		expect(htmlRes.headers["content-security-policy"]).toBe("sandbox");
		expect(htmlRes.headers["x-content-type-options"]).toBe("nosniff");
		expect(String(htmlRes.headers["content-disposition"])).toMatch(/^attachment;/);

		const headRes = createMockRes();
		await handleWorkspacesRoutes(
			{} as IncomingMessage,
			headRes as unknown as ServerResponse,
			"HEAD",
			"/api/workspace/raw?workspaceId=owner&path=page.html",
			context,
		);
		expect(headRes.status).toBe(200);
		expect(headRes.headers["content-security-policy"]).toBe("sandbox");
		expect(headRes.body).toBeUndefined();

		const svgRes = createMockRes();
		await handleWorkspacesRoutes(
			{} as IncomingMessage,
			svgRes as unknown as ServerResponse,
			"GET",
			"/api/workspace/raw?workspaceId=owner&path=diagram.svg",
			context,
		);
		expect(svgRes.status).toBe(200);
		expect(svgRes.headers["content-security-policy"]).toBe("sandbox");
		expect(svgRes.headers["x-content-type-options"]).toBe("nosniff");
		expect(svgRes.headers["content-disposition"]).toBeUndefined();

		const svgDlRes = createMockRes();
		await handleWorkspacesRoutes(
			{} as IncomingMessage,
			svgDlRes as unknown as ServerResponse,
			"GET",
			"/api/workspace/raw?workspaceId=owner&path=diagram.svg&download=1",
			context,
		);
		expect(svgDlRes.status).toBe(200);
		expect(String(svgDlRes.headers["content-disposition"])).toMatch(/^attachment;/);
	});

	it("refuses to delete or move the workspace root directory", async () => {
		for (const badPath of ["", ".", "./", "sub/../"]) {
			const res = createMockRes();
			await handleWorkspacesRoutes(
				createJsonReq({ workspaceId: "owner", path: badPath }),
				res as unknown as ServerResponse,
				"POST",
				"/api/workspace/delete",
				context,
			);
			expect(res.status).toBe(400);
			expect(existsSync(wsDir)).toBe(true);
			expect(existsSync(join(wsDir, "sub", "keep.txt"))).toBe(true);
		}

		for (const badSource of [".", "./", "sub/../"]) {
			const res = createMockRes();
			await handleWorkspacesRoutes(
				createJsonReq({ workspaceId: "owner", sourcePath: badSource, targetDir: "sub" }),
				res as unknown as ServerResponse,
				"POST",
				"/api/workspace/move",
				context,
			);
			expect(res.status).toBe(400);
			expect(existsSync(wsDir)).toBe(true);
		}
	});

	it("guards external directory authorization with desktop secret and preserves external files on delete", async () => {
		const prevSecret = process.env.INNO_DESKTOP_GRANT_SECRET;
		process.env.INNO_DESKTOP_GRANT_SECRET = "desktop-secret-test";
		const extDir = join(root, "gaokao");
		const managedRoot = join(root, "managed-workspaces");
		const dataDir = join(root, "ext-data");
		mkdirSync(extDir, { recursive: true });
		mkdirSync(managedRoot, { recursive: true });
		mkdirSync(dataDir, { recursive: true });
		writeFileSync(join(extDir, "00_master.md"), "keep me", "utf-8");

		const registry = new WorkspaceRegistry(managedRoot, dataDir);
		const extContext = {
			workspaceRegistry: registry,
			dataDir,
			paths: { workspaceDir: managedRoot, configDir: join(root, "config") },
		} as unknown as WorkspacesRouteContext;

		try {
			const deniedRes = createMockRes();
			await handleWorkspacesRoutes(
				createJsonReq({ path: extDir }),
				deniedRes as unknown as ServerResponse,
				"POST",
				"/api/workspaces/authorize-directory",
				extContext,
			);
			expect(deniedRes.status).toBe(403);

			const authRes = createMockRes();
			await handleWorkspacesRoutes(
				createJsonReq({ path: extDir }, { "x-inno-desktop-grant-secret": "desktop-secret-test" }),
				authRes as unknown as ServerResponse,
				"POST",
				"/api/workspaces/authorize-directory",
				extContext,
			);
			expect(authRes.status).toBe(200);
			const authPayload = JSON.parse(String(authRes.body)) as { path: string; grantToken: string };
			expect(authPayload.grantToken).toBeTruthy();

			const unauthCreateRes = createMockRes();
			await handleWorkspacesRoutes(
				createJsonReq({ name: "Gaokao", externalPath: authPayload.path, grantToken: "wrong-token" }),
				unauthCreateRes as unknown as ServerResponse,
				"POST",
				"/api/workspaces",
				extContext,
			);
			expect(unauthCreateRes.status).toBe(403);

			const createRes = createMockRes();
			await handleWorkspacesRoutes(
				createJsonReq({ name: "Gaokao", externalPath: authPayload.path, grantToken: authPayload.grantToken }),
				createRes as unknown as ServerResponse,
				"POST",
				"/api/workspaces",
				extContext,
			);
			expect(createRes.status).toBe(201);
			const created = JSON.parse(String(createRes.body)) as { id: string; externalPath: string };
			expect(created.externalPath).toBe(authPayload.path);

			const locRes = createMockRes();
			await handleWorkspacesRoutes(
				{} as IncomingMessage,
				locRes as unknown as ServerResponse,
				"GET",
				`/api/workspaces/${encodeURIComponent(created.id)}/location`,
				extContext,
			);
			expect(locRes.status).toBe(200);
			expect(JSON.parse(String(locRes.body))).toEqual({
				id: created.id,
				absolutePath: authPayload.path,
				isExternal: true,
				hasFiles: true,
			});

			const delRes = createMockRes();
			await handleWorkspacesRoutes(
				{} as IncomingMessage,
				delRes as unknown as ServerResponse,
				"DELETE",
				`/api/workspaces/${encodeURIComponent(created.id)}?removeFiles=1`,
				extContext,
			);
			expect(delRes.status).toBe(200);
			expect(JSON.parse(String(delRes.body))).toEqual({
				id: created.id,
				deleted: true,
				removedFiles: false,
				unboundExternal: true,
			});
			expect(existsSync(join(extDir, "00_master.md"))).toBe(true);
		} finally {
			if (prevSecret === undefined) delete process.env.INNO_DESKTOP_GRANT_SECRET;
			else process.env.INNO_DESKTOP_GRANT_SECRET = prevSecret;
		}
	});
});
