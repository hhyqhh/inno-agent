import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleWorkspacesRoutes, type WorkspacesRouteContext } from "./workspaces.js";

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

function createJsonReq(payload: unknown): IncomingMessage {
	const raw = Buffer.from(JSON.stringify(payload), "utf-8");
	return Object.assign(Readable.from([raw]), { headers: {} }) as unknown as IncomingMessage;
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
});
